// Reminder pribadi persisten (tersimpan di Heroku Postgres lewat storage.js)
// + generator link 1-klik Google Calendar + pembaca opsional iCal Google Calendar.
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import { readDb, withDb } from './storage.js';
import { OPS_CHANNEL_ID } from './ops-log.js';

const TZ = 'Asia/Jakarta';
const OWNER_ID = process.env.OWNER_ID || '419213146209779713';

let timer = null;

export function formatWIB(ms) {
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: TZ,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  }).format(new Date(ms)) + ' WIB';
}

function toGCalStamp(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

export function buildGoogleCalendarUrl({ title, timeMs, durationMin = 60, notes = '' }) {
  const start = toGCalStamp(timeMs);
  const end = toGCalStamp(timeMs + durationMin * 60 * 1000);
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: title,
    dates: `${start}/${end}`,
    details: notes || 'Reminder dibuat lewat Moody Blues Discord Bot'
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

export function addPersonalReminder({ title, timeMs, notes = '', channelId }) {
  let saved = null;
  withDb((db) => {
    db.personalReminders ??= [];
    const nextId = db.personalReminders.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0) + 1;
    saved = {
      id: nextId,
      title: String(title).trim().slice(0, 200),
      notes: String(notes || '').trim().slice(0, 500),
      timeMs,
      channelId: channelId || OPS_CHANNEL_ID,
      userId: OWNER_ID,
      createdAt: new Date().toISOString()
    };
    db.personalReminders.push(saved);
    db.personalReminders.sort((a, b) => a.timeMs - b.timeMs);
    return db;
  });
  return {
    ...saved,
    timeWIB: formatWIB(saved.timeMs),
    googleCalendarUrl: buildGoogleCalendarUrl(saved)
  };
}

export function listPersonalReminders() {
  const list = Array.isArray(readDb().personalReminders) ? readDb().personalReminders : [];
  return list
    .filter((r) => r && typeof r.timeMs === 'number')
    .sort((a, b) => a.timeMs - b.timeMs)
    .map((r) => ({
      id: r.id,
      title: r.title,
      notes: r.notes || '',
      timeWIB: formatWIB(r.timeMs),
      googleCalendarUrl: buildGoogleCalendarUrl(r)
    }));
}

export function deletePersonalReminder(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const removed = [];
  withDb((db) => {
    const prev = Array.isArray(db.personalReminders) ? db.personalReminders : [];
    const kept = [];
    for (const r of prev) {
      if (String(r.id) === q || String(r.title || '').toLowerCase().includes(q)) {
        removed.push(r);
      } else {
        kept.push(r);
      }
    }
    db.personalReminders = kept;
    return db;
  });
  return removed;
}

// Parser iCal ringan (tanpa dependency tambahan) untuk GOOGLE_CALENDAR_ICAL_URL opsional.
function parseIcalDate(raw) {
  if (!raw) return NaN;
  const val = raw.trim();
  // Format UTC: 20261206T130000Z
  const utc = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(val);
  if (utc) return Date.UTC(+utc[1], +utc[2] - 1, +utc[3], +utc[4], +utc[5], +utc[6]);
  // Format local/floating atau TZID (asumsikan WIB +07:00)
  const local = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(val);
  if (local) return Date.parse(`${local[1]}-${local[2]}-${local[3]}T${local[4]}:${local[5]}:${local[6]}+07:00`);
  // Format all-day: 20261206
  const day = /^(\d{4})(\d{2})(\d{2})$/.exec(val);
  if (day) return Date.parse(`${day[1]}-${day[2]}-${day[3]}T00:00:00+07:00`);
  return NaN;
}

export async function fetchGoogleCalendarEvents(daysAhead = 7) {
  const icalUrl = (process.env.GOOGLE_CALENDAR_ICAL_URL || '').trim();
  if (!icalUrl) {
    return {
      configured: false,
      message: 'GOOGLE_CALENDAR_ICAL_URL belum diset di Heroku Config Vars. Ambil dari Google Calendar → Settings → Integrate calendar → Secret address in iCal format.'
    };
  }
  const res = await fetch(icalUrl, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = (await res.text()).replace(/\r\n[ \t]/g, ''); // unfold iCal lines
  const now = Date.now();
  const maxMs = now + Math.min(Math.max(daysAhead, 1), 30) * 24 * 60 * 60 * 1000;

  const events = [];
  const blocks = text.split('BEGIN:VEVENT').slice(1);
  for (const block of blocks) {
    const body = block.split('END:VEVENT')[0];
    const get = (prop) => {
      const m = body.match(new RegExp(`^${prop}(?:;[^:]*)?:(.*)$`, 'm'));
      return m ? m[1].trim().replace(/\\n/g, ' ').replace(/\\,/g, ',') : '';
    };
    const startMs = parseIcalDate(get('DTSTART'));
    if (isNaN(startMs) || startMs < now - 3600_000 || startMs > maxMs) continue;
    events.push({
      summary: get('SUMMARY') || '(Tanpa judul)',
      timeMs: startMs,
      timeWIB: formatWIB(startMs),
      location: get('LOCATION') || ''
    });
  }
  events.sort((a, b) => a.timeMs - b.timeMs);
  return { configured: true, count: events.length, events: events.slice(0, 15) };
}

export function startPersonalReminders(client) {
  if (timer) clearInterval(timer);

  const checkDue = async () => {
    const now = Date.now();
    const due = [];
    withDb((db) => {
      const list = Array.isArray(db.personalReminders) ? db.personalReminders : [];
      const remaining = [];
      for (const r of list) {
        if (r && typeof r.timeMs === 'number' && r.timeMs <= now) due.push(r);
        else remaining.push(r);
      }
      if (due.length > 0) db.personalReminders = remaining;
      return db;
    });

    for (const r of due) {
      try {
        const ch =
          client.channels.cache.get(r.channelId) ||
          (await client.channels.fetch(r.channelId).catch(() => null)) ||
          (await client.channels.fetch(OPS_CHANNEL_ID).catch(() => null));
        if (!ch || !('send' in ch)) continue;

        const embed = new EmbedBuilder()
          .setColor(0x5865F2)
          .setTitle(`⏰ Reminder: ${r.title}`)
          .setDescription(
            `Halo <@${r.userId || OWNER_ID}>!${r.notes ? `\n\n${r.notes}` : ''}`
          )
          .addFields({ name: 'Jadwal', value: formatWIB(r.timeMs), inline: true })
          .setTimestamp(r.timeMs);

        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setLabel('📅 Simpan ke Google Calendar')
            .setStyle(ButtonStyle.Link)
            .setURL(buildGoogleCalendarUrl(r))
        );

        await ch.send({ content: `<@${r.userId || OWNER_ID}>`, embeds: [embed], components: [row] });
        console.log(`[Reminders] Fired #${r.id}: ${r.title}`);
      } catch (err) {
        console.error(`[Reminders] Gagal kirim reminder #${r.id}:`, err.message);
      }
    }
  };

  timer = setInterval(() => {
    checkDue().catch((e) => console.error('[Reminders] tick error:', e.message));
  }, 30_000);
  checkDue().catch(() => {});
}
