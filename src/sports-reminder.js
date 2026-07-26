import cron from 'node-cron';
import { EmbedBuilder } from 'discord.js';
import { openai } from './mb01.js';
import { executeMB01Tool } from './discord-tools.js';
import { readDb, withDb } from './storage.js';

const TZ = 'Asia/Jakarta';
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const CHANNEL_ID = '1513124311710302291';
const USER_PING = '<@419213146209779713>';
const LEAD_MS = 15 * 60 * 1000;
// Dua entri dianggap event yang sama kalau jam mulainya beda < 1 jam.
const DEDUPE_WINDOW_MS = 60 * 60 * 1000;
const MAX_EVENTS_PER_RUN = 10;

let cronTask = null;
let checking = false;
// Hanya in-memory: mati saat restart supaya jadwal yang hilang bisa dipasang ulang.
const pending = [];

// Tanggal "hari ini" menurut WIB, bukan menurut jam server (VPS = UTC).
function wibDateString(date = new Date()) {
  return new Date(date.getTime() + WIB_OFFSET_MS).toISOString().split('T')[0];
}

function wibClockString(date = new Date()) {
  return new Date(date.getTime() + WIB_OFFSET_MS).toISOString().slice(11, 16);
}

function formatWIB(ms) {
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: TZ,
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(new Date(ms)) + ' WIB';
}

// Kalau AI tidak menuliskan offset, anggap waktunya sudah WIB.
function parseEventTime(raw) {
  if (typeof raw !== 'string') return NaN;
  const s = raw.trim();
  if (!s) return NaN;
  const hasZone = /(Z|[+-]\d{2}:?\d{2})$/.test(s);
  return new Date(hasZone ? s : `${s.replace(' ', 'T')}+07:00`).getTime();
}

function extractJsonArray(text) {
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start === -1 || end <= start) return null;
  const slice = text
    .slice(start, end + 1)
    // Model kadang membocorkan literal Python dari hasil tool.
    .replace(/\bTrue\b/g, 'true')
    .replace(/\bFalse\b/g, 'false')
    .replace(/\bNone\b/g, 'null');
  try {
    const parsed = JSON.parse(slice);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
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

  await channel.send({ embeds: [embed] }).catch(console.error);
}

