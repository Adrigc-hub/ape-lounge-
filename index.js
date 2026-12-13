const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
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
  StringSelectMenuBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ChannelType,
  ActivityType,
  MessageFlags
} = require('discord.js');
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  NoSubscriberBehavior
} = require('@discordjs/voice');

const TOKEN = process.env.TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const PORT = process.env.PORT || 3000;
const DASHBOARD_URL =
  process.env.DASHBOARD_URL ||
  (process.env.RAILWAY_PUBLIC_DOMAIN
    ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`
    : `http://localhost:${PORT}`);
const DASHBOARD_PASS = process.env.DASHBOARD_PASS || 'apelounge2026';

if (!TOKEN || !CLIENT_ID) {
  console.error('Missing TOKEN or CLIENT_ID environment variables.');
  process.exit(1);
}

// ==========================================
// LIVE ROLE & PERMISSION DETECTION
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
  return await guild.members.fetch({ user: userId, force: true }).catch(() => guild.members.cache.get(userId) || null);
}

function hasAuthorizedRoleOrPerm(member) {
  if (!member) return false;
  if (member.guild && member.guild.ownerId === member.id) return true;

  const hasNamedRole = member.roles?.cache?.some(role =>
    ALLOWED_STAFF_ROLES.includes(role.name.toLowerCase().trim())
  );
  if (hasNamedRole) return true;

  return OP_DISCORD_PERMS.some(perm => member.permissions?.has(perm));
}

// ==========================================
// EMOJI NORMALIZER & ROLE QUEUE
// ==========================================
function normalizeEmoji(raw) {
  if (!raw) return '';
  return String(raw).replace(/\uFE0F/g, '').trim();
}

const roleQueue = [];
let processingQueue = false;

function enqueueRoleAction(taskFn) {
  return new Promise((resolve) => {
    roleQueue.push({ taskFn, resolve });
    drainRoleQueue();
  });
}

async function drainRoleQueue() {
  if (processingQueue) return;
  processingQueue = true;

  while (roleQueue.length > 0) {
    const { taskFn, resolve } = roleQueue.shift();
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await taskFn();
        break;
      } catch (err) {
        const waitMs = err?.retryAfter ? Number(err.retryAfter) * 1000 + 250 : attempt * 450;
        if (attempt < 3) await new Promise(r => setTimeout(r, waitMs));
      }
    }
    await new Promise(r => setTimeout(r, 150));
    resolve(true);
  }

  processingQueue = false;
}

// ==========================================
// VOICE SOUND PLAYER HELPER
// ==========================================
function resolveSoundFile(soundName) {
  const candidates = [
    path.join(__dirname, 'sfx', `${soundName}.mp3`),
    path.join(__dirname, 'sfx', `${soundName}.ogg`),
    path.join(__dirname, 'sfx', `${soundName}.wav`),
    path.join(__dirname, 'sfx', 'nuke.mp3')
  ];
  return candidates.find(p => fs.existsSync(p)) || null;
}

async function playVcSound(vc, guild, soundName = 'nuke') {
  const audioPath = resolveSoundFile(soundName);
  if (!audioPath) {
    return { ok: false, error: `No se encontró audio en ./sfx/${soundName}.mp3 ni ./sfx/nuke.mp3.` };
  }

  const connection = joinVoiceChannel({
    channelId: vc.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator
  });

  const player = createAudioPlayer({
    behaviors: { noSubscriber: NoSubscriberBehavior.Play }
  });

  const resource = createAudioResource(audioPath);
  connection.subscribe(player);
  player.play(resource);

  await new Promise((resolve) => {
    const onIdle = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      resolve();
    };
    const cleanup = () => {
      player.off(AudioPlayerStatus.Idle, onIdle);
      player.off('error', onError);
    };
    player.once(AudioPlayerStatus.Idle, onIdle);
    player.once('error', onError);
    setTimeout(() => {
      cleanup();
      resolve();
    }, 20000);
  });

  setTimeout(() => {
    if (connection.state.status !== 'destroyed') {
      connection.destroy();
    }
  }, 1200);

  return { ok: true };
}

// ==========================================
// LIGHTWEIGHT JSON DATABASE
// ==========================================
const DB_FILE = './data.json';

function loadDB() {
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify({ guilds: {} }, null, 2));
  }
  return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
}

