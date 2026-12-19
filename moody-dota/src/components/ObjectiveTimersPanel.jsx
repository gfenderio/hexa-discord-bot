import React from 'react';
import { Flame, RotateCcw } from 'lucide-react';
import { formatClock } from '../utils/timers';

export default function ObjectiveTimersPanel({
  timers,
  roshanStatus,
  onToggleTimer,
  onTriggerRoshan,
  onClearRoshan,
}) {
  return (
    <section className="rounded-xl border border-white/[0.075] bg-[#101018]">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-3.5">
        <div>
          <h2 className="text-sm font-semibold tracking-tight text-[#f4f4f8]">
            Objective Timers
          </h2>
          <p className="text-xs text-zinc-500">
            Countdown sinkron dengan <span className="font-mono text-zinc-400">map.clock_time</span>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={onTriggerRoshan}
            className="btn-tactile inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/20"
          >
            <Flame className="h-3.5 w-3.5 text-rose-400" />
            Catat Roshan Mati
            <kbd className="ml-0.5 rounded bg-black/30 px-1 py-0.5 font-mono text-[10px] text-rose-300/80">
              Alt+R
            </kbd>
          </button>
          {roshanStatus && (
            <button
              onClick={onClearRoshan}
              className="btn-tactile rounded-lg border border-white/[0.08] bg-[#161622] p-1.5 text-zinc-400 hover:text-zinc-100"
              title="Reset Roshan Tracker"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Roshan Banner */}
      {roshanStatus && (
        <div className="border-b border-white/[0.06] bg-rose-500/[0.05] px-5 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-rose-200">
              Roshan · {roshanStatus.phaseLabel}
            </span>
            <span className="tabular-nums font-mono text-[11px] text-zinc-400">
              Mati @ {formatClock(roshanStatus.deathClockTime)}
            </span>
          </div>
          <div className="mt-2.5 grid grid-cols-3 gap-2.5">
            <RoshCell
              label="Aegis Habis (5m)"
              value={
                roshanStatus.aegisRemaining > 0
                  ? `${formatClock(roshanStatus.aegisRemaining)}`
                  : 'Expired'
              }
              sub={`@ ${formatClock(roshanStatus.aegisExpiresAt)}`}
            />
            <RoshCell
              label="Min Respawn (8m)"
              value={
                roshanStatus.minRemaining > 0
                  ? `${formatClock(roshanStatus.minRemaining)}`
                  : 'Terbuka'
              }
              sub={`@ ${formatClock(roshanStatus.minRespawnAt)}`}
            />
            <RoshCell
              label="Max Respawn (11m)"
              value={
                roshanStatus.maxRemaining > 0
                  ? `${formatClock(roshanStatus.maxRemaining)}`
                  : 'Pasti Hidup'
              }
              sub={`@ ${formatClock(roshanStatus.maxRespawnAt)}`}
            />
          </div>
        </div>
      )}

      {/* Timer Matrix */}
      <div className="grid grid-cols-1 gap-3 p-5 sm:grid-cols-2 lg:grid-cols-4">
        {timers.map((item) => (
          <div
            key={item.id}
            className={`relative overflow-hidden rounded-lg border p-3.5 transition-colors duration-150 ${
              !item.enabled
                ? 'border-white/[0.04] bg-[#0c0c13] opacity-50'
                : item.isAlerting
                  ? 'border-[#7c6af7]/60 bg-[#7c6af7]/[0.12]'
                  : 'border-white/[0.07] bg-[#14141f]'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-[13px] font-medium text-zinc-100">{item.label}</div>
                <div className="text-[11px] text-zinc-500">{item.scheduleText}</div>
              </div>

              {/* Clean Pill Toggle */}
              <button
                onClick={() => onToggleTimer(item.id)}
                role="switch"
                aria-checked={item.enabled}
                className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors duration-150 ${
                  item.enabled ? 'bg-[#7c6af7]' : 'bg-white/[0.12]'
                }`}
                title={item.enabled ? 'Matikan alert' : 'Aktifkan alert'}
              >
                <span
                  className={`inline-block h-3 w-3 transform rounded-full bg-white transition-transform duration-150 ${
                    item.enabled ? 'translate-x-3.5' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>

            <div className="mt-3.5 flex items-baseline justify-between">
              <span
                className={`tabular-nums font-mono text-2xl font-semibold tracking-tight ${
                  item.done
                    ? 'text-zinc-600'
                    : item.isAlerting
                      ? 'text-[#d6ccff]'
                      : 'text-[#f4f4f8]'
                }`}
              >
                {item.done ? 'Done' : formatClock(item.remaining)}
              </span>
              {!item.done && item.nextAt !== null && (
                <span className="tabular-nums font-mono text-[11px] text-zinc-500">
                  @{formatClock(item.nextAt)}
                </span>
              )}
            </div>

            {/* Bottom Hairline Progress */}
            <div className="absolute inset-x-0 bottom-0 h-[2px] bg-white/[0.05]">
              <div
                className={`h-full transition-[width] duration-300 ${
                  item.isAlerting ? 'bg-[#a799ff]' : 'bg-[#7c6af7]/60'
                }`}
                style={{ width: `${item.progress}%` }}
              />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function RoshCell({ label, value, sub }) {
  return (
    <div className="rounded-lg border border-white/[0.06] bg-[#0d0d14] px-3 py-2">
      <div className="text-[10px] uppercase tracking-wider text-zinc-500">{label}</div>
      <div className="mt-0.5 flex items-baseline justify-between">
        <span className="tabular-nums font-mono text-sm font-semibold text-zinc-100">
          {value}
        </span>
        <span className="tabular-nums font-mono text-[10px] text-zinc-500">{sub}</span>
      </div>
    </div>
  );
}
