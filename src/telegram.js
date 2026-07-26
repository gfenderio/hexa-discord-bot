// Pengirim notifikasi Telegram. Sengaja opsional: kalau env belum diisi, fungsi
// ini diam dan tidak pernah melempar, supaya bot Discord tetap jalan normal.

const API = 'https://api.telegram.org';

function config() {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
  return token && chatId ? { token, chatId } : null;
}

export function telegramEnabled() {
  return config() !== null;
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Kirim pesan ke Telegram. Mengembalikan true kalau terkirim.
 * Format HTML dipakai, jadi teks dinamis harus lewat escapeHtml() dulu.
 */
export async function sendTelegram(html, { timeoutMs = 15000 } = {}) {
  const cfg = config();
  if (!cfg) return false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${API}/bot${cfg.token}/sendMessage`, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: cfg.chatId,
        text: html,
        parse_mode: 'HTML',
        disable_web_page_preview: true
      })
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.ok) {
      // Token tidak pernah ikut dicetak.
      console.error(`[Telegram] Gagal kirim: ${res.status} ${body.description || ''}`.trim());
      return false;
    }
    return true;
  } catch (e) {
    console.error('[Telegram] Gagal kirim:', e.message);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export { escapeHtml };
