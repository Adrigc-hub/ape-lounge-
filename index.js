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
const GUILD_ID = process.env.GUILD_ID; // Leave empty for global registration (Guild Install + User Install)

if (!TOKEN || !CLIENT_ID) {
  console.error('Missing TOKEN or CLIENT_ID in environment variables.');
  process.exit(1);
}

// ==========================================
// COMMANDS ALLOWED FOR USER INSTALL (SERVERS WHERE THE BOT IS NOT IN)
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
  'duel',
  'transfer',
  'poolbet',
  'loan',
  'repay',
  'roast',
  'vibecheck',
  '8ball',
  'ship',
  'fortune'
]);

// ==========================================
// DISK PERSISTENCE (bot_data.json)
// ==========================================
const DATA_FILE = path.join(__dirname, 'bot_data.json');
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const STARTING_BALANCE = 1000;
const DAILY_REWARD = 500;
const DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const DUEL_TIMEOUT_MS = 60 * 1000;
const POOLBET_DURATION_MS = 60 * 1000;

const LOAN_INTEREST_INTERVAL_MS = 5 * 60 * 1000; // Every 5 minutes
const LOAN_INTEREST_RATE = 0.05; // +5% every 5 minutes
const LOAN_DURATION_MS = 60 * 60 * 1000; // 1 hour to repay
const GAMBLING_BAN_MS = 24 * 60 * 60 * 1000; // 1 day gambling ban on default
const BLACKLIST_ROLE_NAME = 'black listed from gambling';

function createDefaultState() {
  return {
    grantedUsers: [],
    videoConfigs: {},
    reactionPanels: {},
    autoRoles: {},
    economy: {},
    loans: {},
    gamblingBlacklist: {}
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
        economy: raw.economy && typeof raw.economy === 'object' ? raw.economy : {},
        loans: raw.loans && typeof raw.loans === 'object' ? raw.loans : {},
        gamblingBlacklist:
          raw.gamblingBlacklist && typeof raw.gamblingBlacklist === 'object' ? raw.gamblingBlacklist : {}
      };
    }
  } catch (err) {
    console.error('Error loading bot_data.json:', err);
  }
  return createDefaultState();
}

const persistedState = loadState();

function saveState() {
  try {
    const serialized = JSON.stringify(persistedState, null, 2);
    fs.writeFileSync(DATA_FILE, serialized, 'utf8');
  } catch (err) {
    console.error('Error saving bot_data.json:', err);
  }
}

const grantedCommandUsers = new Set(persistedState.grantedUsers);
const BOT_OWNER_ID = process.env.BOT_OWNER_ID || null;

// Temporary sessions for /reaction_roles and /rredit
const rrWizardSessions = new Map();

// Active 1v1 bets: duelId -> { challengerId, opponentId, amount, challengerPick, expiresAt }
const activeDuels = new Map();

// Active open pool bets: poolId -> { hostId, amount, hostSide, entrants: Set<string>, expiresAt, settled }
const activePoolBets = new Map();

// Deleted message store for /snipe (past 5 hours)
// channelId -> Array<{ authorTag, authorId, content, attachments, deletedAt, messageId }>
const snipeStore = new Map();

// ==========================================
// ROLES & CONTROL PERMISSIONS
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
// ECONOMY, LOANS & GAMBLING BLACKLIST HELPERS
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

async function assignBlacklistRoleInGuilds(userId, reason = 'Unpaid loan after 1 hour') {
  for (const guild of client.guilds.cache.values()) {
    try {
      const me = guild.members.me || (await guild.members.fetchMe().catch(() => null));
      if (!me || !me.permissions.has(PermissionFlagsBits.ManageRoles)) continue;

      const member = await fetchFreshMember(guild, userId);
      if (!member) continue;

      let role = guild.roles.cache.find(
        (r) => String(r.name || '').toLowerCase() === BLACKLIST_ROLE_NAME.toLowerCase()
      );

      if (!role) {
        role = await guild.roles
          .create({
            name: BLACKLIST_ROLE_NAME,
            reason: 'Role for users blacklisted from gambling'
          })
          .catch(() => null);
      }

      if (role && me.roles.highest.position > role.position) {
        await member.roles.add(role, reason).catch(() => {});
      }
    } catch {
      // Ignore per-guild permission errors
    }
  }
}

async function removeBlacklistRoleInGuilds(userId, reason = 'Gambling ban expired') {
  for (const guild of client.guilds.cache.values()) {
    try {
      const me = guild.members.me || (await guild.members.fetchMe().catch(() => null));
      if (!me || !me.permissions.has(PermissionFlagsBits.ManageRoles)) continue;

      const member = await fetchFreshMember(guild, userId);
      if (!member) continue;

      const role = guild.roles.cache.find(
        (r) => String(r.name || '').toLowerCase() === BLACKLIST_ROLE_NAME.toLowerCase()
      );
      if (role && member.roles.cache.has(role.id) && me.roles.highest.position > role.position) {
        await member.roles.remove(role, reason).catch(() => {});
      }
    } catch {
      // Ignore per-guild permission errors
    }
  }
}

function getActiveGamblingBan(userId, now = Date.now()) {
  const entry = persistedState.gamblingBlacklist[userId];
  if (!entry || typeof entry.expiresAt !== 'number') return null;
  if (now >= entry.expiresAt) {
    delete persistedState.gamblingBlacklist[userId];
    saveState();
    removeBlacklistRoleInGuilds(userId).catch(() => {});
    return null;
  }
  return entry;
}

async function applyGamblingBlacklist(userId, now = Date.now()) {
  const expiresAt = now + GAMBLING_BAN_MS;
  persistedState.gamblingBlacklist[userId] = {
    bannedAt: now,
    expiresAt
  };
  saveState();
  await assignBlacklistRoleInGuilds(userId, 'Failed to repay loan within 1 hour');
}

function processLoansTick(now = Date.now()) {
  let changed = false;

  for (const [userId, loan] of Object.entries(persistedState.loans)) {
    if (!loan || typeof loan !== 'object') {
      delete persistedState.loans[userId];
      changed = true;
      continue;
    }

    if (typeof loan.nextInterestAt !== 'number') {
      loan.nextInterestAt = (loan.createdAt || now) + LOAN_INTEREST_INTERVAL_MS;
      changed = true;
    }
    if (typeof loan.expiresAt !== 'number') {
      loan.expiresAt = (loan.createdAt || now) + LOAN_DURATION_MS;
      changed = true;
    }

    // Check expiration (1 hour)
    if (now >= loan.expiresAt) {
      delete persistedState.loans[userId];
      changed = true;
      applyGamblingBlacklist(userId, now).catch(() => {});
      continue;
    }

    // Apply +5% interest every 5 minutes
    while (now >= loan.nextInterestAt && loan.nextInterestAt <= loan.expiresAt) {
      const increased = Math.max(loan.amountOwed + 1, Math.ceil(loan.amountOwed * (1 + LOAN_INTEREST_RATE)));
      loan.amountOwed = increased;
      loan.nextInterestAt += LOAN_INTEREST_INTERVAL_MS;
      changed = true;
    }
  }

  // Also clean expired bans
  for (const [userId, ban] of Object.entries(persistedState.gamblingBlacklist)) {
    if (!ban || typeof ban.expiresAt !== 'number' || now >= ban.expiresAt) {
      delete persistedState.gamblingBlacklist[userId];
      changed = true;
      removeBlacklistRoleInGuilds(userId).catch(() => {});
    }
  }

  if (changed) {
    saveState();
  }
}

