import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { EmbedBuilder } from 'discord.js';
import {
  MB01_TOOLS_DECLARATION,
  MENTION_TOOLS_DECLARATION,
  executeMB01Tool
} from './discord-tools.js';
import { openai } from './ai.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const HISTORY_FETCH_LIMIT = 40;
const MAX_TOOL_ITERATIONS = 5;

let cachedSkills = '';
try {
  cachedSkills = fs.readFileSync(path.join(__dirname, '..', 'skills', 'skills.md'), 'utf-8');
} catch (e) {
  console.error('Failed to load skills:', e.message);
}

export { openai };

export function buildMB01WelcomeEmbed({ user, avatarUrl }) {
  return new EmbedBuilder()
    .setTitle('🤖 AI Assistant (Basecamp)')
    .setColor(0x2B2D31)
    .setDescription([
      `***User:** <@${user.id}>*`,
      '',
      'Halo! Saya adalah AI Assistant pribadi Anda. Saya siap membantu:',
      '• Menjawab berbagai pertanyaan umum & teknis',
      '• Merencanakan ide & strategi (termasuk merombak channel/Discord)',
      '• Menulis draft dokumen, pesan, atau kode pemrograman',
      '',
      '✨ *Saya mengingat semua percakapan di thread ini.*',
      '📝 *Ketik **`stop`** jika tugas sudah selesai dan Anda ingin menutup sesi.*'
    ].join('\n'))
    .setAuthor(avatarUrl ? { name: user.username, iconURL: avatarUrl } : { name: user.username })
    .setFooter({ text: 'AI Assistant • Moody Blues' })
    .setTimestamp();
}

function discordizeMarkdown(text) {
  if (!text) return text;
  
  text = text.replace(/<thought>[\s\S]*?<\/thought>/g, '');
  text = text.replace(/<plan>[\s\S]*?<\/plan>/g, '');
  text = text.replace(/<tool_code>[\s\S]*?<\/tool_code>/g, '');

  return text
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/gm, '**$1**')
    .replace(/^~~~(\w*)?$/gm, '```$1')
    .replace(/^~~~$/gm, '```')
    .trim();
}

function diagnoseError(error) {
  const msg = error?.message ?? '';
  if (msg.includes('SAFETY') || msg.includes('safety')) return '⚠️ *Permintaan ditolak oleh safety filter.*';
  if (msg.includes('429') || msg.includes('quota')) return '⏳ *Semua API key Gemini sedang kena rate-limit atau kuota harian. Coba lagi nanti.*';
  if (msg.includes('ECONNREFUSED')) return '🌐 *Gagal menghubungi endpoint AI (koneksi ditolak).*';
  const short = msg.slice(0, 200);
  return `❌ *Error: ${short || 'unknown'}*`;
}

async function sendReplyChunks(thread, text, replyToMessage = null) {
  const chunks = text.match(/[\s\S]{1,1900}/g) || [];
  let replied = false;
  for (const chunk of chunks) {
    if (replyToMessage && !replied) {
      await replyToMessage.reply(chunk);
      replied = true;
    } else {
      await thread.send(chunk);
    }
  }
}

const MODEL_ALIASES = {
  lite: 'gemini-3.5-flash-lite',
  flash: 'gemini-3.8-flash',
  pro: 'gemini-3.1-pro-preview',
  argon: 'gemini-4-argon'
};

async function setReaction(sourceMessage, addEmoji, removeEmoji = null) {
  if (!sourceMessage) return;
  try {
    if (removeEmoji) {
      const botId = sourceMessage.client?.user?.id;
      const reaction = sourceMessage.reactions.cache.get(removeEmoji);
      if (reaction && botId) await reaction.users.remove(botId).catch(() => {});
    }
    if (addEmoji) {
      await sourceMessage.react(addEmoji).catch(() => {});
    }
  } catch { /* ignore missing reaction permission */ }
}

const SERVER_OR_CODE_RE = /\b(channel|kategori|category|role|arsip|archive|server|rename|key|model|kode|code|bug|error|css|html|react|kotlin|android|python|script|api|sql|docker|git)\b/i;

async function streamCompletion(params, { onTextUpdate }) {
  const stream = await openai.chat.completions.create({
    ...params,
    stream: true
  });

  let content = '';
  const toolCallsMap = new Map();
  let lastFlush = 0;

  for await (const chunk of stream) {
    const delta = chunk?.choices?.[0]?.delta;
    if (!delta) continue;

    if (delta.content) {
      content += delta.content;
      const now = Date.now();
      if (toolCallsMap.size === 0 && (now - lastFlush >= 1000 || (lastFlush === 0 && content.length >= 60))) {
        lastFlush = now;
        await onTextUpdate(content);
      }
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        if (!toolCallsMap.has(idx)) {
          toolCallsMap.set(idx, {
            id: tc.id || `call_${idx}`,
            type: 'function',
            function: { name: '', arguments: '' }
          });
        }
        const entry = toolCallsMap.get(idx);
        if (tc.id) entry.id = tc.id;
        if (tc.function?.name) entry.function.name += tc.function.name;
        if (tc.function?.arguments) entry.function.arguments += tc.function.arguments;
      }
    }
  }

  const toolCalls = [...toolCallsMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => v);

  return {
    role: 'assistant',
    content: content || null,
    ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {})
  };
}

