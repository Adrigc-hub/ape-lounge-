const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  PermissionFlagsBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ChannelType
} = require('discord.js');

const TOKEN = process.env.TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const GUILD_ID = process.env.GUILD_ID; // Opcional: registra al instante en ese servidor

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

const grantedCommandUsers = new Set();
const BOT_OWNER_ID = process.env.BOT_OWNER_ID || null;

// Configuración por servidor para /videoannouncementsconfig
// guildId -> { announcementChannelId, channels: [{ url, channelId, lastVideoId }] }
const videoConfigByGuild = new Map();

function getGuildVideoConfig(guildId) {
  if (!videoConfigByGuild.has(guildId)) {
    videoConfigByGuild.set(guildId, {
      announcementChannelId: null,
      channels: []
    });
  }
  return videoConfigByGuild.get(guildId);
}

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

function decodeXml(str = '') {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function normalizeYouTubeUrl(raw = '') {
  const clean = String(raw).trim();
  if (!clean) return '';
  if (/^https?:\/\//i.test(clean)) return clean;
  const handle = clean.replace(/^@/, '');
  return `https://www.youtube.com/@${handle}`;
}

async function resolveYouTubeChannelId(input = '') {
  const clean = String(input).trim();
  if (!clean) return null;

  const ucMatch = clean.match(/(UC[\w-]{20,})/);
  if (ucMatch) return ucMatch[1];

  const handleMatch = clean.match(/@([\w.-]+)/);
  const targetUrl = clean.startsWith('http')
    ? clean
    : handleMatch
      ? `https://www.youtube.com/@${handleMatch[1]}`
      : null;

  if (!targetUrl) return null;

  const resp = await fetch(targetUrl, {
    headers: { 'User-Agent': 'Mozilla/5.0' }
  }).catch(() => null);
  if (!resp || !resp.ok) return null;

  const html = await resp.text();
  const idMatch =
    html.match(/"channelId":"(UC[\w-]{20,})"/) ||
    html.match(/\/channel\/(UC[\w-]{20,})/) ||
    html.match(/data-channel-external-id="(UC[\w-]{20,})"/) ||
    html.match(/"externalId":"(UC[\w-]{20,})"/);

  return idMatch ? idMatch[1] : null;
}

async function fetchLatestYouTubeVideo(ytUrl) {
  const channelId = await resolveYouTubeChannelId(ytUrl);
  if (!channelId) return null;

  const feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
  const resp = await fetch(feedUrl, {
    headers: { 'User-Agent': 'Mozilla/5.0', 'Cache-Control': 'no-cache' }
  }).catch(() => null);
  if (!resp || !resp.ok) return null;

  const xml = await resp.text();
  const entryMatch = xml.match(/<entry>([\s\S]*?)<\/entry>/i);
  if (!entryMatch) return null;

  const entry = entryMatch[1];
  const videoId = (entry.match(/<yt:videoId>([^<]+)<\/yt:videoId>/i) || [])[1]?.trim();
  const rawTitle = (entry.match(/<title>([\s\S]*?)<\/title>/i) || [])[1]?.trim() || 'New YouTube Video';
  const rawAuthor = (entry.match(/<name>([\s\S]*?)<\/name>/i) || [])[1]?.trim() || 'YouTube Channel';
  const link =
    (entry.match(/<link[^>]*href="([^"]+)"/i) || [])[1]?.trim() ||
    (videoId ? `https://www.youtube.com/watch?v=${videoId}` : '');

  if (!videoId || !link) return null;

  return {
    videoId,
    title: decodeXml(rawTitle),
    author: decodeXml(rawAuthor),
    url: link
  };
}

function buildVideoConfigUI(guildId) {
  const cfg = getGuildVideoConfig(guildId);
  const linksText = cfg.channels.length
    ? cfg.channels.map((c, idx) => `${idx + 1}. ${c.url}`).join('\n')
    : 'Ningún enlace agregado todavía.';

  const embed = new EmbedBuilder()
    .setTitle('📺 Configuración de Anuncios de YouTube')
    .setColor(0xff0000)
    .addFields(
      {
        name: 'Canal de anuncios',
        value: cfg.announcementChannelId ? `<#${cfg.announcementChannelId}>` : 'No seleccionado',
        inline: false
      },
      {
        name: `Canales de YouTube monitoreados (cada 10s) — ${cfg.channels.length}`,
        value: linksText.slice(0, 1024),
        inline: false
      }
    )
    .setFooter({ text: 'Usa "+add" para agregar más enlaces de YouTube' });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`yt_add_btn_${guildId}`)
      .setLabel('+add')
      .setStyle(ButtonStyle.Success)
  );

  return { embeds: [embed], components: [row] };
}

