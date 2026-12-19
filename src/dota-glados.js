import { EmbedBuilder } from 'discord.js';
import { openai } from './ai.js';
import { readDb, withDb } from './storage.js';
import { reportError } from './ops-log.js';
import { scrub } from './redact.js';

const STEAM_ACCOUNT_ID = (process.env.DOTA_STEAM_ID || '150720874').trim();
const DOTA_REPORT_CHANNEL_ID = (
  process.env.DOTA_REPORT_CHANNEL_ID || '1579121712233185310'
).trim();
const DOTA_WEBHOOK_URL = (process.env.DOTA_WEBHOOK_URL || '').trim();
const DOTA_AI_MODEL = (process.env.DOTA_AI_MODEL || 'gemini-3.8-flash').trim();
const POLL_INTERVAL_MS = Number(process.env.DOTA_POLL_MS) || 120_000; // 2 menit
const MAX_HISTORY = 80;
const MAX_HERO_NOTES = 5;

let heroMapPromise = null;
let itemMapPromise = null;
let pollBusy = false;

function formatClock(seconds) {
  const s = Math.floor(seconds || 0);
  const sign = s < 0 ? '-' : '';
  const abs = Math.abs(s);
  const mm = String(Math.floor(abs / 60)).padStart(2, '0');
  const ss = String(abs % 60).padStart(2, '0');
  return `${sign}${mm}:${ss}`;
}

function formatCompactK(n) {
  const num = Number(n || 0);
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(num);
}

function normalizeSteam32Id(input) {
  const raw = String(input || '').trim();
  if (!/^\d+$/.test(raw)) return '';
  const num = BigInt(raw);
  const STEAM64_BASE = 76561197960265728n;
  return num > STEAM64_BASE ? String(num - STEAM64_BASE) : raw;
}

