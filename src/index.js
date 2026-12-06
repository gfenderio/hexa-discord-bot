import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');

import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle
} from 'discord.js';
import { ENV } from './env.js';
import { initStorage, withDb } from './storage.js';
import { buildMB01WelcomeEmbed, handleMB01Message } from './mb01.js';
import { startSportsReminder } from './sports-reminder.js';
import { startPersonalReminders } from './reminders.js';
import { announceWhatsNew, initOpsLog, reportError } from './ops-log.js';
import { scrub } from './redact.js';
import {
  GUEST_LIMIT_CONFIG,
  acquireGuestSlot,
  checkGuestLimit,
  grantAccess,
  isValidDiscordId,
  releaseGuestSlot,
  revokeAccess
} from './guest-access.js';

const OWNER_ID = process.env.OWNER_ID || '419213146209779713';

const enableMessageContent = String(process.env.ENABLE_MESSAGE_CONTENT ?? '')
  .trim()
  .toLowerCase() === '1';

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    ...(enableMessageContent ? [GatewayIntentBits.MessageContent] : [])
  ]
});

initOpsLog(client);

process.on('unhandledRejection', (reason) => {
  console.error('[Process] Unhandled Rejection:', reason);
  reportError('Unhandled Rejection', reason).catch(() => {});
});

process.on('uncaughtException', (err) => {
  console.error('[Process] Uncaught Exception:', err);
  reportError('Uncaught Exception', err).catch(() => {});
});

// Web server dinyalakan duluan, sebelum login Discord. Heroku membunuh dyno web
// yang belum membuka $PORT dalam 60 detik (R10 Boot timeout), dan login Discord
// bisa lebih lambat dari itu. Handler-nya baru menyentuh client saat ada request.
import('./webhook.js').then(module => {
  module.startWebhookServer(client);
}).catch(err => console.error('Failed to load webhook server:', err));

client.once(Events.ClientReady, (readyClient) => {
  console.log(`Ready! Logged in as ${readyClient.user.tag}`);
  startSportsReminder(readyClient);
  startPersonalReminders(readyClient);
  announceWhatsNew().catch(() => {});
});