async function addYouTubeLinkToGuild(guildId, rawUrl) {
  const normalized = normalizeYouTubeUrl(rawUrl);
  if (!normalized) return { ok: false, error: 'Enlace inválido.' };

  const cfg = getGuildVideoConfig(guildId);
  const exists = cfg.channels.some((c) => c.url.toLowerCase() === normalized.toLowerCase());
  if (exists) {
    return { ok: false, error: 'Ese enlace ya está en la lista.' };
  }

  const channelId = await resolveYouTubeChannelId(normalized);
  const latest = await fetchLatestYouTubeVideo(normalized);

  cfg.channels.push({
    url: normalized,
    channelId: channelId || null,
    lastVideoId: latest ? latest.videoId : null
  });

  return { ok: true, url: normalized, latest };
}

let watcherStarted = false;
function startVideoWatcher10s() {
  if (watcherStarted) return;
  watcherStarted = true;

  setInterval(async () => {
    for (const [guildId, cfg] of videoConfigByGuild.entries()) {
      if (!cfg.announcementChannelId || cfg.channels.length === 0) continue;

      const guild = client.guilds.cache.get(guildId);
      if (!guild) continue;

      const targetChannel = guild.channels.cache.get(cfg.announcementChannelId);
      if (!targetChannel || !targetChannel.isTextBased()) continue;

      for (const item of cfg.channels) {
        try {
          const latest = await fetchLatestYouTubeVideo(item.url);
          if (!latest) continue;

          if (!item.lastVideoId) {
            item.lastVideoId = latest.videoId;
            continue;
          }

          if (latest.videoId !== item.lastVideoId) {
            item.lastVideoId = latest.videoId;

            const embed = new EmbedBuilder()
              .setTitle(`🎬 ¡Nuevo video de ${latest.author}!`)
              .setDescription(`**${latest.title}**\n\n👉 [Ver video en YouTube](${latest.url})`)
              .setColor(0xff0000)
              .setTimestamp();

            const linkRow = new ActionRowBuilder().addComponents(
              new ButtonBuilder()
                .setLabel('Ir al video')
                .setStyle(ButtonStyle.Link)
                .setURL(latest.url)
            );

            await targetChannel
              .send({
                content: `🔔 Nuevo video publicado: ${latest.url}`,
                embeds: [embed],
                components: [linkRow]
              })
              .catch(() => {});
          }
        } catch {
          // Ignora errores temporales de red para no detener el ciclo
        }
      }
    }
  }, 10 * 1000);
}

function emojiGrid(rows, cols, palette) {
  const lines = [];
  for (let r = 0; r < rows; r++) {
    let line = '';
    for (let c = 0; c < cols; c++) {
      line += palette[(r + c) % palette.length];
    }
    lines.push(line);
  }
  return lines.join('\n');
}

function buildBlackHoleArt(size = 18) {
  const lines = [];
  const center = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    let row = '';
    for (let x = 0; x < size; x++) {
      const dist = Math.hypot(x - center, y - center);
      if (dist < 2.2) row += '🌀';
      else if (dist < 4.5) row += '⚫';
      else if (dist < 6.8) row += '🕳️';
      else if (dist < 8.4) row += '🌌';
      else row += (x + y) % 2 === 0 ? '✨' : '🌑';
    }
    lines.push(row);
  }
  return lines.join('\n');
}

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
// SLASH COMMANDS
// ==========================================
const commandBuilders = [
  new SlashCommandBuilder()
    .setName('videoannouncementsconfig')
    .setDescription('Configura canal de anuncios y enlaces de YouTube (revisa cada 10s)')
    .addChannelOption((opt) =>
      opt
        .setName('channel')
        .setDescription('Canal donde se anunciarán los videos nuevos')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        .setRequired(true)
    )
    .addStringOption((opt) =>
      opt
        .setName('youtube_url')
        .setDescription('Enlace del canal de YouTube (ej. https://www.youtube.com/@canal)')
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('nuke')
    .setDescription('Launch a tactical nuke countdown in this channel'),

  new SlashCommandBuilder()
    .setName('fortnite')
    .setDescription('Recreates Fortnite Chapter 1 The End (Black Hole) event in English with 1,000+ emojis'),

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
    .setDescription('Grant or revoke permission for a user to run restricted commands')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('Select the user')
    )
    .addStringOption((opt) =>
      opt.setName('username').setDescription('Username or User ID')
    ),

  new SlashCommandBuilder()
    .setName('tungtungmute')
    .setDescription('Says a tung tung phrase 2 seconds before timing out a user')
    .addUserOption((opt) =>
      opt.setName('user').setDescription('User to mute').setRequired(true)
    )
    .addIntegerOption((opt) =>
      opt.setName('minutes').setDescription('Timeout duration in minutes (default 5)')
    )
];

