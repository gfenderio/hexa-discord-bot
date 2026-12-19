const express = require('express');
const EventEmitter = require('node:events');

const GSI_HOST = '127.0.0.1';
const GSI_PORT = 4190;

function mapPhase(gameState) {
  if (!gameState) return 'MENU';
  switch (gameState) {
    case 'DOTA_GAMERULES_STATE_HERO_SELECTION':
    case 'DOTA_GAMERULES_STATE_STRATEGY_TIME':
    case 'DOTA_GAMERULES_STATE_TEAM_SHOWCASE':
    case 'DOTA_GAMERULES_STATE_WAIT_FOR_PLAYERS_TO_LOAD':
      return 'DRAFT';
    case 'DOTA_GAMERULES_STATE_PRE_GAME':
    case 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS':
      return 'IN_GAME';
    case 'DOTA_GAMERULES_STATE_POST_GAME':
      return 'POST_GAME';
    case 'DOTA_GAMERULES_STATE_INIT':
    case 'DOTA_GAMERULES_STATE_WAIT_FOR_MAP_TO_LOAD':
    case 'DOTA_GAMERULES_STATE_DISCONNECT':
    default:
      return 'MENU';
  }
}

function cleanItemName(rawName) {
  if (!rawName || rawName === 'empty') return null;
  return rawName.replace(/^item_/, '').replace(/_/g, ' ');
}

function extractItems(itemsObj) {
  if (!itemsObj || typeof itemsObj !== 'object') {
    return { slots: [], backpack: [], neutral: null, teleport: null };
  }
  const slots = [];
  for (let i = 0; i < 6; i++) {
    const it = itemsObj[`slot${i}`];
    slots.push(
      it && it.name && it.name !== 'empty'
        ? {
            raw: it.name,
            name: cleanItemName(it.name),
            cooldown: it.cooldown || 0,
            charges: it.charges || 0,
          }
        : null
    );
  }
  const backpack = [];
  for (let i = 6; i < 9; i++) {
    const it = itemsObj[`slot${i}`];
    backpack.push(
      it && it.name && it.name !== 'empty'
        ? { raw: it.name, name: cleanItemName(it.name) }
        : null
    );
  }
  const neutral =
    itemsObj.neutral0 && itemsObj.neutral0.name !== 'empty'
      ? { raw: itemsObj.neutral0.name, name: cleanItemName(itemsObj.neutral0.name) }
      : null;
  const teleport =
    itemsObj.teleport0 && itemsObj.teleport0.name !== 'empty'
      ? {
          raw: itemsObj.teleport0.name,
          name: cleanItemName(itemsObj.teleport0.name),
          cooldown: itemsObj.teleport0.cooldown || 0,
        }
      : null;

  return { slots, backpack, neutral, teleport };
}

class GsiServer extends EventEmitter {
  constructor() {
    super();
    this.server = null;
    this.lastPayloadTime = 0;
    this.lastPhase = 'WAITING';
    this.lastActiveMatchId = null;
    this.lastActiveClockTime = 0;
    this.notifiedPostGameMatchIds = new Set();
    this.state = this.createEmptyState();
    this.watchdog = null;
  }

  createEmptyState() {
    return {
      connected: false,
      phase: 'WAITING',
      rawGameState: null,
      clockTime: 0,
      gameTime: 0,
      matchId: null,
      daytime: true,
      winTeam: null,
      hero: null,
      player: null,
      items: { slots: [], backpack: [], neutral: null, teleport: null },
      lastUpdated: 0,
    };
  }

