let audioCtx = null;
const speechQueue = [];
let isPlayingSpeech = false;
let activeAudioEl = null;

function getAudioContext() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) audioCtx = new Ctx();
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function playChime(volume = 0.7, urgent = false) {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const gainValue = Math.max(0.05, Math.min(1, volume)) * 0.16;

    const freqs = urgent ? [587.33, 880] : [523.25, 659.25];
    freqs.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);

      gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(gainValue, now + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.34);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.36);
    });
  } catch {
    // ignore audio block errors
  }
}

async function processSpeechQueue() {
  if (isPlayingSpeech || speechQueue.length === 0) return;
  isPlayingSpeech = true;

  const job = speechQueue.shift();
  try {
    if (!window.moodyApi?.synthesizeTts) {
      isPlayingSpeech = false;
      return;
    }

    const res = await window.moodyApi.synthesizeTts({
      text: job.text,
      voice: job.voice,
    });

    if (res?.ok && res.dataUrl) {
      await new Promise((resolve) => {
        const audio = new Audio(res.dataUrl);
        activeAudioEl = audio;
        audio.volume = Math.max(0, Math.min(1, job.volume ?? 0.75));
        audio.onended = () => {
          activeAudioEl = null;
          resolve();
        };
        audio.onerror = () => {
          activeAudioEl = null;
          resolve();
        };
        audio.play().catch(() => {
          activeAudioEl = null;
          resolve();
        });
      });
    }
  } catch (err) {
    console.warn('[TTS] Neural TTS failed:', err?.message || err);
  } finally {
    isPlayingSpeech = false;
    if (speechQueue.length > 0) {
      processSpeechQueue();
    }
  }
}

export function stopAllSpeech() {
  speechQueue.length = 0;
  if (activeAudioEl) {
    activeAudioEl.pause();
    activeAudioEl = null;
  }
  isPlayingSpeech = false;
}

export function speakIndonesian(text, volume = 0.75, voice = 'af_heart', interrupt = true) {
  if (!text || !text.trim()) return;
  if (interrupt) {
    stopAllSpeech();
  }
  speechQueue.push({ text: text.trim(), volume, voice });
  processSpeechQueue();
}

export function triggerAlertAudio({
  textId,
  textEn,
  text,
  voice = 'af_heart',
  ttsEnabled,
  chimeEnabled,
  volume,
  urgent = false,
  interrupt = false,
}) {
  if (chimeEnabled) {
    playChime(volume, urgent);
  }
  if (ttsEnabled) {
    // Kokoro-82M uses natural English voices
    const spoken = textEn || text || textId;
    if (spoken) {
      setTimeout(() => {
        speakIndonesian(spoken, volume, voice, interrupt);
      }, chimeEnabled ? 220 : 0);
    }
  }
}