let loanWatcherStarted = false;
function startLoanWatcher() {
  if (loanWatcherStarted) return;
  loanWatcherStarted = true;
  processLoansTick(Date.now());
  setInterval(() => {
    processLoansTick(Date.now());
  }, 10 * 1000);
}

function buildPoolBetEmbed(pool) {
  const sideLabel = pool.hostSide === 'heads' ? 'Heads' : 'Tails';
  const counterLabel = pool.hostSide === 'heads' ? 'Tails' : 'Heads';
  const entrantsList = Array.from(pool.entrants);
  const entrantsText = entrantsList.length
    ? entrantsList.map((id) => `<@${id}>`).join(', ')
    : 'Nobody yet — click **Join** to bet against!';

  return new EmbedBuilder()
    .setTitle('🎲 Open Pool Bet — Click Join to Bet Against!')
    .setDescription(
      `<@${pool.hostId}> started a bet for **${pool.amount.toLocaleString()}** coins per player!\n` +
      `• **Host pick:** **${sideLabel}** (Challengers take **${counterLabel}**)\n` +
      `• **Players against (${entrantsList.length}):** ${entrantsText}\n` +
      `• **Window:** 60 seconds`
    )
    .setColor(0x5865f2);
}

async function settlePoolBet(interaction, poolId) {
  const pool = activePoolBets.get(poolId);
  if (!pool || pool.settled) return;
  pool.settled = true;
  activePoolBets.delete(poolId);

  const validEntrants = Array.from(pool.entrants).filter((userId) => {
    const acc = getUserEconomy(userId);
    return acc.balance >= pool.amount;
  });

  const hostAcc = getUserEconomy(pool.hostId);
  const maxAffordableHost = Math.floor(hostAcc.balance / pool.amount);
  const finalEntrants = validEntrants.slice(0, Math.max(0, maxAffordableHost));

  if (finalEntrants.length === 0) {
    await interaction
      .editReply({
        content: `⏹️ Pool bet ended with **0** eligible challengers against <@${pool.hostId}>. No coins moved.`,
        embeds: [],
        components: []
      })
      .catch(() => {});
    return;
  }

  const outcome = Math.random() < 0.5 ? 'heads' : 'tails';
  const outcomeLabel = outcome === 'heads' ? 'Heads' : 'Tails';
  const hostWon = outcome === pool.hostSide;
  const totalPot = pool.amount * finalEntrants.length;

  if (hostWon) {
    hostAcc.balance += totalPot;
    for (const entrantId of finalEntrants) {
      const eAcc = getUserEconomy(entrantId);
      eAcc.balance = Math.max(0, eAcc.balance - pool.amount);
    }
    saveState();

    const losersMentions = finalEntrants.map((id) => `<@${id}>`).join(', ');
    await interaction
      .editReply({
        content:
          `🪙 Coin landed on **${outcomeLabel}**!\n` +
          `🏆 <@${pool.hostId}> won **+${totalPot.toLocaleString()}** coins against ${losersMentions}!\n` +
          `• **Host balance:** **${hostAcc.balance.toLocaleString()}**`,
        embeds: [],
        components: []
      })
      .catch(() => {});
  } else {
    hostAcc.balance = Math.max(0, hostAcc.balance - totalPot);
    for (const entrantId of finalEntrants) {
      const eAcc = getUserEconomy(entrantId);
      eAcc.balance += pool.amount;
    }
    saveState();

    const winnersSummary = finalEntrants
      .map((id) => `<@${id}> (**+${pool.amount.toLocaleString()}**, bal: **${getUserEconomy(id).balance.toLocaleString()}**)`)
      .join(', ');

    await interaction
      .editReply({
        content:
          `🪙 Coin landed on **${outcomeLabel}**!\n` +
          `🎉 Challengers beat <@${pool.hostId}> (**-${totalPot.toLocaleString()}** total)!\n` +
          `• **Winners:** ${winnersSummary}\n` +
          `• **Host balance:** **${hostAcc.balance.toLocaleString()}**`,
        embeds: [],
        components: []
      })
      .catch(() => {});
  }
}

// ==========================================
// SNIPE HELPERS (5 HOURS)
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
    authorTag: msg.author ? (msg.author.globalName || msg.author.username) : 'Unknown User',
    authorId: msg.author ? msg.author.id : null,
    authorAvatar: msg.author ? msg.author.displayAvatarURL() : null,
    content: content || '[No text, attachment only]',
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
// YOUTUBE MONITOR (EVERY 10s, NO DUPLICATES)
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
  if (!normalized) return { ok: false, error: 'Invalid link.' };

  const cfg = getGuildVideoConfig(guildId);
  const exists = cfg.channels.some((c) => c.url.toLowerCase() === normalized.toLowerCase());
  if (exists) {
    return { ok: false, error: 'That link is already in the list.' };
  }

  const channelId = await resolveYouTubeChannelId(normalized);
  if (!channelId) {
    return {
      ok: false,
      error: 'Could not find the YouTube channel ID. Use a link like `https://www.youtube.com/@channel`.'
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
    : 'No links added yet.';

  const embed = new EmbedBuilder()
    .setTitle('📺 YouTube Announcements Config')
    .setColor(0xff0000)
    .addFields(
      {
        name: 'Announcement Channel',
        value: cfg.announcementChannelId ? `<#${cfg.announcementChannelId}>` : 'Not selected',
        inline: false
      },
      {
        name: `Monitored Channels (every 10s, new videos only) — ${cfg.channels.length}`,
        value: linksText.slice(0, 1024),
        inline: false
      }
    )
    .setFooter({ text: 'Use "+add" to add more YouTube links' });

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
                .setTitle(`🎬 New video from ${video.author}!`)
                .setDescription(`**${video.title}**\n\n👉 [Watch on YouTube](${video.url})`)
                .setColor(0xff0000)
                .setTimestamp();

              const linkRow = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                  .setLabel('Watch Video')
                  .setStyle(ButtonStyle.Link)
                  .setURL(video.url)
              );

              await targetChannel
                .send({
                  content: `🔔 New video uploaded: ${video.url}`,
                  embeds: [embed],
                  components: [linkRow]
                })
                .catch(() => {});
            }
          } catch {
            // Ignore temporary network errors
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
      errors.push(`Line ${i + 1}: missing \`=\` (use \`emoji = @role\`).`);
      continue;
    }

    const emoji = line.slice(0, eqIndex).trim();
    const roleRaw = line.slice(eqIndex + 1).trim();

    if (!emoji || !roleRaw) {
      errors.push(`Line ${i + 1}: missing emoji or role.`);
      continue;
    }

    const role = resolveGuildRole(guild, roleRaw);
    if (!role) {
      errors.push(`Line ${i + 1}: could not find role \`${roleRaw}\`.`);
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
    .setFooter({ text: 'React below to toggle your role' });
}

