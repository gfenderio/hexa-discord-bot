# Roadmap & Backlog — Moody Blues (`hexa-discord-bot`)

## Sedang Dikerjakan Lokal (Belum di-Push)
- [x] Hapus command `/standup post` dan modal `standup_modal_v1` dari `src/commands.js` & `src/index.js` *(ingat: setelah nanti di-push, jalankan `npm run register:commands` di Heroku Console agar `/standup` hilang dari Discord)*.

---

## Ide Fitur Berikutnya (Prioritas)

1. **Morning Briefing Otomatis (07.30 WIB)**
   - 1 embed ringkas tiap pagi berisi: agenda Google Calendar hari ini (`GOOGLE_CALENDAR_ICAL_URL`), reminder pribadi aktif, dan jadwal olahraga hari ini (F1, Moto3, Liverpool, Timnas).
2. **Tool Pengumuman & Moderasi Cepat (Khusus Owner)**
   - `post_announcement` → kirim embed pengumuman rapi langsung ke `#pengumuman` / `#rules`.
   - `rename_channel`, `delete_channel`, `pin_message` → kontrol penuh channel tanpa perlu buka Settings Discord.
3. **Slash Command `/memory` & `/reminders`**
   - Tampilkan & hapus memori jangka panjang atau reminder pribadi langsung lewat slash command tanpa harus chat AI dulu.
4. **Dropship Command Center** *(lihat `docs/dropship-automation.md`)*
   - Endpoint `POST /dropship-webhook` (Shopify / Midtrans / Make) → notif embed ke `#order-tracking` + simpan omzet & profit di Heroku Postgres + rekap harian.
5. **Pembersihan Workspace Lokal**
   - Hapus file untracked sisa eksperimen lama di laptop (`test_*.js`, `temp-bot/`, `temp-evobot/`, `kick.js`, dll.).