function saveDB(db) {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function normalizeCreatorAlerts(ca = {}) {
  const channels = [];
  if (Array.isArray(ca.channels)) {
    for (const item of ca.channels) {
      if (!item || !item.url) continue;
      channels.push({
        platform: item.platform === 'tiktok' ? 'tiktok' : 'youtube',
        url: String(item.url).trim(),
        lastVideoId: String(item.lastVideoId || '').trim()
      });
    }
  }
  if (channels.length === 0) {
    if (ca.youtubeUrl) {
      channels.push({
        platform: 'youtube',
        url: String(ca.youtubeUrl).trim(),
        lastVideoId: String(ca.lastYouTubeVideoId || '').trim()
      });
    }
    if (ca.tiktokUrl) {
      channels.push({
        platform: 'tiktok',
        url: String(ca.tiktokUrl).trim(),
        lastVideoId: ''
      });
    }
  }

  return {
    channelId: ca.channelId || null,
    channels,
    autoCheckEnabled: ca.autoCheckEnabled !== false,
    defaultMessage: ca.defaultMessage || '🎬 **{creator}** just posted a new video on **{platform}**! Watch it here: {url}'
  };
}

function getGuildConfig(db, guildId) {
  if (!db.guilds[guildId]) {
    db.guilds[guildId] = {
      disabledCommands: [],
      botProfile: {
        nickname: '',
        statusText: 'Ape Lounge • /help'
      },
      plugins: {
        leveling: true,
        moderation: true,
        reactionRoles: true,
        welcomer: true,
        tickets: true,
        applications: true,
        logging: true,
        customCommands: true,
        creatorAlerts: true
      },
      leveling: {
        xpPerMessage: 20,
        announceLevelUp: true,
        users: {}
      },
      welcomer: {
        channelId: null,
        welcomeMessage: '👋 Welcome {user} to **{server}**! You are member **#{count}**.',
        goodbyeMessage: '🚪 **{user}** left **{server}**.'
      },
      logging: {
        channelId: null
      },
      tickets: {
        categoryId: null,
        supportRoleName: 'Staff',
        counter: 0,
        openTickets: {}
      },
      creatorAlerts: {
        channelId: null,
        channels: [],
        autoCheckEnabled: true,
        defaultMessage: '🎬 **{creator}** just posted a new video on **{platform}**! Watch it here: {url}'
      },
      customCommands: {
        rules: '📜 Follow Discord ToS, respect staff, and keep chats clean!',
        ip: '🌐 Check #announcements for the latest server info!'
      },
      automod: {
        enabled: true,
        timeoutMinutes: 10,
        badWords: [
          'fuck', 'shit', 'bitch', 'asshole', 'nigga', 'faggot', 'retard', 'cunt', 'whore', 'slut'
        ],
        strikes: {}
      },
      applications: {
        open: true,
        reviewChannelId: null,
        templates: {
          staff: {
            label: 'Staff / Moderator',
            description: 'Help moderate and keep the community safe',
            questions: [
              'Why do you want to join the Staff team?',
              'What Discord moderation experience do you have?',
              'How many hours per day can you be active?',
              'How would you handle an argument between two members?'
            ]
          },
          betatester: {
            label: 'Beta Tester',
            description: 'Test upcoming builds early and report bugs',
            questions: [
              'Which device do you use (PC, Android, iOS, VR)?',
              'Why do you want to become a Beta Tester?',
              'Can you record clips and write clear bug reports?',
              'How much time per week can you dedicate to testing?'
            ]
          }
        }
      },
      warns: {},
      notes: {},
      todos: {},
      messageCounts: {},
      inviteCounts: {},
      reactionRoles: {}
    };
    saveDB(db);
  } else {
    const g = db.guilds[guildId];
    g.botProfile = g.botProfile || { nickname: '', statusText: 'Ape Lounge • /help' };
    g.plugins = {
      leveling: true,
      moderation: true,
      reactionRoles: true,
      welcomer: true,
      tickets: true,
      applications: true,
      logging: true,
      customCommands: true,
      creatorAlerts: true,
      ...(g.plugins || {})
    };
    g.leveling = g.leveling || { xpPerMessage: 20, announceLevelUp: true, users: {} };
    g.leveling.users = g.leveling.users || {};
    g.welcomer = g.welcomer || {
      channelId: null,
      welcomeMessage: '👋 Welcome {user} to **{server}**! You are member **#{count}**.',
      goodbyeMessage: '🚪 **{user}** left **{server}**.'
    };
    g.logging = g.logging || { channelId: null };
    g.tickets = g.tickets || { categoryId: null, supportRoleName: 'Staff', counter: 0, openTickets: {} };
    g.tickets.openTickets = g.tickets.openTickets || {};
    g.creatorAlerts = normalizeCreatorAlerts(g.creatorAlerts);
    g.customCommands = g.customCommands || {};
    g.notes = g.notes || {};
    g.todos = g.todos || {};
    g.messageCounts = g.messageCounts || {};
    g.inviteCounts = g.inviteCounts || {};
    const rr = g.reactionRoles || {};
    for (const [msgId, val] of Object.entries(rr)) {
      if (val && !val.roles) {
        rr[msgId] = {
          channelId: null,
          title: 'Choose Your Roles',
          description: 'React below to automatically receive your roles:',
          roles: val
        };
      }
    }
  }
  return db.guilds[guildId];
}

async function sendAuditLog(guild, cfg, title, description, color = 0x2dd4bf) {
  if (!cfg.plugins?.logging || !cfg.logging?.channelId) return;
  const ch = guild.channels.cache.get(cfg.logging.channelId);
  if (!ch || !ch.isTextBased()) return;
  const embed = new EmbedBuilder()
    .setTitle(title)
    .setDescription(description)
    .setColor(color)
    .setTimestamp();
  await ch.send({ embeds: [embed] }).catch(() => {});
}

// ==========================================
// CREATOR ALERTS (MULTI-CHANNEL + YOUTUBE AUTO-MONITOR 60s)
// ==========================================
function decodeXml(str = '') {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function formatCreatorUrl(platform, rawInput = '') {
  const clean = String(rawInput).trim();
  if (!clean) return '';
  if (/^https?:\/\//i.test(clean)) return clean;
  const handle = clean.replace(/^@/, '');
  if (!handle) return '';
  return platform === 'tiktok'
    ? `https://www.tiktok.com/@${handle}`
    : `https://www.youtube.com/@${handle}`;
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
  });
  if (!resp.ok) return null;
  const html = await resp.text();

  const idMatch =
    html.match(/"channelId":"(UC[\w-]{20,})"/) ||
    html.match(/\/channel\/(UC[\w-]{20,})/) ||
    html.match(/data-channel-external-id="(UC[\w-]{20,})"/);

  return idMatch ? idMatch[1] : null;
}

async function fetchLatestYouTubeVideo(youtubeInput) {
  const channelId = await resolveYouTubeChannelId(youtubeInput);
  if (!channelId) return null;

  const feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
  const resp = await fetch(feedUrl, {
    headers: { 'User-Agent': 'Mozilla/5.0', 'Cache-Control': 'no-cache' }
  });
  if (!resp.ok) return null;

  const xml = await resp.text();
  const entryMatch = xml.match(/<entry>([\s\S]*?)<\/entry>/i);
  if (!entryMatch) return null;

  const entry = entryMatch[1];
  const videoId = (entry.match(/<yt:videoId>([^<]+)<\/yt:videoId>/i) || [])[1]?.trim();
  const rawTitle = (entry.match(/<title>([\s\S]*?)<\/title>/i) || [])[1]?.trim() || 'New YouTube Video';
  const link = (entry.match(/<link[^>]*href="([^"]+)"/i) || [])[1]?.trim() || (videoId ? `https://youtu.be/${videoId}` : '');

  if (!videoId || !link) return null;

  return {
    videoId,
    title: decodeXml(rawTitle),
    url: link
  };
}

async function publishVideoAlert(guild, cfg, platform, videoTitle, videoUrl, customNote = '', sourceUrlOverride = '') {
  const targetChId = cfg.creatorAlerts?.channelId;
  const channel = targetChId ? guild.channels.cache.get(targetChId) : null;
  if (!channel || !channel.isTextBased()) {
    return { ok: false, error: 'Select a valid announcement channel in the Creator Alerts section of the dashboard first.' };
  }

  const isYT = platform.toLowerCase() === 'youtube';
  const matchedEntry = (cfg.creatorAlerts?.channels || []).find(
    c => c.platform === (isYT ? 'youtube' : 'tiktok') && c.url
  );
  const creatorLink = sourceUrlOverride
    ? formatCreatorUrl(isYT ? 'youtube' : 'tiktok', sourceUrlOverride)
    : matchedEntry
      ? formatCreatorUrl(isYT ? 'youtube' : 'tiktok', matchedEntry.url)
      : (isYT ? 'https://youtube.com' : 'https://tiktok.com');

  const template = cfg.creatorAlerts.defaultMessage || '🎬 **{creator}** just posted a new video on **{platform}**! Watch it here: {url}';
  const formatted = template
    .replace(/\{creator\}/gi, guild.name)
    .replace(/\{platform\}/gi, isYT ? 'YouTube' : 'TikTok')
    .replace(/\{title\}/gi, videoTitle || 'New Video')
    .replace(/\{url\}/gi, videoUrl || creatorLink);

  const embed = new EmbedBuilder()
    .setTitle(`${isYT ? '▶️' : '🎵'} New ${isYT ? 'YouTube' : 'TikTok'} Video: ${videoTitle || 'Check it out!'}`)
    .setDescription(`${formatted}${customNote ? `\n\n💬 *${customNote}*` : ''}`)
    .setColor(isYT ? 0xFF0000 : 0x2dd4bf)
    .setTimestamp();

  const row = new ActionRowBuilder();
  if (videoUrl && /^https?:\/\//i.test(videoUrl)) {
    row.addComponents(
      new ButtonBuilder()
        .setLabel(`Watch on ${isYT ? 'YouTube' : 'TikTok'}`)
        .setStyle(ButtonStyle.Link)
        .setURL(videoUrl)
    );
  }
  if (creatorLink && /^https?:\/\//i.test(creatorLink)) {
    row.addComponents(
      new ButtonBuilder()
        .setLabel(isYT ? 'YouTube Channel' : 'TikTok Profile')
        .setStyle(ButtonStyle.Link)
        .setURL(creatorLink)
    );
  }

  await channel.send({
    embeds: [embed],
    components: row.components.length ? [row] : []
  });

  return { ok: true, channel };
}

async function checkGuildYouTubeAutoAlert(guild) {
  const db = loadDB();
  const cfg = getGuildConfig(db, guild.id);
  const ca = cfg.creatorAlerts;

  if (!cfg.plugins?.creatorAlerts || !ca?.autoCheckEnabled || !ca?.channelId) {
    return { checked: false, postedCount: 0, initializedCount: 0 };
  }

  const ytChannels = (ca.channels || []).filter(c => c.platform === 'youtube' && c.url);
  if (ytChannels.length === 0) return { checked: false, postedCount: 0, initializedCount: 0 };

  let dirty = false;
  let postedCount = 0;
  let initializedCount = 0;
  let lastLatest = null;

  for (const item of ytChannels) {
    try {
      const latest = await fetchLatestYouTubeVideo(item.url);
      if (!latest) continue;
      lastLatest = latest;

      if (!item.lastVideoId) {
        item.lastVideoId = latest.videoId;
        dirty = true;
        initializedCount++;
        continue;
      }

      if (latest.videoId !== item.lastVideoId) {
        item.lastVideoId = latest.videoId;
        dirty = true;
        postedCount++;
        await publishVideoAlert(guild, cfg, 'youtube', latest.title, latest.url, 'Auto-detected new upload', item.url);
      }
    } catch {
      // Ignore single feed error so other channels still get checked
    }
  }

  if (dirty) saveDB(db);
  return { checked: true, postedCount, initializedCount, totalChannels: ytChannels.length, latest: lastLatest };
}

let creatorMonitorStarted = false;
function startAutoCreatorMonitor() {
  if (creatorMonitorStarted) return;
  creatorMonitorStarted = true;

  const runAll = async () => {
    for (const guild of client.guilds.cache.values()) {
      await checkGuildYouTubeAutoAlert(guild);
    }
  };

  setTimeout(runAll, 5000);
  setInterval(runAll, 60 * 1000);
}

function resolveRoleFromInput(guild, roleRaw) {
  if (!roleRaw) return null;
  const clean = String(roleRaw).trim().replace(/^@/, '').replace(/[<@&>]/g, '');
  return (
    guild.roles.cache.get(clean) ||
    guild.roles.cache.find(r => r.name.toLowerCase() === clean.toLowerCase()) ||
    null
  );
}

function parseRolePairs(guild, pairsText) {
  const roleMap = {};
  const lines = [];

  for (const rawLine of String(pairsText || '').split('\n')) {
    if (!rawLine.includes('=')) continue;
    const [emojiRaw, roleRaw] = rawLine.split('=').map(s => s.trim());
    const normEmoji = normalizeEmoji(emojiRaw);
    const role = resolveRoleFromInput(guild, roleRaw);
    if (normEmoji && role) {
      roleMap[normEmoji] = role.id;
      lines.push(`${emojiRaw} -> ${role}`);
    }
  }

  return { roleMap, lines };
}

function toRoman(num) {
  if (!Number.isInteger(num) || num < 1 || num > 3999) return null;
  const vals = [
    [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'],
    [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'],
    [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']
  ];
  let n = num;
  let out = '';
  for (const [v, sym] of vals) {
    while (n >= v) {
      out += sym;
      n -= v;
    }
  }
  return out;
}

function xpForNextLevel(level) {
  return 100 + level * 75;
}

// ==========================================
// SLASH COMMANDS (+20 VC TROLL COMMANDS + /nuke)
// ==========================================
const VC_TROLL_SPECS = [
  { name: 'siren', desc: 'Toca una sirena en el VC', msg: '🚨 **¡SIRENA ACTIVADA EN EL VC!**' },
  { name: 'jumpscare', desc: 'Asusta a los del VC con sonido', msg: '👻 **¡BOO!**' },
  { name: 'airhorn', desc: 'Toca una bocina de aire en el VC', msg: '📣 **¡AIRHORN!**' },
  { name: 'bruh', desc: 'Toca sonido bruh en el VC', msg: '😐 **BRUH.**' },
  { name: 'vineboom', desc: 'Toca vine boom en el VC', msg: '🪨 **BOOM.**' },
  { name: 'bonk', desc: 'Da un bonk sonoro en el VC', msg: '🏏 **¡BONK!**' },
  { name: 'sus', desc: 'Toca sonido sus en el VC', msg: '👀 **SUS...**' },
  { name: 'metalpipe', desc: 'Toca caída de tubo metálico en el VC', msg: '🔩 **¡CLANG!**' },
  { name: 'windowsxp', desc: 'Toca sonido de error/apagado de Windows en VC', msg: '🪟 **Windows encontró un problema.**' },
  { name: 'dialup', desc: 'Toca sonido de módem dial-up en VC', msg: '📠 **Conectando a internet...**' },
  { name: 'alarm', desc: 'Activa alarma en el VC', msg: '⏰ **¡ALARMA!**' },
  { name: 'dramatic', desc: 'Golpe dramático en el VC', msg: '🎭 **¡QUÉ DRAMA!**' },
  { name: 'fart', desc: 'Sonido de broma en el VC', msg: '💨 **Ups...**' },
  { name: 'crickets', desc: 'Sonido de grillos incómodos en el VC', msg: '🦗 **...**' },
  { name: 'sadviolin', desc: 'Violín triste en el VC', msg: '🎻 **Qué triste...**' },
  { name: 'tada', desc: 'Sonido ta-da en el VC', msg: '🎉 **¡Ta-da!**' },
  { name: 'oof', desc: 'Sonido oof en el VC', msg: '💥 **OOF.**' },
  { name: 'animewow', desc: 'Sonido anime wow en el VC', msg: '✨ **¡WOOOW!**' },
  { name: 'rickroll', desc: 'Troleo clásico en el VC', msg: '🎶 **¡Te trolearon!**' },
  { name: 'vcspam', desc: 'Manda una broma en el chat del VC tras sonar', msg: '🤡 **Troleo en VC completado.**' }
];

const commandBuilders = [
  new SlashCommandBuilder().setName('dashboard').setDescription('Open the Ape Lounge Web Dashboard (OP only)'),

  new SlashCommandBuilder().setName('nuke').setDescription('Reproduce audio nuclear en VC y envía 50 NUKE en un solo mensaje'),
  ...VC_TROLL_SPECS.map(spec =>
    new SlashCommandBuilder().setName(spec.name).setDescription(spec.desc)
  ),

  new SlashCommandBuilder().setName('creator').setDescription('Show linked YouTube and TikTok accounts'),
  new SlashCommandBuilder()
    .setName('video-alert')
    .setDescription('Announce a new YouTube or TikTok video in the configured channel (OP only)')
    .addStringOption(opt =>
      opt.setName('platform').setDescription('YouTube or TikTok').setRequired(true)
        .addChoices({ name: 'YouTube', value: 'youtube' }, { name: 'TikTok', value: 'tiktok' })
    )
    .addStringOption(opt => opt.setName('title').setDescription('Video title').setRequired(true))
    .addStringOption(opt => opt.setName('url').setDescription('Direct video link (https://...)').setRequired(true))
    .addStringOption(opt => opt.setName('note').setDescription('Optional extra message')),

  new SlashCommandBuilder()
    .setName('rank')
    .setDescription('Check your Arcane-style level, XP, and progress bar')
    .addUserOption(opt => opt.setName('user').setDescription('Member to inspect')),
  new SlashCommandBuilder().setName('leaderboard').setDescription('Top 10 highest level members in the server'),
  new SlashCommandBuilder()
    .setName('setxp')
    .setDescription('Set XP for a member (OP only)')
    .addUserOption(opt => opt.setName('user').setDescription('Target member').setRequired(true))
    .addIntegerOption(opt => opt.setName('xp').setDescription('XP amount').setRequired(true)),
  new SlashCommandBuilder()
    .setName('resetxp')
    .setDescription('Reset XP and level for a member (OP only)')
    .addUserOption(opt => opt.setName('user').setDescription('Target member').setRequired(true)),

  new SlashCommandBuilder()
    .setName('ticket-panel')
    .setDescription('Create a Tickety support button panel in this channel (OP only)')
    .addStringOption(opt => opt.setName('title').setDescription('Panel title'))
    .addStringOption(opt => opt.setName('description').setDescription('Panel instructions')),
  new SlashCommandBuilder().setName('ticket-close').setDescription('Close the current ticket channel (OP or Ticket Owner)'),
  new SlashCommandBuilder()
    .setName('ticket-add')
    .setDescription('Add a user to the current ticket channel (OP only)')
    .addUserOption(opt => opt.setName('user').setDescription('User to add').setRequired(true)),

  new SlashCommandBuilder()
    .setName('reaction-roles')
    .setDescription('Create a reaction role panel in this channel (OP only)')
    .addStringOption(opt =>
      opt.setName('template')
        .setDescription('Choose a quick template or custom panel')
        .setRequired(true)
        .addChoices(
          { name: 'Custom (write your own text and emojis)', value: 'custom' },
          { name: 'Template: Notifications (Announcements / Events / Updates)', value: 'notif' },
          { name: 'Template: Platforms (PC / Mobile / VR)', value: 'platform' }
        )
    ),
  new SlashCommandBuilder().setName('edit-reaction-roles').setDescription('Pick and edit a reaction role panel from this channel (OP only)'),
  new SlashCommandBuilder()
    .setName('tag')
    .setDescription('Run a Carl-bot / Sapphire custom command tag')
    .addStringOption(opt => opt.setName('name').setDescription('Tag name (e.g. rules, ip)').setRequired(true)),
  new SlashCommandBuilder().setName('tags').setDescription('List all custom command tags in this server'),

  new SlashCommandBuilder().setName('apply').setDescription('Submit an application (Staff, Beta Tester, etc.)'),

  new SlashCommandBuilder()
    .setName('invites')
    .setDescription('See how many people joined thanks to you or another user')
    .addUserOption(opt => opt.setName('user').setDescription('User to check')),
  new SlashCommandBuilder().setName('inviteleaderboard').setDescription('Top 10 inviters in this server'),
  new SlashCommandBuilder()
    .setName('addinvites')
    .setDescription('Add bonus tracked invites to a user (OP only)')
    .addUserOption(opt => opt.setName('user').setDescription('Target user').setRequired(true))
    .addIntegerOption(opt => opt.setName('amount').setDescription('Invites to add').setRequired(true)),
  new SlashCommandBuilder()
    .setName('resetinvites')
    .setDescription('Reset tracked invites for a user (OP only)')
    .addUserOption(opt => opt.setName('user').setDescription('Target user').setRequired(true)),
  new SlashCommandBuilder()
    .setName('messages')
    .setDescription('See how many messages you or another user has written')
    .addUserOption(opt => opt.setName('user').setDescription('User to check')),
  new SlashCommandBuilder().setName('msgleaderboard').setDescription('Top 10 most active chatters in this server'),

  new SlashCommandBuilder().setName('members').setDescription('Show total members, humans, and bots in this server'),
  new SlashCommandBuilder().setName('membercount').setDescription('Quick member count summary'),
  new SlashCommandBuilder().setName('serverstats').setDescription('Show complete server statistics'),
  new SlashCommandBuilder().setName('uptime').setDescription('Show how long Ape Lounge has been running'),
  new SlashCommandBuilder().setName('invitebot').setDescription('Get the invite link for Ape Lounge'),
  new SlashCommandBuilder()
    .setName('rolecheck')
    .setDescription('Inspect a member\'s roles and OP permission status')
    .addUserOption(opt => opt.setName('user').setDescription('Member to check')),
  new SlashCommandBuilder().setName('perms').setDescription('Check your permissions in this channel'),
  new SlashCommandBuilder()
    .setName('whois')
    .setDescription('Full profile card of a member (XP, Invites, Messages, Warns)')
    .addUserOption(opt => opt.setName('user').setDescription('Member to inspect')),
  new SlashCommandBuilder().setName('help').setDescription('Show all available bot commands'),
  new SlashCommandBuilder().setName('ping').setDescription('Check bot latency and API response time'),
  new SlashCommandBuilder().setName('botping').setDescription('Detailed latency & heartbeat report'),
  new SlashCommandBuilder().setName('serverinfo').setDescription('Display detailed information about this server'),
  new SlashCommandBuilder().setName('botinfo').setDescription('Display bot stats and uptime'),
  new SlashCommandBuilder()
    .setName('userinfo')
    .setDescription('Display detailed information about a user')
    .addUserOption(opt => opt.setName('user').setDescription('User to inspect')),
  new SlashCommandBuilder()
    .setName('avatar')
    .setDescription('Get the high-res avatar of a user')
    .addUserOption(opt => opt.setName('user').setDescription('User to view')),
  new SlashCommandBuilder()
    .setName('banner')
    .setDescription('Get the profile banner of a user')
    .addUserOption(opt => opt.setName('user').setDescription('User to inspect')),
  new SlashCommandBuilder()
    .setName('roleinfo')
    .setDescription('Inspect details of a role')
    .addRoleOption(opt => opt.setName('role').setDescription('Role to inspect').setRequired(true)),
  new SlashCommandBuilder()
    .setName('roleid')
    .setDescription('Get the exact ID of a role')
    .addRoleOption(opt => opt.setName('role').setDescription('Role').setRequired(true)),
  new SlashCommandBuilder()
    .setName('channelinfo')
    .setDescription('Inspect details of a channel')
    .addChannelOption(opt => opt.setName('channel').setDescription('Channel to inspect')),
  new SlashCommandBuilder()
    .setName('channelid')
    .setDescription('Get the exact ID of a channel')
    .addChannelOption(opt => opt.setName('channel').setDescription('Channel')),
  new SlashCommandBuilder()
    .setName('userid')
    .setDescription('Get the exact Discord ID of a user')
    .addUserOption(opt => opt.setName('user').setDescription('User')),
  new SlashCommandBuilder().setName('boostinfo').setDescription('Check server boost tier and active boosters'),
  new SlashCommandBuilder().setName('emojis').setDescription('List custom emojis in this server'),
  new SlashCommandBuilder().setName('roleslist').setDescription('List roles in this server'),
  new SlashCommandBuilder().setName('slowinfo').setDescription('Check current channel slowmode and lock state'),
  new SlashCommandBuilder().setName('afklist').setDescription('List users currently AFK'),
  new SlashCommandBuilder().setName('clearafk').setDescription('Clear your active AFK status'),

  new SlashCommandBuilder()
    .setName('ban')
    .setDescription('Ban a member from the server (OP only)')
    .addUserOption(opt => opt.setName('user').setDescription('Member to ban').setRequired(true))
    .addStringOption(opt => opt.setName('reason').setDescription('Reason for the ban')),
  new SlashCommandBuilder()
    .setName('checkban')
    .setDescription('Check if a user ID is banned in this server (OP only)')
    .addStringOption(opt => opt.setName('userid').setDescription('Discord User ID').setRequired(true)),
  new SlashCommandBuilder()
    .setName('softban')
    .setDescription('Ban and immediately unban to clear 7 days of messages (OP only)')
    .addUserOption(opt => opt.setName('user').setDescription('Member to softban').setRequired(true))
    .addStringOption(opt => opt.setName('reason').setDescription('Reason')),
  new SlashCommandBuilder()
    .setName('kick')
    .setDescription('Kick a member from the server (OP only)')
    .addUserOption(opt => opt.setName('user').setDescription('Member to kick').setRequired(true))
    .addStringOption(opt => opt.setName('reason').setDescription('Reason for the kick')),
  new SlashCommandBuilder()
    .setName('timeout')
    .setDescription('Temporarily timeout a member (OP only)')
    .addUserOption(opt => opt.setName('user').setDescription('Member to timeout').setRequired(true))
    .addIntegerOption(opt => opt.setName('minutes').setDescription('Duration in minutes').setRequired(true))
    .addStringOption(opt => opt.setName('reason').setDescription('Reason for timeout')),
  new SlashCommandBuilder()
    .setName('untimeout')
    .setDescription('Remove timeout from a member (OP only)')
    .addUserOption(opt => opt.setName('user').setDescription('Member to untimeout').setRequired(true)),
  new SlashCommandBuilder()
    .setName('warn')
    .setDescription('Issue a warning to a member (OP only)')
    .addUserOption(opt => opt.setName('user').setDescription('Member to warn').setRequired(true))
    .addStringOption(opt => opt.setName('reason').setDescription('Reason for warning').setRequired(true)),
  new SlashCommandBuilder()
    .setName('warnings')
    .setDescription('View all warnings for a member (OP only)')
    .addUserOption(opt => opt.setName('user').setDescription('Member to check').setRequired(true)),
  new SlashCommandBuilder()
    .setName('clearwarns')
    .setDescription('Clear all warnings for a member (OP only)')
    .addUserOption(opt => opt.setName('user').setDescription('Member to clear').setRequired(true)),
  new SlashCommandBuilder()
    .setName('purge')
    .setDescription('Delete multiple messages at once (1-100) (OP only)')
    .addIntegerOption(opt => opt.setName('amount').setDescription('Number of messages (1-100)').setRequired(true)),
  new SlashCommandBuilder()
    .setName('purgeuser')
    .setDescription('Delete recent messages from a specific user in this channel (OP only)')
    .addUserOption(opt => opt.setName('user').setDescription('Target user').setRequired(true))
    .addIntegerOption(opt => opt.setName('limit').setDescription('Messages to scan (1-100, default 50)')),
  new SlashCommandBuilder()
    .setName('slowmode')
    .setDescription('Set slowmode delay in the current channel (OP only)')
    .addIntegerOption(opt => opt.setName('seconds').setDescription('Delay in seconds (0 to disable)').setRequired(true)),
  new SlashCommandBuilder().setName('lock').setDescription('Lock the current channel for @everyone (OP only)'),
  new SlashCommandBuilder().setName('unlock').setDescription('Unlock the current channel for @everyone (OP only)'),
  new SlashCommandBuilder()
    .setName('nick')
    .setDescription('Change a member nickname (OP only)')
    .addUserOption(opt => opt.setName('user').setDescription('Target member').setRequired(true))
    .addStringOption(opt => opt.setName('nickname').setDescription('New nickname (leave empty to reset)')),
  new SlashCommandBuilder()
    .setName('role')
    .setDescription('Add or remove a role from a member (OP only)')
    .addStringOption(opt =>
      opt.setName('action').setDescription('Add or remove').setRequired(true)
        .addChoices({ name: 'Add', value: 'add' }, { name: 'Remove', value: 'remove' })
    )
    .addUserOption(opt => opt.setName('user').setDescription('Target member').setRequired(true))
    .addRoleOption(opt => opt.setName('role').setDescription('Role to toggle').setRequired(true)),
  new SlashCommandBuilder()
    .setName('tempban')
    .setDescription('Ban a user for X minutes then unban automatically (OP only)')
    .addUserOption(opt => opt.setName('user').setDescription('User to tempban').setRequired(true))
    .addIntegerOption(opt => opt.setName('minutes').setDescription('Ban duration in minutes').setRequired(true))
    .addStringOption(opt => opt.setName('reason').setDescription('Reason')),
  new SlashCommandBuilder()
    .setName('unban')
    .setDescription('Unban a user by their User ID (OP only)')
    .addStringOption(opt => opt.setName('userid').setDescription('Discord User ID').setRequired(true)),
  new SlashCommandBuilder()
    .setName('vcmove')
    .setDescription('Move a member to another voice channel (OP only)')
    .addUserOption(opt => opt.setName('user').setDescription('Member in voice').setRequired(true))
    .addChannelOption(opt => opt.setName('channel').setDescription('Destination voice channel').addChannelTypes(ChannelType.GuildVoice).setRequired(true)),
  new SlashCommandBuilder()
    .setName('vckick')
    .setDescription('Disconnect a member from their current voice channel (OP only)')
    .addUserOption(opt => opt.setName('user').setDescription('Member in voice').setRequired(true)),
  new SlashCommandBuilder()
    .setName('dm')
    .setDescription('Send a direct message to a user via the bot (OP only)')
    .addUserOption(opt => opt.setName('user').setDescription('Recipient').setRequired(true))
    .addStringOption(opt => opt.setName('message').setDescription('Message to send').setRequired(true)),

  new SlashCommandBuilder()
    .setName('poll')
    .setDescription('Create a quick Yes/No poll')
    .addStringOption(opt => opt.setName('question').setDescription('Poll question').setRequired(true)),
  new SlashCommandBuilder()
    .setName('announce')
    .setDescription('Send a formatted announcement embed (OP only)')
    .addStringOption(opt => opt.setName('title').setDescription('Announcement title').setRequired(true))
    .addStringOption(opt => opt.setName('message').setDescription('Announcement body').setRequired(true)),
  new SlashCommandBuilder()
    .setName('say')
    .setDescription('Make the bot send a plain message (OP only)')
    .addStringOption(opt => opt.setName('text').setDescription('Message text').setRequired(true)),
  new SlashCommandBuilder()
    .setName('remind')
    .setDescription('Set a quick reminder in minutes')
    .addIntegerOption(opt => opt.setName('minutes').setDescription('Minutes until reminder').setRequired(true))
    .addStringOption(opt => opt.setName('note').setDescription('What to remind you about').setRequired(true)),
  new SlashCommandBuilder()
    .setName('timer')
    .setDescription('Set a quick timer in seconds (1-300)')
    .addIntegerOption(opt => opt.setName('seconds').setDescription('Seconds (1-300)').setRequired(true))
    .addStringOption(opt => opt.setName('label').setDescription('Timer label')),
  new SlashCommandBuilder().setName('stopwatch').setDescription('Start a live stopwatch marker with timestamp'),
  new SlashCommandBuilder()
    .setName('math')
    .setDescription('Calculate a math expression')
    .addStringOption(opt => opt.setName('expression').setDescription('Example: (25 * 4) / 2').setRequired(true)),
  new SlashCommandBuilder().setName('snipe').setDescription('View the last deleted message in this channel'),
  new SlashCommandBuilder()
    .setName('calc')
    .setDescription('Calculate percentage, tip, or discount')
    .addNumberOption(opt => opt.setName('percent').setDescription('Percentage (e.g. 20)').setRequired(true))
    .addNumberOption(opt => opt.setName('value').setDescription('Base number (e.g. 150)').setRequired(true)),
  new SlashCommandBuilder()
    .setName('percentchange')
    .setDescription('Calculate percentage increase or decrease between two values')
    .addNumberOption(opt => opt.setName('old_value').setDescription('Old value').setRequired(true))
    .addNumberOption(opt => opt.setName('new_value').setDescription('New value').setRequired(true)),
  new SlashCommandBuilder()
    .setName('splitbill')
    .setDescription('Split a bill evenly among people')
    .addNumberOption(opt => opt.setName('total').setDescription('Total amount').setRequired(true))
    .addIntegerOption(opt => opt.setName('people').setDescription('Number of people (1+)').setRequired(true)),
  new SlashCommandBuilder()
    .setName('age')
    .setDescription('Calculate exact age from birth year, month, and day')
    .addIntegerOption(opt => opt.setName('year').setDescription('Birth year (e.g. 2012)').setRequired(true))
    .addIntegerOption(opt => opt.setName('month').setDescription('Birth month (1-12)').setRequired(true))
    .addIntegerOption(opt => opt.setName('day').setDescription('Birth day (1-31)').setRequired(true)),
  new SlashCommandBuilder()
    .setName('roman')
    .setDescription('Convert a number (1-3999) to Roman numerals')
    .addIntegerOption(opt => opt.setName('number').setDescription('Number between 1 and 3999').setRequired(true)),
  new SlashCommandBuilder()
    .setName('binary')
    .setDescription('Convert text to binary')
    .addStringOption(opt => opt.setName('text').setDescription('Text to convert').setRequired(true)),
  new SlashCommandBuilder()
    .setName('hexencode')
    .setDescription('Convert text to hexadecimal')
    .addStringOption(opt => opt.setName('text').setDescription('Text to convert').setRequired(true)),
  new SlashCommandBuilder()
    .setName('rot13')
    .setDescription('Apply ROT13 cipher to text')
    .addStringOption(opt => opt.setName('text').setDescription('Text').setRequired(true)),
  new SlashCommandBuilder()
    .setName('slug')
    .setDescription('Turn text into a clean URL-friendly slug')
    .addStringOption(opt => opt.setName('text').setDescription('Text').setRequired(true)),
  new SlashCommandBuilder()
    .setName('extracturls')
    .setDescription('Extract all links/URLs found in text')
    .addStringOption(opt => opt.setName('text').setDescription('Text containing links').setRequired(true)),
  new SlashCommandBuilder()
    .setName('randomnum')
    .setDescription('Generate a random integer between min and max')
    .addIntegerOption(opt => opt.setName('min').setDescription('Minimum value').setRequired(true))
    .addIntegerOption(opt => opt.setName('max').setDescription('Maximum value').setRequired(true)),
  new SlashCommandBuilder()
    .setName('dicepool')
    .setDescription('Roll multiple dice at once (e.g. 3d6)')
    .addIntegerOption(opt => opt.setName('count').setDescription('Number of dice (1-20)').setRequired(true))
    .addIntegerOption(opt => opt.setName('sides').setDescription('Sides per die (2-100)').setRequired(true)),
  new SlashCommandBuilder()
    .setName('coinflipmany')
    .setDescription('Flip multiple coins at once (1-25)')
    .addIntegerOption(opt => opt.setName('amount').setDescription('Number of coins (1-25)').setRequired(true)),
  new SlashCommandBuilder()
    .setName('tz')
    .setDescription('Show current time in a UTC offset (e.g. -6 for CST, +0 for UTC)')
    .addNumberOption(opt => opt.setName('utc_offset').setDescription('UTC offset (-12 to +14)').setRequired(true)),
  new SlashCommandBuilder()
    .setName('tempconvert')
    .setDescription('Convert temperature between Celsius and Fahrenheit')
    .addNumberOption(opt => opt.setName('value').setDescription('Temperature value').setRequired(true))
    .addStringOption(opt =>
      opt.setName('unit').setDescription('Convert from C or F').setRequired(true)
        .addChoices({ name: 'Celsius to Fahrenheit', value: 'c2f' }, { name: 'Fahrenheit to Celsius', value: 'f2c' })
    ),
  new SlashCommandBuilder()
    .setName('unitconvert')
    .setDescription('Convert common length/weight units (km/mi, kg/lb)')
    .addNumberOption(opt => opt.setName('value').setDescription('Value to convert').setRequired(true))
    .addStringOption(opt =>
      opt.setName('mode').setDescription('Conversion type').setRequired(true)
        .addChoices(
          { name: 'Kilometers to Miles', value: 'km2mi' },
          { name: 'Miles to Kilometers', value: 'mi2km' },
          { name: 'Kilograms to Pounds', value: 'kg2lb' },
          { name: 'Pounds to Kilograms', value: 'lb2kg' }
        )
    ),
  new SlashCommandBuilder()
    .setName('unix')
    .setDescription('Generate Discord relative/full timestamps for now or +X minutes')
    .addIntegerOption(opt => opt.setName('add_minutes').setDescription('Minutes from now (default 0)')),
  new SlashCommandBuilder().setName('uuid').setDescription('Generate a random UUID v4 identifier'),
  new SlashCommandBuilder()
    .setName('password')
    .setDescription('Generate a strong random password')
    .addIntegerOption(opt => opt.setName('length').setDescription('Length (8-64, default 16)')),
  new SlashCommandBuilder()
    .setName('hash')
    .setDescription('Generate SHA-256 hash of text')
    .addStringOption(opt => opt.setName('text').setDescription('Text to hash').setRequired(true)),
  new SlashCommandBuilder()
    .setName('base64')
    .setDescription('Encode or decode Base64 text')
    .addStringOption(opt =>
      opt.setName('action').setDescription('Encode or Decode').setRequired(true)
        .addChoices({ name: 'Encode', value: 'encode' }, { name: 'Decode', value: 'decode' })
    )
    .addStringOption(opt => opt.setName('text').setDescription('Input text').setRequired(true)),
  new SlashCommandBuilder()
    .setName('color')
    .setDescription('Preview a HEX color code')
    .addStringOption(opt => opt.setName('hex').setDescription('Example: #5865F2 or 5865F2').setRequired(true)),
  new SlashCommandBuilder()
    .setName('wordcount')
    .setDescription('Count words and characters in text')
    .addStringOption(opt => opt.setName('text').setDescription('Text to analyze').setRequired(true)),
  new SlashCommandBuilder()
    .setName('reverse')
    .setDescription('Reverse any text string')
    .addStringOption(opt => opt.setName('text').setDescription('Text to reverse').setRequired(true)),
  new SlashCommandBuilder()
    .setName('uppercase')
    .setDescription('Convert text to UPPERCASE')
    .addStringOption(opt => opt.setName('text').setDescription('Text').setRequired(true)),
  new SlashCommandBuilder()
    .setName('lowercase')
    .setDescription('Convert text to lowercase')
    .addStringOption(opt => opt.setName('text').setDescription('Text').setRequired(true)),
  new SlashCommandBuilder()
    .setName('embed')
    .setDescription('Build a custom colored embed message')
    .addStringOption(opt => opt.setName('title').setDescription('Embed title').setRequired(true))
    .addStringOption(opt => opt.setName('description').setDescription('Embed description').setRequired(true))
    .addStringOption(opt => opt.setName('color').setDescription('Optional hex color like #2dd4bf')),
  new SlashCommandBuilder()
    .setName('note')
    .setDescription('Save, view, or delete personal quick notes')
    .addStringOption(opt =>
      opt.setName('action').setDescription('Action').setRequired(true)
        .addChoices({ name: 'Add', value: 'add' }, { name: 'List', value: 'list' }, { name: 'Clear', value: 'clear' })
    )
    .addStringOption(opt => opt.setName('content').setDescription('Note text (for Add)')),
  new SlashCommandBuilder()
    .setName('delnote')
    .setDescription('Delete one specific note by its number')
    .addIntegerOption(opt => opt.setName('index').setDescription('Note number (1, 2, 3...)').setRequired(true)),
  new SlashCommandBuilder().setName('noteinfo').setDescription('Check how many saved notes you have'),
  new SlashCommandBuilder()
    .setName('todo')
    .setDescription('Manage your personal to-do checklist')
    .addStringOption(opt =>
      opt.setName('action').setDescription('Action').setRequired(true)
        .addChoices({ name: 'Add', value: 'add' }, { name: 'List', value: 'list' }, { name: 'Done/Clear', value: 'clear' })
    )
    .addStringOption(opt => opt.setName('task').setDescription('Task description (for Add)')),
  new SlashCommandBuilder()
    .setName('deltodo')
    .setDescription('Delete one specific task by its number')
    .addIntegerOption(opt => opt.setName('index').setDescription('Task number (1, 2, 3...)').setRequired(true)),
  new SlashCommandBuilder().setName('todoinfo').setDescription('Check how many tasks are on your to-do list'),
  new SlashCommandBuilder()
    .setName('pick')
    .setDescription('Pick one random item from comma-separated choices')
    .addStringOption(opt => opt.setName('options').setDescription('Example: Pizza, Burgers, Tacos').setRequired(true)),
  new SlashCommandBuilder()
    .setName('teams')
    .setDescription('Split comma-separated names into two random teams')
    .addStringOption(opt => opt.setName('players').setDescription('Example: Alex, Sam, Leo, Mia').setRequired(true)),
  new SlashCommandBuilder()
    .setName('countdown')
    .setDescription('Start a quick countdown in seconds (1-60)')
    .addIntegerOption(opt => opt.setName('seconds').setDescription('Seconds (1-60)').setRequired(true)),
  new SlashCommandBuilder()
    .setName('afk')
    .setDescription('Set an AFK status reason')
    .addStringOption(opt => opt.setName('reason').setDescription('Why are you AFK?')),
  new SlashCommandBuilder()
    .setName('qr')
    .setDescription('Generate a QR code image link for any text or URL')
    .addStringOption(opt => opt.setName('data').setDescription('Text or URL').setRequired(true)),
  new SlashCommandBuilder()
    .setName('shorten')
    .setDescription('Format text inside a clean code block')
    .addStringOption(opt => opt.setName('text').setDescription('Text to format').setRequired(true)),
  new SlashCommandBuilder()
    .setName('jsonfmt')
    .setDescription('Validate and pretty-format JSON text')
    .addStringOption(opt => opt.setName('raw').setDescription('Raw JSON string').setRequired(true)),
  new SlashCommandBuilder()
    .setName('pinghost')
    .setDescription('Check HTTP status and response time of a website URL')
    .addStringOption(opt => opt.setName('url').setDescription('Example: https://discord.com').setRequired(true)),
  new SlashCommandBuilder()
    .setName('inviteinfo')
    .setDescription('Inspect details of a Discord invite code or link')
    .addStringOption(opt => opt.setName('invite').setDescription('Invite code or URL').setRequired(true)),
  new SlashCommandBuilder()
    .setName('threadcreate')
    .setDescription('Create a public discussion thread in this channel (OP only)')
    .addStringOption(opt => opt.setName('name').setDescription('Thread name').setRequired(true)),

  new SlashCommandBuilder()
    .setName('talk')
    .setDescription('Chat with the bot, get a joke, or hear a random fun fact')
    .addStringOption(opt =>
      opt.setName('mode').setDescription('Mode')
        .addChoices({ name: 'Tell a Joke', value: 'joke' }, { name: 'Fun Fact', value: 'fact' }, { name: 'Chat', value: 'chat' })
    )
    .addStringOption(opt => opt.setName('prompt').setDescription('Optional message to say to the bot')),
  new SlashCommandBuilder()
    .setName('8ball')
    .setDescription('Ask the magic 8-ball a question')
    .addStringOption(opt => opt.setName('question').setDescription('Your question').setRequired(true)),
  new SlashCommandBuilder().setName('coinflip').setDescription('Flip a coin (Heads or Tails)'),
  new SlashCommandBuilder()
    .setName('roll')
    .setDescription('Roll a dice')
    .addIntegerOption(opt => opt.setName('sides').setDescription('Sides (default 6)')),
  new SlashCommandBuilder()
    .setName('rps')
    .setDescription('Play Rock Paper Scissors against Ape Lounge')
    .addStringOption(opt =>
      opt.setName('choice').setDescription('Choose rock, paper, or scissors').setRequired(true)
        .addChoices({ name: 'Rock', value: 'rock' }, { name: 'Paper', value: 'paper' }, { name: 'Scissors', value: 'scissors' })
    ),
  new SlashCommandBuilder().setName('joke').setDescription('Get a random programming or everyday joke'),
  new SlashCommandBuilder().setName('fact').setDescription('Get a random interesting fact'),
  new SlashCommandBuilder().setName('quote').setDescription('Get a short motivational or focus quote'),
  new SlashCommandBuilder().setName('roast').setDescription('Lighthearted friendly roast'),
  new SlashCommandBuilder().setName('compliment').setDescription('Send a positive compliment'),
  new SlashCommandBuilder()
    .setName('rate')
    .setDescription('Rate anything from 0 to 10')
    .addStringOption(opt => opt.setName('thing').setDescription('What to rate').setRequired(true)),
  new SlashCommandBuilder()
    .setName('ship')
    .setDescription('Calculate compatibility percentage between two users')
    .addUserOption(opt => opt.setName('user1').setDescription('First user').setRequired(true))
    .addUserOption(opt => opt.setName('user2').setDescription('Second user').setRequired(true)),
  new SlashCommandBuilder().setName('trivia').setDescription('Get a quick trivia question with answer spoiler'),
  new SlashCommandBuilder().setName('riddle').setDescription('Get a quick riddle with hidden answer'),
  new SlashCommandBuilder()
    .setName('emojify')
    .setDescription('Turn letters into regional indicator emojis')
    .addStringOption(opt => opt.setName('text').setDescription('Short word or text').setRequired(true)),
  new SlashCommandBuilder()
    .setName('clap')
    .setDescription('Add clap emojis between words 👏')
    .addStringOption(opt => opt.setName('text').setDescription('Text').setRequired(true)),
  new SlashCommandBuilder()
    .setName('mock')
    .setDescription('Convert text into alternating sPoNgEbOb casing')
    .addStringOption(opt => opt.setName('text').setDescription('Text').setRequired(true)),
  new SlashCommandBuilder()
    .setName('choose')
    .setDescription('Decide between two choices')
    .addStringOption(opt => opt.setName('a').setDescription('Option A').setRequired(true))
    .addStringOption(opt => opt.setName('b').setDescription('Option B').setRequired(true)),
  new SlashCommandBuilder().setName('fortune').setDescription('Open a digital fortune cookie'),
  new SlashCommandBuilder().setName('slots').setDescription('Spin a quick emoji slot machine')
].slice(0, 100);

const allCommandNames = commandBuilders.map(c => c.name);
const commandsJSON = commandBuilders.map(c => c.toJSON());

const vcTrollMap = new Map(VC_TROLL_SPECS.map(s => [s.name, s.msg]));

const OP_STAFF_COMMANDS = new Set([
  'dashboard', 'video-alert', 'reaction-roles', 'edit-reaction-roles', 'ticket-panel', 'ticket-add',
  'setxp', 'resetxp', 'addinvites', 'resetinvites',
  'ban', 'checkban', 'softban', 'tempban', 'unban',
  'kick', 'timeout', 'untimeout', 'warn', 'warnings', 'clearwarns', 'purge',
  'purgeuser', 'slowmode', 'lock', 'unlock', 'nick', 'role', 'vcmove', 'vckick',
  'dm', 'announce', 'say', 'threadcreate'
]);

const SELF_PUNISH_BLOCKED = new Set(['ban', 'softban', 'tempban', 'kick', 'timeout', 'warn']);

// ==========================================
// DISCORD CLIENT
// ==========================================
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildInvites
  ],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction]
});