function buildReactionRolesModal(mode, defaults = {}) {
  const modal = new ModalBuilder()
    .setCustomId('rr_template_modal')
    .setTitle(mode === 'edit' ? 'Edit Reaction Roles — Template' : 'Reaction Roles — Template');

  const titleInput = new TextInputBuilder()
    .setCustomId('rr_title')
    .setLabel('Title')
    .setStyle(TextInputStyle.Short)
    .setPlaceholder('e.g. Community & Notification Roles')
    .setValue((defaults.title || '').slice(0, 256))
    .setRequired(true);

  const descInput = new TextInputBuilder()
    .setCustomId('rr_description')
    .setLabel('Description')
    .setStyle(TextInputStyle.Paragraph)
    .setPlaceholder('React with an emoji below to add or remove your role.')
    .setValue((defaults.description || '').slice(0, 1000))
    .setRequired(true);

  const rolesInput = new TextInputBuilder()
    .setCustomId('rr_pairs')
    .setLabel('Roles (one per line: emoji = @role)')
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
// FORTNITE THE END (1,000+ EMOJIS) & TUNGTUNG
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
// FUN COMMAND LINES
// ==========================================
const ROAST_LINES = [
  'has Wi-Fi powered by a potato plugged into a toaster.',
  'loads so slowly even the ping tells them to take their time.',
  'talks into a muted mic like the chat can hear every word.',
  'has more lag than a 2012 server at peak hours.',
  'says "brb" and comes back three days later.'
];

const VIBE_VERDICTS = [
  'Legendary main-character vibe.',
  'Chill coffee-without-checking-the-clock vibe.',
  'Chaotic but stylish vibe.',
  'Low-power battery-saver vibe.',
  'Joining a voice call and staying silent for 20 minutes vibe.'
];

const EIGHT_BALL_ANSWERS = [
  'Yes, without a doubt.',
  'Probably yes, but not today.',
  'Ask again after grabbing a snack.',
  'Not even in your wildest dreams.',
  'The stars say yes.',
  'Very doubtful, keep a backup plan.',
  '100% confirmed by the council.'
];

const FORTUNE_LINES = [
  'A good streak is coming if you do not go all-in at once.',
  'Someone will delete a message soon and you will use `/snipe`.',
  'A quick idea today becomes your next favorite project.',
  'Do not trust 1% battery; plug in your phone.',
  'A great laugh in chat is headed your way today.'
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
      .setDescription('Replies with a'),
    USER_INSTALL_ALLOWED_COMMANDS.has('a')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('reaction_roles')
      .setDescription('Create a Reaction Roles panel using a template (title, description, roles)'),
    false
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('rredit')
      .setDescription('Edit an existing Reaction Roles panel using a template (emoji = @role)')
      .addStringOption((opt) =>
        opt
          .setName('message_id')
          .setDescription('Message ID of the Reaction Roles panel to edit')
          .setRequired(true)
      ),
    false
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('instaroleadd')
      .setDescription('Set the role automatically added when someone joins the server')
      .addRoleOption((opt) =>
        opt
          .setName('role')
          .setDescription('Role to grant automatically on join')
          .setRequired(false)
      )
      .addBooleanOption((opt) =>
        opt
          .setName('clear')
          .setDescription('Set to True to clear the configured auto-role')
          .setRequired(false)
      ),
    false
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('videoannouncementsconfig')
      .setDescription('Configure announcement channel and YouTube links (checks every 10s, no duplicates)')
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Channel where new videos will be announced')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(true)
      )
      .addStringOption((opt) =>
        opt
          .setName('youtube_url')
          .setDescription('YouTube channel URL (e.g. https://www.youtube.com/@channel)')
          .setRequired(true)
      ),
    false
  ),

  // SNIPE (LAST 5 HOURS)
  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('snipe')
      .setDescription('Check deleted messages in this channel from the past 5 hours')
      .addIntegerOption((opt) =>
        opt
          .setName('amount')
          .setDescription('How many deleted messages to show (1 to 10, default 1)')
          .setMinValue(1)
          .setMaxValue(10)
      ),
    false
  ),

  // GAMBLING & LOANS
  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('balance')
      .setDescription('Check your gambling coins and active loan'),
    USER_INSTALL_ALLOWED_COMMANDS.has('balance')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('daily')
      .setDescription('Claim your daily gambling coins'),
    USER_INSTALL_ALLOWED_COMMANDS.has('daily')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('coinflip')
      .setDescription('Bet coins on heads or tails (2x)')
      .addIntegerOption((opt) =>
        opt.setName('amount').setDescription('Amount to bet').setRequired(true).setMinValue(1)
      )
      .addStringOption((opt) =>
        opt
          .setName('side')
          .setDescription('Choose heads or tails')
          .setRequired(true)
          .addChoices(
            { name: 'Heads', value: 'heads' },
            { name: 'Tails', value: 'tails' }
          )
      ),
    USER_INSTALL_ALLOWED_COMMANDS.has('coinflip')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('slots')
      .setDescription('Play the slot machine and bet coins')
      .addIntegerOption((opt) =>
        opt.setName('amount').setDescription('Amount to bet').setRequired(true).setMinValue(1)
      ),
    USER_INSTALL_ALLOWED_COMMANDS.has('slots')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('dice')
      .setDescription('Roll a die and bet coins (roll 4, 5, or 6 to win)')
      .addIntegerOption((opt) =>
        opt.setName('amount').setDescription('Amount to bet').setRequired(true).setMinValue(1)
      ),
    USER_INSTALL_ALLOWED_COMMANDS.has('dice')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('duel')
      .setDescription('Challenge another user to a 1v1 coin bet')
      .addUserOption((opt) =>
        opt.setName('user').setDescription('User to bet against').setRequired(true)
      )
      .addIntegerOption((opt) =>
        opt.setName('amount').setDescription('Coins each player bets').setRequired(true).setMinValue(1)
      )
      .addStringOption((opt) =>
        opt
          .setName('side')
          .setDescription('Your coin side (optional)')
          .addChoices(
            { name: 'Heads', value: 'heads' },
            { name: 'Tails', value: 'tails' }
          )
      ),
    USER_INSTALL_ALLOWED_COMMANDS.has('duel')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('transfer')
      .setDescription('Transfer coins from your balance to another user')
      .addUserOption((opt) =>
        opt.setName('user').setDescription('User to receive coins').setRequired(true)
      )
      .addIntegerOption((opt) =>
        opt.setName('amount').setDescription('Coins to send').setRequired(true).setMinValue(1)
      ),
    USER_INSTALL_ALLOWED_COMMANDS.has('transfer')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('poolbet')
      .setDescription('Start an open bet so anyone can click Join to bet against you')
      .addIntegerOption((opt) =>
        opt.setName('amount').setDescription('Coins per player').setRequired(true).setMinValue(1)
      )
      .addStringOption((opt) =>
        opt
          .setName('side')
          .setDescription('Your coin side (optional)')
          .addChoices(
            { name: 'Heads', value: 'heads' },
            { name: 'Tails', value: 'tails' }
          )
      ),
    USER_INSTALL_ALLOWED_COMMANDS.has('poolbet')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('loan')
      .setDescription('Take a loan (+5% every 5m; unpaid after 1h = gambling ban for 1 day)')
      .addIntegerOption((opt) =>
        opt.setName('amount').setDescription('Coins to borrow').setRequired(true).setMinValue(1)
      ),
    USER_INSTALL_ALLOWED_COMMANDS.has('loan')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('repay')
      .setDescription('Repay your active loan (full or partial)')
      .addIntegerOption((opt) =>
        opt.setName('amount').setDescription('Coins to repay (omit to pay all)').setMinValue(1)
      ),
    USER_INSTALL_ALLOWED_COMMANDS.has('repay')
  ),

  // 5 FUN COMMANDS (FOR EVERYONE)
  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('roast')
      .setDescription('Send a fun roast to yourself or someone else')
      .addUserOption((opt) =>
        opt.setName('user').setDescription('Target user')
      ),
    USER_INSTALL_ALLOWED_COMMANDS.has('roast')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('vibecheck')
      .setDescription('Check your vibe or another user\'s vibe')
      .addUserOption((opt) =>
        opt.setName('user').setDescription('User to check')
      ),
    USER_INSTALL_ALLOWED_COMMANDS.has('vibecheck')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('8ball')
      .setDescription('Ask the magic 8-ball a question')
      .addStringOption((opt) =>
        opt.setName('question').setDescription('Your question').setRequired(true)
      ),
    USER_INSTALL_ALLOWED_COMMANDS.has('8ball')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('ship')
      .setDescription('Calculate ship compatibility between two people or things')
      .addStringOption((opt) =>
        opt.setName('first').setDescription('First name or @user').setRequired(true)
      )
      .addStringOption((opt) =>
        opt.setName('second').setDescription('Second name or @user').setRequired(true)
      ),
    USER_INSTALL_ALLOWED_COMMANDS.has('ship')
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('fortune')
      .setDescription('Open a fortune cookie'),
    USER_INSTALL_ALLOWED_COMMANDS.has('fortune')
  ),

  // 5 OP COMMANDS + OOCOINADD (RESTRICTED)
  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('opannounce')
      .setDescription('[OP] Send an embed announcement')
      .addStringOption((opt) =>
        opt.setName('message').setDescription('Announcement text').setRequired(true)
      )
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Target channel (optional)')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
      ),
    false
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('oppurge')
      .setDescription('[OP] Delete recent messages in the channel')
      .addIntegerOption((opt) =>
        opt
          .setName('amount')
          .setDescription('Number of messages (1-100)')
          .setRequired(true)
          .setMinValue(1)
          .setMaxValue(100)
      ),
    false
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('oplock')
      .setDescription('[OP] Lock the current channel for @everyone'),
    false
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('opunlock')
      .setDescription('[OP] Unlock the current channel for @everyone'),
    false
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('opslowmode')
      .setDescription('[OP] Set channel slowmode in seconds')
      .addIntegerOption((opt) =>
        opt
          .setName('seconds')
          .setDescription('Slowmode seconds (0 to disable)')
          .setRequired(true)
          .setMinValue(0)
          .setMaxValue(21600)
      ),
    false
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('opgivecoins')
      .setDescription('[OP] Give or remove gambling coins from a user')
      .addUserOption((opt) =>
        opt.setName('user').setDescription('Target user').setRequired(true)
      )
      .addIntegerOption((opt) =>
        opt.setName('amount').setDescription('Amount (negative to remove)').setRequired(true)
      ),
    false
  ),

  applyInstallContexts(
    new SlashCommandBuilder()
      .setName('oocoinadd')
      .setDescription('[OP] Give or remove gambling coins from a user')
      .addUserOption((opt) =>
        opt.setName('user').setDescription('Target user').setRequired(true)
      )
      .addIntegerOption((opt) =>
        opt.setName('amount').setDescription('Amount (negative to remove)').setRequired(true)
      ),
    false
  ),

  // EXISTING COMMANDS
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
  console.log(`Logged in as ${client.user.tag} | Loaded reaction role panels: ${panelsCount}`);
  startVideoWatcher10s();
  startLoanWatcher();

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
// SNIPE LISTENERS (5 HOURS)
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
// AUTO-ROLE ON JOIN (/instaroleadd)
// ==========================================
client.on('guildMemberAdd', async (member) => {
  if (!member || !member.guild) return;
  const roleId = persistedState.autoRoles[member.guild.id];
  if (!roleId) return;

  const role =
    member.guild.roles.cache.get(roleId) ||
    (await member.guild.roles.fetch(roleId).catch(() => null));
  if (!role) return;

  await member.roles.add(role, 'Auto-role configured via /instaroleadd').catch(() => {});
});

