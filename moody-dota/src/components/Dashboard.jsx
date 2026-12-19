import React, { useState } from 'react';
import {
  Activity,
  Compass,
  MessageSquare,
  BarChart3,
  Settings,
  Layers,
  Flame,
  ShieldCheck,
  Radio,
  ScanEye,
} from 'lucide-react';
import HeroHudCard from './HeroHudCard';
import ObjectiveTimersPanel from './ObjectiveTimersPanel';
import DraftAdvisorPanel from './DraftAdvisorPanel';
import QuickCoachPanel from './QuickCoachPanel';
import PostMatchPanel from './PostMatchPanel';
import SettingsPanel from './SettingsPanel';
import { formatClock } from '../utils/timers';

const NAV_ITEMS = [
  { id: 'live', label: 'Live Telemetry', sub: 'HUD & Objective Timers', icon: Activity },
  { id: 'draft', label: 'Draft & Items', sub: 'Counter & Situational Build', icon: Compass },
  { id: 'coach', label: 'Quick Coach', sub: 'Respawn Q&A', icon: MessageSquare },
  { id: 'postmatch', label: 'Post-Match', sub: 'OpenDota & Discord', icon: BarChart3 },
  { id: 'settings', label: 'Settings', sub: 'GSI, Keys & Audio', icon: Settings },
];

function getStatusMeta(gsi) {
  if (!gsi || !gsi.connected || gsi.phase === 'WAITING') {
    return { label: 'Menunggu Dota 2', dot: 'bg-zinc-500', text: 'text-zinc-400' };
  }
  if (gsi.phase === 'MENU') {
    return { label: 'Di Menu', dot: 'bg-sky-400', text: 'text-sky-300' };
  }
  if (gsi.phase === 'DRAFT') {
    return { label: 'Fase Draft', dot: 'bg-amber-400', text: 'text-amber-300' };
  }
  if (gsi.phase === 'POST_GAME') {
    return { label: 'Post-Game', dot: 'bg-[#9b8afb]', text: 'text-[#c4b5fd]' };
  }
  const min = Math.max(0, Math.floor((gsi.clockTime || 0) / 60));
  return {
    label: `In-Game · Menit ${min}`,
    dot: 'bg-emerald-400',
    text: 'text-emerald-300',
  };
}