const snipedMessages = new Map();
const afkUsers = new Map();
const xpCooldowns = new Map();
const inviteCacheByGuild = new Map();

async function snapshotGuildInvites(guild) {
  try {
    const invites = await guild.invites.fetch();
    const map = new Map();
    for (const inv of invites.values()) {
      map.set(inv.code, { uses: inv.uses || 0, inviterId: inv.inviter?.id || null });
    }
    inviteCacheByGuild.set(guild.id, map);
  } catch {
    // Missing Manage Guild permission on bot
  }
}

client.on('inviteCreate', (invite) => {
  if (!invite.guild) return;
  const map = inviteCacheByGuild.get(invite.guild.id) || new Map();
  map.set(invite.code, { uses: invite.uses || 0, inviterId: invite.inviter?.id || null });
  inviteCacheByGuild.set(invite.guild.id, map);
});

client.on('guildMemberAdd', async (member) => {
  if (!member.guild) return;
  const db = loadDB();
  const cfg = getGuildConfig(db, member.guild.id);
  const oldMap = inviteCacheByGuild.get(member.guild.id);

  if (cfg.plugins?.welcomer && cfg.welcomer?.channelId) {
    const wCh = member.guild.channels.cache.get(cfg.welcomer.channelId);
    if (wCh && wCh.isTextBased()) {
      const txt = (cfg.welcomer.welcomeMessage || 'Welcome {user} to **{server}**!')
        .replace(/\{user\}/gi, `${member}`)
        .replace(/\{server\}/gi, member.guild.name)
        .replace(/\{count\}/gi, `${member.guild.memberCount}`);
      const wEmbed = new EmbedBuilder()
        .setTitle('👋 New Member Arrived')
        .setDescription(txt)
        .setThumbnail(member.user.displayAvatarURL())
        .setColor(0x2dd4bf)
        .setTimestamp();
      await wCh.send({ embeds: [wEmbed] }).catch(() => {});
    }
  }

  let inviterText = 'Unknown / Vanity URL';
  try {
    const newInvites = await member.guild.invites.fetch();
    let matchedInviterId = null;

    for (const inv of newInvites.values()) {
      const prev = oldMap?.get(inv.code);
      const prevUses = prev ? prev.uses : 0;
      if ((inv.uses || 0) > prevUses) {
        matchedInviterId = inv.inviter?.id || prev?.inviterId || null;
        break;
      }
    }

    if (matchedInviterId) {
      cfg.inviteCounts[matchedInviterId] = (cfg.inviteCounts[matchedInviterId] || 0) + 1;
      saveDB(db);
      inviterText = `<@${matchedInviterId}> (**${cfg.inviteCounts[matchedInviterId]}** total invites)`;
    }

    const updatedMap = new Map();
    for (const inv of newInvites.values()) {
      updatedMap.set(inv.code, { uses: inv.uses || 0, inviterId: inv.inviter?.id || null });
    }
    inviteCacheByGuild.set(member.guild.id, updatedMap);
  } catch {
    // Ignore if bot lacks invite fetch permission
  }

  await sendAuditLog(
    member.guild,
    cfg,
    '📥 Member Joined',
    `**User:** ${member.user.tag} (\`${member.id}\`)\n**Invited by:** ${inviterText}`,
    0x2dd4bf
  );
});

client.on('guildMemberRemove', async (member) => {
  if (!member.guild) return;
  const db = loadDB();
  const cfg = getGuildConfig(db, member.guild.id);

  if (cfg.plugins?.welcomer && cfg.welcomer?.channelId && cfg.welcomer?.goodbyeMessage) {
    const wCh = member.guild.channels.cache.get(cfg.welcomer.channelId);
    if (wCh && wCh.isTextBased()) {
      const txt = cfg.welcomer.goodbyeMessage
        .replace(/\{user\}/gi, member.user.tag)
        .replace(/\{server\}/gi, member.guild.name)
        .replace(/\{count\}/gi, `${member.guild.memberCount}`);
      await wCh.send(txt).catch(() => {});
    }
  }

  await sendAuditLog(
    member.guild,
    cfg,
    '📤 Member Left',
    `**User:** ${member.user.tag} (\`${member.id}\`)`,
    0xf43f5e
  );
});

client.on('messageDelete', async (msg) => {
  if (!msg.guild || !msg.content || msg.author?.bot) return;
  snipedMessages.set(msg.channel.id, {
    content: msg.content,
    author: msg.author.tag,
    avatar: msg.author.displayAvatarURL(),
    time: Date.now()
  });

  const db = loadDB();
  const cfg = getGuildConfig(db, msg.guild.id);
  await sendAuditLog(
    msg.guild,
    cfg,
    '🗑️ Message Deleted',
    `**Author:** ${msg.author.tag}\n**Channel:** ${msg.channel}\n**Content:** ${msg.content.slice(0, 900)}`,
    0xf59e0b
  );
});

client.once('ready', async () => {
  console.log(`Bot online as ${client.user.tag}`);
  client.user.setActivity('Ape Lounge • /dashboard', { type: ActivityType.Watching });

  for (const guild of client.guilds.cache.values()) {
    await snapshotGuildInvites(guild);
  }

  startAutoCreatorMonitor();

  const rest = new REST({ version: '10' }).setToken(TOKEN);
  try {
    await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commandsJSON });
    console.log(`Registered ${commandsJSON.length} global slash commands.`);
  } catch (err) {
    console.error('Failed to register commands:', err);
  }
});

// ==========================================
// ARCANE-INSPIRED WEB APP DASHBOARD (EXPRESS)
// ==========================================
const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

