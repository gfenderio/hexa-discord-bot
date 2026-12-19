const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('moodyApi', {
  // GSI & State
  getGsiState: () => ipcRenderer.invoke('gsi:get-state'),
  onGsiUpdate: (cb) => subscribe('gsi:update', cb),
  onPostGame: (cb) => subscribe('gsi:post-game', cb),

  // GSI Setup (VAC-safe official config)
  checkGsiStatus: () => ipcRenderer.invoke('gsi:check-status'),
  autoSetupGsi: () => ipcRenderer.invoke('gsi:auto-setup'),
  pickDotaFolder: () => ipcRenderer.invoke('gsi:pick-folder'),

  // Window / Overlay Mode
  toggleOverlayMode: () => ipcRenderer.invoke('window:toggle-overlay'),
  getOverlayState: () => ipcRenderer.invoke('window:get-overlay-state'),
  setOverlayClickThrough: (enabled) =>
    ipcRenderer.invoke('window:set-click-through', enabled),
  onOverlayStateChange: (cb) => subscribe('window:overlay-state', cb),

  // Roshan Tracker (synced across Dashboard + Overlay)
  triggerRoshanDeath: () => ipcRenderer.invoke('roshan:trigger'),
  clearRoshan: () => ipcRenderer.invoke('roshan:clear'),
  getRoshanState: () => ipcRenderer.invoke('roshan:get-state'),
  onRoshanUpdate: (cb) => subscribe('roshan:update', cb),

  // Settings
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (partial) => ipcRenderer.invoke('settings:save', partial),
  onSettingsUpdate: (cb) => subscribe('settings:update', cb),

  // AI & Integrations
  askDraftAdvisor: (payload) => ipcRenderer.invoke('ai:draft-advisor', payload),
  scanScreenHeroes: (payload) => ipcRenderer.invoke('ai:scan-screen-heroes', payload),
  onScreenScanResult: (cb) => subscribe('scan:result', cb),
  onAdvisorUpdate: (cb) => subscribe('advisor:update', cb),
  askQuickCoach: (payload) => ipcRenderer.invoke('ai:quick-coach', payload),
  askDeathAnalysis: (payload) => ipcRenderer.invoke('ai:death-analysis', payload),
  onDeathNote: (cb) => subscribe('coach:death-note', cb),
  analyzePostMatch: (payload) => ipcRenderer.invoke('postmatch:analyze', payload),
  sendPostMatchDiscord: (payload) =>
    ipcRenderer.invoke('postmatch:send-discord', payload),
  onPostMatchAutoStatus: (cb) => subscribe('postmatch:auto-status', cb),
  onPostMatchAutoResult: (cb) => subscribe('postmatch:auto-result', cb),
  testDiscordWebhook: (webhookUrl) =>
    ipcRenderer.invoke('discord:test', webhookUrl),

  // Shared coach toast to overlay
  onCoachSnippet: (cb) => subscribe('coach:snippet', cb),

  // Neural Indonesian TTS (non-Windows SAPI)
  synthesizeTts: (payload) => ipcRenderer.invoke('tts:synthesize', payload),
});
