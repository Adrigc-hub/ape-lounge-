const fs = require('fs');
const path = require('path');
const {
  Client,
  GatewayIntentBits,
  Partials,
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
  ChannelType,
  ApplicationIntegrationType,
  InteractionContextType
} = require('discord.js');

const TOKEN = process.env.TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const GUILD_ID = process.env.GUILD_ID; // Déjalo vacío para registro global (User Install + Guild Install)

if (!TOKEN || !CLIENT_ID) {
  console.error('Faltan TOKEN o CLIENT_ID en las variables de entorno.');
  process.exit(1);
}

// ==========================================
// COMANDOS HABILITADOS PARA USER INSTALL (SERVIDORES DONDE NO ESTÁ EL BOT)
// ==========================================
const USER_INSTALL_ALLOWED_COMMANDS = new Set([
  'a',
  'nuke',
  'fortnite',
  'dm',
  'balance',
  'daily',
  'coinflip',
  'slots',
  'dice',
  'roast',
  'vibecheck',
  '8ball',
  'ship',
  'fortune'
]);

// ==========================================
// PERSISTENCIA EN DISCO (bot_data.json)
// ==========================================
const DATA_FILE = path.join(__dirname, 'bot_data.json');
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const STARTING_BALANCE = 1000;
const DAILY_REWARD = 500;
const DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1000;

function createDefaultState() {
  return {
    grantedUsers: [],
    videoConfigs: {},
    reactionPanels: {},
    autoRoles: {},
    economy: {} // userId -> { balance, lastDaily }
  };
}

function loadState() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const rawText = fs.readFileSync(DATA_FILE, 'utf8');
      const raw = JSON.parse(rawText);
      return {
        grantedUsers: Array.isArray(raw.grantedUsers) ? raw.grantedUsers : [],
        videoConfigs: raw.videoConfigs && typeof raw.videoConfigs === 'object' ? raw.videoConfigs : {},
        reactionPanels: raw.reactionPanels && typeof raw.reactionPanels === 'object' ? raw.reactionPanels : {},
        autoRoles: raw.autoRoles && typeof raw.autoRoles === 'object' ? raw.autoRoles : {},
        economy: raw.economy && typeof raw.economy === 'object' ? raw.economy : {}
      };
    }
  } catch (err) {
    console.error('Error cargando bot_data.json:', err);
  }
  return createDefaultState();
}

const persistedState = loadState();

function saveState() {
  try {
    const serialized = JSON.stringify(persistedState, null, 2);
    fs.writeFileSync(DATA_FILE, serialized, 'utf8');
  } catch (err) {
    console.error('Error guardando bot_data.json:', err);
  }
}

const grantedCommandUsers = new Set(persistedState.grantedUsers);
const BOT_OWNER_ID = process.env.BOT_OWNER_ID || null;

// Sesiones temporales para el asistente de /reaction_roles y /rredit
const rrWizardSessions = new Map();

// Almacén de mensajes eliminados para /snipe (últimas 5 horas)
// channelId -> Array<{ authorTag, authorId, content, attachments, deletedAt, messageId }>
const snipeStore = new Map();

// ==========================================
// ROLES Y PERMISOS DE CONTROL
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

function syncGrantedUsersToState() {
  persistedState.grantedUsers = Array.from(grantedCommandUsers);
  saveState();
}

async function fetchFreshMember(guild, userId) {
  if (!guild || !userId) return null;
  const fetched = await guild.members
    .fetch({ user: userId, force: true })
    .catch(() => null);
  return fetched || guild.members.cache.get(userId) || null;
}

function hasStaffRoleName(member) {
  if (!member || !member.roles || !member.roles.cache) return false;
  return member.roles.cache.some((role) => {
    const normalized = String(role.name || '').toLowerCase().trim();
    return ALLOWED_STAFF_ROLES.includes(normalized);
  });
}

function hasOpDiscordPermission(member) {
  if (!member || !member.permissions) return false;
  return OP_DISCORD_PERMS.some((perm) => member.permissions.has(perm));
}

function isPrimaryController(member, userId) {
  if (BOT_OWNER_ID && userId === BOT_OWNER_ID) return true;
  if (!member) return !BOT_OWNER_ID;
  if (member.guild && member.guild.ownerId === member.id) return true;
  if (!BOT_OWNER_ID) {
    if (hasStaffRoleName(member)) return true;
    if (hasOpDiscordPermission(member)) return true;
  }
  return false;
}