client.on(Events.InteractionCreate, async (interaction) => {
  // /ping boleh dipakai semua member; seluruh tombol admin & slash command lainnya tetap khusus Owner.
  const isPublicPing = interaction.isChatInputCommand() && interaction.commandName === 'ping';
  if (!isPublicPing && interaction.user.id !== OWNER_ID) {
    try {
      const msg = `Akses ditolak. Perintah atau aksi ini hanya dapat digunakan oleh Owner (<@${OWNER_ID}>).`;
      if (interaction.replied || interaction.deferred) {
        await interaction.editReply({ content: msg });
      } else {
        await interaction.reply({ content: msg, ephemeral: true });
      }
    } catch {
      /* ignore */
    }
    return;
  }

  // Tombol persetujuan / pencabutan akses tambahan bagi member yang terkena batas 5 req/menit
  if (
    interaction.isButton() &&
    (interaction.customId.startsWith('guest_allow:') ||
      interaction.customId.startsWith('guest_deny:') ||
      interaction.customId.startsWith('guest_revoke:'))
  ) {
    try {
      const [action, targetUserId] = interaction.customId.split(':');
      if (!isValidDiscordId(targetUserId)) {
        await interaction.reply({ content: 'ID target tidak valid.', ephemeral: true });
        return;
      }

      if (action === 'guest_allow') {
        const { until, remaining } = grantAccess(targetUserId);
        const updatedEmbed = new EmbedBuilder()
          .setColor(0x57F287)
          .setTitle('✅ Akses Tambahan Disetujui')
          .setDescription(
            `Owner telah menyetujui akses tambahan untuk <@${targetUserId}>.\n` +
            `Kuota tambahan: **+${remaining} permintaan** berlaku hingga <t:${Math.round(until / 1000)}:R> (${GUEST_LIMIT_CONFIG.grantMinutes} menit).`
          )
          .setTimestamp();
        const revokeRow = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(`guest_revoke:${targetUserId}`)
            .setLabel('🔒 Cabut Akses')
            .setStyle(ButtonStyle.Danger)
        );
        await interaction.update({ embeds: [updatedEmbed], components: [revokeRow] });
      } else if (action === 'guest_revoke') {
        revokeAccess(targetUserId);
        const updatedEmbed = new EmbedBuilder()
          .setColor(0x64748B)
          .setTitle('🔒 Akses Tambahan Dicabut')
          .setDescription(
            `Akses tambahan untuk <@${targetUserId}> telah dicabut oleh Owner.\n` +
            `Batas standar (${GUEST_LIMIT_CONFIG.maxPerMinute} permintaan/menit) kembali berlaku.`
          )
          .setTimestamp();
        await interaction.update({ embeds: [updatedEmbed], components: [] });
      } else {
        revokeAccess(targetUserId);
        const updatedEmbed = new EmbedBuilder()
          .setColor(0xED4245)
          .setTitle('🚫 Permintaan Akses Ditolak')
          .setDescription(
            `Permintaan akses tambahan untuk <@${targetUserId}> ditolak oleh Owner.\n` +
            `Silakan tunggu hingga batas ${GUEST_LIMIT_CONFIG.maxPerMinute} permintaan/menit di-reset otomatis.`
          )
          .setTimestamp();
        await interaction.update({ embeds: [updatedEmbed], components: [] });
      }
    } catch (e) {
      console.error('[GuestAccess] Gagal memproses tombol:', e.message);
    }
    return;
  }

  if (interaction.isButton() && interaction.customId.startsWith('regen_img:')) {
    try {
      await interaction.deferReply();
      const base64Prompt = interaction.customId.split(':')[1];
      const prompt = Buffer.from(base64Prompt, 'base64').toString('utf8');
      
      const seed = Math.floor(Math.random() * 1000000);
      
      const modelsToTry = ['flux', 'flux-realism', 'turbo', 'dall-e-3'];
      let res = null;
      let finalImageUrl = '';

      for (const model of modelsToTry) {
        finalImageUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?seed=${seed}&nologo=true&model=${model}`;
        const randomIp = `${Math.floor(Math.random()*255)}.${Math.floor(Math.random()*255)}.${Math.floor(Math.random()*255)}.${Math.floor(Math.random()*255)}`;
        res = await fetch(finalImageUrl, {
          headers: { 'X-Forwarded-For': randomIp },
          signal: AbortSignal.timeout(12000)
        });
        if (res.ok) break;
      }

      if (!res || !res.ok) {
        throw new Error(`Pollinations API Error: Semua model sibuk. ${res ? await res.text() : ''}`);
      }
      
      const arrayBuffer = await res.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      const attachment = new AttachmentBuilder(buffer, { name: 'regenerated.jpg' });

      const embed = new EmbedBuilder()
        .setTitle('🎨 Hasil Generate Gambar (Ulang)')
        .setImage('attachment://regenerated.jpg')
        .setFooter({ text: `Prompt: ${prompt}` })
        .setColor(0x5865F2);
        
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`regen_img:${base64Prompt}`)
          .setLabel('🔄 Buat Ulang')
          .setStyle(ButtonStyle.Primary)
      );
      
      await interaction.editReply({ embeds: [embed], files: [attachment], components: [row] });
    } catch (e) {
      console.error(e);
      await interaction.editReply({ content: 'Gagal meregenerate gambar.' });
    }
    return;
  }

  if (interaction.isModalSubmit()) {
    if (interaction.customId !== 'standup_modal_v1') return;

    await interaction.deferReply({ ephemeral: true });

    const guildId = interaction.guildId ?? 'dm';
    const done = interaction.fields.getTextInputValue('done').trim();
    const doing = interaction.fields.getTextInputValue('doing').trim();
    const blocker = interaction.fields.getTextInputValue('blocker').trim();
    const eta = interaction.fields.getTextInputValue('eta').trim();

    const createdAt = new Date().toISOString();
    const createdBy = interaction.user.id;

    let channelId = null;
    let standupId = null;
    withDb((db) => {
      db.config ??= {};
      db.config[guildId] ??= {};
      channelId = db.config[guildId].standupChannelId ?? interaction.channelId;

      db.standups ??= {};
      db.standups[guildId] ??= [];
      const nextId =
        db.standups[guildId].reduce((m, s) => Math.max(m, s.id), 0) + 1;
      standupId = nextId;
      db.standups[guildId].push({
        id: nextId,
        done,
        doing,
        blocker,
        eta,
        createdAt,
        createdBy
      });
      return db;
    });

    const embed = new EmbedBuilder()
      .setTitle('🌅 Daily Standup')
      .setColor(0x57F287)
      .setAuthor({
        name: interaction.user.username,
        iconURL: interaction.user.displayAvatarURL()
      })
      .addFields(
        { name: '✅ Done', value: done ? `> ${done.replace(/\n/g, '\n> ')}` : '> -', inline: false },
        { name: '🚀 Doing', value: doing ? `> ${doing.replace(/\n/g, '\n> ')}` : '> -', inline: false },
        { name: '🛑 Blocker', value: blocker ? `> ${blocker.replace(/\n/g, '\n> ')}` : '> -', inline: false },
        { name: '⏱️ ETA', value: eta ? `\`${eta}\`` : '`Tidak ada`', inline: true }
      )
      .setFooter({ text: `Standup ID #${standupId}` })
      .setTimestamp(new Date(createdAt));

    try {
      const channel = await client.channels.fetch(channelId);
      if (channel && 'send' in channel) {
        await channel.send({ embeds: [embed] });
      }
    } catch (e) {
      console.error(e);
    }

    await interaction.editReply({ content: 'Standup terkirim.' });
    return;
  }

  if (!interaction.isChatInputCommand()) return;

  try {
    if (interaction.commandName === 'ping') {
      const pingEmbed = new EmbedBuilder()
        .setTitle('🏓 Pong!')
        .setDescription(`**Latency:** \`${Date.now() - interaction.createdTimestamp}ms\`\n**API:** \`${Math.round(client.ws.ping)}ms\``)
        .setColor(0x5865F2);
      await interaction.reply({ embeds: [pingEmbed], ephemeral: true });
      return;
    }

    if (interaction.commandName === 'keys') {
      await interaction.deferReply();
      try {
        const { getKeyPoolStatus } = await import('./ai.js');
        const pool = getKeyPoolStatus();

        const totalReqToday = pool.keys.reduce((s, k) => s + (k.todayReq || 0), 0);
        const totalTokToday = pool.keys.reduce((s, k) => s + (k.todayTokens || 0), 0);
        const fmtTok = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`);

        const embed = new EmbedBuilder()
          .setTitle('🔑 Gemini API Keys — Status & Kuota')
          .setColor(0x0F172A)
          .setDescription(
            [
              `**Status:** \`${pool.total > 0 ? 'ONLINE' : 'NO KEYS'}\` · \`${pool.total} keys\` (round-robin)`,
              `**Total Hari Ini (${pool.quotaDate} PT):** \`${totalReqToday} req\` · \`${fmtTok(totalTokToday)} token\``
            ].join('\n')
          )
          .setFooter({ text: `Disimpan di Postgres • Reset harian 00:00 PT (~15:00 WIB) • Est. limit ${pool.dailyLimit} req/key` })
          .setTimestamp();

        if (pool.total === 0) {
          embed.addFields({
            name: 'Kolam key kosong',
            value: 'Isi Config Var `GEMINI_API_KEYS` (dipisah koma tanpa spasi), lalu restart bot.',
            inline: false
          });
        } else {
          for (const key of pool.keys) {
            const badge = key.rateLimited
              ? (key.cooldownReason === 'auth' ? '⛔ Error 401/403' : '🔴 Rate Limited')
              : (key.index === pool.nextIndex ? '🟢 Giliran Berikutnya' : '🟢 Siap');

            const pctUsed = Math.min(100, (key.todayReq / pool.dailyLimit) * 100);
            const usedBlocks = Math.min(10, Math.round(pctUsed / 10));
            const usedIcon = pctUsed >= 85 ? '🟥' : (pctUsed >= 60 ? '🟨' : '🟦');
            const quotaBar = usedIcon.repeat(usedBlocks) + '⬜'.repeat(10 - usedBlocks);

            const lastText = key.rateLimited
              ? `Pulih <t:${Math.round(key.cooldownUntil / 1000)}:R>`
              : (key.lastUsedAt ? `Aktif <t:${Math.round(key.lastUsedAt / 1000)}:R>` : 'Belum dipakai');

            embed.addFields({
              name: `Key #${key.index + 1} — ${badge}`,
              value: [
                `${quotaBar} \`${key.todayReq} / ${pool.dailyLimit} req\` (\`${pctUsed.toFixed(1)}%\`)`,
                `Token: \`${fmtTok(key.todayTokens)}\` · RPM: \`${key.rpm}\` · OK/Gagal: \`${key.ok}/${key.fail}\` · ${lastText}`
              ].join('\n'),
              inline: false
            });
          }
        }

        await interaction.editReply({ embeds: [embed] });
      } catch (err) {
        console.error(err);
        await interaction.editReply({ content: '❌ Gagal membaca status kolam key.' });
      }
      return;
    }



    if (interaction.commandName === 'standup') {
      const modal = new ModalBuilder()
        .setCustomId('standup_modal_v1')
        .setTitle('🌅 Daily Standup');

      const done = new TextInputBuilder()
        .setCustomId('done')
        .setLabel('✅ Done (Kemarin/Baru selesai)')
        .setPlaceholder('Contoh: Selesai setup VPS')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(false)
        .setMaxLength(1000);

      const doing = new TextInputBuilder()
        .setCustomId('doing')
        .setLabel('🚀 Doing (Fokus hari ini)')
        .setPlaceholder('Contoh: Bikin fitur router')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(1000);

      const blocker = new TextInputBuilder()
        .setCustomId('blocker')
        .setLabel('🛑 Blocker (Hambatan)')
        .setPlaceholder('Contoh: Belum ngerti auth')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(false)
        .setMaxLength(1000);

      const eta = new TextInputBuilder()
        .setCustomId('eta')
        .setLabel('⏱️ ETA (Perkiraan Selesai)')
        .setPlaceholder('Contoh: Nanti malam')
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setMaxLength(200);

      modal.addComponents(
        new ActionRowBuilder().addComponents(done),
        new ActionRowBuilder().addComponents(doing),
        new ActionRowBuilder().addComponents(blocker),
        new ActionRowBuilder().addComponents(eta)
      );

      await interaction.showModal(modal);
      return;
    }

    if (interaction.commandName === 'mb01') {
      if (!interaction.inGuild()) {
        await interaction.reply({
          content: 'Command ini hanya bisa dipakai di server (bukan DM).',
          ephemeral: true
        });
        return;
      }

      let baseChannel = interaction.channel;
      if (baseChannel?.isThread?.()) {
        baseChannel = baseChannel.parent;
      }
      if (!baseChannel || !baseChannel.isTextBased?.() || !('threads' in baseChannel)) {
        await interaction.reply({
          content:
            'Jalankan command di **channel teks** (bukan voice/category). Channel harus bisa bikin thread.',
          ephemeral: true
        });
        return;
      }

      await interaction.deferReply({ ephemeral: true });

      const safeUser = (interaction.user.username || 'user')
        .replace(/[^a-zA-Z0-9_-]/g, '')
        .slice(0, 20);
      const threadName = `🤖│ai-${safeUser}`.slice(0, 100);

      const thread = await baseChannel.threads.create({
        name: threadName,
        autoArchiveDuration: 1440,
        reason: `AI Chatbox for ${interaction.user.tag}`
      });

      const selectedModel = interaction.options.getString('model') || 'lite';
      
      withDb((db) => {
        db.mb01Threads ??= {};
        db.mb01Threads[thread.id] = {
          guildId: interaction.guildId,
          channelId: baseChannel.id,
          ownerUserId: interaction.user.id,
          topic: 'mb01',
          model: selectedModel,
          createdAt: new Date().toISOString()
        };
        return db;
      });

      const avatarUrl = interaction.user.displayAvatarURL({ size: 128 });
      const welcomeEmbed = buildMB01WelcomeEmbed({ user: interaction.user, avatarUrl });
        
      await thread.send({
        content: `<@${interaction.user.id}>`,
        embeds: [welcomeEmbed]
      });

      if (!enableMessageContent) {
        await thread.send(
          'Catatan: untuk mode chat tanpa command, enable **Message Content Intent** di Developer Portal lalu set env `ENABLE_MESSAGE_CONTENT=1`.'
        );
      }

      await interaction.editReply({
        content: `🤖 AI Assistant siap: <#${thread.id}>`
      });
      return;
    }

    await interaction.reply({
      content: 'Command belum didukung.',
      ephemeral: true
    });
  } catch (err) {
    console.error(err);
    const hint =
      err?.code === 50013
        ? '\n\nBot butuh permission: **Create Public Threads**, **Send Messages in Threads**, **Send Messages**.'
        : '';
    const msg = scrub(`Ada error: ${err?.message ?? 'unknown'}${hint}`);
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ content: msg.slice(0, 1900) });
      } else {
        await interaction.reply({ content: msg.slice(0, 1900), ephemeral: true });
      }
    } catch {
      // ignore double-reply
    }
  }
});

