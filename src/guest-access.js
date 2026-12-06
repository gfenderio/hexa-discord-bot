// Rate-limiter untuk member non-owner (5 req/menit) + alur persetujuan Owner via tombol Discord.
const WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_MINUTE = 5;
const GRANT_DURATION_MS = 30 * 60_000; // 30 menit akses bebas limit setelah disetujui Owner
const PROMPT_COOLDOWN_MS = 60_000; // cegah spam ping ke Owner jika member tetap mengirim pesan

/** @type {Map<string, number[]>} */
const hits = new Map();
/** @type {Map<string, number>} */
const grants = new Map();
/** @type {Map<string, number>} */
const lastPromptAt = new Map();

export function hasActiveGrant(userId) {
  const until = grants.get(userId) || 0;
  if (until > Date.now()) return true;
  if (until) grants.delete(userId);
  return false;
}

export function grantAccess(userId, durationMs = GRANT_DURATION_MS) {
  const until = Date.now() + durationMs;
  grants.set(userId, until);
  hits.delete(userId);
  return until;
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
  if (hasActiveGrant(userId)) {
    return { allowed: true, remaining: Infinity, granted: true };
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
  grantMinutes: Math.round(GRANT_DURATION_MS / 60_000)
};
