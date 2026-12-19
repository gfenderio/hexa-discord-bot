import React, { useMemo, useState } from 'react';
import {
  Search,
  X,
  Loader2,
  Sparkles,
  Shield,
  Trash2,
  ScanEye,
} from 'lucide-react';
import { DOTA_HEROES, HERO_ID_MAP, formatHeroName } from '../data/heroes';
import RichText from './RichText';

const ROLES = ['Auto', 'Pos 1', 'Pos 2', 'Pos 3', 'Pos 4', 'Pos 5'];

export default function DraftAdvisorPanel({
  gsi,
  settings,
  onSaveSettings,
  advice,
  setAdvice,
  alliedHeroes,
  setAlliedHeroes,
  selectedEnemies,
  setSelectedEnemies,
  scanStatus,
  scanError,
}) {
  const [query, setQuery] = useState('');
  const [role, setRole] = useState('Auto');
  const [loadingIntent, setLoadingIntent] = useState(null);
  const [lastIntent, setLastIntent] = useState('BUILD');
  const [localError, setLocalError] = useState('');

  const gameMode = settings?.preferredGameMode || 'TURBO';
  function setGameMode(mode) {
    onSaveSettings?.({ preferredGameMode: mode });
  }

  const autoRefreshBuild = settings?.autoRefreshBuild !== false;
  function setAutoRefreshBuild(nextVal) {
    const resolved = typeof nextVal === 'function' ? nextVal(autoRefreshBuild) : nextVal;
    onSaveSettings?.({ autoRefreshBuild: Boolean(resolved) });
  }

  const isScanning = loadingIntent === 'SCAN' || scanStatus === 'scanning';
  const error = localError || scanError;

  const filteredHeroes = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return DOTA_HEROES.slice(0, 12);
    return DOTA_HEROES.filter((h) => h.name.toLowerCase().includes(q)).slice(0, 12);
  }, [query]);

  function addEnemy(heroName) {
    if (selectedEnemies.includes(heroName) || selectedEnemies.length >= 5) return;
    setSelectedEnemies((prev) => [...prev, heroName]);
    setQuery('');
  }

  function removeEnemy(heroName) {
    setSelectedEnemies((prev) => prev.filter((x) => x !== heroName));
  }

  function handleSearchKeyDown(e) {
    if (e.key === 'Enter' && query.trim() && filteredHeroes.length > 0) {
      e.preventDefault();
      const firstUnselected = filteredHeroes.find(
        (h) => !selectedEnemies.includes(h.name)
      );
      if (firstUnselected) addEnemy(firstUnselected.name);
    }
  }

  async function handleAsk(intent) {
    setLocalError('');
    setLoadingIntent(intent);
    setLastIntent(intent);
    try {
      const res = await window.moodyApi.askDraftAdvisor({
        enemyHeroes: selectedEnemies,
        preferredRole: role === 'Auto' ? '' : role,
        gameMode,
        intent,
        heroNameMap: HERO_ID_MAP,
      });
      setAdvice(res.text || '');
    } catch (err) {
      setLocalError(err.message || 'Gagal menghubungi Gemini API.');
    } finally {
      setLoadingIntent(null);
    }
  }

  async function handleScanScreen() {
    setLocalError('');
    setLoadingIntent('SCAN');
    setLastIntent('BUILD');
    try {
      await window.moodyApi.scanScreenHeroes({
        preferredRole: role === 'Auto' ? '' : role,
        gameMode,
      });
    } catch (err) {
      setLocalError(err.message || 'Gagal scan 10 hero dari layar.');
    } finally {
      setLoadingIntent(null);
    }
  }

  const liveHero = gsi?.hero?.rawName ? formatHeroName(gsi.hero.rawName) : null;
  const itemCount = (gsi?.items?.slots || []).filter(Boolean).length;

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
      {/* Left: Controls & Auto-Scan */}
      <section className="rounded-xl border border-white/[0.075] bg-[#101018] p-5 lg:col-span-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[#f4f4f8]">
            Pick &amp; Item Advisor
          </h2>
          <div className="inline-flex rounded-lg border border-white/[0.07] bg-[#0c0c13] p-0.5">
            {['TURBO', 'NORMAL'].map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setGameMode(m)}
                className={`btn-tactile rounded-md px-2.5 py-1 font-mono text-[10px] font-semibold ${
                  gameMode === m
                    ? 'bg-[#7c6af7] text-white'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        {/* 1-Click Auto Scan 10 Heroes (VAC-safe screen capture) */}
        <button
          type="button"
          onClick={handleScanScreen}
          disabled={Boolean(loadingIntent) || isScanning}
          className="btn-tactile mt-3.5 flex w-full items-center justify-between rounded-lg border border-[#7c6af7]/45 bg-[#7c6af7]/15 px-3 py-2 text-xs font-semibold text-[#e9e3ff] hover:bg-[#7c6af7]/25 disabled:opacity-50"
        >
          <span className="inline-flex items-center gap-2">
            {isScanning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#c4b5fd]" />
            ) : (
              <ScanEye className="h-3.5 w-3.5 text-[#c4b5fd]" />
            )}
            {isScanning
              ? 'Membaca 10 Hero dari Layar...'
              : 'Auto-Scan 10 Hero (Buka Tab / Scoreboard)'}
          </span>
          <kbd className="rounded bg-black/30 px-1.5 py-0.5 font-mono text-[10px] text-[#c4b5fd]">
            Alt+S
          </kbd>
        </button>

        {/* Auto-build on inventory change toggle */}
        <div className="mt-2.5 flex items-center justify-between rounded-lg border border-white/[0.06] bg-[#0c0c13] px-3 py-2 text-[11px] text-zinc-400">
          <span>Auto-update build saat beli item (GSI)</span>
          <button
            type="button"
            role="switch"
            aria-checked={autoRefreshBuild}
            onClick={() => setAutoRefreshBuild((v) => !v)}
            className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors duration-150 ${
              autoRefreshBuild ? 'bg-[#7c6af7]' : 'bg-white/[0.12]'
            }`}
          >
            <span
              className={`inline-block h-3 w-3 transform rounded-full bg-white transition-transform duration-150 ${
                autoRefreshBuild ? 'translate-x-3.5' : 'translate-x-0.5'
              }`}
            />
          </button>
        </div>

        {/* Role Segmented Control */}
        <div className="mt-3.5">
          <div className="mb-1.5 text-[11px] font-medium text-zinc-400">Role</div>
          <div className="grid grid-cols-3 gap-1 rounded-lg border border-white/[0.06] bg-[#0c0c13] p-1 sm:grid-cols-6">
            {ROLES.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRole(r)}
                className={`btn-tactile rounded-md py-1 text-[11px] font-medium ${
                  role === r
                    ? 'bg-white/[0.1] text-white'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                {r}
              </button>
            ))}
          </div>
        </div>

        {/* Detected Allies (if scanned) */}
        {alliedHeroes.length > 0 && (
          <div className="mt-3.5">
            <div className="mb-1 text-[11px] font-medium text-emerald-400/90">
              Allied Team (Auto-Scanned)
            </div>
            <div className="flex flex-wrap gap-1.5 rounded-lg border border-emerald-500/15 bg-emerald-500/[0.04] p-2">
              {alliedHeroes.map((hero) => (
                <span
                  key={hero}
                  className="rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-200"
                >
                  {hero}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Enemy Lineup */}
        <div className="mt-3.5">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[11px] font-medium text-zinc-400">
              Enemy Lineup ({selectedEnemies.length}/5)
            </span>
            {(selectedEnemies.length > 0 || alliedHeroes.length > 0) && (
              <button
                type="button"
                onClick={() => {
                  setSelectedEnemies([]);
                  setAlliedHeroes([]);
                }}
                className="inline-flex items-center gap-1 text-[11px] text-zinc-500 hover:text-rose-300"
              >
                <Trash2 className="h-3 w-3" />
                Reset
              </button>
            )}
          </div>

          <div className="flex min-h-[38px] flex-wrap items-center gap-1.5 rounded-lg border border-white/[0.07] bg-[#0c0c13] p-2">
            {selectedEnemies.length === 0 && (
              <span className="px-1 text-xs text-zinc-600">
                Tekan Alt+S saat in-game untuk baca otomatis, atau cari manual di bawah
              </span>
            )}
            {selectedEnemies.map((hero) => (
              <span
                key={hero}
                className="inline-flex items-center gap-1 rounded-md border border-[#7c6af7]/35 bg-[#7c6af7]/15 px-2 py-0.5 text-xs font-medium text-[#d6ccff]"
              >
                {hero}
                <button
                  type="button"
                  onClick={() => removeEnemy(hero)}
                  className="text-[#a799ff] hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>

          <div className="relative mt-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleSearchKeyDown}
              placeholder="Override manual (opsional) — ketik lalu Enter"
              className="w-full rounded-lg border border-white/[0.08] bg-[#0c0c13] py-1.5 pl-8.5 pr-3 text-xs text-zinc-100 placeholder-zinc-600 focus:border-[#7c6af7]/60 focus:outline-none"
            />
          </div>

          {query.trim() && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {filteredHeroes.map((h) => {
                const active = selectedEnemies.includes(h.name);
                return (
                  <button
                    key={h.id}
                    type="button"
                    onClick={() => (active ? removeEnemy(h.name) : addEnemy(h.name))}
                    disabled={!active && selectedEnemies.length >= 5}
                    className={`btn-tactile rounded-md border px-2 py-1 text-xs ${
                      active
                        ? 'border-[#7c6af7]/60 bg-[#7c6af7]/20 text-[#e9e3ff]'
                        : 'border-white/[0.07] bg-[#14141f] text-zinc-300 hover:border-white/[0.16] hover:text-white disabled:opacity-35'
                    }`}
                  >
                    {h.name}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Action Buttons */}
        <div className="mt-4 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => handleAsk('PICK')}
            disabled={Boolean(loadingIntent)}
            className="btn-tactile flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#161622] px-3 py-2 text-xs font-semibold text-zinc-100 hover:border-[#7c6af7]/50 hover:text-white disabled:opacity-50"
          >
            {loadingIntent === 'PICK' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#a799ff]" />
            ) : (
              <Sparkles className="h-3.5 w-3.5 text-[#a799ff]" />
            )}
            Suggest Pick
          </button>

          <button
            type="button"
            onClick={() => handleAsk('BUILD')}
            disabled={Boolean(loadingIntent)}
            className="btn-tactile flex items-center justify-center gap-1.5 rounded-lg bg-[#7c6af7] px-3 py-2 text-xs font-semibold text-white hover:bg-[#6d5ae8] disabled:opacity-50"
          >
            {loadingIntent === 'BUILD' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Shield className="h-3.5 w-3.5" />
            )}
            Item &amp; Counter
          </button>
        </div>
      </section>

      {/* Right: GLaDOS Briefing Output */}
      <section className="flex flex-col rounded-xl border border-white/[0.075] bg-[#101018] p-5 lg:col-span-7">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-3">
          <div>
            <h3 className="text-sm font-semibold text-[#f4f4f8]">
              GLaDOS Tactical Briefing
            </h3>
            <p className="text-xs text-zinc-500">
              {lastIntent === 'PICK'
                ? `${gameMode} Pick & Ban Suggestion`
                : `${gameMode} Live Item & Counter Plan`}
            </p>
          </div>

          <div className="tabular-nums rounded-md border border-white/[0.07] bg-[#0c0c13] px-2.5 py-1 font-mono text-[11px] text-zinc-400">
            {liveHero
              ? `${liveHero} · ${gsi?.player?.gold ?? 0}g · ${itemCount} items`
              : 'GSI: Belum di dalam match'}
          </div>
        </div>

        {error && (
          <div className="mt-4 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            {error}
          </div>
        )}

        {!advice && !loadingIntent && !error && (
          <div className="flex flex-1 flex-col items-center justify-center py-16 text-center">
            <p className="text-xs font-medium text-zinc-400">
              Tekan <kbd className="rounded bg-white/[0.08] px-1.5 py-0.5 font-mono text-[11px] text-[#c4b5fd]">Alt+S</kbd> saat 10 hero tampil di Dota 2 — otomatis baca semua hero &amp; buat Item Plan.
            </p>
            <p className="mt-1.5 text-[11px] text-zinc-600">
              Atau klik <span className="text-zinc-300">Suggest Pick</span> sebelum draft untuk rekomendasi hero {gameMode}.
            </p>
          </div>
        )}

        {advice && (
          <div className="mt-4 rounded-lg border border-white/[0.06] bg-[#0c0c13] p-4 text-[13px] leading-relaxed text-zinc-300">
            <RichText text={advice} />
          </div>
        )}
      </section>
    </div>
  );
}
