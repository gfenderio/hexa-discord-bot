// Sumber jadwal olahraga. Semuanya API terstruktur dengan jam pasti, gratis,
// tanpa API key. AI sengaja tidak dipakai di sini: model kecil + hasil scraping
// terbukti mengarang jam, sementara pengingat salah jam lebih buruk daripada
// tidak ada pengingat sama sekali.

const ESPN = 'https://site.api.espn.com/apis/site/v2/sports';
const MOTOGP = 'https://api.motogp.pulselive.com/motogp/v1';

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// ID tim di ESPN Soccer API (sudah diverifikasi lewat search API).
const TEAMS = [
  { id: '364', sport: 'Liverpool' },
  { id: '4895', sport: 'Timnas Indonesia' }
];

export function wibDateString(date = new Date()) {
  return new Date(date.getTime() + WIB_OFFSET_MS).toISOString().split('T')[0];
}

async function getJson(url, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'application/json'
      }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchF1(wibDate) {
  const year = wibDate.slice(0, 4);
  const data = await getJson(`${ESPN}/racing/f1/scoreboard?dates=${year}`);
  const events = data?.events ?? [];
  const out = [];

  for (const ev of events) {
    // Hanya balapan utama (Race), bukan latihan bebas atau kualifikasi.
    const raceComp = (ev?.competitions ?? []).find(
      (c) => String(c?.type?.abbreviation ?? '').toLowerCase() === 'race'
    );
    const rawDate = raceComp?.date;
    if (!rawDate) continue;
    const time = Date.parse(rawDate);
    if (isNaN(time) || wibDateString(new Date(time)) !== wibDate) continue;
    out.push({
      sport: 'F1',
      event: `F1 ${ev.name || ev.shortName || 'Grand Prix'}`,
      time,
      source: ev?.links?.[0]?.href || 'https://www.espn.com/f1/schedule'
    });
  }
  return out;
}

async function fetchMoto3(wibDate) {
  const year = wibDate.slice(0, 4);
  const events = await getJson(`${MOTOGP}/events?seasonYear=${year}`);
  const dayStart = Date.parse(`${wibDate}T00:00:00+07:00`);
  const dayEnd = dayStart + DAY_MS;

  // Satu GP berlangsung beberapa hari; ambil yang rentangnya menyentuh hari ini,
  // lalu baru tarik detailnya. Tanpa saringan ini, 46 event ditarik satu per satu.
  const nearby = (Array.isArray(events) ? events : []).filter((e) => {
    if (e?.kind !== 'GP') return false;
    const start = Date.parse(e.date_start);
    const end = Date.parse(e.date_end);
    return !isNaN(start) && !isNaN(end) && end >= dayStart - DAY_MS && start <= dayEnd + DAY_MS;
  });

  const out = [];
  for (const ev of nearby.slice(0, 2)) {
    const detail = await getJson(`${MOTOGP}/events/${ev.id}`);
    for (const b of detail?.broadcasts ?? []) {
      // Hanya balapannya. Latihan dan kualifikasi tidak perlu pengingat.
      if (b?.kind !== 'RACE' || !/moto\s*3/i.test(b?.category?.name ?? '')) continue;
      const time = Date.parse(b.date_start);
      if (isNaN(time) || wibDateString(new Date(time)) !== wibDate) continue;
      out.push({
        sport: 'Moto3',
        event: `Moto3 ${String(detail.name ?? ev.name ?? '').trim()}`,
        time,
        // detail.url kadang berisi nama tempat, bukan tautan.
        source: /^https?:\/\//.test(detail.url ?? '') ? detail.url : 'https://www.motogp.com/en/calendar'
      });
    }
  }
  return out;
}

async function fetchTeam(team, wibDate) {
  const data = await getJson(`${ESPN}/soccer/all/teams/${team.id}/schedule?fixture=true`);
  const out = [];

  for (const e of data?.events ?? []) {
    if (!e?.date) continue;
    const time = Date.parse(e.date);
    if (isNaN(time) || wibDateString(new Date(time)) !== wibDate) continue;
    out.push({
      sport: team.sport,
      event: e.name || e.shortName || `${team.sport} match`,
      time,
      source: e?.links?.[0]?.href || `https://www.espn.com/soccer/team/fixtures/_/id/${team.id}`
    });
  }
  return out;
}

