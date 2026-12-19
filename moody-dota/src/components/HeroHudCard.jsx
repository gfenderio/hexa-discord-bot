import React from 'react';
import { formatHeroName } from '../data/heroes';

export default function HeroHudCard({ gsi }) {
  const hero = gsi?.hero;
  const player = gsi?.player;
  const items = gsi?.items || { slots: [], backpack: [], neutral: null, teleport: null };

  const heroName = formatHeroName(hero?.rawName);
  const hpPct = hero?.healthPercent ?? 0;
  const mpPct = hero?.manaPercent ?? 0;

  return (
    <section className="rounded-xl border border-white/[0.075] bg-[#101018]">
      {/* Top Row: Identity + Gold */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.06] px-5 py-4">
        <div className="flex items-center gap-3.5">
          <div className="tabular-nums flex h-10 w-10 items-center justify-center rounded-lg border border-white/[0.1] bg-[#161622] font-mono text-sm font-semibold text-[#c4b5fd]">
            {hero?.level ?? '—'}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-[15px] font-semibold tracking-tight text-[#f4f4f8]">
                {heroName}
              </h2>
              {hero && !hero.alive && (
                <span className="tabular-nums rounded bg-rose-500/15 px-1.5 py-0.5 font-mono text-[11px] font-medium text-rose-300">
                  Respawn {hero.respawnSeconds}s
                </span>
              )}
              {hero?.aghanimsShard && (
                <span className="rounded bg-[#7c6af7]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#c4b5fd]">
                  Shard
                </span>
              )}
              {hero?.aghanimsScepter && (
                <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                  Aghs
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-zinc-500">
              {player?.name || 'Menunggu data player dari Dota 2 GSI'}
              {player?.teamName ? ` · ${player.teamName.toUpperCase()}` : ''}
            </p>
          </div>
        </div>

        {/* Gold */}
        <div className="flex items-baseline gap-1.5 rounded-lg border border-amber-400/15 bg-amber-400/[0.06] px-3 py-1.5">
          <span className="tabular-nums font-mono text-base font-semibold text-amber-300">
            {(player?.gold ?? 0).toLocaleString('id-ID')}
          </span>
          <span className="text-[11px] text-amber-300/60">gold</span>
        </div>
      </div>

      {/* Vitals + Stats */}
      <div className="grid grid-cols-1 divide-y divide-white/[0.06] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
        {/* HP & Mana */}
        <div className="space-y-3 px-5 py-4 lg:col-span-5">
          <div>
            <div className="mb-1.5 flex items-center justify-between text-[11px]">
              <span className="font-medium text-zinc-400">Health</span>
              <span className="tabular-nums font-mono text-zinc-300">
                {hero ? `${hero.health} / ${hero.maxHealth}` : '—'}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
              <div
                className="h-full rounded-full bg-emerald-500 transition-[width] duration-300"
                style={{ width: `${hpPct}%` }}
              />
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between text-[11px]">
              <span className="font-medium text-zinc-400">Mana</span>
              <span className="tabular-nums font-mono text-zinc-300">
                {hero ? `${hero.mana} / ${hero.maxMana}` : '—'}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
              <div
                className="h-full rounded-full bg-sky-500 transition-[width] duration-300"
                style={{ width: `${mpPct}%` }}
              />
            </div>
          </div>
        </div>

        {/* 4 Key Telemetry Columns */}
        <div className="grid grid-cols-2 divide-x divide-y divide-white/[0.05] sm:grid-cols-4 sm:divide-y-0 lg:col-span-7">
          <TelemetryCell
            label="K / D / A"
            value={player ? `${player.kills}/${player.deaths}/${player.assists}` : '—'}
          />
          <TelemetryCell
            label="LH / DN"
            value={player ? `${player.lastHits}/${player.denies}` : '—'}
          />
          <TelemetryCell label="GPM" value={player ? `${player.gpm}` : '—'} />
          <TelemetryCell label="XPM" value={player ? `${player.xpm}` : '—'} />
        </div>
      </div>

      {/* Inventory Strip */}
      <div className="border-t border-white/[0.06] px-5 py-3.5">
        <div className="mb-2 flex items-center justify-between text-[11px]">
          <span className="font-medium uppercase tracking-wider text-zinc-500">
            Inventory
          </span>
          {items.neutral && (
            <span className="rounded border border-white/[0.08] bg-[#161622] px-2 py-0.5 capitalize text-zinc-300">
              Neutral: {items.neutral.name}
            </span>
          )}
        </div>

        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          {Array.from({ length: 6 }).map((_, idx) => {
            const slot = items.slots?.[idx];
            return (
              <div
                key={idx}
                className={`flex min-h-[42px] flex-col items-center justify-center rounded-lg border px-2 py-1.5 text-center ${
                  slot
                    ? 'border-white/[0.1] bg-[#161622] text-zinc-100'
                    : 'border-white/[0.04] bg-[#0c0c12] text-zinc-600'
                }`}
              >
                <span className="line-clamp-2 text-[11px] font-medium capitalize leading-tight">
                  {slot ? slot.name : `Slot ${idx + 1}`}
                </span>
                {slot?.cooldown > 0 && (
                  <span className="tabular-nums mt-0.5 font-mono text-[10px] text-amber-300">
                    {slot.cooldown}s
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

function TelemetryCell({ label, value }) {
  return (
    <div className="flex flex-col justify-center px-4 py-3.5">
      <span className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
        {label}
      </span>
      <span className="tabular-nums mt-1 font-mono text-base font-semibold text-zinc-100">
        {value}
      </span>
    </div>
  );
}