function renderDashboardHTML(guild, cfg, msg = '') {
  const rrCount = Object.keys(cfg.reactionRoles || {}).length;
  const appCount = Object.keys(cfg.applications?.templates || {}).length;
  const activeCmdCount = allCommandNames.filter(n => n !== 'dashboard' && !cfg.disabledCommands.includes(n)).length;

  const cmdCheckboxes = allCommandNames
    .filter(n => n !== 'dashboard')
    .map(name => {
      const enabled = !cfg.disabledCommands.includes(name);
      return `<label class="chip"><input type="checkbox" name="enabledCmds" value="${name}" ${enabled ? 'checked' : ''}> /${name}</label>`;
    })
    .join('');

  const appCards = Object.entries(cfg.applications.templates)
    .map(([key, tpl]) => `
      <div class="subcard">
        <div class="row-between">
          <div>
            <strong>${tpl.label}</strong> <span class="badge">${key}</span>
            <p class="muted">${tpl.questions.join(' • ')}</p>
          </div>
          <form method="POST" action="/guild/${guild.id}/delete-app">
            <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
            <input type="hidden" name="key" value="${key}">
            <button type="submit" class="btn-danger">Delete</button>
          </form>
        </div>
      </div>
    `)
    .join('');

  const tagCards = Object.entries(cfg.customCommands || {})
    .map(([k, val]) => `
      <div class="subcard">
        <div class="row-between">
          <div>
            <strong>/tag ${k}</strong>
            <p class="muted">${val}</p>
          </div>
          <form method="POST" action="/guild/${guild.id}/delete-tag">
            <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
            <input type="hidden" name="key" value="${k}">
            <button type="submit" class="btn-danger">Delete</button>
          </form>
        </div>
      </div>
    `)
    .join('') || '<p class="muted">No custom tags created yet.</p>';

  const rrCards = Object.entries(cfg.reactionRoles)
    .map(([msgId, data]) => {
      const pairsStr = Object.entries(data.roles || {}).map(([e, r]) => `${e} = ${r}`).join('\n');
      const chName = data.channelId ? `#${guild.channels.cache.get(data.channelId)?.name || data.channelId}` : 'Any channel';
      return `
        <form method="POST" action="/guild/${guild.id}/edit-rr" class="subcard">
          <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
          <input type="hidden" name="msgId" value="${msgId}">
          <div class="row-between">
            <strong>${data.title || 'Reaction Roles'}</strong>
            <span class="badge">${chName} • ID ${msgId}</span>
          </div>
          <label>Panel Title</label>
          <input type="text" name="title" value="${(data.title || '').replace(/"/g, '&quot;')}">
          <label>Description</label>
          <input type="text" name="desc" value="${(data.description || '').replace(/"/g, '&quot;')}">
          <label>Emoji = RoleID or @RoleName (one per line)</label>
          <textarea name="pairs" rows="3">${pairsStr}</textarea>
          <button type="submit" class="btn-teal">Save & Sync Panel</button>
        </form>
      `;
    })
    .join('') || '<p class="muted">No reaction role panels created yet. Use /reaction-roles in Discord.</p>';

  const buildChannelSelect = (selectedId) => {
    const noneOpt = `<option value="">-- Disabled / None --</option>`;
    const opts = guild.channels.cache
      .filter(c => c.isTextBased() && !c.isThread())
      .map(c => `<option value="${c.id}" ${selectedId === c.id ? 'selected' : ''}>#${c.name}</option>`)
      .join('');
    return noneOpt + opts;
  };

  const categoryOptions = `<option value="">-- Top of Server (No Category) --</option>` + guild.channels.cache
    .filter(c => c.type === ChannelType.GuildCategory)
    .map(c => `<option value="${c.id}" ${cfg.tickets?.categoryId === c.id ? 'selected' : ''}>${c.name}</option>`)
    .join('');

  const creatorList = (cfg.creatorAlerts?.channels && cfg.creatorAlerts.channels.length > 0)
    ? cfg.creatorAlerts.channels
    : [{ platform: 'youtube', url: '', lastVideoId: '' }];

  const creatorRowsHTML = creatorList.map(item => `
    <div class="channel-row">
      <select name="chPlatform" class="ch-plat">
        <option value="youtube" ${item.platform === 'youtube' ? 'selected' : ''}>YouTube</option>
        <option value="tiktok" ${item.platform === 'tiktok' ? 'selected' : ''}>TikTok</option>
      </select>
      <input type="text" name="chUrl" class="ch-url" placeholder="https://youtube.com/@Channel or @username" value="${(item.url || '').replace(/"/g, '&quot;')}">
      <input type="hidden" name="chLastId" class="ch-last" value="${(item.lastVideoId || '').replace(/"/g, '&quot;')}">
      <button type="button" class="btn-danger" onclick="removeChannelRow(this)">✕</button>
    </div>
  `).join('');

  const botAvatar = client.user?.displayAvatarURL() || '';
  const guildIcon = guild.iconURL() || botAvatar;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${guild.name}'s Dashboard • Ape Lounge</title>
  <style>
    :root {
      --bg: #1e2024;
      --surface: #272a30;
      --surface-dark: #191b1f;
      --border: #343840;
      --teal: #34b399;
      --teal-hover: #2a9680;
      --danger: #f04747;
      --text: #f3f4f6;
      --muted: #9ca3af;
    }
    * { box-sizing: border-box; scroll-behavior: smooth; }
    body {
      font-family: 'Inter', system-ui, -apple-system, sans-serif;
      background: var(--bg);
      color: var(--text);
      margin: 0;
      padding: 0;
    }
    .topbar {
      position: sticky;
      top: 0;
      z-index: 50;
      background: var(--surface-dark);
      border-bottom: 1px solid var(--border);
      padding: 12px 18px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 16px; }
    .brand img { width: 34px; height: 34px; border-radius: 50%; object-fit: cover; border: 2px solid var(--teal); }
    .hamburger {
      background: transparent;
      border: 1px solid var(--border);
      color: var(--text);
      border-radius: 8px;
      padding: 6px 11px;
      font-size: 18px;
      cursor: pointer;
    }
    .drawer {
      display: none;
      background: var(--surface-dark);
      border-bottom: 1px solid var(--border);
      padding: 14px 18px;
    }
    .drawer.open { display: block; }
    .drawer a {
      display: block;
      color: var(--text);
      text-decoration: none;
      padding: 9px 0;
      font-weight: 500;
      border-bottom: 1px solid #262930;
    }
    .drawer a:hover { color: var(--teal); }
    .container { max-width: 780px; margin: auto; padding: 20px 16px 60px; }
    .hero-title { font-size: 28px; font-weight: 800; margin: 6px 0 4px; line-height: 1.15; }
    .hero-sub { color: var(--teal); font-size: 14px; font-weight: 600; text-decoration: none; }
    .pill-bar { display: flex; gap: 8px; flex-wrap: wrap; margin: 14px 0 18px; }
    .pill {
      background: #2f333b;
      border: 1px solid var(--border);
      color: #e5e7eb;
      padding: 6px 12px;
      border-radius: 20px;
      font-size: 12px;
      font-weight: 600;
      text-decoration: none;
    }
    .stats-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 20px; }
    @media (max-width: 600px) { .stats-grid { grid-template-columns: repeat(2, 1fr); } }
    .stat-box {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 12px;
      text-align: center;
    }
    .stat-box strong { display: block; font-size: 20px; color: var(--teal); }
    .stat-box span { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.5px; }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 18px;
      margin-bottom: 16px;
    }
    .plugin-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px;
      margin-bottom: 12px;
    }
    .plugin-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 12px;
    }
    .plugin-title { font-size: 17px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
    .new-tag {
      background: var(--teal);
      color: #111;
      font-size: 11px;
      font-weight: 800;
      padding: 2px 7px;
      border-radius: 6px;
    }
    .switch { position: relative; display: inline-block; width: 46px; height: 24px; }
    .switch input { opacity: 0; width: 0; height: 0; }
    .slider {
      position: absolute; cursor: pointer; inset: 0;
      background-color: #4b5563; transition: .25s; border-radius: 24px;
    }
    .slider:before {
      position: absolute; content: ""; height: 18px; width: 18px;
      left: 3px; bottom: 3px; background-color: white; transition: .25s; border-radius: 50%;
    }
    input:checked + .slider { background-color: var(--teal); }
    input:checked + .slider:before { transform: translateX(22px); }
    .btn-teal {
      background: var(--teal);
      color: #101413;
      border: none;
      border-radius: 8px;
      padding: 9px 16px;
      font-weight: 700;
      cursor: pointer;
      font-size: 13px;
      text-decoration: none;
      display: inline-block;
    }
    .btn-teal:hover { background: var(--teal-hover); color: #fff; }
    .btn-secondary {
      background: #323741;
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px 14px;
      font-weight: 600;
      cursor: pointer;
      font-size: 13px;
    }
    .btn-secondary:hover { border-color: var(--teal); color: var(--teal); }
    .btn-danger {
      background: var(--danger);
      color: #fff;
      border: none;
      border-radius: 8px;
      padding: 7px 12px;
      font-weight: 600;
      font-size: 12px;
      cursor: pointer;
    }
    .channel-row {
      display: grid;
      grid-template-columns: 120px 1fr auto;
      gap: 8px;
      align-items: center;
      margin-bottom: 8px;
    }
    .channel-row select, .channel-row input {
      margin: 0;
    }
    @media (max-width: 560px) {
      .channel-row { grid-template-columns: 1fr auto; }
      .channel-row select { grid-column: 1 / -1; }
    }
    .subcard {
      background: var(--surface-dark);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px;
      margin-bottom: 10px;
    }
    .row-between { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
    .badge { background: #323741; color: #d1d5db; padding: 3px 8px; border-radius: 6px; font-size: 11px; }
    label { font-size: 13px; font-weight: 600; color: #d1d5db; }
    .muted { color: var(--muted); font-size: 13px; margin: 4px 0 0; }
    input[type=text], input[type=number], textarea, select {
      width: 100%;
      background: var(--surface-dark);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px;
      margin: 6px 0 12px;
      font-size: 14px;
    }
    .bot-preview { display: flex; align-items: center; gap: 12px; margin: 10px 0; }
    .bot-preview img { width: 54px; height: 54px; border-radius: 50%; border: 2px solid var(--teal); }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 14px; }
    .chip { background: var(--surface-dark); border: 1px solid var(--border); padding: 5px 10px; border-radius: 20px; font-size: 12px; cursor: pointer; }
    .banner {
      background: rgba(52, 179, 153, 0.18);
      border: 1px solid var(--teal);
      color: #a7f3d0;
      padding: 12px 14px;
      border-radius: 10px;
      margin-bottom: 16px;
      font-weight: 600;
    }
    footer { text-align: center; color: var(--muted); font-size: 12px; margin-top: 28px; }
  </style>
</head>
<body>
  <div class="topbar">
    <div class="brand">
      <img src="${guildIcon}" alt="Server">
      <span>Ape Lounge</span>
    </div>
    <button class="hamburger" onclick="document.getElementById('navDrawer').classList.toggle('open')">☰</button>
  </div>

  <div id="navDrawer" class="drawer">
    <a href="#sec-profile" onclick="document.getElementById('navDrawer').classList.remove('open')">🤖 Custom Bot Profile</a>
    <a href="#sec-creator" onclick="document.getElementById('navDrawer').classList.remove('open')">🎬 Creator Alerts (YT / TikTok)</a>
    <a href="#sec-plugins" onclick="document.getElementById('navDrawer').classList.remove('open')">🧩 Plugins (Arcane / Tickety / Carl)</a>
    <a href="#sec-leveling" onclick="document.getElementById('navDrawer').classList.remove('open')">📈 Leveling & XP</a>
    <a href="#sec-tickets" onclick="document.getElementById('navDrawer').classList.remove('open')">🎫 Tickets (Tickety)</a>
    <a href="#sec-welcomer" onclick="document.getElementById('navDrawer').classList.remove('open')">👋 Welcomer & Audit Logs</a>
    <a href="#sec-automod" onclick="document.getElementById('navDrawer').classList.remove('open')">🛡️ Moderation & Auto-Mod</a>
    <a href="#sec-apps" onclick="document.getElementById('navDrawer').classList.remove('open')">📝 Applications (Appy)</a>
    <a href="#sec-rr" onclick="document.getElementById('navDrawer').classList.remove('open')">🎭 Reaction Roles</a>
    <a href="#sec-tags" onclick="document.getElementById('navDrawer').classList.remove('open')">⚡ Custom Commands & Tags</a>
    <a href="#sec-cmds" onclick="document.getElementById('navDrawer').classList.remove('open')">🎛️ Slash Command Toggles</a>
  </div>

  <div class="container">
    <h1 class="hero-title">${guild.name}'s<br>Dashboard</h1>
    <a class="hero-sub" href="/guild/${guild.id}?pass=${encodeURIComponent(DASHBOARD_PASS)}">↻ Sync & Refresh Dashboard</a>

    <div class="pill-bar">
      <a class="pill" href="#sec-creator">🎬 YT / TikTok</a>
      <a class="pill" href="#sec-plugins">🧩 Plugins</a>
      <a class="pill" href="#sec-tickets">🎫 Tickety</a>
      <a class="pill" href="#sec-apps">📝 Appy</a>
      <a class="pill" href="#sec-rr">🎭 Carl Roles</a>
      <a class="pill" href="#sec-cmds">🎛️ Commands</a>
    </div>

    ${msg ? `<div class="banner">✅ ${msg}</div>` : ''}

    <div class="stats-grid">
      <div class="stat-box"><strong>${guild.memberCount}</strong><span>Members</span></div>
      <div class="stat-box"><strong>${rrCount}</strong><span>Role Panels</span></div>
      <div class="stat-box"><strong>${appCount}</strong><span>App Roles</span></div>
      <div class="stat-box"><strong>${activeCmdCount}</strong><span>Commands</span></div>
    </div>

    <!-- Creator Alerts (Multi-Channel + YouTube Auto 60s) -->
    <div id="sec-creator" class="card">
      <div class="plugin-title">🎬 Creator Alerts (YouTube & TikTok) <span class="new-tag">Auto 60s</span></div>
      <p class="muted">Link one or multiple YouTube / TikTok channels, pick the announcement channel, and auto-detect new YouTube uploads every 60s.</p>

      <form method="POST" action="/guild/${guild.id}/creator-config" style="margin-top:12px;">
        <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
        <label>Announcement Channel in Discord</label>
        <select name="channelId">${buildChannelSelect(cfg.creatorAlerts?.channelId)}</select>

        <label>Linked Creator Channels</label>
        <div id="creatorChannelsContainer">${creatorRowsHTML}</div>
        <button type="button" class="btn-secondary" onclick="addChannelRow()" style="margin-bottom:14px;">+ Add Channel</button><br>

        <label>Alert Message Template ({creator}, {platform}, {title}, {url})</label>
        <input type="text" name="defaultMessage" value="${(cfg.creatorAlerts?.defaultMessage || '').replace(/"/g, '&quot;')}">

        <label><input type="checkbox" name="autoCheckEnabled" ${cfg.creatorAlerts?.autoCheckEnabled !== false ? 'checked' : ''}> Auto-check new YouTube videos every 60 seconds</label><br><br>

        <button type="submit" class="btn-teal">Save Creator Settings</button>
      </form>

      <form method="POST" action="/guild/${guild.id}/creator-check-now" style="margin-top:10px;">
        <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
        <button type="submit" class="btn-teal">⚡ Check YouTube Now</button>
      </form>

      <hr style="border:0;border-top:1px solid var(--border);margin:18px 0;">

      <h4>📢 Post New Video Announcement</h4>
      <form method="POST" action="/guild/${guild.id}/creator-post">
        <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
        <label>Platform</label>
        <select name="platform">
          <option value="youtube">YouTube</option>
          <option value="tiktok">TikTok</option>
        </select>

        <label>Video Title</label>
        <input type="text" name="videoTitle" placeholder="My New Video Title!" required>

        <label>Video URL</label>
        <input type="text" name="videoUrl" placeholder="https://..." required>

        <label>Optional Extra Note</label>
        <input type="text" name="note" placeholder="Drop a like and comment!">

        <button type="submit" class="btn-teal">Publish Video Alert Now</button>
      </form>
    </div>

    <!-- Custom Bot Profile -->
    <div id="sec-profile" class="card">
      <div class="plugin-title">Custom Bot <span class="new-tag">Live</span></div>
      <p class="muted">Customize Ape Lounge's server nickname and live status text.</p>
      <div class="bot-preview">
        <img src="${botAvatar}" alt="Bot">
        <div>
          <strong>${client.user?.username || 'Ape Lounge'}</strong>
          <div class="muted">${cfg.botProfile.statusText}</div>
        </div>
      </div>
      <form method="POST" action="/guild/${guild.id}/bot-profile">
        <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
        <label>Bot Server Nickname</label>
        <input type="text" name="nickname" placeholder="Ape Lounge" value="${(cfg.botProfile.nickname || '').replace(/"/g, '&quot;')}">
        <label>Bot Status Text</label>
        <input type="text" name="statusText" placeholder="Ape Lounge • /help" value="${(cfg.botProfile.statusText || '').replace(/"/g, '&quot;')}">
        <button type="submit" class="btn-teal">Save to Discord</button>
      </form>
    </div>

    <!-- Plugins Hub -->
    <h2 id="sec-plugins" style="margin: 22px 0 12px;">Plugins</h2>
    <p class="muted" style="margin-bottom: 14px;">Enable or disable modules from Arcane, Tickety, Appy, Carl-bot, and Sapphire.</p>

    <form method="POST" action="/guild/${guild.id}/plugins">
      <input type="hidden" name="pass" value="${DASHBOARD_PASS}">

      <div class="plugin-card">
        <div class="plugin-head">
          <div class="plugin-title">🎬 Creator Alerts (YouTube & TikTok)</div>
          <label class="switch"><input type="checkbox" name="creatorAlerts" ${cfg.plugins.creatorAlerts !== false ? 'checked' : ''}><span class="slider"></span></label>
        </div>
        <a href="#sec-creator" class="btn-teal">Manage</a>
      </div>

      <div class="plugin-card">
        <div class="plugin-head">
          <div class="plugin-title">📈 Leveling (Arcane XP)</div>
          <label class="switch"><input type="checkbox" name="leveling" ${cfg.plugins.leveling ? 'checked' : ''}><span class="slider"></span></label>
        </div>
        <a href="#sec-leveling" class="btn-teal">Manage</a>
      </div>

      <div class="plugin-card">
        <div class="plugin-head">
          <div class="plugin-title">🛡️ Moderation & Auto-Mod</div>
          <label class="switch"><input type="checkbox" name="moderation" ${cfg.plugins.moderation ? 'checked' : ''}><span class="slider"></span></label>
        </div>
        <a href="#sec-automod" class="btn-teal">Manage</a>
      </div>

      <div class="plugin-card">
        <div class="plugin-head">
          <div class="plugin-title">🎭 Role Management (Carl-bot)</div>
          <label class="switch"><input type="checkbox" name="reactionRoles" ${cfg.plugins.reactionRoles ? 'checked' : ''}><span class="slider"></span></label>
        </div>
        <a href="#sec-rr" class="btn-teal">Manage</a>
      </div>

      <div class="plugin-card">
        <div class="plugin-head">
          <div class="plugin-title">🎫 Support Tickets (Tickety)</div>
          <label class="switch"><input type="checkbox" name="tickets" ${cfg.plugins.tickets ? 'checked' : ''}><span class="slider"></span></label>
        </div>
        <a href="#sec-tickets" class="btn-teal">Manage</a>
      </div>

      <div class="plugin-card">
        <div class="plugin-head">
          <div class="plugin-title">📝 Applications (Appy)</div>
          <label class="switch"><input type="checkbox" name="applications" ${cfg.plugins.applications ? 'checked' : ''}><span class="slider"></span></label>
        </div>
        <a href="#sec-apps" class="btn-teal">Manage</a>
      </div>

      <div class="plugin-card">
        <div class="plugin-head">
          <div class="plugin-title">👋 Welcomer & Logging (Sapphire)</div>
          <label class="switch"><input type="checkbox" name="welcomer" ${cfg.plugins.welcomer ? 'checked' : ''}><span class="slider"></span></label>
        </div>
        <a href="#sec-welcomer" class="btn-teal">Manage</a>
      </div>

      <div class="plugin-card">
        <div class="plugin-head">
          <div class="plugin-title">⚡ Custom Commands (/tag)</div>
          <label class="switch"><input type="checkbox" name="customCommands" ${cfg.plugins.customCommands ? 'checked' : ''}><span class="slider"></span></label>
        </div>
        <a href="#sec-tags" class="btn-teal">Manage</a>
      </div>

      <button type="submit" class="btn-teal" style="width:100%; padding:12px; font-size:15px; margin-bottom: 18px;">Save All Plugin Toggles</button>
    </form>

    <!-- Leveling Settings -->
    <div id="sec-leveling" class="card">
      <h3>📈 Leveling & XP Settings</h3>
      <form method="POST" action="/guild/${guild.id}/leveling">
        <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
        <label>Base XP per Message (5 - 100)</label>
        <input type="number" name="xpPerMessage" value="${cfg.leveling.xpPerMessage}" min="5" max="100">
        <label><input type="checkbox" name="announceLevelUp" ${cfg.leveling.announceLevelUp ? 'checked' : ''}> Send Level-Up celebration message in chat</label><br><br>
        <button type="submit" class="btn-teal">Save Leveling</button>
      </form>
    </div>

    <!-- Tickets Settings -->
    <div id="sec-tickets" class="card">
      <h3>🎫 Tickety Support Settings</h3>
      <p class="muted">Use <code>/ticket-panel</code> in Discord to post an "Open Ticket" button panel.</p>
      <form method="POST" action="/guild/${guild.id}/tickets" style="margin-top:10px;">
        <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
        <label>Ticket Category</label>
        <select name="categoryId">${categoryOptions}</select>
        <label>Support Role Name (auto-added to tickets)</label>
        <input type="text" name="supportRoleName" value="${(cfg.tickets.supportRoleName || 'Staff').replace(/"/g, '&quot;')}">
        <button type="submit" class="btn-teal">Save Ticket Settings</button>
      </form>
    </div>

    <!-- Welcomer & Logging -->
    <div id="sec-welcomer" class="card">
      <h3>👋 Welcomer & Audit Logging</h3>
      <form method="POST" action="/guild/${guild.id}/welcomer">
        <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
        <label>Welcome / Goodbye Channel</label>
        <select name="welcomeChannelId">${buildChannelSelect(cfg.welcomer.channelId)}</select>
        <label>Welcome Message (Placeholders: {user}, {server}, {count})</label>
        <input type="text" name="welcomeMessage" value="${(cfg.welcomer.welcomeMessage || '').replace(/"/g, '&quot;')}">
        <label>Goodbye Message</label>
        <input type="text" name="goodbyeMessage" value="${(cfg.welcomer.goodbyeMessage || '').replace(/"/g, '&quot;')}">
        <label>Audit Log Channel (Deletes, Joins, Leaves, Tickets)</label>
        <select name="logChannelId">${buildChannelSelect(cfg.logging.channelId)}</select>
        <button type="submit" class="btn-teal">Save Welcomer & Logs</button>
      </form>
    </div>

    <!-- Auto-Mod -->
    <div id="sec-automod" class="card">
      <h3>🛡️ Auto-Moderation</h3>
      <form method="POST" action="/guild/${guild.id}/automod">
        <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
        <label><input type="checkbox" name="enabled" ${cfg.automod.enabled ? 'checked' : ''}> Enable Auto-Mod (1st offense DM warning → 2nd offense Timeout + Warn)</label><br><br>
        <label>Timeout Duration (minutes)</label>
        <input type="number" name="timeoutMinutes" value="${cfg.automod.timeoutMinutes}" min="1" max="10080">
        <label>Banned Words (comma separated)</label>
        <textarea name="badWords" rows="3">${cfg.automod.badWords.join(', ')}</textarea>
        <button type="submit" class="btn-teal">Save Auto-Mod</button>
      </form>
    </div>

    <!-- Applications -->
    <div id="sec-apps" class="card">
      <h3>📝 Applications (/apply)</h3>
      <form method="POST" action="/guild/${guild.id}/apps-settings">
        <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
        <label><input type="checkbox" name="open" ${cfg.applications.open ? 'checked' : ''}> Applications OPEN</label><br><br>
        <label>Review Channel</label>
        <select name="reviewChannelId">${buildChannelSelect(cfg.applications.reviewChannelId)}</select>
        <button type="submit" class="btn-teal">Save Application Settings</button>
      </form>
      <h4 style="margin:14px 0 8px;">Existing Application Roles</h4>
      ${appCards}
      <h4 style="margin:14px 0 8px;">Add / Edit Application Role</h4>
      <form method="POST" action="/guild/${guild.id}/add-app">
        <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
        <input type="text" name="key" placeholder="Short ID (e.g. moderator, builder)" required>
        <input type="text" name="label" placeholder="Display Name (e.g. Discord Moderator)" required>
        <textarea name="questions" rows="3" placeholder="One question per line (max 5)" required></textarea>
        <button type="submit" class="btn-teal">Save Application Role</button>
      </form>
    </div>

    <!-- Reaction Roles -->
    <div id="sec-rr" class="card">
      <h3>🎭 Reaction Role Panels</h3>
      ${rrCards}
    </div>

    <!-- Custom Commands / Tags -->
    <div id="sec-tags" class="card">
      <h3>⚡ Custom Commands (/tag)</h3>
      ${tagCards}
      <form method="POST" action="/guild/${guild.id}/add-tag" style="margin-top:10px;">
        <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
        <input type="text" name="key" placeholder="Command name (e.g. discord, store, rules)" required>
        <textarea name="response" rows="2" placeholder="Bot reply message..." required></textarea>
        <button type="submit" class="btn-teal">Save Custom Tag</button>
      </form>
    </div>

    <!-- Slash Command Toggles -->
    <div id="sec-cmds" class="card">
      <h3>🎛️ Slash Commands (${allCommandNames.length} Total)</h3>
      <p class="muted" style="margin-bottom:10px;">Toggle which slash commands are active in this server.</p>
      <form method="POST" action="/guild/${guild.id}/commands">
        <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
        <div class="chips">${cmdCheckboxes}</div>
        <button type="submit" class="btn-teal">Save Slash Commands</button>
      </form>
    </div>

    <footer>Ape Lounge Control Center • All-in-One Server Suite</footer>
  </div>

  <script>
    function addChannelRow() {
      const container = document.getElementById('creatorChannelsContainer');
      const row = document.createElement('div');
      row.className = 'channel-row';
      row.innerHTML = \`
        <select name="chPlatform" class="ch-plat">
          <option value="youtube">YouTube</option>
          <option value="tiktok">TikTok</option>
        </select>
        <input type="text" name="chUrl" class="ch-url" placeholder="https://youtube.com/@Channel or @username">
        <input type="hidden" name="chLastId" class="ch-last" value="">
        <button type="button" class="btn-danger" onclick="removeChannelRow(this)">✕</button>
      \`;
      container.appendChild(row);
    }

    function removeChannelRow(btn) {
      const container = document.getElementById('creatorChannelsContainer');
      const rows = container.querySelectorAll('.channel-row');
      if (rows.length > 1) {
        btn.parentElement.remove();
      } else {
        rows[0].querySelector('.ch-url').value = '';
        rows[0].querySelector('.ch-last').value = '';
      }
    }
  </script>
</body>
</html>`;
}

app.get('/', (req, res) => {
  const guildsList = client.guilds.cache
    .map(g => `<li><a style="color:#34b399" href="/guild/${g.id}?pass=${encodeURIComponent(DASHBOARD_PASS)}">${g.name}</a></li>`)
    .join('');
  res.send(`<html><body style="background:#1e2024;color:#fff;font-family:sans-serif;padding:24px;">
    <h2>🦍 Ape Lounge Dashboard</h2>
    <p>Select a server or run <code>/dashboard</code> in Discord:</p>
    <ul>${guildsList || '<li>Bot is not in any server yet.</li>'}</ul>
  </body></html>`);
});

app.get('/guild/:id', (req, res) => {
  const guild = client.guilds.cache.get(req.params.id);
  if (!guild) return res.status(404).send('Server not found.');
  if (req.query.pass !== DASHBOARD_PASS) {
    return res.send(`<html><body style="background:#1e2024;color:#fff;font-family:sans-serif;padding:24px;">
      <h2>Login to ${guild.name}'s Dashboard</h2>
      <form method="GET">
        <input type="password" name="pass" placeholder="Dashboard Password" style="padding:10px;border-radius:8px;border:1px solid #343840;background:#191b1f;color:#fff;">
        <button type="submit" style="padding:10px 16px;background:#34b399;color:#111;font-weight:700;border:none;border-radius:8px;">Enter</button>
      </form>
    </body></html>`);
  }
  const db = loadDB();
  const cfg = getGuildConfig(db, guild.id);
  res.send(renderDashboardHTML(guild, cfg));
});

app.post('/guild/:id/creator-config', (req, res) => {
  if (req.body.pass !== DASHBOARD_PASS) return res.status(403).send('Invalid password');
  const guild = client.guilds.cache.get(req.params.id);
  const db = loadDB();
  const cfg = getGuildConfig(db, guild.id);

  const toArr = (v) => Array.isArray(v) ? v : (v !== undefined ? [v] : []);
  const plats = toArr(req.body.chPlatform);
  const urls = toArr(req.body.chUrl);
  const lastIds = toArr(req.body.chLastId);

  const oldMap = new Map(
    (cfg.creatorAlerts?.channels || []).map(c => [`${c.platform}::${c.url.toLowerCase()}`, c.lastVideoId || ''])
  );

  const channels = [];
  for (let i = 0; i < urls.length; i++) {
    const cleanUrl = String(urls[i] || '').trim();
    if (!cleanUrl) continue;
    const plat = plats[i] === 'tiktok' ? 'tiktok' : 'youtube';
    const key = `${plat}::${cleanUrl.toLowerCase()}`;
    const savedLastId = String(lastIds[i] || '').trim() || oldMap.get(key) || '';
    channels.push({
      platform: plat,
      url: cleanUrl,
      lastVideoId: savedLastId
    });
  }

  cfg.creatorAlerts = {
    channelId: req.body.channelId || null,
    channels,
    autoCheckEnabled: Boolean(req.body.autoCheckEnabled),
    defaultMessage: (req.body.defaultMessage || '🎬 **{creator}** just posted a new video on **{platform}**! Watch it here: {url}').trim()
  };
  saveDB(db);
  res.send(renderDashboardHTML(guild, cfg, `Saved ${channels.length} creator channel(s)! Auto-monitor checks every 60s.`));
});

app.post('/guild/:id/creator-check-now', async (req, res) => {
  if (req.body.pass !== DASHBOARD_PASS) return res.status(403).send('Invalid password');
  const guild = client.guilds.cache.get(req.params.id);
  const db = loadDB();
  const cfg = getGuildConfig(db, guild.id);
  const result = await checkGuildYouTubeAutoAlert(guild);
  const statusMsg = result.postedCount > 0
    ? `Found and announced ${result.postedCount} new video(s)!`
    : result.initializedCount > 0
      ? `Synced ${result.initializedCount} YouTube channel(s). Future uploads will auto-post!`
      : `Checked ${result.totalChannels || 0} YouTube channel(s) — no new video yet.`;
  res.send(renderDashboardHTML(guild, cfg, statusMsg));
});

app.post('/guild/:id/creator-post', async (req, res) => {
  if (req.body.pass !== DASHBOARD_PASS) return res.status(403).send('Invalid password');
  const guild = client.guilds.cache.get(req.params.id);
  const db = loadDB();
  const cfg = getGuildConfig(db, guild.id);
  const result = await publishVideoAlert(
    guild,
    cfg,
    req.body.platform || 'youtube',
    (req.body.videoTitle || '').trim(),
    (req.body.videoUrl || '').trim(),
    (req.body.note || '').trim()
  );
  if (!result.ok) {
    return res.send(renderDashboardHTML(guild, cfg, `Error: ${result.error}`));
  }
  res.send(renderDashboardHTML(guild, cfg, `Video announcement posted in #${result.channel.name}!`));
});

app.post('/guild/:id/bot-profile', async (req, res) => {
  if (req.body.pass !== DASHBOARD_PASS) return res.status(403).send('Invalid password');
  const guild = client.guilds.cache.get(req.params.id);
  const db = loadDB();
  const cfg = getGuildConfig(db, guild.id);
  const nick = (req.body.nickname || '').trim();
  const statusText = (req.body.statusText || 'Ape Lounge • /help').trim();
  cfg.botProfile = { nickname: nick, statusText };
  saveDB(db);

  await guild.members.me?.setNickname(nick || null).catch(() => {});
  client.user?.setActivity(statusText, { type: ActivityType.Watching });

  res.send(renderDashboardHTML(guild, cfg, 'Bot profile saved to Discord!'));
});