export async function handleMB01Message({
  thread,
  messageText,
  messageAttachments,
  aiModel = 'lite',
  topic = 'mb01',
  sourceMessage = null,
  replyToMessage = null,
  historyLimit = HISTORY_FETCH_LIMIT
}) {
  const reactTarget = sourceMessage || replyToMessage;
  let statusMsg = null;
  let succeeded = false;
  const startedAt = Date.now();

  try {
    await setReaction(reactTarget, '⏳');
    await thread.sendTyping();

    // Fetch history dynamically (newest first; drop the triggering message since it's appended below)
    const messages = await thread.messages.fetch({ limit: historyLimit });
    if (reactTarget && messages.has(reactTarget.id)) {
      messages.delete(reactTarget.id);
    } else if (messages.size > 0) {
      messages.delete(messages.firstKey());
    }
    const sorted = [...messages.values()].reverse();

    const isMention = topic === 'mention';
    const needsFullContext = !isMention || SERVER_OR_CODE_RE.test(messageText || '');
    const toolsToUse = needsFullContext ? MB01_TOOLS_DECLARATION : MENTION_TOOLS_DECLARATION;

    const history = [];

    history.push({
      role: 'system',
      content: `Kamu adalah Asisten AI profesional untuk basecamp startup/komunitas ini. Jawab langsung ke inti (to-the-point) dalam bahasa Indonesia santai tapi jelas.
Aturan penting:
- Efisien memakai tool: jangan ulang \`search_web\` lebih dari 2 kali untuk pertanyaan sama; jika data sudah cukup atau pencarian gagal, langsung jawab ringkas.
- Batasi panjang jawaban agar tidak melebihi 1800 karakter supaya rapi di Discord.${needsFullContext && cachedSkills ? `\n\n${cachedSkills}` : ''}`
    });

    const recentImgCutoff = Math.max(0, sorted.length - 3);
    for (let idx = 0; idx < sorted.length; idx++) {
      const msg = sorted[idx];
      if (msg.system) continue;
      const text = msg.content?.trim() ?? '';

      const msgAttachments =
        idx >= recentImgCutoff && msg.attachments
          ? [...msg.attachments.values()].filter(a => a.contentType?.startsWith('image/'))
          : [];
      if (!text && msgAttachments.length === 0) continue;

      if (text.startsWith('/') || text.startsWith('!')) continue;
      if (msg.author.bot && /^[🔧⏳⚠️🌐🔑❌🔄🛑]/.test(text)) continue;

      const role = msg.author.bot ? 'assistant' : 'user';

      let content = [];
      if (text) {
        content.push({ type: 'text', text });
      }

      for (const att of msgAttachments) {
        try {
          const res = await fetch(att.url, { signal: AbortSignal.timeout(8000) });
          if (res.ok) {
            const buffer = Buffer.from(await res.arrayBuffer());
            content.push({
              type: 'image_url',
              image_url: {
                url: `data:${att.contentType};base64,${buffer.toString('base64')}`
              }
            });
          }
        } catch (e) {
          console.error('Failed to fetch history image', e);
        }
      }

      if (content.length === 1 && content[0].type === 'text') {
        history.push({ role, content: content[0].text });
      } else if (content.length > 0) {
        history.push({ role, content });
      }
    }

    let currentContent = [];
    if (messageText) {
      currentContent.push({ type: 'text', text: messageText });
    }
    
    if (messageAttachments && messageAttachments.size > 0) {
      for (const att of messageAttachments.values()) {
        try {
          if (att.contentType?.startsWith('image/')) {
            const res = await fetch(att.url);
            if (res.ok) {
              const buffer = Buffer.from(await res.arrayBuffer());
              currentContent.push({
                type: 'image_url',
                image_url: {
                  url: `data:${att.contentType};base64,${buffer.toString('base64')}`
                }
              });
            }
          } else if (att.contentType?.startsWith('text/') || att.name.endsWith('.txt') || att.name.endsWith('.js') || att.name.endsWith('.json') || att.name.endsWith('.md')) {
            const res = await fetch(att.url);
            if (res.ok) {
              const textContent = await res.text();
              currentContent.push({ type: 'text', text: `\n[Isi file lampiran: ${att.name}]\n\`\`\`\n${textContent.slice(0, 8000)}\n\`\`\`` });
            }
          }
        } catch (e) {
          console.error(`Failed to fetch attachment ${att.name}`, e);
        }
      }
    }

    if (currentContent.length === 0) {
      currentContent.push({ type: 'text', text: '[Pengguna mengirim file lampiran yang tidak dapat dibaca teksnya]' });
    }

    if (currentContent.length === 1 && currentContent[0].type === 'text') {
      history.push({ role: 'user', content: currentContent[0].text });
    } else if (currentContent.length > 0) {
      history.push({ role: 'user', content: currentContent });
    }

    const modelToUse = MODEL_ALIASES[aiModel] || aiModel;
    const reasoningEffort = aiModel === 'pro' ? 'medium' : (aiModel === 'lite' ? 'minimal' : 'low');

    let typingInterval = null;
    try {
      await thread.sendTyping();
      typingInterval = setInterval(() => { thread.sendTyping().catch(() => {}); }, 7000);
    } catch { /* ignore */ }

    try {
      let iterations = 0;
      while (iterations < MAX_TOOL_ITERATIONS) {
        iterations++;
        const turnStart = Date.now();
        let streamMsg = null;

        const message = await streamCompletion(
          {
            model: modelToUse,
            reasoning_effort: reasoningEffort,
            messages: history,
            tools: toolsToUse,
            tool_choice: 'auto',
            temperature: 0.7
          },
          {
            onTextUpdate: async (partial) => {
              const preview = discordizeMarkdown(partial);
              if (!preview) return;
              const clipped = preview.slice(0, 1950) + (preview.length > 1950 ? '…' : ' ▌');
              try {
                if (statusMsg) {
                  await statusMsg.delete().catch(() => {});
                  statusMsg = null;
                }
                if (streamMsg) {
                  await streamMsg.edit(clipped);
                } else if (replyToMessage) {
                  streamMsg = await replyToMessage.reply(clipped);
                  replyToMessage = null;
                } else {
                  streamMsg = await thread.send(clipped);
                }
              } catch { /* ignore transient edit errors */ }
            }
          }
        );

        console.log(
          `[MB01] turn #${iterations} (${modelToUse}/${reasoningEffort}) ${Date.now() - turnStart}ms` +
          (message.tool_calls ? ` tools=[${message.tool_calls.map(t => t.function.name).join(',')}]` : '')
        );
        history.push(message);

        if (message.content) {
          const text = discordizeMarkdown(message.content);
          if (text) {
            if (statusMsg) {
              await statusMsg.delete().catch(() => {});
              statusMsg = null;
            }
            const chunks = text.match(/[\s\S]{1,1900}/g) || [];
            if (streamMsg && chunks.length > 0) {
              await streamMsg.edit(chunks[0]).catch(() => {});
              for (let c = 1; c < chunks.length; c++) {
                await thread.send(chunks[c]);
              }
            } else {
              await sendReplyChunks(thread, text, replyToMessage);
              replyToMessage = null;
            }
          }
        } else if (streamMsg) {
          await streamMsg.delete().catch(() => {});
        }

        if (message.tool_calls && message.tool_calls.length > 0) {
          const toolNames = message.tool_calls.map(c => `\`${c.function.name}\``).join(', ');
          const statusText = `🔧 *Menjalankan tool: ${toolNames}...*`;
          try {
            if (statusMsg) {
              await statusMsg.edit(statusText);
            } else {
              statusMsg = await thread.send(statusText);
            }
          } catch { /* ignore */ }

          const results = await Promise.all(
            message.tool_calls.map(async (toolCall) => {
              const t0 = Date.now();
              let toolResult;
              try {
                const args = JSON.parse(toolCall.function.arguments);
                toolResult = await executeMB01Tool(toolCall.function.name, args, { guild: thread.guild, thread });
              } catch (e) {
                console.error(`Tool error [${toolCall.function.name}]:`, e);
                toolResult = { error: `Failed to execute: ${e.message}` };
              }
              console.log(`[MB01] tool ${toolCall.function.name} finished in ${Date.now() - t0}ms`);
              return {
                role: 'tool',
                tool_call_id: toolCall.id,
                content: JSON.stringify(toolResult)
              };
            })
          );
          history.push(...results);
        } else {
          succeeded = true;
          break; // No more tool calls, exit loop
        }
      }

      if (iterations >= MAX_TOOL_ITERATIONS && !succeeded) {
        await thread.send(`⚠️ *Batas iterasi tool (${MAX_TOOL_ITERATIONS}) tercapai.*`);
      }
    } finally {
      if (typingInterval) clearInterval(typingInterval);
      if (statusMsg) await statusMsg.delete().catch(() => {});
    }

    console.log(`[MB01] total elapsed ${Date.now() - startedAt}ms`);
    await setReaction(reactTarget, '✅', '⏳');
  } catch (error) {
    console.error('❌ Error Moody Blues AI:', error);
    await setReaction(reactTarget, '❌', '⏳');
    await thread.send(diagnoseError(error)).catch(() => {});
  }
}
