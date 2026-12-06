// Channel ops/status bot (#bot-logs):
// - Mengunci channel privat khusus Owner + Bot saja
// - Mengumumkan rich embed "What's New" dari changelog.json tiap deploy baru
// - Mengirim alert error runtime (dengan rate-limit + redaction agar tidak spam/bocor rahasia)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EmbedBuilder, OverwriteType, PermissionFlagsBits } from 'discord.js';
import { readDb, storageStatus, withDb } from './storage.js';
import { scrub } from './redact.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const OPS_CHANNEL_ID = (process.env.OPS_CHANNEL_ID || '1510963420034367650').trim();
const OWNER_ID = process.env.OWNER_ID || '419213146209779713';
const ERROR_COOLDOWN_MS = 60_000;

let botClient = null;
const recentErrors = new Map();

export function initOpsLog(client) {
  botClient = client;
}

export async function getOpsChannel(clientOverride = null) {
  const c = clientOverride || botClient;
  if (!c?.isReady?.() || !OPS_CHANNEL_ID) return null;
  try {
    const ch = c.channels.cache.get(OPS_CHANNEL_ID) || (await c.channels.fetch(OPS_CHANNEL_ID));
    return ch && 'send' in ch ? ch : null;
  } catch (err) {
    console.error('[OpsLog] Gagal fetch channel ops:', err.message);
    return null;
  }
}

export function buildChangelogEmbed(data, clientOverride = null) {
  const c = clientOverride || botClient;
  const botAvatar = c?.user?.displayAvatarURL?.({ size: 128 });
  const bullets = (data.items || []).map((item) => `▸ ${item}`).join('\n').slice(0, 1024);

  const embed = new EmbedBuilder()
    .setColor(0x5865F2)
    .setAuthor({
      name: 'Moody Blues · Release Notes',
      ...(botAvatar ? { iconURL: botAvatar } : {})
    })
    .setTitle(`🚀 ${data.title || 'Moody Blues Update'}`)
    .addFields(
      { name: '✨ Perubahan', value: bullets || '▸ Pembaruan sistem.', inline: false },
      { name: '🏷️ Release', value: `\`${data.id}\``, inline: true },
      { name: '💾 Storage', value: `\`${storageStatus()}\``, inline: true },
      { name: '⚡ Status', value: '`Online · Heroku`', inline: true }
    )
    .setFooter({ text: `Moody Blues Changelog • #bot-logs` })
    .setTimestamp(data.timestamp ? new Date(data.timestamp) : new Date());

  return embed;
}

/**
 * Kunci #bot-logs agar privat hanya bisa dilihat & diakses oleh Owner dan Bot sendiri.
 */
export async function ensureOpsChannelPrivate(clientOverride = null) {
  const c = clientOverride || botClient;
  const ch = await getOpsChannel(c);
  if (!ch || !ch.guild || !ch.permissionOverwrites) return false;
  try {
    await ch.permissionOverwrites.set(
      [
        {
          id: ch.guild.roles.everyone.id,
          type: OverwriteType.Role,
          deny: [PermissionFlagsBits.ViewChannel]
        },
        {
          id: OWNER_ID,
          type: OverwriteType.Member,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.ManageMessages
          ]
        },
        {
          id: c.user.id,
          type: OverwriteType.Member,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.ManageMessages,
            PermissionFlagsBits.EmbedLinks
          ]
        }
      ],
      'Lock #bot-logs to Owner and Moody Blues only'
    );
    console.log(`[OpsLog] Channel #${ch.name} dikunci privat (khusus Owner & Bot).`);
    return true;
  } catch (err) {
    console.warn('[OpsLog] Gagal mengunci permission #bot-logs:', err.message);
    return false;
  }
}

export async function announceWhatsNew() {
  try {
    const file = path.join(__dirname, '..', 'changelog.json');
    if (!fs.existsSync(file)) return;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data?.id || !Array.isArray(data.items) || data.items.length === 0) return;

    const db = readDb();
    if (db.lastAnnouncedRelease === data.id) return;

    const ch = await getOpsChannel();
    if (!ch) return;

    const embed = buildChangelogEmbed(data);
    await ch.send({ embeds: [embed] });
    withDb((d) => {
      d.lastAnnouncedRelease = data.id;
      return d;
    });
    console.log(`[OpsLog] Mengumumkan release ${data.id} ke #${ch.name}.`);
  } catch (err) {
    console.error('[OpsLog] Gagal mengumumkan What\'s New:', err.message);
  }
}

export async function reportError(context, err) {
  try {
    const rawMsg = err instanceof Error ? `${err.message}\n${err.stack || ''}` : String(err ?? 'unknown');
    const safeMsg = scrub(rawMsg).slice(0, 1800);
    const fingerprint = `${context}:${safeMsg.slice(0, 120)}`;
    const now = Date.now();
    if (now - (recentErrors.get(fingerprint) || 0) < ERROR_COOLDOWN_MS) return;
    recentErrors.set(fingerprint, now);

    const ch = await getOpsChannel();
    if (!ch) return;

    const embed = new EmbedBuilder()
      .setColor(0xED4245)
      .setTitle(`🚨 Bot Error — ${context}`)
      .setDescription(`\`\`\`\n${safeMsg}\n\`\`\``)
      .setFooter({ text: 'Moody Blues Error Monitor' })
      .setTimestamp();

    await ch.send({ embeds: [embed] });
  } catch (e) {
    console.error('[OpsLog] Gagal kirim alert error:', e.message);
  }
}