app.post('/guild/:id/plugins', (req, res) => {
  if (req.body.pass !== DASHBOARD_PASS) return res.status(403).send('Invalid password');
  const guild = client.guilds.cache.get(req.params.id);
  const db = loadDB();
  const cfg = getGuildConfig(db, guild.id);
  cfg.plugins = {
    leveling: Boolean(req.body.leveling),
    moderation: Boolean(req.body.moderation),
    reactionRoles: Boolean(req.body.reactionRoles),
    welcomer: Boolean(req.body.welcomer),
    logging: Boolean(req.body.welcomer),
    tickets: Boolean(req.body.tickets),
    applications: Boolean(req.body.applications),
    customCommands: Boolean(req.body.customCommands),
    creatorAlerts: Boolean(req.body.creatorAlerts)
  };
  saveDB(db);
  res.send(renderDashboardHTML(guild, cfg, 'Plugin toggles saved!'));
});

app.post('/guild/:id/leveling', (req, res) => {
  if (req.body.pass !== DASHBOARD_PASS) return res.status(403).send('Invalid password');
  const guild = client.guilds.cache.get(req.params.id);
  const db = loadDB();
  const cfg = getGuildConfig(db, guild.id);
  cfg.leveling.xpPerMessage = Math.min(100, Math.max(5, parseInt(req.body.xpPerMessage, 10) || 20));
  cfg.leveling.announceLevelUp = Boolean(req.body.announceLevelUp);
  saveDB(db);
  res.send(renderDashboardHTML(guild, cfg, 'Leveling settings saved!'));
});

app.post('/guild/:id/tickets', (req, res) => {
  if (req.body.pass !== DASHBOARD_PASS) return res.status(403).send('Invalid password');
  const guild = client.guilds.cache.get(req.params.id);
  const db = loadDB();
  const cfg = getGuildConfig(db, guild.id);
  cfg.tickets.categoryId = req.body.categoryId || null;
  cfg.tickets.supportRoleName = (req.body.supportRoleName || 'Staff').trim();
  saveDB(db);
  res.send(renderDashboardHTML(guild, cfg, 'Tickety settings saved!'));
});

app.post('/guild/:id/welcomer', (req, res) => {
  if (req.body.pass !== DASHBOARD_PASS) return res.status(403).send('Invalid password');
  const guild = client.guilds.cache.get(req.params.id);
  const db = loadDB();
  const cfg = getGuildConfig(db, guild.id);
  cfg.welcomer.channelId = req.body.welcomeChannelId || null;
  cfg.welcomer.welcomeMessage = req.body.welcomeMessage || '';
  cfg.welcomer.goodbyeMessage = req.body.goodbyeMessage || '';
  cfg.logging.channelId = req.body.logChannelId || null;
  saveDB(db);
  res.send(renderDashboardHTML(guild, cfg, 'Welcomer & Audit Log settings saved!'));
});

app.post('/guild/:id/automod', (req, res) => {
  if (req.body.pass !== DASHBOARD_PASS) return res.status(403).send('Invalid password');
  const guild = client.guilds.cache.get(req.params.id);
  const db = loadDB();
  const cfg = getGuildConfig(db, guild.id);
  cfg.automod.enabled = Boolean(req.body.enabled);
  cfg.automod.timeoutMinutes = Math.max(1, parseInt(req.body.timeoutMinutes, 10) || 10);
  cfg.automod.badWords = (req.body.badWords || '').split(',').map(w => w.trim().toLowerCase()).filter(Boolean);
  saveDB(db);
  res.send(renderDashboardHTML(guild, cfg, 'Auto-Mod settings updated!'));
});

app.post('/guild/:id/apps-settings', (req, res) => {
  if (req.body.pass !== DASHBOARD_PASS) return res.status(403).send('Invalid password');
  const guild = client.guilds.cache.get(req.params.id);
  const db = loadDB();
  const cfg = getGuildConfig(db, guild.id);
  cfg.applications.open = Boolean(req.body.open);
  cfg.applications.reviewChannelId = req.body.reviewChannelId || null;
  saveDB(db);
  res.send(renderDashboardHTML(guild, cfg, 'Application settings updated!'));
});

app.post('/guild/:id/add-app', (req, res) => {
  if (req.body.pass !== DASHBOARD_PASS) return res.status(403).send('Invalid password');
  const guild = client.guilds.cache.get(req.params.id);
  const db = loadDB();
  const cfg = getGuildConfig(db, guild.id);
  const key = req.body.key.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const questions = req.body.questions.split('\n').map(q => q.trim()).filter(Boolean).slice(0, 5);
  cfg.applications.templates[key] = {
    label: req.body.label.trim(),
    description: `Application for ${req.body.label.trim()}`,
    questions
  };
  saveDB(db);
  res.send(renderDashboardHTML(guild, cfg, `Saved application role: ${req.body.label}`));
});

app.post('/guild/:id/delete-app', (req, res) => {
  if (req.body.pass !== DASHBOARD_PASS) return res.status(403).send('Invalid password');
  const guild = client.guilds.cache.get(req.params.id);
  const db = loadDB();
  const cfg = getGuildConfig(db, guild.id);
  delete cfg.applications.templates[req.body.key];
  saveDB(db);
  res.send(renderDashboardHTML(guild, cfg, 'Deleted application role.'));
});

app.post('/guild/:id/add-tag', (req, res) => {
  if (req.body.pass !== DASHBOARD_PASS) return res.status(403).send('Invalid password');
  const guild = client.guilds.cache.get(req.params.id);
  const db = loadDB();
  const cfg = getGuildConfig(db, guild.id);
  const key = req.body.key.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (key) {
    cfg.customCommands[key] = req.body.response.trim();
    saveDB(db);
  }
  res.send(renderDashboardHTML(guild, cfg, `Saved custom command /tag ${key}`));
});

app.post('/guild/:id/delete-tag', (req, res) => {
  if (req.body.pass !== DASHBOARD_PASS) return res.status(403).send('Invalid password');
  const guild = client.guilds.cache.get(req.params.id);
  const db = loadDB();
  const cfg = getGuildConfig(db, guild.id);
  delete cfg.customCommands[req.body.key];
  saveDB(db);
  res.send(renderDashboardHTML(guild, cfg, 'Deleted custom tag.'));
});

app.post('/guild/:id/commands', (req, res) => {
  if (req.body.pass !== DASHBOARD_PASS) return res.status(403).send('Invalid password');
  const guild = client.guilds.cache.get(req.params.id);
  const db = loadDB();
  const cfg = getGuildConfig(db, guild.id);
  const enabledList = Array.isArray(req.body.enabledCmds) ? req.body.enabledCmds : (req.body.enabledCmds ? [req.body.enabledCmds] : []);
  cfg.disabledCommands = allCommandNames.filter(n => n !== 'dashboard' && !enabledList.includes(n));
  saveDB(db);
  res.send(renderDashboardHTML(guild, cfg, 'Slash command toggles saved!'));
});

app.post('/guild/:id/edit-rr', async (req, res) => {
  if (req.body.pass !== DASHBOARD_PASS) return res.status(403).send('Invalid password');
  const guild = client.guilds.cache.get(req.params.id);
  const db = loadDB();
  const cfg = getGuildConfig(db, guild.id);
  const { msgId, title, desc, pairs } = req.body;
  const currentPanel = cfg.reactionRoles[msgId] || {};
  const { roleMap, lines } = parseRolePairs(guild, pairs);

  if (Object.keys(roleMap).length > 0) {
    const newTitle = (title || '').trim() || currentPanel.title || 'Choose Your Roles';
    const newDesc = (desc || '').trim() || currentPanel.description || 'React below to automatically receive your roles:';

    cfg.reactionRoles[msgId] = {
      channelId: currentPanel.channelId || null,
      title: newTitle,
      description: newDesc,
      roles: roleMap
    };
    saveDB(db);

    for (const ch of guild.channels.cache.values()) {
      if (!ch.isTextBased()) continue;
      const targetMsg = await ch.messages.fetch(msgId).catch(() => null);
      if (targetMsg) {
        const updatedEmbed = new EmbedBuilder()
          .setTitle(newTitle)
          .setDescription(`${newDesc}\n\n${lines.join('\n')}`)
          .setColor(0x2dd4bf);
        await targetMsg.edit({ embeds: [updatedEmbed] }).catch(() => {});
        for (const e of Object.keys(roleMap)) {
          await enqueueRoleAction(() => targetMsg.react(e));
        }
        break;
      }
    }
  }
  res.send(renderDashboardHTML(guild, cfg, 'Reaction Roles updated and synced!'));
});

app.listen(PORT, () => console.log(`Web Dashboard running on port ${PORT}`));

// ==========================================
// MESSAGE LISTENER
// ==========================================
client.on('messageCreate', async (message) => {
  if (!message.guild || message.author.bot) return;

  const db = loadDB();
  const cfg = getGuildConfig(db, message.guild.id);

  cfg.messageCounts[message.author.id] = (cfg.messageCounts[message.author.id] || 0) + 1;

  if (cfg.plugins?.leveling) {
    const cdKey = `${message.guild.id}_${message.author.id}`;
    const lastXpTime = xpCooldowns.get(cdKey) || 0;
    if (Date.now() - lastXpTime >= 25000) {
      xpCooldowns.set(cdKey, Date.now());
      const uData = cfg.leveling.users[message.author.id] || { xp: 0, level: 0 };
      const gained = (cfg.leveling.xpPerMessage || 20) + Math.floor(Math.random() * 10);
      uData.xp += gained;

      let needed = xpForNextLevel(uData.level);
      let leveledUp = false;
      while (uData.xp >= needed) {
        uData.xp -= needed;
        uData.level += 1;
        needed = xpForNextLevel(uData.level);
        leveledUp = true;
      }
      cfg.leveling.users[message.author.id] = uData;

      if (leveledUp && cfg.leveling.announceLevelUp) {
        await message.channel.send(
          `🎉 GG ${message.author}! You leveled up to **Level ${uData.level}**!`
        ).catch(() => {});
      }
    }
  }

  saveDB(db);

  if (afkUsers.has(message.author.id)) {
    afkUsers.delete(message.author.id);
    await message.reply(`👋 Welcome back ${message.author}, I removed your AFK status.`).catch(() => {});
  }

  for (const [uid, reason] of afkUsers.entries()) {
    if (message.mentions.users.has(uid)) {
      await message.reply(`💤 <@${uid}> is currently AFK: *${reason}*`).catch(() => {});
    }
  }

  const contentLower = message.content.toLowerCase();
  const freshAuthorMember = await fetchFreshMember(message.guild, message.author.id);

  if (cfg.plugins?.moderation && cfg.automod.enabled && !hasAuthorizedRoleOrPerm(freshAuthorMember)) {
    const hasBadWord = cfg.automod.badWords.some(word => {
      const regex = new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      return regex.test(contentLower);
    });

    if (hasBadWord) {
      await message.delete().catch(() => {});
      const userId = message.author.id;
      const strikes = cfg.automod.strikes[userId] || 0;

      if (strikes === 0) {
        cfg.automod.strikes[userId] = 1;
        saveDB(db);
        await message.author.send(
          `⚠️ **Auto-Mod Warning in ${message.guild.name}**\n` +
          `Your message was removed for using restricted language.\n` +
          `**If you do this 1 more time, you will automatically receive a Timeout and a /warn.**`
        ).catch(async () => {
          const warnMsg = await message.channel.send(
            `⚠️ ${message.author}, your message was deleted by Auto-Mod. **1 more offense will result in an automatic Timeout + Warn.**`
          );
          setTimeout(() => warnMsg.delete().catch(() => {}), 6000);
        });
        return;
      } else {
        cfg.automod.strikes[userId] = 0;
        if (!cfg.warns[userId]) cfg.warns[userId] = [];
        cfg.warns[userId].push({
          reason: 'Auto-Mod: Repeated restricted language after DM warning',
          mod: client.user.tag,
          date: new Date().toISOString()
        });
        saveDB(db);

        await freshAuthorMember?.timeout(cfg.automod.timeoutMinutes * 60 * 1000, 'Auto-Mod repeated offense').catch(() => {});
        await message.author.send(
          `🔇 **Punishment Applied in ${message.guild.name}**\n` +
          `You repeated restricted language after your warning. You received a **${cfg.automod.timeoutMinutes}-minute Timeout** and a **/warn** (Total warnings: ${cfg.warns[userId].length}).`
        ).catch(() => {});

        const pub = await message.channel.send(
          `🔨 ${message.author} received a **Warn + ${cfg.automod.timeoutMinutes}m Timeout** for repeated Auto-Mod violations.`
        );
        setTimeout(() => pub.delete().catch(() => {}), 7000);
        return;
      }
    }
  }

  const mentionsBeta = /\b(beta\s*tester|beta|tester|testeur|тестер|ベータ)\b/i.test(contentLower);
  const asksHow = /(how|get|become|join|want|apply|can i|como|cómo|quiero|ser|conseguir|obtener|puedo|comment|devenir|obtenir|como virar|quero ser|wie|bekomme|werde|come diventare|как стать|получить)/i.test(contentLower);

  if (mentionsBeta && asksHow) {
    const statusText = cfg.applications.open
      ? '🟢 **Applications are currently OPEN.**'
      : '🔴 **Applications are currently CLOSED.**';

    const embed = new EmbedBuilder()
      .setColor(cfg.applications.open ? 0x2dd4bf : 0xED4245)
      .setTitle('🧪 Beta Tester Applications')
      .setDescription(
        `To apply for Beta Tester, run the **\`/apply\`** command and choose **Beta Tester**.\n\n` +
        `Status: ${statusText}`
      );

    await message.reply({ embeds: [embed] }).catch(() => {});
  }
});

