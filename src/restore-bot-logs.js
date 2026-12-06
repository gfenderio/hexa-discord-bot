// Script one-off untuk merapikan #bot-logs:
// 1. Kunci permission #bot-logs privat (khusus Owner & Bot)
// 2. Bersihkan chat obrolan lama di #bot-logs
// 3. Posting ulang seluruh riwayat Release Notes (2026-12-06-1 s/d 2026-12-06-10) dalam rich embed
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, GatewayIntentBits } from 'discord.js';
import { ENV } from './env.js';
import { initStorage } from './storage.js';
import { buildChangelogEmbed, ensureOpsChannelPrivate, getOpsChannel } from './ops-log.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PAST_RELEASES = [
  {
    id: '2026-12-06-1..3',
    title: 'Fondasi Heroku Postgres, Reminder + Google Calendar, Olahraga & Media',
    items: [
      'Penyimpanan persisten & long-term memory di **Heroku Postgres** (`remember_fact` / `forget_fact`).',
      'Reminder pribadi persisten + tombol 1-klik **Google Calendar** & pembaca opsional iCal.',
      'Tool real-time **`get_sports_standings`** (EPL, UCL, La Liga, Serie A, Bundesliga, Ligue 1, Liga 1, F1) & **`get_sports_schedule`** (F1, Moto3, Liverpool, Timnas).',
      'Tool **`find_member`** (tag member asli `<@ID>`) & **`search_image`** (foto asli web tanpa duplikat).',
      'Ops Log otomatis (**What\'s New** & alert error), reaksi `⏳` → `✅`, delayed status, dan penghapusan `/record`.'
    ]
  },
  {
    id: '2026-12-06-4..6',
    title: 'Monitor Kuota /keys & Security Hardening Menyeluruh',
    items: [
      'Embed `/keys` rapi menampilkan **kuota harian (RPD)**, progress bar, total token, dan **RPM** persisten di Postgres.',
      '**/github-webhook fail-closed** (HTTP `503` jika secret kosong) + validasi ketat URL `github.com`.',
      'Proteksi **SSRF** di `read_url` & `search_image` (blokir localhost, IP privat, dan metadata internal).',
      'Anti *prompt injection* lintas member (`[Non-Owner]` tagging), blokir `@everyone`/`@here`, dan limit lampiran 8 MB.'
    ]
  },
  {
    id: '2026-12-06-7..10',
    title: 'Akses Member Terbatas, Karakter Moody Blues & Kontrol Server Penuh',
    items: [
      'Member lain boleh memakai `@Moody Blues` (khusus 6 tool publik, **5 req/menit**, *in-flight lock*) dengan tombol persetujuan Owner (**+20 req / 30m**, **Cabut Akses**, **Tolak**).',
      'Karakter **Moody Blues** (tenang, *stoic*, tajam, langsung ke inti tanpa basa-basi).',
      'Tool khusus Owner: `purge_messages`, `rename_channel`, **`rename_channels_bulk`**, `delete_channel`, plus fix `get_server_info` & penghapusan `/standup`.'
    ]
  }
];

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages] });

client.once('ready', async () => {
  try {
    await initStorage();
    const ch = await getOpsChannel(client);
    if (!ch) throw new Error('Channel #bot-logs tidak ditemukan.');

    await ensureOpsChannelPrivate(client);

    const fetched = await ch.messages.fetch({ limit: 100 });
    if (fetched.size > 0 && typeof ch.bulkDelete === 'function') {
      await ch.bulkDelete(fetched, true).catch(() => {});
    }

    const latest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'changelog.json'), 'utf8'));
    for (const rel of [...PAST_RELEASES, latest]) {
      await ch.send({ embeds: [buildChangelogEmbed(rel, client)] });
      console.log(`[RestoreLogs] Posted ${rel.id}`);
    }
    console.log('[RestoreLogs] Selesai memulihkan #bot-logs.');
  } catch (err) {
    console.error('[RestoreLogs] Error:', err);
    process.exitCode = 1;
  } finally {
    client.destroy();
  }
});

client.login(ENV.DISCORD_TOKEN);
