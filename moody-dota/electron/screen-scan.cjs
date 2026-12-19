const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { desktopCapturer, screen } = require('electron');
const HERO_ID_MAP = require('./hero-map.cjs');

const OFFICIAL_HERO_NAMES = Object.values(HERO_ID_MAP);
const OFFICIAL_BY_LOWER = new Map(
  OFFICIAL_HERO_NAMES.map((name) => [name.toLowerCase(), name])
);

const HERO_ALIASES = {
  am: 'Anti-Mage',
  antimage: 'Anti-Mage',
  sf: 'Shadow Fiend',
  wr: 'Windranger',
  cm: 'Crystal Maiden',
  pa: 'Phantom Assassin',
  pl: 'Phantom Lancer',
  dp: 'Death Prophet',
  wd: 'Witch Doctor',
  qop: 'Queen of Pain',
  od: 'Outworld Destroyer',
  np: "Nature's Prophet",
  wk: 'Wraith King',
  dk: 'Dragon Knight',
  mk: 'Monkey King',
  ta: 'Templar Assassin',
  lc: 'Legion Commander',
  bb: 'Bristleback',
  sk: 'Sand King',
  ck: 'Chaos Knight',
  aa: 'Ancient Apparition',
  pb: 'Primal Beast',
  centaur: 'Centaur Warrunner',
  treant: 'Treant Protector',
  kotl: 'Keeper of the Light',
  ns: 'Night Stalker',
  sb: 'Spirit Breaker',
  ls: 'Lifestealer',
  naix: 'Lifestealer',
  furion: "Nature's Prophet",
};

function canonicalizeHeroName(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const low = s.toLowerCase();
  if (OFFICIAL_BY_LOWER.has(low)) return OFFICIAL_BY_LOWER.get(low);
  if (HERO_ALIASES[low]) return HERO_ALIASES[low];
  const found = OFFICIAL_HERO_NAMES.find(
    (name) => name.toLowerCase().includes(low) || low.includes(name.toLowerCase())
  );
  return found || s;
}

function dedupeHeroes(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const clean = canonicalizeHeroName(item);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

async function captureDualViews() {
  const primary = screen.getPrimaryDisplay();
  const scale = primary.scaleFactor || 1;
  const targetWidth = Math.min(1920, Math.round(primary.size.width * scale));
  const targetHeight = Math.min(1080, Math.round(primary.size.height * scale));

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: targetWidth, height: targetHeight },
  });

  if (!sources || sources.length === 0) {
    throw new Error('Tidak dapat mengambil tampilan layar utama.');
  }

  const primaryId = String(primary.id);
  const source =
    sources.find((s) => String(s.display_id) === primaryId) || sources[0];

  const fullImage = source.thumbnail;
  const size = fullImage.getSize();
  if (!size.width || !size.height) {
    throw new Error('Screenshot layar kosong.');
  }

  // View 1: Full screen JPEG (captures Scoreboard Tab text / Strategy Screen)
  const fullJpeg = fullImage.toJPEG(90);

  // View 2: 2x upscaled tight PNG zoom of center Top HUD bar (5 Radiant | Clock | 5 Dire)
  const cropX = Math.round(size.width * 0.24);
  const cropW = Math.round(size.width * 0.52);
  const cropH = Math.max(58, Math.round(size.height * 0.068));
  const topCrop = fullImage.crop({
    x: cropX,
    y: 0,
    width: Math.min(cropW, size.width - cropX),
    height: Math.min(cropH, size.height),
  });
  const topZoomPng = topCrop
    .resize({
      width: Math.min(1920, topCrop.getSize().width * 2),
      quality: 'best',
    })
    .toPNG();

  // Save debug snapshot locally in AppData
  try {
    const appData =
      process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    const dir = path.join(appData, 'moody-dota');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'last-scan.jpg'), fullJpeg);
    fs.writeFileSync(path.join(dir, 'last-scan-topbar.png'), topZoomPng);
  } catch {
    // ignore debug save error
  }

  return {
    fullBase64: fullJpeg.toString('base64'),
    topBarBase64: topZoomPng.toString('base64'),
  };
}

function formatGsiHeroName(rawName) {
  if (!rawName) return '';
  const cleaned = rawName
    .replace(/^npc_dota_hero_/, '')
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
  return canonicalizeHeroName(cleaned);
}

async function callVisionModel({ apiKey, model, prompt, fullBase64, topBarBase64 }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 18000);
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              { text: prompt },
              {
                inline_data: {
                  mime_type: 'image/jpeg',
                  data: fullBase64,
                },
              },
              {
                inline_data: {
                  mime_type: 'image/png',
                  data: topBarBase64,
                },
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.0,
          maxOutputTokens: 360,
        },
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(json?.error?.message || `HTTP ${res.status}`);
    }
    const rawText = json?.candidates?.[0]?.content?.parts
      ?.map((p) => p.text || '')
      .join('')
      .trim();
    if (!rawText) throw new Error('Empty Vision response');
    return rawText;
  } finally {
    clearTimeout(timer);
  }
}