async function getHeroIdMap() {
  if (!heroMapPromise) {
    heroMapPromise = (async () => {
      try {
        const res = await fetch('https://api.opendota.com/api/constants/heroes', { signal: AbortSignal.timeout(15_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const byId = {};
        for (const val of Object.values(data || {})) {
          if (val && typeof val.id === 'number') {
            byId[val.id] = val.localized_name || val.name;
          }
        }
        return byId;
      } catch {
        heroMapPromise = null; // jangan cache kegagalan selamanya; coba lagi di poll berikutnya
        return {};
      }
    })();
  }
  return heroMapPromise;
}

async function getItemIdMap() {
  if (!itemMapPromise) {
    itemMapPromise = (async () => {
      try {
        const res = await fetch('https://api.opendota.com/api/constants/items', { signal: AbortSignal.timeout(15_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const byId = {};
        for (const [key, val] of Object.entries(data || {})) {
          if (val && typeof val.id === 'number') {
            byId[val.id] = val.dname || key.replace(/_/g, ' ');
          }
        }
        return byId;
      } catch {
        itemMapPromise = null;
        return {};
      }
    })();
  }
  return itemMapPromise;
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
    names.push(
      `Neutral: ${itemMap[playerObj.item_neutral] || `Item#${playerObj.item_neutral}`}`
    );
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

  // Helper: prevent misclassifying a stomped Carry as Pos 4/5 Support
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
        roleLabel:
          farmRank >= 4 ? 'Pos 1 · Carry (Lost Lane)' : 'Pos 1 · Carry',
        roleGroup: 'CORE',
        farmRank,
        lostLane: farmRank >= 4,
      };
    }
    return candidate;
  }

  // Turbo mode: ignore 10-min lane_role heuristics; determine role from Net Worth Priority + Item Build + Archetype
  if (matchMode === 'TURBO') {
    if (isHardCarryHero && supportItemCount === 0) {
      return {
        roleLabel:
          farmRank >= 4 ? 'Pos 1 · Carry (Lost Lane)' : 'Pos 1 · Carry',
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

function getDotaState() {
  const db = readDb();
  const st = db.dotaGlados || {};
  return {
    reportedMatchIds: Array.isArray(st.reportedMatchIds) ? st.reportedMatchIds : [],
    history: Array.isArray(st.history) ? st.history : [],
    dossier: {
      totalLearnedMatches: st.dossier?.totalLearnedMatches || 0,
      habitCounts: st.dossier?.habitCounts || {},
      heroLessons: st.dossier?.heroLessons || {},
    },
  };
}

function saveDotaMatchToDb(entry) {
  withDb((db) => {
    if (!db.dotaGlados || typeof db.dotaGlados !== 'object') {
      db.dotaGlados = {
        reportedMatchIds: [],
        history: [],
        dossier: { totalLearnedMatches: 0, habitCounts: {}, heroLessons: {} },
      };
    }
    const dg = db.dotaGlados;
    if (!Array.isArray(dg.reportedMatchIds)) dg.reportedMatchIds = [];
    if (!Array.isArray(dg.history)) dg.history = [];
    if (!dg.dossier) dg.dossier = { totalLearnedMatches: 0, habitCounts: {}, heroLessons: {} };

    const idStr = String(entry.matchId);
    const already = dg.reportedMatchIds.includes(idStr);
    if (!already) {
      dg.reportedMatchIds.unshift(idStr);
      dg.reportedMatchIds = dg.reportedMatchIds.slice(0, 120);
    }

    dg.history = dg.history.filter((x) => String(x.matchId) !== idStr);
    dg.history.unshift({ ...entry, savedAt: new Date().toISOString() });
    dg.history = dg.history.slice(0, MAX_HISTORY);

    if (!already) {
      dg.dossier.totalLearnedMatches = (dg.dossier.totalLearnedMatches || 0) + 1;
      for (const tag of entry.habitTags || []) {
        const clean = String(tag || '').trim().toLowerCase();
        if (!clean) continue;
        dg.dossier.habitCounts[clean] = (dg.dossier.habitCounts[clean] || 0) + 1;
      }
    }
    if (entry.heroName && Array.isArray(entry.heroLessons) && entry.heroLessons.length > 0) {
      const prev = Array.isArray(dg.dossier.heroLessons[entry.heroName])
        ? dg.dossier.heroLessons[entry.heroName]
        : [];
      const merged = [...entry.heroLessons, ...prev].filter(
        (v, i, arr) => v && arr.indexOf(v) === i
      );
      dg.dossier.heroLessons[entry.heroName] = merged.slice(0, MAX_HERO_NOTES);
    }
    return db;
  });
}

function buildComparison({ recent, currentMatchId, currentHeroId, matchMode, roleGroup, currentStats }) {
  const sameModeAll = (recent || []).filter((m) => inferModeFromRecent(m) === matchMode);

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
        ? `Won latest (${matchMode})`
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

  const prevSameHero = previousSameMode.find((m) => m.hero_id === currentHeroId) || null;
  const sameRolePrev = previousSameMode.filter(
    (m) => estimateRoleGroupFromRecent(m) === roleGroup
  );
  const avg = (arr, fn) =>
    arr.length ? Math.round((arr.reduce((s, x) => s + fn(x), 0) / arr.length) * 10) / 10 : null;

  const avgDeathsAll = avg(previousSameMode, (m) => m.deaths || 0);
  const avgGpmRole = avg(sameRolePrev, (m) => m.gold_per_min || 0);
  const avgLhRole = avg(sameRolePrev, (m) => m.last_hits || 0);

  const summaryLines = [
    `Recent ${matchMode} Form: ${winRateText || 'N/A'} | Streak: ${streakText}`,
  ];
  if (avgDeathsAll !== null) {
    const diffD = Math.round((currentStats.deaths - avgDeathsAll) * 10) / 10;
    summaryLines.push(
      `Universal Survival vs ${previousSameMode.length} prev ${matchMode} games: ${currentStats.deaths} deaths vs ${avgDeathsAll} avg (${diffD >= 0 ? '+' : ''}${diffD})`
    );
  }
  if (prevSameHero) {
    const pRad = prevSameHero.player_slot < 128;
    const pWon = Boolean(pRad ? prevSameHero.radiant_win : !prevSameHero.radiant_win);
    summaryLines.push(
      `Previous Same-Hero ${matchMode} Match (${pWon ? 'WIN' : 'LOSS'}): KDA ${prevSameHero.kills}/${prevSameHero.deaths}/${prevSameHero.assists}, LH ${prevSameHero.last_hits}, GPM ${prevSameHero.gold_per_min}`
    );
  }
  if (sameRolePrev.length > 0 && avgGpmRole !== null) {
    const gpmDelta = Math.round(currentStats.gpm - avgGpmRole);
    const lhDelta = Math.round(currentStats.lastHits - (avgLhRole || 0));
    summaryLines.push(
      `Apple-to-Apple (${roleGroup} avg over ${sameRolePrev.length} ${matchMode} games): GPM ${currentStats.gpm} vs ${avgGpmRole} (${gpmDelta >= 0 ? '+' : ''}${gpmDelta}) | LH ${currentStats.lastHits} vs ${avgLhRole} (${lhDelta >= 0 ? '+' : ''}${lhDelta})`
    );
  }

  return { streakText, winRateText, summaryLines };
}

const GLADOS_SYSTEM = `You are GLaDOS from Portal, acting as an elite, bitterly sarcastic Dota 2 post-match analyst evaluating your "test subject".
Rules:
- Voice: Authentic Portal GLaDOS in crisp English — icy, deadpan, passive-aggressive, dry Aperture Science humor. Never generic, never toxic/vulgar, never break character.
- Freshness: NEVER repeat overused idioms like "even a broken clock is right twice a day", and NEVER mention the raw Match ID number in your prose. Refer to the match naturally by hero, mode, duration, or enemy matchup.
- Role & Carry Heuristic: If a traditional hard-carry hero (e.g. Terrorblade, Spectre, Anti-Mage, PA, Medusa, Faceless Void) has low early CS or #4 farm rank yet builds hard-carry items (Butterfly, Skadi, Satanic, Manta, Daedalus) and/or deals high tower damage (5,000+), NEVER classify or mock them as Pos 4/Support — treat them as a Carry who suffered a rough/lost laning phase.
- Turbo Mode Pacing: In TURBO, laning only lasts 0–4 minutes and 900+ GPM is normal carry pace — never judge Turbo by 10-minute All Pick CS benchmarks.
- Coaching Depth: EVERY bullet MUST cite exact match numbers, enemy heroes, hero abilities, or apple-to-apple comparison trends, with a concrete fix for next game.`;

async function analyzeAndBuildReport(steam32, recent, targetMatch) {
  const [heroMap, itemMap] = await Promise.all([getHeroIdMap(), getItemIdMap()]);

  let fullMatch = null;
  let playerDetail = null;
  try {
    const res = await fetch(`https://api.opendota.com/api/matches/${targetMatch.match_id}`, { signal: AbortSignal.timeout(15_000) });
    if (res.ok) {
      fullMatch = await res.json();
      playerDetail = (fullMatch.players || []).find(
        (p) =>
          String(p.account_id) === steam32 ||
          p.player_slot === targetMatch.player_slot
      );
    }
  } catch {
    // fallback to summary
  }

  const isRadiant = targetMatch.player_slot < 128;
  const won = Boolean(isRadiant ? targetMatch.radiant_win : !targetMatch.radiant_win);
  const matchMode = inferModeFromRecent({
    game_mode: targetMatch.game_mode ?? fullMatch?.game_mode,
    lobby_type: targetMatch.lobby_type ?? fullMatch?.lobby_type,
  });

  const alliedPlayers = Array.isArray(fullMatch?.players)
    ? fullMatch.players.filter((p) => (p.player_slot < 128) === isRadiant)
    : [];
  const enemyPlayers = Array.isArray(fullMatch?.players)
    ? fullMatch.players.filter((p) => (p.player_slot < 128) !== isRadiant)
    : [];

  const finalItems = extractFinalItems(playerDetail, itemMap);
  const roleInfo = detectPlayerRole({
    playerDetail,
    alliedPlayers,
    latest: targetMatch,
    matchMode,
    finalItems,
  });

  const teamKills = isRadiant
    ? fullMatch?.radiant_score ?? null
    : fullMatch?.dire_score ?? null;
  const killParticipation =
    teamKills && teamKills > 0
      ? Math.round(((targetMatch.kills + targetMatch.assists) / teamKills) * 100)
      : null;

  const laneMinuteIdx = matchMode === 'TURBO' ? 4 : 10;
  const lhAtLaneEnd =
    Array.isArray(playerDetail?.lh_t) && playerDetail.lh_t.length > laneMinuteIdx
      ? playerDetail.lh_t[laneMinuteIdx]
      : null;
  const isReplayParsed = typeof playerDetail?.obs_placed === 'number';
  const heroName = heroMap[targetMatch.hero_id] || `Hero #${targetMatch.hero_id}`;
  const enemyHeroNames = enemyPlayers.map((p) => heroMap[p.hero_id] || `Hero #${p.hero_id}`);
  const enemyHeroes = enemyHeroNames.join(', ');

  const enemyBuildSummary = enemyPlayers
    .map((p) => {
      const h = heroMap[p.hero_id] || `Hero #${p.hero_id}`;
      const items = extractFinalItems(p, itemMap).slice(0, 4);
      return `${h} (${p.kills ?? 0}/${p.deaths ?? 0}/${p.assists ?? 0}${items.length ? ` — ${items.join(', ')}` : ''})`;
    })
    .join(' | ');

  const comparison = buildComparison({
    recent,
    currentMatchId: targetMatch.match_id,
    currentHeroId: targetMatch.hero_id,
    matchMode,
    roleGroup: roleInfo.roleGroup,
    currentStats: {
      deaths: targetMatch.deaths,
      gpm: targetMatch.gold_per_min,
      lastHits: targetMatch.last_hits,
    },
  });

  const state = getDotaState();
  const topHabits = Object.entries(state.dossier.habitCounts || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([k, v]) => `${k} (${v}x)`);
  const heroNotes = state.dossier.heroLessons?.[heroName]?.slice(0, 3) || [];

  const utilityLine = isReplayParsed
    ? `- Utility: ${playerDetail.obs_placed} Obs / ${playerDetail.sen_placed ?? 0} Sentries | ${playerDetail.camps_stacked ?? 0} Stacks | ${playerDetail.rune_pickups ?? 0} Runes`
    : `- Utility (Wards / Stacks / Runes): NOT PARSED ON OPENDOTA (DATA UNAVAILABLE — NEVER accuse the player of 0 wards, 0 sentries, 0 stacks, or 0 runes!)`;

  const prompt = `Test Subject Match Telemetry (Dota 2):
- Mode: ${matchMode} | Detected Role: ${roleInfo.roleLabel} (Team Farm Rank #${roleInfo.farmRank}/5)
- Result: ${won ? 'VICTORY' : 'DEFEAT'} | Duration: ${formatClock(targetMatch.duration)}
- Hero Played: ${heroName}
- Your Final Items: ${finalItems.join(', ') || 'Unknown'}
- Enemy Lineup & Builds: ${enemyBuildSummary || enemyHeroes || 'Unknown'}
- K/D/A: ${targetMatch.kills}/${targetMatch.deaths}/${targetMatch.assists}${killParticipation !== null ? ` (KP: ${killParticipation}%)` : ''}
- Farm: ${targetMatch.last_hits} LH / ${playerDetail?.denies ?? 0} DN | LH@${laneMinuteIdx}m: ${lhAtLaneEnd ?? 'N/A'}
- Economy: ${targetMatch.gold_per_min} GPM / ${targetMatch.xp_per_min} XPM
- Output: ${targetMatch.hero_damage ?? playerDetail?.hero_damage ?? 0} Hero Dmg | ${targetMatch.tower_damage ?? playerDetail?.tower_damage ?? 0} Tower Dmg
${utilityLine}

Historical Apple-to-Apple Comparison:
${comparison.summaryLines.map((l) => `- ${l}`).join('\n')}
${topHabits.length ? `\nRecurring Bad Habits (${state.dossier.totalLearnedMatches} games studied): ${topHabits.join(', ')}` : ''}
${heroNotes.length ? `\nPast Lessons on ${heroName}: ${heroNotes.join(' | ')}` : ''}

Return ONLY valid JSON (no markdown fences) with this exact schema:
{
  "summary": "1-2 razor-sharp, deadpan GLaDOS sentences diagnosing this specific ${matchMode} ${roleInfo.roleLabel} match (NEVER mention the raw match ID).",
  "goodPoints": [
    "**Short Label (Metric):** One tight GLaDOS sentence with a real match stat (max 20 words).",
    "**Short Label (Metric):** One tight GLaDOS sentence with a real match stat (max 20 words).",
    "**Short Label (Metric):** One tight GLaDOS sentence with a real match stat (max 20 words)."
  ],
  "improvePoints": [
    "**Mistake Label (Metric):** Exact mistake + concrete fix for next game (max 24 words).",
    "**Mistake Label (Metric):** Exact mistake + concrete fix for next game (max 24 words).",
    "**Mistake Label (Metric):** Exact mistake + concrete fix for next game (max 24 words)."
  ],
  "matchupLessons": [
    "**Itemization Critique:** Evaluate ACTUAL final items vs enemies — praise a smart buy OR recommend 1 exact item swap (max 28 words).",
    "**Teamfight & Target Priority:** One high-MMR tactical insight on how ${heroName} should play fights against THIS lineup (max 28 words)."
  ],
  "habitTags": ["short_snake_case_habit_1", "short_snake_case_habit_2"],
  "heroLessons": ["1 ultra-short reusable lesson for future ${heroName} games (max 12 words)"]
}`;

  const completion = await openai.chat.completions.create({
    model: DOTA_AI_MODEL,
    temperature: 0.78,
    max_tokens: 2048,
    reasoning_effort: 'low',
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: GLADOS_SYSTEM },
      { role: 'user', content: prompt },
    ],
  });

  const rawText = completion?.choices?.[0]?.message?.content?.trim() || '';
  let analysis;
  try {
    const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
    const startIdx = cleaned.indexOf('{');
    const endIdx = cleaned.lastIndexOf('}');
    const jsonSlice =
      startIdx !== -1 && endIdx > startIdx ? cleaned.slice(startIdx, endIdx + 1) : cleaned;
    analysis = JSON.parse(jsonSlice);
  } catch {
    analysis = {
      summary: rawText.replace(/^[\s{"]+|["}\s]+$/g, '').slice(0, 380) || 'Post-match evaluation complete.',
      goodPoints: ['Telemetry recorded.'],
      improvePoints: ['Review summary above.'],
      matchupLessons: [],
      habitTags: [],
      heroLessons: [],
    };
  }

  const matchObj = {
    matchId: targetMatch.match_id,
    heroId: targetMatch.hero_id,
    heroName,
    matchMode,
    roleLabel: roleInfo.roleLabel,
    roleGroup: roleInfo.roleGroup,
    won,
    durationSec: targetMatch.duration,
    kills: targetMatch.kills,
    deaths: targetMatch.deaths,
    assists: targetMatch.assists,
    killParticipation,
    lastHits: targetMatch.last_hits,
    denies: playerDetail?.denies ?? 0,
    lhAt10: lhAtLaneEnd,
    lhMinuteLabel: laneMinuteIdx,
    gpm: targetMatch.gold_per_min,
    xpm: targetMatch.xp_per_min,
    heroDamage: targetMatch.hero_damage ?? playerDetail?.hero_damage ?? 0,
    towerDamage: targetMatch.tower_damage ?? playerDetail?.tower_damage ?? 0,
    enemyHeroes,
    comparison,
    openDotaUrl: `https://www.opendota.com/matches/${targetMatch.match_id}`,
  };

  saveDotaMatchToDb({
    matchId: matchObj.matchId,
    mode: matchObj.matchMode,
    roleLabel: matchObj.roleLabel,
    roleGroup: matchObj.roleGroup,
    heroId: matchObj.heroId,
    heroName: matchObj.heroName,
    won: matchObj.won,
    durationSec: matchObj.durationSec,
    kills: matchObj.kills,
    deaths: matchObj.deaths,
    assists: matchObj.assists,
    lastHits: matchObj.lastHits,
    gpm: matchObj.gpm,
    xpm: matchObj.xpm,
    heroDamage: matchObj.heroDamage,
    towerDamage: matchObj.towerDamage,
    improvePoints: analysis.improvePoints || [],
    habitTags: Array.isArray(analysis.habitTags) ? analysis.habitTags.slice(0, 3) : [],
    heroLessons: Array.isArray(analysis.heroLessons) ? analysis.heroLessons.slice(0, 2) : [],
  });

  return { match: matchObj, analysis };
}

async function deliverReport(client, { match, analysis }) {
  const kpPart = match.killParticipation !== null ? ` (${match.killParticipation}% KP)` : '';
  const lh10Part =
    match.lhAt10 !== null ? ` · LH@${match.lhMinuteLabel || 10}m: ${match.lhAt10}` : '';
  const roleBadge = match.roleLabel ? ` · ${match.roleLabel}` : '';
  const streakLine = match.comparison?.streakText
    ? `\n📈 **Form:** ${match.comparison.winRateText || ''} · ${match.comparison.streakText}`
    : '';

  const goodLines = (analysis.goodPoints || []).slice(0, 3).map((x) => `- ${x}`).join('\n');
  const improveLines = (analysis.improvePoints || []).slice(0, 3).map((x) => `- ${x}`).join('\n');
  const lessonLines = (analysis.matchupLessons || []).slice(0, 2).map((x) => `- ${x}`).join('\n');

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

  const rawEmbed = {
    title: `${match.won ? '🏆 VICTORY' : '💀 DEFEAT'} · ${match.heroName} (${formatClock(match.durationSec)} · ${match.matchMode})`,
    url: match.openDotaUrl,
    color: match.won ? 0x7c6af7 : 0x6366f1,
    description: `${match.enemyHeroes ? `**Match #${match.matchId}**${roleBadge} · vs ${match.enemyHeroes}` : `**Match #${match.matchId}**${roleBadge}`}${streakLine}`,
    fields: [
      { name: '⚔️ Combat', value: `\`${match.kills}/${match.deaths}/${match.assists}\`${kpPart}`, inline: true },
      { name: '💰 Economy', value: `LH \`${match.lastHits}/${match.denies}\`${lh10Part}\nGPM/XPM \`${match.gpm}/${match.xpm}\``, inline: true },
      { name: '🔥 Damage', value: `Hero \`${formatCompactK(match.heroDamage)}\`\nTower \`${formatCompactK(match.towerDamage)}\``, inline: true },
    ],
    footer: { text: `GLaDOS · Aperture Dota Telemetry · ${match.matchMode}` },
    timestamp: new Date().toISOString(),
  };

  // 1. Prefer explicit DOTA_WEBHOOK_URL if configured in env
  if (DOTA_WEBHOOK_URL) {
    const r1 = await fetch(DOTA_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'GLaDOS', embeds: [rawEmbed] }),
    });
    const r2 = await fetch(DOTA_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'GLaDOS', content }),
    });
    if (r1.ok && r2.ok) return;
  }

  const channel = await client.channels.fetch(DOTA_REPORT_CHANNEL_ID).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    throw new Error(`Channel #dota-report (${DOTA_REPORT_CHANNEL_ID}) tidak ditemukan.`);
  }

  const embed = new EmbedBuilder()
    .setTitle(rawEmbed.title)
    .setURL(rawEmbed.url)
    .setColor(rawEmbed.color)
    .setDescription(rawEmbed.description)
    .addFields(rawEmbed.fields)
    .setFooter(rawEmbed.footer)
    .setTimestamp();

  // 2. Auto-reuse existing GLaDOS webhook in #dota-report (keeps custom avatar!), or create one automatically
  if (typeof channel.fetchWebhooks === 'function') {
    try {
      const hooks = await channel.fetchWebhooks();
      let hook =
        hooks.find((h) => h.token && /glados/i.test(h.name || '')) ||
        hooks.find((h) => h.token);
      if (!hook && typeof channel.createWebhook === 'function') {
        hook = await channel.createWebhook({
          name: 'GLaDOS',
          reason: 'Auto-created GLaDOS telemetry webhook for #dota-report',
        });
      }
      if (hook) {
        await hook.send({ username: 'GLaDOS', embeds: [embed] });
        await hook.send({ username: 'GLaDOS', content });
        return;
      }
    } catch (err) {
      console.warn('[GLaDOS 24/7] Auto-webhook fallback to bot:', scrub(err?.message || String(err)));
    }
  }

  // 3. Final fallback: send directly as Moody Blues
  await channel.send({ embeds: [embed] });
  await channel.send({ content });
}

