const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  PermissionFlagsBits
} = require('discord.js');

const TOKEN = process.env.TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const GUILD_ID = process.env.GUILD_ID; // Opcional: si lo pones, registra al instante en ese servidor

if (!TOKEN || !CLIENT_ID) {
  console.error('Faltan TOKEN o CLIENT_ID en las variables de entorno.');
  process.exit(1);
}

const ALLOWED_ROLES = [
  'co owner',
  'owner',
  'staff',
  'control',
  "kurixxa's helper"
];

const OP_PERMS = [
  PermissionFlagsBits.Administrator,
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.KickMembers,
  PermissionFlagsBits.ModerateMembers,
  PermissionFlagsBits.ManageGuild,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageChannels
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isAuthorized(member) {
  if (!member) return false;
  if (member.guild && member.guild.ownerId === member.id) return true;

  const hasRole = member.roles?.cache?.some((r) =>
    ALLOWED_ROLES.includes(r.name.toLowerCase().trim())
  );
  if (hasRole) return true;

  return OP_PERMS.some((perm) => member.permissions?.has(perm));
}

const commands = [
  new SlashCommandBuilder()
    .setName('nuke')
    .setDescription('Launch a tactical nuke countdown in this channel (OP only)')
    .toJSON()
];

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers]
});

client.once('ready', async () => {
  console.log(`Conectado como ${client.user.tag}`);
  const rest = new REST({ version: '10' }).setToken(TOKEN);

  try {
    if (GUILD_ID) {
      await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commands });
      console.log(`Comando /nuke registrado en el servidor ${GUILD_ID}.`);
    } else {
      await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands });
      console.log('Comando /nuke registrado globalmente.');
    }
  } catch (err) {
    console.error('Error registrando /nuke:', err);
  }
});

client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand() || interaction.commandName !== 'nuke') return;

  const member = interaction.guild
    ? await interaction.guild.members.fetch(interaction.user.id).catch(() => interaction.member)
    : null;

  if (!isAuthorized(member)) {
    return interaction.reply({
      content: '🚫 Solo usuarios con rol o permiso OP pueden usar `/nuke`.',
      ephemeral: true
    });
  }

  await interaction.reply({ content: '☢️ Secuencia iniciada.', ephemeral: true });

  const ch = interaction.channel;
  if (!ch || !ch.isTextBased()) return;

  await sleep(2000);
  await ch.send('tactical nuke incoming').catch(() => {});

  await sleep(5000);
  await ch.send('Starting nuke countdown').catch(() => {});

  for (let i = 1; i <= 5; i++) {
    await sleep(1000);
    await ch.send(`${i}...`).catch(() => {});
  }

  const burst = Array(380).fill('NUKE').join(' ').slice(0, 1990);
  await ch.send(burst).catch(() => {});
});

client.login(TOKEN);