// ==========================================
// REACTION ROLES: ADD & REMOVE ROLES ON REACTION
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
// INTERACTIONS (SLASH COMMANDS, MODALS, BUTTONS)
// ==========================================
client.on('interactionCreate', async (interaction) => {
  processLoansTick(Date.now());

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
        content: `🚫 The \`/${cmd}\` command only works in servers where the bot is invited.`,
        ephemeral: true
      });
    }

    // ==========================================
    // 5 FUN COMMANDS (FOR EVERYONE)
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
        content: `✨ **Vibe Check** for **${target}**: **${pct}%** — *${verdict}*`
      });
    }

    if (cmd === '8ball') {
      const question = interaction.options.getString('question');
      const ans = EIGHT_BALL_ANSWERS[Math.floor(Math.random() * EIGHT_BALL_ANSWERS.length)];
      return interaction.reply({
        content: `🎱 **Question:** ${question}\n**Answer:** *${ans}*`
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
      return interaction.reply({ content: `🥠 **Fortune Cookie:** *"${f}"*` });
    }

    // ==========================================
    // GAMBLING, DUEL, TRANSFER, POOLBET & LOANS
    // ==========================================
    const checkGamblingBan = () => {
      const ban = getActiveGamblingBan(interaction.user.id, Date.now());
      if (ban) {
        const rem = formatTimeAgo(ban.expiresAt - Date.now());
        return `🚫 You are **black listed from gambling** for failing to repay a loan within 1 hour. Time left: **${rem}**.`;
      }
      return null;
    };

    if (cmd === 'balance') {
      const acc = getUserEconomy(interaction.user.id);
      const activeLoan = persistedState.loans[interaction.user.id];
      const ban = getActiveGamblingBan(interaction.user.id, Date.now());

      let extra = '';
      if (activeLoan) {
        const left = formatTimeAgo(Math.max(1000, activeLoan.expiresAt - Date.now()));
        extra += `\n🏦 **Active Loan:** **${activeLoan.amountOwed.toLocaleString()}** coins (+5% every 5m, due in **${left}**)`;
      }
      if (ban) {
        const banLeft = formatTimeAgo(Math.max(1000, ban.expiresAt - Date.now()));
        extra += `\n🚫 **Gambling Ban:** **${BLACKLIST_ROLE_NAME}** (**${banLeft}** left)`;
      }

      return interaction.reply({
        content: `🪙 **${interaction.user.username}** has **${acc.balance.toLocaleString()}** coins.${extra}`
      });
    }

    if (cmd === 'daily') {
      const acc = getUserEconomy(interaction.user.id);
      const now = Date.now();
      const remaining = DAILY_COOLDOWN_MS - (now - acc.lastDaily);
      if (remaining > 0) {
        return interaction.reply({
          content: `⏳ You already claimed your daily reward. Come back in **${formatTimeAgo(remaining)}**.`,
          ephemeral: true
        });
      }
      acc.lastDaily = now;
      acc.balance += DAILY_REWARD;
      saveState();
      return interaction.reply({
        content: `🎁 Claimed **+${DAILY_REWARD}** coins! Current balance: **${acc.balance.toLocaleString()}** coins.`
      });
    }

    if (cmd === 'loan') {
      const banMsg = checkGamblingBan();
      if (banMsg) {
        return interaction.reply({ content: banMsg, ephemeral: true });
      }

      if (persistedState.loans[interaction.user.id]) {
        const existing = persistedState.loans[interaction.user.id];
        const left = formatTimeAgo(Math.max(1000, existing.expiresAt - Date.now()));
        return interaction.reply({
          content: `❌ You already have an active loan of **${existing.amountOwed.toLocaleString()}** coins (due in **${left}**). Repay it first with \`/repay\`.`,
          ephemeral: true
        });
      }

      const amount = interaction.options.getInteger('amount');
      const now = Date.now();
      const acc = getUserEconomy(interaction.user.id);
      acc.balance += amount;

      persistedState.loans[interaction.user.id] = {
        principal: amount,
        amountOwed: amount,
        createdAt: now,
        nextInterestAt: now + LOAN_INTEREST_INTERVAL_MS,
        expiresAt: now + LOAN_DURATION_MS
      };
      saveState();

      return interaction.reply({
        content:
          `🏦 Loan approved for **+${amount.toLocaleString()}** coins! Balance: **${acc.balance.toLocaleString()}**.\n` +
          `• **Interest:** **+5%** every **5 minutes**\n` +
          `• **Deadline:** **1 hour** — if unpaid, you get **${BLACKLIST_ROLE_NAME}** and cannot gamble for **1 day**!`
      });
    }

    if (cmd === 'repay') {
      const loan = persistedState.loans[interaction.user.id];
      if (!loan) {
        return interaction.reply({ content: 'ℹ️ You do not have an active loan.', ephemeral: true });
      }

      const acc = getUserEconomy(interaction.user.id);
      const requested = interaction.options.getInteger('amount');
      const targetPay = requested ? Math.min(requested, loan.amountOwed) : loan.amountOwed;

      if (targetPay > acc.balance) {
        return interaction.reply({
          content: `❌ You only have **${acc.balance.toLocaleString()}** coins (owed: **${loan.amountOwed.toLocaleString()}**).`,
          ephemeral: true
        });
      }

      acc.balance -= targetPay;
      loan.amountOwed -= targetPay;

      if (loan.amountOwed <= 0) {
        delete persistedState.loans[interaction.user.id];
        saveState();
        return interaction.reply({
          content: `✅ Loan fully repaid (**-${targetPay.toLocaleString()}** coins)! Remaining balance: **${acc.balance.toLocaleString()}**.`
        });
      }

      saveState();
      return interaction.reply({
        content: `💳 Repaid **${targetPay.toLocaleString()}** coins. Remaining loan: **${loan.amountOwed.toLocaleString()}** | Balance: **${acc.balance.toLocaleString()}**.`
      });
    }

    if (cmd === 'coinflip') {
      const banMsg = checkGamblingBan();
      if (banMsg) return interaction.reply({ content: banMsg, ephemeral: true });

      const amount = interaction.options.getInteger('amount');
      const side = interaction.options.getString('side');
      const acc = getUserEconomy(interaction.user.id);

      if (amount > acc.balance) {
        return interaction.reply({
          content: `❌ Not enough coins. Your balance is **${acc.balance.toLocaleString()}**.`,
          ephemeral: true
        });
      }

      const result = Math.random() < 0.5 ? 'heads' : 'tails';
      const label = result === 'heads' ? 'Heads' : 'Tails';

      if (result === side) {
        acc.balance += amount;
        saveState();
        return interaction.reply({
          content: `🪙 It landed on **${label}**! You won **+${amount.toLocaleString()}** coins. Balance: **${acc.balance.toLocaleString()}**.`
        });
      } else {
        acc.balance -= amount;
        saveState();
        return interaction.reply({
          content: `🪙 It landed on **${label}**... You lost **-${amount.toLocaleString()}** coins. Balance: **${acc.balance.toLocaleString()}**.`
        });
      }
    }

    if (cmd === 'slots') {
      const banMsg = checkGamblingBan();
      if (banMsg) return interaction.reply({ content: banMsg, ephemeral: true });

      const amount = interaction.options.getInteger('amount');
      const acc = getUserEconomy(interaction.user.id);

      if (amount > acc.balance) {
        return interaction.reply({
          content: `❌ Not enough coins. Your balance is **${acc.balance.toLocaleString()}**.`,
          ephemeral: true
        });
      }

      const symbols = ['🍒', '🍋', '💎', '🔔', '🍀'];
      const r1 = symbols[Math.floor(Math.random() * symbols.length)];
      const r2 = symbols[Math.floor(Math.random() * symbols.length)];
      const r3 = symbols[Math.floor(Math.random() * symbols.length)];

      let payout = 0;
      let outcomeText = `You lost **-${amount.toLocaleString()}** coins.`;

      if (r1 === r2 && r2 === r3) {
        payout = amount * 4;
        outcomeText = `🎉 **TRIPLE JACKPOT!** You won **+${payout.toLocaleString()}** coins.`;
      } else if (r1 === r2 || r2 === r3 || r1 === r3) {
        payout = Math.max(1, Math.floor(amount * 1.5));
        outcomeText = `✨ **PAIR WIN!** You won **+${payout.toLocaleString()}** coins.`;
      }

      acc.balance = acc.balance - amount + payout;
      saveState();

      return interaction.reply({
        content: `🎰 [ ${r1} | ${r2} | ${r3} ]\n${outcomeText} Current balance: **${acc.balance.toLocaleString()}**.`
      });
    }

    if (cmd === 'dice') {
      const banMsg = checkGamblingBan();
      if (banMsg) return interaction.reply({ content: banMsg, ephemeral: true });

      const amount = interaction.options.getInteger('amount');
      const acc = getUserEconomy(interaction.user.id);

      if (amount > acc.balance) {
        return interaction.reply({
          content: `❌ Not enough coins. Your balance is **${acc.balance.toLocaleString()}**.`,
          ephemeral: true
        });
      }

      const roll = Math.floor(Math.random() * 6) + 1;
      if (roll >= 4) {
        const win = roll === 6 ? amount * 2 : amount;
        acc.balance += win;
        saveState();
        return interaction.reply({
          content: `🎲 You rolled **${roll}**! You won **+${win.toLocaleString()}** coins. Balance: **${acc.balance.toLocaleString()}**.`
        });
      } else {
        acc.balance -= amount;
        saveState();
        return interaction.reply({
          content: `🎲 You rolled **${roll}**... You lost **-${amount.toLocaleString()}** coins. Balance: **${acc.balance.toLocaleString()}**.`
        });
      }
    }

    if (cmd === 'duel') {
      const banMsg = checkGamblingBan();
      if (banMsg) return interaction.reply({ content: banMsg, ephemeral: true });

      const opponent = interaction.options.getUser('user');
      const amount = interaction.options.getInteger('amount');
      const sideOpt = interaction.options.getString('side') || (Math.random() < 0.5 ? 'heads' : 'tails');

      if (!opponent || opponent.bot || opponent.id === interaction.user.id) {
        return interaction.reply({
          content: '❌ Pick another real user (not yourself or a bot) to bet against.',
          ephemeral: true
        });
      }

      if (getActiveGamblingBan(opponent.id, Date.now())) {
        return interaction.reply({
          content: `❌ **${opponent.username}** is currently blacklisted from gambling.`,
          ephemeral: true
        });
      }

      const challengerAcc = getUserEconomy(interaction.user.id);
      const opponentAcc = getUserEconomy(opponent.id);

      if (amount > challengerAcc.balance) {
        return interaction.reply({
          content: `❌ You don't have enough coins (**${challengerAcc.balance.toLocaleString()}** available).`,
          ephemeral: true
        });
      }

      if (amount > opponentAcc.balance) {
        return interaction.reply({
          content: `❌ **${opponent.username}** only has **${opponentAcc.balance.toLocaleString()}** coins.`,
          ephemeral: true
        });
      }

      const duelId = `${interaction.user.id}_${opponent.id}_${Date.now()}`;
      const expiresAt = Date.now() + DUEL_TIMEOUT_MS;

      activeDuels.set(duelId, {
        challengerId: interaction.user.id,
        opponentId: opponent.id,
        amount,
        challengerPick: sideOpt,
        expiresAt
      });

      const embed = new EmbedBuilder()
        .setTitle('⚔️ 1v1 Coin Bet Challenge')
        .setDescription(
          `${interaction.user} challenges ${opponent} for **${amount.toLocaleString()}** coins each!\n` +
          `• **Pot:** **${(amount * 2).toLocaleString()}** coins\n` +
          `• **${interaction.user.username}'s pick:** **${sideOpt === 'heads' ? 'Heads' : 'Tails'}**\n` +
          `• **Expires in:** 60 seconds`
        )
        .setColor(0xfee75c);

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`duel_accept_${duelId}`)
          .setLabel('Accept Bet')
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(`duel_decline_${duelId}`)
          .setLabel('Decline')
          .setStyle(ButtonStyle.Danger)
      );

      setTimeout(() => {
        if (activeDuels.has(duelId)) {
          activeDuels.delete(duelId);
        }
      }, DUEL_TIMEOUT_MS + 1000);

      return interaction.reply({
        content: `${opponent}`,
        embeds: [embed],
        components: [row]
      });
    }

    if (cmd === 'transfer') {
      const recipient = interaction.options.getUser('user');
      const amount = interaction.options.getInteger('amount');

      if (!recipient || recipient.bot || recipient.id === interaction.user.id) {
        return interaction.reply({
          content: '❌ Pick another real user (not yourself or a bot) to transfer coins to.',
          ephemeral: true
        });
      }

      const senderAcc = getUserEconomy(interaction.user.id);
      if (amount > senderAcc.balance) {
        return interaction.reply({
          content: `❌ You don't have enough coins to transfer **${amount.toLocaleString()}**. Your balance is **${senderAcc.balance.toLocaleString()}**.`,
          ephemeral: true
        });
      }

      const recipientAcc = getUserEconomy(recipient.id);
      senderAcc.balance -= amount;
      recipientAcc.balance += amount;
      saveState();

      return interaction.reply({
        content:
          `💸 ${interaction.user} transferred **${amount.toLocaleString()}** coins to ${recipient}!\n` +
          `• **Your new balance:** **${senderAcc.balance.toLocaleString()}**\n` +
          `• **${recipient.username}'s new balance:** **${recipientAcc.balance.toLocaleString()}**`
      });
    }

    if (cmd === 'poolbet') {
      const banMsg = checkGamblingBan();
      if (banMsg) return interaction.reply({ content: banMsg, ephemeral: true });

      const amount = interaction.options.getInteger('amount');
      const sideOpt = interaction.options.getString('side') || (Math.random() < 0.5 ? 'heads' : 'tails');
      const hostAcc = getUserEconomy(interaction.user.id);

      if (amount > hostAcc.balance) {
        return interaction.reply({
          content: `❌ Not enough coins (**${hostAcc.balance.toLocaleString()}** available).`,
          ephemeral: true
        });
      }

      const poolId = `${interaction.user.id}_${Date.now()}`;
      const pool = {
        hostId: interaction.user.id,
        amount,
        hostSide: sideOpt,
        entrants: new Set(),
        expiresAt: Date.now() + POOLBET_DURATION_MS,
        settled: false
      };
      activePoolBets.set(poolId, pool);

      const embed = buildPoolBetEmbed(pool);
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`pool_join_${poolId}`)
          .setLabel('Join')
          .setStyle(ButtonStyle.Primary)
      );

      await interaction.reply({ embeds: [embed], components: [row] });

      setTimeout(() => {
        settlePoolBet(interaction, poolId).catch(() => {});
      }, POOLBET_DURATION_MS);

      return;
    }

    // ==========================================
    // SNIPE (PAST 5 HOURS)
    // ==========================================
    if (cmd === 'snipe') {
      const count = interaction.options.getInteger('amount') || 1;
      const now = Date.now();
      const validMessages = pruneExpiredSnipes(interaction.channelId, now);

      if (validMessages.length === 0) {
        return interaction.reply({
          content: '🕵️ No deleted messages found in the **past 5 hours** in this channel.',
          ephemeral: true
        });
      }

      const slice = validMessages.slice(0, count);
      const embed = new EmbedBuilder()
        .setTitle(`🕵️ Deleted Messages (Past 5 Hours) — ${slice.length}/${validMessages.length}`)
        .setColor(0x2b2d31)
        .setTimestamp();

      for (let i = 0; i < slice.length; i++) {
        const item = slice[i];
        const ago = formatTimeAgo(now - item.deletedAt);
        const attachLine = item.attachments.length
          ? `\n📎 Attachments: ${item.attachments.join(', ')}`
          : '';
        embed.addFields({
          name: `${i + 1}. ${item.authorTag} — ${ago} ago`,
          value: `${item.content.slice(0, 900)}${attachLine}`.slice(0, 1024),
          inline: false
        });
      }

      return interaction.reply({ embeds: [embed] });
    }

    // ==========================================
    // PERMISSIONS & OP COMMANDS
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
      'opgivecoins',
      'oocoinadd'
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
        return interaction.reply({ content: '❌ Invalid channel.', ephemeral: true });
      }
      const embed = new EmbedBuilder()
        .setTitle('📢 OP Announcement')
        .setDescription(msgText)
        .setColor(0xfee75c)
        .setTimestamp();
      await targetCh.send({ embeds: [embed] }).catch(() => null);
      return interaction.reply({ content: `✅ Announcement sent in ${targetCh}.`, ephemeral: true });
    }

    if (cmd === 'oppurge') {
      const amount = interaction.options.getInteger('amount');
      if (!interaction.channel || !interaction.channel.isTextBased() || !interaction.channel.bulkDelete) {
        return interaction.reply({ content: '❌ Cannot delete messages in this channel.', ephemeral: true });
      }
      const deleted = await interaction.channel.bulkDelete(amount, true).catch(() => null);
      return interaction.reply({
        content: `🧹 Deleted **${deleted ? deleted.size : 0}** messages.`,
        ephemeral: true
      });
    }

    if (cmd === 'oplock' || cmd === 'opunlock') {
      if (!interaction.channel || !interaction.guild || !interaction.channel.permissionOverwrites) {
        return interaction.reply({ content: '❌ Cannot modify this channel.', ephemeral: true });
      }
      const lockState = cmd === 'oplock';
      await interaction.channel.permissionOverwrites
        .edit(interaction.guild.roles.everyone, { SendMessages: lockState ? false : null })
        .catch(() => null);
      return interaction.reply({
        content: lockState ? '🔒 Channel locked for `@everyone`.' : '🔓 Channel unlocked for `@everyone`.'
      });
    }

    if (cmd === 'opslowmode') {
      const seconds = interaction.options.getInteger('seconds');
      if (!interaction.channel || !interaction.channel.setRateLimitPerUser) {
        return interaction.reply({ content: '❌ Cannot update slowmode here.', ephemeral: true });
      }
      await interaction.channel.setRateLimitPerUser(seconds).catch(() => null);
      return interaction.reply({
        content: `⏱️ Slowmode set to **${seconds}** second(s).`,
        ephemeral: true
      });
    }

    if (cmd === 'opgivecoins' || cmd === 'oocoinadd') {
      const user = interaction.options.getUser('user');
      const amount = interaction.options.getInteger('amount');
      const newBal = addUserBalance(user.id, amount);
      return interaction.reply({
        content: `🪙 Updated **${user.username}**'s balance (${amount >= 0 ? `+${amount}` : amount}). Total: **${newBal.toLocaleString()}**.`,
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
          content: '🗑️ Auto-role cleared for this server.',
          ephemeral: true
        });
      }

      if (!roleOpt) {
        const currentRoleId = persistedState.autoRoles[interaction.guild.id];
        return interaction.reply({
          content: currentRoleId
            ? `ℹ️ Current join auto-role: <@&${currentRoleId}>. Use \`role:@role\` to update or \`clear:True\` to remove.`
            : 'ℹ️ No auto-role configured. Use `/instaroleadd role:@role` to set one.',
          ephemeral: true
        });
      }

      persistedState.autoRoles[interaction.guild.id] = roleOpt.id;
      saveState();

      return interaction.reply({
        content: `✅ Done! New members joining this server will automatically get ${roleOpt}.`,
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
          content: '❌ Could not find any Reaction Roles panel with that `message_id` in this server.',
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
          ? `✅ Configured in ${targetChannel}. Announcing **new videos only** (checked every 10s, no duplicates).`
          : `⚠️ Channel saved to ${targetChannel}, but: ${addResult.error}`,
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
        return interaction.editReply({ content: '❌ Session expired. Run `/reaction_roles` again.' });
      }

      const title = interaction.fields.getTextInputValue('rr_title').trim();
      const description = interaction.fields.getTextInputValue('rr_description').trim();
      const rawPairs = interaction.fields.getTextInputValue('rr_pairs');

      const { mappings, errors } = await parseEmojiRoleLines(interaction.guild, rawPairs);

      if (mappings.length === 0) {
        return interaction.editReply({
          content:
            `❌ Could not parse any valid pair.\nUse one line per role like this:\n` +
            `\`🎉 = @announcement🎉\`\n\`👀 = @sneak peaks👀\`\n\`🥹 = @OG🥹\`\n\n` +
            (errors.length ? `Details:\n${errors.join('\n')}` : '')
        });
      }

      const embed = buildReactionRoleEmbed(title, description, mappings);

      if (session.mode === 'create') {
        const targetChannel = interaction.guild.channels.cache.get(session.channelId);
        if (!targetChannel || !targetChannel.isTextBased()) {
          return interaction.editReply({ content: '❌ Could not access the channel.' });
        }

        const panelMsg = await targetChannel.send({ embeds: [embed] }).catch(() => null);
        if (!panelMsg) {
          return interaction.editReply({ content: '❌ Could not send the Reaction Roles message.' });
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
            `✅ Panel created with **${mappings.length}** role(s) (saved to \`bot_data.json\` across updates).` +
            (errors.length ? `\n⚠️ Skipped lines:\n${errors.join('\n')}` : '')
        });
      }

      if (session.mode === 'edit') {
        const targetChannel = interaction.guild.channels.cache.get(session.channelId);
        const panelMsg = targetChannel
          ? await targetChannel.messages.fetch(session.targetMessageId).catch(() => null)
          : null;

        if (!panelMsg) {
          return interaction.editReply({ content: '❌ Could not find the original panel message to edit.' });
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
            `✅ Panel updated with **${mappings.length}** role(s).` +
            (errors.length ? `\n⚠️ Skipped lines:\n${errors.join('\n')}` : '')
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
        content: `✅ Added **${res.url}** (existing videos marked as seen so only new uploads are announced).`,
        ...ui
      });
    }
  }

  if (interaction.isButton()) {
    if (interaction.customId.startsWith('pool_join_')) {
      const poolId = interaction.customId.replace('pool_join_', '');
      const pool = activePoolBets.get(poolId);

      if (!pool || pool.settled || Date.now() > pool.expiresAt) {
        return interaction.reply({ content: '❌ This pool bet is already closed.', ephemeral: true });
      }

      const ban = getActiveGamblingBan(interaction.user.id, Date.now());
      if (ban) {
        return interaction.reply({
          content: `🚫 You are blacklisted from gambling (**${formatTimeAgo(ban.expiresAt - Date.now())}** left).`,
          ephemeral: true
        });
      }

      if (interaction.user.id === pool.hostId) {
        return interaction.reply({ content: '❌ You are the host of this bet; others click **Join** to bet against you.', ephemeral: true });
      }

      if (pool.entrants.has(interaction.user.id)) {
        return interaction.reply({ content: 'ℹ️ You already joined this bet.', ephemeral: true });
      }

      const acc = getUserEconomy(interaction.user.id);
      if (pool.amount > acc.balance) {
        return interaction.reply({
          content: `❌ You need **${pool.amount.toLocaleString()}** coins to join (you have **${acc.balance.toLocaleString()}**).`,
          ephemeral: true
        });
      }

      const hostAcc = getUserEconomy(pool.hostId);
      const nextCount = pool.entrants.size + 1;
      if (pool.amount * nextCount > hostAcc.balance) {
        return interaction.reply({
          content: `❌ <@${pool.hostId}> doesn't have enough coins to cover another challenger right now.`,
          ephemeral: true
        });
      }

      pool.entrants.add(interaction.user.id);
      const updatedEmbed = buildPoolBetEmbed(pool);

      await interaction.update({ embeds: [updatedEmbed] }).catch(() => {});
      return;
    }

    if (interaction.customId.startsWith('duel_accept_') || interaction.customId.startsWith('duel_decline_')) {
      const isAccept = interaction.customId.startsWith('duel_accept_');
      const duelId = interaction.customId.replace(/^duel_(accept|decline)_/, '');
      const duel = activeDuels.get(duelId);

      if (!duel || Date.now() > duel.expiresAt) {
        activeDuels.delete(duelId);
        return interaction.reply({ content: '❌ This bet challenge expired or is no longer active.', ephemeral: true });
      }

      if (interaction.user.id !== duel.opponentId) {
        return interaction.reply({ content: '🚫 Only the challenged user can respond to this bet.', ephemeral: true });
      }

      activeDuels.delete(duelId);

      if (!isAccept) {
        return interaction.update({
          content: `❌ <@${duel.opponentId}> declined the **${duel.amount.toLocaleString()}** coin bet from <@${duel.challengerId}>.`,
          embeds: [],
          components: []
        });
      }

      const ban = getActiveGamblingBan(interaction.user.id, Date.now());
      if (ban) {
        return interaction.reply({
          content: `🚫 You are blacklisted from gambling (**${formatTimeAgo(ban.expiresAt - Date.now())}** left).`,
          ephemeral: true
        });
      }

      const challengerAcc = getUserEconomy(duel.challengerId);
      const opponentAcc = getUserEconomy(duel.opponentId);

      if (duel.amount > challengerAcc.balance || duel.amount > opponentAcc.balance) {
        return interaction.update({
          content: '❌ Bet cancelled because one of the players no longer has enough coins.',
          embeds: [],
          components: []
        });
      }

      const outcome = Math.random() < 0.5 ? 'heads' : 'tails';
      const outcomeLabel = outcome === 'heads' ? 'Heads' : 'Tails';
      const challengerWon = outcome === duel.challengerPick;
      const winnerId = challengerWon ? duel.challengerId : duel.opponentId;
      const loserId = challengerWon ? duel.opponentId : duel.challengerId;

      const winnerAcc = getUserEconomy(winnerId);
      const loserAcc = getUserEconomy(loserId);
      winnerAcc.balance += duel.amount;
      loserAcc.balance = Math.max(0, loserAcc.balance - duel.amount);
      saveState();

      return interaction.update({
        content:
          `🪙 Coin landed on **${outcomeLabel}**!\n` +
          `🏆 <@${winnerId}> won **+${duel.amount.toLocaleString()}** coins from <@${loserId}>! ` +
          `(Balances: <@${winnerId}> **${winnerAcc.balance.toLocaleString()}** | <@${loserId}> **${loserAcc.balance.toLocaleString()}**)` ,
        embeds: [],
        components: []
      });
    }

    if (interaction.customId.startsWith('yt_add_btn_')) {
      if (!canUseRestrictedCommands(actorMember, interaction.user.id, isExternalServer)) {
        return interaction.reply({ content: '🚫 No permission to add links.', ephemeral: true });
      }

      const guildId = interaction.customId.replace('yt_add_btn_', '');
      const modal = new ModalBuilder()
        .setCustomId(`yt_add_modal_${guildId}`)
        .setTitle('Add YouTube Link');

      const urlInput = new TextInputBuilder()
        .setCustomId('yt_new_url')
        .setLabel('YouTube Channel URL or @handle')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('https://www.youtube.com/@ChannelName')
        .setRequired(true);

      modal.addComponents(new ActionRowBuilder().addComponents(urlInput));
      return interaction.showModal(modal);
    }
  }
});

client.login(TOKEN);
