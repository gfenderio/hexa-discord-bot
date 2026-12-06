# Handover — pindah dari VPS ke Heroku

Catatan buat sesi berikutnya (manusia atau agent). Ditulis 29 Agustus 2026.

## Keadaan sekarang

Bot ini dulu jalan di VPS pakai PM2, berdampingan dengan **n9router**. VPS-nya sudah
mati dan tidak akan dihidupkan lagi. Semuanya sudah dipindah ke **Heroku (plan Basic)**.

Kodenya **sudah selesai dan sudah ke-`main`**. Yang belum: mengisi Config Vars di
Heroku, karena nilainya cuma ada di `.env` laptop rumah.

## Yang harus dikerjakan (satu-satunya sisa)

1. Isi Config Vars di Heroku — Settings → Reveal Config Vars:

   | Var | Wajib? | Isi |
   |---|---|---|
   | `DISCORD_TOKEN` | ya | Token bot |
   | `DISCORD_CLIENT_ID` | ya | Application ID |
   | `GUILD_ID` | ya | ID server Discord |
   | `GEMINI_API_KEYS` | tidak | 5 API key Gemini, **dipisah koma, tanpa spasi** |
   | `ENABLE_MESSAGE_CONTENT` | tidak | `1` kalau mau chat mb01 tanpa slash command |
   | `AI_BASE_URL` | tidak | Cuma diisi kalau mau lewat router sendiri lagi |

   Tiga yang wajib itu bikin `src/env.js` melempar error kalau kosong, dan dyno
   langsung mati dengan **H10**. Itu persis error yang bikin deploy pertama gagal.

   `GEMINI_API_KEYS` kosong tidak mematikan bot — cuma `/mb01`, `/nugas`, dan
   sports-reminder yang gagal saat dipanggil.

2. Daftar ulang slash command, sekali saja, biar `/task` dan `/play` hilang dari Discord:

   ```bash
   heroku run npm run register:commands -a <nama-app>
   ```

3. Cek dyno & bot sudah ready lewat `GET https://<nama-app>.herokuapp.com/health` (harus mengembalikan `{"status":"ok","botReady":true,...}`).

Ada `push-env.sh` di laptop kantor (sengaja tidak di-commit) yang baca `.env` lalu
`heroku config:set` sekali jalan tanpa mencetak nilainya. Kalau butuh, tulis ulang
saja — isinya sepele.

## Yang sudah diubah dan kenapa

**Boot order (`src/index.js`).** Web server sekarang dinyalakan **sebelum**
`client.login`, bukan di dalam `ClientReady`. Dyno web Heroku dibunuh kalau belum
membuka `$PORT` dalam 60 detik (R10 Boot timeout), dan login Discord bisa lebih
lambat dari itu. Jangan dikembalikan ke dalam `ClientReady`.

**`Procfile`.** `web: node src/index.js`. Sengaja `web`, bukan `worker`, supaya
endpoint webhook GitHub (`/github-webhook`) tetap bisa dijangkau dari luar.

**n9router dihapus, diganti `src/ai.js`.** Semua model yang dipakai bot ini Gemini,
jadi routernya dilewati — request menembak langsung ke endpoint Google yang
kompatibel dengan OpenAI SDK. Yang dipertahankan dari n9router:

- 5 key dipakai bergantian (round-robin)
- key yang kena 429 diistirahatkan sesuai durasi yang disarankan API, request
  lompat ke key berikutnya
- nama model bergaya n9router (`gemini/gemini-2.5-pro`) dipangkas otomatis jadi
  `gemini-2.5-pro`, karena Google menolak awalan provider

Tiap client dipasang `maxRetries: 0` — kalau tidak, SDK OpenAI mengulang 3x di key
yang **sama** sebelum rotasi sempat jalan. Jangan dihapus.

**Notion dihapus seluruhnya.** Hilang: `src/notion.js`, scheduler rekap tugas harian,
command `/task` (add & list) beserta tombol "Selesai", dan tool `create_notion_page`
+ `update_notion_task` milik mb01. Paket `@notionhq/client` ikut dicopot.
`/standup post` **tetap ada** — datanya masuk ke db lokal, bukan Notion.

**`/keys`.** Dulu baca `/root/.n9router/db.json` di VPS. Sekarang baca kolam key di
memori lewat `getKeyPoolStatus()` di `src/ai.js`. Nama Stand-nya dipertahankan.

**Workflow deploy VPS dihapus.** `.github/workflows/deploy.yml` cuma akan gagal SSH
tiap push. Masih bisa diambil dari riwayat git kalau suatu saat balik ke VPS.

## Jebakan yang perlu diketahui

**`.data/db.json` hilang tiap dyno restart** (kira-kira sekali sehari) karena
filesystem Heroku sementara. Yang ikut hilang: metadata thread mb01 dan watermark
sports-reminder. Efeknya: thread mb01 lama berhenti dikenali, dan reminder olahraga
bisa terkirim dobel. Belum diperbaiki. Kalau mau dibereskan, `src/storage.js` cuma
baca-tulis satu file JSON kecil — gampang dipindah ke penyimpanan luar, tapi
perhatikan semua pemanggilnya sinkron (11 tempat), jadi pola yang aman: muat sekali
saat boot ke memori, tulis balik di latar belakang.

**Kuota gratis Gemini itu per project Google Cloud, bukan per key.** Kalau 5 key-nya
lahir dari satu project yang sama, rotasi tidak menambah kuota harian — cuma membantu
kalau limitnya per menit.

**Musik (`/play`) dan Telegram sudah dihapus seluruhnya.** Hilang: `src/music/*`,
`src/telegram.js`, dependensi audio/FFmpeg (`@discordjs/voice`, `ffmpeg-static`,
`play-dl`, `youtube-dl-exec`, `ytdl-core-enhanced`, `libsodium-wrappers`, `opusscript`,
`tweetnacl`), serta tool VPS Docker (`read_file`, `write_file`, `run_bash_sandbox`) dan
file legacy (`src/nugas.js`, script tes lama). Slug Heroku jadi jauh lebih ringan.

**Healthcheck & webhook (`src/webhook.js`).** Ditambahkan `GET /` & `GET /health`
untuk mengecek status dyno + kesiapan bot Discord, serta verifikasi opsional
`GITHUB_WEBHOOK_SECRET`.

## Yang belum diuji

Bot belum pernah benar-benar hidup di Heroku — deploy pertama mati di H10 sebelum
sempat login. Yang sudah diuji lokal: urutan boot (port terbuka duluan), `npm run
doctor`, healthcheck `/health`, dan rotasi key lewat server tiruan. Yang belum:
`/mb01`, `/standup`, `/keys`, dan webhook GitHub di lingkungan Heroku sungguhan.