export default function Dashboard({
  gsi,
  timers,
  roshanStatus,
  settings,
  gsiStatus,
  overlayState,
  postMatchResult,
  setPostMatchResult,
  autoStatus,
  advisorNote,
  setAdvisorNote,
  scannedAllies,
  setScannedAllies,
  scannedEnemies,
  setScannedEnemies,
  scanStatus,
  scanError,
  onSaveSettings,
  onToggleTimer,
  onTriggerRoshan,
  onClearRoshan,
  onToggleOverlay,
  onRefreshGsiStatus,
}) {
  const [activeTab, setActiveTab] = useState('live');
  const status = getStatusMeta(gsi);
  const currentNav = NAV_ITEMS.find((n) => n.id === activeTab) || NAV_ITEMS[0];

  return (
    <div className="flex h-screen bg-[#08080c] text-[#f4f4f8]">
      {/* Left Navigation Rail */}
      <aside className="flex w-56 shrink-0 flex-col border-r border-white/[0.075] bg-[#0b0b11]">
        {/* Brand */}
        <div className="flex h-14 items-center gap-2.5 border-b border-white/[0.06] px-4">
          <div className="flex h-7 w-7 items-center justify-center rounded-md border border-[#7c6af7]/40 bg-[#7c6af7]/15 text-xs font-semibold tracking-tight text-[#c4b5fd]">
            MD
          </div>
          <div className="min-w-0">
            <div className="truncate text-[13px] font-semibold tracking-tight text-[#f4f4f8]">
              Moody Dota
            </div>
            <div className="text-[10px] font-medium uppercase tracking-[0.12em] text-zinc-500">
              Moody Blues
            </div>
          </div>
        </div>

        {/* Live Telemetry Box */}
        <div className="mx-3 mt-3 rounded-lg border border-white/[0.07] bg-[#101018] p-3">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium">
              <span className={`h-1.5 w-1.5 rounded-full ${status.dot}`} />
              <span className={status.text}>{status.label}</span>
            </span>
          </div>
          <div className="mt-2 flex items-baseline justify-between border-t border-white/[0.05] pt-2">
            <span className="text-[10px] uppercase tracking-wider text-zinc-500">Clock</span>
            <span className="tabular-nums font-mono text-sm font-medium text-zinc-200">
              {gsi?.connected ? formatClock(gsi.clockTime) : '--:--'}
            </span>
          </div>
        </div>

        {/* Navigation */}
        <nav className="mt-4 flex-1 space-y-0.5 px-2.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setActiveTab(item.id)}
                className={`btn-tactile group relative flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] font-medium ${
                  active
                    ? 'bg-white/[0.07] text-[#f4f4f8]'
                    : 'text-zinc-400 hover:bg-white/[0.035] hover:text-zinc-200'
                }`}
              >
                {active && (
                  <span className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-[#7c6af7]" />
                )}
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    active ? 'text-[#a799ff]' : 'text-zinc-500 group-hover:text-zinc-300'
                  }`}
                />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Bottom Quick Controls & Safety Footer */}
        <div className="space-y-1.5 border-t border-white/[0.06] p-3">
          <button
            onClick={onToggleOverlay}
            className={`btn-tactile flex w-full items-center justify-between rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
              overlayState?.visible
                ? 'border-[#7c6af7]/50 bg-[#7c6af7]/15 text-[#d6ccff]'
                : 'border-white/[0.08] bg-[#101018] text-zinc-300 hover:border-white/[0.15] hover:text-white'
            }`}
          >
            <span className="inline-flex items-center gap-1.5">
              <Layers className="h-3.5 w-3.5 text-[#9b8afb]" />
              Overlay
            </span>
            <kbd className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
              Alt+M
            </kbd>
          </button>

          <button
            onClick={onTriggerRoshan}
            className="btn-tactile flex w-full items-center justify-between rounded-lg border border-white/[0.08] bg-[#101018] px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:border-rose-500/35 hover:text-rose-200"
          >
            <span className="inline-flex items-center gap-1.5">
              <Flame className="h-3.5 w-3.5 text-rose-400" />
              Roshan Mati
            </span>
            <kbd className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
              Alt+R
            </kbd>
          </button>

          <button
            onClick={() => setActiveTab('draft')}
            className="btn-tactile flex w-full items-center justify-between rounded-lg border border-white/[0.08] bg-[#101018] px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:border-[#7c6af7]/45 hover:text-white"
          >
            <span className="inline-flex items-center gap-1.5">
              <ScanEye className="h-3.5 w-3.5 text-[#9b8afb]" />
              Scan 10 Hero
            </span>
            <kbd className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
              Alt+S
            </kbd>
          </button>

          <div className="flex items-center justify-between pt-1.5 text-[10px] text-zinc-500">
            <span className="inline-flex items-center gap-1">
              <ShieldCheck className="h-3 w-3 text-emerald-500/80" />
              VAC-Safe GSI
            </span>
            <span className="inline-flex items-center gap-1 font-mono">
              <Radio className="h-2.5 w-2.5 text-zinc-500" />
              :4190
            </span>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Clean Top Sub-Header */}
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-white/[0.06] px-6">
          <div className="flex items-baseline gap-2.5">
            <h1 className="text-sm font-semibold tracking-tight text-[#f4f4f8]">
              {currentNav.label}
            </h1>
            <span className="text-xs text-zinc-500">{currentNav.sub}</span>
          </div>

          {!gsiStatus?.installed && activeTab !== 'settings' && (
            <button
              onClick={() => setActiveTab('settings')}
              className="btn-tactile rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-200 hover:bg-amber-500/20"
            >
              Pasang Config GSI →
            </button>
          )}
        </header>

        {/* Scrollable Workspace */}
        <main className="flex-1 overflow-y-auto px-6 py-5">
          <div className="mx-auto max-w-5xl space-y-5">
            {activeTab === 'live' && (
              <>
                <HeroHudCard gsi={gsi} />
                <ObjectiveTimersPanel
                  timers={timers}
                  roshanStatus={roshanStatus}
                  onToggleTimer={onToggleTimer}
                  onTriggerRoshan={onTriggerRoshan}
                  onClearRoshan={onClearRoshan}
                />
              </>
            )}

            {activeTab === 'draft' && (
              <DraftAdvisorPanel
                gsi={gsi}
                settings={settings}
                onSaveSettings={onSaveSettings}
                advice={advisorNote}
                setAdvice={setAdvisorNote}
                alliedHeroes={scannedAllies}
                setAlliedHeroes={setScannedAllies}
                selectedEnemies={scannedEnemies}
                setSelectedEnemies={setScannedEnemies}
                scanStatus={scanStatus}
                scanError={scanError}
              />
            )}

            {activeTab === 'coach' && <QuickCoachPanel settings={settings} />}

            {activeTab === 'postmatch' && (
              <PostMatchPanel
                settings={settings}
                onSaveSettings={onSaveSettings}
                postMatchResult={postMatchResult}
                setPostMatchResult={setPostMatchResult}
                autoStatus={autoStatus}
              />
            )}

            {activeTab === 'settings' && (
              <SettingsPanel
                settings={settings}
                onSaveSettings={onSaveSettings}
                gsiStatus={gsiStatus}
                onRefreshGsiStatus={onRefreshGsiStatus}
              />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
