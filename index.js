const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  PermissionFlagsBits,
  MessageFlags
} = require('discord.js');

const TOKEN =
  process.env.APE_TOKEN ||
  process.env.DISCORD_TOKEN ||
  process.env.TOKEN;
const CLIENT_ID =
  process.env.APE_CLIENT_ID ||
  process.env.CLIENT_ID;
const GUILD_ID =
  process.env.APE_GUILD_ID ||
  process.env.GUILD_ID;

if (!TOKEN || !CLIENT_ID) {
  console.error('Falta TOKEN (o DISCORD_TOKEN / APE_TOKEN) o CLIENT_ID en las variables de entorno.');
  process.exit(1);
}

process.on('unhandledRejection', (err) => console.error('UnhandledRejection:', err));
process.on('uncaughtException', (err) => console.error('UncaughtException:', err));

const commands = [
  new SlashCommandBuilder()
    .setName('nuke')
    .setDescription('Cuenta regresiva y spam de NUKE en el canal')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .toJSON()
];

const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

client.once('ready', async () => {
  console.log(`Ape Lounge conectado como ${client.user.tag}`);
  const rest = new REST({ version: '10' }).setToken(TOKEN);

  try {
    if (GUILD_ID) {
      await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commands });
      console.log(`Comando /nuke registrado en el servidor ${GUILD_ID}.`);
    } else {
      await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands });
      console.log('Comando /nuke registrado de forma global.');
    }
  } catch (err) {
    console.error('Error registrando /nuke:', err);
  }
});

client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  if (interaction.commandName !== 'nuke') return;

  const channel = interaction.channel;
  if (!channel || !channel.isTextBased()) {
    return interaction.reply({
      content: 'Este comando solo funciona en canales de texto.',
      flags: MessageFlags.Ephemeral
    });
  }

  try {
    // 1. Mensaje oculto avisando que ya empezó
    await interaction.reply({
      content: '💣 Ya está empezando el nuke...',
      flags: MessageFlags.Ephemeral
    });

    // 2. Mensaje público "nuke incoming"
    const countdownMsg = await channel.send('nuke incoming');

    // 3. Cuenta regresiva 5 -> 4 -> 3 -> 2 -> 1
    for (const n of ['5', '4', '3', '2', '1']) {
      await sleep(1000);
      await countdownMsg.edit(n);
    }

    // 4. "NUKE" el máximo de veces posible en 1 mensaje (400 veces = 1999 chars), repetido 5 veces
    const nukeBurst = Array(400).fill('NUKE').join(' ');
    for (let i = 0; i < 5; i++) {
      await channel.send(nukeBurst);
      if (i < 4) await sleep(350);
    }
  } catch (err) {
    console.error('Error en /nuke:', err);
    const payload = { content: 'Hubo un error ejecutando /nuke.', flags: MessageFlags.Ephemeral };
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(payload).catch(() => {});
    } else {
      await interaction.reply(payload).catch(() => {});
    }
  }
});

client.login(TOKEN);
