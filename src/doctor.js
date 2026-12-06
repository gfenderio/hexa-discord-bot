import { ENV } from './env.js';

const enableMessageContent = String(process.env.ENABLE_MESSAGE_CONTENT ?? '').trim() === '1';

console.log('Env OK:');
console.log(`- DISCORD_CLIENT_ID=${ENV.DISCORD_CLIENT_ID}`);
console.log(`- GUILD_ID=${ENV.GUILD_ID}`);
console.log(`- DISCORD_TOKEN=(${ENV.DISCORD_TOKEN.length} chars)`);
console.log(`- GEMINI_API_KEYS=(${ENV.GEMINI_API_KEYS.length} key)`);
console.log(`- ENABLE_MESSAGE_CONTENT=${enableMessageContent ? '1 (ON)' : '0 (OFF)'}`);
console.log(`- AI_BASE_URL=${ENV.AI_BASE_URL}`);
console.log(`- DATABASE_URL=${process.env.DATABASE_URL ? 'SET (Postgres)' : '(not set — local .data/db.json)'}`);