await initStorage();
client.login(ENV.DISCORD_TOKEN);

client.on(Events.MessageCreate, async (message) => {
  try {
    if (!enableMessageContent) return;
    if (!message.guildId) return;
    if (message.author.bot) return;

    const isOwner = message.author.id === OWNER_ID;

    // 1) Mode thread /mb01: khusus Owner, semua pesan di thread langsung dijawab tanpa perlu tag
    if (isOwner && message.channel?.isThread?.()) {
      let metaMb01 = null;
      withDb((db) => {
        metaMb01 = db.mb01Threads?.[message.channelId] ?? null;
        return db;
      });

      if (metaMb01) {
        const text = message.content?.trim() ?? '';
        const hasAttachments = message.attachments.size > 0;
        if (!text && !hasAttachments) return;

        if (text.toLowerCase() === 'stop') {
          await message.reply('🛑 **Menutup sesi...** Thread ini akan dihapus otomatis dalam 5 detik agar server tetap bersih dan rapi.');
          setTimeout(async () => {
            try {
              await message.channel.delete('Sesi ditutup oleh user mengetik stop');
            } catch (err) {
              console.error('⚠️ Gagal menghapus thread:', err);
            }
          }, 5000);
          return;
        }

        await handleMB01Message({
          thread: message.channel,
          messageText: text,
          messageAttachments: message.attachments,
          aiModel: metaMb01.model || 'lite',
          topic: metaMb01.topic,
          isOwner: true,
          sourceMessage: message
        });
        return;
      }
    }

    // 2) Mode tag langsung (@Moody Blues <pertanyaan>) di channel mana pun
    //    Owner: bebas limit & akses penuh. Member lain: maks 5 req/menit + approval Owner jika terlampaui.
    const botId = client.user?.id;
    if (!botId) return;
    if (!message.mentions.has(botId, { ignoreEveryone: true, ignoreRoles: true })) return;

    const cleanText = (message.content ?? '')
      .replace(new RegExp(`<@!?${botId}>`, 'g'), '')
      .trim();
    const hasAttachments = message.attachments.size > 0;

    if (!cleanText && !hasAttachments) {
      await message.reply('Sebutkan langsung apa yang kamu butuhkan.');
      return;
    }

    if (!isOwner) {
      if (!acquireGuestSlot(message.author.id)) {
        await message.react('⏳').catch(() => {});
        return;
      }

      const gate = checkGuestLimit(message.author.id);
      if (!gate.allowed) {
        releaseGuestSlot(message.author.id);
        if (gate.shouldPromptOwner) {
          const embed = new EmbedBuilder()
            .setColor(0xF59E0B)
            .setTitle('⚠️ Batas Pemakaian Tercapai')
            .setDescription(
              `<@${message.author.id}> telah mencapai batas **${GUEST_LIMIT_CONFIG.maxPerMinute} permintaan per menit**.\n\n` +
              `<@${OWNER_ID}>, apakah Anda ingin memberikan akses tambahan sementara (**+${GUEST_LIMIT_CONFIG.grantMaxRequests} permintaan / ${GUEST_LIMIT_CONFIG.grantMinutes} menit**) untuk member ini?`
            )
            .setFooter({ text: `Reset otomatis dalam ~${gate.retryAfterSec} detik jika tidak disetujui` })
            .setTimestamp();

          const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId(`guest_allow:${message.author.id}`)
              .setLabel(`✅ Izinkan (+${GUEST_LIMIT_CONFIG.grantMaxRequests} Req / ${GUEST_LIMIT_CONFIG.grantMinutes}m)`)
              .setStyle(ButtonStyle.Success),
            new ButtonBuilder()
              .setCustomId(`guest_deny:${message.author.id}`)
              .setLabel('🚫 Tolak')
              .setStyle(ButtonStyle.Danger)
          );

          await message.reply({
            content: `<@${OWNER_ID}>`,
            embeds: [embed],
            components: [row],
            allowedMentions: { users: [OWNER_ID] }
          });
        } else {
          await message.react('⏳').catch(() => {});
        }
        return;
      }
    }

    try {
      await handleMB01Message({
        thread: message.channel,
        messageText: cleanText,
        messageAttachments: message.attachments,
        aiModel: 'lite',
        topic: 'mention',
        isOwner,
        sourceMessage: message,
        replyToMessage: message,
        historyLimit: 10
      });
    } finally {
      if (!isOwner) releaseGuestSlot(message.author.id);
    }
  } catch (e) {
    console.error(e);
  }
});

client.on(Events.ThreadDelete, async (thread) => {
  try {
    withDb((db) => {
      if (db.mb01Threads && db.mb01Threads[thread.id]) {
        delete db.mb01Threads[thread.id];
        console.log(`🗑️ Thread ${thread.id} dihapus dari Discord. Membersihkan database metadata.`);
      }
      return db;
    });
  } catch (err) {
    console.error('⚠️ Gagal membersihkan thread metadata saat dihapus:', err);
  }
});
