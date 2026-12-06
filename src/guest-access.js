// Rate-limiter untuk member non-owner (5 req/menit) + alur persetujuan Owner yang aman:
// - Grant Owner dibatasi hard-cap (+20 request selama 30 menit, bukan unlimited)
// - Bisa dicabut kapan saja lewat tombol "Cabut Akses"
// - In-flight lock: maks 1 request aktif bersamaan per member tamu (anti-flood paralel)
const WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_MINUTE = 5;
const GRANT_DURATION_MS = 30 * 60_000;
const GRANT_MAX_REQUESTS = 20;
const PROMPT_COOLDOWN_MS = 60_000;

/** @type {Map<string, number[]>} */
const hits = new Map();
/** @type {Map<string, { until: number, remaining: number }>} */
const grants = new Map();
/** @type {Map<string, number>} */
const lastPromptAt = new Map();
/** @type {Set<string>} */
const inFlight = new Set();

export function isValidDiscordId(id) {
  return typeof id === 'string' && /^\d{17,20}$/.test(id);
}

export function acquireGuestSlot(userId) {
  if (inFlight.has(userId)) return false;
  inFlight.add(userId);
  return true;
}

export function releaseGuestSlot(userId) {
  inFlight.delete(userId);
}

export function grantAccess(userId, { durationMs = GRANT_DURATION_MS, maxRequests = GRANT_MAX_REQUESTS } = {}) {
  const until = Date.now() + durationMs;
  grants.set(userId, { until, remaining: maxRequests });
  lastPromptAt.delete(userId);
  return { until, remaining: maxRequests };
}

export function revokeAccess(userId) {
  grants.delete(userId);
}

/**
 * Cek apakah member boleh memproses request sekarang.
 * Mengembalikan:
 * - { allowed: true, remaining, granted }
 * - { allowed: false, shouldPromptOwner, retryAfterSec }
 */
export function checkGuestLimit(userId) {
  const now = Date.now();
  const grant = grants.get(userId);
  if (grant) {
    if (grant.until > now && grant.remaining > 0) {
      grant.remaining -= 1;
      if (grant.remaining <= 0) {
        // Begitu kuota +20 habis, tandai window saat ini penuh agar request berikutnya
        // langsung memunculkan prompt persetujuan Owner lagi.
        grants.delete(userId);
        hits.set(userId, Array(MAX_REQUESTS_PER_MINUTE).fill(now));
      }
      return { allowed: true, remaining: grant.remaining, granted: true };
    }
    grants.delete(userId);
  }

  const prev = (hits.get(userId) || []).filter((t) => now - t < WINDOW_MS);
  if (prev.length < MAX_REQUESTS_PER_MINUTE) {
    prev.push(now);
    hits.set(userId, prev);
    return {
      allowed: true,
      remaining: MAX_REQUESTS_PER_MINUTE - prev.length,
      granted: false
    };
  }

  const oldest = prev[0] || now;
  const retryAfterSec = Math.max(1, Math.ceil((oldest + WINDOW_MS - now) / 1000));
  const lastPrompt = lastPromptAt.get(userId) || 0;
  const shouldPromptOwner = now - lastPrompt >= PROMPT_COOLDOWN_MS;
  if (shouldPromptOwner) {
    lastPromptAt.set(userId, now);
  }

  return { allowed: false, shouldPromptOwner, retryAfterSec };
}

export const GUEST_LIMIT_CONFIG = {
  maxPerMinute: MAX_REQUESTS_PER_MINUTE,
  grantMinutes: Math.round(GRANT_DURATION_MS / 60_000),
  grantMaxRequests: GRANT_MAX_REQUESTS
};
