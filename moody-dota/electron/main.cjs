const path = require('node:path');
const {
  app,
  BrowserWindow,
  ipcMain,
  globalShortcut,
  dialog,
  screen,
} = require('electron');
const { GsiServer } = require('./gsi-server.cjs');
const { loadSettings, saveSettings } = require('./settings-store.cjs');
const { installGsiConfig, checkGsiConfigStatus } = require('./gsi-setup.cjs');
const {
  askDraftAdvisor,
  askQuickCoach,
  askDeathAnalysis,
  analyzePostMatch,
  sendDiscordPostMatch,
  testDiscordWebhook,
} = require('./services.cjs');
const { synthesizeNeuralTts, prewarmKokoro } = require('./tts-service.cjs');
const { scanAllHeroesFromScreen } = require('./screen-scan.cjs');
const { loadMemory } = require('./glados-memory.cjs');

const isDev = process.env.NODE_ENV === 'development';
const DEV_URL = 'http://127.0.0.1:5173';

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let dashboardWindow = null;
let overlayWindow = null;
let overlayVisible = false;
let overlayClickThrough = false;
let roshanState = { deathClockTime: null, recordedAt: null };

const gsiServer = new GsiServer();

function broadcast(channel, payload) {
  for (const win of [dashboardWindow, overlayWindow]) {
    if (win && !win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

function getWindowUrl(mode) {
  if (isDev) {
    return `${DEV_URL}/?mode=${mode}`;
  }
  const indexHtml = path.join(__dirname, '..', 'dist', 'index.html');
  return `file://${indexHtml.replace(/\\/g, '/')}?mode=${mode}`;
}

function createDashboardWindow() {
  dashboardWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    show: false,
    center: true,
    title: 'Moody Dota — Personal Assistant',
    backgroundColor: '#090912',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  dashboardWindow.once('ready-to-show', () => {
    if (dashboardWindow && !dashboardWindow.isDestroyed()) {
      dashboardWindow.show();
      dashboardWindow.focus();
    }
  });

  dashboardWindow.loadURL(getWindowUrl('dashboard'));

  dashboardWindow.on('closed', () => {
    dashboardWindow = null;
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.close();
    }
  });
}

function createOverlayWindow() {
  const primary = screen.getPrimaryDisplay();
  const { width: workWidth, x: workX, y: workY } = primary.workArea;
  const overlayWidth = 290;
  const overlayHeight = 410;

  overlayWindow = new BrowserWindow({
    width: overlayWidth,
    height: overlayHeight,
    x: workX + workWidth - overlayWidth - 18,
    y: workY + 18,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    focusable: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlayWindow.loadURL(getWindowUrl('overlay'));

  overlayWindow.on('closed', () => {
    overlayWindow = null;
    overlayVisible = false;
  });
}

function syncOverlayState() {
  broadcast('window:overlay-state', {
    visible: overlayVisible,
    clickThrough: overlayClickThrough,
  });
}

function toggleOverlayMode() {
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    createOverlayWindow();
  }

  overlayVisible = !overlayVisible;
  if (overlayVisible) {
    overlayWindow.showInactive();
    overlayWindow.setAlwaysOnTop(true, 'screen-saver');
    if (dashboardWindow && !dashboardWindow.isDestroyed() && dashboardWindow.isFocused()) {
      dashboardWindow.minimize();
    }
  } else {
    overlayWindow.hide();
    if (dashboardWindow && !dashboardWindow.isDestroyed()) {
      if (dashboardWindow.isMinimized()) dashboardWindow.restore();
      dashboardWindow.show();
      dashboardWindow.focus();
    }
  }
  syncOverlayState();
  return { visible: overlayVisible, clickThrough: overlayClickThrough };
}

function setOverlayClickThrough(enabled) {
  overlayClickThrough = Boolean(enabled);
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.setIgnoreMouseEvents(overlayClickThrough, { forward: true });
  }
  syncOverlayState();
  return { visible: overlayVisible, clickThrough: overlayClickThrough };
}

function triggerRoshanDeath() {
  const clock = gsiServer.state.connected ? gsiServer.state.clockTime : 0;
  roshanState = {
    deathClockTime: Math.max(0, Math.floor(clock)),
    recordedAt: Date.now(),
  };
  broadcast('roshan:update', roshanState);
  return roshanState;
}

function registerShortcuts() {
  globalShortcut.register('Alt+M', () => {
    toggleOverlayMode();
  });

  globalShortcut.register('Alt+C', () => {
    if (overlayVisible) {
      setOverlayClickThrough(!overlayClickThrough);
    }
  });

  globalShortcut.register('Alt+R', () => {
    triggerRoshanDeath();
  });

  globalShortcut.register('Alt+S', async () => {
    broadcast('scan:result', { status: 'scanning' });
    try {
      const settings = loadSettings();
      const scanned = await scanAllHeroesFromScreen({
        settings,
        gsi: gsiServer.state,
      });
      const advice = await askDraftAdvisor({
        settings,
        gsi: gsiServer.state,
        enemyHeroes: scanned.enemies,
        gameMode: settings.preferredGameMode || 'TURBO',
        intent: 'BUILD',
      });
      broadcast('scan:result', {
        status: 'done',
        ...scanned,
        advice,
      });
    } catch (err) {
      broadcast('scan:result', {
        status: 'error',
        error: err.message || 'Gagal scan layar.',
      });
    }
  });
}

function setupIpcHandlers() {
  ipcMain.handle('gsi:get-state', () => gsiServer.state);

  ipcMain.handle('gsi:check-status', () => {
    const settings = loadSettings();
    return checkGsiConfigStatus(settings.dotaPath);
  });

  ipcMain.handle('gsi:auto-setup', () => {
    const settings = loadSettings();
    const res = installGsiConfig(settings.dotaPath);
    if (res.ok && res.dotaRoot) {
      const updated = saveSettings({ dotaPath: res.dotaRoot });
      broadcast('settings:update', updated);
    }
    return res;
  });

  ipcMain.handle('gsi:pick-folder', async () => {
    const picked = await dialog.showOpenDialog(dashboardWindow, {
      title: 'Pilih Folder Instalasi Dota 2 (dota 2 beta atau SteamLibrary)',
      properties: ['openDirectory'],
    });
    if (picked.canceled || !picked.filePaths[0]) {
      return { ok: false, canceled: true };
    }
    const chosen = picked.filePaths[0];
    const res = installGsiConfig(chosen);
    if (res.ok) {
      const updated = saveSettings({ dotaPath: res.dotaRoot || chosen });
      broadcast('settings:update', updated);
    }
    return res;
  });

  ipcMain.handle('window:toggle-overlay', () => toggleOverlayMode());
  ipcMain.handle('window:get-overlay-state', () => ({
    visible: overlayVisible,
    clickThrough: overlayClickThrough,
  }));
  ipcMain.handle('window:set-click-through', (_e, enabled) =>
    setOverlayClickThrough(enabled)
  );

  ipcMain.handle('roshan:trigger', () => triggerRoshanDeath());
  ipcMain.handle('roshan:clear', () => {
    roshanState = { deathClockTime: null, recordedAt: null };
    broadcast('roshan:update', roshanState);
    return roshanState;
  });
  ipcMain.handle('roshan:get-state', () => roshanState);

  ipcMain.handle('settings:get', () => loadSettings());
  ipcMain.handle('settings:save', (_e, partial) => {
    const updated = saveSettings(partial);
    broadcast('settings:update', updated);
    return updated;
  });

  ipcMain.handle('ai:draft-advisor', async (_e, payload) => {
    const settings = loadSettings();
    const mode = payload?.gameMode || settings.preferredGameMode || 'TURBO';
    const text = await askDraftAdvisor({
      settings,
      gsi: gsiServer.state,
      enemyHeroes: payload?.enemyHeroes || [],
      preferredRole: payload?.preferredRole || '',
      gameMode: mode,
      intent: payload?.intent || 'AUTO',
      heroNameMap: payload?.heroNameMap || {},
    });
    broadcast('advisor:update', {
      text,
      enemies: payload?.enemyHeroes || [],
      gameMode: mode,
      at: Date.now(),
    });
    return { ok: true, text };
  });

  ipcMain.handle('ai:scan-screen-heroes', async (_e, payload) => {
    const settings = loadSettings();
    const mode = payload?.gameMode || settings.preferredGameMode || 'TURBO';
    const scanned = await scanAllHeroesFromScreen({
      settings,
      gsi: gsiServer.state,
    });
    const advice = await askDraftAdvisor({
      settings,
      gsi: gsiServer.state,
      enemyHeroes: scanned.enemies,
      preferredRole: payload?.preferredRole || '',
      gameMode: mode,
      intent: 'BUILD',
    });
    broadcast('scan:result', {
      status: 'done',
      ...scanned,
      advice,
    });
    return { ok: true, ...scanned, advice };
  });

  ipcMain.handle('ai:death-analysis', async (_e, payload) => {
    const settings = loadSettings();
    const mode = payload?.gameMode || settings.preferredGameMode || 'TURBO';
    const text = await askDeathAnalysis({
      settings,
      gsi: gsiServer.state,
      enemyHeroes: payload?.enemyHeroes || [],
      gameMode: mode,
    });
    const note = {
      text,
      clockTime: gsiServer.state.clockTime,
      deaths: gsiServer.state.player?.deaths ?? 0,
      at: Date.now(),
    };
    broadcast('coach:death-note', note);
    return { ok: true, ...note };
  });

  ipcMain.handle('ai:quick-coach', async (_e, payload) => {
    const settings = loadSettings();
    const text = await askQuickCoach({
      settings,
      gsi: gsiServer.state,
      question: payload?.question || '',
    });
    broadcast('coach:snippet', {
      question: payload?.question || '',
      answer: text,
      at: Date.now(),
    });
    return { ok: true, text };
  });

  ipcMain.handle('postmatch:analyze', async (_e, payload) => {
    const settings = loadSettings();
    const result = await analyzePostMatch({
      settings,
      heroNameMap: payload?.heroNameMap || {},
      expectedMatchId: payload?.expectedMatchId || null,
    });
    return { ok: true, ...result };
  });

  ipcMain.handle('postmatch:send-discord', async (_e, payload) => {
    const settings = loadSettings();
    return sendDiscordPostMatch({
      webhookUrl: settings.discordWebhookUrl,
      match: payload.match,
      analysis: payload.analysis,
    });
  });

  ipcMain.handle('discord:test', async (_e, webhookUrl) => {
    const settings = loadSettings();
    return testDiscordWebhook(webhookUrl || settings.discordWebhookUrl);
  });

  ipcMain.handle('tts:synthesize', async (_e, payload) => {
    const settings = loadSettings();
    return synthesizeNeuralTts({
      text: payload?.text || '',
      voice: payload?.voice || settings.ttsVoice || 'af_heart',
    });
  });
}

app.on('second-instance', () => {
  if (dashboardWindow && !dashboardWindow.isDestroyed()) {
    if (dashboardWindow.isMinimized()) dashboardWindow.restore();
    dashboardWindow.show();
    dashboardWindow.focus();
  }
});

let postMatchBusy = false;
let openDotaPollTimer = null;

async function runAutoPostMatch(expectedMatchId = null) {
  if (postMatchBusy) return;
  const settings = loadSettings();
  if (!settings.autoPostMatchDiscord || !settings.steamAccountId || !settings.geminiApiKey) {
    return;
  }

  // Skip if already recorded in glados-memory.json
  if (expectedMatchId) {
    const existing = loadMemory();
    if (existing.some((m) => String(m.matchId) === String(expectedMatchId))) {
      return;
    }
  }

  postMatchBusy = true;
  try {
    const retryDelays = expectedMatchId ? [18000, 20000, 25000, 30000] : [0];
    if (expectedMatchId) {
      broadcast(
        'postmatch:auto-status',
        `Match #${expectedMatchId} selesai! Menunggu OpenDota sinkron untuk mengirim laporan GLaDOS ke Discord...`
      );
    }

    for (let attempt = 0; attempt < retryDelays.length; attempt++) {
      if (retryDelays[attempt] > 0) {
        await new Promise((r) => setTimeout(r, retryDelays[attempt]));
      }
      try {
        const res = await analyzePostMatch({
          settings,
          expectedMatchId: expectedMatchId || null,
        });
        broadcast('postmatch:auto-result', { ok: true, ...res });
        if (settings.discordWebhookUrl) {
          await sendDiscordPostMatch({
            webhookUrl: settings.discordWebhookUrl,
            match: res.match,
            analysis: res.analysis,
          });
          broadcast(
            'postmatch:auto-status',
            `Laporan GLaDOS match #${res.match.matchId} (${res.match.heroName}) berhasil dikirim ke Discord!`
          );
        } else {
          broadcast(
            'postmatch:auto-status',
            `Analisa match #${res.match.matchId} selesai (Discord Webhook belum diisi).`
          );
        }
        return;
      } catch (err) {
        const msg = err?.message || '';
        if (
          expectedMatchId &&
          attempt < retryDelays.length - 1 &&
          msg.includes('belum masuk ke OpenDota')
        ) {
          broadcast(
            'postmatch:auto-status',
            `OpenDota masih sinkron match #${expectedMatchId} (cek ${attempt + 1}/${retryDelays.length})...`
          );
          continue;
        }
        console.warn('[Auto Post-Match] Error:', msg);
        broadcast('postmatch:auto-status', `Auto Post-Match gagal: ${msg}`);
        return;
      }
    }
  } finally {
    postMatchBusy = false;
  }
}

async function pollOpenDotaForMissedMatches() {
  if (postMatchBusy) return;
  // Don't interrupt while actively in-game
  if (gsiServer.state.connected && gsiServer.state.phase === 'IN_GAME') return;
  const settings = loadSettings();
  if (!settings.autoPostMatchDiscord || !settings.steamAccountId || !settings.geminiApiKey) {
    return;
  }
  try {
    const rawId = String(settings.steamAccountId).trim();
    if (!/^\d+$/.test(rawId)) return;
    const steam32 =
      BigInt(rawId) > 76561197960265728n
        ? String(BigInt(rawId) - 76561197960265728n)
        : rawId;
    const res = await fetch(
      `https://api.opendota.com/api/players/${steam32}/recentMatches`
    );
    if (!res.ok) return;
    const recent = await res.json();
    if (!Array.isArray(recent) || recent.length === 0) return;

    const latest = recent[0];
    const endSec = (latest.start_time || 0) + (latest.duration || 0);
    const ageMin = (Date.now() / 1000 - endSec) / 60;
    // Auto-catch any match finished within the last 35 minutes that wasn't reported yet
    if (ageMin <= 35) {
      const mem = loadMemory();
      if (!mem.some((m) => String(m.matchId) === String(latest.match_id))) {
        console.log(`[OpenDota Watcher] Found unreported recent match #${latest.match_id}, sending report...`);
        await runAutoPostMatch(String(latest.match_id));
      }
    }
  } catch {
    // quiet background poll
  }
}

app.whenReady().then(async () => {
  if (!gotLock) return;
  try {
    await gsiServer.start();
  } catch (err) {
    console.error('[Main] Failed to start GSI server:', err.message);
  }

  gsiServer.on('update', (state) => {
    broadcast('gsi:update', state);
  });

  gsiServer.on('post-game', (state) => {
    broadcast('gsi:post-game', state);
    runAutoPostMatch(state?.matchId || null);
  });

  setupIpcHandlers();
  createDashboardWindow();
  createOverlayWindow();
  registerShortcuts();
  setTimeout(() => prewarmKokoro(), 1500);
  openDotaPollTimer = setInterval(() => pollOpenDotaForMissedMatches(), 90000);
  setTimeout(() => pollOpenDotaForMissedMatches(), 12000);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createDashboardWindow();
    }
  });
});

app.on('will-quit', () => {
  if (openDotaPollTimer) clearInterval(openDotaPollTimer);
  globalShortcut.unregisterAll();
  gsiServer.stop();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