async function fetchScheduleFromAI(todayDate) {
  const now = new Date();

  const prompt = `Anda adalah asisten olahraga cerdas. Waktu sekarang: ${todayDate} pukul ${wibClockString(now)} WIB (UTC+7).
Tugas Anda mencari jadwal HARI INI menurut kalender WIB (${todayDate}) untuk 4 entitas berikut:
1. Moto3
2. F1 (Formula 1)
3. Tim sepak bola Liverpool FC
4. Tim Nasional (Timnas) Sepak Bola Indonesia

Panggil 'search_web' minimal satu kali TERPISAH untuk setiap entitas di atas, memakai kata kunci spesifik entitas itu plus tanggal ${todayDate}. Cari jadwal terbaru HARI INI saja.

ATURAN PALING PENTING - JANGAN MENGARANG:
- Masukkan sebuah event HANYA jika jam mulainya tertulis eksplisit di hasil pencarian.
- Dilarang menebak, membulatkan, atau memakai jam "biasanya". Kalau hasil pencarian tidak menyebut jam yang jelas, KOSONGKAN entitas itu.
- Entitas yang tidak bertanding hari ini, atau yang jamnya tidak ketemu, TIDAK BOLEH dimasukkan ke array. Array kosong adalah jawaban yang benar dan dapat diterima.
- Setiap event wajib menyertakan "source", yaitu URL hasil pencarian tempat jam itu tertulis. Tanpa sumber, event akan dibuang.

PENTING soal waktu: semua jadwal harus dikonversi ke WIB (Asia/Jakarta, UTC+7) dan ditulis dengan offset +07:00. Jangan pakai UTC/GMT/CET/WIB tanpa offset.
Setelah selesai mencari, kembalikan HANYA array JSON mentah tanpa blok markdown (\`\`\`json) dan tanpa kalimat lain.
Format obyek JSON di dalam array:
{ "sport": "Kategori (contoh: F1/Liverpool)", "event": "Nama Event lengkap", "time": "Waktu mulai WIB dalam ISO 8601 dengan offset +07:00 (contoh: ${todayDate}T21:00:00+07:00)", "source": "URL sumber jam tersebut" }

Jika tidak ada jadwal sama sekali hari ini, kembalikan [].`;

  const tools = [
    {
      type: 'function',
      function: {
        name: 'search_web',
        description: 'Lakukan pencarian web Google.',
        parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }
      }
    }
  ];

  const messages = [{ role: 'user', content: prompt }];
  let data = null;

  // Empat entitas dicari terpisah, jadi butuh ruang giliran lebih banyak.
  // Aman karena hasilnya di-cache: pencarian penuh cuma sekali per hari.
  for (let i = 0; i < 10; i++) {
    const res = await createCompletion({
      model: 'gemini/gemini-2.5-flash-lite',
      messages,
      tools,
      temperature: 0.1
    });

    const msg = res.choices[0].message;
    messages.push(msg);

    if (msg.tool_calls && msg.tool_calls.length > 0) {
      for (const call of msg.tool_calls) {
        if (call.function.name === 'search_web') {
          let toolRes;
          try {
            toolRes = await executeMB01Tool('search_web', JSON.parse(call.function.arguments), {});
          } catch (e) {
            toolRes = { error: e.message };
          }
          messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(toolRes) });
        } else {
          messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify({ error: 'tool tidak tersedia' }) });
        }
      }
      continue;
    }

    if (msg.content) {
      data = extractJsonArray(msg.content);
      if (data) break;
      console.warn('[SportsReminder] Balasan AI bukan array JSON, minta ulang.');
      messages.push({ role: 'user', content: 'Balas ULANG hanya dengan array JSON mentah sesuai format, tanpa teks lain.' });
    }
  }

  if (!data) return null;

  const events = [];
  for (const item of data.slice(0, MAX_EVENTS_PER_RUN)) {
    if (!item?.sport || !item?.event) continue;
    const time = parseEventTime(item.time);
    if (isNaN(time)) {
      console.warn(`[SportsReminder] Waktu tidak valid untuk ${item.event}: ${item.time}`);
      continue;
    }
    // Tanpa sumber, jam itu kemungkinan besar karangan model, bukan hasil baca jadwal.
    const source = typeof item.source === 'string' ? item.source.trim() : '';
    if (!/^https?:\/\/\S+|\w+\.\w{2,}/.test(source)) {
      console.warn(`[SportsReminder] Buang "${item.event}", tanpa sumber yang sah: ${JSON.stringify(item.source ?? null)}`);
      continue;
    }

    const entry = { sport: String(item.sport), sportKey: normalizeSport(item.sport), event: String(item.event), time, source };
    // AI kadang mengulang event yang sama dalam satu balasan.
    if (events.some((e) => isSameEvent({ sport: e.sportKey, time: e.time }, { sport: entry.sportKey, time }))) {
      console.log(`[SportsReminder] Lewati duplikat dalam satu batch: ${entry.event}`);
      continue;
    }
    events.push(entry);
  }
  return events;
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

// Jawaban AI tidak konsisten antar panggilan (jam event bisa geser berjam-jam),
// jadi hasil pertama di hari WIB itu dikunci dan dipakai ulang sampai ganti hari.
async function getTodaySchedule(todayDate) {
  const cached = readCachedSchedule(todayDate);
  if (cached) {
    console.log(`[SportsReminder] Pakai jadwal tersimpan untuk ${todayDate} (${cached.length} event).`);
    return cached;
  }

  const fresh = await fetchScheduleFromAI(todayDate);
  if (!fresh) {
    // Jangan simpan kegagalan; biar percobaan berikutnya tanya lagi.
    console.warn('[SportsReminder] Tidak mendapat array JSON jadwal.');
    return null;
  }

  writeCachedSchedule(todayDate, fresh);
  console.log(`[SportsReminder] Jadwal ${todayDate} disimpan (${fresh.length} event).`);
  return fresh;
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

  // Run once on startup just to be sure we don't miss today's events if bot restarts
  console.log('[SportsReminder] Running startup schedule check...');
  checkSchedule(client);
}
