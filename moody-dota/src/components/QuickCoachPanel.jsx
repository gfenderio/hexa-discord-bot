import React, { useRef, useState } from 'react';
import { Mic, MicOff, ArrowUp, Volume2, Loader2 } from 'lucide-react';
import { speakIndonesian } from '../utils/audio';
import RichText from './RichText';

const QUICK_PROMPTS = [
  'BKB or Manta next?',
  'Good timing for Smoke or Roshan?',
  'Best fight positioning right now?',
  'Keep farming or join fights?',
];

export default function QuickCoachPanel({ settings }) {
  const [question, setQuestion] = useState('');
  const [messages, setMessages] = useState([
    {
      role: 'moody',
      text: 'GLaDOS online. Ask quickly while you are busy respawning — I am already monitoring your questionable gold and item choices.',
    },
  ]);
  const [loading, setLoading] = useState(false);
  const [listening, setListening] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(true);
  const recognitionRef = useRef(null);

  async function sendQuestion(qText) {
    const clean = (qText || question).trim();
    if (!clean || loading) return;

    setQuestion('');
    setMessages((prev) => [...prev, { role: 'user', text: clean }]);
    setLoading(true);

    try {
      const res = await window.moodyApi.askQuickCoach({ question: clean });
      const reply = res.text || 'Tidak ada respons.';
      setMessages((prev) => [...prev, { role: 'moody', text: reply }]);
      if (speakReplies && settings?.ttsEnabled) {
        speakIndonesian(reply, settings.audioVolume ?? 0.75, settings.ttsVoice || 'af_heart');
      }
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: 'error', text: err.message || 'Gagal menghubungi Gemini.' },
      ]);
    } finally {
      setLoading(false);
    }
  }

  function toggleVoiceInput() {
    const SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'error',
          text: 'Web Speech Recognition tidak tersedia di runtime ini. Gunakan input teks.',
        },
      ]);
      return;
    }

    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    const rec = new SpeechRecognition();
    rec.lang = 'id-ID';
    rec.interimResults = false;
    rec.maxAlternatives = 1;

    rec.onstart = () => setListening(true);
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    rec.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript;
      if (transcript) sendQuestion(transcript);
    };

    recognitionRef.current = rec;
    rec.start();
  }

  return (
    <section className="flex h-[560px] flex-col rounded-xl border border-white/[0.075] bg-[#101018]">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-3.5">
        <div>
          <h2 className="text-sm font-semibold text-[#f4f4f8]">Quick Coach</h2>
          <p className="text-xs text-zinc-500">
            Menyertakan hero, menit, gold, K/D/A, dan inventory GSI secara otomatis
          </p>
        </div>

        <button
          onClick={() => setSpeakReplies((v) => !v)}
          className={`btn-tactile inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
            speakReplies
              ? 'border-[#7c6af7]/45 bg-[#7c6af7]/15 text-[#d6ccff]'
              : 'border-white/[0.08] bg-[#14141f] text-zinc-400'
          }`}
        >
          <Volume2 className="h-3.5 w-3.5" />
          TTS {speakReplies ? 'On' : 'Off'}
        </button>
      </div>

      {/* Quick Chips */}
      <div className="flex flex-wrap gap-1.5 border-b border-white/[0.05] px-5 py-2.5">
        {QUICK_PROMPTS.map((chip) => (
          <button
            key={chip}
            onClick={() => sendQuestion(chip)}
            disabled={loading}
            className="btn-tactile rounded-md border border-white/[0.07] bg-[#14141f] px-2.5 py-1 text-xs text-zinc-300 hover:border-white/[0.16] hover:text-white disabled:opacity-40"
          >
            {chip}
          </button>
        ))}
      </div>

      {/* Messages */}
      <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
        {messages.map((m, idx) => (
          <div
            key={idx}
            className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
          >
            <div
              className={`max-w-[78%] rounded-xl px-3.5 py-2.5 text-[13px] leading-relaxed ${
                m.role === 'user'
                  ? 'bg-[#7c6af7] text-white'
                  : m.role === 'error'
                    ? 'border border-rose-500/30 bg-rose-500/10 text-rose-200'
                    : 'border border-white/[0.07] bg-[#14141f] text-zinc-200'
              }`}
            >
              <RichText text={m.text} />
            </div>
          </div>
        ))}
        {loading && (
          <div className="flex items-center gap-2 text-xs text-zinc-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#9b8afb]" />
            Moody sedang menganalisis...
          </div>
        )}
      </div>

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          sendQuestion();
        }}
        className="flex items-center gap-2 border-t border-white/[0.06] px-4 py-3"
      >
        <button
          type="button"
          onClick={toggleVoiceInput}
          className={`btn-tactile flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${
            listening
              ? 'border-rose-500/60 bg-rose-500/20 text-rose-200'
              : 'border-white/[0.08] bg-[#14141f] text-zinc-400 hover:text-white'
          }`}
          title="Push-to-Talk"
        >
          {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
        </button>

        <input
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder={listening ? 'Mendengarkan...' : 'Tanya cepat (mis. BKB dulu atau Manta?)...'}
          className="h-9 flex-1 rounded-lg border border-white/[0.08] bg-[#0c0c13] px-3 text-xs text-zinc-100 placeholder-zinc-600 focus:border-[#7c6af7]/60 focus:outline-none"
        />

        <button
          type="submit"
          disabled={loading || !question.trim()}
          className="btn-tactile flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#7c6af7] text-white hover:bg-[#6d5ae8] disabled:opacity-40"
        >
          <ArrowUp className="h-4 w-4" />
        </button>
      </form>
    </section>
  );
}
