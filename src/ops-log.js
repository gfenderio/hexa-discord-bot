// Channel ops/status bot: mengumumkan "What's New" dari changelog.json tiap deploy baru
// dan mengirim alert error runtime (dengan rate-limit + redaction agar tidak spam/bocor rahasia).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EmbedBuilder } from 'discord.js';
import { readDb, withDb } from './storage.js';
import { scrub } from './redact.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const OPS_CHANNEL_ID = (process.env.OPS_CHANNEL_ID || '1510963420034367650').trim();
const ERROR_COOLDOWN_MS = 60_000;

let botClient = null;
const recentErrors = new Map();

export function initOpsLog(client) {
  botClient = client;
}

async function getOpsChannel() {
  if (!botClient?.isReady?.() || !OPS_CHANNEL_ID) return null;
  try {
    const ch = botClient.channels.cache.get(OPS_CHANNEL_ID) || (await botClient.channels.fetch(OPS_CHANNEL_ID));
    return ch && 'send' in ch ? ch : null;
  } catch (err) {
    console.error('[OpsLog] Gagal fetch channel ops:', err.message);
    return null;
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

    const bullets = data.items.map((item) => `• ${item}`).join('\n').slice(0, 3800);
    const embed = new EmbedBuilder()
      .setColor(0x57F287)
      .setTitle(`🚀 What's New — ${data.title || 'Moody Blues Update'}`)
      .setDescription(bullets)
      .setFooter({ text: `Release ${data.id} • Moody Blues` })
      .setTimestamp();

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
