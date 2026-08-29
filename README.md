## Hexa Discord Bot (Moody Blues)

Bot Discord internal untuk produktivitas tim & "markas" startup di server Discord. Akses dikunci ke Owner.

### Slash commands
- `/ping` — cek status & latency bot
- `/keys` — status kolam 5 API key Gemini (round-robin & rate limit)
- `/standup post` — isi daily standup via form (modal + embed)
- `/mb01 [model]` — panggil AI Assistant (membuat thread; `lite`/`pro`)
- `/play lagu:"judul atau link"` — putar musik YouTube (panel Hexa Sounddeck)

### Fitur lain
- **AI Assistant (mb01):** chat di dalam thread, mengingat percakapan, bisa kelola server Discord & file via tool. Request AI menembak langsung ke Gemini, dengan 5 API key yang dipakai bergantian (lihat `src/ai.js`). Ketik `stop` untuk menutup sesi. Butuh **Message Content Intent** + `ENABLE_MESSAGE_CONTENT=1` untuk mode chat tanpa command.
- **Musik:** join voice lalu `/play`. Butuh **FFmpeg** (sudah via `ffmpeg-static`).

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

URL app juga jadi endpoint webhook GitHub: `https://<nama-app>.herokuapp.com/github-webhook`.

Catatan: filesystem Heroku sementara, jadi `.data/db.json` hilang tiap dyno restart
(sekitar sekali sehari). Yang ikut hilang: metadata thread mb01 dan watermark
sports-reminder.
