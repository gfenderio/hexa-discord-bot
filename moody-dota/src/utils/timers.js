export function formatClock(seconds) {
  const s = Math.floor(seconds || 0);
  const sign = s < 0 ? '-' : '';
  const abs = Math.abs(s);
  const mm = String(Math.floor(abs / 60)).padStart(2, '0');
  const ss = String(abs % 60).padStart(2, '0');
  return `${sign}${mm}:${ss}`;
}

export const TIMER_DEFINITIONS = [
  {
    id: 'waterRune',
    label: 'Water Rune',
    scheduleText: '02:00 & 04:00',
    warnBefore: 15,
    voiceTextId: 'Water Rune muncul dalam 15 detik.',
    voiceTextEn: 'Water Rune in fifteen seconds. Try not to miss it.',
    accent: 'sky',
  },
  {
    id: 'bountyRune',
    label: 'Bounty Rune',
    scheduleText: '00:00, tiap 3 menit',
    warnBefore: 15,
    voiceTextId: 'Bounty Rune muncul 15 detik lagi.',
    voiceTextEn: 'Bounty Rune in fifteen seconds.',
    accent: 'amber',
  },
  {
    id: 'lotusPool',
    label: 'Lotus Pool',
    scheduleText: 'Tiap 3 menit',
    warnBefore: 15,
    voiceTextId: 'Lotus Pool siap dalam 15 detik.',
    voiceTextEn: 'Lotus Pool ready in fifteen seconds.',
    accent: 'pink',
  },
  {
    id: 'powerRune',
    label: 'Power Rune',
    scheduleText: 'Mulai 06:00, tiap 2 menit',
    warnBefore: 20,
    voiceTextId: 'Power Rune muncul 20 detik lagi, kontrol mid.',
    voiceTextEn: 'Power Rune in twenty seconds. Control mid.',
    accent: 'violet',
  },
  {
    id: 'wisdomShrine',
    label: 'Wisdom Shrine',
    scheduleText: 'Tiap 7 menit',
    warnBefore: 20,
    voiceTextId: 'Wisdom Shrine aktif 20 detik lagi.',
    voiceTextEn: 'Wisdom Shrine in twenty seconds. Free experience, even for you.',
    accent: 'indigo',
  },
  {
    id: 'stackCamp',
    label: 'Stack Camp',
    scheduleText: 'Tiap menit xx:45',
    warnBefore: 10,
    voiceTextId: 'Siap-siap stack camp di detik 53.',
    voiceTextEn: 'Stack camp soon.',
    accent: 'emerald',
  },
  {
    id: 'tormentor',
    label: 'Tormentor',
    scheduleText: 'Menit 20:00',
    warnBefore: 30,
    voiceTextId: 'Tormentor muncul 30 detik lagi.',
    voiceTextEn: 'Tormentor spawns in 30 seconds.',
    accent: 'fuchsia',
  },
];

function getNextTarget(id, clockTime) {
  const t = Math.floor(clockTime || 0);

  switch (id) {
    case 'waterRune': {
      if (t <= 120) return { nextAt: 120, period: 120, done: false };
      if (t <= 240) return { nextAt: 240, period: 120, done: false };
      return { nextAt: null, period: 120, done: true };
    }
    case 'bountyRune': {
      if (t <= 0) return { nextAt: 0, period: 180, done: false };
      const next = Math.ceil(t / 180) * 180;
      return { nextAt: next === t ? t + 180 : next, period: 180, done: false };
    }
    case 'lotusPool': {
      if (t < 180) return { nextAt: 180, period: 180, done: false };
      const next = Math.ceil(t / 180) * 180;
      return { nextAt: next === t ? t + 180 : next, period: 180, done: false };
    }
    case 'powerRune': {
      if (t < 360) return { nextAt: 360, period: 120, done: false };
      const offset = t - 360;
      const nextOffset = Math.ceil(offset / 120) * 120;
      const next = 360 + (nextOffset === offset ? nextOffset + 120 : nextOffset);
      return { nextAt: next, period: 120, done: false };
    }
    case 'wisdomShrine': {
      if (t < 420) return { nextAt: 420, period: 420, done: false };
      const next = Math.ceil(t / 420) * 420;
      return { nextAt: next === t ? t + 420 : next, period: 420, done: false };
    }
    case 'stackCamp': {
      if (t < 105) return { nextAt: 105, period: 60, done: false };
      const currentMin = Math.floor(t / 60);
      const sec = t % 60;
      const target = sec < 45 ? currentMin * 60 + 45 : (currentMin + 1) * 60 + 45;
      return { nextAt: target, period: 60, done: false };
    }
    case 'tormentor': {
      if (t <= 1200) return { nextAt: 1200, period: 1200, done: false };
      return { nextAt: null, period: 600, done: true };
    }
    default:
      return { nextAt: null, period: 60, done: true };
  }
}

export function computeObjectiveTimers(clockTime, enabledMap = {}) {
  return TIMER_DEFINITIONS.map((def) => {
    const enabled = enabledMap[def.id] !== undefined ? Boolean(enabledMap[def.id]) : true;
    const { nextAt, period, done } = getNextTarget(def.id, clockTime);
    const remaining = nextAt !== null ? Math.max(0, nextAt - Math.floor(clockTime || 0)) : null;
    const isAlerting =
      enabled && !done && remaining !== null && remaining > 0 && remaining <= def.warnBefore;
    const progress =
      !done && remaining !== null
        ? Math.max(0, Math.min(100, ((period - Math.min(remaining, period)) / period) * 100))
        : 100;

    return {
      ...def,
      enabled,
      done,
      nextAt,
      remaining,
      isAlerting,
      progress,
      cycleKey: nextAt !== null ? `${def.id}:${nextAt}` : null,
    };
  });
}

export function computeRoshanStatus(clockTime, roshanDeathClockTime) {
  if (roshanDeathClockTime === null || roshanDeathClockTime === undefined) {
    return null;
  }
  const now = Math.max(0, Math.floor(clockTime || 0));
  const elapsed = Math.max(0, now - roshanDeathClockTime);
  const aegisExpiresAt = roshanDeathClockTime + 300; // 5:00
  const minRespawnAt = roshanDeathClockTime + 480; // 8:00
  const maxRespawnAt = roshanDeathClockTime + 660; // 11:00

  const aegisRemaining = Math.max(0, aegisExpiresAt - now);
  const minRemaining = Math.max(0, minRespawnAt - now);
  const maxRemaining = Math.max(0, maxRespawnAt - now);

  let phaseLabel = 'Aegis Aktif';
  if (now >= maxRespawnAt) {
    phaseLabel = 'Roshan Pasti Hidup';
  } else if (now >= minRespawnAt) {
    phaseLabel = 'Window Respawn (8–11m)';
  } else if (now >= aegisExpiresAt) {
    phaseLabel = 'Aegis Habis — Menuju Window';
  }

  return {
    deathClockTime: roshanDeathClockTime,
    elapsed,
    aegisExpiresAt,
    minRespawnAt,
    maxRespawnAt,
    aegisRemaining,
    minRemaining,
    maxRemaining,
    phaseLabel,
    inWindow: now >= minRespawnAt && now < maxRespawnAt,
    guaranteedAlive: now >= maxRespawnAt,
  };
}
