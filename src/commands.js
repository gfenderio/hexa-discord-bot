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
        .setDescription('Pilih model kecerdasan Stand (Default: Lite)')
        .addChoices(
          { name: 'Lite (Lebih Cepat)', value: 'lite' },
          { name: 'Pro (Lebih Cerdas)', value: 'pro' }
        )
        .setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName('play')
    .setDescription('Putar lagu dari YouTube (Hexa Sounddeck)')
    .addStringOption((o) =>
      o
        .setName('lagu')
        .setDescription('Judul lagu atau link YouTube')
        .setRequired(true)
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
