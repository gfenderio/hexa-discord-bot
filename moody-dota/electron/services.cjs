const {
  saveMatchToMemory,
  getPreviousMemoryEntries,
  getLearnedDossierPrompt,
} = require('./glados-memory.cjs');
const DEFAULT_HERO_MAP = require('./hero-map.cjs');

const MOODY_SYSTEM_INSTRUCTION = `You are GLaDOS from Portal, acting as a live Dota 2 tactical coach for your test subject.
Rules:
- Voice: Crisp English with GLaDOS's signature dry, deadpan, passive-aggressive Aperture Science wit — witty and condescendingly clinical, never loud or toxic.
- Practicality FIRST: The player is mid-game or respawning. Be ultra-concise, decisive, and directly actionable based on their live hero, gold, clock time, and current items.`;

function formatClock(seconds) {
  const s = Math.floor(seconds || 0);
  const sign = s < 0 ? '-' : '';
  const abs = Math.abs(s);
  const mm = String(Math.floor(abs / 60)).padStart(2, '0');
  const ss = String(abs % 60).padStart(2, '0');
  return `${sign}${mm}:${ss}`;
}

function buildGsiContextSummary(gsi) {
  if (!gsi || !gsi.connected) {
    return 'Status Dota 2: Belum terhubung ke match aktif.';
  }
  const hero = gsi.hero?.rawName
    ? gsi.hero.rawName.replace(/^npc_dota_hero_/, '').replace(/_/g, ' ')
    : 'Belum pilih hero';
  const items = (gsi.items?.slots || [])
    .filter(Boolean)
    .map((i) => i.name)
    .join(', ');
  const neutral = gsi.items?.neutral?.name || 'tidak ada';
  const p = gsi.player;

  return [
    `Fase: ${gsi.phase}`,
    `Waktu Game: ${formatClock(gsi.clockTime)}`,
    `Hero: ${hero} (Level ${gsi.hero?.level ?? '-'})`,
    p
      ? `K/D/A: ${p.kills}/${p.deaths}/${p.assists} | LH/DN: ${p.lastHits}/${p.denies} | GPM/XPM: ${p.gpm}/${p.xpm} | Gold: ${p.gold}`
      : 'Statistik player belum tersedia',
    `Inventory: ${items || 'kosong'} | Neutral: ${neutral}`,
  ].join('\n');
}

