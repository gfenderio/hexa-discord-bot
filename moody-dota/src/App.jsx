import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Dashboard from './components/Dashboard';
import Overlay from './components/Overlay';
import { computeObjectiveTimers, computeRoshanStatus } from './utils/timers';
import { triggerAlertAudio } from './utils/audio';
import { HERO_ID_MAP } from './data/heroes';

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

export default function App() {
  const isOverlay = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('mode') === 'overlay';
  }, []);

  const [gsi, setGsi] = useState({
    connected: false,
    phase: 'WAITING',
    clockTime: 0,
    hero: null,
    player: null,
    items: { slots: [], backpack: [], neutral: null, teleport: null },
  });
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [gsiStatus, setGsiStatus] = useState({ installed: false });
  const [overlayState, setOverlayState] = useState({
    visible: false,
    clickThrough: false,
  });
  const [roshanState, setRoshanState] = useState({
    deathClockTime: null,
    recordedAt: null,
  });
  const [coachSnippet, setCoachSnippet] = useState(null);
  const [deathNote, setDeathNote] = useState(null);
  const [advisorNote, setAdvisorNote] = useState('');
  const [scannedAllies, setScannedAllies] = useState([]);
  const [scannedEnemies, setScannedEnemies] = useState([]);
  const [scanStatus, setScanStatus] = useState('idle');
  const [scanError, setScanError] = useState('');
  const [postMatchResult, setPostMatchResult] = useState(null);
  const [autoStatus, setAutoStatus] = useState('');

  const announcedCyclesRef = useRef(new Set());
  const prevAliveRef = useRef(true);
  const lastDeathAnalysisRef = useRef(0);
  const lastInventorySigRef = useRef('');
  const lastAutoBuildAtRef = useRef(0);
  const prevPhaseRef = useRef('WAITING');
  const scannedEnemiesRef = useRef([]);
  scannedEnemiesRef.current = scannedEnemies;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const refreshGsiStatus = useCallback(async () => {
    if (!window.moodyApi) return;
    const status = await window.moodyApi.checkGsiStatus();
    setGsiStatus(status);
  }, []);

  useEffect(() => {
    if (!window.moodyApi) return;

    // Initial hydration
    window.moodyApi.getGsiState().then(setGsi);
    window.moodyApi.getSettings().then(setSettings);
    window.moodyApi.getOverlayState().then(setOverlayState);
    window.moodyApi.getRoshanState().then(setRoshanState);
    refreshGsiStatus();

    const unsubGsi = window.moodyApi.onGsiUpdate((nextState) => {
      setGsi(nextState);
    });
    const unsubSettings = window.moodyApi.onSettingsUpdate((next) => {
      setSettings(next);
    });
    const unsubOverlay = window.moodyApi.onOverlayStateChange((next) => {
      setOverlayState(next);
    });
    const unsubRoshan = window.moodyApi.onRoshanUpdate((next) => {
      setRoshanState(next);
      if (!isOverlay && next.deathClockTime !== null && settingsRef.current.timers?.roshan) {
        triggerAlertAudio({
          textId: 'Roshan tercatat mati. Aegis aktif 5 menit, window respawn 8 sampai 11 menit.',
          textEn: 'Roshan down. Aegis lasts 5 minutes, respawn window 8 to 11 minutes.',
          voice: settingsRef.current.ttsVoice,
          ttsEnabled: settingsRef.current.ttsEnabled,
          chimeEnabled: settingsRef.current.chimeEnabled,
          volume: settingsRef.current.audioVolume,
          urgent: true,
        });
      }
    });
    const unsubSnippet = window.moodyApi.onCoachSnippet((snippet) => {
      setCoachSnippet(snippet);
    });
    const unsubDeathNote = window.moodyApi.onDeathNote?.((note) => {
      setDeathNote(note);
    });
    const unsubAdvisor = window.moodyApi.onAdvisorUpdate?.((data) => {
      if (data?.text) setAdvisorNote(data.text);
      if (Array.isArray(data?.enemies) && data.enemies.length > 0) {
        setScannedEnemies(data.enemies);
      }
    });
    const unsubScan = window.moodyApi.onScreenScanResult?.((payload) => {
      if (!payload) return;
      if (payload.status === 'scanning') {
        setScanStatus('scanning');
        setScanError('');
      } else if (payload.status === 'done') {
        setScanStatus('done');
        setScanError('');
        if (Array.isArray(payload.allies)) setScannedAllies(payload.allies);
        if (Array.isArray(payload.enemies)) setScannedEnemies(payload.enemies);
        if (payload.advice) setAdvisorNote(payload.advice);
      } else if (payload.status === 'error') {
        setScanStatus('error');
        setScanError(payload.error || 'Gagal scan layar.');
      }
    });

    const unsubAutoStatus = window.moodyApi.onPostMatchAutoStatus?.((msg) => {
      if (msg) setAutoStatus(msg);
    });
    const unsubAutoResult = window.moodyApi.onPostMatchAutoResult?.((res) => {
      if (res) setPostMatchResult(res);
    });

    return () => {
      unsubGsi();
      unsubSettings();
      unsubOverlay();
      unsubRoshan();
      unsubSnippet();
      unsubDeathNote?.();
      unsubAdvisor?.();
      unsubScan?.();
      unsubAutoStatus?.();
      unsubAutoResult?.();
    };
  }, [isOverlay, refreshGsiStatus]);

  const timers = useMemo(
    () => computeObjectiveTimers(gsi?.clockTime ?? 0, settings?.timers || {}),
    [gsi?.clockTime, settings?.timers]
  );

  const roshanStatus = useMemo(
    () => computeRoshanStatus(gsi?.clockTime ?? 0, roshanState?.deathClockTime),
    [gsi?.clockTime, roshanState?.deathClockTime]
  );

  // Deduplicated objective timer audio alerts (only from Dashboard window so audio never doubles)
  useEffect(() => {
    if (isOverlay) return;
    if (!gsi?.connected || gsi.phase !== 'IN_GAME') return;

    const freshAlerts = [];
    for (const t of timers) {
      if (t.isAlerting && t.cycleKey && !announcedCyclesRef.current.has(t.cycleKey)) {
        announcedCyclesRef.current.add(t.cycleKey);
        freshAlerts.push(t);
      }
    }

    if (freshAlerts.length === 1) {
      const t = freshAlerts[0];
      triggerAlertAudio({
        textId: t.voiceTextId,
        textEn: t.voiceTextEn,
        voice: settings.ttsVoice,
        ttsEnabled: settings.ttsEnabled,
        chimeEnabled: settings.chimeEnabled,
        volume: settings.audioVolume ?? 0.75,
        urgent: true,
      });
    } else if (freshAlerts.length > 1) {
      const labels = freshAlerts.map((t) => t.label).join(' dan ');
      const labelsEn = freshAlerts.map((t) => t.label).join(' and ');
      triggerAlertAudio({
        textId: `${labels} muncul sebentar lagi.`,
        textEn: `${labelsEn} spawning soon.`,
        voice: settings.ttsVoice,
        ttsEnabled: settings.ttsEnabled,
        chimeEnabled: settings.chimeEnabled,
        volume: settings.audioVolume ?? 0.75,
        urgent: true,
      });
    }
  }, [isOverlay, gsi?.connected, gsi?.phase, timers, settings.ttsEnabled, settings.ttsVoice, settings.chimeEnabled, settings.audioVolume]);

  // Auto-Death Coach: trigger respawn analysis when hero dies (Dashboard window only so it fires once)
  useEffect(() => {
    if (isOverlay) return;
    if (!gsi?.connected || gsi.phase !== 'IN_GAME' || !gsi.hero) {
      prevAliveRef.current = true;
      return;
    }

    const isAlive = Boolean(gsi.hero.alive);
    if (prevAliveRef.current && !isAlive && (gsi.hero.respawnSeconds || 0) >= 4) {
      const now = Date.now();
      if (now - lastDeathAnalysisRef.current > 25000 && settingsRef.current.geminiApiKey) {
        lastDeathAnalysisRef.current = now;
        window.moodyApi
          .askDeathAnalysis({
            enemyHeroes: scannedEnemiesRef.current,
            gameMode: settingsRef.current.preferredGameMode || 'TURBO',
          })
          .catch(() => {});
      }
    }
    prevAliveRef.current = isAlive;
  }, [isOverlay, gsi?.connected, gsi?.phase, gsi?.hero?.alive, gsi?.hero?.respawnSeconds]);

  // Auto-Build on Inventory Change (lives in App.jsx so it works even while using Overlay Mode!)
  const inventorySignature = useMemo(() => {
    if (!gsi?.connected || gsi.phase !== 'IN_GAME' || !gsi.hero?.rawName) return '';
    const slots = (gsi.items?.slots || [])
      .filter(Boolean)
      .map((s) => s.raw)
      .sort()
      .join(',');
    return `${gsi.hero.rawName}|${slots}`;
  }, [gsi?.connected, gsi?.phase, gsi?.hero?.rawName, gsi?.items?.slots]);

  useEffect(() => {
    if (isOverlay || !inventorySignature) return;
    if (settingsRef.current.autoRefreshBuild === false) return;
    if (inventorySignature === lastInventorySigRef.current) return;
    const now = Date.now();
    if (now - lastAutoBuildAtRef.current < 25000) return;
    if (!settingsRef.current.geminiApiKey) return;

    lastInventorySigRef.current = inventorySignature;
    lastAutoBuildAtRef.current = now;

    window.moodyApi
      .askDraftAdvisor({
        enemyHeroes: scannedEnemiesRef.current,
        gameMode: settingsRef.current.preferredGameMode || 'TURBO',
        intent: 'BUILD',
        heroNameMap: HERO_ID_MAP,
      })
      .catch(() => {});
  }, [isOverlay, inventorySignature]);

  // Reset per-match state cleanly when entering a new DRAFT
  useEffect(() => {
    const phase = gsi?.phase || 'WAITING';
    if (!gsi?.connected || phase === 'MENU' || phase === 'DRAFT') {
      announcedCyclesRef.current.clear();
    }
    if (!isOverlay && phase === 'DRAFT' && prevPhaseRef.current !== 'DRAFT') {
      setScannedAllies([]);
      setScannedEnemies([]);
      setAdvisorNote('');
      setDeathNote(null);
      setCoachSnippet(null);
      lastInventorySigRef.current = '';
      window.moodyApi?.clearRoshan?.();
    }
    prevPhaseRef.current = phase;
  }, [isOverlay, gsi?.connected, gsi?.phase]);

  async function handleSaveSettings(partial) {
    if (!window.moodyApi) return;
    const updated = await window.moodyApi.saveSettings(partial);
    setSettings(updated);
  }

  async function handleToggleTimer(timerId) {
    const nextVal = !settings.timers?.[timerId];
    await handleSaveSettings({
      timers: { [timerId]: nextVal },
    });
  }

  async function handleTriggerRoshan() {
    if (!window.moodyApi) return;
    await window.moodyApi.triggerRoshanDeath();
  }

  async function handleClearRoshan() {
    if (!window.moodyApi) return;
    await window.moodyApi.clearRoshan();
  }

  async function handleToggleOverlay() {
    if (!window.moodyApi) return;
    await window.moodyApi.toggleOverlayMode();
  }

  async function handleToggleClickThrough() {
    if (!window.moodyApi) return;
    await window.moodyApi.setOverlayClickThrough(!overlayState.clickThrough);
  }

  if (isOverlay) {
    return (
      <Overlay
        gsi={gsi}
        timers={timers}
        roshanStatus={roshanStatus}
        overlayState={overlayState}
        coachSnippet={coachSnippet}
        deathNote={deathNote}
        advisorNote={advisorNote}
        scannedEnemies={scannedEnemies}
        scanStatus={scanStatus}
        scanError={scanError}
        onToggleOverlay={handleToggleOverlay}
        onToggleClickThrough={handleToggleClickThrough}
        onTriggerRoshan={handleTriggerRoshan}
      />
    );
  }

  return (
    <Dashboard
      gsi={gsi}
      timers={timers}
      roshanStatus={roshanStatus}
      settings={settings}
      gsiStatus={gsiStatus}
      overlayState={overlayState}
      postMatchResult={postMatchResult}
      setPostMatchResult={setPostMatchResult}
      autoStatus={autoStatus}
      advisorNote={advisorNote}
      setAdvisorNote={setAdvisorNote}
      scannedAllies={scannedAllies}
      setScannedAllies={setScannedAllies}
      scannedEnemies={scannedEnemies}
      setScannedEnemies={setScannedEnemies}
      scanStatus={scanStatus}
      scanError={scanError}
      onSaveSettings={handleSaveSettings}
      onToggleTimer={handleToggleTimer}
      onTriggerRoshan={handleTriggerRoshan}
      onClearRoshan={handleClearRoshan}
      onToggleOverlay={handleToggleOverlay}
      onRefreshGsiStatus={refreshGsiStatus}
    />
  );
}