const commandsJSON = commandBuilders.map((c) => c.toJSON());

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers]
});

client.once('ready', async () => {
  console.log(`Logged in as ${client.user.tag}`);
  startVideoWatcher10s();

  const rest = new REST({ version: '10' }).setToken(TOKEN);
  try {
    if (GUILD_ID) {
      await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commandsJSON });
      console.log(`Registered ${commandsJSON.length} commands in guild ${GUILD_ID}.`);
    } else {
      await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commandsJSON });
      console.log(`Registered ${commandsJSON.length} global commands.`);
    }
  } catch (err) {
    console.error('Error registering commands:', err);
  }
});

client.on('interactionCreate', async (interaction) => {
  if (!interaction.guild) return;

  const actorMember = await fetchFreshMember(interaction.guild, interaction.user.id);

  if (interaction.isChatInputCommand()) {
    const cmd = interaction.commandName;

    if (cmd === 'givecommandspermission') {
      if (!isPrimaryController(actorMember)) {
        return interaction.reply({
          content: '🚫 Only the primary command controller can grant or revoke command permissions.',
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
          content: '❌ User not found in this server. Pick `user` or enter an exact username/ID.',
          ephemeral: true
        });
      }

      if (grantedCommandUsers.has(targetMember.id)) {
        grantedCommandUsers.delete(targetMember.id);
        return interaction.reply({
          content: `🔒 Command permission **revoked** for **${targetMember.user.username}** (\`${targetMember.id}\`).`,
          ephemeral: true
        });
      } else {
        grantedCommandUsers.add(targetMember.id);
        return interaction.reply({
          content: `🔓 Command permission **granted** to **${targetMember.user.username}** (\`${targetMember.id}\`).`,
          ephemeral: true
        });
      }
    }

    const restrictedCmds = new Set(['nuke', 'dm', 'tungtungmute', 'videoannouncementsconfig']);
    if (restrictedCmds.has(cmd) && !canUseRestrictedCommands(actorMember)) {
      return interaction.reply({
        content: '🚫 You do not have permission to use restricted commands.',
        ephemeral: true
      });
    }

    if (cmd === 'videoannouncementsconfig') {
      await interaction.deferReply({ ephemeral: true });

      const targetChannel = interaction.options.getChannel('channel');
      const ytUrl = interaction.options.getString('youtube_url');

      const cfg = getGuildVideoConfig(interaction.guild.id);
      cfg.announcementChannelId = targetChannel.id;

      await addYouTubeLinkToGuild(interaction.guild.id, ytUrl);

      const ui = buildVideoConfigUI(interaction.guild.id);
      return interaction.editReply({
        content: `✅ Configurado! Revisaré cada **10 segundos** en ${targetChannel}.`,
        ...ui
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
        content: '🌌 **FORTNITE — THE END (BLACK HOLE)** 🕳️ Launching 1,000+ emoji recreation...',
        ephemeral: true
      });

      const ch = interaction.channel;
      if (!ch || !ch.isTextBased()) return;

      const scene1 = emojiGrid(16, 18, ['🚀', '💥', '⚡', '🌌', '🔥', '☄️']);
      await ch.send(
        `🚀💥 **ROCKETS IGNITE & RIFT SKY TEARS OPEN!** Multiple rockets streak through the sky...\n${scene1}`
      ).catch(() => {});
      await sleep(1800);

      const scene2 = emojiGrid(16, 18, ['☄️', '🌀', '🔮', '⚡', '💥', '🌟']);
      await ch.send(
        `☄️🔮 **METEOR STRIKES THE ZERO POINT!** Reality warps in a blinding shockwave...\n${scene2}`
      ).catch(() => {});
      await sleep(1800);

      const scene3 = emojiGrid(16, 18, ['🌪️', '🏝️', '🌊', '🏠', '🌲', '💨']);
      await ch.send(
        `🌪️🏝️ **THE ISLAND IS SUCKED INTO THE VORTEX!** Terrain, buildings, and oceans spiral inward...\n${scene3}`
      ).catch(() => {});
      await sleep(1800);

      const holeArt = buildBlackHoleArt(18);
      const voidGrid = emojiGrid(8, 18, ['⚫', '🕳️', '🌑', '⬛']);

      const embed = new EmbedBuilder()
        .setTitle('🕳️ ⚫ 🌌 THE BLACK HOLE — EVERYTHING IS GONE 🌌 ⚫ 🕳️')
        .setDescription(
          `**1,000+ EMOJI EVENT SEQUENCE COMPLETE**\n` +
          `The map collapsed into a single gravitational singularity...\n\n` +
          `${holeArt}\n\n` +
          `${voidGrid}`
        )
        .setColor(0x05060a)
        .setFooter({ text: 'Fortnite Chapter 1 • The End (Black Hole)' });

      await ch.send({ embeds: [embed] }).catch(() => {});
      return;
    }

    if (cmd === 'tungtungmute') {
      const targetUser = interaction.options.getUser('user');
      const minutes = Math.min(10080, Math.max(1, interaction.options.getInteger('minutes') || 5));
      const targetMember = await fetchFreshMember(interaction.guild, targetUser.id);

      if (!targetMember) {
        return interaction.reply({ content: '❌ User not found in this server.', ephemeral: true });
      }
      if (!targetMember.moderatable) {
        return interaction.reply({ content: '❌ Cannot timeout this user due to permissions or role hierarchy.', ephemeral: true });
      }

      const phrase = TUNGTUNG_VARIATIONS[Math.floor(Math.random() * TUNGTUNG_VARIATIONS.length)];

      await interaction.reply({
        content: `🏏 Triggering tung tung mute for **${targetUser.tag}** in 2 seconds...`,
        ephemeral: true
      });

      const ch = interaction.channel;
      if (ch && ch.isTextBased()) {
        await ch.send(`🏏 **${phrase}** (${targetUser})`).catch(() => {});
      }

      await sleep(2000);

      await targetMember.timeout(minutes * 60 * 1000, `Tung Tung Mute: ${phrase}`).catch(() => null);

      if (ch && ch.isTextBased()) {
        await ch.send(`🔇 **${targetUser.tag}** has been muted for **${minutes} minute(s)** after *"${phrase}"*.`).catch(() => {});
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
  }

  if (interaction.isButton()) {
    if (interaction.customId.startsWith('yt_add_btn_')) {
      if (!canUseRestrictedCommands(actorMember)) {
        return interaction.reply({ content: '🚫 Sin permiso para agregar enlaces.', ephemeral: true });
      }

      const guildId = interaction.customId.replace('yt_add_btn_', '');
      const modal = new ModalBuilder()
        .setCustomId(`yt_add_modal_${guildId}`)
        .setTitle('Agregar enlace de YouTube');

      const urlInput = new TextInputBuilder()
        .setCustomId('yt_new_url')
        .setLabel('Enlace del canal o @usuario de YouTube')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('https://www.youtube.com/@NombreCanal')
        .setRequired(true);

      modal.addComponents(new ActionRowBuilder().addComponents(urlInput));
      return interaction.showModal(modal);
    }
  }

  if (interaction.isModalSubmit()) {
    if (interaction.customId.startsWith('yt_add_modal_')) {
      await interaction.deferReply({ ephemeral: true });

      const guildId = interaction.customId.replace('yt_add_modal_', '');
      const rawUrl = interaction.fields.getTextInputValue('yt_new_url');
      const res = await addYouTubeLinkToGuild(guildId, rawUrl);

      if (!res.ok) {
        return interaction.editReply({ content: `❌ ${res.error}` });
      }

      const ui = buildVideoConfigUI(guildId);
      return interaction.editReply({
        content: `✅ Agregado: **${res.url}**`,
        ...ui
      });
    }
  }
});

client.login(TOKEN);