function canUseRestrictedCommands(member, userId, isExternalServer) {
  if (BOT_OWNER_ID && userId === BOT_OWNER_ID) return true;
  if (grantedCommandUsers.has(userId)) return true;
  if (isExternalServer) {
    return !BOT_OWNER_ID || userId === BOT_OWNER_ID;
  }
  return isPrimaryController(member, userId);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ==========================================
// ECONOMÍA / GAMBLING HELPERS
// ==========================================
function getUserEconomy(userId) {
  if (!persistedState.economy[userId] || typeof persistedState.economy[userId] !== 'object') {
    persistedState.economy[userId] = {
      balance: STARTING_BALANCE,
      lastDaily: 0
    };
    saveState();
  }
  if (typeof persistedState.economy[userId].balance !== 'number') {
    persistedState.economy[userId].balance = STARTING_BALANCE;
  }
  if (typeof persistedState.economy[userId].lastDaily !== 'number') {
    persistedState.economy[userId].lastDaily = 0;
  }
  return persistedState.economy[userId];
}

function addUserBalance(userId, delta) {
  const acc = getUserEconomy(userId);
  acc.balance = Math.max(0, Math.floor(acc.balance + delta));
  saveState();
  return acc.balance;
}

// ==========================================
// SNIPE HELPERS (5 HORAS)
// ==========================================
function pruneExpiredSnipes(channelId, now = Date.now()) {
  const list = snipeStore.get(channelId);
  if (!list) return [];
  const filtered = list.filter((item) => now - item.deletedAt <= FIVE_HOURS_MS);
  if (filtered.length === 0) {
    snipeStore.delete(channelId);
    return [];
  }
  snipeStore.set(channelId, filtered);
  return filtered;
}

function recordSnipedMessage(msg, now = Date.now()) {
  if (!msg || !msg.channelId) return;
  if (msg.author?.bot) return;

  const content = msg.content && msg.content.trim().length > 0
    ? msg.content.trim()
    : null;
  const attachments = msg.attachments && msg.attachments.size > 0
    ? Array.from(msg.attachments.values()).map((a) => a.url)
    : [];

  if (!content && attachments.length === 0) return;

  const existing = pruneExpiredSnipes(msg.channelId, now);
  existing.unshift({
    messageId: msg.id,
    authorTag: msg.author ? (msg.author.globalName || msg.author.username) : 'Usuario desconocido',
    authorId: msg.author ? msg.author.id : null,
    authorAvatar: msg.author ? msg.author.displayAvatarURL() : null,
    content: content || '[Sin texto, solo archivo/imagen]',
    attachments,
    deletedAt: now
  });

  snipeStore.set(msg.channelId, existing.slice(0, 50));
}

function formatTimeAgo(msAgo) {
  const totalSec = Math.max(1, Math.floor(msAgo / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

// ==========================================
// YOUTUBE MONITOR (CADA 10s, SIN REPETIR VIDEOS)
// ==========================================
function getGuildVideoConfig(guildId) {
  if (!persistedState.videoConfigs[guildId]) {
    persistedState.videoConfigs[guildId] = {
      announcementChannelId: null,
      channels: []
    };
    saveState();
  }
  return persistedState.videoConfigs[guildId];
}

function decodeXml(str = '') {
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function normalizeYouTubeUrl(raw = '') {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  if (/^https?:\/\//i.test(clean)) return clean;
  const handle = clean.replace(/^@/, '');
  return `https://www.youtube.com/@${handle}`;
}

async function resolveYouTubeChannelId(input = '') {
  const clean = String(input || '').trim();
  if (!clean) return null;

  const directUcMatch = clean.match(/(UC[\w-]{20,})/);
  if (directUcMatch) return directUcMatch[1];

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

async function fetchYouTubeFeedEntries(channelId) {
  if (!channelId) return [];
  const feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}&t=${Date.now()}`;
  const resp = await fetch(feedUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Pragma: 'no-cache'
    }
  }).catch(() => null);
  if (!resp || !resp.ok) return [];

  const xml = await resp.text();
  const entries = [];
  const entryRegex = /<entry>([\s\S]*?)<\/entry>/gi;
  let match;

  while ((match = entryRegex.exec(xml)) !== null) {
    const entry = match[1];
    const videoId = (entry.match(/<yt:videoId>([^<]+)<\/yt:videoId>/i) || [])[1]?.trim();
    const rawTitle = (entry.match(/<title>([\s\S]*?)<\/title>/i) || [])[1]?.trim() || 'New YouTube Video';
    const rawAuthor = (entry.match(/<name>([\s\S]*?)<\/name>/i) || [])[1]?.trim() || 'YouTube Channel';
    const publishedStr = (entry.match(/<published>([^<]+)<\/published>/i) || [])[1]?.trim();
    const link =
      (entry.match(/<link[^>]*href="([^"]+)"/i) || [])[1]?.trim() ||
      (videoId ? `https://www.youtube.com/watch?v=${videoId}` : '');

    if (videoId && link) {
      entries.push({
        videoId,
        title: decodeXml(rawTitle),
        author: decodeXml(rawAuthor),
        publishedAt: publishedStr ? Date.parse(publishedStr) : 0,
        url: link
      });
    }
  }

  entries.sort((a, b) => a.publishedAt - b.publishedAt);
  return entries;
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
  if (!channelId) {
    return {
      ok: false,
      error: 'No pude obtener el ID del canal de YouTube. Usa un enlace como `https://www.youtube.com/@canal`.'
    };
  }

  const existingEntries = await fetchYouTubeFeedEntries(channelId);
  const seenIds = existingEntries.map((e) => e.videoId);

  cfg.channels.push({
    url: normalized,
    channelId,
    addedAt: Date.now(),
    announcedVideoIds: seenIds
  });
  saveState();

  return { ok: true, url: normalized, initialCount: seenIds.length };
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
        name: `Canales monitoreados (cada 10s, solo videos nuevos) — ${cfg.channels.length}`,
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

let watcherRunning = false;
let watcherStarted = false;

function startVideoWatcher10s() {
  if (watcherStarted) return;
  watcherStarted = true;

  setInterval(async () => {
    if (watcherRunning) return;
    watcherRunning = true;

    try {
      for (const [guildId, cfg] of Object.entries(persistedState.videoConfigs)) {
        if (!cfg.announcementChannelId || !Array.isArray(cfg.channels) || cfg.channels.length === 0) {
          continue;
        }

        const guild = client.guilds.cache.get(guildId);
        if (!guild) continue;

        const targetChannel = guild.channels.cache.get(cfg.announcementChannelId);
        if (!targetChannel || !targetChannel.isTextBased()) continue;

        for (const item of cfg.channels) {
          try {
            if (!item.channelId) {
              item.channelId = await resolveYouTubeChannelId(item.url);
              if (!item.channelId) continue;
            }
            if (!Array.isArray(item.announcedVideoIds)) {
              item.announcedVideoIds = [];
            }

            const entries = await fetchYouTubeFeedEntries(item.channelId);
            if (entries.length === 0) continue;

            if (item.announcedVideoIds.length === 0) {
              item.announcedVideoIds = entries.map((e) => e.videoId);
              saveState();
              continue;
            }

            const seenSet = new Set(item.announcedVideoIds);
            const newVideos = entries.filter(
              (entry) =>
                !seenSet.has(entry.videoId) &&
                (!item.addedAt || !entry.publishedAt || entry.publishedAt >= item.addedAt - 60000)
            );

            for (const video of newVideos) {
              seenSet.add(video.videoId);
              item.announcedVideoIds = Array.from(seenSet).slice(-100);
              saveState();

              const embed = new EmbedBuilder()
                .setTitle(`🎬 ¡Nuevo video de ${video.author}!`)
                .setDescription(`**${video.title}**\n\n👉 [Ver video en YouTube](${video.url})`)
                .setColor(0xff0000)
                .setTimestamp();

              const linkRow = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                  .setLabel('Ir al video')
                  .setStyle(ButtonStyle.Link)
                  .setURL(video.url)
              );

              await targetChannel
                .send({
                  content: `🔔 Nuevo video publicado: ${video.url}`,
                  embeds: [embed],
                  components: [linkRow]
                })
                .catch(() => {});
            }
          } catch {
            // Ignora fallos temporales de red
          }
        }
      }
    } finally {
      watcherRunning = false;
    }
  }, 10 * 1000);
}

// ==========================================
// REACTION ROLES ("🎉 = @announcement🎉", "👀 = @sneak peaks👀", "🥹 = @OG🥹")
// ==========================================
function getEmojiKey(emoji) {
  const match = String(emoji || '').match(/^<a?:\w+:(\d+)>$/);
  return match ? match[1] : String(emoji || '').trim();
}

function resolveGuildRole(guild, rawRoleText) {
  const clean = String(rawRoleText || '').trim();
  if (!clean) return null;

  const mentionMatch = clean.match(/^<@&(\d+)>$/);
  if (mentionMatch) {
    return guild.roles.cache.get(mentionMatch[1]) || null;
  }

  if (/^\d{15,22}$/.test(clean)) {
    return guild.roles.cache.get(clean) || null;
  }

  const withoutAt = clean.replace(/^@+/, '').trim().toLowerCase();
  return (
    guild.roles.cache.find((r) => r.name.toLowerCase() === withoutAt) ||
    guild.roles.cache.find((r) => r.name.toLowerCase().includes(withoutAt)) ||
    null
  );
}

async function parseEmojiRoleLines(guild, rawLines) {
  await guild.roles.fetch().catch(() => {});

  const lines = String(rawLines || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const mappings = [];
  const errors = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const eqIndex = line.indexOf('=');
    if (eqIndex === -1) {
      errors.push(`Línea ${i + 1}: falta \`=\` (usa \`emoji = @rol\`).`);
      continue;
    }

    const emoji = line.slice(0, eqIndex).trim();
    const roleRaw = line.slice(eqIndex + 1).trim();

    if (!emoji || !roleRaw) {
      errors.push(`Línea ${i + 1}: falta el emoji o el rol.`);
      continue;
    }

    const role = resolveGuildRole(guild, roleRaw);
    if (!role) {
      errors.push(`Línea ${i + 1}: no encontré el rol \`${roleRaw}\`.`);
      continue;
    }

    mappings.push({
      emoji,
      emojiKey: getEmojiKey(emoji),
      roleId: role.id
    });
  }

  return { mappings, errors };
}

function buildReactionRoleEmbed(title, description, mappings) {
  const lines = mappings.map((m) => `${m.emoji} = <@&${m.roleId}>`);
  return new EmbedBuilder()
    .setTitle(title)
    .setDescription(`${description}\n\n${lines.join('\n')}`)
    .setColor(0x5865f2)
    .setFooter({ text: 'Reacciona abajo para obtener o quitarte el rol' });
}

function buildReactionRolesModal(mode, defaults = {}) {
  const modal = new ModalBuilder()
    .setCustomId('rr_template_modal')
    .setTitle(mode === 'edit' ? 'Editar Reaction Roles — Template' : 'Reaction Roles — Template');

  const titleInput = new TextInputBuilder()
    .setCustomId('rr_title')
    .setLabel('Título')
    .setStyle(TextInputStyle.Short)
    .setPlaceholder('Ej. Roles de notificaciones y comunidad')
    .setValue((defaults.title || '').slice(0, 256))
    .setRequired(true);

  const descInput = new TextInputBuilder()
    .setCustomId('rr_description')
    .setLabel('Descripción')
    .setStyle(TextInputStyle.Paragraph)
    .setPlaceholder('Reacciona con el emoji que quieras para obtener o quitar tu rol.')
    .setValue((defaults.description || '').slice(0, 1000))
    .setRequired(true);

  const rolesInput = new TextInputBuilder()
    .setCustomId('rr_pairs')
    .setLabel('Roles (uno por línea: emoji = @rol)')
    .setStyle(TextInputStyle.Paragraph)
    .setPlaceholder('🎉 = @announcement🎉\n👀 = @sneak peaks👀\n🥹 = @OG🥹')
    .setValue(
      (
        defaults.pairsText ||
        '🎉 = @announcement🎉\n👀 = @sneak peaks👀\n🥹 = @OG🥹'
      ).slice(0, 4000)
    )
    .setRequired(true);

  modal.addComponents(
    new ActionRowBuilder().addComponents(titleInput),
    new ActionRowBuilder().addComponents(descInput),
    new ActionRowBuilder().addComponents(rolesInput)
  );

  return modal;
}

// ==========================================
// FORTNITE THE END (1,000+ EMOJIS EN INGLÉS) & TUNGTUNG
// ==========================================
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
// FRASES DIVERTIDAS
// ==========================================
const ROAST_LINES = [
  'tiene el WiFi de una papa conectada a un microondas.',
  'es tan lento cargando que hasta el ping le dice "tú tranqui".',
  'le habla al micrófono apagado como si el chat lo escuchara.',
  'tiene más lag que un servidor de 2012 en hora pico.',
  'siempre dice "ya voy" y aparece tres días después.'
];

const VIBE_VERDICTS = [
  'Vibe legendaria de main character.',
  'Vibe tranquila de tomar café sin mirar el reloj.',
  'Vibe caótica pero con estilo.',
  'Vibe de modo ahorro de batería.',
  'Vibe de entrar a un call y no decir nada por 20 minutos.'
];

const EIGHT_BALL_ANSWERS = [
  'Sí, sin dudarlo.',
  'Probablemente sí, pero no hoy.',
  'Pregunta de nuevo después de comer algo.',
  'Ni en tus mejores sueños.',
  'Las estrellas dicen que sí.',
  'Muy dudoso, mejor ten plan B.',
  '100% confirmado por el consejo.'
];

const FORTUNE_LINES = [
  'Hoy te va a salir una racha buena si no apuestas todo de golpe.',
  'Alguien va a borrar un mensaje y tú vas a usar `/snipe`.',
  'Una idea rápida hoy se vuelve tu próximo proyecto favorito.',
  'No confíes en el 1% de batería; carga el celular.',
  'Hoy cae un buen momento para reírte en el chat.'
];

// ==========================================
// SLASH COMMANDS (GUILD + USER INSTALL)
// ==========================================
function applyInstallContexts(builder, allowExternal) {
  if (allowExternal) {
    return builder
      .setIntegrationTypes([
        ApplicationIntegrationType.GuildInstall,
        ApplicationIntegrationType.UserInstall
      ])
      .setContexts([
        InteractionContextType.Guild,
        InteractionContextType.BotDM,
        InteractionContextType.PrivateChannel
      ]);
  }
  return builder
    .setIntegrationTypes([ApplicationIntegrationType.GuildInstall])
    .setContexts([InteractionContextType.Guild]);
}

const commandBuilders = [
  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('a')
      .setDescription('Responde a'),
    USER_INSTALL_ALLOWED_COMMANDS.has('a')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('reaction_roles')
      .setDescription('Crea un panel de Reaction Roles con template (título, descripción, roles)'),
    false
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('rredit')
      .setDescription('Edita un panel de Reaction Roles existente con template (emoji = @rol)')
      .addStringOption((opt) =>
        opt
          .setName('message_id')
          .setDescription('ID del mensaje del panel de Reaction Roles a editar')
          .setRequired(true)
      ),
    false
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('instaroleadd')
      .setDescription('Configura el rol que se añade automáticamente cuando alguien se une al server')
      .addRoleOption((opt) =>
        opt
          .setName('role')
          .setDescription('Rol a dar automáticamente al entrar')
          .setRequired(false)
      )
      .addBooleanOption((opt) =>
        opt
          .setName('clear')
          .setDescription('Pon True para quitar el auto-rol configurado')
          .setRequired(false)
      ),
    false
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('videoannouncementsconfig')
      .setDescription('Configura canal de anuncios y enlaces de YouTube (revisa cada 10s sin repetir)')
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
    false
  ),

  // SNIPE (ÚLTIMAS 5 HORAS)
  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('snipe')
      .setDescription('Revisa los mensajes eliminados en este canal durante las últimas 5 horas')
      .addIntegerOption((opt) =>
        opt
          .setName('cantidad')
          .setDescription('Cuántos mensajes borrados mostrar (1 a 10, por defecto 1)')
          .setMinValue(1)
          .setMaxValue(10)
      ),
    false
  ),

  // GAMBLING
  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('balance')
      .setDescription('Revisa tus fichas de gambling')
      .addUserOption((opt) =>
        opt.setName('user').setDescription('Usuario a consultar')
      ),
    USER_INSTALL_ALLOWED_COMMANDS.has('balance')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('daily')
      .setDescription('Reclama tus fichas diarias de gambling'),
    USER_INSTALL_ALLOWED_COMMANDS.has('daily')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('coinflip')
      .setDescription('Apuesta fichas a cara o cruz (2x)')
      .addIntegerOption((opt) =>
        opt.setName('amount').setDescription('Cantidad a apostar').setRequired(true).setMinValue(1)
      )
      .addStringOption((opt) =>
        opt
          .setName('side')
          .setDescription('Elige cara o cruz')
          .setRequired(true)
          .addChoices(
            { name: 'Cara (heads)', value: 'heads' },
            { name: 'Cruz (tails)', value: 'tails' }
          )
      ),
    USER_INSTALL_ALLOWED_COMMANDS.has('coinflip')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('slots')
      .setDescription('Juega a la máquina tragamonedas y apuesta fichas')
      .addIntegerOption((opt) =>
        opt.setName('amount').setDescription('Cantidad a apostar').setRequired(true).setMinValue(1)
      ),
    USER_INSTALL_ALLOWED_COMMANDS.has('slots')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('dice')
      .setDescription('Tira un dado y apuesta fichas (sacando 4, 5 o 6 ganas)')
      .addIntegerOption((opt) =>
        opt.setName('amount').setDescription('Cantidad a apostar').setRequired(true).setMinValue(1)
      ),
    USER_INSTALL_ALLOWED_COMMANDS.has('dice')
  ),

  // 5 COMANDOS DIVERTIDOS (PARA TODOS)
  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('roast')
      .setDescription('Lanza un roast divertido a ti o a alguien')
      .addUserOption((opt) =>
        opt.setName('user').setDescription('A quién quieres rostizar')
      ),
    USER_INSTALL_ALLOWED_COMMANDS.has('roast')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('vibecheck')
      .setDescription('Revisa el vibe de alguien o tuyo')
      .addUserOption((opt) =>
        opt.setName('user').setDescription('Usuario a revisar')
      ),
    USER_INSTALL_ALLOWED_COMMANDS.has('vibecheck')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('8ball')
      .setDescription('Hazle una pregunta a la bola mágica')
      .addStringOption((opt) =>
        opt.setName('question').setDescription('Tu pregunta').setRequired(true)
      ),
    USER_INSTALL_ALLOWED_COMMANDS.has('8ball')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('ship')
      .setDescription('Mide el porcentaje de ship entre dos personas o cosas')
      .addStringOption((opt) =>
        opt.setName('first').setDescription('Primer nombre o @usuario').setRequired(true)
      )
      .addStringOption((opt) =>
        opt.setName('second').setDescription('Segundo nombre o @usuario').setRequired(true)
      ),
    USER_INSTALL_ALLOWED_COMMANDS.has('ship')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('fortune')
      .setDescription('Abre una galleta de la fortuna'),
    USER_INSTALL_ALLOWED_COMMANDS.has('fortune')
  ),

  // 5 COMANDOS OP
  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('opannounce')
      .setDescription('[OP] Envía un anuncio en formato embed')
      .addStringOption((opt) =>
        opt.setName('message').setDescription('Texto del anuncio').setRequired(true)
      )
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Canal destino (opcional)')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
      ),
    false
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('oppurge')
      .setDescription('[OP] Borra mensajes recientes en el canal')
      .addIntegerOption((opt) =>
        opt
          .setName('amount')
          .setDescription('Cantidad de mensajes (1-100)')
          .setRequired(true)
          .setMinValue(1)
          .setMaxValue(100)
      ),
    false
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('oplock')
      .setDescription('[OP] Bloquea el canal actual para @everyone'),
    false
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('opunlock')
      .setDescription('[OP] Desbloquea el canal actual para @everyone'),
    false
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('opslowmode')
      .setDescription('[OP] Cambia el slowmode del canal en segundos')
      .addIntegerOption((opt) =>
        opt
          .setName('seconds')
          .setDescription('Segundos de slowmode (0 para quitar)')
          .setRequired(true)
          .setMinValue(0)
          .setMaxValue(21600)
      ),
    false
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('opgivecoins')
      .setDescription('[OP] Da o quita fichas de gambling a un usuario')
      .addUserOption((opt) =>
        opt.setName('user').setDescription('Usuario').setRequired(true)
      )
      .addIntegerOption((opt) =>
        opt.setName('amount').setDescription('Cantidad (puede ser negativa para quitar)').setRequired(true)
      ),
    false
  ),

  // COMANDOS EXISTENTES
  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('nuke')
      .setDescription('Launch a tactical nuke countdown in this channel'),
    USER_INSTALL_ALLOWED_COMMANDS.has('nuke')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('fortnite')
      .setDescription('Recreates Fortnite Chapter 1 The End (Black Hole) event in English with 1,000+ emojis'),
    USER_INSTALL_ALLOWED_COMMANDS.has('fortnite')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('dm')
      .setDescription('Send a direct message to a user via the bot')
      .addUserOption((opt) =>
        opt.setName('user').setDescription('Recipient').setRequired(true)
      )
      .addStringOption((opt) =>
        opt.setName('message').setDescription('Message to send').setRequired(true)
      ),
    USER_INSTALL_ALLOWED_COMMANDS.has('dm')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('givecommandspermission')
      .setDescription('Grant or revoke permission for a user to run restricted commands')
      .addUserOption((opt) =>
        opt.setName('user').setDescription('Select the user')
      )
      .addStringOption((opt) =>
        opt.setName('username').setDescription('Username or User ID')
      ),
    false
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('tungtungmute')
      .setDescription('Says a tung tung phrase 2 seconds before timing out a user')
      .addUserOption((opt) =>
        opt.setName('user').setDescription('User to mute').setRequired(true)
      )
      .addIntegerOption((opt) =>
        opt.setName('minutes').setDescription('Timeout duration in minutes (default 5)')
      ),
    false
  )
];

