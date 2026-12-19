// Kolam API key Gemini + rotasi round-robin.
//
// Dulu tugas ini dipegang n9router yang jalan di VPS. Sekarang bot menembak
// langsung ke endpoint Google yang formatnya kompatibel dengan OpenAI SDK,
// jadi tidak ada mesin perantara yang perlu dihidupkan.
//
// Perilaku yang dipertahankan dari n9router:
// - key dipakai bergantian (round-robin) supaya kuota gratis tiap key awet
// - key yang kena 429 diistirahatkan sebentar, request lompat ke key berikutnya
import OpenAI from 'openai';
import { ENV } from './env.js';
import { readDb, withDb } from './storage.js';

// Nama Stand, biar tampilan /keys tetap seperti dulu.
const STAND_NAMES = ['Highway Star', 'Metallica', 'Diver Down', 'Weather Report', 'Catch the Rainbow'];

const COOLDOWN_DEFAULT_MS = 60_000;
const COOLDOWN_AUTH_MS = 6 * 60 * 60_000;
const DAILY_LIMIT_DEFAULT = Number(process.env.GEMINI_DAILY_LIMIT) || 1000;
const MAX_5XX_PER_MODEL = 3;
const BACKOFF_5XX_BASE_MS = 1000;
const BACKOFF_5XX_MAX_MS = 5000;

// Fallback model otomatis saat model utama kena 5xx/overload atau semua key kena 429
// di endpoint Google (kuota tiap model terpisah). Tidak fallback ke flash-lite dari 3.8 agar kualitas tetap terjaga.
const MODEL_FALLBACKS = {
  'gemini-3.8-flash': ['gemini-3.6-flash'],
  'gemini-3.5-flash-lite': ['gemini-3.8-flash', 'gemini-3.6-flash'],
  'gemini-3.6-flash': ['gemini-3.8-flash'],
  'gemini-3.1-pro-preview': ['gemini-3.8-flash', 'gemini-3.6-flash'],
  'gemini-4-argon': ['gemini-3.8-flash', 'gemini-3.6-flash']
};

// Jalan terakhir khusus saat SEMUA model di atas kena 5xx/overload (bukan 429):
// jawaban dari flash-lite tetap lebih baik daripada error 503 ke user.
const LAST_RESORT_5XX_MODEL = 'gemini-3.5-flash-lite';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const isGoogleEndpoint = ENV.AI_BASE_URL.includes('generativelanguage.googleapis.com');

// Kuota harian gratis Gemini API reset tiap tengah malam waktu Pacific (America/Los_Angeles).
function quotaDateKey() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
}

function readDailyBucket(index) {
  const date = quotaDateKey();
  const usage = readDb().keyUsage;
  if (!usage || usage.date !== date) return { req: 0, tokens: 0, ok: 0, fail: 0 };
  return usage.byIndex?.[String(index)] || { req: 0, tokens: 0, ok: 0, fail: 0 };
}

function recordUsage(index, { ok, tokens = 0 }) {
  const date = quotaDateKey();
  withDb((db) => {
    if (!db.keyUsage || db.keyUsage.date !== date) {
      db.keyUsage = { date, byIndex: {} };
    }
    const k = String(index);
    const cur = db.keyUsage.byIndex[k] || { req: 0, tokens: 0, ok: 0, fail: 0 };
    cur.req += 1;
    cur.tokens += Number(tokens) || 0;
    if (ok) cur.ok += 1;
    else cur.fail += 1;
    db.keyUsage.byIndex[k] = cur;
    return db;
  });
}

const pool = ENV.GEMINI_API_KEYS.map((apiKey, i) => ({
  name: STAND_NAMES[i] || `Key #${i + 1}`,
  // maxRetries 0: kalau satu key kena 429, jangan diulang di key yang sama —
  // gunanya rotasi ini justru supaya langsung lompat ke key berikutnya.
  client: new OpenAI({ apiKey, baseURL: ENV.AI_BASE_URL, maxRetries: 0 }),
  lastUsedAt: null,
  lastError: null,
  cooldownUntil: 0,
  cooldownReason: null,
  modelCooldowns: {},
  recentTimestamps: []
}));

let cursor = 0;

