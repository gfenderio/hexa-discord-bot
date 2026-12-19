import React, { useState } from 'react';
import { BarChart3, Send, Loader2, Check, ExternalLink } from 'lucide-react';
import { HERO_ID_MAP } from '../data/heroes';
import { formatClock } from '../utils/timers';
import RichText from './RichText';

export default function PostMatchPanel({
  settings,
  onSaveSettings,
  postMatchResult,
  setPostMatchResult,
  autoStatus,
}) {
  const [loading, setLoading] = useState(false);
  const [sendingDiscord, setSendingDiscord] = useState(false);
  const [discordSent, setDiscordSent] = useState(false);
  const [error, setError] = useState('');

  async function handleAnalyze() {
    setError('');
    setDiscordSent(false);
    setLoading(true);
    try {
      const res = await window.moodyApi.analyzePostMatch({
        heroNameMap: HERO_ID_MAP,
      });
      setPostMatchResult(res);
    } catch (err) {
      setError(err.message || 'Gagal menganalisis match terakhir.');
    } finally {
      setLoading(false);
    }
  }

  async function handleSendDiscord() {
    if (!postMatchResult) return;
    setError('');
    setSendingDiscord(true);
    try {
      await window.moodyApi.sendPostMatchDiscord({
        match: postMatchResult.match,
        analysis: postMatchResult.analysis,
      });
      setDiscordSent(true);
    } catch (err) {
      setError(err.message || 'Gagal mengirim embed ke Discord.');
    } finally {
      setSendingDiscord(false);
    }
  }

  const autoEnabled = Boolean(settings?.autoPostMatchDiscord);

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-white/[0.075] bg-[#101018] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#f4f4f8]">
              Post-Match Analyzer &amp; Discord Report
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              Mengambil data match terakhir dari OpenDota, evaluasi via Gemini, dan kirim Rich Embed ke Discord.
            </p>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => onSaveSettings({ autoPostMatchDiscord: !autoEnabled })}
              className="btn-tactile inline-flex items-center gap-2 rounded-lg border border-white/[0.08] bg-[#14141f] px-3 py-1.5 text-xs text-zinc-300"
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  autoEnabled ? 'bg-emerald-400' : 'bg-zinc-600'
                }`}
              />
              Auto saat POST_GAME
            </button>

            <button
              onClick={handleAnalyze}
              disabled={loading}
              className="btn-tactile inline-flex items-center gap-1.5 rounded-lg bg-[#7c6af7] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#6d5ae8] disabled:opacity-55"
            >
              {loading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <BarChart3 className="h-3.5 w-3.5" />
              )}
              Analisa Match Terakhir
            </button>
          </div>
        </div>

        {autoStatus && (
          <div className="mt-3 rounded-lg border border-[#7c6af7]/30 bg-[#7c6af7]/10 px-3 py-2 text-xs text-[#d6ccff]">
            {autoStatus}
          </div>
        )}
        {error && (
          <div className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {error}
          </div>
        )}
      </section>

      {postMatchResult && (
        <section className="rounded-xl border border-white/[0.075] bg-[#101018]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
                    postMatchResult.match.won
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'bg-rose-500/15 text-rose-300'
                  }`}
                >
                  {postMatchResult.match.won ? 'Victory' : 'Defeat'}
                </span>
                <h3 className="text-base font-semibold text-[#f4f4f8]">
                  {postMatchResult.match.heroName}
                </h3>
                {postMatchResult.match.matchMode && (
                  <span className="rounded border border-white/[0.08] bg-[#14141f] px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                    {postMatchResult.match.matchMode}
                  </span>
                )}
                {postMatchResult.match.roleLabel && (
                  <span className="rounded border border-[#7c6af7]/30 bg-[#7c6af7]/10 px-1.5 py-0.5 text-[10px] font-medium text-[#c4b5fd]">
                    {postMatchResult.match.roleLabel}
                  </span>
                )}
                <span className="tabular-nums font-mono text-xs text-zinc-500">
                  {formatClock(postMatchResult.match.durationSec)} · #{postMatchResult.match.matchId}
                </span>
              </div>
              {postMatchResult.match.comparison?.winRateText && (
                <p className="mt-1 font-mono text-[11px] text-zinc-500">
                  {postMatchResult.match.comparison.winRateText} · {postMatchResult.match.comparison.streakText}
                </p>
              )}
              <p className="mt-1.5 text-xs leading-relaxed text-zinc-300">
                {postMatchResult.analysis?.summary}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <a
                href={postMatchResult.match.openDotaUrl}
                target="_blank"
                rel="noreferrer"
                className="btn-tactile inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#14141f] px-3 py-1.5 text-xs text-zinc-300 hover:text-white"
              >
                OpenDota <ExternalLink className="h-3 w-3" />
              </a>

              <button
                onClick={handleSendDiscord}
                disabled={sendingDiscord}
                className="btn-tactile inline-flex items-center gap-1.5 rounded-lg border border-[#7c6af7]/45 bg-[#7c6af7]/15 px-3 py-1.5 text-xs font-medium text-[#d6ccff] hover:bg-[#7c6af7]/25 disabled:opacity-50"
              >
                {sendingDiscord ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : discordSent ? (
                  <Check className="h-3.5 w-3.5 text-emerald-300" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                {discordSent ? 'Terkirim' : 'Kirim ke Discord'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 divide-x divide-y divide-white/[0.05] border-b border-white/[0.06] sm:grid-cols-4 sm:divide-y-0">
            <MetricCell
              label="K / D / A"
              value={`${postMatchResult.match.kills}/${postMatchResult.match.deaths}/${postMatchResult.match.assists}`}
            />
            <MetricCell
              label="LH / DN"
              value={`${postMatchResult.match.lastHits}/${postMatchResult.match.denies}${
                postMatchResult.match.lhAt10 !== null ? ` (10m: ${postMatchResult.match.lhAt10})` : ''
              }`}
            />
            <MetricCell
              label="GPM / XPM"
              value={`${postMatchResult.match.gpm} / ${postMatchResult.match.xpm}`}
            />
            <MetricCell
              label="Hero / Tower Dmg"
              value={`${postMatchResult.match.heroDamage.toLocaleString('id-ID')} / ${postMatchResult.match.towerDamage.toLocaleString('id-ID')}`}
            />
          </div>

          <div className="grid grid-cols-1 divide-y divide-white/[0.06] md:grid-cols-2 md:divide-x md:divide-y-0">
            <div className="p-5">
              <div className="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
                What Worked
              </div>
              <ul className="space-y-2 text-[13px] text-zinc-200">
                {(postMatchResult.analysis?.goodPoints || []).map((pt, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="text-emerald-500">·</span>
                    <RichText text={pt} className="flex-1" />
                  </li>
                ))}
              </ul>
            </div>

            <div className="p-5">
              <div className="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                Where You Messed Up
              </div>
              <ul className="space-y-2 text-[13px] text-zinc-200">
                {(postMatchResult.analysis?.improvePoints || []).map((pt, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="text-amber-400">·</span>
                    <RichText text={pt} className="flex-1" />
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {Array.isArray(postMatchResult.analysis?.matchupLessons) &&
            postMatchResult.analysis.matchupLessons.length > 0 && (
              <div className="border-t border-white/[0.06] p-5">
                <div className="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-[#a799ff]">
                  Matchup &amp; Itemization
                </div>
                <ul className="space-y-2 text-[13px] text-zinc-200">
                  {postMatchResult.analysis.matchupLessons.map((pt, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="text-[#7c6af7]">·</span>
                      <RichText text={pt} className="flex-1" />
                    </li>
                  ))}
                </ul>
              </div>
            )}
        </section>
      )}
    </div>
  );
}

function MetricCell({ label, value }) {
  return (
    <div className="px-4 py-3">
      <div className="text-[10px] uppercase tracking-wider text-zinc-500">{label}</div>
      <div className="tabular-nums mt-1 font-mono text-sm font-semibold text-zinc-100">
        {value}
      </div>
    </div>
  );
}
