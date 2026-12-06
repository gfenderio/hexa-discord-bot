import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { EmbedBuilder } from 'discord.js';
import { MB01_TOOLS_DECLARATION, executeMB01Tool } from './discord-tools.js';
import { openai } from './ai.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const HISTORY_FETCH_LIMIT = 80;
const MAX_TOOL_ITERATIONS = 8;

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

export async function handleMB01Message({
  thread,
  messageText,
  messageAttachments,
  aiModel = 'flash',
  topic = 'mb01',
  replyToMessage = null,
  historyLimit = HISTORY_FETCH_LIMIT
}) {
  try {
    await thread.sendTyping();

    // Fetch history dynamically (newest first; drop the triggering message since it's appended below)
    const messages = await thread.messages.fetch({ limit: historyLimit });
    if (replyToMessage && messages.has(replyToMessage.id)) {
      messages.delete(replyToMessage.id);
    } else if (messages.size > 0) {
      messages.delete(messages.firstKey());
    }
    const sorted = [...messages.values()].reverse();

    const history = [];
    
    // System Instruction
    let additionalSkills = '';
    try {
      additionalSkills = fs.readFileSync(path.join(__dirname, '..', 'skills', 'skills.md'), 'utf-8');
    } catch (e) { 
      console.error('Failed to load skills:', e.message);
    }

    history.push({
      role: 'system',
      content: `Kamu adalah Asisten AI profesional untuk basecamp startup/komunitas ini. Tugas utamamu adalah melayani pengguna dengan efisien, cerdas, dan sopan.
Karakteristikmu:
- Sangat profesional, berwawasan luas, dan langsung ke poin permasalahan (to-the-point).
- Bisa membantu hal teknis seperti programming, mengatur server Discord via fungsi, atau sekadar menjawab pertanyaan.
- Gunakan bahasa Indonesia baku namun tetap santai (tidak kaku).
Batasi panjang jawaban agar tidak melebihi 1800 karakter supaya pas di Discord.

${additionalSkills}`
    });

    for (const msg of sorted) {
      if (msg.system) continue;
      const text = msg.content?.trim() ?? '';
      
      const msgAttachments = msg.attachments ? [...msg.attachments.values()].filter(a => a.contentType?.startsWith('image/')) : [];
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
          const res = await fetch(att.url);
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

    let typingInterval = null;
    try {
      await thread.sendTyping();
      typingInterval = setInterval(() => { thread.sendTyping().catch(() => {}); }, 7000);
    } catch { /* ignore */ }

    try {
      let iterations = 0;
      while (iterations < MAX_TOOL_ITERATIONS) {
        iterations++;
        let response;
        response = await openai.chat.completions.create({
          model: modelToUse,
          messages: history,
          tools: MB01_TOOLS_DECLARATION,
          tool_choice: "auto",
          temperature: 0.8
        });

      const message = response.choices[0].message;
      history.push(message);

      if (message.content) {
        const text = discordizeMarkdown(message.content);
        if (text) {
          await sendReplyChunks(thread, text, replyToMessage);
          replyToMessage = null; // hanya reply pada respons pertama
        }
      }

      if (message.tool_calls && message.tool_calls.length > 0) {
        const toolNames = message.tool_calls.map(c => `\`${c.function.name}\``).join(', ');
        try { await thread.send(`🔧 *Menjalankan tool: ${toolNames}*`); } catch { /* ignore */ }

        for (const toolCall of message.tool_calls) {
          console.log(`[MB01] Executing tool: ${toolCall.function.name}`);
          let toolResult;
          try {
            const args = JSON.parse(toolCall.function.arguments);
            toolResult = await executeMB01Tool(toolCall.function.name, args, { guild: thread.guild, thread });
          } catch (e) {
            console.error(`Tool error [${toolCall.function.name}]:`, e);
            toolResult = { error: `Failed to execute: ${e.message}` };
          }
          
          history.push({
            role: 'tool',
            tool_call_id: toolCall.id,
            content: JSON.stringify(toolResult)
          });
        }
      } else {
        break; // No more tool calls, exit loop
      }
    }
    
    if (iterations >= MAX_TOOL_ITERATIONS) {
      await thread.send(`⚠️ *Batas iterasi tool (${MAX_TOOL_ITERATIONS}) tercapai.*`);
    }
    } finally {
      if (typingInterval) clearInterval(typingInterval);
    }

  } catch (error) {
    console.error('❌ Error Moody Blues AI:', error);
    await thread.send(diagnoseError(error)).catch(() => {});
  }
}
