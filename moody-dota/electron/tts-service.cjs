const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { app } = require('electron');

const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';

const ALLOWED_VOICES = new Set([
  'af_heart',
  'af_bella',
  'af_sky',
  'bf_emma',
  'bm_george',
]);

let ttsPromise = null;
const memoryCache = new Map();
const MAX_MEM_CACHE = 64;

function getCacheDir() {
  try {
    const dir = path.join(app.getPath('userData'), 'kokoro-cache');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  } catch {
    return null;
  }
}

async function getKokoroInstance() {
  if (!ttsPromise) {
    ttsPromise = (async () => {
      console.log('[Kokoro TTS] Loading local ONNX model (q8, CPU)...');
      const { KokoroTTS } = require('kokoro-js');
      const instance = await KokoroTTS.from_pretrained(MODEL_ID, {
        dtype: 'q8',
        device: 'cpu',
      });
      console.log('[Kokoro TTS] Ready!');
      return instance;
    })().catch((err) => {
      ttsPromise = null;
      throw err;
    });
  }
  return ttsPromise;
}

function prewarmKokoro() {
  getKokoroInstance().catch((err) => {
    console.warn('[Kokoro TTS] Prewarm warning:', err.message);
  });
}

async function synthesizeNeuralTts({ text, voice = 'af_heart' }) {
  const cleanText = String(text || '').trim().slice(0, 500);
  if (!cleanText) {
    throw new Error('Teks TTS kosong.');
  }

  const selectedVoice = ALLOWED_VOICES.has(voice) ? voice : 'af_heart';
  const cacheKey = `${selectedVoice}::${cleanText}`;

  if (memoryCache.has(cacheKey)) {
    return {
      ok: true,
      cached: true,
      voice: selectedVoice,
      dataUrl: memoryCache.get(cacheKey),
    };
  }

  // Check disk cache
  const cacheDir = getCacheDir();
  const hash = crypto.createHash('sha1').update(cacheKey).digest('hex');
  const wavPath = cacheDir ? path.join(cacheDir, `${hash}.wav`) : null;

  if (wavPath && fs.existsSync(wavPath)) {
    const buf = fs.readFileSync(wavPath);
    const dataUrl = `data:audio/wav;base64,${buf.toString('base64')}`;
    memoryCache.set(cacheKey, dataUrl);
    return { ok: true, cached: true, voice: selectedVoice, dataUrl };
  }

  const tts = await getKokoroInstance();
  const rawAudio = await tts.generate(cleanText, { voice: selectedVoice });

  let wavBuffer;
  if (typeof rawAudio.toWav === 'function') {
    const wavData = rawAudio.toWav();
    wavBuffer = Buffer.from(wavData);
  } else if (typeof rawAudio.toBlob === 'function') {
    const blob = rawAudio.toBlob();
    wavBuffer = Buffer.from(await blob.arrayBuffer());
  } else {
    throw new Error('Format output Kokoro tidak dikenali.');
  }

  if (wavPath) {
    try {
      fs.writeFileSync(wavPath, wavBuffer);
    } catch {
      // ignore disk cache write failure
    }
  }

  const dataUrl = `data:audio/wav;base64,${wavBuffer.toString('base64')}`;
  if (memoryCache.size >= MAX_MEM_CACHE) {
    const firstKey = memoryCache.keys().next().value;
    memoryCache.delete(firstKey);
  }
  memoryCache.set(cacheKey, dataUrl);

  return {
    ok: true,
    cached: false,
    voice: selectedVoice,
    dataUrl,
  };
}

module.exports = {
  synthesizeNeuralTts,
  prewarmKokoro,
};
