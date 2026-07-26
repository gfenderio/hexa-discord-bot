import cron from 'node-cron';
import { EmbedBuilder } from 'discord.js';
import { openai } from './mb01.js';
import { readDb, withDb } from './storage.js';
import { fetchSchedule, wibDateString } from './sports-sources.js';
import { escapeHtml, sendTelegram, telegramEnabled } from './telegram.js';

const TZ = 'Asia/Jakarta';
const CHANNEL_ID = '1513124311710302291';
const USER_PING = '<@419213146209779713>';
const LEAD_MS = 15 * 60 * 1000;
// Dua entri dianggap event yang sama kalau jam mulainya beda < 1 jam.
const DEDUPE_WINDOW_MS = 60 * 60 * 1000;

let cronTask = null;
let checking = false;
// Hanya in-memory: mati saat restart supaya jadwal yang hilang bisa dipasang ulang.
const pending = [];

function formatWIB(ms) {
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: TZ,
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(new Date(ms)) + ' WIB';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Kuota Gemini free tier sering 429; retry dengan delay yang disarankan API.
async function createCompletion(params, { retries = 3 } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await openai.chat.completions.create(params);
    } catch (e) {
      lastErr = e;
      const is429 = e?.status === 429 || /\b429\b/.test(e?.message || '');
      if (!is429 || attempt === retries) throw e;
      const suggested = /retry in ([\d.]+)s/i.exec(e?.message || '');
      const waitMs = suggested ? Math.ceil(parseFloat(suggested[1]) * 1000) + 1000 : 15000 * (attempt + 1);
      console.warn(`[SportsReminder] 429, retry ${attempt + 1}/${retries} in ${waitMs} ms.`);
      await sleep(waitMs);
    }
  }
  throw lastErr;
}

// Nama event dari AI tidak stabil ("F1 GP Belgia 2026" vs "F1 Grand Prix Belgia"),
// jadi identitas event = olahraga (dinormalisasi) + jam mulai yang berdekatan.
// Urutan penting: cek yang spesifik dulu. Kalau F1 didahulukan, "Moto3 GP Inggris"
// dan "MotoGP" ikut tersambar pola GP/grand prix lalu dianggap event F1.
const SPORT_ALIASES = [
  [/moto\s*3/, 'moto3'],
  [/moto\s*gp/, 'motogp'],
  [/liverpool|lfc|the\s*reds/, 'liverpool'],
  [/timnas|indonesia|garuda/, 'timnas'],
  [/\bf1\b|formula\s*1|grand\s*prix|\bgp\b/, 'f1']
];

function normalizeSport(raw) {
  const s = String(raw ?? '').toLowerCase().trim();
  for (const [pattern, name] of SPORT_ALIASES) {
    if (pattern.test(s)) return name;
  }
  return s.replace(/[^a-z0-9]/g, '') || 'lainnya';
}

function isSameEvent(a, b) {
  return a.sport === b.sport && Math.abs(a.time - b.time) <= DEDUPE_WINDOW_MS;
}

function readSentRecords() {
  const db = readDb();
  const list = db.sportsReminders;
  return Array.isArray(list) ? list.filter((r) => r && typeof r.time === 'number') : [];
}

function alreadySent(record) {
  return readSentRecords().some((r) => isSameEvent(r, record));
}

function markSent(record) {
  const cutoff = Date.now() - 3 * 24 * 60 * 60 * 1000;
  withDb((db) => {
    const prev = Array.isArray(db.sportsReminders) ? db.sportsReminders : [];
    const kept = prev.filter((r) => r && typeof r.sentAt === 'number' && r.sentAt >= cutoff);
    if (!kept.some((r) => isSameEvent(r, record))) {
      kept.push({ ...record, sentAt: Date.now() });
    }
    db.sportsReminders = kept;
    return db;
  });
}

