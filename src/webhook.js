import crypto from 'node:crypto';
import express from 'express';
import { EmbedBuilder } from 'discord.js';
import { ENV } from './env.js';
import { openai } from './ai.js';
import { storageStatus } from './storage.js';
import { scrub } from './redact.js';

const app = express();
app.use(
  express.json({
    limit: '256kb',
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    }
  })
);

function getWebhookSecret() {
  return (process.env.GITHUB_WEBHOOK_SECRET || '').trim();
}

function verifySignature(req, secret) {
  const sig = req.headers['x-hub-signature-256'];
  if (typeof sig !== 'string' || !req.rawBody) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(req.rawBody).digest('hex');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function isTrustedGitHubCommitUrl(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && u.hostname === 'github.com' && /^\/[^/]+\/[^/]+\/commit\/[0-9a-f]{7,40}$/i.test(u.pathname);
  } catch {
    return false;
  }
}

export function startWebhookServer(discordClient) {
  const healthHandler = (_req, res) => {
    res.status(200).json({
      status: 'ok',
      botReady: Boolean(discordClient?.isReady?.()),
      storage: storageStatus(),
      uptimeSec: Math.floor(process.uptime())
    });
  };
  app.get('/', healthHandler);
  app.get('/health', healthHandler);

  app.post('/github-webhook', async (req, res) => {
    // Fail-closed: tolak semua request jika GITHUB_WEBHOOK_SECRET belum diset (min 16 char).
    const secret = getWebhookSecret();
    if (secret.length < 16) {
      return res.status(503).send('Webhook disabled: GITHUB_WEBHOOK_SECRET not configured');
    }
    if (!verifySignature(req, secret)) {
      return res.status(401).send('Invalid signature');
    }

    const event = req.headers['x-github-event'];
    if (event === 'push') {
      if (!discordClient?.isReady?.()) {
        return res.status(503).send('Bot not ready');
      }
      const payload = req.body;
      const repository = payload.repository?.full_name || 'unknown/repo';
      const commits = Array.isArray(payload.commits) ? payload.commits : [];
      const pusher = payload.pusher?.name || 'unknown';

      if (commits.length === 0) {
        return res.status(200).send('No commits');
      }

      // GitHub memutus delivery setelah 10 detik; fetch patch + review AI bisa lebih lama.
      // Balas 202 dulu, lanjut proses di latar belakang.
      res.status(202).send('Accepted');

      const guild = discordClient.guilds.cache.get(ENV.GUILD_ID) || discordClient.guilds.cache.first();
      if (!guild) return;

      const channel =
        guild.channels.cache.find((c) => c.isTextBased() && c.name.includes('general')) ||
        guild.channels.cache.find((c) => c.isTextBased());

      if (!channel) return;

      let combinedPatch = '';
      for (const commit of commits.slice(0, 3)) {
        if (!isTrustedGitHubCommitUrl(commit?.url)) continue;
        try {
          const patchUrl = `${commit.url}.patch`;
          const patchRes = await fetch(patchUrl, { signal: AbortSignal.timeout(8000) });
          if (patchRes.ok) {
            combinedPatch += (await patchRes.text()).slice(0, 8000) + '\n\n';
          }
        } catch (e) {
          console.error('Failed to fetch patch:', e.message);
        }
      }

      if (combinedPatch.length > 0) {
        try {
          const prompt = `Anda adalah seorang Senior Full-Stack Developer. Tolong berikan Auto Code Review dari perubahan git berikut.
Fokus pada:
1. Potensi bug (memory leak, unhandled promise, dll)
2. Praktik keamanan yang buruk
3. Saran optimasi ringan

Jangan berikan penjelasan yang terlalu panjang, langsung ke intinya dengan poin-poin. Jika kode terlihat aman, katakan saja "✅ Kode terlihat aman dan rapi."

\`\`\`diff
${combinedPatch.slice(0, 15000)}
\`\`\`
`;
          const response = await openai.chat.completions.create({
            model: process.env.WEBHOOK_AI_MODEL || 'gemini-3.8-flash',
            messages: [{ role: 'user', content: prompt }],
            temperature: 0.3
          });

          const aiReview = scrub(response.choices[0].message.content || '');
          const compareUrl = typeof payload.compare === 'string' && payload.compare.startsWith('https://github.com/')
            ? payload.compare
            : null;

          const embed = new EmbedBuilder()
            .setTitle(`🐙 GitHub Push: ${String(repository).slice(0, 200)}`)
            .setDescription(`**Pusher:** ${String(pusher).slice(0, 100)}\n**Commits:** ${commits.length}\n\n**🤖 Auto Code Review:**\n${aiReview.slice(0, 3800)}`)
            .setColor(0x000000);
          if (compareUrl) embed.setURL(compareUrl);

          await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
        } catch (error) {
          console.error('AI Code Review Failed:', scrub(error.message || ''));
        }
      }
      return;
    }

    res.status(200).send('OK');
  });

  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`[Webhook] Server is listening on port ${PORT}`);
  });
}