// ==========================================
// SLASH COMMANDS, MODALS, MENUS & BUTTONS
// ==========================================
client.on('interactionCreate', async (interaction) => {
  if (!interaction.guild) return;
  const db = loadDB();
  const cfg = getGuildConfig(db, interaction.guild.id);
  const actorMember = await fetchFreshMember(interaction.guild, interaction.user.id);

  if (interaction.isChatInputCommand()) {
    const cmd = interaction.commandName;

    if (OP_STAFF_COMMANDS.has(cmd) && !hasAuthorizedRoleOrPerm(actorMember)) {
      return interaction.reply({
        content: '🚫 OP command locked. Requires **Co Owner, Owner, Staff, Control, Kurixxa\'s Helper**, or OP server permissions.',
        flags: MessageFlags.Ephemeral
      });
    }

    if (cmd !== 'dashboard' && cfg.disabledCommands.includes(cmd)) {
      return interaction.reply({ content: `🔴 The command \`/${cmd}\` is currently disabled in the Web Dashboard.`, flags: MessageFlags.Ephemeral });
    }

    const targetUserOption = interaction.options.getUser('user');
    if (SELF_PUNISH_BLOCKED.has(cmd) && targetUserOption && targetUserOption.id === interaction.user.id) {
      return interaction.reply({
        content: `❌ You cannot use \`/${cmd}\` on yourself!`,
        flags: MessageFlags.Ephemeral
      });
    }

    if (cmd === 'dashboard') {
      const link = `${DASHBOARD_URL}/guild/${interaction.guild.id}?pass=${encodeURIComponent(DASHBOARD_PASS)}`;
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('Visit dashboard').setStyle(ButtonStyle.Link).setURL(link)
      );
      return interaction.reply({
        content: `⚙️ You can configure **Ape Lounge** on the dashboard.`,
        components: [row],
        flags: MessageFlags.Ephemeral
      });
    }

    if (cmd === 'nuke') {
      const vc = actorMember?.voice?.channel;
      if (!vc) {
        return interaction.reply({
          content: '❌ Tienes que estar conectado a un canal de voz (`VC`) para usar `/nuke`.',
          flags: MessageFlags.Ephemeral
        });
      }

      await interaction.reply({
        content: `☢️ **TACTICAL NUKE INCOMING** en ${vc}...`,
        flags: MessageFlags.Ephemeral
      });

      const played = await playVcSound(vc, interaction.guild, 'nuke');
      if (!played.ok) {
        return interaction.followUp({ content: `❌ ${played.error}`, flags: MessageFlags.Ephemeral });
      }

      const nukeSingleMessage = Array(50).fill('NUKE').join('\n');
      if (vc.isTextBased()) {
        await vc.send(nukeSingleMessage).catch(() => {});
      }
      return;
    }

    if (vcTrollMap.has(cmd)) {
      const vc = actorMember?.voice?.channel;
      if (!vc) {
        return interaction.reply({
          content: `❌ Tienes que estar conectado a un canal de voz (\`VC\`) para usar \`/${cmd}\`.`,
          flags: MessageFlags.Ephemeral
        });
      }

      await interaction.reply({
        content: `🔊 Reproduciendo \`/${cmd}\` en ${vc}...`,
        flags: MessageFlags.Ephemeral
      });

      const played = await playVcSound(vc, interaction.guild, cmd);
      if (!played.ok) {
        return interaction.followUp({ content: `❌ ${played.error}`, flags: MessageFlags.Ephemeral });
      }

      if (vc.isTextBased()) {
        await vc.send(vcTrollMap.get(cmd)).catch(() => {});
      }
      return;
    }

    if (cmd === 'creator') {
      const list = cfg.creatorAlerts?.channels || [];
      const ch = cfg.creatorAlerts?.channelId ? `<#${cfg.creatorAlerts.channelId}>` : 'Not selected';
      const autoStatus = cfg.creatorAlerts?.autoCheckEnabled !== false ? '🟢 Every 60s' : '🔴 Off';
      const formattedList = list.length
        ? list.map((c, i) => `${i + 1}. **${c.platform === 'tiktok' ? 'TikTok' : 'YouTube'}** — ${c.url}`).join('\n')
        : 'No channels linked yet.';
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle(`🎬 ${interaction.guild.name} Creator Channels`)
          .setColor(0x2dd4bf)
          .setDescription(formattedList)
          .addFields(
            { name: 'Alert Channel', value: ch, inline: true },
            { name: 'YouTube Auto-Monitor', value: autoStatus, inline: true }
          )]
      });
    }

    if (cmd === 'video-alert') {
      const platform = interaction.options.getString('platform');
      const title = interaction.options.getString('title');
      const url = interaction.options.getString('url');
      const note = interaction.options.getString('note') || '';
      const result = await publishVideoAlert(interaction.guild, cfg, platform, title, url, note);
      if (!result.ok) {
        return interaction.reply({ content: `❌ ${result.error}`, flags: MessageFlags.Ephemeral });
      }
      return interaction.reply({ content: `✅ Video alert sent to ${result.channel}!`, flags: MessageFlags.Ephemeral });
    }

    if (cmd === 'rank') {
      if (!cfg.plugins?.leveling) return interaction.reply({ content: '🔴 Leveling plugin is disabled.', flags: MessageFlags.Ephemeral });
      const target = interaction.options.getUser('user') || interaction.user;
      const uData = cfg.leveling.users[target.id] || { xp: 0, level: 0 };
      const needed = xpForNextLevel(uData.level);
      const pct = Math.min(100, Math.round((uData.xp / needed) * 100));
      const filled = Math.round(pct / 10);
      const bar = '🟩'.repeat(filled) + '⬛'.repeat(10 - filled);

      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle(`📈 Rank — ${target.tag}`)
          .setThumbnail(target.displayAvatarURL())
          .setColor(0x2dd4bf)
          .addFields(
            { name: 'Level', value: `**${uData.level}**`, inline: true },
            { name: 'XP Progress', value: `**${uData.xp} / ${needed}** (${pct}%)`, inline: true },
            { name: 'Progress Bar', value: bar }
          )]
      });
    }

    if (cmd === 'leaderboard') {
      const entries = Object.entries(cfg.leveling.users || {})
        .sort((a, b) => (b[1].level * 100000 + b[1].xp) - (a[1].level * 100000 + a[1].xp))
        .slice(0, 10);
      const desc = entries.length
        ? entries.map(([uid, d], i) => `**#${i + 1}** <@${uid}> — Level **${d.level}** (${d.xp} XP)`).join('\n')
        : 'No XP recorded yet. Start chatting!';
      return interaction.reply({
        embeds: [new EmbedBuilder().setTitle(`🏆 ${interaction.guild.name} Level Leaderboard`).setDescription(desc).setColor(0x2dd4bf)]
      });
    }

    if (cmd === 'setxp') {
      const target = interaction.options.getUser('user');
      const xp = Math.max(0, interaction.options.getInteger('xp'));
      const lvl = Math.floor(xp / 150);
      cfg.leveling.users[target.id] = { xp: xp % 150, level: lvl };
      saveDB(db);
      return interaction.reply(`✅ Updated **${target.tag}** to **Level ${lvl}** (${xp % 150} XP).`);
    }

    if (cmd === 'resetxp') {
      const target = interaction.options.getUser('user');
      cfg.leveling.users[target.id] = { xp: 0, level: 0 };
      saveDB(db);
      return interaction.reply(`🧹 Reset XP and level for **${target.tag}**.`);
    }

    if (cmd === 'ticket-panel') {
      if (!cfg.plugins?.tickets) return interaction.reply({ content: '🔴 Tickets plugin is disabled.', flags: MessageFlags.Ephemeral });
      const title = interaction.options.getString('title') || '🎫 Support Tickets';
      const desc = interaction.options.getString('description') || 'Need help from Staff? Click **Open Ticket** below to create a private support channel.';
      const embed = new EmbedBuilder().setTitle(title).setDescription(desc).setColor(0x2dd4bf);
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('ticket_open_btn').setLabel('Open Ticket').setEmoji('🎫').setStyle(ButtonStyle.Success)
      );
      await interaction.channel.send({ embeds: [embed], components: [row] });
      return interaction.reply({ content: '✅ Ticket panel created!', flags: MessageFlags.Ephemeral });
    }

    if (cmd === 'ticket-close') {
      const ticketInfo = cfg.tickets.openTickets[interaction.channel.id];
      if (!ticketInfo) return interaction.reply({ content: '❌ This channel is not an active ticket.', flags: MessageFlags.Ephemeral });
      if (ticketInfo.ownerId !== interaction.user.id && !hasAuthorizedRoleOrPerm(actorMember)) {
        return interaction.reply({ content: '🚫 Only the ticket owner or Staff can close this ticket.', flags: MessageFlags.Ephemeral });
      }
      delete cfg.tickets.openTickets[interaction.channel.id];
      saveDB(db);
      await sendAuditLog(interaction.guild, cfg, '🎫 Ticket Closed', `**Ticket:** #${interaction.channel.name}\n**Closed by:** ${interaction.user.tag}`, 0xf43f5e);
      await interaction.reply('🔒 Closing ticket in 3 seconds...');
      setTimeout(() => interaction.channel.delete().catch(() => {}), 3000);
      return;
    }

    if (cmd === 'ticket-add') {
      const ticketInfo = cfg.tickets.openTickets[interaction.channel.id];
      if (!ticketInfo) return interaction.reply({ content: '❌ Run this inside an open ticket channel.', flags: MessageFlags.Ephemeral });
      const user = interaction.options.getUser('user');
      await interaction.channel.permissionOverwrites.edit(user.id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true });
      return interaction.reply(`✅ Added ${user} to this ticket.`);
    }

    if (cmd === 'tag') {
      if (!cfg.plugins?.customCommands) return interaction.reply({ content: '🔴 Custom commands plugin is disabled.', flags: MessageFlags.Ephemeral });
      const name = interaction.options.getString('name').toLowerCase().trim();
      const resp = cfg.customCommands[name];
      if (!resp) return interaction.reply({ content: `❌ Tag \`${name}\` not found. Use \`/tags\` to list available tags.`, flags: MessageFlags.Ephemeral });
      return interaction.reply(resp);
    }

    if (cmd === 'tags') {
      const keys = Object.keys(cfg.customCommands || {});
      return interaction.reply({
        content: keys.length ? `⚡ **Custom Tags:** ${keys.map(k => `\`${k}\``).join(', ')}` : 'No custom tags configured yet.',
        flags: MessageFlags.Ephemeral
      });
    }

    if (cmd === 'invites') {
      const target = interaction.options.getUser('user') || interaction.user;
      const trackedJoins = cfg.inviteCounts[target.id] || 0;
      let activeInviteUses = 0;

      try {
        const guildInvites = await interaction.guild.invites.fetch();
        for (const inv of guildInvites.values()) {
          if (inv.inviter?.id === target.id) {
            activeInviteUses += inv.uses || 0;
          }
        }
      } catch {
        // Ignore if bot lacks permission
      }

      const totalInvites = Math.max(trackedJoins, activeInviteUses);
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle(`📨 Invites — ${target.tag}`)
          .setColor(0x2dd4bf)
          .addFields(
            { name: 'People Joined', value: `**${totalInvites}**`, inline: true },
            { name: 'Tracked Joins', value: `**${trackedJoins}**`, inline: true },
            { name: 'Active Link Uses', value: `**${activeInviteUses}**`, inline: true }
          )]
      });
    }

    if (cmd === 'inviteleaderboard') {
      const entries = Object.entries(cfg.inviteCounts || {})
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10);
      const desc = entries.length
        ? entries.map(([uid, count], i) => `**#${i + 1}** <@${uid}> — **${count}** invite(s)`).join('\n')
        : 'No tracked invites yet.';
      return interaction.reply({
        embeds: [new EmbedBuilder().setTitle(`📨 ${interaction.guild.name} Invite Leaderboard`).setDescription(desc).setColor(0x2dd4bf)]
      });
    }

    if (cmd === 'addinvites') {
      const target = interaction.options.getUser('user');
      const amt = interaction.options.getInteger('amount');
      cfg.inviteCounts[target.id] = Math.max(0, (cfg.inviteCounts[target.id] || 0) + amt);
      saveDB(db);
      return interaction.reply(`✅ **${target.tag}** now has **${cfg.inviteCounts[target.id]}** tracked invite(s).`);
    }

    if (cmd === 'resetinvites') {
      const target = interaction.options.getUser('user');
      cfg.inviteCounts[target.id] = 0;
      saveDB(db);
      return interaction.reply(`🧹 Reset tracked invites for **${target.tag}**.`);
    }

    if (cmd === 'messages') {
      const target = interaction.options.getUser('user') || interaction.user;
      const count = cfg.messageCounts[target.id] || 0;
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle(`💬 Messages Written — ${target.tag}`)
          .setColor(0x2dd4bf)
          .setDescription(`**${target.tag}** has written **${count}** message(s) in **${interaction.guild.name}**.`)]
      });
    }

    if (cmd === 'msgleaderboard') {
      const entries = Object.entries(cfg.messageCounts || {})
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10);
      const desc = entries.length
        ? entries.map(([uid, count], i) => `**#${i + 1}** <@${uid}> — **${count}** messages`).join('\n')
        : 'No messages tracked yet.';
      return interaction.reply({
        embeds: [new EmbedBuilder().setTitle(`💬 ${interaction.guild.name} Top Chatters`).setDescription(desc).setColor(0x2dd4bf)]
      });
    }

    if (cmd === 'members' || cmd === 'membercount') {
      await interaction.guild.members.fetch().catch(() => {});
      const total = interaction.guild.memberCount;
      const bots = interaction.guild.members.cache.filter(m => m.user.bot).size;
      const humans = Math.max(0, total - bots);
      const embed = new EmbedBuilder()
        .setTitle(`👥 ${interaction.guild.name} — Members`)
        .setColor(0x2dd4bf)
        .addFields(
          { name: 'Total Members', value: `**${total}**`, inline: true },
          { name: 'Humans', value: `**${humans}**`, inline: true },
          { name: 'Bots', value: `**${bots}**`, inline: true }
        );
      return interaction.reply({ embeds: [embed] });
    }

    if (cmd === 'serverstats') {
      const g = interaction.guild;
      const textCh = g.channels.cache.filter(c => c.isTextBased() && !c.isThread()).size;
      const voiceCh = g.channels.cache.filter(c => c.type === ChannelType.GuildVoice).size;
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle(`📊 ${g.name} Statistics`)
          .setColor(0x2dd4bf)
          .addFields(
            { name: 'Members', value: `${g.memberCount}`, inline: true },
            { name: 'Roles', value: `${g.roles.cache.size}`, inline: true },
            { name: 'Emojis', value: `${g.emojis.cache.size}`, inline: true },
            { name: 'Text Channels', value: `${textCh}`, inline: true },
            { name: 'Voice Channels', value: `${voiceCh}`, inline: true },
            { name: 'Boosts', value: `${g.premiumSubscriptionCount || 0}`, inline: true }
          )]
      });
    }

    if (cmd === 'uptime') {
      const totalSec = Math.floor(client.uptime / 1000);
      const h = Math.floor(totalSec / 3600);
      const m = Math.floor((totalSec % 3600) / 60);
      const s = totalSec % 60;
      return interaction.reply(`⏱️ Uptime: **${h}h ${m}m ${s}s**`);
    }

    if (cmd === 'invitebot') {
      const url = `https://discord.com/api/oauth2/authorize?client_id=${CLIENT_ID}&permissions=8&scope=bot%20applications.commands`;
      return interaction.reply({ content: `🔗 Invite **Ape Lounge**: ${url}`, flags: MessageFlags.Ephemeral });
    }

    if (cmd === 'rolecheck') {
      const u = interaction.options.getUser('user') || interaction.user;
      const m = await fetchFreshMember(interaction.guild, u.id);
      if (!m) return interaction.reply({ content: '❌ Member not found.', flags: MessageFlags.Ephemeral });
      const roles = m.roles.cache.filter(r => r.id !== interaction.guild.id).map(r => r.name);
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle(`Role Check: ${u.tag}`)
          .setColor(0x2dd4bf)
          .addFields(
            { name: 'OP Access', value: hasAuthorizedRoleOrPerm(m) ? '✅ Authorized (OP)' : '❌ Standard Member', inline: true },
            { name: 'Highest Role', value: `${m.roles.highest}`, inline: true },
            { name: 'Roles', value: roles.length ? roles.join(', ') : 'None' }
          )]
      });
    }

    if (cmd === 'perms') {
      const p = actorMember?.permissions;
      const list = [
        p?.has(PermissionFlagsBits.Administrator) && 'Administrator',
        p?.has(PermissionFlagsBits.BanMembers) && 'Ban Members',
        p?.has(PermissionFlagsBits.KickMembers) && 'Kick Members',
        p?.has(PermissionFlagsBits.ModerateMembers) && 'Timeout / Moderate',
        p?.has(PermissionFlagsBits.ManageMessages) && 'Manage Messages',
        p?.has(PermissionFlagsBits.ManageRoles) && 'Manage Roles',
        p?.has(PermissionFlagsBits.ManageChannels) && 'Manage Channels'
      ].filter(Boolean);
      return interaction.reply({
        content: `🛡️ Your key permissions: **${list.length ? list.join(', ') : 'Standard Member'}** | OP Role/Perm: **${hasAuthorizedRoleOrPerm(actorMember) ? 'Yes' : 'No'}**`,
        flags: MessageFlags.Ephemeral
      });
    }

    if (cmd === 'whois') {
      const u = interaction.options.getUser('user') || interaction.user;
      const m = await fetchFreshMember(interaction.guild, u.id);
      const lvlData = cfg.leveling.users[u.id] || { xp: 0, level: 0 };
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle(`🪪 ${u.tag}`)
          .setThumbnail(u.displayAvatarURL())
          .setColor(m?.displayColor || 0x2dd4bf)
          .addFields(
            { name: 'Level / XP', value: `Lvl **${lvlData.level}** (${lvlData.xp} XP)`, inline: true },
            { name: 'Messages', value: `${cfg.messageCounts[u.id] || 0}`, inline: true },
            { name: 'Invites', value: `${cfg.inviteCounts[u.id] || 0}`, inline: true },
            { name: 'Warnings', value: `${(cfg.warns[u.id] || []).length}`, inline: true },
            { name: 'Created', value: `<t:${Math.floor(u.createdTimestamp / 1000)}:R>`, inline: true },
            { name: 'Joined', value: m ? `<t:${Math.floor(m.joinedTimestamp / 1000)}:R>` : 'N/A', inline: true }
          )]
      });
    }

    if (cmd === 'reaction-roles') {
      const tpl = interaction.options.getString('template');
      const modal = new ModalBuilder().setCustomId('rr_create_modal').setTitle('Create Reaction Roles');
      let title = 'Choose Your Roles';
      let desc = 'React below to automatically receive your roles:';
      let pairs = '🔔 = @Announcements\n🎮 = @Gamer';

      if (tpl === 'notif') {
        title = '🔔 Notification Roles';
        desc = 'React to choose which updates you want to be pinged for:';
        pairs = '📢 = @Announcements\n🎉 = @Events\n🧪 = @Updates';
      } else if (tpl === 'platform') {
        title = '🕹️ Platform Roles';
        desc = 'React with the platform you play on:';
        pairs = '💻 = @PC\n📱 = @Mobile\n🥽 = @VR';
      }

      modal.addComponents(
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('rr_title').setLabel('Embed Title').setStyle(TextInputStyle.Short).setValue(title).setRequired(true)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('rr_desc').setLabel('Description').setStyle(TextInputStyle.Paragraph).setValue(desc).setRequired(true)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('rr_pairs').setLabel('Emoji = @Role or RoleID (one per line)').setStyle(TextInputStyle.Paragraph).setValue(pairs).setRequired(true))
      );
      return interaction.showModal(modal);
    }

    if (cmd === 'edit-reaction-roles') {
      const channelPanels = Object.entries(cfg.reactionRoles).filter(([msgId, data]) => {
        if (data.channelId) return data.channelId === interaction.channel.id;
        return interaction.channel.messages.cache.has(msgId);
      });

      if (channelPanels.length === 0) {
        return interaction.reply({
          content: '❌ No reaction role panels created with `/reaction-roles` were found in this channel.',
          flags: MessageFlags.Ephemeral
        });
      }

      const menu = new StringSelectMenuBuilder()
        .setCustomId('rr_pick_panel_to_edit')
        .setPlaceholder('Choose a reaction role panel from this channel...')
        .addOptions(
          channelPanels.slice(0, 25).map(([msgId, data]) => ({
            label: (data.title || 'Reaction Roles').slice(0, 90),
            description: `${Object.keys(data.roles || {}).length} role(s) • Panel`,
            value: msgId
          }))
        );

      return interaction.reply({
        content: '✏️ Select which reaction role panel in this channel you want to edit:',
        components: [new ActionRowBuilder().addComponents(menu)],
        flags: MessageFlags.Ephemeral
      });
    }

    if (cmd === 'apply') {
      if (!cfg.plugins?.applications || !cfg.applications.open) {
        return interaction.reply({ content: '🔴 **Applications are currently closed.** Please check back later!', flags: MessageFlags.Ephemeral });
      }
      const keys = Object.keys(cfg.applications.templates);
      if (keys.length === 0) return interaction.reply({ content: '⚠️ No application roles are configured yet.', flags: MessageFlags.Ephemeral });

      const menu = new StringSelectMenuBuilder()
        .setCustomId('apply_select_role')
        .setPlaceholder('Select the position you want to apply for...')
        .addOptions(keys.map(k => ({
          label: cfg.applications.templates[k].label,
          description: cfg.applications.templates[k].description.slice(0, 95),
          value: k
        })));

      return interaction.reply({ content: '📋 Choose an application below:', components: [new ActionRowBuilder().addComponents(menu)], flags: MessageFlags.Ephemeral });
    }

    if (cmd === 'ban') {
      const user = interaction.options.getUser('user');
      const reason = interaction.options.getString('reason') || 'No reason provided';
      const member = await fetchFreshMember(interaction.guild, user.id);
      if (!member || !member.bannable) return interaction.reply({ content: '❌ Cannot ban this user.', flags: MessageFlags.Ephemeral });
      await member.ban({ reason });
      await sendAuditLog(interaction.guild, cfg, '🔨 Member Banned', `**User:** ${user.tag}\n**By:** ${interaction.user.tag}\n**Reason:** ${reason}`, 0xf43f5e);
      return interaction.reply(`🔨 **${user.tag}** has been banned. Reason: *${reason}*`);
    }

    if (cmd === 'checkban') {
      const userId = interaction.options.getString('userid').trim();
      const banInfo = await interaction.guild.bans.fetch(userId).catch(() => null);
      if (!banInfo) return interaction.reply({ content: `✅ User ID \`${userId}\` is **not** banned.`, flags: MessageFlags.Ephemeral });
      return interaction.reply({ content: `🔨 User **${banInfo.user.tag}** (\`${userId}\`) is banned. Reason: *${banInfo.reason || 'None'}*`, flags: MessageFlags.Ephemeral });
    }

    if (cmd === 'softban') {
      const user = interaction.options.getUser('user');
      const reason = interaction.options.getString('reason') || 'Softban cleanup';
      const member = await fetchFreshMember(interaction.guild, user.id);
      if (!member || !member.bannable) return interaction.reply({ content: '❌ Cannot softban this user.', flags: MessageFlags.Ephemeral });
      await member.ban({ deleteMessageSeconds: 604800, reason });
      await interaction.guild.members.unban(user.id, 'Softban complete').catch(() => {});
      return interaction.reply(`🧹 **${user.tag}** was softbanned (messages cleared).`);
    }

    if (cmd === 'tempban') {
      const user = interaction.options.getUser('user');
      const minutes = Math.max(1, interaction.options.getInteger('minutes'));
      const reason = interaction.options.getString('reason') || 'Temporary ban';
      const member = await fetchFreshMember(interaction.guild, user.id);
      if (!member || !member.bannable) return interaction.reply({ content: '❌ Cannot tempban this user.', flags: MessageFlags.Ephemeral });
      await member.ban({ reason });
      setTimeout(() => interaction.guild.members.unban(user.id, 'Tempban expired').catch(() => {}), minutes * 60 * 1000);
      return interaction.reply(`⏳ **${user.tag}** tempbanned for **${minutes} minute(s)**.`);
    }

    if (cmd === 'unban') {
      const userId = interaction.options.getString('userid').trim();
      await interaction.guild.members.unban(userId).catch(() => null);
      return interaction.reply(`🔓 Unbanned user ID \`${userId}\` if they were banned.`);
    }

    if (cmd === 'kick') {
      const user = interaction.options.getUser('user');
      const reason = interaction.options.getString('reason') || 'No reason provided';
      const member = await fetchFreshMember(interaction.guild, user.id);
      if (!member || !member.kickable) return interaction.reply({ content: '❌ Cannot kick this user.', flags: MessageFlags.Ephemeral });
      await member.kick(reason);
      await sendAuditLog(interaction.guild, cfg, '👢 Member Kicked', `**User:** ${user.tag}\n**By:** ${interaction.user.tag}\n**Reason:** ${reason}`, 0xf59e0b);
      return interaction.reply(`👢 **${user.tag}** has been kicked. Reason: *${reason}*`);
    }

    if (cmd === 'timeout') {
      const user = interaction.options.getUser('user');
      const minutes = interaction.options.getInteger('minutes');
      const reason = interaction.options.getString('reason') || 'No reason provided';
      const member = await fetchFreshMember(interaction.guild, user.id);
      if (!member || !member.moderatable) return interaction.reply({ content: '❌ Cannot timeout this user.', flags: MessageFlags.Ephemeral });
      await member.timeout(minutes * 60 * 1000, reason);
      return interaction.reply(`🔇 **${user.tag}** has been timed out for **${minutes} minutes**. Reason: *${reason}*`);
    }

    if (cmd === 'untimeout') {
      const user = interaction.options.getUser('user');
      const member = await fetchFreshMember(interaction.guild, user.id);
      if (!member || !member.moderatable) return interaction.reply({ content: '❌ Cannot modify this user.', flags: MessageFlags.Ephemeral });
      await member.timeout(null);
      return interaction.reply(`🔊 Timeout removed for **${user.tag}**.`);
    }

    if (cmd === 'warn') {
      const user = interaction.options.getUser('user');
      const reason = interaction.options.getString('reason');
      if (!cfg.warns[user.id]) cfg.warns[user.id] = [];
      cfg.warns[user.id].push({ reason, mod: interaction.user.tag, date: new Date().toISOString() });
      saveDB(db);
      return interaction.reply(`⚠️ **${user.tag}** has been warned.\nReason: *${reason}*\nTotal warnings: **${cfg.warns[user.id].length}**`);
    }

    if (cmd === 'warnings') {
      const user = interaction.options.getUser('user');
      const list = cfg.warns[user.id] || [];
      if (list.length === 0) return interaction.reply(`✅ **${user.tag}** has 0 warnings.`);
      const formatted = list.map((w, i) => `**${i + 1}.** ${w.reason} *(by ${w.mod})*`).join('\n');
      return interaction.reply({ embeds: [new EmbedBuilder().setTitle(`Warnings for ${user.tag}`).setDescription(formatted).setColor(0xFEE75C)] });
    }

    if (cmd === 'clearwarns') {
      const user = interaction.options.getUser('user');
      cfg.warns[user.id] = [];
      saveDB(db);
      return interaction.reply(`🧹 Cleared all warnings for **${user.tag}**.`);
    }

    if (cmd === 'purge') {
      const amount = Math.min(100, Math.max(1, interaction.options.getInteger('amount')));
      const deleted = await interaction.channel.bulkDelete(amount, true).catch(() => null);
      return interaction.reply({ content: `🗑️ Deleted **${deleted ? deleted.size : 0}** messages.`, flags: MessageFlags.Ephemeral });
    }

    if (cmd === 'purgeuser') {
      const user = interaction.options.getUser('user');
      const limit = Math.min(100, Math.max(1, interaction.options.getInteger('limit') || 50));
      const msgs = await interaction.channel.messages.fetch({ limit }).catch(() => null);
      const userMsgs = msgs ? msgs.filter(m => m.author.id === user.id) : null;
      const deleted = userMsgs ? await interaction.channel.bulkDelete(userMsgs, true).catch(() => null) : null;
      return interaction.reply({ content: `🧹 Deleted **${deleted ? deleted.size : 0}** messages from **${user.tag}**.`, flags: MessageFlags.Ephemeral });
    }

    if (cmd === 'slowmode') {
      const seconds = Math.max(0, Math.min(21600, interaction.options.getInteger('seconds')));
      await interaction.channel.setRateLimitPerUser(seconds);
      return interaction.reply(`⏱️ Channel slowmode set to **${seconds} seconds**.`);
    }

    if (cmd === 'slowinfo') {
      const locked = !interaction.channel.permissionsFor(interaction.guild.roles.everyone)?.has(PermissionFlagsBits.SendMessages);
      return interaction.reply(`ℹ️ Slowmode: **${interaction.channel.rateLimitPerUser || 0}s** | Locked for @everyone: **${locked ? 'Yes 🔒' : 'No 🔓'}**`);
    }

    if (cmd === 'afklist') {
      const entries = Array.from(afkUsers.entries()).map(([uid, r]) => `<@${uid}> — *${r}*`);
      return interaction.reply({ content: entries.length ? `💤 **AFK Users:**\n${entries.join('\n')}` : '✅ Nobody is currently AFK.', flags: MessageFlags.Ephemeral });
    }

    if (cmd === 'clearafk') {
      afkUsers.delete(interaction.user.id);
      return interaction.reply({ content: '✅ Your AFK status has been cleared.', flags: MessageFlags.Ephemeral });
    }

    if (cmd === 'lock' || cmd === 'unlock') {
      const locking = cmd === 'lock';
      await interaction.channel.permissionOverwrites.edit(interaction.guild.roles.everyone, { SendMessages: !locking });
      return interaction.reply(locking ? '🔒 Channel locked.' : '🔓 Channel unlocked.');
    }

    if (cmd === 'nick') {
      const user = interaction.options.getUser('user');
      const nick = interaction.options.getString('nickname') || null;
      const member = await fetchFreshMember(interaction.guild, user.id);
      if (!member || !member.manageable) return interaction.reply({ content: '❌ Cannot change nickname.', flags: MessageFlags.Ephemeral });
      await member.setNickname(nick);
      return interaction.reply(`✏️ Updated nickname for **${user.tag}** to **${nick || 'default'}**.`);
    }

    if (cmd === 'role') {
      const action = interaction.options.getString('action');
      const user = interaction.options.getUser('user');
      const role = interaction.options.getRole('role');
      const member = await fetchFreshMember(interaction.guild, user.id);
      if (!member) return interaction.reply({ content: '❌ Member not found.', flags: MessageFlags.Ephemeral });
      if (action === 'add') {
        await member.roles.add(role);
        return interaction.reply(`✅ Added ${role} to **${user.tag}**.`);
      } else {
        await member.roles.remove(role);
        return interaction.reply(`✅ Removed ${role} from **${user.tag}**.`);
      }
    }

    if (cmd === 'vcmove') {
      const user = interaction.options.getUser('user');
      const channel = interaction.options.getChannel('channel');
      const member = await fetchFreshMember(interaction.guild, user.id);
      if (!member || !member.voice.channel) return interaction.reply({ content: '❌ User is not in a voice channel.', flags: MessageFlags.Ephemeral });
      await member.voice.setChannel(channel);
      return interaction.reply(`🔊 Moved **${user.tag}** to ${channel}.`);
    }

    if (cmd === 'vckick') {
      const user = interaction.options.getUser('user');
      const member = await fetchFreshMember(interaction.guild, user.id);
      if (!member || !member.voice.channel) return interaction.reply({ content: '❌ User is not in a voice channel.', flags: MessageFlags.Ephemeral });
      await member.voice.disconnect();
      return interaction.reply(`🔇 Disconnected **${user.tag}** from voice.`);
    }

    if (cmd === 'dm') {
      const user = interaction.options.getUser('user');
      const text = interaction.options.getString('message');
      const senderName = actorMember?.displayName || interaction.user.username;
      const sent = await user.send(
        `📩 Message from **${interaction.guild.name}**:\n${text}\n\n[sent by *${senderName}*]`
      ).catch(() => null);
      return interaction.reply({
        content: sent ? `✅ Sent DM to **${user.tag}** ([sent by *${senderName}*]).` : `❌ Could not DM **${user.tag}**.`,
        flags: MessageFlags.Ephemeral
      });
    }

    if (cmd === 'help') {
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle('🦍 Ape Lounge All-in-One Hub')
          .setColor(0x2dd4bf)
          .setDescription(`**${allCommandNames.length}** commands combining **Arcane, Tickety, Appy, Carl-bot, Sapphire, Creator Alerts, Invite Tracker & VC Trolls**.`)
          .addFields(
            { name: '🔊 VC Trolls (/nuke + 20)', value: '`/nuke`, `/siren`, `/jumpscare`, `/airhorn`, `/bruh`, `/vineboom`, `/bonk`, `/sus`, `/metalpipe`, `/windowsxp`, `/dialup`, `/alarm`, `/dramatic`, `/fart`, `/crickets`, `/sadviolin`, `/tada`, `/oof`, `/animewow`, `/rickroll`, `/vcspam`' },
            { name: '🎬 Creator Alerts & Arcane', value: '`/creator`, `/video-alert`, `/rank`, `/leaderboard`, `/setxp`, `/resetxp`, `/invites`, `/inviteleaderboard`, `/addinvites`, `/resetinvites`, `/messages`, `/msgleaderboard`' },
            { name: '🎫 Tickety, Appy & Carl-bot', value: '`/dashboard`, `/ticket-panel`, `/ticket-close`, `/ticket-add`, `/apply`, `/reaction-roles`, `/edit-reaction-roles`, `/tag`, `/tags`' },
            { name: '🛡️ OP Moderation & Utilities', value: '`/ban`, `/kick`, `/timeout`, `/warn`, `/purge`, `/slowmode`, `/lock`, `/unlock`, `/members`, `/serverstats`, `/whois`, `/poll`, `/remind`, `/math`, `/snipe`, `/note`, `/todo`, `/qr`' }
          )]
      });
    }

    if (cmd === 'ping') return interaction.reply(`🏓 Pong! WebSocket latency: **${client.ws.ping}ms**`);

    if (cmd === 'botping') {
      const sent = await interaction.reply({ content: '📡 Measuring latency...', fetchReply: true });
      const roundtrip = sent.createdTimestamp - interaction.createdTimestamp;
      return interaction.editReply(`📡 **Roundtrip:** **${roundtrip}ms** | **WS Heartbeat:** **${client.ws.ping}ms**`);
    }

    if (cmd === 'serverinfo') {
      const g = interaction.guild;
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle(g.name)
          .setThumbnail(g.iconURL())
          .setColor(0x2dd4bf)
          .addFields(
            { name: 'Owner', value: `<@${g.ownerId}>`, inline: true },
            { name: 'Members', value: `${g.memberCount}`, inline: true },
            { name: 'Channels', value: `${g.channels.cache.size}`, inline: true },
            { name: 'Roles', value: `${g.roles.cache.size}`, inline: true },
            { name: 'Boosts', value: `${g.premiumSubscriptionCount || 0} (Tier ${g.premiumTier})`, inline: true }
          )]
      });
    }

    if (cmd === 'botinfo') {
      const uptimeMins = Math.floor(client.uptime / 60000);
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle('Ape Lounge Bot Info')
          .setColor(0x2dd4bf)
          .addFields(
            { name: 'Servers', value: `${client.guilds.cache.size}`, inline: true },
            { name: 'Commands', value: `${allCommandNames.length}`, inline: true },
            { name: 'Uptime', value: `${uptimeMins} minutes`, inline: true }
          )]
      });
    }

    if (cmd === 'userinfo') {
      const user = interaction.options.getUser('user') || interaction.user;
      const member = await fetchFreshMember(interaction.guild, user.id);
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle(user.tag)
          .setThumbnail(user.displayAvatarURL())
          .setColor(0x2dd4bf)
          .addFields(
            { name: 'ID', value: user.id, inline: true },
            { name: 'Created', value: `<t:${Math.floor(user.createdTimestamp / 1000)}:R>`, inline: true },
            { name: 'Joined', value: member ? `<t:${Math.floor(member.joinedTimestamp / 1000)}:R>` : 'N/A', inline: true }
          )]
      });
    }

    if (cmd === 'userid') {
      const u = interaction.options.getUser('user') || interaction.user;
      return interaction.reply({ content: `🆔 ID for **${u.tag}**: \`${u.id}\``, flags: MessageFlags.Ephemeral });
    }

    if (cmd === 'roleid') {
      const r = interaction.options.getRole('role');
      return interaction.reply({ content: `🏷️ ID for **${r.name}**: \`${r.id}\``, flags: MessageFlags.Ephemeral });
    }

    if (cmd === 'channelid') {
      const c = interaction.options.getChannel('channel') || interaction.channel;
      return interaction.reply({ content: `📌 ID for **#${c.name}**: \`${c.id}\``, flags: MessageFlags.Ephemeral });
    }

    if (cmd === 'avatar') {
      const user = interaction.options.getUser('user') || interaction.user;
      return interaction.reply({ embeds: [new EmbedBuilder().setTitle(`${user.tag}'s Avatar`).setImage(user.displayAvatarURL({ size: 1024 })).setColor(0x2dd4bf)] });
    }

    if (cmd === 'banner') {
      const user = await interaction.options.getUser('user')?.fetch() || await interaction.user.fetch();
      const url = user.bannerURL({ size: 1024 });
      if (!url) return interaction.reply({ content: `❌ **${user.tag}** does not have a banner set.`, flags: MessageFlags.Ephemeral });
      return interaction.reply({ embeds: [new EmbedBuilder().setTitle(`${user.tag}'s Banner`).setImage(url).setColor(0x2dd4bf)] });
    }

    if (cmd === 'roleinfo') {
      const role = interaction.options.getRole('role');
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle(`Role: ${role.name}`)
          .setColor(role.color || 0x2dd4bf)
          .addFields(
            { name: 'ID', value: role.id, inline: true },
            { name: 'Members', value: `${role.members.size}`, inline: true },
            { name: 'Position', value: `${role.position}`, inline: true }
          )]
      });
    }

    if (cmd === 'channelinfo') {
      const ch = interaction.options.getChannel('channel') || interaction.channel;
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle(`Channel: #${ch.name}`)
          .setColor(0x2dd4bf)
          .addFields(
            { name: 'ID', value: ch.id, inline: true },
            { name: 'Type', value: `${ch.type}`, inline: true },
            { name: 'Slowmode', value: `${ch.rateLimitPerUser || 0}s`, inline: true }
          )]
      });
    }

    if (cmd === 'boostinfo') {
      return interaction.reply(`🚀 **${interaction.guild.name}** has **${interaction.guild.premiumSubscriptionCount || 0}** boosts (**Level ${interaction.guild.premiumTier}**).`);
    }

    if (cmd === 'emojis') {
      const list = interaction.guild.emojis.cache.map(e => `${e} \`:${e.name}:\``).slice(0, 30).join(' ') || 'No custom emojis.';
      return interaction.reply({ embeds: [new EmbedBuilder().setTitle('Custom Emojis').setDescription(list).setColor(0x2dd4bf)] });
    }

    if (cmd === 'roleslist') {
      const list = interaction.guild.roles.cache.filter(r => r.id !== interaction.guild.id).map(r => `${r}`).slice(0, 35).join(', ') || 'None';
      return interaction.reply({ embeds: [new EmbedBuilder().setTitle('Server Roles').setDescription(list).setColor(0x2dd4bf)] });
    }

    if (cmd === 'poll') {
      const q = interaction.options.getString('question');
      const msg = await interaction.reply({
        embeds: [new EmbedBuilder().setTitle('📊 Poll').setDescription(q).setColor(0xFEE75C).setFooter({ text: `By ${interaction.user.tag}` })],
        fetchReply: true
      });
      await msg.react('👍');
      await msg.react('👎');
      return;
    }

    if (cmd === 'announce') {
      await interaction.channel.send({
        embeds: [new EmbedBuilder().setTitle(`📢 ${interaction.options.getString('title')}`).setDescription(interaction.options.getString('message')).setColor(0x2dd4bf).setTimestamp()]
      });
      return interaction.reply({ content: '✅ Announcement posted!', flags: MessageFlags.Ephemeral });
    }

    if (cmd === 'say') {
      await interaction.channel.send(interaction.options.getString('text'));
      return interaction.reply({ content: '✅ Sent!', flags: MessageFlags.Ephemeral });
    }

    if (cmd === 'remind') {
      const mins = Math.min(1440, Math.max(1, interaction.options.getInteger('minutes')));
      const note = interaction.options.getString('note');
      setTimeout(() => interaction.channel.send(`⏰ ${interaction.user}, reminder: **${note}**`).catch(() => {}), mins * 60 * 1000);
      return interaction.reply(`⏰ I will remind you in **${mins} minute(s)**: *${note}*`);
    }

    if (cmd === 'timer') {
      const secs = Math.min(300, Math.max(1, interaction.options.getInteger('seconds')));
      const label = interaction.options.getString('label') || 'Timer';
      setTimeout(() => interaction.channel.send(`⏲️ ${interaction.user}, **${label}** (${secs}s) finished!`).catch(() => {}), secs * 1000);
      return interaction.reply(`⏲️ Timer **${label}** set for **${secs} second(s)**.`);
    }

    if (cmd === 'stopwatch') {
      const nowSec = Math.floor(Date.now() / 1000);
      return interaction.reply(`⏱️ Stopwatch started: <t:${nowSec}:R> (\`<t:${nowSec}:R>\`)`);
    }

    if (cmd === 'math') {
      const expr = interaction.options.getString('expression');
      if (!/^[0-9+\-*/().\s%]+$/.test(expr)) return interaction.reply({ content: '❌ Invalid math expression.', flags: MessageFlags.Ephemeral });
      try {
        return interaction.reply(`🧮 \`${expr}\` = **${Function(`"use strict"; return (${expr})`)()}**`);
      } catch {
        return interaction.reply({ content: '❌ Could not calculate expression.', flags: MessageFlags.Ephemeral });
      }
    }

    if (cmd === 'snipe') {
      const sniped = snipedMessages.get(interaction.channel.id);
      if (!sniped) return interaction.reply({ content: '🕵️ Nothing to snipe here.', flags: MessageFlags.Ephemeral });
      return interaction.reply({
        embeds: [new EmbedBuilder().setAuthor({ name: sniped.author, iconURL: sniped.avatar }).setDescription(sniped.content).setColor(0xED4245).setTimestamp(sniped.time)]
      });
    }

    if (cmd === 'calc') {
      const pct = interaction.options.getNumber('percent');
      const val = interaction.options.getNumber('value');
      const res = (pct / 100) * val;
      return interaction.reply(`📐 **${pct}%** of **${val}** = **${res}** (Plus: ${val + res} | Minus: ${val - res})`);
    }

    if (cmd === 'percentchange') {
      const oldVal = interaction.options.getNumber('old_value');
      const newVal = interaction.options.getNumber('new_value');
      if (oldVal === 0) return interaction.reply({ content: '❌ Old value cannot be 0.', flags: MessageFlags.Ephemeral });
      const diff = newVal - oldVal;
      const pct = ((diff / Math.abs(oldVal)) * 100).toFixed(2);
      return interaction.reply(`📈 Change from **${oldVal}** to **${newVal}**: **${diff >= 0 ? '+' : ''}${pct}%** (${diff >= 0 ? '+' : ''}${diff})`);
    }

    if (cmd === 'splitbill') {
      const total = interaction.options.getNumber('total');
      const people = Math.max(1, interaction.options.getInteger('people'));
      return interaction.reply(`🧾 Total **${total.toFixed(2)}** ÷ **${people}** people = **${(total / people).toFixed(2)}** each.`);
    }

    if (cmd === 'age') {
      const y = interaction.options.getInteger('year');
      const m = interaction.options.getInteger('month');
      const d = interaction.options.getInteger('day');
      const birth = new Date(y, m - 1, d);
      if (isNaN(birth.getTime()) || birth > new Date()) {
        return interaction.reply({ content: '❌ Enter a valid past birth date.', flags: MessageFlags.Ephemeral });
      }
      const today = new Date();
      let age = today.getFullYear() - y;
      const monthDiff = today.getMonth() - (m - 1);
      if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < d)) age--;
      return interaction.reply(`🎂 Age: **${age}** year(s) old.`);
    }

    if (cmd === 'roman') {
      const num = interaction.options.getInteger('number');
      const rom = toRoman(num);
      if (!rom) return interaction.reply({ content: '❌ Enter an integer from 1 to 3999.', flags: MessageFlags.Ephemeral });
      return interaction.reply(`🏛️ **${num}** = **${rom}**`);
    }

    if (cmd === 'binary') {
      const bin = interaction.options.getString('text').split('').map(c => c.charCodeAt(0).toString(2).padStart(8, '0')).join(' ');
      return interaction.reply(`💻 \`${bin.slice(0, 1900)}\``);
    }

    if (cmd === 'hexencode') {
      const hex = Buffer.from(interaction.options.getString('text'), 'utf8').toString('hex');
      return interaction.reply(`🔢 \`${hex.slice(0, 1900)}\``);
    }

    if (cmd === 'rot13') {
      const out = interaction.options.getString('text').replace(/[a-zA-Z]/g, ch => {
        const base = ch <= 'Z' ? 65 : 97;
        return String.fromCharCode(((ch.charCodeAt(0) - base + 13) % 26) + base);
      });
      return interaction.reply(`🔄 \`${out.slice(0, 1900)}\``);
    }

    if (cmd === 'slug') {
      const slug = interaction.options.getString('text').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      return interaction.reply(`🔗 \`${slug || 'empty'}\``);
    }

    if (cmd === 'extracturls') {
      const matches = interaction.options.getString('text').match(/https?:\/\/[^\s]+/gi) || [];
      return interaction.reply({
        content: matches.length ? `🔎 Found URLs:\n${matches.slice(0, 15).join('\n')}` : '❌ No URLs found in text.',
        flags: MessageFlags.Ephemeral
      });
    }

    if (cmd === 'randomnum') {
      const min = interaction.options.getInteger('min');
      const max = interaction.options.getInteger('max');
      if (min > max) return interaction.reply({ content: '❌ Min must be less than or equal to max.', flags: MessageFlags.Ephemeral });
      const n = Math.floor(Math.random() * (max - min + 1)) + min;
      return interaction.reply(`🔢 Random number (${min}–${max}): **${n}**`);
    }

    if (cmd === 'dicepool') {
      const count = Math.min(20, Math.max(1, interaction.options.getInteger('count')));
      const sides = Math.min(100, Math.max(2, interaction.options.getInteger('sides')));
      const rolls = Array.from({ length: count }, () => Math.floor(Math.random() * sides) + 1);
      const sum = rolls.reduce((a, b) => a + b, 0);
      return interaction.reply(`🎲 **${count}d${sides}:** [ ${rolls.join(', ')} ] → Sum: **${sum}**`);
    }

    if (cmd === 'coinflipmany') {
      const amount = Math.min(25, Math.max(1, interaction.options.getInteger('amount')));
      let heads = 0;
      let tails = 0;
      const flips = Array.from({ length: amount }, () => {
        const isH = Math.random() < 0.5;
        if (isH) heads++;
        else tails++;
        return isH ? 'H' : 'T';
      });
      return interaction.reply(`🪙 **${amount} Flips:** ${flips.join(' ')} — **Heads:** ${heads} | **Tails:** ${tails}`);
    }

    if (cmd === 'tz') {
      const offset = interaction.options.getNumber('utc_offset');
      if (offset < -12 || offset > 14) return interaction.reply({ content: '❌ Offset must be between -12 and +14.', flags: MessageFlags.Ephemeral });
      const shifted = new Date(Date.now() + offset * 3600 * 1000);
      return interaction.reply(`🌍 UTC${offset >= 0 ? `+${offset}` : offset}: **${shifted.toUTCString().replace('GMT', '')}**`);
    }

    if (cmd === 'tempconvert') {
      const v = interaction.options.getNumber('value');
      const mode = interaction.options.getString('unit');
      if (mode === 'c2f') return interaction.reply(`🌡️ **${v}°C** = **${((v * 9) / 5 + 32).toFixed(1)}°F**`);
      return interaction.reply(`🌡️ **${v}°F** = **${(((v - 32) * 5) / 9).toFixed(1)}°C**`);
    }

    if (cmd === 'unitconvert') {
      const v = interaction.options.getNumber('value');
      const mode = interaction.options.getString('mode');
      const map = {
        km2mi: `${v} km = **${(v * 0.621371).toFixed(2)} mi**`,
        mi2km: `${v} mi = **${(v * 1.60934).toFixed(2)} km**`,
        kg2lb: `${v} kg = **${(v * 2.20462).toFixed(2)} lb**`,
        lb2kg: `${v} lb = **${(v * 0.453592).toFixed(2)} kg**`
      };
      return interaction.reply(`📏 ${map[mode]}`);
    }

    if (cmd === 'unix') {
      const mins = interaction.options.getInteger('add_minutes') || 0;
      const ts = Math.floor((Date.now() + mins * 60000) / 1000);
      return interaction.reply(`🕒 Timestamp: <t:${ts}:F> — Relative: <t:${ts}:R> (\`<t:${ts}:R>\`)`);
    }

    if (cmd === 'uuid') return interaction.reply(`🆔 \`${crypto.randomUUID()}\``);

    if (cmd === 'password') {
      const len = Math.min(64, Math.max(8, interaction.options.getInteger('length') || 16));
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*';
      let pass = '';
      for (let i = 0; i < len; i++) pass += chars[crypto.randomInt(0, chars.length)];
      return interaction.reply({ content: `🔐 Generated password: \`${pass}\``, flags: MessageFlags.Ephemeral });
    }

    if (cmd === 'hash') {
      const h = crypto.createHash('sha256').update(interaction.options.getString('text')).digest('hex');
      return interaction.reply(`#️⃣ SHA-256: \`${h}\``);
    }

    if (cmd === 'base64') {
      const action = interaction.options.getString('action');
      const text = interaction.options.getString('text');
      const out = action === 'encode' ? Buffer.from(text).toString('base64') : Buffer.from(text, 'base64').toString('utf8');
      return interaction.reply(`🔤 Base64 (${action}): \`${out}\``);
    }

    if (cmd === 'color') {
      const raw = interaction.options.getString('hex').replace('#', '').trim();
      if (!/^[0-9a-fA-F]{6}$/.test(raw)) return interaction.reply({ content: '❌ Provide a 6-digit hex color like `#2dd4bf`.', flags: MessageFlags.Ephemeral });
      return interaction.reply({ embeds: [new EmbedBuilder().setTitle(`Color #${raw.toUpperCase()}`).setColor(parseInt(raw, 16))] });
    }

    if (cmd === 'wordcount') {
      const t = interaction.options.getString('text').trim();
      const words = t ? t.split(/\s+/).length : 0;
      return interaction.reply(`📝 Words: **${words}** | Characters: **${t.length}**`);
    }

    if (cmd === 'reverse') return interaction.reply(`🔁 ${interaction.options.getString('text').split('').reverse().join('')}`);
    if (cmd === 'uppercase') return interaction.reply(interaction.options.getString('text').toUpperCase());
    if (cmd === 'lowercase') return interaction.reply(interaction.options.getString('text').toLowerCase());

    if (cmd === 'embed') {
      const cRaw = (interaction.options.getString('color') || '#2dd4bf').replace('#', '');
      const color = /^[0-9a-fA-F]{6}$/.test(cRaw) ? parseInt(cRaw, 16) : 0x2dd4bf;
      return interaction.reply({
        embeds: [new EmbedBuilder().setTitle(interaction.options.getString('title')).setDescription(interaction.options.getString('description')).setColor(color)]
      });
    }

    if (cmd === 'note') {
      const action = interaction.options.getString('action');
      const uid = interaction.user.id;
      cfg.notes[uid] = cfg.notes[uid] || [];
      if (action === 'add') {
        const content = interaction.options.getString('content');
        if (!content) return interaction.reply({ content: '❌ Provide note content.', flags: MessageFlags.Ephemeral });
        cfg.notes[uid].push(content);
        saveDB(db);
        return interaction.reply({ content: '🗒️ Note saved!', flags: MessageFlags.Ephemeral });
      } else if (action === 'list') {
        const txt = cfg.notes[uid].length ? cfg.notes[uid].map((n, i) => `${i + 1}. ${n}`).join('\n') : 'No saved notes.';
        return interaction.reply({ content: `🗒️ **Your Notes:**\n${txt}`, flags: MessageFlags.Ephemeral });
      } else {
        cfg.notes[uid] = [];
        saveDB(db);
        return interaction.reply({ content: '🧹 Notes cleared.', flags: MessageFlags.Ephemeral });
      }
    }

    if (cmd === 'delnote') {
      const idx = interaction.options.getInteger('index') - 1;
      const uid = interaction.user.id;
      cfg.notes[uid] = cfg.notes[uid] || [];
      if (idx < 0 || idx >= cfg.notes[uid].length) return interaction.reply({ content: '❌ Invalid note number.', flags: MessageFlags.Ephemeral });
      const [removed] = cfg.notes[uid].splice(idx, 1);
      saveDB(db);
      return interaction.reply({ content: `🗑️ Deleted note: *${removed}*`, flags: MessageFlags.Ephemeral });
    }

    if (cmd === 'noteinfo') {
      const count = (cfg.notes[interaction.user.id] || []).length;
      return interaction.reply({ content: `🗒️ You have **${count}** saved note(s).`, flags: MessageFlags.Ephemeral });
    }

    if (cmd === 'todo') {
      const action = interaction.options.getString('action');
      const uid = interaction.user.id;
      cfg.todos[uid] = cfg.todos[uid] || [];
      if (action === 'add') {
        const task = interaction.options.getString('task');
        if (!task) return interaction.reply({ content: '❌ Provide a task.', flags: MessageFlags.Ephemeral });
        cfg.todos[uid].push(task);
        saveDB(db);
        return interaction.reply({ content: `✅ Added task: **${task}**`, flags: MessageFlags.Ephemeral });
      } else if (action === 'list') {
        const txt = cfg.todos[uid].length ? cfg.todos[uid].map((t, i) => `⬜ ${i + 1}. ${t}`).join('\n') : 'To-do list is empty.';
        return interaction.reply({ content: `📋 **Your To-Do List:**\n${txt}`, flags: MessageFlags.Ephemeral });
      } else {
        cfg.todos[uid] = [];
        saveDB(db);
        return interaction.reply({ content: '🎉 Cleared your to-do list!', flags: MessageFlags.Ephemeral });
      }
    }

    if (cmd === 'deltodo') {
      const idx = interaction.options.getInteger('index') - 1;
      const uid = interaction.user.id;
      cfg.todos[uid] = cfg.todos[uid] || [];
      if (idx < 0 || idx >= cfg.todos[uid].length) return interaction.reply({ content: '❌ Invalid task number.', flags: MessageFlags.Ephemeral });
      const [removed] = cfg.todos[uid].splice(idx, 1);
      saveDB(db);
      return interaction.reply({ content: `✅ Removed task: *${removed}*`, flags: MessageFlags.Ephemeral });
    }

    if (cmd === 'todoinfo') {
      const count = (cfg.todos[interaction.user.id] || []).length;
      return interaction.reply({ content: `📋 You have **${count}** active task(s).`, flags: MessageFlags.Ephemeral });
    }

    if (cmd === 'pick') {
      const items = interaction.options.getString('options').split(',').map(s => s.trim()).filter(Boolean);
      if (items.length < 2) return interaction.reply({ content: '❌ Enter at least 2 options separated by commas.', flags: MessageFlags.Ephemeral });
      return interaction.reply(`🎯 I pick: **${items[Math.floor(Math.random() * items.length)]}**`);
    }

    if (cmd === 'teams') {
      const list = interaction.options.getString('players').split(',').map(s => s.trim()).filter(Boolean).sort(() => Math.random() - 0.5);
      const mid = Math.ceil(list.length / 2);
      return interaction.reply(`⚔️ **Team A:** ${list.slice(0, mid).join(', ') || 'None'}\n🛡️ **Team B:** ${list.slice(mid).join(', ') || 'None'}`);
    }

    if (cmd === 'countdown') {
      const secs = Math.min(60, Math.max(1, interaction.options.getInteger('seconds')));
      await interaction.reply(`⏳ Countdown started for **${secs} seconds**...`);
      setTimeout(() => interaction.channel.send(`🔔 Time's up! (${secs}s finished)`).catch(() => {}), secs * 1000);
      return;
    }

    if (cmd === 'afk') {
      const reason = interaction.options.getString('reason') || 'AFK';
      afkUsers.set(interaction.user.id, reason);
      return interaction.reply(`💤 ${interaction.user} is now AFK: *${reason}*`);
    }

    if (cmd === 'qr') {
      const encoded = encodeURIComponent(interaction.options.getString('data'));
      const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=${encoded}`;
      return interaction.reply({ embeds: [new EmbedBuilder().setTitle('📱 QR Code').setImage(qrUrl).setColor(0x2dd4bf)] });
    }

    if (cmd === 'shorten') {
      return interaction.reply(`\`\`\`\n${interaction.options.getString('text')}\n\`\`\``);
    }

    if (cmd === 'jsonfmt') {
      try {
        const parsed = JSON.parse(interaction.options.getString('raw'));
        return interaction.reply(`\`\`\`json\n${JSON.stringify(parsed, null, 2).slice(0, 1800)}\n\`\`\``);
      } catch {
        return interaction.reply({ content: '❌ Invalid JSON string.', flags: MessageFlags.Ephemeral });
      }
    }

    if (cmd === 'pinghost') {
      const target = interaction.options.getString('url').trim();
      const start = Date.now();
      try {
        const resp = await fetch(target.startsWith('http') ? target : `https://${target}`);
        return interaction.reply(`🌐 **${target}** responded with status **${resp.status}** in **${Date.now() - start}ms**.`);
      } catch {
        return interaction.reply({ content: `❌ Could not reach **${target}**.`, flags: MessageFlags.Ephemeral });
      }
    }

    if (cmd === 'inviteinfo') {
      const raw = interaction.options.getString('invite').trim().split('/').pop();
      try {
        const inv = await client.fetchInvite(raw);
        return interaction.reply(`📨 Invite to **${inv.guild?.name || 'Server'}** | Members: **${inv.memberCount || 'N/A'}** | Expires: ${inv.expiresTimestamp ? `<t:${Math.floor(inv.expiresTimestamp / 1000)}:R>` : 'Never'}`);
      } catch {
        return interaction.reply({ content: '❌ Invalid or expired invite.', flags: MessageFlags.Ephemeral });
      }
    }

    if (cmd === 'threadcreate') {
      const thread = await interaction.channel.threads.create({
        name: interaction.options.getString('name').slice(0, 90),
        autoArchiveDuration: 1440
      });
      return interaction.reply(`🧵 Created thread ${thread}`);
    }

    const jokes = [
      'Why do programmers prefer dark mode? Because light attracts bugs!',
      'Why did the Discord bot go to therapy? It had too many unresolved promises!',
      'What do you call a fake noodle? An impasta!',
      'Why don\'t scientists trust atoms? Because they make up everything!'
    ];
    const facts = [
      'Octopuses have three hearts and blue blood.',
      'Honey never spoils—archaeologists found 3,000-year-old edible honey.',
      'A day on Venus is longer than a year on Venus.',
      'Bananas are berries, while strawberries are not.'
    ];

    if (cmd === 'talk') {
      const mode = interaction.options.getString('mode') || 'joke';
      const prompt = interaction.options.getString('prompt');
      if (prompt) return interaction.reply(`💬 **You:** "${prompt}"\n🤖 **Ape Lounge:** Got it! Here's a joke: *${jokes[Math.floor(Math.random() * jokes.length)]}*`);
      if (mode === 'fact') return interaction.reply(`🧠 **Fun Fact:** ${facts[Math.floor(Math.random() * facts.length)]}`);
      if (mode === 'chat') return interaction.reply('🤖 Ape Lounge online and ready! Need anything?');
      return interaction.reply(`😂 **Joke:** ${jokes[Math.floor(Math.random() * jokes.length)]}`);
    }

    if (cmd === 'joke') return interaction.reply(`😂 ${jokes[Math.floor(Math.random() * jokes.length)]}`);
    if (cmd === 'fact') return interaction.reply(`🧠 ${facts[Math.floor(Math.random() * facts.length)]}`);
    if (cmd === 'quote') {
      const quotes = ['Small consistent steps beat big rare efforts.', 'Build first, polish fast.', 'Stay curious and keep shipping.'];
      return interaction.reply(`✨ *"${quotes[Math.floor(Math.random() * quotes.length)]}"*`);
    }
    if (cmd === 'roast') {
      const roasts = ['Your Wi-Fi has more packet loss than a broken sieve.', 'Even a calculator looks confused at your math sometimes.'];
      return interaction.reply(`🔥 ${roasts[Math.floor(Math.random() * roasts.length)]}`);
    }
    if (cmd === 'compliment') {
      const comps = ['Solid energy in the chat today!', 'You bring great ideas to the server.'];
      return interaction.reply(`💖 ${comps[Math.floor(Math.random() * comps.length)]}`);
    }
    if (cmd === 'rate') return interaction.reply(`⭐ I rate **${interaction.options.getString('thing')}** a **${Math.floor(Math.random() * 11)}/10**!`);
    if (cmd === 'ship') {
      const u1 = interaction.options.getUser('user1');
      const u2 = interaction.options.getUser('user2');
      return interaction.reply(`💘 **${u1.username}** + **${u2.username}** = **${Math.floor(Math.random() * 101)}%** match!`);
    }
    if (cmd === 'trivia') return interaction.reply('❓ **Trivia:** Which planet is known as the Red Planet?\n||Answer: Mars||');
    if (cmd === 'riddle') return interaction.reply('🧩 **Riddle:** What has keys that open no locks, space but no room, and you can enter without going inside?\n||Answer: A keyboard||');
    if (cmd === 'emojify') {
      const map = { a: '🇦', b: '🇧', c: '🇨', d: '🇩', e: '🇪', f: '🇫', g: '🇬', h: '🇭', i: '🇮', j: '🇯', k: '🇰', l: '🇱', m: '🇲', n: '🇳', o: '🇴', p: '🇵', q: '🇶', r: '🇷', s: '🇸', t: '🇹', u: '🇺', v: '🇻', w: '🇼', x: '🇽', y: '🇾', z: '🇿' };
      const out = interaction.options.getString('text').toLowerCase().split('').map(ch => map[ch] || ch).join(' ');
      return interaction.reply(out.slice(0, 1900));
    }
    if (cmd === 'clap') return interaction.reply(interaction.options.getString('text').trim().split(/\s+/).join(' 👏 '));
    if (cmd === 'mock') {
      const out = interaction.options.getString('text').split('').map((c, i) => (i % 2 ? c.toUpperCase() : c.toLowerCase())).join('');
      return interaction.reply(out);
    }
    if (cmd === 'choose') {
      const a = interaction.options.getString('a');
      const b = interaction.options.getString('b');
      return interaction.reply(`⚖️ Better choice: **${Math.random() < 0.5 ? a : b}**`);
    }
    if (cmd === 'fortune') {
      const fortunes = ['A lucky surprise awaits you soon.', 'Great progress is coming your way.', 'Double-check your settings before deploying!'];
      return interaction.reply(`🥠 *${fortunes[Math.floor(Math.random() * fortunes.length)]}*`);
    }
    if (cmd === 'slots') {
      const syms = ['🍒', '🍋', '🔔', '💎', '🦍'];
      const spin = [0, 1, 2].map(() => syms[Math.floor(Math.random() * syms.length)]);
      const win = spin[0] === spin[1] && spin[1] === spin[2];
      return interaction.reply(`🎰 [ ${spin.join(' | ')} ] — ${win ? '**JACKPOT!**' : 'Try again!'}`);
    }
    if (cmd === '8ball') {
      const ans = ['Yes, definitely!', 'Without a doubt.', 'Ask again later.', 'Better not tell you now.', 'My sources say no.'];
      return interaction.reply(`🎱 **${interaction.options.getString('question')}** → *${ans[Math.floor(Math.random() * ans.length)]}*`);
    }
    if (cmd === 'coinflip') return interaction.reply(`🪙 **${Math.random() < 0.5 ? 'Heads' : 'Tails'}**!`);
    if (cmd === 'roll') {
      const sides = Math.max(2, interaction.options.getInteger('sides') || 6);
      return interaction.reply(`🎲 Rolled **${Math.floor(Math.random() * sides) + 1}** (1-${sides})`);
    }
    if (cmd === 'rps') {
      const userChoice = interaction.options.getString('choice');
      const botChoice = ['rock', 'paper', 'scissors'][Math.floor(Math.random() * 3)];
      let result = "It's a tie!";
      if ((userChoice === 'rock' && botChoice === 'scissors') || (userChoice === 'paper' && botChoice === 'rock') || (userChoice === 'scissors' && botChoice === 'paper')) {
        result = 'You win!';
      } else if (userChoice !== botChoice) {
        result = 'I win!';
      }
      return interaction.reply(`✊ You chose **${userChoice}**, I chose **${botChoice}** — **${result}**`);
    }
  }

  if (interaction.isButton()) {
    const id = interaction.customId;

    if (id === 'ticket_open_btn') {
      if (!cfg.plugins?.tickets) return interaction.reply({ content: '🔴 Tickets are disabled.', flags: MessageFlags.Ephemeral });

      const existing = Object.entries(cfg.tickets.openTickets || {}).find(([, t]) => t.ownerId === interaction.user.id);
      if (existing && interaction.guild.channels.cache.has(existing[0])) {
        return interaction.reply({ content: `⚠️ You already have an open ticket: <#${existing[0]}>`, flags: MessageFlags.Ephemeral });
      }

      cfg.tickets.counter = (cfg.tickets.counter || 0) + 1;
      const num = String(cfg.tickets.counter).padStart(4, '0');
      const supportRole = interaction.guild.roles.cache.find(
        r => r.name.toLowerCase() === (cfg.tickets.supportRoleName || 'staff').toLowerCase()
      );

      const overwrites = [
        { id: interaction.guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] },
        { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ManageChannels] }
      ];
      if (supportRole) {
        overwrites.push({
          id: supportRole.id,
          allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory]
        });
      }

      const ticketChannel = await interaction.guild.channels.create({
        name: `ticket-${num}`,
        type: ChannelType.GuildText,
        parent: cfg.tickets.categoryId || null,
        permissionOverwrites: overwrites
      });

      cfg.tickets.openTickets[ticketChannel.id] = {
        ownerId: interaction.user.id,
        createdAt: Date.now()
      };
      saveDB(db);

      const tEmbed = new EmbedBuilder()
        .setTitle(`🎫 Ticket #${num}`)
        .setDescription(`Hello ${interaction.user}, please describe your issue and Staff will assist you shortly.`)
        .setColor(0x2dd4bf);
      const tRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('ticket_close_btn').setLabel('Close Ticket').setEmoji('🔒').setStyle(ButtonStyle.Danger)
      );

      await ticketChannel.send({ content: `${interaction.user} ${supportRole || ''}`, embeds: [tEmbed], components: [tRow] });
      await sendAuditLog(interaction.guild, cfg, '🎫 Ticket Opened', `**Ticket:** ${ticketChannel}\n**Owner:** ${interaction.user.tag}`, 0x2dd4bf);
      return interaction.reply({ content: `✅ Ticket created: ${ticketChannel}`, flags: MessageFlags.Ephemeral });
    }

    if (id === 'ticket_close_btn') {
      const ticketInfo = cfg.tickets.openTickets[interaction.channel.id];
      if (!ticketInfo) return interaction.reply({ content: '❌ Ticket data not found.', flags: MessageFlags.Ephemeral });
      if (ticketInfo.ownerId !== interaction.user.id && !hasAuthorizedRoleOrPerm(actorMember)) {
        return interaction.reply({ content: '🚫 Only the ticket owner or Staff can close this ticket.', flags: MessageFlags.Ephemeral });
      }
      delete cfg.tickets.openTickets[interaction.channel.id];
      saveDB(db);
      await sendAuditLog(interaction.guild, cfg, '🎫 Ticket Closed', `**Ticket:** #${interaction.channel.name}\n**Closed by:** ${interaction.user.tag}`, 0xf43f5e);
      await interaction.reply('🔒 Closing ticket in 3 seconds...');
      setTimeout(() => interaction.channel.delete().catch(() => {}), 3000);
      return;
    }

    if (id.startsWith('app_accept_') || id.startsWith('app_reject_')) {
      if (!hasAuthorizedRoleOrPerm(actorMember)) {
        return interaction.reply({
          content: '🚫 Only **Co Owner, Owner, Staff, Control, Kurixxa\'s Helper**, or OP permission holders can review applications.',
          flags: MessageFlags.Ephemeral
        });
      }
      const accepted = id.startsWith('app_accept_');
      const applicantId = id.split('_')[2];
      const applicant = await client.users.fetch(applicantId).catch(() => null);

      if (applicant) {
        await applicant.send(
          accepted
            ? `🎉 Congratulations! Your application in **${interaction.guild.name}** was **ACCEPTED** by ${interaction.user.tag}!`
            : `❌ Your application in **${interaction.guild.name}** was **REJECTED** by ${interaction.user.tag}.`
        ).catch(() => {});
      }

      const oldEmbed = EmbedBuilder.from(interaction.message.embeds[0])
        .setColor(accepted ? 0x2dd4bf : 0xED4245)
        .addFields({ name: 'Decision', value: `${accepted ? '✅ Accepted' : '❌ Rejected'} by ${interaction.user}` });

      return interaction.update({ embeds: [oldEmbed], components: [] });
    }
  }

  if (interaction.isStringSelectMenu()) {
    if (interaction.customId === 'rr_pick_panel_to_edit') {
      const msgId = interaction.values[0];
      const panel = cfg.reactionRoles[msgId];
      if (!panel) return interaction.reply({ content: '❌ Panel not found.', flags: MessageFlags.Ephemeral });

      const pairsStr = Object.entries(panel.roles || {}).map(([e, r]) => `${e} = ${r}`).join('\n');
      const modal = new ModalBuilder().setCustomId(`rr_edit_modal_${msgId}`).setTitle('Edit Reaction Role Panel');
      modal.addComponents(
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('rr_title').setLabel('Title').setStyle(TextInputStyle.Short).setValue((panel.title || 'Choose Your Roles').slice(0, 100)).setRequired(true)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('rr_desc').setLabel('Description').setStyle(TextInputStyle.Paragraph).setValue((panel.description || 'React below:').slice(0, 400)).setRequired(true)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('rr_pairs').setLabel('Emoji = @Role or RoleID (one per line)').setStyle(TextInputStyle.Paragraph).setValue(pairsStr.slice(0, 1000)).setRequired(true))
      );
      return interaction.showModal(modal);
    }

    if (interaction.customId === 'apply_select_role') {
      const key = interaction.values[0];
      const tpl = cfg.applications.templates[key];
      if (!tpl) return interaction.reply({ content: '❌ That role no longer exists.', flags: MessageFlags.Ephemeral });

      const modal = new ModalBuilder().setCustomId(`submit_apply_${key}`).setTitle(`Apply: ${tpl.label}`.slice(0, 45));
      tpl.questions.slice(0, 5).forEach((q, idx) => {
        modal.addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId(`q_${idx}`).setLabel(q.slice(0, 45)).setStyle(TextInputStyle.Paragraph).setRequired(true)
          )
        );
      });
      return interaction.showModal(modal);
    }
  }

  if (interaction.isModalSubmit()) {
    if (interaction.customId === 'rr_create_modal' || interaction.customId.startsWith('rr_edit_modal_')) {
      const isEdit = interaction.customId.startsWith('rr_edit_modal_');
      const targetMsgId = isEdit ? interaction.customId.replace('rr_edit_modal_', '') : null;

      const title = interaction.fields.getTextInputValue('rr_title').trim();
      const desc = interaction.fields.getTextInputValue('rr_desc').trim();
      const pairsRaw = interaction.fields.getTextInputValue('rr_pairs');

      const { roleMap, lines } = parseRolePairs(interaction.guild, pairsRaw);
      if (Object.keys(roleMap).length === 0) {
        return interaction.reply({ content: '❌ No valid roles found. Use `Emoji = @RoleName` or `Emoji = RoleID`.', flags: MessageFlags.Ephemeral });
      }

      const embed = new EmbedBuilder().setTitle(title).setDescription(`${desc}\n\n${lines.join('\n')}`).setColor(0x2dd4bf);

      if (isEdit) {
        const oldPanel = cfg.reactionRoles[targetMsgId] || {};
        const targetChannel = oldPanel.channelId ? interaction.guild.channels.cache.get(oldPanel.channelId) : interaction.channel;
        const targetMsg = targetChannel ? await targetChannel.messages.fetch(targetMsgId).catch(() => null) : null;
        if (!targetMsg) return interaction.reply({ content: '❌ Could not find that reaction role message.', flags: MessageFlags.Ephemeral });

        await targetMsg.edit({ embeds: [embed] });
        cfg.reactionRoles[targetMsgId] = { channelId: targetChannel.id, title, description: desc, roles: roleMap };
        saveDB(db);
        for (const e of Object.keys(roleMap)) await enqueueRoleAction(() => targetMsg.react(e));
        return interaction.reply({ content: '✅ Reaction role panel updated!', flags: MessageFlags.Ephemeral });
      } else {
        const sentMsg = await interaction.channel.send({ embeds: [embed] });
        cfg.reactionRoles[sentMsg.id] = { channelId: interaction.channel.id, title, description: desc, roles: roleMap };
        saveDB(db);
        for (const e of Object.keys(roleMap)) await enqueueRoleAction(() => sentMsg.react(e));
        return interaction.reply({ content: '✅ Reaction role panel created!', flags: MessageFlags.Ephemeral });
      }
    }

    if (interaction.customId.startsWith('submit_apply_')) {
      const key = interaction.customId.replace('submit_apply_', '');
      const tpl = cfg.applications.templates[key];
      const reviewChannelId = cfg.applications.reviewChannelId || interaction.channel.id;
      const reviewChannel = interaction.guild.channels.cache.get(reviewChannelId);

      const embed = new EmbedBuilder()
        .setTitle(`📩 New Application: ${tpl ? tpl.label : key}`)
        .setColor(0xFEE75C)
        .setAuthor({ name: interaction.user.tag, iconURL: interaction.user.displayAvatarURL() })
        .setTimestamp();

      tpl.questions.slice(0, 5).forEach((q, idx) => {
        embed.addFields({ name: q, value: interaction.fields.getTextInputValue(`q_${idx}`) || '*No answer*' });
      });

      const buttons = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`app_accept_${interaction.user.id}`).setLabel('Accept').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`app_reject_${interaction.user.id}`).setLabel('Reject').setStyle(ButtonStyle.Danger)
      );

      if (reviewChannel) await reviewChannel.send({ embeds: [embed], components: [buttons] });
      return interaction.reply({ content: '✅ Your application has been submitted! You will receive a DM once reviewed.', flags: MessageFlags.Ephemeral });
    }
  }
});

