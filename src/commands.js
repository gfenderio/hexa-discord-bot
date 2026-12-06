import { SlashCommandBuilder } from 'discord.js';

export const COMMANDS = [
  new SlashCommandBuilder().setName('ping').setDescription('Check bot status & latency'),

  new SlashCommandBuilder()
    .setName('keys')
    .setDescription('Cek status 5 API Key Gemini (Stand Pool)'),

  new SlashCommandBuilder()
    .setName('standup')
    .setDescription('Daily standup: done/doing/blocker/eta')
    .addSubcommand((s) =>
      s.setName('post').setDescription('Isi standup via form (modal)')
    ),

  new SlashCommandBuilder()
    .setName('mb01')
    .setDescription('Panggil AI Chatbox Assistant untuk basecamp')
    .addStringOption((o) =>
      o
        .setName('model')
        .setDescription('Pilih model kecerdasan Stand (Default: Flash)')
        .addChoices(
          { name: 'Flash — Gemini 3.8 Flash (Cerdas & Gratis)', value: 'flash' },
          { name: 'Lite — Gemini 3.5 Flash-Lite (Paling Cepat & Hemat)', value: 'lite' },
          { name: 'Pro — Gemini 3.1 Pro (Paid Key)', value: 'pro' }
        )
        .setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName('record')
    .setDescription('Rekam meeting di Voice Channel saat ini untuk dibuatkan Notulensi oleh AI')
    .addStringOption(o => 
      o.setName('action')
       .setDescription('Mulai atau Berhenti merekam')
       .setRequired(true)
       .addChoices(
         { name: 'Mulai Rekam', value: 'start' },
         { name: 'Berhenti & Buat Notulensi', value: 'stop' }
       )
    )
];
