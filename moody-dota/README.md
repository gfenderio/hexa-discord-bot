# Moody Dota

Asisten pribadi Dota 2 untuk Windows bertema **Moody Blues** (dark violet/slate), 100% legal & aman dari VAC.

## Keamanan & Anti-VAC
- Hanya menggunakan **Dota 2 Game State Integration (GSI)** resmi dari Valve (`gamestate_integration_moody.cfg`), **OpenDota Public API**, dan **Gemini API**.
- Tidak membaca memori `dota2.exe`, tidak inject DLL, tidak membaca Fog of War, tidak ada auto-click/auto-cast.

## Menjalankan Aplikasi
```bash
npm install
npm run dev
```

## Mengetes Tanpa Membuka Dota 2 (Mock GSI Simulator)
Saat `npm run dev` sedang berjalan, buka terminal kedua lalu jalankan:
```bash
npm run sim:gsi
```

## Global Hotkeys
- `Alt + M`: Toggle **Compact Overlay Mode** (always-on-top, transparan) ↔ **Dashboard Mode**
- `Alt + C`: Toggle **Click-Through** saat Compact Overlay aktif
- `Alt + R`: Catat **Roshan Mati** (hitung Aegis 5 menit + window respawn 8–11 menit)
