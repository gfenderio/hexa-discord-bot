// Sumber jadwal olahraga. Semuanya API terstruktur dengan jam pasti, gratis,
// tanpa API key. AI sengaja tidak dipakai di sini: model kecil + hasil scraping
// terbukti mengarang jam, sementara pengingat salah jam lebih buruk daripada
// tidak ada pengingat sama sekali.

const TSDB = 'https://www.thesportsdb.com/api/v1/json/3';
const JOLPICA = 'https://api.jolpi.ca/ergast/f1';
const MOTOGP = 'https://api.motogp.pulselive.com/motogp/v1';

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// ID tim di TheSportsDB, sudah diverifikasi lewat searchteams.php.
const TEAMS = [
  { id: '133602', sport: 'Liverpool' },
  { id: '140164', sport: 'Timnas Indonesia' }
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
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; hexa-discord-bot)' }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchF1(wibDate) {
  const year = wibDate.slice(0, 4);
  const data = await getJson(`${JOLPICA}/${year}/races/?format=json`);
  const races = data?.MRData?.RaceTable?.Races ?? [];
  const out = [];

  for (const race of races) {
    // Jolpica memberi tanggal dan jam UTC terpisah; tanpa jam, balapan dilewat
    // daripada ditebak.
    if (!race.date || !race.time) continue;
    const time = Date.parse(`${race.date}T${race.time}`);
    if (isNaN(time) || wibDateString(new Date(time)) !== wibDate) continue;
    out.push({
      sport: 'F1',
      event: `F1 ${race.raceName}`,
      time,
      source: race.url || `${JOLPICA}/${year}/races/`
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
  const data = await getJson(`${TSDB}/eventsnext.php?id=${team.id}`);
  const out = [];

  for (const e of data?.events ?? []) {
    // strTimestamp berformat UTC tanpa penanda zona, jadi Z ditambahkan sendiri.
    if (!e?.strTimestamp) continue;
    const raw = e.strTimestamp.trim();
    const time = Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(raw) ? raw : `${raw}Z`);
    if (isNaN(time) || wibDateString(new Date(time)) !== wibDate) continue;
    out.push({
      sport: team.sport,
      event: e.strEvent || `${team.sport} match`,
      time,
      source: e.idEvent ? `https://www.thesportsdb.com/event/${e.idEvent}` : TSDB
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