// ==========================================
// REACTION ROLES LISTENER
// ==========================================
async function handleReaction(reaction, user, add) {
  if (user.bot || !reaction.message.guild) return;

  await enqueueRoleAction(async () => {
    if (reaction.partial) await reaction.fetch();
    if (reaction.message.partial) await reaction.message.fetch();

    const db = loadDB();
    const cfg = getGuildConfig(db, reaction.message.guild.id);
    if (!cfg.plugins?.reactionRoles) return;
    const panel = cfg.reactionRoles[reaction.message.id];
    if (!panel || !panel.roles) return;

    const rawKey = reaction.emoji.id ? reaction.emoji.toString() : reaction.emoji.name;
    const normKey = normalizeEmoji(rawKey);
    const roleId = panel.roles[normKey] || panel.roles[rawKey] || panel.roles[normalizeEmoji(reaction.emoji.name)];
    if (!roleId) return;

    const member = await fetchFreshMember(reaction.message.guild, user.id);
    if (!member) return;

    if (add) await member.roles.add(roleId);
    else await member.roles.remove(roleId);
  });
}

client.on('messageReactionAdd', (r, u) => handleReaction(r, u, true));
client.on('messageReactionRemove', (r, u) => handleReaction(r, u, false));

client.login(TOKEN);
