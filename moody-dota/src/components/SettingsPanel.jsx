import React, { useEffect, useState } from 'react';
import {
  FolderOpen,
  Wand2,
  Volume2,
  CheckCircle2,
  AlertCircle,
  Send,
  Check,
} from 'lucide-react';
import { TIMER_DEFINITIONS } from '../utils/timers';
import { triggerAlertAudio } from '../utils/audio';

export default function SettingsPanel({
  settings,
  onSaveSettings,
  gsiStatus,
  onRefreshGsiStatus,
}) {
  const [form, setForm] = useState(settings);
  const [savedNotice, setSavedNotice] = useState(false);
  const [setupMessage, setSetupMessage] = useState('');
  const [setupError, setSetupError] = useState('');
  const [discordTestMsg, setDiscordTestMsg] = useState('');

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  async function handleSave(e) {
    e.preventDefault();
    await onSaveSettings(form);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2200);
  }

  async function handleAutoSetupGsi() {
    setSetupMessage('');
    setSetupError('');
    const res = await window.moodyApi.autoSetupGsi();
    if (res.ok) {
      setSetupMessage(`Config GSI terpasang di ${res.configFile}`);
      onRefreshGsiStatus();
    } else {
      setSetupError(res.error || 'Gagal auto-setup GSI.');
    }
  }

  async function handlePickFolder() {
    setSetupMessage('');
    setSetupError('');
    const res = await window.moodyApi.pickDotaFolder();
    if (res.canceled) return;
    if (res.ok) {
      setSetupMessage(`Config GSI terpasang di ${res.configFile}`);
      onRefreshGsiStatus();
    } else {
      setSetupError(res.error || 'Folder bukan instalasi Dota 2 yang valid.');
    }
  }

  async function handleTestDiscord() {
    setDiscordTestMsg('');
    try {
      await window.moodyApi.testDiscordWebhook(form.discordWebhookUrl);
      setDiscordTestMsg('Embed tes berhasil dikirim ke Discord.');
    } catch (err) {
      setDiscordTestMsg(`Gagal: ${err.message}`);
    }
  }

  function handleTestAudio() {
    triggerAlertAudio({
      textId: 'GLaDOS aktif. Power Rune muncul dua puluh detik lagi.',
      textEn: 'GLaDOS telemetry online. Power Rune in twenty seconds. Try to control mid.',
      voice: form.ttsVoice || 'af_heart',
      ttsEnabled: form.ttsEnabled,
      chimeEnabled: form.chimeEnabled,
      volume: form.audioVolume,
      urgent: true,
      interrupt: true,
    });
  }

  return (
    <div className="space-y-5">
      {/* GSI Setup Section */}
      <section className="rounded-xl border border-white/[0.075] bg-[#101018]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-[#f4f4f8]">
              Dota 2 Game State Integration (GSI)
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              Resmi dari Valve · Menulis <span className="font-mono text-zinc-400">gamestate_integration_moody.cfg</span> tanpa menyentuh <span className="font-mono text-zinc-400">dota2.exe</span>
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleAutoSetupGsi}
              className="btn-tactile inline-flex items-center gap-1.5 rounded-lg bg-[#7c6af7] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#6d5ae8]"
            >
              <Wand2 className="h-3.5 w-3.5" />
              Auto-Detect &amp; Pasang
            </button>
            <button
              type="button"
              onClick={handlePickFolder}
              className="btn-tactile inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#14141f] px-3 py-1.5 text-xs font-medium text-zinc-300 hover:text-white"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              Pilih Folder
            </button>
          </div>
        </div>

        <div className="px-5 py-3.5">
          <div className="flex items-center gap-2 text-xs">
            {gsiStatus?.installed ? (
              <>
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                <span className="text-zinc-300">
                  Terpasang: <span className="font-mono text-zinc-400">{gsiStatus.configFile}</span>
                </span>
              </>
            ) : (
              <>
                <AlertCircle className="h-4 w-4 shrink-0 text-amber-400" />
                <span className="text-amber-200">
                  Config GSI belum terpasang. Klik Auto-Detect &amp; Pasang lalu restart Dota 2.
                </span>
              </>
            )}
          </div>
          {setupMessage && <p className="mt-2 text-xs text-emerald-300">{setupMessage}</p>}
          {setupError && <p className="mt-2 text-xs text-rose-300">{setupError}</p>}
        </div>
      </section>

      {/* Main Form */}
      <form
        onSubmit={handleSave}
        className="rounded-xl border border-white/[0.075] bg-[#101018]"
      >
        <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-[#f4f4f8]">
              Integrasi, Audio &amp; Timers
            </h2>
            <p className="text-xs text-zinc-500">
              Tersimpan lokal di AppData Windows — tidak pernah masuk Git.
            </p>
          </div>

          <button
            type="submit"
            className="btn-tactile inline-flex items-center gap-1.5 rounded-lg bg-[#7c6af7] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#6d5ae8]"
          >
            {savedNotice ? (
              <>
                <Check className="h-3.5 w-3.5" />
                Tersimpan
              </>
            ) : (
              'Simpan Settings'
            )}
          </button>
        </div>

        {/* Credentials Grid */}
        <div className="grid grid-cols-1 gap-4 border-b border-white/[0.06] p-5 md:grid-cols-2">
          <Field label="GEMINI_API_KEY">
            <input
              type="password"
              value={form.geminiApiKey || ''}
              onChange={(e) => setForm({ ...form, geminiApiKey: e.target.value })}
              placeholder="AIza..."
              className="w-full rounded-lg border border-white/[0.08] bg-[#0c0c13] px-3 py-2 text-xs text-zinc-100 placeholder-zinc-600 focus:border-[#7c6af7]/60 focus:outline-none"
            />
          </Field>

          <Field label="Gemini Model">
            <input
              type="text"
              value={form.geminiModel || 'gemini-3.8-flash'}
              onChange={(e) => setForm({ ...form, geminiModel: e.target.value })}
              className="w-full rounded-lg border border-white/[0.08] bg-[#0c0c13] px-3 py-2 font-mono text-xs text-zinc-100 focus:border-[#7c6af7]/60 focus:outline-none"
            />
          </Field>

          <Field label="STEAM_ACCOUNT_ID (Steam32 atau Steam64)">
            <input
              type="text"
              value={form.steamAccountId || ''}
              onChange={(e) => setForm({ ...form, steamAccountId: e.target.value })}
              placeholder="150720874"
              className="w-full rounded-lg border border-white/[0.08] bg-[#0c0c13] px-3 py-2 font-mono text-xs text-zinc-100 placeholder-zinc-600 focus:border-[#7c6af7]/60 focus:outline-none"
            />
          </Field>

          <Field label="DISCORD_WEBHOOK_URL">
            <div className="flex gap-2">
              <input
                type="password"
                value={form.discordWebhookUrl || ''}
                onChange={(e) => setForm({ ...form, discordWebhookUrl: e.target.value })}
                placeholder="https://discord.com/api/webhooks/..."
                className="flex-1 rounded-lg border border-white/[0.08] bg-[#0c0c13] px-3 py-2 text-xs text-zinc-100 placeholder-zinc-600 focus:border-[#7c6af7]/60 focus:outline-none"
              />
              <button
                type="button"
                onClick={handleTestDiscord}
                className="btn-tactile inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#14141f] px-3 text-xs text-zinc-300 hover:text-white"
              >
                <Send className="h-3 w-3" />
                Tes
              </button>
            </div>
            {discordTestMsg && (
              <p className="mt-1.5 text-[11px] text-[#c4b5fd]">{discordTestMsg}</p>
            )}
          </Field>
        </div>

        {/* Audio Section */}
        <div className="divide-y divide-white/[0.05] border-b border-white/[0.06]">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
            <div>
              <div className="text-xs font-medium text-zinc-200">
                Kokoro-82M TTS (100% Lokal)
              </div>
              <div className="text-[11px] text-zinc-500">
                Suara neural open-source di CPU, tanpa Windows SAPI
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <select
                value={form.ttsVoice || 'af_heart'}
                onChange={(e) => setForm({ ...form, ttsVoice: e.target.value })}
                className="rounded-lg border border-white/[0.08] bg-[#14141f] px-2.5 py-1.5 text-xs text-zinc-200 focus:border-[#7c6af7]/60 focus:outline-none"
              >
                <option value="af_heart">Heart (Cewek US · Grade A)</option>
                <option value="af_bella">Bella (Cewek US · Warm)</option>
                <option value="af_sky">Sky (Cewek US · Clear)</option>
                <option value="bf_emma">Emma (Cewek UK · Elegant)</option>
                <option value="bm_george">George (Cowok UK · Calm)</option>
              </select>

              <PillSwitch
                checked={Boolean(form.ttsEnabled)}
                onChange={(v) => setForm({ ...form, ttsEnabled: v })}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
            <div className="flex items-center gap-5">
              <div className="flex items-center gap-2.5">
                <span className="text-xs text-zinc-300">Chime Halus</span>
                <PillSwitch
                  checked={Boolean(form.chimeEnabled)}
                  onChange={(v) => setForm({ ...form, chimeEnabled: v })}
                />
              </div>

              <div className="flex items-center gap-2.5 text-xs text-zinc-400">
                <span className="tabular-nums font-mono">
                  {Math.round((form.audioVolume ?? 0.75) * 100)}%
                </span>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  value={form.audioVolume ?? 0.75}
                  onChange={(e) =>
                    setForm({ ...form, audioVolume: parseFloat(e.target.value) })
                  }
                  className="moody-range w-28"
                />
              </div>
            </div>

            <button
              type="button"
              onClick={handleTestAudio}
              className="btn-tactile inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#14141f] px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-[#7c6af7]/50 hover:text-white"
            >
              <Volume2 className="h-3.5 w-3.5 text-[#a799ff]" />
              Tes Suara Alert
            </button>
          </div>
        </div>

        {/* Objective Timers Toggles */}
        <div className="p-5">
          <div className="mb-3 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
            Objective Timers Aktif
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
            {TIMER_DEFINITIONS.map((t) => (
              <div
                key={t.id}
                className="flex items-center justify-between rounded-lg border border-white/[0.06] bg-[#0c0c13] px-3 py-2 text-xs text-zinc-300"
              >
                <span>{t.label}</span>
                <PillSwitch
                  checked={Boolean(form.timers?.[t.id])}
                  onChange={(v) =>
                    setForm({ ...form, timers: { ...form.timers, [t.id]: v } })
                  }
                />
              </div>
            ))}
          </div>
        </div>
      </form>
    </div>
  );
}

function Field({ label, children }) {
  return (
    <div>
      <label className="mb-1.5 block text-[11px] font-medium text-zinc-400">
        {label}
      </label>
      {children}
    </div>
  );
}

function PillSwitch({ checked, onChange }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors duration-150 ${
        checked ? 'bg-[#7c6af7]' : 'bg-white/[0.12]'
      }`}
    >
      <span
        className={`inline-block h-3 w-3 transform rounded-full bg-white transition-transform duration-150 ${
          checked ? 'translate-x-3.5' : 'translate-x-0.5'
        }`}
      />
    </button>
  );
}