async function pollOnce(client) {
  if (pollBusy) return;
  const steam32 = normalizeSteam32Id(STEAM_ACCOUNT_ID);
  if (!steam32) return;

  pollBusy = true;
  try {
    const res = await fetch(`https://api.opendota.com/api/players/${steam32}/recentMatches`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return;
    const recent = await res.json();
    if (!Array.isArray(recent) || recent.length === 0) return;

    const state = getDotaState();

    // First-ever boot on Heroku Postgres: seed all matches older than 20 minutes so we don't spam history
    if (state.reportedMatchIds.length === 0) {
      const nowSec = Date.now() / 1000;
      const oldIds = recent
        .filter((m) => (nowSec - ((m.start_time || 0) + (m.duration || 0))) / 60 > 20)
        .map((m) => String(m.match_id));
      if (oldIds.length > 0) {
        withDb((db) => {
          db.dotaGlados = {
            reportedMatchIds: oldIds,
            history: [],
            dossier: { totalLearnedMatches: 0, habitCounts: {}, heroLessons: {} },
          };
          return db;
        });
        console.log(`[GLaDOS 24/7] Seeded ${oldIds.length} historical matches to Postgres.`);
      }
    }

    const updatedState = getDotaState();
    const reportedSet = new Set(updatedState.reportedMatchIds.map(String));

    // Process unreported matches in chronological order (oldest -> newest), max 2 per cycle
    const unreported = recent
      .filter((m) => !reportedSet.has(String(m.match_id)))
      .slice(0, 2)
      .reverse();

    for (const m of unreported) {
      const ageMin = (Date.now() / 1000 - ((m.start_time || 0) + (m.duration || 0))) / 60;
      // Ignore ancient matches (> 6 hours old)
      if (ageMin > 360) {
        saveDotaMatchToDb({ matchId: m.match_id, skipped: true });
        continue;
      }
      console.log(`[GLaDOS 24/7] Analyzing new match #${m.match_id}...`);
      const report = await analyzeAndBuildReport(steam32, recent, m);
      await deliverReport(client, report);
      console.log(`[GLaDOS 24/7] Sent report for #${m.match_id} (${report.match.heroName})!`);
    }
  } catch (err) {
    console.warn('[GLaDOS 24/7] Poll error:', scrub(err?.message || String(err)));
  } finally {
    pollBusy = false;
  }
}

export function startDotaGladosWatcher(client) {
  console.log(
    `[GLaDOS 24/7] Watcher aktif untuk Steam32 ${STEAM_ACCOUNT_ID} -> channel ${DOTA_REPORT_CHANNEL_ID} (poll tiap ${Math.round(POLL_INTERVAL_MS / 1000)}s).`
  );
  // First check 15s after Discord ready, then every 2 minutes
  setTimeout(() => {
    pollOnce(client).catch((err) => reportError('GLaDOS 24/7 Watcher', err).catch(() => {}));
  }, 15_000);
  setInterval(() => {
    pollOnce(client).catch((err) => reportError('GLaDOS 24/7 Watcher', err).catch(() => {}));
  }, POLL_INTERVAL_MS);
}
