const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  PermissionFlagsBits,
  EmbedBuilder
} = require('discord.js');

const TOKEN = process.env.TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const GUILD_ID = process.env.GUILD_ID; // Opcional: si lo pones, registra al instante en ese servidor

const FORTNITE_BLACK_HOLE_VIDEO = 'http://www.youtube.com/watch?v=5PTU6jI3mvQ';

if (!TOKEN || !CLIENT_ID) {
  console.error('Faltan TOKEN o CLIENT_ID en las variables de entorno.');
  process.exit(1);
}

// ==========================================
// ROLES Y PERMISOS OP
// ==========================================
const ALLOWED_STAFF_ROLES = [
  'co owner',
  'owner',
  'staff',
  'control',
  "kurixxa's helper"
];

const OP_DISCORD_PERMS = [
  PermissionFlagsBits.Administrator,
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.KickMembers,
  PermissionFlagsBits.ModerateMembers,
  PermissionFlagsBits.ManageGuild,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageChannels
];

async function fetchFreshMember(guild, userId) {
  if (!guild || !userId) return null;
  return await guild.members
    .fetch({ user: userId, force: true })
    .catch(() => guild.members.cache.get(userId) || null);
}

function isAuthorized(member) {
  if (!member) return false;
  if (member.guild && member.guild.ownerId === member.id) return true;

  const hasRole = member.roles?.cache?.some((r) =>
    ALLOWED_STAFF_ROLES.includes(r.name.toLowerCase().trim())
  );
  if (hasRole) return true;

  return OP_DISCORD_PERMS.some((perm) => member.permissions?.has(perm));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ==========================================
// SOLO 3 COMANDOS: /nuke, /fortnite, /dm
// ==========================================
const commandBuilders = [
  new SlashCommandBuilder()
    .setName('nuke')
    .setDescription('Launch a tactical nuke countdown in this channel (OP only)'),

  new SlashCommandBuilder()
    .setName('fortnite')
    .setDescription('Shows the Fortnite Black Hole (The End) live event video'),

  new SlashCommandBuilder()
    .setName('dm')
    .setDescription('Send a direct message to a user via the bot (OP only)')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Recipient').setRequired(true)
    )
    .addStringOption((opt) =>
      opt.setName('message').setDescription('Message to send').setRequired(true)
    )
];

const commandsJSON = commandBuilders.map((c) => c.toJSON());

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers]
});

client.once('ready', async () => {
  console.log(`Conectado como ${client.user.tag}`);
  const rest = new REST({ version: '10' }).setToken(TOKEN);

  try {
    if (GUILD_ID) {
      await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commandsJSON });
      console.log(`Registrados ${commandsJSON.length} comandos en el servidor ${GUILD_ID}.`);
    } else {
      await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commandsJSON });
      console.log(`Registrados ${commandsJSON.length} comandos globales.`);
    }
  } catch (err) {
    console.error('Error registrando comandos:', err);
  }
});

client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  const cmd = interaction.commandName;
  const actorMember = interaction.guild
    ? await fetchFreshMember(interaction.guild, interaction.user.id)
    : null;

  if ((cmd === 'nuke' || cmd === 'dm') && !isAuthorized(actorMember)) {
    return interaction.reply({
      content: '🚫 Solo usuarios con rol o permiso OP pueden usar este comando.',
      ephemeral: true
    });
  }

  if (cmd === 'nuke') {
    await interaction.reply({ content: '☢️ Tactical nuke sequence authorized!', ephemeral: true });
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

    const nukeBurst = Array(380).fill('NUKE').join(' ').slice(0, 1990);
    await ch.send(nukeBurst).catch(() => {});
    return;
  }

  if (cmd === 'fortnite') {
    const embed = new EmbedBuilder()
      .setTitle('🕳️ Fortnite — Evento Final: El Agujero Negro (The End)')
      .setDescription(
        'Revive el evento del agujero negro del Capítulo 1 (13 de octubre de 2019):\n' +
        FORTNITE_BLACK_HOLE_VIDEO
      )
      .setColor(0x2dd4bf);

    return interaction.reply({
      content: FORTNITE_BLACK_HOLE_VIDEO,
      embeds: [embed]
    });
  }

  if (cmd === 'dm') {
    const user = interaction.options.getUser('user');
    const text = interaction.options.getString('message');
    const senderName = actorMember?.displayName || interaction.user.username;
    const serverName = interaction.guild?.name || 'Discord';

    const sent = await user
      .send(
        `📩 Message from **${serverName}**:\n${text}\n\n[sent by *${senderName}*]`
      )
      .catch(() => null);

    return interaction.reply({
      content: sent
        ? `✅ Sent DM to **${user.tag}** ([sent by *${senderName}*]).`
        : `❌ Could not DM **${user.tag}**.`,
      ephemeral: true
    });
  }
});

client.login(TOKEN);
