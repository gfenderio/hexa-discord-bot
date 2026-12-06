import crypto from 'node:crypto';
import express from 'express';
import { EmbedBuilder } from 'discord.js';
import { openai } from './ai.js';
import { storageStatus } from './storage.js';

const app = express();
app.use(
  express.json({
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    }
  })
);

function verifySignature(req) {
  const secret = (process.env.GITHUB_WEBHOOK_SECRET || '').trim();
  if (!secret) return true;
  const sig = req.headers['x-hub-signature-256'];
  if (typeof sig !== 'string' || !req.rawBody) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(req.rawBody).digest('hex');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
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
    if (!verifySignature(req)) {
      return res.status(401).send('Invalid signature');
    }

    const event = req.headers['x-github-event'];
    if (event === 'push') {
      if (!discordClient?.isReady?.()) {
        return res.status(503).send('Bot not ready');
      }
      const payload = req.body;
      const repository = payload.repository?.full_name || 'unknown/repo';
      const commits = payload.commits || [];
      const pusher = payload.pusher?.name || 'unknown';

      if (commits.length === 0) {
        return res.status(200).send('No commits');
      }

      // Cari channel umum untuk report, misalnya yang id-nya disimpan di DB atau cari channel pertama yang bisa di text
      const guild = discordClient.guilds.cache.first();
      if (!guild) return res.status(200).send('No guild found');
      
      const channel = guild.channels.cache.find(c => c.isTextBased() && c.name.includes('general')) || 
                      guild.channels.cache.find(c => c.isTextBased());
                      
      if (!channel) return res.status(200).send('No channel found');

      let combinedPatch = '';
      for (const commit of commits.slice(0, 3)) { // Max 3 commits for context
        try {
          const patchUrl = `${commit.url}.patch`;
          const patchRes = await fetch(patchUrl);
          if (patchRes.ok) {
            combinedPatch += await patchRes.text() + '\n\n';
          }
        } catch (e) {
          console.error('Failed to fetch patch:', e);
        }
      }

      if (combinedPatch.length > 0) {
        // AI Review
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

          const aiReview = response.choices[0].message.content;

          const embed = new EmbedBuilder()
            .setTitle(`🐙 GitHub Push: ${repository}`)
            .setDescription(`**Pusher:** ${pusher}\n**Commits:** ${commits.length}\n\n**🤖 Auto Code Review:**\n${aiReview.slice(0, 4000)}`)
            .setColor(0x000000)
            .setURL(payload.compare);

          await channel.send({ embeds: [embed] });
        } catch (error) {
          console.error('AI Code Review Failed:', error);
        }
      }
    }
    
    res.status(200).send('OK');
  });

  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`[Webhook] Server is listening on port ${PORT}`);
  });
}
