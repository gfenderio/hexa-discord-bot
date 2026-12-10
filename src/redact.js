// Last-line outbound redaction (terinspirasi dari kurisu/redact.py):
// memastikan token & API key milik bot tidak pernah bocor keluar ke Discord.
import { ENV } from './env.js';

const MARK = '‹redacted›';
const MIN_LEN = 8;

const secrets = [
  ENV.DISCORD_TOKEN,
  ...ENV.GEMINI_API_KEYS,
  (process.env.GITHUB_WEBHOOK_SECRET || '').trim(),
  (process.env.DATABASE_URL || '').trim(),
  (process.env.GOOGLE_CALENDAR_ICAL_URL || '').trim(),
  (process.env.DOTA_WEBHOOK_URL || '').trim()
]
  .filter((v) => typeof v === 'string' && v.length >= MIN_LEN)
  .sort((a, b) => b.length - a.length);

export function scrub(text) {
  if (!text || typeof text !== 'string') return text;
  let out = text;
  for (const secret of secrets) {
    if (out.includes(secret)) {
      out = out.split(secret).join(MARK);
    }
  }
  return out;
}