async function scanAllHeroesFromScreen({ settings, gsi }) {
  const apiKey = (settings?.geminiApiKey || '').trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY belum diisi di Settings.');
  }

  const { fullBase64, topBarBase64 } = await captureDualViews();

  const gsiHeroName = formatGsiHeroName(gsi?.hero?.rawName);
  const gsiTeam = (gsi?.player?.teamName || '').toLowerCase();
  const anchorHint =
    gsiHeroName && (gsiTeam === 'radiant' || gsiTeam === 'dire')
      ? `CONFIRMED GROUND TRUTH FROM DOTA 2 API: "${gsiHeroName}" is definitely on the ${gsiTeam.toUpperCase()} (${gsiTeam === 'radiant' ? 'LEFT' : 'RIGHT'}) team.`
      : gsiHeroName
        ? `CONFIRMED GROUND TRUTH FROM DOTA 2 API: "${gsiHeroName}" is definitely in this match.`
        : '';

  const prompt = `You are a Dota 2 expert given TWO images from the same moment:
- Image 1: Full Dota 2 screen.
- Image 2: 2x zoomed-in crop of the center Top HUD Bar (5 Radiant portraits on the LEFT of the clock, 5 Dire portraits on the RIGHT of the clock).

Priority:
1. If the Scoreboard (Tab / \\) or Strategy Screen is open in Image 1, READ THE EXACT PRINTED HERO NAME TEXT for all 5 Radiant and 5 Dire heroes (100% accuracy).
2. Otherwise, carefully inspect the 2x zoomed portraits in Image 2 (left of clock = Radiant 1..5, right of clock = Dire 1..5). Account for Dota 2 Personas/Arcanas (e.g. Wei female purple hair = Anti-Mage, Toy Butcher = Pudge, Wolf = Crystal Maiden).
3. All 10 heroes in a Dota 2 match are unique (no duplicates).
${anchorHint}

Return ONLY valid JSON without markdown fences using official Dota 2 hero names:
{
  "source": "scoreboard" | "topbar",
  "radiant": ["Hero 1", "Hero 2", "Hero 3", "Hero 4", "Hero 5"],
  "dire": ["Hero 1", "Hero 2", "Hero 3", "Hero 4", "Hero 5"]
}
If Dota 2 is not visible, return:
{"radiant": [], "dire": [], "error": "Dota 2 tidak terlihat di monitor utama."}`;

  const configuredModel = (settings?.geminiModel || 'gemini-3.8-flash').trim();
  const modelsToTry = [
    ...new Set(['gemini-3.8-flash', configuredModel, 'gemini-2.5-flash']),
  ];

  let rawText = '';
  let usedModel = '';
  let lastErr = null;
  for (const m of modelsToTry) {
    try {
      rawText = await callVisionModel({
        apiKey,
        model: m,
        prompt,
        fullBase64,
        topBarBase64,
      });
      usedModel = m;
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (!rawText) {
    throw new Error(`Gemini Vision gagal: ${lastErr?.message || 'Unknown error'}`);
  }

  const cleaned = rawText
    .replace(/^```json\s*/i, '')
    .replace(/```$/i, '')
    .trim();
  const parsed = JSON.parse(cleaned);

  const radiant = dedupeHeroes(Array.isArray(parsed.radiant) ? parsed.radiant : []).slice(0, 5);
  const dire = dedupeHeroes(Array.isArray(parsed.dire) ? parsed.dire : []).slice(0, 5);

  if (radiant.length === 0 && dire.length === 0) {
    throw new Error(
      parsed.error ||
        'Dota 2 tidak terdeteksi. Buka Scoreboard (Tab / \\) di Dota 2 lalu tekan Alt+S.'
    );
  }

  let playerTeam = gsiTeam;
  if (playerTeam !== 'radiant' && playerTeam !== 'dire' && gsiHeroName) {
    const low = gsiHeroName.toLowerCase();
    const inRad = radiant.some((h) => h.toLowerCase() === low);
    const inDire = dire.some((h) => h.toLowerCase() === low);
    if (inRad && !inDire) playerTeam = 'radiant';
    else if (inDire && !inRad) playerTeam = 'dire';
  }

  const allies = playerTeam === 'dire' ? dire : radiant;
  const enemies = playerTeam === 'dire' ? radiant : dire;

  return {
    source: parsed.source || 'topbar',
    usedModel,
    radiant,
    dire,
    playerTeam: playerTeam || 'unknown',
    allies,
    enemies,
  };
}

module.exports = {
  scanAllHeroesFromScreen,
};
