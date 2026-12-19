const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

const DEFAULT_SETTINGS = {
  geminiApiKey: '',
  geminiModel: 'gemini-3.8-flash',
  steamAccountId: '',
  discordWebhookUrl: '',
  dotaPath: '',
  ttsEnabled: true,
  ttsVoice: 'af_heart',
  chimeEnabled: true,
  audioVolume: 0.75,
  autoPostMatchDiscord: true,
  autoRefreshBuild: true,
  preferredGameMode: 'TURBO',
  timers: {
    waterRune: true,
    bountyRune: true,
    lotusPool: true,
    powerRune: true,
    wisdomShrine: true,
    stackCamp: false,
    tormentor: true,
    roshan: true,
  },
};

function getSettingsPath() {
  return path.join(app.getPath('userData'), 'moody-dota-settings.json');
}

function loadSettings() {
  const filePath = getSettingsPath();
  for (const candidate of [filePath, `${filePath}.bak`]) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const rawText = fs.readFileSync(candidate, 'utf8').replace(/^\uFEFF/, '');
      const raw = JSON.parse(rawText);
      return {
        ...DEFAULT_SETTINGS,
        ...raw,
        timers: {
          ...DEFAULT_SETTINGS.timers,
          ...(raw.timers || {}),
        },
      };
    } catch (err) {
      console.error(`[Settings] Failed to load ${candidate}:`, err.message);
    }
  }
  return structuredClone(DEFAULT_SETTINGS);
}

function saveSettings(partial) {
  const current = loadSettings();
  const merged = {
    ...current,
    ...partial,
    timers: {
      ...current.timers,
      ...(partial.timers || {}),
    },
  };
  const filePath = getSettingsPath();
  const tmpPath = `${filePath}.tmp`;
  const bakPath = `${filePath}.bak`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (fs.existsSync(filePath)) {
    try {
      fs.copyFileSync(filePath, bakPath);
    } catch {
      // ignore backup copy error
    }
  }
  fs.writeFileSync(tmpPath, JSON.stringify(merged, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
  return merged;
}

module.exports = {
  DEFAULT_SETTINGS,
  getSettingsPath,
  loadSettings,
  saveSettings,
};