const commandsJSON = commandBuilders.map((c) => c.toJSON());

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction]
});

client.once('ready', async () => {
  const panelsCount = Object.keys(persistedState.reactionPanels || {}).length;
  console.log(`Logged in as ${client.user.tag} | Panels cargados desde bot_data.json: ${panelsCount}`);
  startVideoWatcher10s();

  const rest = new REST({ version: '10' }).setToken(TOKEN);
  try {
    if (GUILD_ID) {
      await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commandsJSON });
      console.log(`Registered ${commandsJSON.length} commands in guild ${GUILD_ID}.`);
    } else {
      await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commandsJSON });
      console.log(`Registered ${commandsJSON.length} global commands (Guild + User Install).`);
    }
  } catch (err) {
    console.error('Error registering commands:', err);
  }
});

// ==========================================
// SNIPE LISTENERS (5 HORAS)
// ==========================================
client.on('messageDelete', (message) => {
  recordSnipedMessage(message, Date.now());
});

client.on('messageDeleteBulk', (messages) => {
  const now = Date.now();
  for (const msg of messages.values()) {
    recordSnipedMessage(msg, now);
  }
});

// ==========================================
// AUTO-ROL AL UNIRSE AL SERVIDOR (/instaroleadd)
// ==========================================
client.on('guildMemberAdd', async (member) => {
  if (!member || !member.guild) return;
  const roleId = persistedState.autoRoles[member.guild.id];
  if (!roleId) return;

  const role =
    member.guild.roles.cache.get(roleId) ||
    (await member.guild.roles.fetch(roleId).catch(() => null));
  if (!role) return;

  await member.roles.add(role, 'Auto-rol configurado con /instaroleadd').catch(() => {});
});

