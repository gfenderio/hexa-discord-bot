#!/usr/bin/env node
/**
 * Moody Dota — Mock Dota 2 GSI Simulator
 * Mengirim payload JSON Dota 2 GSI palsu ke http://127.0.0.1:4190/
 * Alur: DRAFT -> IN_GAME (01:40 -> 02:05 -> 02:40 -> 03:05 -> 05:35 -> 06:05 -> 06:35 -> 07:10) -> POST_GAME
 *
 * Penggunaan:
 *   npm run sim:gsi
 *   node scripts/sim-gsi.mjs --fast   (lebih cepat untuk verifikasi singkat)
 */

import http from 'node:http';

const GSI_HOST = '127.0.0.1';
const GSI_PORT = 4190;
const GSI_URL = `http://${GSI_HOST}:${GSI_PORT}/`;
const FAST = process.argv.includes('--fast');
const TICK_MS = FAST ? 180 : 850;
const MATCH_ID = String(8100000000 + Math.floor(Math.random() * 900000));

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fmt(sec) {
  const mm = String(Math.floor(sec / 60)).padStart(2, '0');
  const ss = String(sec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function buildPayload(gameState, clockTime) {
  const progress = Math.max(0, Math.min(1, (clockTime - 100) / 330));
  const level = Math.min(10, 2 + Math.floor(progress * 6));
  const lastHits = 8 + Math.floor(progress * 44);
  const denies = 2 + Math.floor(progress * 11);
  const kills = clockTime >= 360 ? 2 : clockTime >= 180 ? 1 : 0;
  const deaths = clockTime >= 400 ? 1 : 0;
  const assists = clockTime >= 290 ? 2 : 1;
  const gold = 420 + Math.floor(progress * 1850);
  const gpm = 340 + Math.floor(progress * 195);
  const xpm = 380 + Math.floor(progress * 210);

  const items = {
    slot0: { name: 'item_quelling_blade', cooldown: 0 },
    slot1: { name: clockTime >= 340 ? 'item_phase_boots' : 'item_boots', cooldown: 0 },
    slot2: { name: 'item_magic_wand', cooldown: 0, charges: 11 },
    slot3: { name: clockTime >= 260 ? 'item_wraith_band' : 'item_slippers', cooldown: 0 },
    slot4: { name: clockTime >= 390 ? 'item_cornucopia' : 'item_tango', cooldown: 0 },
    slot5: { name: 'empty' },
    slot6: { name: 'empty' },
    slot7: { name: 'empty' },
    slot8: { name: 'empty' },
    teleport0: { name: 'item_tpscroll', cooldown: 0 },
    neutral0: clockTime >= 420 ? { name: 'item_trusty_shovel' } : { name: 'empty' },
  };

  return {
    provider: {
      name: 'Dota 2',
      appid: 570,
      version: 47,
      timestamp: Math.floor(Date.now() / 1000),
    },
    map: {
      name: 'start',
      matchid: MATCH_ID,
      game_time: clockTime + 90,
      clock_time: clockTime,
      daytime: clockTime < 300,
      nightstalker_night: false,
      game_state: gameState,
      paused: false,
      win_team: gameState === 'DOTA_GAMERULES_STATE_POST_GAME' ? 'radiant' : 'none',
    },
    player: {
      steamid: '76561198000000000',
      name: 'Moody Player',
      activity: 'playing',
      kills,
      deaths,
      assists,
      last_hits: lastHits,
      denies,
      gpm,
      xpm,
      gold,
      gold_reliable: Math.floor(gold * 0.4),
      gold_unreliable: Math.floor(gold * 0.6),
      team_name: 'radiant',
    },
    hero:
      gameState === 'DOTA_GAMERULES_STATE_HERO_SELECTION'
        ? null
        : {
            name: 'npc_dota_hero_juggernaut',
            level,
            alive: true,
            respawn_seconds: 0,
            health: 780 + level * 65,
            max_health: 860 + level * 75,
            health_percent: 89,
            mana: 290 + level * 25,
            max_mana: 340 + level * 30,
            mana_percent: 84,
            buyback_cost: 420,
            buyback_cooldown: 0,
            aghanims_scepter: false,
            aghanims_shard: false,
          },
    items,
  };
}

function send(payload, label) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload);
    const req = http.request(
      {
        hostname: GSI_HOST,
        port: GSI_PORT,
        path: '/',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data),
        },
      },
      (res) => {
        res.resume();
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
          console.log(`[SIM] ${label}`);
          resolve();
        } else {
          reject(new Error(`HTTP ${res.statusCode}`));
        }
      }
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

async function main() {
  console.log(`Moody Dota GSI Simulator -> ${GSI_URL} (${FAST ? 'FAST' : 'NORMAL'} mode)`);
  console.log('Pastikan aplikasi Moody Dota sedang berjalan (`npm run dev`).\n');

  // 1. Draft phase
  await send(buildPayload('DOTA_GAMERULES_STATE_HERO_SELECTION', 0), 'Phase: DRAFT');
  await sleep(TICK_MS * 2);

  // 2. Key in-game timeline segments to trigger every early objective timer
  const segments = [
    { name: 'Water Rune window (01:40 -> 02:02)', from: 100, to: 122, step: FAST ? 6 : 2 },
    { name: 'Lotus Pool & Bounty window (02:40 -> 03:02)', from: 160, to: 182, step: FAST ? 6 : 2 },
    { name: 'Power Rune window (05:35 -> 06:02)', from: 335, to: 362, step: FAST ? 7 : 3 },
    { name: 'Wisdom Shrine window (06:35 -> 07:10)', from: 395, to: 430, step: FAST ? 9 : 4 },
  ];

  for (const seg of segments) {
    console.log(`\n--- ${seg.name} ---`);
    for (let t = seg.from; t <= seg.to; t += seg.step) {
      await send(
        buildPayload('DOTA_GAMERULES_STATE_GAME_IN_PROGRESS', t),
        `IN_GAME clock=${fmt(t)} (${t}s)`
      );
      await sleep(TICK_MS);
    }
  }

  // 3. Post-Game
  console.log('\n--- Match Selesai ---');
  await send(buildPayload('DOTA_GAMERULES_STATE_POST_GAME', 430), 'Phase: POST_GAME');
  console.log('\nSimulasi GSI selesai.');
}

main().catch((err) => {
  console.error('\n[SIM] Gagal mengirim ke GSI server:', err.message);
  console.error('Pastikan `npm run dev` sudah jalan dan port 127.0.0.1:4190 aktif.');
  process.exit(1);
});