// Satu sumber gagal tidak boleh menjatuhkan yang lain; `complete` menandai
// apakah semua sumber berhasil, dipakai pemanggil untuk menentukan layak cache.
export async function fetchSchedule(wibDate) {
  const jobs = [
    ['F1', fetchF1(wibDate)],
    ['Moto3', fetchMoto3(wibDate)],
    ...TEAMS.map((t) => [t.sport, fetchTeam(t, wibDate)])
  ];

  const settled = await Promise.allSettled(jobs.map(([, p]) => p));
  const events = [];
  let complete = true;

  settled.forEach((res, i) => {
    const label = jobs[i][0];
    if (res.status === 'fulfilled') {
      events.push(...res.value);
    } else {
      complete = false;
      console.error(`[SportsReminder] Sumber ${label} gagal: ${res.reason?.message ?? res.reason}`);
    }
  });

  events.sort((a, b) => a.time - b.time);
  return { events, complete };
}

/**
 * Ambil daftar jadwal mendatang (upcoming) untuk ditanyakan langsung lewat AI tool.
 * sport: 'f1' | 'moto3' | 'liverpool' | 'timnas' | 'all'
 */
export async function fetchUpcomingSchedule(sport = 'all', limit = 5) {
  const key = String(sport || 'all').toLowerCase().trim();
  const now = Date.now();
  const year = new Date().getUTCFullYear();
  const fmt = (ms) =>
    new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(ms)) + ' WIB';

  const want = (name) => key === 'all' || key === name;
  const jobs = [];

  if (want('f1')) {
    jobs.push(
      getJson(`${ESPN}/racing/f1/scoreboard?dates=${year}`)
        .then((data) =>
          (data?.events ?? [])
            .map((ev) => {
              const rc = (ev?.competitions ?? []).find(
                (c) => String(c?.type?.abbreviation ?? '').toLowerCase() === 'race'
              );
              const t = rc?.date ? Date.parse(rc.date) : NaN;
              if (isNaN(t) || t < now - 3600_000) return null;
              return { sport: 'F1', event: `F1 ${ev.name}`, time: t, timeWIB: fmt(t), source: ev?.links?.[0]?.href || '' };
            })
            .filter(Boolean)
            .slice(0, limit)
        )
        .catch(() => [])
    );
  }

  if (want('moto3')) {
    jobs.push(
      getJson(`${MOTOGP}/events?seasonYear=${year}`)
        .then(async (events) => {
          const gps = (Array.isArray(events) ? events : [])
            .filter((e) => e?.kind === 'GP' && Date.parse(e.date_end) >= now)
            .slice(0, Math.min(limit, 3));
          const out = [];
          for (const gp of gps) {
            const det = await getJson(`${MOTOGP}/events/${gp.id}`).catch(() => null);
            const b = (det?.broadcasts ?? []).find(
              (x) => x?.kind === 'RACE' && /moto\s*3/i.test(x?.category?.name ?? '')
            );
            const t = b?.date_start ? Date.parse(b.date_start) : NaN;
            if (!isNaN(t) && t >= now - 3600_000) {
              out.push({ sport: 'Moto3', event: `Moto3 ${String(det.name ?? gp.name).trim()}`, time: t, timeWIB: fmt(t), source: 'https://www.motogp.com/en/calendar' });
            }
          }
          return out;
        })
        .catch(() => [])
    );
  }

  for (const team of TEAMS) {
    const alias = team.sport === 'Liverpool' ? 'liverpool' : 'timnas';
    if (want(alias) || (alias === 'timnas' && key.includes('indonesia'))) {
      jobs.push(
        getJson(`${ESPN}/soccer/all/teams/${team.id}/schedule?fixture=true`)
          .then((data) =>
            (data?.events ?? [])
              .map((e) => {
                const t = e?.date ? Date.parse(e.date) : NaN;
                if (isNaN(t) || t < now - 3600_000) return null;
                return { sport: team.sport, event: e.name || e.shortName, time: t, timeWIB: fmt(t), source: e?.links?.[0]?.href || '' };
              })
              .filter(Boolean)
              .slice(0, limit)
          )
          .catch(() => [])
      );
    }
  }

  const results = (await Promise.all(jobs)).flat().sort((a, b) => a.time - b.time);
  return results.slice(0, key === 'all' ? 10 : limit);
}
