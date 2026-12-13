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

if (!TOKEN || !CLIENT_ID) {
  console.error('Faltan TOKEN o CLIENT_ID en las variables de entorno.');
  process.exit(1);
}

// ==========================================
// ROLES, PERMISOS Y PERMISOS DE COMANDOS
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

// IDs de usuarios a los que se les dio permiso con /givecommandspermission
const grantedCommandUsers = new Set();

// Si defines BOT_OWNER_ID en el entorno, solo ese ID (o el dueño del servidor)
// controla permisos por defecto; si no, quien tenga rol/permiso OP o dueño del server.
const BOT_OWNER_ID = process.env.BOT_OWNER_ID || null;

async function fetchFreshMember(guild, userId) {
  if (!guild || !userId) return null;
  return await guild.members
    .fetch({ user: userId, force: true })
    .catch(() => guild.members.cache.get(userId) || null);
}

function isPrimaryController(member) {
  if (!member) return false;
  if (BOT_OWNER_ID && member.id === BOT_OWNER_ID) return true;
  if (member.guild && member.guild.ownerId === member.id) return true;
  if (!BOT_OWNER_ID) {
    const hasRole = member.roles?.cache?.some((r) =>
      ALLOWED_STAFF_ROLES.includes(r.name.toLowerCase().trim())
    );
    if (hasRole) return true;
    return OP_DISCORD_PERMS.some((perm) => member.permissions?.has(perm));
  }
  return false;
}