// n9router memakai nama bergaya "gemini/gemini-2.5-pro". Google sendiri hanya
// mau "gemini-2.5-pro", jadi awalan providernya dibuang.
function normalizeModel(model) {
  if (!isGoogleEndpoint || typeof model !== 'string') return model;
  return model.includes('/') ? model.slice(model.indexOf('/') + 1) : model;
}

function isRateLimit(err) {
  return err?.status === 429 || /\b429\b/.test(err?.message || '');
}

function isKeyAuthError(err) {
  return err?.status === 401 || err?.status === 403;
}

function isServerError(err) {
  const status = err?.status;
  if (typeof status === 'number' && status >= 500) return true;
  if (/\b50[0234]\b/.test(err?.message || '')) return true;
  return ['ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN'].includes(err?.code);
}

// Selain 429, gangguan sementara di sisi server dan error auth/permission per-key
// (401/403) layak dicoba ke key lain. Prompt yang salah bentuk (400) akan gagal
// di semua key, jadi langsung dilempar.
function isWorthRetrying(err) {
  return isRateLimit(err) || isKeyAuthError(err) || isServerError(err);
}

function cooldownFor(err) {
  const suggested = /retry in ([\d.]+)s/i.exec(err?.message || '');
  if (suggested) return Math.ceil(parseFloat(suggested[1]) * 1000) + 1000;
  return COOLDOWN_DEFAULT_MS;
}

async function createCompletion(params) {
  if (pool.length === 0) {
    throw new Error('Tidak ada API key Gemini. Isi GEMINI_API_KEYS (dipisah koma) atau GEMINI_API_KEY.');
  }

  const primaryModel = normalizeModel(params.model);
  const modelsToTry =
    isGoogleEndpoint && MODEL_FALLBACKS[primaryModel]
      ? [primaryModel, ...MODEL_FALLBACKS[primaryModel]]
      : [primaryModel];
  const hasLastResort = isGoogleEndpoint && !modelsToTry.includes(LAST_RESORT_5XX_MODEL);

  const now = () => Date.now();
  let lastErr = null;

  for (let m = 0; m < modelsToTry.length; m++) {
    const model = modelsToTry[m];
    const body = { ...params, model };
    // gemini-3.5-flash-lite default minimal thinking; buang reasoning_effort saat fallback ke lite.
    if (m > 0 && model === 'gemini-3.5-flash-lite') {
      delete body.reasoning_effort;
    }

    let serverErrors = 0;
    let triedAny = false;

    // Satu putaran penuh untuk 429/401/403; untuk 5xx batasi MAX_5XX_PER_MODEL
    // dengan backoff singkat lalu pindah ke model fallback.
    const maxAttempts = Math.max(pool.length, MAX_5XX_PER_MODEL);
    const triedForNon5xx = new Set();

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const idx = (cursor + attempt) % pool.length;
      if (triedForNon5xx.has(idx)) continue;
      const entry = pool[idx];
      const curNow = now();
      if (entry.cooldownUntil > curNow) continue;
      if ((entry.modelCooldowns[model] || 0) > curNow) continue;

      triedAny = true;
      try {
        const res = await entry.client.chat.completions.create(body);
        const ts = now();
        entry.lastUsedAt = ts;
        entry.lastError = null;
        entry.cooldownReason = null;
        delete entry.modelCooldowns[model];
        entry.recentTimestamps.push(ts);
        entry.recentTimestamps = entry.recentTimestamps.filter((t) => ts - t < 60_000);
        recordUsage(idx, { ok: true, tokens: res?.usage?.total_tokens || 0 });
        cursor = (idx + 1) % pool.length;
        if (m > 0) {
          console.warn(`[AI] Fallback ke ${model} berhasil via Key "${entry.name}".`);
        }
        return res;
      } catch (err) {
        const ts = now();
        entry.lastUsedAt = ts;
        entry.lastError = err?.message || String(err);
        recordUsage(idx, { ok: false, tokens: 0 });
        // Jangan biarkan 403 dari 1 key mati menutupi 429 dari key sehat lainnya.
        if (!lastErr || !isKeyAuthError(err) || isKeyAuthError(lastErr)) {
          lastErr = err;
        }

        if (!isWorthRetrying(err)) throw err;
        if (isKeyAuthError(err)) {
          triedForNon5xx.add(idx);
          entry.cooldownUntil = ts + COOLDOWN_AUTH_MS;
          entry.cooldownReason = 'auth';
          cursor = (idx + 1) % pool.length;
          console.warn(`[AI] Key "${entry.name}" kena ${err.status} (${entry.lastError}), dilewati selama 6 jam.`);
        } else if (isRateLimit(err)) {
          triedForNon5xx.add(idx);
          const until = ts + cooldownFor(err);
          entry.modelCooldowns[model] = until;
          cursor = (idx + 1) % pool.length;
          console.warn(`[AI] Key "${entry.name}" (${model}) kena 429, diistirahatkan sampai ${new Date(until).toISOString()}.`);
        } else if (isServerError(err)) {
          serverErrors += 1;
          console.warn(
            `[AI] Key "${entry.name}" (${model}) kena ${err.status || err.code || '5xx'} (${entry.lastError}) — percobaan ${serverErrors}/${MAX_5XX_PER_MODEL}.`
          );
          if (serverErrors >= MAX_5XX_PER_MODEL) {
            cursor = (idx + 1) % pool.length;
            break;
          }
          const backoff = Math.min(BACKOFF_5XX_MAX_MS, BACKOFF_5XX_BASE_MS * 2 ** (serverErrors - 1));
          await sleep(backoff + Math.floor(Math.random() * 500));
        }
      }
    }

    // Lanjut ke model fallback jika model ini kena 5xx ATAU semua key sehat sedang kena 429 pada model ini.
    const shouldTryNextModel =
      !triedAny || (lastErr && (isServerError(lastErr) || isRateLimit(lastErr)));
    if (!shouldTryNextModel) break;
    // Semua model normal habis dan error terakhir 5xx: tambahkan flash-lite sebagai jalan terakhir.
    if (m + 1 === modelsToTry.length && hasLastResort && lastErr && isServerError(lastErr)) {
      modelsToTry.push(LAST_RESORT_5XX_MODEL);
    }
    if (m + 1 < modelsToTry.length) {
      console.warn(`[AI] Model ${model} tidak tersedia (rate-limit/5xx), mencoba fallback ke ${modelsToTry[m + 1]}...`);
      await sleep(300);
    }
  }

  // Semua key habis atau sedang istirahat.
  if (lastErr) throw lastErr;
  const soonestList = pool.map((e) => {
    const modelWait = Math.min(...modelsToTry.map((mod) => e.modelCooldowns[mod] || 0));
    return Math.max(e.cooldownUntil || 0, modelWait);
  });
  const soonest = Math.min(...soonestList);
  const waitSec = Math.max(0, Math.ceil((soonest - Date.now()) / 1000));
  const err = new Error(`Semua ${pool.length} API key sedang kena rate limit. Coba lagi dalam ${waitSec} detik.`);
  err.status = 429;
  throw err;
}