  normalizePayload(payload) {
    const map = payload.map || null;
    const hero = payload.hero || null;
    const player = payload.player || null;
    const items = payload.items || null;

    const rawGameState = map?.game_state || null;
    const phase = map ? mapPhase(rawGameState) : 'MENU';

    return {
      connected: true,
      phase,
      rawGameState,
      clockTime: typeof map?.clock_time === 'number' ? map.clock_time : 0,
      gameTime: typeof map?.game_time === 'number' ? map.game_time : 0,
      matchId: map?.matchid ? String(map.matchid) : null,
      daytime: typeof map?.daytime === 'boolean' ? map.daytime : true,
      winTeam: map?.win_team || null,
      hero: hero?.name
        ? {
            rawName: hero.name,
            level: hero.level ?? 1,
            alive: hero.alive ?? true,
            respawnSeconds: hero.respawn_seconds ?? 0,
            health: hero.health ?? 0,
            maxHealth: hero.max_health ?? 0,
            healthPercent: hero.health_percent ?? 100,
            mana: hero.mana ?? 0,
            maxMana: hero.max_mana ?? 0,
            manaPercent: hero.mana_percent ?? 100,
            buybackCost: hero.buyback_cost ?? 0,
            buybackCooldown: hero.buyback_cooldown ?? 0,
            aghanimsScepter: Boolean(hero.aghanims_scepter),
            aghanimsShard: Boolean(hero.aghanims_shard),
          }
        : null,
      player: player
        ? {
            name: player.name || 'Player',
            kills: player.kills ?? 0,
            deaths: player.deaths ?? 0,
            assists: player.assists ?? 0,
            lastHits: player.last_hits ?? 0,
            denies: player.denies ?? 0,
            gpm: player.gpm ?? 0,
            xpm: player.xpm ?? 0,
            gold: player.gold ?? 0,
            goldReliable: player.gold_reliable ?? 0,
            goldUnreliable: player.gold_unreliable ?? 0,
            teamName: player.team_name || null,
          }
        : null,
      items: extractItems(items),
      lastUpdated: Date.now(),
    };
  }

  start() {
    if (this.server) return Promise.resolve();

    const app = express();
    app.use(express.json({ limit: '2mb' }));

    app.get('/health', (_req, res) => {
      res.json({
        ok: true,
        service: 'moody-dota-gsi',
        connected: this.state.connected,
        phase: this.state.phase,
        clockTime: this.state.clockTime,
      });
    });

    app.post('/', (req, res) => {
      const payload = req.body;
      if (!payload || typeof payload !== 'object') {
        return res.status(400).json({ ok: false, error: 'Invalid JSON payload' });
      }

      const prevPhase = this.lastPhase;
      const nextState = this.normalizePayload(payload);
      this.state = nextState;
      this.lastPayloadTime = Date.now();
      this.lastPhase = nextState.phase;

      if (nextState.phase === 'IN_GAME') {
        if (nextState.matchId) this.lastActiveMatchId = nextState.matchId;
        if (nextState.clockTime > this.lastActiveClockTime) {
          this.lastActiveClockTime = nextState.clockTime;
        }
      }

      this.emit('update', this.state);

      // Fire post-game on explicit POST_GAME OR when exiting an active match (>3m) back to MENU
      const finishedMatchId = nextState.matchId || this.lastActiveMatchId;
      const isPostGame = nextState.phase === 'POST_GAME';
      const exitedActiveMatch =
        prevPhase === 'IN_GAME' &&
        nextState.phase === 'MENU' &&
        this.lastActiveClockTime >= 180;

      if (
        (isPostGame || exitedActiveMatch) &&
        (!finishedMatchId || !this.notifiedPostGameMatchIds.has(finishedMatchId))
      ) {
        if (finishedMatchId) {
          this.notifiedPostGameMatchIds.add(finishedMatchId);
        }
        this.lastActiveClockTime = 0;
        this.emit('post-game', { ...this.state, matchId: finishedMatchId });
      }

      return res.status(200).json({ ok: true });
    });

    // Heartbeat timeout watchdog: mark WAITING if no packet for 15s
    this.watchdog = setInterval(() => {
      if (this.state.connected && Date.now() - this.lastPayloadTime > 15000) {
        this.state = this.createEmptyState();
        this.lastPhase = 'WAITING';
        this.emit('update', this.state);
      }
    }, 3000);

    return new Promise((resolve, reject) => {
      this.server = app
        .listen(GSI_PORT, GSI_HOST, () => {
          console.log(`[GSI] Listening on http://${GSI_HOST}:${GSI_PORT}`);
          resolve();
        })
        .on('error', (err) => {
          console.error('[GSI] Server error:', err.message);
          reject(err);
        });
    });
  }

  stop() {
    if (this.watchdog) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
    if (this.server) {
      this.server.close();
      this.server = null;
    }
  }
}

module.exports = {
  GsiServer,
  GSI_HOST,
  GSI_PORT,
};