function canUseRestrictedCommands(member) {
  if (!member) return false;
  if (isPrimaryController(member)) return true;
  return grantedCommandUsers.has(member.id);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const TUNGTUNG_VARIATIONS = [
  'what if, what if you tung tung shut up',
  'what if... tung tung sahur decided to take a 5 minute nap instead of yelling?',
  'what if you tung tung muted yourself before the bass drops?',
  'what if tung tung sahur went on silent mode for once?',
  'what if instead of tung tung tung... just silence for a second?',
  'what if you tung tung chilled out right before the mute hits?',
  'what if the wooden bat went tung tung... and then total quiet?',
  'what if you tung tung paused for 2 seconds and let everyone breathe?',
  'what if tung tung sahur whispered instead of screaming?',
  'what if you tung tung took a tactical mute right now?'
];

// ==========================================
// COMANDOS: /nuke, /fortnite, /dm,
// /givecommandspermission, /tungtungmute
// ==========================================
const commandBuilders = [
  new SlashCommandBuilder()
    .setName('nuke')
    .setDescription('Launch a tactical nuke countdown in this channel'),

  new SlashCommandBuilder()
    .setName('fortnite')
    .setDescription('Recrea con emojis y mensajes el evento final del agujero negro (The End)'),

  new SlashCommandBuilder()
    .setName('dm')
    .setDescription('Send a direct message to a user via the bot')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Recipient').setRequired(true)
    )
    .addStringOption((opt) =>
      opt.setName('message').setDescription('Message to send').setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('givecommandspermission')
    .setDescription('Da o quita permiso a un usuario para usar los comandos restringidos')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Selecciona al usuario')
    )
    .addStringOption((opt) =>
      opt.setName('username').setDescription('Nombre de usuario o ID del usuario')
    ),

  new SlashCommandBuilder()
    .setName('tungtungmute')
    .setDescription('Dice una frase tung tung 2 segundos antes de mutear a alguien')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Usuario a mutear').setRequired(true)
    )
    .addIntegerOption((opt) =>
      opt.setName('minutes').setDescription('Minutos de muteo (por defecto 5)')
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

  if (cmd === 'givecommandspermission') {
    if (!isPrimaryController(actorMember)) {
      return interaction.reply({
        content: '🚫 Solo tú (el controlador principal del bot) puedes dar permisos de comandos.',
        ephemeral: true
      });
    }

    let targetMember = null;
    const userOpt = interaction.options.getUser('user');
    const usernameOpt = interaction.options.getString('username')?.trim();

    if (userOpt) {
      targetMember = await fetchFreshMember(interaction.guild, userOpt.id);
    } else if (usernameOpt) {
      await interaction.guild.members.fetch().catch(() => {});
      const cleanName = usernameOpt.replace(/^@/, '').toLowerCase();
      targetMember =
        interaction.guild.members.cache.get(usernameOpt) ||
        interaction.guild.members.cache.find(
          (m) =>
            m.user.username.toLowerCase() === cleanName ||
            m.displayName.toLowerCase() === cleanName ||
            m.user.tag.toLowerCase() === cleanName
        ) ||
        null;
    }

    if (!targetMember) {
      return interaction.reply({
        content: '❌ No encontré a ese usuario en el servidor. Elige `user` o escribe su nombre de usuario exacto.',
        ephemeral: true
      });
    }

    if (grantedCommandUsers.has(targetMember.id)) {
      grantedCommandUsers.delete(targetMember.id);
      return interaction.reply({
        content: `🔒 Permiso de comandos **quitado** a **${targetMember.user.username}** (\`${targetMember.id}\`).`,
        ephemeral: true
      });
    } else {
      grantedCommandUsers.add(targetMember.id);
      return interaction.reply({
        content: `🔓 Permiso de comandos **otorgado** a **${targetMember.user.username}** (\`${targetMember.id}\`). Ya puede usar los comandos.`,
        ephemeral: true
      });
    }
  }

  if ((cmd === 'nuke' || cmd === 'dm' || cmd === 'tungtungmute') && !canUseRestrictedCommands(actorMember)) {
    return interaction.reply({
      content: '🚫 No tienes permiso para usar comandos. Pídele permiso al dueño con `/givecommandspermission`.',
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
    await interaction.reply({
      content: '🌌 **FORTNITE — THE END (EL AGUJERO NEGRO)** 🕳️ Recreando evento en emojis...',
      ephemeral: true
    });

    const ch = interaction.channel;
    if (!ch || !ch.isTextBased()) return;

    await ch.send('🚀💥 **¡EL COHETE DESPEGA!** Múltiples cohetes abren grietas en el cielo... 🌌⚡').catch(() => {});
    await sleep(2200);
    await ch.send('☄️🌀 **¡EL METEORITO IMPACTA EL PUNTO CERO!** La energía empieza a distorsionar la isla... 🌋✨').catch(() => {});
    await sleep(2200);
    await ch.send('🌪️🏝️ **¡TODO ESTÁ SIENDO ABSORBIDO!** Edificios, árboles y el mapa entero vuelan hacia el centro... 🌊🏠🌳💨').catch(() => {});
    await sleep(2200);
    await ch.send('💥⚫ **¡COLAPSO TOTAL!** La luz se apaga de golpe y queda solo un **AGUJERO NEGRO**... 🕳️🌑').catch(() => {});
    await sleep(1800);

    const blackHoleEmbed = new EmbedBuilder()
      .setTitle('🕳️ ⚫ 🌌 THE BLACK HOLE 🌌 ⚫ 🕳️')
      .setDescription(
        '⚫⚫⚫⚫⚫⚫⚫⚫⚫\n' +
        '⚫⚫⚫🌌✨🌌⚫⚫⚫\n' +
        '⚫⚫🌌🕳️🕳️🕳️🌌⚫⚫\n' +
        '⚫🌌🕳️⚫⚫⚫🕳️🌌⚫\n' +
        '⚫🌌🕳️⚫🌀⚫🕳️🌌⚫\n' +
        '⚫🌌🕳️⚫⚫⚫🕳️🌌⚫\n' +
        '⚫⚫🌌🕳️🕳️🕳️🌌⚫⚫\n' +
        '⚫⚫⚫🌌✨🌌⚫⚫⚫\n' +
        '⚫⚫⚫⚫⚫⚫⚫⚫⚫\n\n' +
        '*El mapa desapareció. Solo queda el agujero negro...*'
      )
      .setColor(0x090a0f);

    await ch.send({ embeds: [blackHoleEmbed] }).catch(() => {});
    return;
  }

  if (cmd === 'tungtungmute') {
    const targetUser = interaction.options.getUser('user');
    const minutes = Math.min(10080, Math.max(1, interaction.options.getInteger('minutes') || 5));
    const targetMember = await fetchFreshMember(interaction.guild, targetUser.id);

    if (!targetMember) {
      return interaction.reply({ content: '❌ No encontré a ese usuario en el servidor.', ephemeral: true });
    }
    if (!targetMember.moderatable) {
      return interaction.reply({ content: '❌ No tengo permisos o jerarquía para mutear a este usuario.', ephemeral: true });
    }

    const phrase = TUNGTUNG_VARIATIONS[Math.floor(Math.random() * TUNGTUNG_VARIATIONS.length)];

    await interaction.reply({
      content: `🏏 Preparando tung tung mute para **${targetUser.tag}** en 2 segundos...`,
      ephemeral: true
    });

    const ch = interaction.channel;
    if (ch && ch.isTextBased()) {
      await ch.send(`🏏 **${phrase}** (${targetUser})`).catch(() => {});
    }

    await sleep(2000);

    await targetMember.timeout(minutes * 60 * 1000, `Tung Tung Mute: ${phrase}`).catch(() => null);

    if (ch && ch.isTextBased()) {
      await ch.send(`🔇 **${targetUser.tag}** ha sido muteado por **${minutes} minuto(s)** after *"${phrase}"*.`).catch(() => {});
    }
    return;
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
