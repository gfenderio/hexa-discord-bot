## Hexa Discord Bot (Moody Blues)

Bot Discord internal untuk produktivitas tim & "markas" startup di server Discord. Akses dikunci ke Owner.

### Slash commands
- `/ping` — cek status & latency bot
- `/keys` — status kolam 5 API key Gemini (round-robin & rate limit)
- `/standup post` — isi daily standup via form (modal + embed)
- `/mb01 [model]` — panggil AI Assistant (membuat thread; `flash`/`lite`/`pro`)

### Fitur lain
- **AI Assistant (mb01):** bisa dipakai lewat `/mb01` (membuat thread khusus, ketik `stop` untuk menutup) **atau langsung tag `@Moody Blues <pertanyaan>` di channel mana pun**. Mendukung riwayat percakapan, gambar & lampiran teks, serta tool manajemen server Discord, web search, baca URL, transkrip YouTube, dan generate gambar. Request AI menembak langsung ke Gemini dengan rotasi 5 API key (`src/ai.js`). Butuh **Message Content Intent** + `ENABLE_MESSAGE_CONTENT=1`.
- **Sports Reminder:** jadwal F1, Moto3, Liverpool, dan Timnas Indonesia dari API terstruktur gratis (cek harian 00:15 WIB + startup), pengingat H-15 menit ke Discord.
- **GitHub Webhook Auto Code Review:** endpoint `POST /github-webhook` dengan review otomatis oleh Gemini Pro (opsional verifikasi `GITHUB_WEBHOOK_SECRET`), serta healthcheck di `GET /health`.

### Setup lokal
1. Buat `.env` (lihat `.env.example`):

```env
DISCORD_TOKEN=...
DISCORD_CLIENT_ID=...
GUILD_ID=...
ENABLE_MESSAGE_CONTENT=0
GEMINI_API_KEYS=key1,key2,key3,key4,key5
```

2. Install & jalankan:

```bash
npm install
npm run doctor              # cek env
npm run register:commands  # daftar slash command ke guild
npm run dev                # jalankan (watch mode)
```

### Deploy (Heroku)

Bot jalan sebagai dyno **web** (lihat `Procfile`). Dyno web wajib membuka `$PORT`
dalam 60 detik, jadi `src/index.js` menyalakan web server dulu, baru login Discord.

1. Isi Config Vars di Heroku sesuai daftar env di atas.
2. Push ke `main` — kalau auto-deploy dari GitHub aktif, build jalan sendiri.
3. Daftar ulang slash command kalau `src/commands.js` berubah:

```bash
heroku run npm run register:commands -a <nama-app>
```

4. Cek status dyno & koneksi bot di `https://<nama-app>.herokuapp.com/health`.

URL app juga jadi endpoint webhook GitHub: `https://<nama-app>.herokuapp.com/github-webhook`.

Catatan: filesystem Heroku sementara, jadi `.data/db.json` hilang tiap dyno restart
(sekitar sekali sehari). Yang ikut hilang: metadata thread mb01 dan watermark
sports-reminder.
