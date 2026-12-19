import React, { useEffect, useState } from 'react';
import {
  Maximize2,
  MousePointerClick,
  Flame,
  ScanEye,
  ArrowUp,
  Loader2,
  Skull,
  Shield,
  MessageSquare,
} from 'lucide-react';
import { formatClock } from '../utils/timers';
import { formatHeroName } from '../data/heroes';
import RichText from './RichText';

export default function Overlay({
  gsi,
  timers,
  roshanStatus,
  overlayState,
  coachSnippet,
  deathNote,
  advisorNote,
  scannedEnemies,
  scanStatus,
  scanError,
  onToggleOverlay,
  onToggleClickThrough,
  onTriggerRoshan,
}) {
  const [activeCardTab, setActiveCardTab] = useState('items');
  const [quickQ, setQuickQ] = useState('');
  const [asking, setAsking] = useState(false);
  const [localError, setLocalError] = useState('');

  useEffect(() => {
    if (deathNote?.at) setActiveCardTab('coach');
  }, [deathNote?.at]);

  useEffect(() => {
    if (coachSnippet?.at) setActiveCardTab('coach');
  }, [coachSnippet?.at]);

  useEffect(() => {
    if (advisorNote) setActiveCardTab('items');
  }, [advisorNote]);

  const upcomingTimers = timers
    .filter((t) => t.enabled && !t.done && t.remaining !== null)
    .sort((a, b) => a.remaining - b.remaining)
    .slice(0, 4);

  const heroName = formatHeroName(gsi?.hero?.rawName);
  const player = gsi?.player;

  async function handleScanClick() {
    setLocalError('');
    try {
      await window.moodyApi.scanScreenHeroes({});
    } catch (err) {
      setLocalError(err.message || 'Gagal scan.');
    }
  }

  async function handleQuickAsk(e) {
    e.preventDefault();
    const q = quickQ.trim();
    if (!q || asking) return;
    setQuickQ('');
    setLocalError('');
    setAsking(true);
    setActiveCardTab('coach');
    try {
      await window.moodyApi.askQuickCoach({ question: q });
    } catch (err) {
      setLocalError(err.message || 'Gagal menghubungi GLaDOS.');
    } finally {
      setAsking(false);
    }
  }

  const displayError = localError || scanError;

  return (
    <div className="h-screen w-screen p-1">
      <div className="flex h-full flex-col rounded-lg border border-white/[0.12] bg-[#0a0a11]/[0.88] p-2 text-[#f4f4f8] backdrop-blur-md">
        {/* Slim Draggable Header */}
        <div className="drag-region flex items-center justify-between border-b border-white/[0.07] pb-1.5">
          <div className="flex items-center gap-1.5">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                gsi?.connected ? 'bg-emerald-400' : 'bg-[#7c6af7]'
              }`}
            />
            <span className="text-[10px] font-semibold tracking-tight text-zinc-200">
              GLaDOS
            </span>
            <span className="tabular-nums rounded bg-white/[0.07] px-1 py-0.5 font-mono text-[10px] text-zinc-200">
              {gsi?.connected ? formatClock(gsi.clockTime) : 'WAIT'}
            </span>
          </div>

          <div className="no-drag flex items-center gap-0.5">
            <button
              onClick={handleScanClick}
              disabled={scanStatus === 'scanning'}
              className="btn-tactile rounded bg-[#7c6af7]/20 p-1 text-[#c4b5fd] hover:bg-[#7c6af7]/35 disabled:opacity-50"
              title="Scan 10 Hero (Alt+S)"
            >
              {scanStatus === 'scanning' ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <ScanEye className="h-3 w-3" />
              )}
            </button>
            <button
              onClick={onTriggerRoshan}
              className="btn-tactile rounded bg-rose-500/15 p-1 text-rose-300 hover:bg-rose-500/30"
              title="Roshan Mati (Alt+R)"
            >
              <Flame className="h-3 w-3" />
            </button>
            <button
              onClick={onToggleClickThrough}
              className={`btn-tactile rounded p-1 ${
                overlayState?.clickThrough
                  ? 'bg-amber-500/25 text-amber-200'
                  : 'bg-white/[0.06] text-zinc-400 hover:text-white'
              }`}
              title="Click-Through (Alt+C)"
            >
              <MousePointerClick className="h-3 w-3" />
            </button>
            <button
              onClick={onToggleOverlay}
              className="btn-tactile rounded bg-white/[0.06] p-1 text-zinc-400 hover:text-white"
              title="Dashboard (Alt+M)"
            >
              <Maximize2 className="h-3 w-3" />
            </button>
          </div>
        </div>

        {/* Compact Single-Block Hero + Stats */}
        <div className="mt-1.5 flex items-center justify-between gap-1 rounded-md border border-white/[0.06] bg-white/[0.03] px-2 py-1 text-[10px]">
          <div className="flex min-w-0 items-center gap-1">
            <span className="truncate font-semibold text-zinc-100">
              {gsi?.hero ? `${heroName} ${gsi.hero.level}` : 'Menunggu Match'}
            </span>
            {gsi?.hero && !gsi.hero.alive && (
              <span className="tabular-nums shrink-0 rounded bg-rose-500/20 px-1 font-mono text-[9px] text-rose-300">
                {gsi.hero.respawnSeconds}s
              </span>
            )}
          </div>
          <span className="tabular-nums shrink-0 font-mono text-[10px] text-zinc-300">
            {player
              ? `${player.kills}/${player.deaths}/${player.assists} · ${player.gold}g`
              : '—'}
          </span>
        </div>

        {/* Scanned Enemy Lineup (1 compact line) */}
        {scannedEnemies.length > 0 && (
          <div className="mt-1 truncate rounded bg-[#7c6af7]/10 px-2 py-0.5 text-[9px] text-[#d6ccff]">
            <span className="font-semibold text-[#a799ff]">VS </span>
            {scannedEnemies.join(' · ')}
          </div>
        )}

        {/* Roshan Slim Strip */}
        {roshanStatus && (
          <div className="mt-1 flex items-center justify-between rounded bg-rose-500/15 px-2 py-0.5 text-[10px] text-rose-200">
            <span className="truncate font-medium">{roshanStatus.phaseLabel}</span>
            <span className="tabular-nums font-mono">
              {roshanStatus.aegisRemaining > 0
                ? `Aegis ${formatClock(roshanStatus.aegisRemaining)}`
                : `Max ${formatClock(roshanStatus.maxRemaining)}`}
            </span>
          </div>
        )}

        {/* Tight 2x2 Objective Timers */}
        <div className="mt-1.5 grid grid-cols-2 gap-1">
          {upcomingTimers.map((t) => (
            <div
              key={t.id}
              className={`flex items-center justify-between rounded border px-1.5 py-1 ${
                t.isAlerting
                  ? 'border-[#7c6af7]/70 bg-[#7c6af7]/25 text-white'
                  : 'border-white/[0.06] bg-white/[0.025] text-zinc-200'
              }`}
            >
              <span className="truncate pr-1 text-[10px] font-medium">
                {t.label.replace(' Rune', '').replace(' Pool', '').replace(' Shrine', '')}
              </span>
              <span className="tabular-nums font-mono text-[11px] font-semibold">
                {formatClock(t.remaining)}
              </span>
            </div>
          ))}
        </div>

        {/* Live Analysis Box */}
        <div className="mt-1.5 flex min-h-0 flex-1 flex-col rounded-md border border-white/[0.07] bg-black/30">
          <div className="flex items-center justify-between border-b border-white/[0.06] px-1.5 py-1">
            <div className="flex gap-1">
              <button
                type="button"
                onClick={() => setActiveCardTab('items')}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[9px] font-medium ${
                  activeCardTab === 'items'
                    ? 'bg-[#7c6af7]/25 text-[#d6ccff]'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                <Shield className="h-2.5 w-2.5" />
                Items
              </button>
              <button
                type="button"
                onClick={() => setActiveCardTab('coach')}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[9px] font-medium ${
                  activeCardTab === 'coach'
                    ? 'bg-[#7c6af7]/25 text-[#d6ccff]'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                {deathNote ? (
                  <Skull className="h-2.5 w-2.5 text-rose-400" />
                ) : (
                  <MessageSquare className="h-2.5 w-2.5" />
                )}
                Death/Coach
              </button>
            </div>
            {scanStatus === 'scanning' && (
              <span className="text-[9px] text-[#a799ff]">Scan...</span>
            )}
          </div>

          <div className="flex-1 overflow-y-auto px-2 py-1.5 text-[10px] leading-snug text-zinc-200">
            {displayError && (
              <div className="mb-1 rounded bg-rose-500/15 px-1.5 py-1 text-[9px] text-rose-200">
                {displayError}
              </div>
            )}

            {activeCardTab === 'items' &&
              (advisorNote ? (
                <RichText text={advisorNote} className="text-zinc-300" />
              ) : (
                <div className="py-4 text-center text-[10px] text-zinc-500">
                  Buka Scoreboard (<span className="font-mono text-zinc-300">Tab</span>) lalu tekan <span className="font-mono text-[#c4b5fd]">Alt+S</span> untuk scan 100% akurat.
                </div>
              ))}

            {activeCardTab === 'coach' && (
              <div className="space-y-1.5">
                {asking && (
                  <div className="flex items-center gap-1 text-[9px] text-[#a799ff]">
                    <Loader2 className="h-2.5 w-2.5 animate-spin" />
                    Thinking...
                  </div>
                )}

                {deathNote && (
                  <div className="rounded border border-rose-500/25 bg-rose-500/10 p-1.5">
                    <div className="mb-0.5 font-semibold text-rose-300">
                      💀 Respawn @{formatClock(deathNote.clockTime)}
                    </div>
                    <RichText text={deathNote.text} className="text-zinc-200" />
                  </div>
                )}

                {coachSnippet?.answer && (
                  <div className="rounded border border-white/[0.06] bg-white/[0.03] p-1.5">
                    <div className="mb-0.5 text-[9px] text-[#a799ff]">
                      {coachSnippet.question}
                    </div>
                    <RichText text={coachSnippet.answer} className="text-zinc-200" />
                  </div>
                )}

                {!deathNote && !coachSnippet?.answer && !asking && (
                  <div className="py-4 text-center text-[10px] text-zinc-500">
                    Auto-muncul saat mati, atau tanya di bawah.
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Ultra-Slim Ask Input */}
        {!overlayState?.clickThrough ? (
          <form onSubmit={handleQuickAsk} className="mt-1.5 flex items-center gap-1">
            <input
              type="text"
              value={quickQ}
              onChange={(e) => setQuickQ(e.target.value)}
              placeholder="Ask GLaDOS..."
              className="h-6 flex-1 rounded border border-white/[0.08] bg-black/40 px-2 text-[10px] text-zinc-100 placeholder-zinc-600 focus:border-[#7c6af7]/60 focus:outline-none"
            />
            <button
              type="submit"
              disabled={asking || !quickQ.trim()}
              className="btn-tactile flex h-6 w-6 shrink-0 items-center justify-center rounded bg-[#7c6af7] text-white hover:bg-[#6d5ae8] disabled:opacity-40"
            >
              <ArrowUp className="h-3 w-3" />
            </button>
          </form>
        ) : (
          <div className="mt-1 text-center font-mono text-[9px] text-amber-300/80">
            LOCKED · Alt+C to unlock
          </div>
        )}
      </div>
    </div>
  );
}