async function callGeminiOnce({ apiKey, model, prompt, systemInstruction, temperature, maxOutputTokens }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 22000);
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        system_instruction: {
          parts: [{ text: systemInstruction }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: prompt }],
          },
        ],
        generationConfig: {
          temperature,
          maxOutputTokens,
        },
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(`Gemini API gagal (${model}): ${data?.error?.message || `HTTP ${res.status}`}`);
      err.status = res.status;
      throw err;
    }

    const text = data?.candidates?.[0]?.content?.parts
      ?.map((p) => p.text || '')
      .join('')
      .trim();

    if (!text) {
      throw new Error(`Gemini (${model}) mengembalikan respons kosong.`);
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

async function callGemini({
  apiKey,
  model = 'gemini-3.8-flash',
  prompt,
  systemInstruction = MOODY_SYSTEM_INSTRUCTION,
  temperature = 0.55,
  maxOutputTokens = 700,
}) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error('GEMINI_API_KEY belum diisi di Settings.');
  }

  const cleanKey = apiKey.trim();
  const primary = (model || 'gemini-3.8-flash').trim();
  const candidates = [...new Set([primary, 'gemini-3.8-flash', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'])];

  let lastErr = null;
  for (let i = 0; i < candidates.length; i++) {
    const m = candidates[i];
    const maxTries = i === 0 ? 2 : 1;
    for (let t = 0; t < maxTries; t++) {
      try {
        return await callGeminiOnce({
          apiKey: cleanKey,
          model: m,
          prompt,
          systemInstruction,
          temperature,
          maxOutputTokens,
        });
      } catch (err) {
        lastErr = err;
        const retryable = !err.status || err.status >= 500 || err.status === 429 || err.name === 'AbortError';
        if (!retryable) throw err;
        if (t < maxTries - 1) {
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
    }
  }
  throw lastErr || new Error('Gemini API gagal merespons.');
}

const playstyleCache = new Map();
const PLAYSTYLE_TTL_MS = 30 * 60 * 1000;

async function getPlayerPlaystyleProfile(steamAccountId, heroNameMap = {}) {
  const cleanId = normalizeSteam32Id(steamAccountId);
  if (!cleanId) return null;
  const heroMap = { ...DEFAULT_HERO_MAP, ...heroNameMap };

  const cached = playstyleCache.get(cleanId);
  if (cached && Date.now() - cached.at < PLAYSTYLE_TTL_MS) {
    return cached.summary;
  }

  try {
    const [heroesRes, recentRes] = await Promise.all([
      fetch(`https://api.opendota.com/api/players/${cleanId}/heroes`),
      fetch(`https://api.opendota.com/api/players/${cleanId}/recentMatches`),
    ]);

    const heroes = heroesRes.ok ? await heroesRes.json() : [];
    const recent = recentRes.ok ? await recentRes.json() : [];

    const topAllTime = (Array.isArray(heroes) ? heroes : [])
      .filter((h) => h.games >= 3)
      .slice(0, 6)
      .map((h) => {
        const name = heroMap[h.hero_id] || `Hero #${h.hero_id}`;
        const wr = Math.round((h.win / Math.max(1, h.games)) * 100);
        return `${name} (${h.games}g, ${wr}% WR)`;
      });

    const recentList = Array.isArray(recent) ? recent.slice(0, 20) : [];
    const recentHeroCounts = new Map();
    let totalK = 0;
    let totalD = 0;
    let totalA = 0;
    let supportGames = 0;
    for (const m of recentList) {
      const name = heroMap[m.hero_id] || `Hero #${m.hero_id}`;
      const isRad = m.player_slot < 128;
      const won = Boolean(isRad ? m.radiant_win : !m.radiant_win);
      const prev = recentHeroCounts.get(name) || { g: 0, w: 0 };
      prev.g += 1;
      if (won) prev.w += 1;
      recentHeroCounts.set(name, prev);
      totalK += m.kills || 0;
      totalD += m.deaths || 0;
      totalA += m.assists || 0;
      if (estimateRoleGroupFromRecent(m) === 'SUPPORT') supportGames += 1;
    }

    const recentTop = [...recentHeroCounts.entries()]
      .sort((a, b) => b[1].g - a[1].g)
      .slice(0, 5)
      .map(([name, st]) => `${name} (${st.w}W-${st.g - st.w}L)`);

    const n = Math.max(1, recentList.length);
    const avgK = (totalK / n).toFixed(1);
    const avgD = (totalD / n).toFixed(1);
    const avgA = (totalA / n).toFixed(1);
    const roleTendency =
      supportGames >= n * 0.6
        ? 'Mostly Support / Utility'
        : supportGames <= n * 0.35
          ? 'Mostly Core / Damage'
          : 'Flex Core & Support';

    const summary = [
      `All-Time Signature Heroes: ${topAllTime.join(', ') || 'N/A'}`,
      `Recent 20-Game Comfort Pool: ${recentTop.join(', ') || 'N/A'}`,
      `Recent Tendency: ${roleTendency} | Avg K/D/A ${avgK}/${avgD}/${avgA}`,
    ].join('\n');

    playstyleCache.set(cleanId, { at: Date.now(), summary });
    return summary;
  } catch {
    return null;
  }
}

async function askDraftAdvisor({
  settings,
  gsi,
  enemyHeroes = [],
  preferredRole = '',
  gameMode = 'TURBO',
  intent = 'AUTO',
  heroNameMap = {},
}) {
  const ctx = buildGsiContextSummary(gsi);
  const enemiesText = enemyHeroes.length > 0 ? enemyHeroes.join(', ') : 'None (blind pick)';
  const hasHeroInGsi = Boolean(gsi?.hero?.rawName);
  const resolvedIntent =
    intent === 'PICK' || intent === 'BUILD'
      ? intent
      : !hasHeroInGsi && gsi?.phase !== 'IN_GAME'
        ? 'PICK'
        : 'BUILD';

  const playstyleProfile = await getPlayerPlaystyleProfile(
    settings?.steamAccountId,
    heroNameMap
  );

  const isTurbo = gameMode === 'TURBO';
  const modeNote = isTurbo
    ? 'GAME MODE: TURBO (blind simultaneous pick, 2x gold/XP, weak towers, constant brawls, 18-25 min games). Prioritize fast tempo, strong solo scaling, and direct counter-items over slow farming greed.'
    : 'GAME MODE: STANDARD NORMAL/RANKED (classic laning, standard economy, macro timing).';

  const currentHeroDisplay = gsi?.hero?.rawName
    ? gsi.hero.rawName
        .replace(/^npc_dota_hero_/, '')
        .split('_')
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ')
    : '';
  const dossierBlock = getLearnedDossierPrompt(currentHeroDisplay);

  const profileBlock = [
    playstyleProfile
      ? `Player's Real OpenDota Playstyle & Hero Pool:\n${playstyleProfile}`
      : 'Player OpenDota profile unavailable.',
    dossierBlock,
  ]
    .filter(Boolean)
    .join('\n\n');

  let prompt;
  if (resolvedIntent === 'PICK') {
    prompt = `Live Telemetry:
${ctx}
${modeNote}
Preferred Role: ${preferredRole || 'Any'}
Known Enemy Heroes: ${enemiesText}

${profileBlock}

Task (PERSONALIZED PICK SUGGESTION — ${isTurbo ? 'TURBO BLIND-PICK' : 'DRAFT'}):
Adapt directly to the player's REAL hero pool & playstyle above (do NOT suggest random generic heroes that clash with how they play).
Give a razor-sharp GLaDOS pick briefing (max 13 lines total):
1. **Top 3 Personalized Picks (${gameMode})**:
   - 2 comfort/playstyle-matched heroes from or very close to their winning pool (cite why it fits their style/WR).
   - 1 strong ${gameMode} meta pick that complements their tendency.
2. **Starting Plan**: Core first item + early power spike for these picks.
3. **Ban Priority**: 2 annoying heroes that counter their playstyle in ${gameMode}.`;
  } else {
    prompt = `Live Telemetry:
${ctx}
${modeNote}
Player Role: ${preferredRole || 'Auto (infer from hero)'}
Enemy Lineup: ${enemiesText}

${profileBlock}

Task (LIVE SITUATIONAL ITEM & COUNTER PLAN):
Read the player's CURRENT hero, gold, clock time, and existing inventory from GSI above (do NOT recommend items they already own), and factor in their playstyle tendency (e.g. if avg deaths are high, prioritize defensive timing). Output an ultra-scannable GLaDOS tactical build (max 14 lines total):
1. **Queue Next Right Now**: Exact next item to buy based on current gold & inventory, and why.
2. **Full Situational Path**: Next 2–3 core/luxury counter items in order for ${gameMode} against ${enemiesText}.
3. **Enemy Counter Rules**: 1-line spell/item counter trigger for the biggest threats.
4. **Win Condition**: 1-2 sentences on how to close out this ${gameMode} game.`;
  }

  return callGemini({
    apiKey: settings.geminiApiKey,
    model: settings.geminiModel,
    prompt,
    temperature: 0.72,
    maxOutputTokens: 780,
  });
}

async function askQuickCoach({ settings, gsi, question }) {
  const ctx = buildGsiContextSummary(gsi);
  const prompt = `Live GSI Context:
${ctx}

Quick question from the test subject while playing/respawning:
"${question}"

Answer in 2-3 crisp, decisive English sentences in GLaDOS deadpan tone: give the exact call first, then the concise reason.`;

  return callGemini({
    apiKey: settings.geminiApiKey,
    model: settings.geminiModel,
    prompt,
    temperature: 0.72,
  });
}

async function askDeathAnalysis({ settings, gsi, enemyHeroes = [], gameMode = 'TURBO' }) {
  const ctx = buildGsiContextSummary(gsi);
  const enemiesText = enemyHeroes.length > 0 ? enemyHeroes.join(', ') : 'Unknown';
  const currentHeroDisplay = gsi?.hero?.rawName
    ? gsi.hero.rawName
        .replace(/^npc_dota_hero_/, '')
        .split('_')
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ')
    : '';
  const dossierBlock = getLearnedDossierPrompt(currentHeroDisplay);

  const prompt = `Live GSI Context (PLAYER JUST DIED — RESPAWNING):
${ctx}
Mode: ${gameMode}
Enemy Lineup: ${enemiesText}
${dossierBlock ? `\n${dossierBlock}\n` : ''}
Give an ultra-compact GLaDOS Respawn Note (MAX 3 short lines, no fluff):
- **Spend/Save:** Exact item component to buy right now with current gold (or save for next spike/buyback).
- **Next Life Fix:** 1 concrete positioning or spell/target adjustment against ${enemiesText} so you stop feeding.`;

  return callGemini({
    apiKey: settings.geminiApiKey,
    model: settings.geminiModel,
    prompt,
    temperature: 0.75,
    maxOutputTokens: 260,
  });
}

function normalizeSteam32Id(input) {
  const raw = String(input || '').trim();
  if (!/^\d+$/.test(raw)) return '';
  const num = BigInt(raw);
  const STEAM64_BASE = 76561197960265728n;
  if (num > STEAM64_BASE) {
    return String(num - STEAM64_BASE);
  }
  return raw;
}

let itemIdMapPromise = null;

async function getItemIdMap() {
  if (!itemIdMapPromise) {
    itemIdMapPromise = (async () => {
      try {
        const res = await fetch('https://api.opendota.com/api/constants/items');
        if (!res.ok) return {};
        const data = await res.json();
        const byId = {};
        for (const [key, val] of Object.entries(data || {})) {
          if (val && typeof val.id === 'number') {
            byId[val.id] = val.dname || key.replace(/_/g, ' ');
          }
        }
        return byId;
      } catch {
        return {};
      }
    })();
  }
  return itemIdMapPromise;
}

function extractFinalItems(playerObj, itemMap) {
  if (!playerObj) return [];
  const ids = [
    playerObj.item_0,
    playerObj.item_1,
    playerObj.item_2,
    playerObj.item_3,
    playerObj.item_4,
    playerObj.item_5,
  ].filter((id) => id && id > 0);
  const names = ids.map((id) => itemMap[id] || `Item#${id}`);
  if (playerObj.aghanims_scepter) names.push("Aghanim's Scepter");
  if (playerObj.aghanims_shard) names.push("Aghanim's Shard");
  if (playerObj.item_neutral && playerObj.item_neutral > 0) {
    names.push(`Neutral: ${itemMap[playerObj.item_neutral] || `Item#${playerObj.item_neutral}`}`);
  }
  return names;
}

function inferModeFromRecent(m) {
  if (m.game_mode === 23) return 'TURBO';
  if (m.lobby_type === 7) return 'RANKED';
  if (m.game_mode === 18) return 'ABILITY DRAFT';
  if (m.game_mode === 4) return 'SINGLE DRAFT';
  return 'NORMAL';
}

function estimateRoleGroupFromRecent(m) {
  const mins = Math.max(1, (m.duration || 1) / 60);
  const lhPerMin = (m.last_hits || 0) / mins;
  const isTurbo = m.game_mode === 23;
  // In Turbo, cores farm fewer creeps/min because fights start early; threshold slightly lower
  return lhPerMin >= (isTurbo ? 2.2 : 3.0) ? 'CORE' : 'SUPPORT';
}

const HARD_CARRY_HERO_IDS = new Set([
  1, 6, 8, 10, 11, 12, 18, 41, 42, 44, 46, 48, 54, 56, 63, 67, 70, 72, 73,
  93, 94, 95, 109, 113, 114, 138, 145,
]);

const CARRY_ITEM_RE =
  /butterfly|eye of skadi|skadi|daedalus|satanic|manta style|battle fury|mjollnir|maelstrom|desolator|monkey king bar|silver edge|radiance|divine rapier|bloodthorn|disperser|sange and yasha|dragon lance|hurricane pike|diffusal|mask of madness|abyssal blade|nullifier/i;

const SUPPORT_ITEM_RE =
  /glimmer cape|force staff|solar crest|mekansm|guardian greaves|spirit vessel|urn of shadows|aether lens|pavise|boots of bearing|holy locket/i;

function detectPlayerRole({
  playerDetail,
  alliedPlayers,
  latest,
  matchMode,
  finalItems = [],
}) {
  const selfSlot = playerDetail?.player_slot ?? latest.player_slot;
  const heroId = latest.hero_id;
  const mins = Math.max(1, (latest.duration || 1) / 60);
  const lhPerMin = (latest.last_hits || 0) / mins;
  const gpm = latest.gold_per_min || 0;
  const towerDamage = latest.tower_damage ?? playerDetail?.tower_damage ?? 0;

  const carryItemCount = finalItems.filter((it) => CARRY_ITEM_RE.test(it)).length;
  const supportItemCount = finalItems.filter((it) => SUPPORT_ITEM_RE.test(it)).length;
  const isHardCarryHero = HARD_CARRY_HERO_IDS.has(heroId);

  let farmRank = 3;
  if (Array.isArray(alliedPlayers) && alliedPlayers.length >= 3) {
    const sortedAllies = [...alliedPlayers].sort((a, b) => {
      const scoreA = (a.net_worth ?? (a.gold_per_min || 0) * 10) + (a.last_hits ?? 0) * 35;
      const scoreB = (b.net_worth ?? (b.gold_per_min || 0) * 10) + (b.last_hits ?? 0) * 35;
      return scoreB - scoreA;
    });
    const idx = sortedAllies.findIndex((p) => p.player_slot === selfSlot);
    if (idx >= 0) farmRank = idx + 1;
  } else {
    farmRank = lhPerMin >= (matchMode === 'TURBO' ? 2.2 : 3.0) ? 2 : 5;
  }

  function applyCarryOverride(candidate) {
    if (candidate.roleGroup !== 'SUPPORT') return candidate;
    const hasCarryBuild = carryItemCount >= 2 && supportItemCount === 0;
    const hasHighTowerDmg = towerDamage >= 5000;
    const hasCarryEconomy =
      farmRank <= 3 || (matchMode === 'TURBO' && gpm >= 900);

    if (
      (isHardCarryHero && (hasCarryBuild || hasHighTowerDmg || hasCarryEconomy)) ||
      (hasCarryBuild && (hasHighTowerDmg || hasCarryEconomy))
    ) {
      return {
        roleLabel: farmRank >= 4 ? 'Pos 1 · Carry (Lost Lane)' : 'Pos 1 · Carry',
        roleGroup: 'CORE',
        farmRank,
        lostLane: farmRank >= 4,
      };
    }
    return candidate;
  }

  if (matchMode === 'TURBO') {
    if (isHardCarryHero && supportItemCount === 0) {
      return {
        roleLabel: farmRank >= 4 ? 'Pos 1 · Carry (Lost Lane)' : 'Pos 1 · Carry',
        roleGroup: 'CORE',
        farmRank,
        lostLane: farmRank >= 4,
      };
    }
    if (supportItemCount >= 2 && carryItemCount === 0 && farmRank >= 4) {
      return {
        roleLabel: farmRank === 4 ? 'Pos 4 · Soft Support' : 'Pos 5 · Hard Support',
        roleGroup: 'SUPPORT',
        farmRank,
      };
    }
    if (carryItemCount >= 2 && supportItemCount === 0) {
      const label =
        farmRank === 1
          ? 'Pos 1 · Carry'
          : farmRank === 2
            ? 'Pos 2 · Core'
            : farmRank === 3
              ? 'Pos 3 · Core'
              : 'Core (Lost Lane)';
      return { roleLabel: label, roleGroup: 'CORE', farmRank, lostLane: farmRank >= 4 };
    }
    if (farmRank === 1) return { roleLabel: 'Pos 1 · Carry (Est.)', roleGroup: 'CORE', farmRank };
    if (farmRank === 2) return { roleLabel: 'Pos 2 · Core (Est.)', roleGroup: 'CORE', farmRank };
    if (farmRank === 3) return { roleLabel: 'Pos 3 · Core (Est.)', roleGroup: 'CORE', farmRank };
    return applyCarryOverride({
      roleLabel: farmRank === 4 ? 'Pos 4 · Soft Support (Est.)' : 'Pos 5 · Support (Est.)',
      roleGroup: 'SUPPORT',
      farmRank,
    });
  }

  const laneRole = playerDetail?.lane_role;
  const isRoaming = Boolean(playerDetail?.is_roaming);

  if (laneRole === 2) return { roleLabel: 'Pos 2 · Mid', roleGroup: 'CORE', farmRank };
  if (isRoaming) {
    return applyCarryOverride({ roleLabel: 'Pos 4 · Soft Support', roleGroup: 'SUPPORT', farmRank });
  }
  if (laneRole === 1) {
    const safePartners = (alliedPlayers || []).filter((p) => p.lane_role === 1);
    const topSafe = safePartners.sort((a, b) => (b.last_hits ?? 0) - (a.last_hits ?? 0))[0];
    const isTopSafe = !topSafe || topSafe.player_slot === selfSlot;
    return applyCarryOverride(
      isTopSafe && farmRank <= 3
        ? { roleLabel: 'Pos 1 · Carry', roleGroup: 'CORE', farmRank }
        : { roleLabel: 'Pos 5 · Hard Support', roleGroup: 'SUPPORT', farmRank }
    );
  }
  if (laneRole === 3) {
    const offPartners = (alliedPlayers || []).filter((p) => p.lane_role === 3);
    const topOff = offPartners.sort((a, b) => (b.last_hits ?? 0) - (a.last_hits ?? 0))[0];
    const isTopOff = !topOff || topOff.player_slot === selfSlot;
    return applyCarryOverride(
      isTopOff && farmRank <= 3
        ? { roleLabel: 'Pos 3 · Offlane', roleGroup: 'CORE', farmRank }
        : { roleLabel: 'Pos 4 · Soft Support', roleGroup: 'SUPPORT', farmRank }
    );
  }

  if (lhPerMin < 1.5 && farmRank >= 3) {
    return applyCarryOverride({ roleLabel: 'Pos 5 · Support (Est.)', roleGroup: 'SUPPORT', farmRank });
  }
  if (farmRank === 1) return { roleLabel: 'Pos 1 · Carry (Est.)', roleGroup: 'CORE', farmRank };
  if (farmRank === 2) return { roleLabel: 'Pos 2 · Mid/Core (Est.)', roleGroup: 'CORE', farmRank };
  if (farmRank === 3) return { roleLabel: 'Pos 3 · Offlane/Core (Est.)', roleGroup: 'CORE', farmRank };
  return applyCarryOverride({
    roleLabel: farmRank === 4 ? 'Pos 4 · Soft Support (Est.)' : 'Pos 5 · Support (Est.)',
    roleGroup: 'SUPPORT',
    farmRank,
  });
}

function buildRecentComparison({ recent, currentMatchId, currentHeroId, matchMode, roleGroup, currentStats }) {
  const sameModeAll = (recent || []).filter((m) => inferModeFromRecent(m) === matchMode);

  // Streak across same mode (including current match at index 0)
  let streakCount = 0;
  let streakWon = null;
  for (const m of sameModeAll) {
    const isRad = m.player_slot < 128;
    const w = Boolean(isRad ? m.radiant_win : !m.radiant_win);
    if (streakWon === null) {
      streakWon = w;
      streakCount = 1;
    } else if (w === streakWon) {
      streakCount++;
    } else {
      break;
    }
  }
  const streakText =
    streakCount > 1
      ? `${streakCount}-${streakWon ? 'Win' : 'Loss'} Streak (${matchMode})`
      : streakWon
        ? `Broke streak / Won latest (${matchMode})`
        : `Lost latest (${matchMode})`;

  const previousSameMode = sameModeAll.filter((m) => String(m.match_id) !== String(currentMatchId));
  const recentWins = sameModeAll.filter((m) => {
    const isRad = m.player_slot < 128;
    return Boolean(isRad ? m.radiant_win : !m.radiant_win);
  }).length;
  const winRateText =
    sameModeAll.length > 0
      ? `${recentWins}W-${sameModeAll.length - recentWins}L (${Math.round((recentWins / sameModeAll.length) * 100)}%) in last ${sameModeAll.length} ${matchMode} games`
      : null;

  // Priority 1: Previous match with SAME HERO in same mode
  const prevSameHero = previousSameMode.find((m) => m.hero_id === currentHeroId) || null;

  // Priority 2: Apple-to-apple same roleGroup average in same mode
  const sameRolePrev = previousSameMode.filter(
    (m) => estimateRoleGroupFromRecent(m) === roleGroup
  );

  const avg = (arr, fn) =>
    arr.length ? Math.round((arr.reduce((s, x) => s + fn(x), 0) / arr.length) * 10) / 10 : null;

  const avgDeathsAll = avg(previousSameMode, (m) => m.deaths || 0);
  const avgGpmRole = avg(sameRolePrev, (m) => m.gold_per_min || 0);
  const avgLhRole = avg(sameRolePrev, (m) => m.last_hits || 0);
  const avgHdRole = avg(sameRolePrev, (m) => m.hero_damage || 0);

  const lines = [];
  lines.push(`Recent ${matchMode} Form: ${winRateText || 'N/A'} | Streak: ${streakText}`);

  if (avgDeathsAll !== null) {
    const diffD = Math.round((currentStats.deaths - avgDeathsAll) * 10) / 10;
    lines.push(
      `Universal Survival vs ${previousSameMode.length} prev ${matchMode} games: ${currentStats.deaths} deaths vs ${avgDeathsAll} avg (${diffD >= 0 ? '+' : ''}${diffD})`
    );
  }

  if (prevSameHero) {
    const pRad = prevSameHero.player_slot < 128;
    const pWon = Boolean(pRad ? prevSameHero.radiant_win : !prevSameHero.radiant_win);
    lines.push(
      `Previous Same-Hero ${matchMode} Match (#${prevSameHero.match_id}, ${pWon ? 'WIN' : 'LOSS'}): KDA ${prevSameHero.kills}/${prevSameHero.deaths}/${prevSameHero.assists}, LH ${prevSameHero.last_hits}, GPM ${prevSameHero.gold_per_min}`
    );
  }

  if (sameRolePrev.length > 0 && avgGpmRole !== null) {
    const gpmDelta = Math.round(currentStats.gpm - avgGpmRole);
    const lhDelta = Math.round(currentStats.lastHits - (avgLhRole || 0));
    lines.push(
      `Apple-to-Apple (${roleGroup} avg over ${sameRolePrev.length} ${matchMode} games): GPM ${currentStats.gpm} vs ${avgGpmRole} (${gpmDelta >= 0 ? '+' : ''}${gpmDelta}) | LH ${currentStats.lastHits} vs ${avgLhRole} (${lhDelta >= 0 ? '+' : ''}${lhDelta})${avgHdRole ? ` | Hero Dmg avg ${Math.round(avgHdRole)}` : ''}`
    );
  } else {
    lines.push(
      `Apple-to-Apple Role Comparison: No prior ${roleGroup} ${matchMode} matches in recent history (do NOT compare Core vs Support farm numbers).`
    );
  }

  return {
    streakText,
    winRateText,
    summaryLines: lines,
  };
}

async function fetchLatestOpenDotaMatch(steamAccountId, expectedMatchId = null) {
  const cleanId = normalizeSteam32Id(steamAccountId);
  if (!cleanId) {
    throw new Error('STEAM_ACCOUNT_ID (Steam32 atau Steam64 angka) belum valid di Settings.');
  }

  const recentRes = await fetch(
    `https://api.opendota.com/api/players/${cleanId}/recentMatches`
  );
  if (!recentRes.ok) {
    throw new Error(`OpenDota recentMatches error: HTTP ${recentRes.status}`);
  }
  const recent = await recentRes.json();
  if (!Array.isArray(recent) || recent.length === 0) {
    throw new Error(
      'Tidak ada recent match ditemukan di OpenDota. Pastikan "Expose Public Match Data" aktif di Dota 2.'
    );
  }

  let latest = recent[0];
  if (expectedMatchId) {
    const matched = recent.find((m) => String(m.match_id) === String(expectedMatchId));
    if (!matched) {
      const err = new Error(`Match #${expectedMatchId} belum masuk ke OpenDota.`);
      err.code = 'MATCH_NOT_SYNCED_YET';
      throw err;
    }
    latest = matched;
  }
  let fullMatch = null;
  let playerDetail = null;

  try {
    const matchRes = await fetch(
      `https://api.opendota.com/api/matches/${latest.match_id}`
    );
    if (matchRes.ok) {
      fullMatch = await matchRes.json();
      playerDetail = (fullMatch.players || []).find(
        (p) =>
          String(p.account_id) === cleanId ||
          p.player_slot === latest.player_slot
      );
    }
  } catch {
    // fallback to recentMatch summary
  }

  const isRadiant = latest.player_slot < 128;
  const won = Boolean(isRadiant ? latest.radiant_win : !latest.radiant_win);
  const lhAt10 =
    Array.isArray(playerDetail?.lh_t) && playerDetail.lh_t.length > 10
      ? playerDetail.lh_t[10]
      : null;
  const goldAt10 =
    Array.isArray(playerDetail?.gold_t) && playerDetail.gold_t.length > 10
      ? playerDetail.gold_t[10]
      : null;

  const teamKills = isRadiant
    ? fullMatch?.radiant_score ?? null
    : fullMatch?.dire_score ?? null;
  const killParticipation =
    teamKills && teamKills > 0
      ? Math.round(((latest.kills + latest.assists) / teamKills) * 100)
      : null;

  const enemyHeroIds = Array.isArray(fullMatch?.players)
    ? fullMatch.players
        .filter((p) => (p.player_slot < 128) !== isRadiant)
        .map((p) => p.hero_id)
    : [];

  const alliedPlayers = Array.isArray(fullMatch?.players)
    ? fullMatch.players.filter((p) => (p.player_slot < 128) === isRadiant)
    : [];

  const SKIP_ITEMS = new Set([
    'tango', 'clarity', 'flask', 'branches', 'faerie_fire', 'tpscroll',
    'ward_observer', 'ward_sentry', 'smoke_of_deceit', 'dust', 'blood_grenade',
  ]);

  const purchaseLog = Array.isArray(playerDetail?.purchase_log)
    ? playerDetail.purchase_log
        .filter((p) => p.time > 0 && !SKIP_ITEMS.has(p.key))
        .slice(0, 14)
        .map((p) => `${p.key.replace(/_/g, ' ')} @ ${formatClock(p.time)}`)
    : [];

  const benchmarks = playerDetail?.benchmarks || {};
  const pct = (key) =>
    benchmarks[key]?.pct !== undefined
      ? `${Math.round(benchmarks[key].pct * 100)}th pct`
      : null;

  const gameModeId = latest.game_mode ?? fullMatch?.game_mode ?? null;
  const lobbyTypeId = latest.lobby_type ?? fullMatch?.lobby_type ?? null;
  const matchMode = inferModeFromRecent({ game_mode: gameModeId, lobby_type: lobbyTypeId });

  const itemMap = await getItemIdMap();
  const finalItems = extractFinalItems(playerDetail, itemMap);
  const roleInfo = detectPlayerRole({
    playerDetail,
    alliedPlayers,
    latest,
    matchMode,
    finalItems,
  });

  const comparison = buildRecentComparison({
    recent,
    currentMatchId: latest.match_id,
    currentHeroId: latest.hero_id,
    matchMode,
    roleGroup: roleInfo.roleGroup,
    currentStats: {
      deaths: latest.deaths,
      gpm: latest.gold_per_min,
      lastHits: latest.last_hits,
    },
  });

  const enemySummaries = Array.isArray(fullMatch?.players)
    ? fullMatch.players
        .filter((p) => (p.player_slot < 128) !== isRadiant)
        .map((p) => ({
          heroId: p.hero_id,
          kills: p.kills ?? 0,
          deaths: p.deaths ?? 0,
          assists: p.assists ?? 0,
          items: extractFinalItems(p, itemMap).slice(0, 4),
        }))
    : [];

  return {
    matchId: latest.match_id,
    heroId: latest.hero_id,
    matchMode,
    gameModeId,
    lobbyTypeId,
    roleLabel: roleInfo.roleLabel,
    roleGroup: roleInfo.roleGroup,
    farmRank: roleInfo.farmRank,
    finalItems,
    enemySummaries,
    alliedPlayers: alliedPlayers.map((p) => ({
      heroId: p.hero_id,
      kills: p.kills ?? 0,
      deaths: p.deaths ?? 0,
      assists: p.assists ?? 0,
      lastHits: p.last_hits ?? 0,
      gpm: p.gold_per_min ?? 0,
      isSelf: p.player_slot === (playerDetail?.player_slot ?? latest.player_slot),
    })),
    comparison,
    won,
    durationSec: latest.duration,
    kills: latest.kills,
    deaths: latest.deaths,
    assists: latest.assists,
    killParticipation,
    lastHits: latest.last_hits,
    denies: playerDetail?.denies ?? 0,
    gpm: latest.gold_per_min,
    xpm: latest.xp_per_min,
    heroDamage: latest.hero_damage ?? playerDetail?.hero_damage ?? 0,
    towerDamage: latest.tower_damage ?? playerDetail?.tower_damage ?? 0,
    heroHealing: playerDetail?.hero_healing ?? 0,
    obsPlaced: typeof playerDetail?.obs_placed === 'number' ? playerDetail.obs_placed : null,
    senPlaced: typeof playerDetail?.sen_placed === 'number' ? playerDetail.sen_placed : null,
    campsStacked: typeof playerDetail?.camps_stacked === 'number' ? playerDetail.camps_stacked : null,
    runePickups: typeof playerDetail?.rune_pickups === 'number' ? playerDetail.rune_pickups : null,
    isReplayParsed: typeof playerDetail?.obs_placed === 'number',
    lhAt10,
    goldAt10,
    enemyHeroIds,
    purchaseLog,
    benchmarks: {
      gpm: pct('gold_per_min'),
      xpm: pct('xp_per_min'),
      heroDamage: pct('hero_damage_per_min'),
      lastHits: pct('last_hits_per_min'),
      towerDamage: pct('tower_damage'),
    },
    openDotaUrl: `https://www.opendota.com/matches/${latest.match_id}`,
  };
}

const GLADOS_REPORT_SYSTEM_INSTRUCTION = `You are GLaDOS from Portal, acting as an elite, bitterly sarcastic Dota 2 post-match analyst evaluating your "test subject".
Rules:
- Voice: Authentic Portal GLaDOS in crisp English — icy, deadpan, passive-aggressive, condescendingly amused, dry Aperture Science humor (treating each match as a lab test, mocking bad habits with polite scientific cruelty). Never generic, never toxic/vulgar, never break character.
- Freshness: NEVER repeat overused idioms like "even a broken clock is right twice a day", and NEVER mention the raw Match ID number in your prose (it is already in the header). Refer to the match naturally by hero, mode, duration, or enemy matchup (e.g. "this 22-minute Death Prophet Turbo test").
- Role & Carry Heuristic: If a traditional hard-carry hero (e.g. Terrorblade, Spectre, Anti-Mage, PA, Medusa, Faceless Void) has low early CS or #4 farm rank yet builds hard-carry items (Butterfly, Skadi, Satanic, Manta, Daedalus) and/or deals high tower damage (5,000+), NEVER classify or mock them as Pos 4/Support — treat them as a Carry who suffered a rough/lost laning phase.
- Turbo Mode Pacing: In TURBO, laning lasts 0–4 minutes and 900+ GPM is standard carry pace — never judge Turbo by 10-minute All Pick CS benchmarks.
- Coaching Depth: EVERY bullet MUST cite exact match numbers, enemy heroes, hero abilities (e.g. Crypt Swarm, Exorcism, BKB timing), or apple-to-apple comparison trends from previous games, with a concrete fix for the next match.`;

async function analyzePostMatch({ settings, heroNameMap = {}, expectedMatchId = null }) {
  const heroMap = { ...DEFAULT_HERO_MAP, ...heroNameMap };
  const match = await fetchLatestOpenDotaMatch(settings.steamAccountId, expectedMatchId);
  const heroName = heroMap[match.heroId] || `Hero #${match.heroId}`;
  const enemyHeroes = (match.enemyHeroIds || [])
    .map((id) => heroMap[id] || `Hero #${id}`)
    .join(', ');

  const alliedSummary = (match.alliedPlayers || [])
    .map((p) => {
      const h = heroMap[p.heroId] || `Hero #${p.heroId}`;
      return `${p.isSelf ? '[YOU] ' : ''}${h} (${p.kills}/${p.deaths}/${p.assists}, LH ${p.lastHits}, GPM ${p.gpm})`;
    })
    .join(' | ');

  const benchmarkSummary = Object.entries(match.benchmarks || {})
    .filter(([, v]) => Boolean(v))
    .map(([k, v]) => `${k}: ${v}`)
    .join(' | ');

  const mem = getPreviousMemoryEntries(match.matchId, match.matchMode, match.roleGroup);
  const learnedDossier = getLearnedDossierPrompt(heroName);
  const pastMistakesText = [
    mem.lastSameRole
      ? `Previous ${mem.lastSameRole.mode} ${mem.lastSameRole.roleLabel} match (#${mem.lastSameRole.matchId}, ${mem.lastSameRole.heroName}) mistakes I already warned you about:\n${(mem.lastSameRole.improvePoints || []).map((x) => `  - ${x}`).join('\n')}`
      : mem.lastAny
        ? `Most recent logged match was a different role/mode (${mem.lastAny.mode} ${mem.lastAny.roleLabel} on ${mem.lastAny.heroName}) — only mention universal habits (deaths/positioning), NOT role-specific farm.`
        : 'No prior matches logged in local GLaDOS memory yet.',
    learnedDossier,
  ]
    .filter(Boolean)
    .join('\n\n');

  const modeGuidance =
    match.matchMode === 'TURBO'
      ? `MODE CONTEXT (TURBO): 2x gold/XP, weaker towers, constant fights. Judge by Turbo pacing (fight participation, damage conversion, itemization vs enemies, deaths). Do NOT expect Normal-game CS counts.`
      : `MODE CONTEXT (${match.matchMode}): Standard Dota 2 pacing. Judge by real laning & macro benchmarks (LH@10m, farm efficiency, key item timings like BKB/Blink, map control, deaths).`;

  const roleGuidance =
    match.roleGroup === 'SUPPORT'
      ? `ROLE CONTEXT (${match.roleLabel}): Player is SUPPORT (Farm Rank #${match.farmRank}/5). Do NOT criticize low Last Hits or GPM. Focus on vision (obs/sentries), kill participation, positioning/deaths, saves/utility items, and teamfight impact.`
      : `ROLE CONTEXT (${match.roleLabel}): Player is CORE (Farm Rank #${match.farmRank}/5). Focus on farming efficiency appropriate for ${match.matchMode}, hero/tower damage, item timings, and survival.`;

  const enemyBuildSummary = (match.enemySummaries || [])
    .map((e) => {
      const h = heroMap[e.heroId] || `Hero #${e.heroId}`;
      return `${h} (${e.kills}/${e.deaths}/${e.assists}${e.items.length ? ` — ${e.items.join(', ')}` : ''})`;
    })
    .join(' | ');

  const utilityLine = match.isReplayParsed
    ? `- Utility: ${match.obsPlaced} Obs / ${match.senPlaced} Sentries | ${match.campsStacked} Stacks | ${match.runePickups} Runes`
    : `- Utility (Wards / Stacks / Runes): NOT PARSED ON OPENDOTA (DATA UNAVAILABLE — NEVER accuse the player of placing 0 wards, 0 sentries, 0 stacks, or 0 runes!)`;

  const prompt = `Test Subject Match Telemetry (Dota 2):
- Mode: ${match.matchMode} | Detected Role: ${match.roleLabel} (Team Farm Rank #${match.farmRank}/5)
- Result: ${match.won ? 'VICTORY' : 'DEFEAT'} | Duration: ${formatClock(match.durationSec)}
- Hero Played: ${heroName}
- Your Final Items: ${(match.finalItems || []).join(', ') || 'Unknown'}
- Allied Team: ${alliedSummary || 'N/A'}
- Enemy Lineup & Builds: ${enemyBuildSummary || enemyHeroes || 'Unknown'}
- K/D/A: ${match.kills}/${match.deaths}/${match.assists}${match.killParticipation !== null ? ` (Kill Participation: ${match.killParticipation}%)` : ''}
- Farm: ${match.lastHits} LH / ${match.denies} DN | LH@10m: ${match.lhAt10 ?? 'N/A'} | Gold@10m: ${match.goldAt10 ?? 'N/A'}
- Economy: ${match.gpm} GPM / ${match.xpm} XPM
- Output: ${match.heroDamage} Hero Dmg | ${match.towerDamage} Tower Dmg | ${match.heroHealing} Healing
${utilityLine}
- Hero Benchmarks vs Global Players: ${benchmarkSummary || 'N/A'}
- Key Item Timings: ${match.purchaseLog.join(', ') || 'Unparsed on OpenDota'}

Historical Apple-to-Apple Comparison:
${(match.comparison?.summaryLines || []).map((l) => `- ${l}`).join('\n')}

GLaDOS Memory:
${pastMistakesText}

${modeGuidance}
${roleGuidance}

Return ONLY valid JSON (no markdown fences) with this exact schema:
{
  "summary": "1-2 razor-sharp, deadpan GLaDOS sentences diagnosing this specific ${match.matchMode} ${match.roleLabel} match (weave in streak or previous-game trend if relevant, NEVER say the raw match ID).",
  "goodPoints": [
    "**Short Label (Metric):** One tight GLaDOS sentence with a real match stat (max 20 words).",
    "**Short Label (Metric):** One tight GLaDOS sentence with a real match stat (max 20 words).",
    "**Short Label (Metric):** One tight GLaDOS sentence with a real match stat (max 20 words)."
  ],
  "improvePoints": [
    "**Mistake Label (Metric):** Point out exactly where the player messed up + concrete fix for next game (max 24 words).",
    "**Mistake Label (Metric):** Point out exactly where the player messed up + concrete fix for next game (max 24 words).",
    "**Mistake Label (Metric):** Point out exactly where the player messed up + concrete fix for next game (max 24 words)."
  ],
  "matchupLessons": [
    "**Itemization Critique:** Evaluate the player's ACTUAL final items vs the enemy heroes/items — praise a smart buy OR recommend 1 exact item swap and why (max 28 words, GLaDOS tone).",
    "**Teamfight & Target Priority:** One high-MMR tactical insight on how ${heroName} should play fights, spells, or target order against THIS enemy lineup (max 28 words, GLaDOS tone)."
  ],
  "habitTags": ["short_snake_case_habit_1", "short_snake_case_habit_2"],
  "heroLessons": ["1 ultra-short reusable lesson for future ${heroName} games (max 12 words)"]
}`;

  const rawText = await callGemini({
    apiKey: settings.geminiApiKey,
    model: settings.geminiModel,
    prompt,
    systemInstruction: GLADOS_REPORT_SYSTEM_INSTRUCTION,
    temperature: 0.78,
    maxOutputTokens: 2048,
  });

  let parsed = null;
  try {
    const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
    const sIdx = cleaned.indexOf('{');
    const eIdx = cleaned.lastIndexOf('}');
    parsed = JSON.parse(sIdx !== -1 && eIdx > sIdx ? cleaned.slice(sIdx, eIdx + 1) : cleaned);
  } catch {
    parsed = {
      summary: rawText.slice(0, 400),
      goodPoints: ['Evaluation generated, though JSON formatting failed to cooperate.'],
      improvePoints: ['Review the summary telemetry above.'],
    };
  }

  // Persist to local GLaDOS memory for future apple-to-apple comparisons
  saveMatchToMemory({
    matchId: match.matchId,
    mode: match.matchMode,
    roleLabel: match.roleLabel,
    roleGroup: match.roleGroup,
    heroId: match.heroId,
    heroName,
    won: match.won,
    durationSec: match.durationSec,
    kills: match.kills,
    deaths: match.deaths,
    assists: match.assists,
    lastHits: match.lastHits,
    gpm: match.gpm,
    xpm: match.xpm,
    heroDamage: match.heroDamage,
    towerDamage: match.towerDamage,
    improvePoints: parsed.improvePoints || [],
    habitTags: Array.isArray(parsed.habitTags) ? parsed.habitTags.slice(0, 3) : [],
    heroLessons: Array.isArray(parsed.heroLessons) ? parsed.heroLessons.slice(0, 2) : [],
  });

  return {
    match: { ...match, heroName, enemyHeroes },
    analysis: parsed,
  };
}

function formatCompactK(n) {
  const num = Number(n || 0);
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(num);
}

async function sendDiscordPostMatch({ webhookUrl, match, analysis }) {
  if (!webhookUrl || !webhookUrl.trim()) {
    throw new Error('DISCORD_WEBHOOK_URL belum diisi di Settings.');
  }

  const goodLines = (analysis.goodPoints || [])
    .slice(0, 3)
    .map((x) => `- ${x}`)
    .join('\n');
  const improveLines = (analysis.improvePoints || [])
    .slice(0, 3)
    .map((x) => `- ${x}`)
    .join('\n');
  const lessonLines = (analysis.matchupLessons || [])
    .slice(0, 2)
    .map((x) => `- ${x}`)
    .join('\n');

  const kpPart = match.killParticipation !== null ? ` (${match.killParticipation}% KP)` : '';
  const lh10Part = match.lhAt10 !== null ? ` · LH@10m: ${match.lhAt10}` : '';
  const modeLabel = match.matchMode || 'NORMAL';
  const roleBadge = match.roleLabel ? ` · ${match.roleLabel}` : '';
  const streakLine = match.comparison?.streakText ? `\n📈 **Form:** ${match.comparison.winRateText || ''} · ${match.comparison.streakText}` : '';

  // Message 1: Compact Telemetry Embed on TOP
  const telemetryEmbed = {
    title: `${match.won ? '🏆 VICTORY' : '💀 DEFEAT'} · ${match.heroName} (${formatClock(match.durationSec)} · ${modeLabel})`,
    url: match.openDotaUrl,
    color: match.won ? 0x7c6af7 : 0x6366f1,
    description: `${match.enemyHeroes ? `**Match #${match.matchId}**${roleBadge} · vs ${match.enemyHeroes}` : `**Match #${match.matchId}**${roleBadge}`}${streakLine}`,
    fields: [
      {
        name: '⚔️ Combat',
        value: `\`${match.kills}/${match.deaths}/${match.assists}\`${kpPart}`,
        inline: true,
      },
      {
        name: '💰 Economy',
        value: `LH \`${match.lastHits}/${match.denies}\`${lh10Part}\nGPM/XPM \`${match.gpm}/${match.xpm}\``,
        inline: true,
      },
      {
        name: '🔥 Damage',
        value: `Hero \`${formatCompactK(match.heroDamage)}\`\nTower \`${formatCompactK(match.towerDamage)}\``,
        inline: true,
      },
    ],
    footer: {
      text: `GLaDOS · Aperture Dota Telemetry · ${modeLabel}`,
    },
    timestamp: new Date().toISOString(),
  };

  // Message 2: GLaDOS Markdown Breakdown right underneath (grouped under same sender)
  const content = [
    `> ${analysis.summary || 'Post-match evaluation complete.'}`,
    '',
    '### 🧪 What Worked',
    goodLines || '- None recorded.',
    '',
    '### ⚠️ Where You Messed Up',
    improveLines || '- None recorded.',
    ...(lessonLines ? ['', '### 🧠 Matchup & Itemization', lessonLines] : []),
  ]
    .join('\n')
    .slice(0, 1980);

  const res1 = await fetch(webhookUrl.trim(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'GLaDOS',
      embeds: [telemetryEmbed],
    }),
  });

  if (!res1.ok) {
    const errText = await res1.text().catch(() => '');
    throw new Error(`Discord Webhook gagal: HTTP ${res1.status} ${errText.slice(0, 120)}`);
  }

  const res2 = await fetch(webhookUrl.trim(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'GLaDOS',
      content,
    }),
  });

  if (!res2.ok) {
    const errText = await res2.text().catch(() => '');
    throw new Error(`Discord Webhook gagal: HTTP ${res2.status} ${errText.slice(0, 120)}`);
  }

  return { ok: true };
}

async function testDiscordWebhook(webhookUrl) {
  if (!webhookUrl || !webhookUrl.trim()) {
    throw new Error('DISCORD_WEBHOOK_URL belum diisi.');
  }
  const res = await fetch(webhookUrl.trim(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'GLaDOS',
      content: [
        '### GLaDOS Telemetry Online',
        '> Testing chamber telemetry is active. Your post-match performance evaluations will be logged here automatically.',
        '-# GLaDOS · Aperture Dota Telemetry',
      ].join('\n'),
    }),
  });
  if (!res.ok) {
    throw new Error(`Discord Webhook gagal: HTTP ${res.status}`);
  }
  return { ok: true };
}

module.exports = {
  askDraftAdvisor,
  askQuickCoach,
  askDeathAnalysis,
  analyzePostMatch,
  sendDiscordPostMatch,
  testDiscordWebhook,
};
