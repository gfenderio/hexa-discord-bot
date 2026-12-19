import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const { Pool } = pg;

const dataDir = path.resolve('.data');
const dbPath = path.join(dataDir, 'db.json');

const DEFAULT_DB = {
  todos: {},
  notes: {},
  standups: {},
  config: {},
  mb01Threads: {},
  memories: [],
  personalReminders: [],
  lastAnnouncedRelease: null
};

let pool = null;
let cache = null;
let mode = 'local-file';
let writeQueue = Promise.resolve();
// Debounce penulisan ke Postgres: cache di memori selalu langsung ter-update, tapi
// upsert JSONB seluruh state cukup sekali per jendela ini (bukan per AI request/pesan).
const PG_FLUSH_DELAY_MS = 1500;
let flushTimer = null;
let dirty = false;

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function normalize(raw) {
  return { ...clone(DEFAULT_DB), ...(raw && typeof raw === 'object' ? raw : {}) };
}

function ensureLocalDb() {
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  if (!fs.existsSync(dbPath)) {
    fs.writeFileSync(dbPath, JSON.stringify(DEFAULT_DB, null, 2), 'utf8');
  }
}

function readLocalDb() {
  ensureLocalDb();
  return normalize(JSON.parse(fs.readFileSync(dbPath, 'utf8')));
}

function writeLocalDb(next) {
  ensureLocalDb();
  fs.writeFileSync(dbPath, JSON.stringify(next, null, 2), 'utf8');
}

/**
 * Muat state sekali saat boot ke memori.
 * Jika DATABASE_URL (Heroku Postgres) tersedia, semua read/write akan sinkron
 * di memori lalu disinkronkan ke Postgres di latar belakang agar tahan restart.
 */
export async function initStorage() {
  const databaseUrl = (process.env.DATABASE_URL || '').trim();
  if (!databaseUrl) {
    cache = readLocalDb();
    mode = 'local-file';
    console.log('[Storage] Menggunakan file lokal (.data/db.json) — DATABASE_URL belum diset.');
    return;
  }

  try {
    const isLocal = /localhost|127\.0\.0\.1/i.test(databaseUrl);
    pool = new Pool({
      connectionString: databaseUrl,
      ssl: isLocal ? false : { rejectUnauthorized: false },
      max: 3
    });

    await pool.query(`
      CREATE TABLE IF NOT EXISTS bot_state (
        id TEXT PRIMARY KEY,
        data JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const res = await pool.query('SELECT data FROM bot_state WHERE id = $1', ['main']);
    if (res.rows.length > 0) {
      cache = normalize(res.rows[0].data);
      console.log(`[Storage] Terhubung ke Postgres (memuat ${cache.memories.length} memori, ${Object.keys(cache.mb01Threads).length} thread).`);
    } else {
      cache = clone(DEFAULT_DB);
      await pool.query(
        'INSERT INTO bot_state (id, data, updated_at) VALUES ($1, $2::jsonb, NOW()) ON CONFLICT (id) DO NOTHING',
        ['main', JSON.stringify(cache)]
      );
      console.log('[Storage] Terhubung ke Postgres (inisialisasi state baru).');
    }
    mode = 'postgres';
  } catch (err) {
    console.error('[Storage] Gagal koneksi Postgres, fallback ke file lokal:', err.message);
    if (pool) {
      await pool.end().catch(() => {});
      pool = null;
    }
    cache = readLocalDb();
    mode = 'local-file';
  }
}

export function storageStatus() {
  return mode;
}

export function readDb() {
  if (cache) return clone(cache);
  cache = readLocalDb();
  return clone(cache);
}

function flushToPostgres() {
  flushTimer = null;
  if (!dirty || mode !== 'postgres' || !pool) return writeQueue;
  dirty = false;
  const payload = JSON.stringify(cache);
  writeQueue = writeQueue
    .then(() =>
      pool.query(
        `INSERT INTO bot_state (id, data, updated_at)
         VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
        ['main', payload]
      )
    )
    .catch((err) => {
      dirty = true;
      if (!flushTimer) flushTimer = setTimeout(flushToPostgres, PG_FLUSH_DELAY_MS * 10);
      console.error('[Storage] Gagal simpan ke Postgres:', err.message);
    });
  return writeQueue;
}

/** Paksa semua perubahan tertunda tersimpan (dipanggil saat SIGTERM/shutdown). */
export async function flushStorage() {
  if (flushTimer) clearTimeout(flushTimer);
  await flushToPostgres();
}

export function writeDb(next) {
  const normalized = normalize(next);
  cache = normalized;

  if (mode === 'postgres' && pool) {
    dirty = true;
    if (!flushTimer) flushTimer = setTimeout(flushToPostgres, PG_FLUSH_DELAY_MS);
  } else {
    writeLocalDb(normalized);
  }
}

export function withDb(mutator) {
  const db = readDb();
  const next = mutator(db) ?? db;
  writeDb(next);
  return next;
}
