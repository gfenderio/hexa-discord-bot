const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const MAX_HISTORY = 80;
const MAX_HERO_NOTES = 5;

function getDataDir() {
  const appData =
    process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'moody-dota');
}

function getMemoryPath() {
  return path.join(getDataDir(), 'glados-memory.json');
}

function getDossierPath() {
  return path.join(getDataDir(), 'glados-dossier.json');
}

function readJsonSafe(filePath, fallback) {
  for (const candidate of [filePath, `${filePath}.bak`]) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const raw = fs.readFileSync(candidate, 'utf8').replace(/^\uFEFF/, '');
      return JSON.parse(raw);
    } catch {
      // try backup
    }
  }
  return fallback;
}

function writeJsonSafe(filePath, data) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp`;
    const bakPath = `${filePath}.bak`;
    if (fs.existsSync(filePath)) {
      try {
        fs.copyFileSync(filePath, bakPath);
      } catch {
        // ignore backup error
      }
    }
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    console.warn('[GLaDOS Memory] Failed to save:', err.message);
  }
}

function loadMemory() {
  const parsed = readJsonSafe(getMemoryPath(), []);
  return Array.isArray(parsed) ? parsed : [];
}

function loadDossier() {
  const parsed = readJsonSafe(getDossierPath(), null);
  if (parsed && typeof parsed === 'object') {
    return {
      totalLearnedMatches: parsed.totalLearnedMatches || 0,
      habitCounts: parsed.habitCounts || {},
      heroLessons: parsed.heroLessons || {},
      updatedAt: parsed.updatedAt || null,
    };
  }
  return {
    totalLearnedMatches: 0,
    habitCounts: {},
    heroLessons: {},
    updatedAt: null,
  };
}

function saveMatchToMemory(entry) {
  const history = loadMemory();
  const alreadyExisted = history.some(
    (item) => String(item.matchId) === String(entry.matchId)
  );
  const filtered = history.filter(
    (item) => String(item.matchId) !== String(entry.matchId)
  );
  filtered.unshift({
    ...entry,
    savedAt: new Date().toISOString(),
  });
  writeJsonSafe(getMemoryPath(), filtered.slice(0, MAX_HISTORY));

  // Update self-learning dossier (only increment counts on new matchIds)
  const dossier = loadDossier();
  if (!alreadyExisted) {
    dossier.totalLearnedMatches += 1;
    for (const tag of entry.habitTags || []) {
      const clean = String(tag || '').trim().toLowerCase();
      if (!clean) continue;
      dossier.habitCounts[clean] = (dossier.habitCounts[clean] || 0) + 1;
    }
  }

  if (entry.heroName && Array.isArray(entry.heroLessons) && entry.heroLessons.length > 0) {
    const prev = Array.isArray(dossier.heroLessons[entry.heroName])
      ? dossier.heroLessons[entry.heroName]
      : [];
    const merged = [...entry.heroLessons, ...prev].filter(
      (v, i, arr) => v && arr.indexOf(v) === i
    );
    dossier.heroLessons[entry.heroName] = merged.slice(0, MAX_HERO_NOTES);
  }

  dossier.updatedAt = new Date().toISOString();
  writeJsonSafe(getDossierPath(), dossier);
}

function getPreviousMemoryEntries(currentMatchId, matchMode, roleGroup) {
  const history = loadMemory().filter(
    (item) => String(item.matchId) !== String(currentMatchId)
  );
  const sameMode = history.filter((item) => item.mode === matchMode);
  const sameRoleAndMode = sameMode.filter(
    (item) => item.roleGroup === roleGroup
  );
  return {
    lastSameRole: sameRoleAndMode[0] || null,
    lastAny: history[0] || null,
  };
}

function getLearnedDossierPrompt(currentHeroName = '') {
  const dossier = loadDossier();
  if (!dossier.totalLearnedMatches) return '';

  const topHabits = Object.entries(dossier.habitCounts || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([tag, count]) => `${tag} (${count}x)`);

  const heroNotes =
    currentHeroName && Array.isArray(dossier.heroLessons?.[currentHeroName])
      ? dossier.heroLessons[currentHeroName].slice(0, 3)
      : [];

  const lines = [
    `GLaDOS Learned Player Dossier (${dossier.totalLearnedMatches} matches studied):`,
  ];
  if (topHabits.length > 0) {
    lines.push(`- Recurring Bad Habits to Watch For: ${topHabits.join(', ')}`);
  }
  if (heroNotes.length > 0) {
    lines.push(
      `- Past Lessons Specifically on ${currentHeroName}: ${heroNotes.join(' | ')}`
    );
  }
  return lines.join('\n');
}

module.exports = {
  loadMemory,
  loadDossier,
  saveMatchToMemory,
  getPreviousMemoryEntries,
  getLearnedDossierPrompt,
};
