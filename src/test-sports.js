// Script one-off untuk mengirim 1 tes pengingat ke Discord untuk masing-masing
// 4 olahraga (F1, Moto3, Liverpool, Timnas Indonesia) menggunakan data real
// dari API sumber + AI cheer dari src/ai.js.
import { Client, EmbedBuilder, GatewayIntentBits } from 'discord.js';
import { ENV } from './env.js';
import { openai } from './ai.js';

const CHANNEL_ID = '1513124311710302291';
const USER_PING = '<@419213146209779713>';
const TZ = 'Asia/Jakarta';
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports';
const MOTOGP = 'https://api.motogp.pulselive.com/motogp/v1';
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  Accept: 'application/json'
};

function formatWIB(ms) {
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: TZ,
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(new Date(ms)) + ' WIB';
}

async function getJson(url) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fetchSamples() {
  const now = Date.now();
  const year = new Date().getUTCFullYear();
  const samples = [];

  // 1. F1
  try {
    const f1 = await getJson(`${ESPN}/racing/f1/scoreboard?dates=${year}`);
    const races = (f1.events || [])
      .map((ev) => {
        const rc = (ev.competitions || []).find((c) => String(c?.type?.abbreviation || '').toLowerCase() === 'race');
        return rc?.date
          ? { sport: 'F1', event: `F1 ${ev.name}`, time: Date.parse(rc.date), source: ev.links?.[0]?.href }
          : null;
      })
      .filter(Boolean);
    const pick = races.find((r) => r.time >= now - 3600000) || races.at(-1);
    if (pick) samples.push(pick);
  } catch (e) {
    samples.push({ sport: 'F1', event: `Gagal ambil jadwal F1 (${e.message})`, time: now, source: '' });
  }

  // 2. Moto3
  try {
    const mg = await getJson(`${MOTOGP}/events?seasonYear=${year}`);
    const gps = (Array.isArray(mg) ? mg : []).filter((e) => e?.kind === 'GP');
    const gp = gps.find((e) => Date.parse(e.date_end) >= now) || gps.at(-1);
    if (gp) {
      const det = await getJson(`${MOTOGP}/events/${gp.id}`);
      const b = (det.broadcasts || []).find((x) => x?.kind === 'RACE' && /moto\s*3/i.test(x?.category?.name || ''));
      if (b) {
        samples.push({
          sport: 'Moto3',
          event: `Moto3 ${String(det.name || gp.name).trim()}`,
          time: Date.parse(b.date_start),
          source: /^https?:\/\//.test(det.url ?? '') ? det.url : 'https://www.motogp.com/en/calendar'
        });
      }
    }
  } catch (e) {
    samples.push({ sport: 'Moto3', event: `Gagal ambil jadwal Moto3 (${e.message})`, time: now, source: '' });
  }

  // 3. Liverpool & 4. Timnas Indonesia
  for (const [id, sport] of [['364', 'Liverpool'], ['4895', 'Timnas Indonesia']]) {
    try {
      let data = await getJson(`${ESPN}/soccer/all/teams/${id}/schedule?fixture=true`);
      let ev = (data.events || []).find((e) => e?.date);
      let note = '';
      if (!ev) {
        // Jika belum ada jadwal upcoming (mis. di luar FIFA Matchday), ambil pertandingan terakhir sebagai sampel tes.
        data = await getJson(`${ESPN}/soccer/all/teams/${id}/schedule`);
        ev = (data.events || []).filter((e) => e?.date).at(-1);
        note = ' *(belum ada jadwal upcoming, pakai laga terakhir sebagai sampel)*';
      }
      samples.push({
        sport,
        event: (ev?.name || `${sport} match`) + note,
        time: ev?.date ? Date.parse(ev.date) : now,
        source: ev?.links?.[0]?.href || `https://www.espn.com/soccer/team/fixtures/_/id/${id}`
      });
    } catch (e) {
      samples.push({ sport, event: `Gagal ambil jadwal ${sport} (${e.message})`, time: now, source: '' });
    }
  }

  return samples;
}

async function generateCheer(sportName) {
  try {
    const res = await openai.chat.completions.create({
      model: 'gemini-3.5-flash-lite',
      reasoning_effort: 'minimal',
      messages: [{
        role: 'user',
        content: `Buatkan 1 kalimat semangat super heboh dan gaul untuk mendukung ${sportName} yang akan tanding 15 menit lagi! Fokus ke tokoh utama jika ada (misal: Max Verstappen untuk F1, Veda Pratama untuk Moto3, atau secara umum untuk Liverpool/Timnas). Maks 15 kata, gunakan emoji yang relevan, jangan berikan awalan/akhiran tambahan.`
      }],
      temperature: 0.9
    });
    return '\n\n' + res.choices[0].message.content.trim();
  } catch (e) {
    console.warn(`[TestSports] AI cheer fallback (${sportName}):`, e.message);
    return '\n\n🔥 Ayo semangat bertanding!';
  }
}

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once('ready', async () => {
  try {
    const channel = await client.channels.fetch(CHANNEL_ID);
    if (!channel || !('send' in channel)) throw new Error(`Channel ${CHANNEL_ID} tidak ditemukan`);

    const samples = await fetchSamples();
    for (const item of samples) {
      const cheer = await generateCheer(item.sport);
      const embed = new EmbedBuilder()
        .setColor('#ff0000')
        .setTitle(`🧪 [TES] PENGINGAT OLAHRAGA: ${item.sport}`)
        .setDescription(`Halo ${USER_PING}!\n**${item.event}** akan dimulai dalam **15 menit**! Bersiap-siap!${cheer}`)
        .addFields({ name: 'Jadwal Mulai (Sampel API)', value: formatWIB(item.time), inline: true })
        .setTimestamp(item.time);

      if (/^https?:\/\//.test(item.source ?? '')) embed.setURL(item.source);
      await channel.send({ embeds: [embed] });
      console.log(`[TestSports] Sent: ${item.sport} — ${item.event}`);
    }
    console.log(`[TestSports] Done! Sent ${samples.length} test reminders.`);
  } catch (err) {
    console.error('[TestSports] Error:', err);
    process.exitCode = 1;
  } finally {
    client.destroy();
  }
});

client.login(ENV.DISCORD_TOKEN);
