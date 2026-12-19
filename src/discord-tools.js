import dns from 'node:dns/promises';
import net from 'node:net';
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits
} from 'discord.js';
import * as cheerio from 'cheerio';
import { withDb } from './storage.js';
import { getKeyPoolStatus } from './ai.js';
import { fetchUpcomingSchedule } from './sports-sources.js';
import {
  addPersonalReminder,
  deletePersonalReminder,
  fetchGoogleCalendarEvents,
  listPersonalReminders
} from './reminders.js';

function isPrivateIp(ip) {
  if (!ip) return true;
  // IPv4-mapped IPv6 (::ffff:a.b.c.d atau ::ffff:7f00:1) dicek sebagai IPv4.
  const mapped = /^::ffff:(?:0:)?(.+)$/i.exec(ip);
  if (mapped) {
    const tail = mapped[1];
    if (net.isIPv4(tail)) return isPrivateIp(tail);
    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(tail);
    if (hex) {
      const hi = parseInt(hex[1], 16);
      const lo = parseInt(hex[2], 16);
      return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return true;
  }
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast/reserved
    return false;
  }
  const lower = ip.toLowerCase();
  return (
    lower === '::1' ||
    lower === '::' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe80') ||
    lower.startsWith('64:ff9b:')
  );
}

// Proteksi SSRF: hanya izinkan HTTP/HTTPS ke host publik (tolak localhost/IP privat/metadata).
async function assertSafePublicUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Hanya protokol http/https yang diizinkan.');
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Akses ke host lokal/internal diblokir.');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('Akses ke alamat IP privat/lokal diblokir.');
    return parsed.href;
  }
  const records = await dns.lookup(host, { all: true });
  if (!records.length || records.some((r) => isPrivateIp(r.address))) {
    throw new Error('Host mengarah ke alamat IP privat/internal dan diblokir.');
  }
  return parsed.href;
}

const MAX_REDIRECTS = 4;

