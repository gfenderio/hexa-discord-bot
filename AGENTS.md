# AGENTS.md — Panduan Kerja untuk Agent & Contributor

Aturan wajib setiap kali mengubah kode di repositori `hexa-discord-bot` (**Moody Blues**):

## 1. Wajib Update `changelog.json` (What's New)
Setiap kali menambah fitur, memperbaiki bug, atau mengubah perilaku bot yang akan di-deploy ke Heroku:
1. Perbarui [`changelog.json`](changelog.json) sebelum commit & push:
   - Naikkan `id` secara unik (format disarankan: `YYYY-MM-DD-N`, mis. `2026-12-06-1`).
   - Isi `title` singkat dan daftar `items` (*What's New*) dalam bahasa Indonesia yang jelas.
2. Saat bot menyala di Heroku, `src/ops-log.js` otomatis memeriksa `changelog.json` terhadap `db.lastAnnouncedRelease` di Heroku Postgres. Jika `id` berbeda, bot otomatis memposting pengumuman **🚀 What's New** ke channel ops Discord (`OPS_CHANNEL_ID`, default `1510963420034367650`).

## 2. Jangan Rusak Urutan Boot Heroku
- Express web server (`src/webhook.js`) **wajib** mulai listen `$PORT` **sebelum** `initStorage()` dan `client.login()` agar tidak kena Heroku `R10 Boot timeout` (60 detik).
- Semua rahasia (`DISCORD_TOKEN`, `GEMINI_API_KEYS`, `DATABASE_URL`, `GITHUB_WEBHOOK_SECRET`) harus selalu disensor lewat `scrub()` dari `src/redact.js` sebelum dikirim ke Discord.

## 3. Jika `src/commands.js` Berubah
- Setelah push ke `main` dan deploy Heroku selesai, jalankan sekali `npm run register:commands` di Heroku Console agar daftar slash command di Discord tersinkronisasi.