// ==========================================
// REACTION ROLES: DAR Y QUITAR ROLES AL REACCIONAR
// ==========================================
client.on('messageReactionAdd', async (reaction, user) => {
  if (user.bot) return;
  if (reaction.partial) await reaction.fetch().catch(() => null);
  const msg = reaction.message;
  if (!msg || !msg.guild) return;

  const panel = persistedState.reactionPanels[msg.id];
  if (!panel) return;

  const key = reaction.emoji.id || reaction.emoji.name;
  const mapping = panel.mappings.find((m) => m.emojiKey === key);
  if (!mapping) return;

  const member = await fetchFreshMember(msg.guild, user.id);
  if (member) await member.roles.add(mapping.roleId).catch(() => {});
});

client.on('messageReactionRemove', async (reaction, user) => {
  if (user.bot) return;
  if (reaction.partial) await reaction.fetch().catch(() => null);
  const msg = reaction.message;
  if (!msg || !msg.guild) return;

  const panel = persistedState.reactionPanels[msg.id];
  if (!panel) return;

  const key = reaction.emoji.id || reaction.emoji.name;
  const mapping = panel.mappings.find((m) => m.emojiKey === key);
  if (!mapping) return;

  const member = await fetchFreshMember(msg.guild, user.id);
  if (member) await member.roles.remove(mapping.roleId).catch(() => {});
});