// fetch() bawaan otomatis mengikuti redirect TANPA validasi ulang, sehingga URL publik
// bisa me-redirect ke 169.254.169.254/localhost. Di sini tiap hop divalidasi ulang.
async function safeFetch(rawUrl, options = {}) {
  let url = await assertSafePublicUrl(rawUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(url, { ...options, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      await res.body?.cancel().catch(() => {});
      url = await assertSafePublicUrl(new URL(res.headers.get('location'), url).href);
      continue;
    }
    return res;
  }
  throw new Error('Terlalu banyak redirect.');
}

// Baca body dengan batas ukuran agar URL file raksasa tidak membuat dyno kehabisan memori.
async function readBodyCapped(res, maxBytes) {
  const declared = Number(res.headers.get('content-length') || 0);
  if (declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Konten terlalu besar (${Math.round(declared / 1024)} KB).`);
  }
  if (!res.body) return Buffer.alloc(0);
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    total += chunk.length;
    if (total > maxBytes) {
      await res.body.cancel().catch(() => {});
      throw new Error(`Konten melebihi batas ${Math.round(maxBytes / 1024)} KB.`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export const MB01_TOOLS_DECLARATION = [
  {
    type: 'function',
    function: {
      name: 'get_server_info',
      description: 'Ambil info server (nama, roles) dan daftar channel/kategori saat ini agar AI tahu apa yang ada di server sebelum merombak.',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'rename_server',
      description: 'Ubah nama server Discord.',
      parameters: {
        type: 'object',
        properties: {
          newName: { type: 'string', description: 'Nama baru untuk server' }
        },
        required: ['newName'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_category',
      description: 'Buat kategori channel baru.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Nama kategori baru' }
        },
        required: ['name'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_text_channel',
      description: 'Buat text channel baru di bawah kategori tertentu.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Nama channel (huruf kecil, tanpa spasi)' },
          categoryId: { type: 'string', description: 'ID Kategori (opsional)' }
        },
        required: ['name'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'rename_channel',
      description: 'Khusus Owner: ubah nama (dan opsional topic) satu channel teks, voice channel, atau kategori.',
      parameters: {
        type: 'object',
        properties: {
          channelId: { type: 'string', description: 'ID channel atau kategori' },
          newName: { type: 'string', description: 'Nama baru (boleh pakai emoji/logo)' },
          topic: { type: 'string', description: 'Topic/deskripsi channel baru (opsional, khusus text channel)' }
        },
        required: ['channelId', 'newName'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'rename_channels_bulk',
      description: 'Khusus Owner: ubah nama banyak channel dan/atau kategori sekaligus dalam 1 panggilan.',
      parameters: {
        type: 'object',
        properties: {
          updates: {
            type: 'array',
            description: 'Daftar channel/kategori yang akan diubah namanya',
            items: {
              type: 'object',
              properties: {
                channelId: { type: 'string', description: 'ID channel/kategori' },
                newName: { type: 'string', description: 'Nama baru' },
                topic: { type: 'string', description: 'Topic baru (opsional)' },
                parentId: { type: 'string', description: 'ID kategori tujuan untuk memindahkan channel (opsional)' }
              },
              required: ['channelId', 'newName'],
              additionalProperties: false
            }
          }
        },
        required: ['updates'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_channel',
      description: 'Khusus Owner: hapus channel dari server.',
      parameters: {
        type: 'object',
        properties: {
          channelId: { type: 'string', description: 'ID channel yang akan dihapus' }
        },
        required: ['channelId'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'archive_channel',
      description: 'Arsipkan channel lama: sembunyikan dari publik (hanya bisa dilihat role captain/admin kamboja/admin), dan pindahkan ke kategori arsip.',
      parameters: {
        type: 'object',
        properties: {
          channelId: { type: 'string', description: 'ID channel yang akan diarsipkan' },
          archiveCategoryId: { type: 'string', description: 'ID kategori arsip tempat channel ini akan dipindah (opsional)' }
        },
        required: ['channelId'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_role',
      description: 'Buat role (peran) baru di server dengan nama dan warna tertentu.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Nama role baru' },
          color: { type: 'string', description: 'Kode warna HEX (misal: "#FF0000" atau "0xFF0000", opsional)' }
        },
        required: ['name'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'rename_role',
      description: 'Ubah nama role (peran) yang sudah ada di server.',
      parameters: {
        type: 'object',
        properties: {
          roleId: { type: 'string', description: 'ID role yang akan diubah namanya' },
          newName: { type: 'string', description: 'Nama baru untuk role tersebut' }
        },
        required: ['roleId', 'newName'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_role',
      description: 'Hapus role (peran) yang tidak terpakai dari server.',
      parameters: {
        type: 'object',
        properties: {
          roleId: { type: 'string', description: 'ID role yang akan dihapus' }
        },
        required: ['roleId'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'set_roles_hoist',
      description:
        'Khusus Owner: aktifkan/nonaktifkan "Display role members separately from online members" (hoist) untuk semua role atau role tertentu di server agar member tampil di bawah role masing-masing, bukan di Online.',
      parameters: {
        type: 'object',
        properties: {
          hoist: {
            type: 'boolean',
            description: 'true agar member tampil terpisah di bawah role-nya, false untuk mematikan hoist.'
          },
          roleNames: {
            type: 'array',
            items: { type: 'string' },
            description: 'Opsional: daftar nama/potongan nama role tertentu. Kosongkan untuk menerapkan ke semua role non-managed (kecuali @everyone).'
          }
        },
        required: ['hoist'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'set_channel_permission',
      description:
        'Khusus Owner: atur permission overwrite (allow/deny/clear) pada satu channel spesifik untuk @everyone atau role tertentu (mis. menjadikan #omerta atau #dispatches read-only).',
      parameters: {
        type: 'object',
        properties: {
          channelId: {
            type: 'string',
            description: 'ID channel (atau nama/potongan nama channel, mis. "omerta" atau "dispatches").'
          },
          targetRole: {
            type: 'string',
            description: '"@everyone", ID role, atau nama/potongan nama role (mis. "Caporegime").'
          },
          allow: {
            type: 'array',
            items: { type: 'string' },
            description: 'Daftar nama permission Discord untuk di-allow, mis. ["ViewChannel", "ReadMessageHistory"].'
          },
          deny: {
            type: 'array',
            items: { type: 'string' },
            description: 'Daftar nama permission Discord untuk di-deny, mis. ["SendMessages", "CreatePublicThreads", "CreatePrivateThreads", "SendMessagesInThreads"].'
          },
          clear: {
            type: 'array',
            items: { type: 'string' },
            description: 'Opsional: daftar nama permission untuk di-reset ke netral (inherit).'
          }
        },
        required: ['channelId', 'targetRole'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'set_category_access',
      description:
        'Khusus Owner: atur akses satu atau beberapa kategori Discord (beserta seluruh channel di dalamnya, kecuali bot-logs) agar hanya bisa dilihat & diakses oleh role tertentu ke atas (deny @everyone ViewChannel, allow minRole dan semua role di atasnya).',
      parameters: {
        type: 'object',
        properties: {
          categoryNames: {
            type: 'array',
            items: { type: 'string' },
            description: 'Daftar nama atau sebagian nama kategori, mis. ["DROPSHIP", "STUDY", "BOT DUMP"].'
          },
          minRoleName: {
            type: 'string',
            description: 'Nama role minimum yang diizinkan beserta semua role di atasnya, mis. "Caporegime".'
          }
        },
        required: ['categoryNames', 'minRoleName'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'purge_messages',
      description: 'Khusus Owner: hapus pesan/chat di channel saat ini (maks 100 pesan). Secara default melindungi pesan embed (seperti What\'s New/pengumuman) dan pesan yang di-pin agar tidak terhapus tidak sengaja.',
      parameters: {
        type: 'object',
        properties: {
          count: { type: 'number', description: 'Jumlah pesan yang diperiksa untuk dihapus (1-100, default 50)' },
          keepEmbeds: { type: 'boolean', description: 'Pertahankan pesan yang berisi embed (default: true). Set false HANYA jika Owner eksplisit meminta menghapus embed juga.' },
          keepPinned: { type: 'boolean', description: 'Pertahankan pesan yang di-pin (default: true).' }
        },
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_api_pool_status',
      description: 'Dapatkan status kolam API key Gemini (aktif, rate-limited, jumlah sukses/gagal).',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'generate_image',
      description: 'Generate gambar AI baru dari nol (ilustrasi/seni/imajinasi) berdasarkan prompt bahasa Inggris. Untuk foto benda/produk/kendaraan nyata, pakai search_image.',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'Deskripsi gambar yang ingin digenerate dalam bahasa Inggris' }
        },
        required: ['prompt'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_image',
      description: 'Cari dan kirimkan foto/gambar asli dari web langsung ke chat Discord. Gunakan ini saat user meminta gambar benda nyata, kendaraan, produk, tokoh, tempat, atau meme.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Kata kunci gambar yang dicari (misal: "Italjet Dragster motorcycle")' }
        },
        required: ['query'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'find_member',
      description: 'Cari anggota server Discord berdasarkan nama/nickname/username untuk mendapatkan mention resmi (<@USER_ID>) agar notifikasi benar-benar masuk.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Nama, nickname, atau username member yang dicari (misal: "galang")' }
        },
        required: ['query'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_9router_models',
      description: 'Dapatkan daftar model AI Gemini yang tersedia untuk thread ini.',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'set_9router_model',
      description: 'Ubah model AI Gemini yang aktif untuk thread percakapan ini.',
      parameters: {
        type: 'object',
        properties: {
          model_name: { type: 'string', description: 'Nama model (misal: gemini-3.8-flash atau gemini-3.5-flash-lite)' }
        },
        required: ['model_name'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_web',
      description: 'Lakukan pencarian Google/Web untuk mendapatkan informasi real-time.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Kata kunci pencarian' }
        },
        required: ['query'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'read_url',
      description: 'Membaca dan mengekstrak teks utama dari sebuah URL artikel atau dokumentasi.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'URL lengkap (http/https)' }
        },
        required: ['url'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_youtube_transcript',
      description: 'Mengambil transkrip teks/subtitle otomatis dari video YouTube. Gunakan ini untuk merangkum atau menganalisis isi video YouTube.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'URL lengkap video YouTube' }
        },
        required: ['url'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_sports_standings',
      description: 'Ambil full klasemen olahraga real-time dari ESPN API (gratis & akurat). Mendukung: epl, laliga, seriea, bundesliga, ligue1, ucl, liga1, f1.',
      parameters: {
        type: 'object',
        properties: {
          league: {
            type: 'string',
            description: 'Kode liga/olahraga: epl, laliga, seriea, bundesliga, ligue1, ucl, liga1, atau f1'
          }
        },
        required: ['league'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'remember_fact',
      description: 'Simpan fakta, preferensi, atau catatan penting ke memori jangka panjang bot agar diingat lintas channel & setelah restart.',
      parameters: {
        type: 'object',
        properties: {
          fact: { type: 'string', description: 'Fakta singkat dan jelas yang perlu diingat (maks 250 karakter)' },
          category: { type: 'string', description: 'Kategori opsional (misal: preferensi, proyek, pribadi, catatan)' }
        },
        required: ['fact'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'forget_fact',
      description: 'Hapus satu atau lebih catatan dari memori jangka panjang berdasarkan ID atau kata kunci.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'ID memori (misal: "3") atau kata kunci yang cocok dengan isi memori' }
        },
        required: ['query'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_sports_schedule',
      description: 'Ambil jadwal pertandingan/balapan mendatang (WIB) dari ESPN & MotoGP API untuk f1, moto3, liverpool, timnas, atau all.',
      parameters: {
        type: 'object',
        properties: {
          sport: { type: 'string', description: 'Pilihan: f1, moto3, liverpool, timnas, atau all (default: all)' }
        },
        required: ['sport'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'add_reminder',
      description: 'Buat reminder pribadi persisten (tersimpan di Postgres) dan hasilkan tautan 1-klik Google Calendar.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Judul pengingat' },
          time_iso: { type: 'string', description: 'Waktu ISO 8601 lengkap dengan offset WIB (+07:00), contoh: 2026-12-06T20:00:00+07:00' },
          notes: { type: 'string', description: 'Catatan tambahan (opsional)' }
        },
        required: ['title', 'time_iso'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_reminders',
      description: 'Lihat daftar semua reminder pribadi yang aktif.',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_reminder',
      description: 'Hapus reminder pribadi berdasarkan ID atau kata kunci judul.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'ID reminder atau kata kunci judul' }
        },
        required: ['query'],
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_calendar_events',
      description: 'Baca agenda Google Calendar mendatang (jika GOOGLE_CALENDAR_ICAL_URL sudah diset di Heroku).',
      parameters: {
        type: 'object',
        properties: {
          days_ahead: { type: 'number', description: 'Jumlah hari ke depan (1-30, default 7)' }
        },
        additionalProperties: false
      }
    }
  }
];

const MENTION_TOOL_NAMES = new Set([
  'get_server_info',
  'search_web',
  'read_url',
  'get_youtube_transcript',
  'generate_image',
  'search_image',
  'find_member',
  'get_sports_standings',
  'get_sports_schedule',
  'remember_fact',
  'forget_fact',
  'add_reminder',
  'list_reminders',
  'delete_reminder',
  'get_calendar_events'
]);

// Tool read-only/publik yang aman dipakai member non-owner (tidak ada admin server, memori, atau kalender Owner).
const GUEST_TOOL_NAMES = new Set([
  'search_web',
  'read_url',
  'get_youtube_transcript',
  'search_image',
  'get_sports_standings',
  'get_sports_schedule'
]);

export const MENTION_TOOLS_DECLARATION = MB01_TOOLS_DECLARATION.filter((t) =>
  MENTION_TOOL_NAMES.has(t.function.name)
);

export const GUEST_TOOLS_DECLARATION = MB01_TOOLS_DECLARATION.filter((t) =>
  GUEST_TOOL_NAMES.has(t.function.name)
);

export async function executeMB01Tool(name, args, { guild, thread, isOwner = false }) {
  // Hard allowlist gate (defense-in-depth): non-Owner can NEVER execute any tool outside GUEST_TOOL_NAMES,
  // even via prompt injection or LLM tool-call hallucination.
  if (!isOwner && !GUEST_TOOL_NAMES.has(name)) {
    return { error: 'Akses ditolak: tool ini khusus Owner.' };
  }

  try {
    switch (name) {
      case 'get_server_info': {
        const channels = await guild.channels.fetch();
        const roles = await guild.roles.fetch();

        const validChannels = [...channels.values()].filter(Boolean);
        const catNames = new Map(
          validChannels
            .filter((c) => c.type === ChannelType.GuildCategory)
            .map((c) => [c.id, c.name])
        );

        const channelList = validChannels.map((c) => ({
          id: c.id,
          name: c.name,
          type:
            c.type === ChannelType.GuildCategory
              ? 'category'
              : c.type === ChannelType.GuildVoice
                ? 'voice'
                : 'text',
          parentId: c.parentId || null,
          parentName: c.parentId ? catNames.get(c.parentId) || null : null
        }));

        const roleList = [...roles.values()]
          .filter(Boolean)
          .sort((a, b) => b.position - a.position)
          .map((r) => ({
            id: r.id,
            name: r.name,
            position: r.position,
            hoist: Boolean(r.hoist),
            color: r.hexColor,
            members: r.members?.size ?? 0
          }));

        return {
          serverName: guild.name,
          channels: channelList,
          roles: roleList
        };
      }

      case 'rename_server': {
        await guild.setName(args.newName);
        return { success: true, message: `Server name changed to ${args.newName}` };
      }

      case 'create_category': {
        const cat = await guild.channels.create({
          name: args.name,
          type: ChannelType.GuildCategory
        });
        return { success: true, categoryId: cat.id, name: cat.name };
      }

      case 'create_text_channel': {
        if (!isOwner) return { error: 'Akses ditolak: khusus Owner.' };
        const chan = await guild.channels.create({
          name: args.name,
          type: ChannelType.GuildText,
          parent: args.categoryId || undefined
        });
        return { success: true, channelId: chan.id, name: chan.name };
      }

      case 'rename_channel': {
        if (!isOwner) return { error: 'Akses ditolak: khusus Owner.' };
        const ch = await guild.channels.fetch(args.channelId);
        if (!ch) throw new Error('Channel tidak ditemukan.');
        const oldName = ch.name;
        const patch = { name: args.newName };
        if (typeof args.topic === 'string' && ch.type === ChannelType.GuildText) {
          patch.topic = args.topic;
        }
        await ch.edit(patch);
        return { success: true, channelId: ch.id, oldName, newName: ch.name };
      }

      case 'rename_channels_bulk': {
        if (!isOwner) return { error: 'Akses ditolak: khusus Owner.' };
        const updates = Array.isArray(args.updates) ? args.updates.slice(0, 30) : [];
        const results = [];
        for (const item of updates) {
          try {
            const ch = await guild.channels.fetch(item.channelId);
            if (!ch) {
              results.push({ channelId: item.channelId, error: 'not found' });
              continue;
            }
            const oldName = ch.name;
            const patch = { name: item.newName };
            if (typeof item.topic === 'string' && ch.type === ChannelType.GuildText) {
              patch.topic = item.topic;
            }
            if (typeof item.parentId === 'string' && item.parentId.trim() && ch.type !== ChannelType.GuildCategory) {
              patch.parent = item.parentId.trim();
            }
            await ch.edit(patch);
            results.push({ channelId: ch.id, oldName, newName: ch.name, ok: true });
          } catch (e) {
            results.push({ channelId: item.channelId, error: e.message });
          }
        }
        const okCount = results.filter((r) => r.ok).length;
        return { success: okCount > 0, updated: okCount, total: updates.length, results };
      }

      case 'delete_channel': {
        if (!isOwner) return { error: 'Akses ditolak: khusus Owner.' };
        const ch = await guild.channels.fetch(args.channelId);
        if (!ch) throw new Error('Channel tidak ditemukan.');
        const name = ch.name;
        await ch.delete('Deleted by Owner via Moody Blues');
        return { success: true, message: `Channel ${name} dihapus.` };
      }

      case 'archive_channel': {
        const channelToArchive = await guild.channels.fetch(args.channelId);
        if (!channelToArchive) throw new Error('Channel not found');

        const roles = await guild.roles.fetch();
        const allowedRoleIds = [];
        for (const role of roles.values()) {
          const rName = role.name.toLowerCase();
          if (rName.includes('captain') || rName.includes('admin kamboja')) {
            allowedRoleIds.push(role.id);
          }
        }

        const permissionOverwrites = [
          {
            id: guild.roles.everyone.id,
            deny: [PermissionFlagsBits.ViewChannel],
          }
        ];

        for (const rId of allowedRoleIds) {
          permissionOverwrites.push({
            id: rId,
            allow: [PermissionFlagsBits.ViewChannel]
          });
        }

        await channelToArchive.edit({
          parent: args.archiveCategoryId || undefined,
          permissionOverwrites,
          reason: 'Archived by MB01 Stand'
        });

        return { success: true, message: `Channel ${channelToArchive.name} archived.` };
      }

      case 'create_role': {
        const newRole = await guild.roles.create({
          name: args.name,
          color: args.color || undefined,
          reason: 'Created by MB01 AI'
        });
        return { success: true, roleId: newRole.id, name: newRole.name };
      }

      case 'rename_role': {
        const role = await guild.roles.fetch(args.roleId);
        if (!role) throw new Error('Role not found');
        const oldName = role.name;
        await role.setName(args.newName);
        return { success: true, roleId: role.id, oldName, newName: args.newName };
      }

      case 'delete_role': {
        const role = await guild.roles.fetch(args.roleId);
        if (!role) throw new Error('Role not found');
        const roleName = role.name;
        await role.delete('Deleted by MB01 AI');
        return { success: true, message: `Role ${roleName} deleted.` };
      }

      case 'set_roles_hoist': {
        const roles = await guild.roles.fetch();
        const queries = Array.isArray(args.roleNames)
          ? args.roleNames.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
          : [];
        const targetHoist = Boolean(args.hoist);
        const candidates = [...roles.values()]
          .filter((r) => r && r.id !== guild.id && !r.managed)
          .filter((r) => queries.length === 0 || queries.some((q) => r.name.toLowerCase().includes(q)))
          .sort((a, b) => b.position - a.position);

        const updated = [];
        const skipped = [];
        const failed = [];
        for (const r of candidates) {
          if (r.hoist === targetHoist) {
            skipped.push(r.name);
            continue;
          }
          try {
            await r.setHoist(targetHoist, 'Updated role hoist by Owner via Moody Blues');
            updated.push(r.name);
          } catch (err) {
            failed.push(`${r.name}: ${err.message}`);
          }
        }

        return {
          success: updated.length > 0 || (failed.length === 0 && skipped.length > 0),
          hoist: targetHoist,
          updated,
          skipped,
          failed
        };
      }

      case 'set_channel_permission': {
        const channels = await guild.channels.fetch();
        const chQuery = String(args.channelId || '').trim();
        let ch = channels.get(chQuery) || null;
        if (!ch && chQuery) {
          const qLower = chQuery.toLowerCase();
          ch = [...channels.values()].find((c) => c && c.name.toLowerCase().includes(qLower)) || null;
        }
        if (!ch) return { error: `Channel "${chQuery}" tidak ditemukan.` };
        if (!ch.permissionOverwrites) return { error: `Channel "${ch.name}" tidak mendukung permission overwrites.` };

        const roles = await guild.roles.fetch();
        const roleQuery = String(args.targetRole || '').trim();
        const rLower = roleQuery.toLowerCase();
        let role = null;
        if (rLower === '@everyone' || rLower === 'everyone') {
          role = guild.roles.everyone;
        } else {
          role =
            roles.get(roleQuery) ||
            [...roles.values()].find((r) => r && r.name.toLowerCase().includes(rLower)) ||
            null;
        }
        if (!role) return { error: `Role "${roleQuery}" tidak ditemukan.` };

        const overwrite = {};
        const invalid = [];
        const addPerms = (list, value) => {
          if (!Array.isArray(list)) return;
          for (const raw of list) {
            const key = String(raw || '').trim();
            if (!key) continue;
            if (Object.prototype.hasOwnProperty.call(PermissionFlagsBits, key)) {
              overwrite[key] = value;
            } else {
              invalid.push(key);
            }
          }
        };

        addPerms(args.allow, true);
        addPerms(args.deny, false);
        addPerms(args.clear, null);

        if (Object.keys(overwrite).length === 0) {
          return {
            error: 'Tidak ada nama permission Discord yang valid untuk diterapkan.',
            invalid
          };
        }

        await ch.permissionOverwrites.edit(role, overwrite, {
          reason: 'Updated channel permissions by Owner via Moody Blues'
        });

        return {
          success: true,
          channelId: ch.id,
          channel: ch.name,
          role: role.name,
          applied: overwrite,
          ...(invalid.length > 0 ? { ignoredInvalid: invalid } : {})
        };
      }

      case 'set_category_access': {
        const channels = await guild.channels.fetch();
        const roles = await guild.roles.fetch();
        const minRoleQuery = String(args.minRoleName || '').trim().toLowerCase();
        const minRole = [...roles.values()]
          .filter(Boolean)
          .find((r) => r.name.toLowerCase().includes(minRoleQuery));
        if (!minRole) {
          return { error: `Role "${args.minRoleName}" tidak ditemukan.` };
        }

        const allowedRoles = [...roles.values()]
          .filter((r) => r && r.id !== guild.id && r.position >= minRole.position)
          .sort((a, b) => b.position - a.position);

        const catQueries = Array.isArray(args.categoryNames)
          ? args.categoryNames.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
          : [];
        if (catQueries.length === 0) {
          return { error: 'categoryNames wajib diisi minimal 1 nama kategori.' };
        }

        const validChannels = [...channels.values()].filter(Boolean);
        const matchedCats = validChannels.filter(
          (c) =>
            c.type === ChannelType.GuildCategory &&
            catQueries.some((q) => c.name.toLowerCase().includes(q))
        );
        if (matchedCats.length === 0) {
          return { error: 'Tidak ada kategori yang cocok dengan categoryNames.' };
        }

        const opsChannelId = (process.env.OPS_CHANNEL_ID || '1510963420034367650').trim();
        const catIds = new Set(matchedCats.map((c) => c.id));
        const childChans = validChannels.filter(
          (c) =>
            catIds.has(c.parentId) &&
            c.id !== opsChannelId &&
            !/bot-logs/i.test(c.name)
        );

        const updated = [];
        const failed = [];
        for (const ch of [...matchedCats, ...childChans]) {
          try {
            await ch.permissionOverwrites.edit(guild.roles.everyone, {
              ViewChannel: false
            });
            for (const r of allowedRoles) {
              await ch.permissionOverwrites.edit(r, {
                ViewChannel: true,
                SendMessages: true,
                ReadMessageHistory: true
              });
            }
            updated.push(ch.name);
          } catch (err) {
            failed.push(`${ch.name}: ${err.message}`);
          }
        }

        return {
          success: true,
          minRole: minRole.name,
          allowedRoles: allowedRoles.map((r) => r.name),
          updatedCount: updated.length,
          updated,
          failed
        };
      }

      case 'purge_messages': {
        if (!isOwner) return { error: 'Akses ditolak: hanya Owner yang dapat menghapus pesan.' };
        if (!thread || !('messages' in thread)) return { error: 'Channel tidak mendukung penghapusan pesan.' };
        const limit = Math.min(100, Math.max(1, Number(args.count) || 50));
        const keepEmbeds = args.keepEmbeds !== false; // default: lindungi embed (What's New, dll)
        const keepPinned = args.keepPinned !== false; // default: lindungi pesan pinned

        const fetched = await thread.messages.fetch({ limit });
        if (fetched.size === 0) return { success: true, deleted: 0, skipped: 0, message: 'Channel sudah kosong.' };

        const deletable = fetched.filter((m) => {
          if (keepPinned && m.pinned) return false;
          if (keepEmbeds && m.embeds && m.embeds.length > 0) return false;
          return true;
        });
        const skipped = fetched.size - deletable.size;

        if (deletable.size === 0) {
          return {
            success: true,
            deleted: 0,
            skipped,
            message: `Tidak ada pesan yang dihapus (${skipped} pesan embed/pinned dilindungi).`
          };
        }

        const twoWeeksAgo = Date.now() - 14 * 24 * 60 * 60 * 1000;
        const recent = deletable.filter((m) => m.createdTimestamp > twoWeeksAgo);
        const older = deletable.filter((m) => m.createdTimestamp <= twoWeeksAgo);

        let deletedCount = 0;
        if (recent.size > 0 && typeof thread.bulkDelete === 'function') {
          const res = await thread.bulkDelete(recent, true);
          deletedCount += res.size;
        }
        // Pesan lebih dari 14 hari dihapus satu per satu (batas Discord API)
        for (const msg of older.values()) {
          try {
            await msg.delete();
            deletedCount += 1;
          } catch { /* abaikan pesan yang gagal dihapus */ }
        }
        return {
          success: true,
          deleted: deletedCount,
          skipped,
          message: `${deletedCount} pesan dihapus (${skipped} pesan embed/pinned dipertahankan).`
        };
      }

      case 'get_api_pool_status': {
        return getKeyPoolStatus();
      }
      case 'generate_image': {
        const safePrompt = encodeURIComponent(args.prompt);
        const seed = Math.floor(Math.random() * 1000000);
        
        if (thread) {
          try {
            const modelsToTry = ['flux', 'flux-realism', 'turbo', 'dall-e-3'];
            let res = null;
            let finalImageUrl = '';

            for (const model of modelsToTry) {
              finalImageUrl = `https://image.pollinations.ai/prompt/${safePrompt}?seed=${seed}&nologo=true&model=${model}`;
              res = await fetch(finalImageUrl, { signal: AbortSignal.timeout(12000) });
              if (res.ok) break;
            }

            if (!res || !res.ok) {
              const errText = res ? await res.text() : 'No response';
              throw new Error(`Pollinations API Error: Semua model sibuk. Response: ${errText}`);
            }
            
            const arrayBuffer = await res.arrayBuffer();
            const buffer = Buffer.from(arrayBuffer);

            const attachment = new AttachmentBuilder(buffer, { name: 'generated.jpg' });
            
            const embed = new EmbedBuilder()
              .setTitle('🎨 Hasil Generate Gambar')
              .setImage('attachment://generated.jpg')
              .setFooter({ text: `Prompt: ${args.prompt}` })
              .setColor(0x5865F2);
            
            const row = new ActionRowBuilder().addComponents(
              new ButtonBuilder()
                .setCustomId(`regen_img:${Buffer.from(args.prompt.slice(0, 50)).toString('base64')}`)
                .setLabel('🔄 Buat Ulang')
                .setStyle(ButtonStyle.Primary)
            );
            await thread.send({ embeds: [embed], files: [attachment], components: [row] });
          } catch (e) {
            console.error('Failed to send image embed:', e);
            return { error: `Gagal men-download gambar dari server: ${e.message}` };
          }
        }
        
        return { success: true, message: "Gambar berhasil digenerate dan diunggah ke chat." };
      }
      
      case 'search_image': {
        const query = String(args.query || '').trim();
        if (!query) return { error: 'Query gambar kosong.' };
        const headers = {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
        };
        try {
          const searchRes = await fetch(
            `https://www.bing.com/images/search?q=${encodeURIComponent(query)}&form=HDRSC2`,
            { headers, signal: AbortSignal.timeout(8000) }
          );
          if (!searchRes.ok) throw new Error(`Bing HTTP ${searchRes.status}`);
          const html = await searchRes.text();
          const rawUrls = [...html.matchAll(/murl&quot;:&quot;(https?:\/\/[^&]+)/g)].map((m) => m[1]);
          if (rawUrls.length === 0) return { error: `Tidak ditemukan gambar untuk "${query}".` };

          // Utamakan URL gambar langsung (bukan proxy /_next/image)
          const sortedUrls = [
            ...rawUrls.filter((u) => !u.includes('/_next/image')),
            ...rawUrls.filter((u) => u.includes('/_next/image'))
          ].slice(0, 6);

          let chosenUrl = null;
          let buffer = null;
          let ext = 'jpg';

          for (const imgUrl of sortedUrls) {
            try {
              const r = await safeFetch(imgUrl, { headers, signal: AbortSignal.timeout(6000) });
              const ct = (r.headers.get('content-type') || '').toLowerCase();
              if (!r.ok || !ct.startsWith('image/')) {
                await r.body?.cancel().catch(() => {});
                continue;
              }
              const ab = await readBodyCapped(r, 8 * 1024 * 1024);
              if (ab.byteLength < 2048) continue;
              buffer = ab;
              chosenUrl = imgUrl;
              if (ct.includes('png')) ext = 'png';
              else if (ct.includes('webp')) ext = 'webp';
              else if (ct.includes('gif')) ext = 'gif';
              break;
            } catch { /* coba kandidat berikutnya */ }
          }

          if (thread) {
            if (buffer) {
              const filename = `image.${ext}`;
              const attachment = new AttachmentBuilder(buffer, { name: filename });
              const embed = new EmbedBuilder()
                .setTitle(`🖼️ ${query.slice(0, 200)}`)
                .setImage(`attachment://${filename}`)
                .setColor(0x5865F2);
              await thread.send({ embeds: [embed], files: [attachment] });
            } else {
              const fallbackUrl = sortedUrls[0];
              const embed = new EmbedBuilder()
                .setTitle(`🖼️ ${query.slice(0, 200)}`)
                .setImage(fallbackUrl)
                .setColor(0x5865F2);
              await thread.send({ embeds: [embed] });
              chosenUrl = fallbackUrl;
            }
          }

          return {
            success: true,
            query,
            message: 'Gambar sudah langsung dikirim ke chat. JANGAN tulis ulang URL atau markdown gambar ![...](...) di balasanmu; cukup beri caption/komentar singkat.'
          };
        } catch (e) {
          return { error: `Gagal mencari gambar: ${e.message}` };
        }
      }

      case 'find_member': {
        if (!guild) return { error: 'Tool ini hanya bisa dipakai di dalam server Discord.' };
        const q = String(args.query || '').trim();
        if (!q) return { error: 'Nama member tidak boleh kosong.' };
        const found = new Map();

        try {
          const searched = await guild.members.search({ query: q, limit: 10 });
          for (const m of searched.values()) {
            found.set(m.id, {
              id: m.id,
              username: m.user.username,
              displayName: m.displayName,
              mention: `<@${m.id}>`,
              bot: m.user.bot
            });
          }
        } catch (e) {
          console.warn('[find_member] REST search fallback ke cache:', e.message);
        }

        if (found.size === 0) {
          const ql = q.toLowerCase();
          for (const m of guild.members.cache.values()) {
            const hay = `${m.displayName} ${m.user.username} ${m.user.globalName || ''}`.toLowerCase();
            if (hay.includes(ql)) {
              found.set(m.id, {
                id: m.id,
                username: m.user.username,
                displayName: m.displayName,
                mention: `<@${m.id}>`,
                bot: m.user.bot
              });
            }
          }
        }

        const list = [...found.values()].filter((m) => !m.bot);
        if (list.length === 0) {
          return { success: false, message: `Tidak ditemukan member dengan nama "${q}".` };
        }
        return { success: true, members: list };
      }

      case 'get_youtube_transcript': {
        try {
          const { YoutubeTranscript } = await import('youtube-transcript');
          const transcript = await YoutubeTranscript.fetchTranscript(args.url);
          // Gabungkan semua teks menjadi satu paragraf panjang
          const text = transcript.map(t => t.text).join(' ');
          return text;
        } catch (e) {
          return `ERROR: Gagal mengambil transkrip YouTube: ${e.message}`;
        }
      }

      case 'get_9router_models': {
        try {
          // Daftar model Gemini API aktif (free tier & paid tier).
          return {
            models: [
              'gemini-3.8-flash',
              'gemini-3.5-flash-lite',
              'gemini-3.6-flash',
              'gemini-3.1-pro-preview',
              'gemini-4-argon'
            ],
            note: 'Free tier: gemini-3.8-flash, gemini-3.5-flash-lite, gemini-3.6-flash. Paid tier: gemini-3.1-pro-preview, gemini-4-argon.',
            message: 'Gunakan set_9router_model dengan salah satu nama model di atas.'
          };
        } catch (e) {
          return { error: e.message };
        }
      }
      
      case 'set_9router_model': {
        if (!thread) {
          return { error: 'Tool ini hanya dapat dijalankan di dalam thread AI (mb01).' };
        }
        const ALLOWED_MODELS = new Set([
          'lite', 'flash', 'pro', 'argon',
          'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.1-pro-preview', 'gemini-4-argon'
        ]);
        const modelName = String(args.model_name || '').trim();
        if (!ALLOWED_MODELS.has(modelName)) {
          return { error: `Model "${modelName}" tidak dikenal. Pilihan: ${[...ALLOWED_MODELS].join(', ')}.` };
        }
        args.model_name = modelName;
        let updated = false;
        withDb((db) => {
          if (db.mb01Threads && db.mb01Threads[thread.id]) {
            db.mb01Threads[thread.id].model = args.model_name;
            updated = true;
          }
          return db;
        });
        if (updated) {
          return { success: true, message: `Model untuk thread ini berhasil diubah menjadi ${args.model_name}.` };
        } else {
          return { error: 'Gagal mengubah model. Thread ini mungkin tidak tercatat dalam database.' };
        }
      }
      
      case 'search_web': {
        const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' };
        const results = [];

        // 1) Bing RSS: cepat, ringan, dan jauh lebih jarang kena CAPTCHA dari IP datacenter Heroku.
        try {
          const bingRes = await fetch(
            `https://www.bing.com/search?format=rss&q=${encodeURIComponent(args.query)}`,
            { headers, signal: AbortSignal.timeout(8000) }
          );
          if (bingRes.ok) {
            const xml = await bingRes.text();
            const $ = cheerio.load(xml, { xmlMode: true });
            $('item').each((i, el) => {
              if (i >= 5) return;
              const title = $(el).find('title').text().trim();
              const url = $(el).find('link').text().trim();
              const snippet = $(el).find('description').text().trim();
              if (title && snippet) results.push({ title, url, snippet });
            });
          }
        } catch (e) {
          console.warn('[search_web] Bing RSS fallback:', e.message);
        }

        // 2) Fallback ke DuckDuckGo HTML jika Bing kosong.
        if (results.length === 0) {
          try {
            const res = await fetch(
              `https://html.duckduckgo.com/html/?q=${encodeURIComponent(args.query)}`,
              { headers, signal: AbortSignal.timeout(8000) }
            );
            if (!res.ok) throw new Error(`Status ${res.status}`);
            const html = await res.text();
            const $ = cheerio.load(html);
            $('.result').each((i, el) => {
              if (i >= 5) return;
              const title = $(el).find('.result__title').text().trim();
              const url = $(el).find('.result__url').attr('href');
              let actualUrl = url;
              if (url && url.startsWith('//duckduckgo.com/l/?uddg=')) {
                actualUrl = decodeURIComponent(url.split('uddg=')[1].split('&')[0]);
              }
              const snippet = $(el).find('.result__snippet').text().trim();
              if (title && snippet) results.push({ title, url: actualUrl, snippet });
            });
          } catch (e) {
            return { error: e.message };
          }
        }

        return { success: true, results: results.length ? results : 'Tidak ada hasil.' };
      }

      case 'read_url': {
        try {
          const res = await safeFetch(String(args.url || ''), {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
            signal: AbortSignal.timeout(8000)
          });
          if (!res.ok) {
            await res.body?.cancel().catch(() => {});
            throw new Error(`Status ${res.status}`);
          }
          const ct = (res.headers.get('content-type') || '').toLowerCase();
          if (ct && !/text\/|html|xml|json/.test(ct)) {
            await res.body?.cancel().catch(() => {});
            throw new Error(`Tipe konten tidak didukung: ${ct.split(';')[0]}`);
          }
          const html = (await readBodyCapped(res, 3 * 1024 * 1024)).toString('utf8');
          const $ = cheerio.load(html);
          // Remove scripts, styles, navs
          $('script, style, nav, footer, header, aside, noscript, svg').remove();
          const text = $('body').text().replace(/\s+/g, ' ').trim();
          return { success: true, text: text.slice(0, 6000) + (text.length > 6000 ? '...(terpotong)' : '') };
        } catch (e) {
          return { error: e.message };
        }
      }

      case 'get_sports_standings': {
        const LEAGUE_MAP = {
          epl: { path: 'soccer/eng.1/standings', type: 'soccer' },
          'premier league': { path: 'soccer/eng.1/standings', type: 'soccer' },
          laliga: { path: 'soccer/esp.1/standings', type: 'soccer' },
          'la liga': { path: 'soccer/esp.1/standings', type: 'soccer' },
          seriea: { path: 'soccer/ita.1/standings', type: 'soccer' },
          'serie a': { path: 'soccer/ita.1/standings', type: 'soccer' },
          bundesliga: { path: 'soccer/ger.1/standings', type: 'soccer' },
          ligue1: { path: 'soccer/fra.1/standings', type: 'soccer' },
          ucl: { path: 'soccer/uefa.champions/standings', type: 'soccer' },
          'champions league': { path: 'soccer/uefa.champions/standings', type: 'soccer' },
          liga1: { path: 'soccer/idn.1/standings', type: 'soccer' },
          f1: { path: 'racing/f1/standings', type: 'f1' }
        };
        const key = String(args.league || '').toLowerCase().trim();
        const cfg = LEAGUE_MAP[key];
        if (!cfg) {
          return { error: `Liga "${args.league}" tidak dikenal. Pilihan: epl, laliga, seriea, bundesliga, ligue1, ucl, liga1, f1.` };
        }
        try {
          const res = await fetch(`https://site.api.espn.com/apis/v2/sports/${cfg.path}`, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
              Accept: 'application/json'
            },
            signal: AbortSignal.timeout(8000)
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await res.json();
          const group = data?.children?.[0]?.standings;
          const entries = group?.entries ?? [];

          const statVal = (entry, name) =>
            entry?.stats?.find((s) => s.name === name)?.displayValue ?? '';

          if (cfg.type === 'f1') {
            const table = entries.map((e, i) => ({
              pos: Number(statVal(e, 'rank')) || i + 1,
              driver: e?.athlete?.displayName || e?.athlete?.shortName || 'Unknown',
              pts: statVal(e, 'championshipPts')
            }));
            return {
              success: true,
              season: group?.seasonDisplayName || 'F1',
              standings: table
            };
          }

          const table = entries.map((e, i) => ({
            pos: Number(statVal(e, 'rank')) || i + 1,
            team: e?.team?.shortDisplayName || e?.team?.displayName || 'Unknown',
            mp: statVal(e, 'gamesPlayed'),
            w: statVal(e, 'wins'),
            d: statVal(e, 'ties'),
            l: statVal(e, 'losses'),
            gd: statVal(e, 'pointDifferential'),
            pts: statVal(e, 'points')
          }));
          return {
            success: true,
            season: group?.seasonDisplayName || key.toUpperCase(),
            standings: table
          };
        } catch (e) {
          return { error: `Gagal mengambil klasemen ${key}: ${e.message}` };
        }
      }

      case 'remember_fact': {
        const fact = String(args.fact || '').trim().slice(0, 250);
        if (!fact) return { error: 'Fakta tidak boleh kosong.' };
        const category = String(args.category || 'umum').trim().slice(0, 30) || 'umum';
        let saved = null;
        withDb((db) => {
          db.memories ??= [];
          const exists = db.memories.find((m) => m.fact.toLowerCase() === fact.toLowerCase());
          if (exists) {
            saved = exists;
            return db;
          }
          const nextId = db.memories.reduce((max, m) => Math.max(max, Number(m.id) || 0), 0) + 1;
          saved = { id: nextId, fact, category, createdAt: new Date().toISOString() };
          db.memories.push(saved);
          // Batasi 50 memori terbaru agar prompt tetap ringan
          if (db.memories.length > 50) db.memories = db.memories.slice(-50);
          return db;
        });
        return { success: true, memory: saved };
      }

      case 'forget_fact': {
        const q = String(args.query || '').trim().toLowerCase();
        if (!q) return { error: 'Kata kunci atau ID tidak boleh kosong.' };
        let removed = [];
        withDb((db) => {
          const prev = Array.isArray(db.memories) ? db.memories : [];
          const kept = [];
          for (const m of prev) {
            const matchId = String(m.id) === q;
            const matchText = String(m.fact || '').toLowerCase().includes(q);
            if (matchId || matchText) removed.push(m);
            else kept.push(m);
          }
          db.memories = kept;
          return db;
        });
        return removed.length > 0
          ? { success: true, removedCount: removed.length, removed }
          : { success: false, message: `Tidak ada memori yang cocok dengan "${args.query}".` };
      }

      case 'get_sports_schedule': {
        const list = await fetchUpcomingSchedule(args.sport || 'all', 5);
        return {
          success: true,
          sport: args.sport || 'all',
          count: list.length,
          events: list.length > 0 ? list : 'Belum ada jadwal mendatang yang tercatat untuk kategori ini.'
        };
      }

      case 'add_reminder': {
        const ms = Date.parse(args.time_iso);
        if (isNaN(ms)) {
          return { error: 'Format time_iso tidak valid. Gunakan ISO 8601 dengan +07:00, contoh: 2026-12-06T20:00:00+07:00' };
        }
        if (ms < Date.now() - 60_000) {
          return { error: 'Waktu reminder sudah lewat. Gunakan waktu yang akan datang.' };
        }
        const saved = addPersonalReminder({
          title: args.title,
          timeMs: ms,
          notes: args.notes || '',
          channelId: thread?.id
        });
        return { success: true, reminder: saved };
      }

      case 'list_reminders': {
        const list = listPersonalReminders();
        return { success: true, count: list.length, reminders: list };
      }

      case 'delete_reminder': {
        const removed = deletePersonalReminder(args.query);
        return removed.length > 0
          ? { success: true, removedCount: removed.length, removed }
          : { success: false, message: `Tidak ada reminder yang cocok dengan "${args.query}".` };
      }

      case 'get_calendar_events': {
        try {
          return await fetchGoogleCalendarEvents(Number(args.days_ahead) || 7);
        } catch (e) {
          return { error: `Gagal membaca Google Calendar: ${e.message}` };
        }
      }

      default:
        return { error: `Unknown tool: ${name}` };
    }
  } catch (error) {
    return { error: error.message };
  }
}