async function generateAICheer(sportName) {
  try {
    const res = await createCompletion({
      model: 'gemini/gemini-2.5-flash-lite',
      messages: [{
        role: 'user',
        content: `Buatkan 1 kalimat semangat super heboh dan gaul untuk mendukung ${sportName} yang akan tanding 15 menit lagi! Fokus ke tokoh utama jika ada (misal: Max Verstappen untuk F1, Veda Pratama untuk Moto3, atau secara umum untuk Liverpool/Timnas). Maks 15 kata, gunakan emoji yang relevan, jangan berikan awalan/akhiran tambahan.`
      }],
      temperature: 0.9
    }, { retries: 1 });
    return '\n\n' + res.choices[0].message.content.trim();
  } catch (e) {
    console.error('[SportsReminder] Failed to generate AI cheer:', e.message);
    return '\n\n🔥 Ayo semangat bertanding!';
  }
}

async function sendReminder(channel, item, eventTime, record, immediate) {
  // Tandai duluan, sebelum await apa pun, supaya dua timer yang berbarengan tidak dobel kirim.
  if (alreadySent(record)) return;
  markSent(record);

  const cheer = await generateAICheer(item.sport);
  const when = immediate
    ? 'akan **SEGERA DIMULAI**'
    : 'akan dimulai dalam **15 menit**';

  const embed = new EmbedBuilder()
    .setColor('#ff0000')
    .setTitle(`🚨 PENGINGAT OLAHRAGA: ${item.sport}`)
    .setDescription(`Halo ${USER_PING}!\n**${item.event}** ${when}! Bersiap-siap!${cheer}`)
    .addFields({ name: 'Jadwal Mulai', value: formatWIB(eventTime), inline: true })
    .setTimestamp(eventTime);

  // Judul jadi tautan ke sumber jamnya, supaya gampang dicek kalau terasa meleset.
  if (/^https?:\/\//.test(item.source ?? '')) embed.setURL(item.source);

  await channel.send({ embeds: [embed] }).catch(console.error);

  // Telegram dapat isi yang sama. Kegagalannya tidak boleh mengganggu Discord,
  // dan markSent() sudah jalan duluan jadi tidak ada risiko kirim ganda.
  const plainWhen = immediate ? 'akan <b>SEGERA DIMULAI</b>' : 'akan dimulai dalam <b>15 menit</b>';
  const link = /^https?:\/\//.test(item.source ?? '')
    ? `\n<a href="${escapeHtml(item.source)}">sumber jadwal</a>`
    : '';
  await sendTelegram(
    `🚨 <b>PENGINGAT OLAHRAGA: ${escapeHtml(item.sport)}</b>\n\n` +
    `<b>${escapeHtml(item.event)}</b> ${plainWhen}! Bersiap-siap!\n` +
    `🕒 ${escapeHtml(formatWIB(eventTime))}` +
    `${cheer ? '\n' + escapeHtml(cheer.trim()) : ''}${link}`
  );
}

async function fetchTodaySchedule(todayDate) {
  const { events, complete } = await fetchSchedule(todayDate);

  const out = [];
  for (const item of events) {
    const entry = {
      sport: item.sport,
      sportKey: normalizeSport(item.sport),
      event: item.event,
      time: item.time,
      source: item.source
    };
    // Satu pertandingan bisa muncul dari dua sumber sekaligus.
    if (out.some((e) => isSameEvent({ sport: e.sportKey, time: e.time }, { sport: entry.sportKey, time: entry.time }))) continue;
    out.push(entry);
  }
  return { events: out, complete };
}

function readCachedSchedule(todayDate) {
  const cache = readDb().sportsSchedule;
  if (!cache || cache.date !== todayDate || !Array.isArray(cache.events)) return null;
  return cache.events.filter((e) => e && typeof e.time === 'number' && e.event);
}

function writeCachedSchedule(todayDate, events) {
  withDb((db) => {
    db.sportsSchedule = { date: todayDate, fetchedAt: Date.now(), events };
    return db;
  });
}

// Cache menghemat panggilan API dan menjaga jam tetap sama setelah restart.
async function getTodaySchedule(todayDate) {
  const cached = readCachedSchedule(todayDate);
  if (cached) {
    console.log(`[SportsReminder] Pakai jadwal tersimpan untuk ${todayDate} (${cached.length} event).`);
    return cached;
  }

  let fresh;
  try {
    fresh = await fetchTodaySchedule(todayDate);
  } catch (e) {
    console.error('[SportsReminder] Gagal mengambil jadwal:', e.message);
    return null;
  }

  // Hasil separuh jadi tidak dikunci; biar percobaan berikutnya melengkapi.
  if (!fresh.complete) {
    console.warn(`[SportsReminder] Sebagian sumber gagal, jadwal ${todayDate} tidak disimpan.`);
    return fresh.events;
  }

  writeCachedSchedule(todayDate, fresh.events);
  console.log(`[SportsReminder] Jadwal ${todayDate} disimpan (${fresh.events.length} event).`);
  return fresh.events;
}

async function checkSchedule(client) {
  // Cek startup dan cron harian bisa bertabrakan; satu jalan dulu, sisanya dilewat.
  if (checking) {
    console.log('[SportsReminder] Pengecekan lain masih jalan, dilewat.');
    return;
  }
  checking = true;
  try {
    const channel = client.channels.cache.get(CHANNEL_ID) || await client.channels.fetch(CHANNEL_ID);
    if (!channel) return;

    const todayDate = wibDateString();
    const events = await getTodaySchedule(todayDate);
    if (!events) return;

    for (const item of events) {
      const eventTime = item.time;
      const record = { sport: item.sportKey, time: eventTime, event: item.event };

      // Timer hilang saat restart, jadi pending hanya in-memory; sent tersimpan di
      // .data/db.json supaya restart tidak mengirim ulang yang sudah dikirim.
      if (pending.some((p) => isSameEvent(p, record))) continue;
      if (alreadySent(record)) {
        console.log(`[SportsReminder] Lewati, sudah pernah dikirim: ${item.event}`);
        continue;
      }

      const waitMs = eventTime - LEAD_MS - Date.now();

      if (waitMs > 0 && waitMs < 24 * 60 * 60 * 1000) {
        pending.push(record);
        console.log(`[SportsReminder] Scheduled ${item.event} (${formatWIB(eventTime)}) in ${waitMs} ms.`);
        setTimeout(() => {
          const i = pending.indexOf(record);
          if (i !== -1) pending.splice(i, 1);
          sendReminder(channel, item, eventTime, record, false).catch(console.error);
        }, waitMs);
      } else if (waitMs <= 0 && eventTime > Date.now()) {
        // Sudah kurang dari 15 menit ke start, kirim sekarang.
        await sendReminder(channel, item, eventTime, record, true);
      }
    }
  } catch (e) {
    console.error('[SportsReminder] Error:', e.message);
  } finally {
    checking = false;
  }
}

export function startSportsReminder(client) {
  // Kalau dipanggil dua kali, jangan tinggalkan cron lama yang masih hidup.
  if (cronTask) {
    cronTask.stop();
    cronTask = null;
  }

  // Setiap hari 00:15 WIB (server VPS jalan di UTC, jadi timezone wajib dieksplisitkan).
  cronTask = cron.schedule('15 0 * * *', () => {
    console.log('[SportsReminder] Running daily schedule check (WIB)...');
    checkSchedule(client);
  }, { timezone: TZ, noOverlap: true });

  console.log(`[SportsReminder] Notifikasi Telegram: ${telegramEnabled() ? 'aktif' : 'nonaktif (TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID belum diisi)'}`);

  // Run once on startup just to be sure we don't miss today's events if bot restarts
  console.log('[SportsReminder] Running startup schedule check...');
  checkSchedule(client);
}