// ==========================================
// INTERACCIONES (SLASH COMMANDS, MODALS, BOTONES)
// ==========================================
client.on('interactionCreate', async (interaction) => {
  const botInGuild = Boolean(
    interaction.guild && client.guilds.cache.has(interaction.guild.id)
  );
  const isExternalServer = !botInGuild;

  const actorMember = botInGuild
    ? await fetchFreshMember(interaction.guild, interaction.user.id)
    : null;

  if (interaction.isChatInputCommand()) {
    const cmd = interaction.commandName;

    if (cmd === 'a') {
      return interaction.reply({ content: 'a' }).catch(() => {});
    }

    if (isExternalServer && !USER_INSTALL_ALLOWED_COMMANDS.has(cmd)) {
      return interaction.reply({
        content: `🚫 El comando \`/${cmd}\` solo funciona en servidores donde el bot está invitado dentro.`,
        ephemeral: true
      });
    }

    // ==========================================
    // COMANDOS DIVERTIDOS (PARA TODOS)
    // ==========================================
    if (cmd === 'roast') {
      const target = interaction.options.getUser('user') || interaction.user;
      const line = ROAST_LINES[Math.floor(Math.random() * ROAST_LINES.length)];
      return interaction.reply({ content: `🔥 **${target}** ${line}` });
    }

    if (cmd === 'vibecheck') {
      const target = interaction.options.getUser('user') || interaction.user;
      const pct = Math.floor(Math.random() * 101);
      const verdict = VIBE_VERDICTS[Math.floor(Math.random() * VIBE_VERDICTS.length)];
      return interaction.reply({
        content: `✨ **Vibe Check** de **${target}**: **${pct}%** — *${verdict}*`
      });
    }

    if (cmd === '8ball') {
      const question = interaction.options.getString('question');
      const ans = EIGHT_BALL_ANSWERS[Math.floor(Math.random() * EIGHT_BALL_ANSWERS.length)];
      return interaction.reply({
        content: `🎱 **Pregunta:** ${question}\n**Respuesta:** *${ans}*`
      });
    }

    if (cmd === 'ship') {
      const first = interaction.options.getString('first');
      const second = interaction.options.getString('second');
      const pct = Math.floor(Math.random() * 101);
      const filled = Math.round(pct / 10);
      const bar = '❤️'.repeat(filled) + '🤍'.repeat(10 - filled);
      return interaction.reply({
        content: `💘 **Ship:** **${first}** + **${second}**\n${bar} **${pct}%**`
      });
    }

    if (cmd === 'fortune') {
      const f = FORTUNE_LINES[Math.floor(Math.random() * FORTUNE_LINES.length)];
      return interaction.reply({ content: `🥠 **Galleta de la fortuna:** *"${f}"*` });
    }

    // ==========================================
    // GAMBLING
    // ==========================================
    if (cmd === 'balance') {
      const target = interaction.options.getUser('user') || interaction.user;
      const acc = getUserEconomy(target.id);
      return interaction.reply({
        content: `🪙 **${target.username}** tiene **${acc.balance.toLocaleString()}** fichas.`
      });
    }

    if (cmd === 'daily') {
      const acc = getUserEconomy(interaction.user.id);
      const now = Date.now();
      const remaining = DAILY_COOLDOWN_MS - (now - acc.lastDaily);
      if (remaining > 0) {
        return interaction.reply({
          content: `⏳ Ya reclamaste tu recompensa diaria. Vuelve en **${formatTimeAgo(remaining)}**.`,
          ephemeral: true
        });
      }
      acc.lastDaily = now;
      acc.balance += DAILY_REWARD;
      saveState();
      return interaction.reply({
        content: `🎁 Reclamaste **+${DAILY_REWARD}** fichas. Balance actual: **${acc.balance.toLocaleString()}** fichas.`
      });
    }

    if (cmd === 'coinflip') {
      const amount = interaction.options.getInteger('amount');
      const side = interaction.options.getString('side');
      const acc = getUserEconomy(interaction.user.id);

      if (amount > acc.balance) {
        return interaction.reply({
          content: `❌ No tienes suficientes fichas. Tu balance es **${acc.balance.toLocaleString()}**.`,
          ephemeral: true
        });
      }

      const result = Math.random() < 0.5 ? 'heads' : 'tails';
      const label = result === 'heads' ? 'Cara' : 'Cruz';

      if (result === side) {
        acc.balance += amount;
        saveState();
        return interaction.reply({
          content: `🪙 Cayó **${label}**! Ganaste **+${amount.toLocaleString()}** fichas. Balance: **${acc.balance.toLocaleString()}**.`
        });
      } else {
        acc.balance -= amount;
        saveState();
        return interaction.reply({
          content: `🪙 Cayó **${label}**... Perdiste **-${amount.toLocaleString()}** fichas. Balance: **${acc.balance.toLocaleString()}**.`
        });
      }
    }

    if (cmd === 'slots') {
      const amount = interaction.options.getInteger('amount');
      const acc = getUserEconomy(interaction.user.id);

      if (amount > acc.balance) {
        return interaction.reply({
          content: `❌ No tienes suficientes fichas. Tu balance es **${acc.balance.toLocaleString()}**.`,
          ephemeral: true
        });
      }

      const symbols = ['🍒', '🍋', '💎', '🔔', '🍀'];
      const r1 = symbols[Math.floor(Math.random() * symbols.length)];
      const r2 = symbols[Math.floor(Math.random() * symbols.length)];
      const r3 = symbols[Math.floor(Math.random() * symbols.length)];

      let payout = 0;
      let outcomeText = `Perdiste **-${amount.toLocaleString()}** fichas.`;

      if (r1 === r2 && r2 === r3) {
        payout = amount * 4;
        outcomeText = `🎉 **¡JACKPOT TRIPLE!** Ganaste **+${payout.toLocaleString()}** fichas.`;
      } else if (r1 === r2 || r2 === r3 || r1 === r3) {
        payout = Math.max(1, Math.floor(amount * 1.5));
        outcomeText = `✨ **¡Par!** Ganaste **+${payout.toLocaleString()}** fichas.`;
      }

      acc.balance = acc.balance - amount + payout;
      saveState();

      return interaction.reply({
        content: `🎰 `[ ${r1} | ${r2} | ${r3} ]`\n${outcomeText} Balance actual: **${acc.balance.toLocaleString()}**.`
      });
    }

    if (cmd === 'dice') {
      const amount = interaction.options.getInteger('amount');
      const acc = getUserEconomy(interaction.user.id);

      if (amount > acc.balance) {
        return interaction.reply({
          content: `❌ No tienes suficientes fichas. Tu balance es **${acc.balance.toLocaleString()}**.`,
          ephemeral: true
        });
      }

      const roll = Math.floor(Math.random() * 6) + 1;
      if (roll >= 4) {
        const win = roll === 6 ? amount * 2 : amount;
        acc.balance += win;
        saveState();
        return interaction.reply({
          content: `🎲 Sacaste **${roll}**! Ganaste **+${win.toLocaleString()}** fichas. Balance: **${acc.balance.toLocaleString()}**.`
        });
      } else {
        acc.balance -= amount;
        saveState();
        return interaction.reply({
          content: `🎲 Sacaste **${roll}**... Perdiste **-${amount.toLocaleString()}** fichas. Balance: **${acc.balance.toLocaleString()}**.`
        });
      }
    }

    // ==========================================
    // SNIPE (ÚLTIMAS 5 HORAS)
    // ==========================================
    if (cmd === 'snipe') {
      const count = interaction.options.getInteger('cantidad') || 1;
      const now = Date.now();
      const validMessages = pruneExpiredSnipes(interaction.channelId, now);

      if (validMessages.length === 0) {
        return interaction.reply({
          content: '🕵️ No hay mensajes eliminados en las **últimas 5 horas** en este canal.',
          ephemeral: true
        });
      }

      const slice = validMessages.slice(0, count);
      const embed = new EmbedBuilder()
        .setTitle(`🕵️ Mensajes eliminados (últimas 5 horas) — ${slice.length}/${validMessages.length}`)
        .setColor(0x2b2d31)
        .setTimestamp();

      for (let i = 0; i < slice.length; i++) {
        const item = slice[i];
        const ago = formatTimeAgo(now - item.deletedAt);
        const attachLine = item.attachments.length
          ? `\n📎 Archivos: ${item.attachments.join(', ')}`
          : '';
        embed.addFields({
          name: `${i + 1}. ${item.authorTag} — hace ${ago}`,
          value: `${item.content.slice(0, 900)}${attachLine}`.slice(0, 1024),
          inline: false
        });
      }

      return interaction.reply({ embeds: [embed] });
    }

    // ==========================================
    // PERMISOS Y COMANDOS OP
    // ==========================================
    if (cmd === 'givecommandspermission') {
      if (!isPrimaryController(actorMember, interaction.user.id)) {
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
        syncGrantedUsersToState();
        return interaction.reply({
          content: `🔒 Command permission **revoked** for **${targetMember.user.username}** (\`${targetMember.id}\`).`,
          ephemeral: true
        });
      } else {
        grantedCommandUsers.add(targetMember.id);
        syncGrantedUsersToState();
        return interaction.reply({
          content: `🔓 Command permission **granted** to **${targetMember.user.username}** (\`${targetMember.id}\`).`,
          ephemeral: true
        });
      }
    }

    const restrictedCmds = new Set([
      'nuke',
      'dm',
      'tungtungmute',
      'videoannouncementsconfig',
      'reaction_roles',
      'rredit',
      'instaroleadd',
      'opannounce',
      'oppurge',
      'oplock',
      'opunlock',
      'opslowmode',
      'opgivecoins'
    ]);
    if (restrictedCmds.has(cmd) && !canUseRestrictedCommands(actorMember, interaction.user.id, isExternalServer)) {
      return interaction.reply({
        content: '🚫 You do not have permission to use restricted commands.',
        ephemeral: true
      });
    }

    if (cmd === 'opannounce') {
      const msgText = interaction.options.getString('message');
      const targetCh = interaction.options.getChannel('channel') || interaction.channel;
      if (!targetCh || !targetCh.isTextBased()) {
        return interaction.reply({ content: '❌ Canal inválido.', ephemeral: true });
      }
      const embed = new EmbedBuilder()
        .setTitle('📢 Anuncio OP')
        .setDescription(msgText)
        .setColor(0xfee75c)
        .setTimestamp();
      await targetCh.send({ embeds: [embed] }).catch(() => null);
      return interaction.reply({ content: `✅ Anuncio enviado en ${targetCh}.`, ephemeral: true });
    }

    if (cmd === 'oppurge') {
      const amount = interaction.options.getInteger('amount');
      if (!interaction.channel || !interaction.channel.isTextBased() || !interaction.channel.bulkDelete) {
        return interaction.reply({ content: '❌ No puedo borrar mensajes en este canal.', ephemeral: true });
      }
      const deleted = await interaction.channel.bulkDelete(amount, true).catch(() => null);
      return interaction.reply({
        content: `🧹 Borrados **${deleted ? deleted.size : 0}** mensajes.`,
        ephemeral: true
      });
    }

    if (cmd === 'oplock' || cmd === 'opunlock') {
      if (!interaction.channel || !interaction.guild || !interaction.channel.permissionOverwrites) {
        return interaction.reply({ content: '❌ No se puede modificar este canal.', ephemeral: true });
      }
      const lockState = cmd === 'oplock';
      await interaction.channel.permissionOverwrites
        .edit(interaction.guild.roles.everyone, { SendMessages: lockState ? false : null })
        .catch(() => null);
      return interaction.reply({
        content: lockState ? '🔒 Canal bloqueado para `@everyone`.' : '🔓 Canal desbloqueado para `@everyone`.'
      });
    }

    if (cmd === 'opslowmode') {
      const seconds = interaction.options.getInteger('seconds');
      if (!interaction.channel || !interaction.channel.setRateLimitPerUser) {
        return interaction.reply({ content: '❌ No se puede cambiar el slowmode aquí.', ephemeral: true });
      }
      await interaction.channel.setRateLimitPerUser(seconds).catch(() => null);
      return interaction.reply({
        content: `⏱️ Slowmode configurado en **${seconds}** segundo(s).`,
        ephemeral: true
      });
    }

    if (cmd === 'opgivecoins') {
      const user = interaction.options.getUser('user');
      const amount = interaction.options.getInteger('amount');
      const newBal = addUserBalance(user.id, amount);
      return interaction.reply({
        content: `🪙 Balance de **${user.username}** actualizado (${amount >= 0 ? `+${amount}` : amount}). Total: **${newBal.toLocaleString()}**.`,
        ephemeral: true
      });
    }

    if (cmd === 'instaroleadd') {
      const clearOpt = interaction.options.getBoolean('clear') || false;
      const roleOpt = interaction.options.getRole('role');

      if (clearOpt) {
        delete persistedState.autoRoles[interaction.guild.id];
        saveState();
        return interaction.reply({
          content: '🗑️ Auto-rol desactivado para este servidor.',
          ephemeral: true
        });
      }

      if (!roleOpt) {
        const currentRoleId = persistedState.autoRoles[interaction.guild.id];
        return interaction.reply({
          content: currentRoleId
            ? `ℹ️ Auto-rol actual al unirse: <@&${currentRoleId}>. Usa \`role:@rol\` para cambiarlo o \`clear:True\` para quitarlo.`
            : 'ℹ️ No hay ningún auto-rol configurado. Usa `/instaroleadd role:@rol` para configurarlo.',
          ephemeral: true
        });
      }

      persistedState.autoRoles[interaction.guild.id] = roleOpt.id;
      saveState();

      return interaction.reply({
        content: `✅ Listo: cuando alguien se una al servidor se le añadirá automáticamente el rol ${roleOpt}.`,
        ephemeral: true
      });
    }

    if (cmd === 'reaction_roles') {
      rrWizardSessions.set(interaction.user.id, {
        mode: 'create',
        guildId: interaction.guild.id,
        channelId: interaction.channel.id
      });

      const modal = buildReactionRolesModal('create');
      return interaction.showModal(modal);
    }

    if (cmd === 'rredit') {
      const messageId = interaction.options.getString('message_id').trim();
      const existing = persistedState.reactionPanels[messageId];

      if (!existing || existing.guildId !== interaction.guild.id) {
        return interaction.reply({
          content: '❌ No encontré ningún panel de Reaction Roles con ese `message_id` en este servidor.',
          ephemeral: true
        });
      }

      rrWizardSessions.set(interaction.user.id, {
        mode: 'edit',
        guildId: interaction.guild.id,
        channelId: existing.channelId,
        targetMessageId: messageId
      });

      const existingPairsText = existing.mappings
        .map((m) => `${m.emoji} = <@&${m.roleId}>`)
        .join('\n');

      const modal = buildReactionRolesModal('edit', {
        title: existing.title,
        description: existing.description,
        pairsText: existingPairsText
      });

      return interaction.showModal(modal);
    }

    if (cmd === 'videoannouncementsconfig') {
      await interaction.deferReply({ ephemeral: true });

      const targetChannel = interaction.options.getChannel('channel');
      const ytUrl = interaction.options.getString('youtube_url');

      const cfg = getGuildVideoConfig(interaction.guild.id);
      cfg.announcementChannelId = targetChannel.id;
      saveState();

      const addResult = await addYouTubeLinkToGuild(interaction.guild.id, ytUrl);
      const ui = buildVideoConfigUI(interaction.guild.id);

      return interaction.editReply({
        content: addResult.ok
          ? `✅ Configurado en ${targetChannel}. Solo anunciará **videos nuevos** (revisando cada 10s, sin repetir anteriores).`
          : `⚠️ Canal guardado en ${targetChannel}, pero: ${addResult.error}`,
        ...ui
      });
    }

    if (cmd === 'nuke') {
      if (!isExternalServer && interaction.channel && interaction.channel.isTextBased()) {
        const ch = interaction.channel;
        await interaction.reply({ content: '☢️ Tactical nuke sequence authorized!', ephemeral: true });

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

      await interaction.reply({ content: '☢️ **TACTICAL NUKE SEQUENCE INITIATED**' });

      await sleep(2000);
      await interaction.followUp('tactical nuke incoming').catch(() => {});

      await sleep(4000);
      await interaction.followUp('Starting nuke countdown\n1...\n2...\n3...\n4...\n5...').catch(() => {});

      await sleep(1000);
      const nukeBurst = Array(380).fill('NUKE').join(' ').slice(0, 1990);
      await interaction.followUp(nukeBurst).catch(() => {});
      return;
    }

    if (cmd === 'fortnite') {
      const sendPublic = async (payload) => {
        if (!isExternalServer && interaction.channel && interaction.channel.isTextBased()) {
          return interaction.channel.send(payload).catch(() => {});
        }
        return interaction.followUp(payload).catch(() => {});
      };

      await interaction.reply({
        content: '🌌 **FORTNITE — THE END (BLACK HOLE)** 🕳️ Launching 1,000+ emoji recreation...'
      });

      const scene1 = emojiGrid(16, 18, ['🚀', '💥', '⚡', '🌌', '🔥', '☄️']);
      await sendPublic(
        `🚀💥 **ROCKETS IGNITE & RIFT SKY TEARS OPEN!** Multiple rockets streak through the sky...\n${scene1}`
      );
      await sleep(1800);

      const scene2 = emojiGrid(16, 18, ['☄️', '🌀', '🔮', '⚡', '💥', '🌟']);
      await sendPublic(
        `☄️🔮 **METEOR STRIKES THE ZERO POINT!** Reality warps in a blinding shockwave...\n${scene2}`
      );
      await sleep(1800);

      const scene3 = emojiGrid(16, 18, ['🌪️', '🏝️', '🌊', '🏠', '🌲', '💨']);
      await sendPublic(
        `🌪️🏝️ **THE ISLAND IS SUCKED INTO THE VORTEX!** Terrain, buildings, and oceans spiral inward...\n${scene3}`
      );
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

      await sendPublic({ embeds: [embed] });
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
      const senderName = actorMember?.displayName || interaction.user.globalName || interaction.user.username;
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

  if (interaction.isModalSubmit()) {
    if (interaction.customId === 'rr_template_modal') {
      await interaction.deferReply({ ephemeral: true });

      const session = rrWizardSessions.get(interaction.user.id);
      if (!session || !interaction.guild) {
        return interaction.editReply({ content: '❌ Sesión expirada. Vuelve a ejecutar `/reaction_roles`.' });
      }

      const title = interaction.fields.getTextInputValue('rr_title').trim();
      const description = interaction.fields.getTextInputValue('rr_description').trim();
      const rawPairs = interaction.fields.getTextInputValue('rr_pairs');

      const { mappings, errors } = await parseEmojiRoleLines(interaction.guild, rawPairs);

      if (mappings.length === 0) {
        return interaction.editReply({
          content:
            `❌ No pude leer ningún par válido.\nUsa una línea por rol así:\n` +
            `\`🎉 = @announcement🎉\`\n\`👀 = @sneak peaks👀\`\n\`🥹 = @OG🥹\`\n\n` +
            (errors.length ? `Detalles:\n${errors.join('\n')}` : '')
        });
      }

      const embed = buildReactionRoleEmbed(title, description, mappings);

      if (session.mode === 'create') {
        const targetChannel = interaction.guild.channels.cache.get(session.channelId);
        if (!targetChannel || !targetChannel.isTextBased()) {
          return interaction.editReply({ content: '❌ No pude acceder al canal.' });
        }

        const panelMsg = await targetChannel.send({ embeds: [embed] }).catch(() => null);
        if (!panelMsg) {
          return interaction.editReply({ content: '❌ No pude enviar el mensaje de Reaction Roles.' });
        }

        for (const m of mappings) {
          await panelMsg.react(m.emoji).catch(() => {});
        }

        persistedState.reactionPanels[panelMsg.id] = {
          guildId: interaction.guild.id,
          channelId: targetChannel.id,
          title,
          description,
          mappings
        };
        saveState();
        rrWizardSessions.delete(interaction.user.id);

        return interaction.editReply({
          content:
            `✅ Panel creado con **${mappings.length}** rol(es) (guardado en \`bot_data.json\` para no tener que rehacerlo al actualizar).` +
            (errors.length ? `\n⚠️ Líneas omitidas:\n${errors.join('\n')}` : '')
        });
      }

      if (session.mode === 'edit') {
        const targetChannel = interaction.guild.channels.cache.get(session.channelId);
        const panelMsg = targetChannel
          ? await targetChannel.messages.fetch(session.targetMessageId).catch(() => null)
          : null;

        if (!panelMsg) {
          return interaction.editReply({ content: '❌ No encontré el mensaje original para editarlo.' });
        }

        await panelMsg.edit({ embeds: [embed] }).catch(() => {});
        await panelMsg.reactions.removeAll().catch(() => {});
        for (const m of mappings) {
          await panelMsg.react(m.emoji).catch(() => {});
        }

        persistedState.reactionPanels[panelMsg.id] = {
          guildId: interaction.guild.id,
          channelId: targetChannel.id,
          title,
          description,
          mappings
        };
        saveState();
        rrWizardSessions.delete(interaction.user.id);

        return interaction.editReply({
          content:
            `✅ Panel actualizado con **${mappings.length}** rol(es).` +
            (errors.length ? `\n⚠️ Líneas omitidas:\n${errors.join('\n')}` : '')
        });
      }
    }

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
        content: `✅ Agregado: **${res.url}** (videos actuales marcados como vistos para anunciar solo los nuevos).`,
        ...ui
      });
    }
  }

  if (interaction.isButton() && interaction.customId.startsWith('yt_add_btn_')) {
    if (!canUseRestrictedCommands(actorMember, interaction.user.id, isExternalServer)) {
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
});

client.login(TOKEN);
