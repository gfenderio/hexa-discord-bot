import 'dotenv/config';

function required(name) {
  const v = process.env[name];
  if (!v || !String(v).trim()) throw new Error(`Missing required env: ${name}`);
  return v;
}

export const ENV = {
  DISCORD_TOKEN: required('DISCORD_TOKEN'),
  DISCORD_CLIENT_ID: required('DISCORD_CLIENT_ID'),
  GUILD_ID: required('GUILD_ID'),
  // AI routing sekarang lewat n9router (lihat src/mb01.js), key Gemini tidak lagi dipakai bot ini.
  NOTION_TOKEN: required('NOTION_TOKEN'),
  NOTION_DATABASE_ID: required('NOTION_DATABASE_ID'),
  NOTION_STANDUP_CHANNEL_ID: process.env.NOTION_STANDUP_CHANNEL_ID || '1512690120875311105',
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
  // Alamat n9router. Di VPS bot dan router satu mesin, jadi localhost.
  // Di Heroku tidak ada localhost: wajib diisi alamat router yang bisa dijangkau publik.
  N9ROUTER_URL: process.env.N9ROUTER_URL || 'http://localhost:20128/v1',
  N9ROUTER_KEY: process.env.N9ROUTER_KEY || 'sk-router-dummy'
};