// Bentuknya sengaja dibuat sama dengan client OpenAI supaya pemanggil lama
// (mb01, sports-reminder, webhook) tidak perlu diubah cara pakainya.
export const openai = {
  chat: { completions: { create: createCompletion } }
};

export function getKeyPoolStatus() {
  const now = Date.now();
  return {
    baseURL: ENV.AI_BASE_URL,
    quotaDate: quotaDateKey(),
    dailyLimit: DAILY_LIMIT_DEFAULT,
    total: pool.length,
    nextIndex: pool.length ? cursor % pool.length : 0,
    keys: pool.map((e, i) => {
      const daily = readDailyBucket(i);
      const total = daily.ok + daily.fail;
      const rpm = e.recentTimestamps.filter((t) => now - t < 60_000).length;
      const activeModelUntil = Math.max(0, ...Object.values(e.modelCooldowns || {}));
      const effectiveUntil = Math.max(e.cooldownUntil || 0, activeModelUntil);
      const isAuthBlocked = (e.cooldownUntil || 0) > now && e.cooldownReason === 'auth';
      return {
        index: i,
        name: e.name,
        rateLimited: effectiveUntil > now,
        cooldownUntil: effectiveUntil,
        cooldownReason: isAuthBlocked ? 'auth' : effectiveUntil > now ? 'rate_limit' : null,
        lastUsedAt: e.lastUsedAt,
        lastError: e.lastError,
        ok: daily.ok,
        fail: daily.fail,
        todayReq: daily.req,
        todayTokens: daily.tokens,
        rpm,
        successRate: total === 0 ? 100 : (daily.ok / total) * 100
      };
    })
  };
}
