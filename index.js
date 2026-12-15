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
  ChannelType
} = require('discord.js');

const TOKEN = process.env.TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const GUILD_ID = process.env.GUILD_ID;
const BOT_OWNER_ID = process.env.BOT_OWNER_ID || null;

if (!TOKEN || !CLIENT_ID) {
  console.error('Missing TOKEN or CLIENT_ID in environment variables.');
  process.exit(1);
}

const GOOGOLPLEX = 10n ** (10n ** 100n);
const DATA_FILE = path.join(__dirname, 'bot_data.json');
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const STARTING_BALANCE = 1000n;
const DAILY_REWARD = 500n;
const DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const DUEL_TIMEOUT_MS = 60 * 1000;
const POOLBET_DURATION_MS = 60 * 1000;
const LOAN_INTEREST_INTERVAL_MS = 5 * 60 * 1000;
const LOAN_DURATION_MS = 60 * 60 * 1000;
const GAMBLING_BAN_MS = 24 * 60 * 60 * 1000;
const BLACKLIST_ROLE_NAME = 'black listed from gambling';

function toBigIntSafe(val, fallback = 0n) {
  if (typeof val === 'bigint') return val >= 0n ? val : 0n;
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val >= 0 ? BigInt(Math.floor(val)) : 0n;
  }
  if (typeof val === 'string' && /^-?\d+$/.test(val.trim())) {
    const parsed = BigInt(val.trim());
    return parsed >= 0n ? parsed : 0n;
  }
  return fallback;
}

function formatCoins(bigVal) {
  const v = toBigIntSafe(bigVal, 0n);
  const str = v.toString();
  if (str.length <= 21) return v.toLocaleString('en-US');
  if (v >= GOOGOLPLEX) {
    return '1 Googolplex (10^(10^100))' + (v > GOOGOLPLEX ? ` + ${str.length} digits` : '');
  }
  return `${str[0]}.${str.slice(1, 5)}e+${str.length - 1}`;
}

function parseAmountBigInt(rawInt) {
  if (typeof rawInt === 'bigint') return rawInt > 0n ? rawInt : null;
  if (typeof rawInt === 'number' && Number.isFinite(rawInt)) {
    const floored = Math.floor(rawInt);
    return floored > 0 ? BigInt(floored) : null;
  }
  if (typeof rawInt === 'string' && /^\d+$/.test(rawInt.trim())) {
    const parsed = BigInt(rawInt.trim());
    return parsed > 0n ? parsed : null;
  }
  return null;
}

function parseLuckInput(rawLuck) {
  if (rawLuck === null || rawLuck === undefined) return null;
  const clean = String(rawLuck).trim().toLowerCase();
  if (!clean) return null;

  if (['infinito', 'infinite', 'inf', '∞', 'max'].includes(clean)) {
    return { mode: 'infinite', label: 'INFINITE' };
  }

  const normalizedNum = clean.replace('%', '').trim();
  if (/^\d+(\.\d+)?$/.test(normalizedNum)) {
    const num = Number(normalizedNum);
    if (!Number.isFinite(num)) return null;
    if (num > 100) return { mode: 'infinite', label: 'INFINITE' };
    const clamped = Math.max(1, Math.min(100, Math.round(num)));
    return { mode: 'percent', percent: clamped, label: `${clamped}%` };
  }

  return null;
}

function formatLuckDisplay(luckConfig) {
  if (!luckConfig || typeof luckConfig !== 'object') return 'Default (RNG)';
  if (luckConfig.mode === 'infinite') return 'INFINITE (100% Win)';
  if (luckConfig.mode === 'percent' && typeof luckConfig.percent === 'number') {
    return `${luckConfig.percent}% Win Chance`;
  }
  return 'Default (RNG)';
}

function rollWithLuck(luckConfig, baseWinChance) {
  if (luckConfig && typeof luckConfig === 'object') {
    if (luckConfig.mode === 'infinite') return true;
    if (luckConfig.mode === 'percent' && typeof luckConfig.percent === 'number') {
      return Math.random() * 100 < luckConfig.percent;
    }
  }
  return Math.random() < baseWinChance;
}

function hasInfiniteLuckConfig(luckConfig) {
  return Boolean(luckConfig && typeof luckConfig === 'object' && luckConfig.mode === 'infinite');
}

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
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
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
    fs.writeFileSync(DATA_FILE, JSON.stringify(persistedState, null, 2), 'utf8');
  } catch (err) {
    console.error('Error saving bot_data.json:', err);
  }
}

const grantedCommandUsers = new Set(persistedState.grantedUsers);
const rrWizardSessions = new Map();
const activeDuels = new Map();
const activePoolBets = new Map();
const snipeStore = new Map();

const ALLOWED_STAFF_ROLES = ['co owner', 'owner', 'staff', 'control', "kurixxa's helper"];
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
  const fetched = await guild.members.fetch({ user: userId, force: true }).catch(() => null);
  return fetched || guild.members.cache.get(userId) || null;
}

function hasStaffRoleName(member) {
  if (!member || !member.roles || !member.roles.cache) return false;
  return member.roles.cache.some((role) =>
    ALLOWED_STAFF_ROLES.includes(String(role.name || '').toLowerCase().trim())
  );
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

function canUseRestrictedCommands(member, userId) {
  if (BOT_OWNER_ID && userId === BOT_OWNER_ID) return true;
  if (grantedCommandUsers.has(userId)) return true;
  return isPrimaryController(member, userId);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getUserEconomy(userId) {
  if (!persistedState.economy[userId] || typeof persistedState.economy[userId] !== 'object') {
    persistedState.economy[userId] = {
      balance: STARTING_BALANCE.toString(),
      lastDaily: 0,
      luck: null
    };
    saveState();
  }
  const entry = persistedState.economy[userId];
  if (entry.balance === undefined || entry.balance === null) {
    entry.balance = STARTING_BALANCE.toString();
  }
  if (typeof entry.lastDaily !== 'number') entry.lastDaily = 0;
  if (!entry.luck || typeof entry.luck !== 'object') {
    entry.luck = entry.infiniteLuck === true ? { mode: 'infinite', label: 'INFINITE' } : null;
  }
  return entry;
}

function getBalanceBigInt(userId) {
  return toBigIntSafe(getUserEconomy(userId).balance, STARTING_BALANCE);
}

function setBalanceBigInt(userId, nextVal) {
  const acc = getUserEconomy(userId);
  const clean = nextVal >= 0n ? nextVal : 0n;
  acc.balance = clean.toString();
  saveState();
  return clean;
}

function addUserBalanceBigInt(userId, deltaBigInt) {
  const next = getBalanceBigInt(userId) + deltaBigInt;
  return setBalanceBigInt(userId, next < 0n ? 0n : next);
}

function getUserLuck(userId) {
  return getUserEconomy(userId).luck;
}

function setUserLuck(userId, luckObj) {
  const acc = getUserEconomy(userId);
  acc.luck = luckObj;
  acc.infiniteLuck = Boolean(luckObj && luckObj.mode === 'infinite');
  saveState();
  return acc.luck;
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
          .create({ name: BLACKLIST_ROLE_NAME, reason: 'Role for users blacklisted from gambling' })
          .catch(() => null);
      }
      if (role && me.roles.highest.position > role.position) {
        await member.roles.add(role, reason).catch(() => {});
      }
    } catch {
      // Ignore role errors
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
      // Ignore role errors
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
  persistedState.gamblingBlacklist[userId] = {
    bannedAt: now,
    expiresAt: now + GAMBLING_BAN_MS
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
    if (now >= loan.expiresAt) {
      delete persistedState.loans[userId];
      changed = true;
      applyGamblingBlacklist(userId, now).catch(() => {});
      continue;
    }
    let owed = toBigIntSafe(loan.amountOwed, 0n);
    while (now >= loan.nextInterestAt && loan.nextInterestAt <= loan.expiresAt) {
      const increased = (owed * 105n + 99n) / 100n;
      owed = increased > owed ? increased : owed + 1n;
      loan.amountOwed = owed.toString();
      loan.nextInterestAt += LOAN_INTEREST_INTERVAL_MS;
      changed = true;
    }
  }

  for (const [userId, ban] of Object.entries(persistedState.gamblingBlacklist)) {
    if (!ban || typeof ban.expiresAt !== 'number' || now >= ban.expiresAt) {
      delete persistedState.gamblingBlacklist[userId];
      changed = true;
      removeBlacklistRoleInGuilds(userId).catch(() => {});
    }
  }

  if (changed) saveState();
}

let loanWatcherStarted = false;
function startLoanWatcher() {
  if (loanWatcherStarted) return;
  loanWatcherStarted = true;
  processLoansTick(Date.now());
  setInterval(() => processLoansTick(Date.now()), 10 * 1000);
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
      `<@${pool.hostId}> started a bet for **${formatCoins(pool.amount)}** coins per player!\n` +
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

  const validEntrants = Array.from(pool.entrants).filter(
    (userId) => getBalanceBigInt(userId) >= pool.amount
  );
  const hostBal = getBalanceBigInt(pool.hostId);
  const maxAffordableHost = pool.amount > 0n ? hostBal / pool.amount : 0n;
  const maxCount =
    maxAffordableHost > BigInt(Number.MAX_SAFE_INTEGER)
      ? Number.MAX_SAFE_INTEGER
      : Number(maxAffordableHost);
  const finalEntrants = validEntrants.slice(0, Math.max(0, maxCount));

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

  const hostLuck = hasInfiniteLuckConfig(getUserLuck(pool.hostId));
  const anyEntrantLuck = finalEntrants.some((id) => hasInfiniteLuckConfig(getUserLuck(id)));

  let outcome = Math.random() < 0.5 ? 'heads' : 'tails';
  if (hostLuck && !anyEntrantLuck) outcome = pool.hostSide;
  else if (anyEntrantLuck && !hostLuck) outcome = pool.hostSide === 'heads' ? 'tails' : 'heads';

  const outcomeLabel = outcome === 'heads' ? 'Heads' : 'Tails';
  const hostWon = outcome === pool.hostSide;
  const totalPot = pool.amount * BigInt(finalEntrants.length);

  if (hostWon) {
    const newHostBal = addUserBalanceBigInt(pool.hostId, totalPot);
    for (const entrantId of finalEntrants) addUserBalanceBigInt(entrantId, -pool.amount);

    await interaction
      .editReply({
        content:
          `🪙 Coin landed on **${outcomeLabel}**!\n` +
          `🏆 <@${pool.hostId}> won **+${formatCoins(totalPot)}** coins against ${finalEntrants.map((id) => `<@${id}>`).join(', ')}!\n` +
          `• **Host balance:** **${formatCoins(newHostBal)}**`,
        embeds: [],
        components: []
      })
      .catch(() => {});
  } else {
    const newHostBal = addUserBalanceBigInt(pool.hostId, -totalPot);
    const winnersSummary = finalEntrants
      .map((id) => {
        const nextBal = addUserBalanceBigInt(id, pool.amount);
        return `<@${id}> (**+${formatCoins(pool.amount)}**, bal: **${formatCoins(nextBal)}**)`;
      })
      .join(', ');

    await interaction
      .editReply({
        content:
          `🪙 Coin landed on **${outcomeLabel}**!\n` +
          `🎉 Challengers beat <@${pool.hostId}> (**-${formatCoins(totalPot)}** total)!\n` +
          `• **Winners:** ${winnersSummary}\n` +
          `• **Host balance:** **${formatCoins(newHostBal)}**`,
        embeds: [],
        components: []
      })
      .catch(() => {});
  }
}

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
  if (!msg || !msg.channelId || msg.author?.bot) return;
  const content = msg.content && msg.content.trim().length > 0 ? msg.content.trim() : null;
  const attachments =
    msg.attachments && msg.attachments.size > 0
      ? Array.from(msg.attachments.values()).map((a) => a.url)
      : [];
  if (!content && attachments.length === 0) return;

  const existing = pruneExpiredSnipes(msg.channelId, now);
  existing.unshift({
    messageId: msg.id,
    authorTag: msg.author ? msg.author.globalName || msg.author.username : 'Unknown User',
    authorId: msg.author ? msg.author.id : null,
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

function getGuildVideoConfig(guildId) {
  if (!persistedState.videoConfigs[guildId]) {
    persistedState.videoConfigs[guildId] = { announcementChannelId: null, channels: [] };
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
  return `https://www.youtube.com/@${clean.replace(/^@/, '')}`;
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

  const resp = await fetch(targetUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } }).catch(() => null);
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
  if (cfg.channels.some((c) => c.url.toLowerCase() === normalized.toLowerCase())) {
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
  cfg.channels.push({ url: normalized, channelId, addedAt: Date.now(), announcedVideoIds: seenIds });
  saveState();
  return { ok: true, url: normalized };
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
            if (!Array.isArray(item.announcedVideoIds)) item.announcedVideoIds = [];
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
                new ButtonBuilder().setLabel('Watch Video').setStyle(ButtonStyle.Link).setURL(video.url)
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
            // Ignore feed errors
          }
        }
      }
    } finally {
      watcherRunning = false;
    }
  }, 10 * 1000);
}

function getEmojiKey(emoji) {
  const match = String(emoji || '').match(/^<a?:\w+:(\d+)>$/);
  return match ? match[1] : String(emoji || '').trim();
}

function resolveGuildRole(guild, rawRoleText) {
  const clean = String(rawRoleText || '').trim();
  if (!clean) return null;
  const mentionMatch = clean.match(/^<@&(\d+)>$/);
  if (mentionMatch) return guild.roles.cache.get(mentionMatch[1]) || null;
  if (/^\d{15,22}$/.test(clean)) return guild.roles.cache.get(clean) || null;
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
    const eqIndex = lines[i].indexOf('=');
    if (eqIndex === -1) {
      errors.push(`Line ${i + 1}: missing \`=\` (use \`emoji = @role\`).`);
      continue;
    }
    const emoji = lines[i].slice(0, eqIndex).trim();
    const roleRaw = lines[i].slice(eqIndex + 1).trim();
    if (!emoji || !roleRaw) {
      errors.push(`Line ${i + 1}: missing emoji or role.`);
      continue;
    }
    const role = resolveGuildRole(guild, roleRaw);
    if (!role) {
      errors.push(`Line ${i + 1}: could not find role \`${roleRaw}\`.`);
      continue;
    }
    mappings.push({ emoji, emojiKey: getEmojiKey(emoji), roleId: role.id });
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

  modal.addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('rr_title')
        .setLabel('Title')
        .setStyle(TextInputStyle.Short)
        .setValue((defaults.title || '').slice(0, 256))
        .setRequired(true)
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('rr_description')
        .setLabel('Description')
        .setStyle(TextInputStyle.Paragraph)
        .setValue((defaults.description || '').slice(0, 1000))
        .setRequired(true)
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('rr_pairs')
        .setLabel('Roles (one per line: emoji = @role)')
        .setStyle(TextInputStyle.Paragraph)
        .setValue((defaults.pairsText || '🎉 = @announcement🎉\n👀 = @sneak peaks👀\n🥹 = @OG🥹').slice(0, 4000))
        .setRequired(true)
    )
  );
  return modal;
}

function emojiGrid(rows, cols, palette) {
  const lines = [];
  for (let r = 0; r < rows; r++) {
    let line = '';
    for (let c = 0; c < cols; c++) line += palette[(r + c) % palette.length];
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

const commandBuilders = [
  new SlashCommandBuilder().setName('a').setDescription('Replies with a'),
  new SlashCommandBuilder().setName('godmode').setDescription('Owner-only: grant 1 Googolplex coins + infinite luck'),
  new SlashCommandBuilder()
    .setName('give')
    .setDescription('Owner-only luck controls')
    .addSubcommand((sub) =>
      sub
        .setName('luck')
        .setDescription('Set your luck from 1 to 100 or "infinito"')
        .addStringOption((opt) =>
          opt.setName('luck').setDescription('1-100 or "infinito"').setRequired(true)
        )
    ),
  new SlashCommandBuilder()
    .setName('reaction_roles')
    .setDescription('Create a Reaction Roles panel using a template (title, description, roles)'),
  new SlashCommandBuilder()
    .setName('rredit')
    .setDescription('Edit an existing Reaction Roles panel using a template (emoji = @role)')
    .addStringOption((opt) =>
      opt.setName('message_id').setDescription('Message ID of the Reaction Roles panel to edit').setRequired(true)
    ),
  new SlashCommandBuilder()
    .setName('instaroleadd')
    .setDescription('Set the role automatically added when someone joins the server')
    .addRoleOption((opt) => opt.setName('role').setDescription('Role to grant automatically on join'))
    .addBooleanOption((opt) => opt.setName('clear').setDescription('Set to True to clear the configured auto-role')),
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
      opt.setName('youtube_url').setDescription('YouTube channel URL').setRequired(true)
    ),
  new SlashCommandBuilder()
    .setName('snipe')
    .setDescription('Check deleted messages in this channel from the past 5 hours')
    .addIntegerOption((opt) =>
      opt.setName('amount').setDescription('How many deleted messages to show (1 to 10)').setMinValue(1).setMaxValue(10)
    ),
  new SlashCommandBuilder().setName('balance').setDescription('Check your gambling coins, luck status, and active loan'),
  new SlashCommandBuilder().setName('daily').setDescription('Claim your daily gambling coins'),
  new SlashCommandBuilder()
    .setName('coinflip')
    .setDescription('Bet coins on heads or tails (2x)')
    .addIntegerOption((opt) => opt.setName('amount').setDescription('Amount to bet').setRequired(true).setMinValue(1))
    .addStringOption((opt) =>
      opt
        .setName('side')
        .setDescription('Choose heads or tails')
        .setRequired(true)
        .addChoices({ name: 'Heads', value: 'heads' }, { name: 'Tails', value: 'tails' })
    ),
  new SlashCommandBuilder()
    .setName('slots')
    .setDescription('Play the slot machine and bet coins')
    .addIntegerOption((opt) => opt.setName('amount').setDescription('Amount to bet').setRequired(true).setMinValue(1)),
  new SlashCommandBuilder()
    .setName('dice')
    .setDescription('Roll a die and bet coins (roll 4, 5, or 6 to win)')
    .addIntegerOption((opt) => opt.setName('amount').setDescription('Amount to bet').setRequired(true).setMinValue(1)),
  new SlashCommandBuilder()
    .setName('roulette')
    .setDescription('Bet on red, black (2x) or green (10x)')
    .addIntegerOption((opt) => opt.setName('amount').setDescription('Amount to bet').setRequired(true).setMinValue(1))
    .addStringOption((opt) =>
      opt
        .setName('color')
        .setDescription('Choose color')
        .setRequired(true)
        .addChoices(
          { name: 'Red (2x)', value: 'red' },
          { name: 'Black (2x)', value: 'black' },
          { name: 'Green (10x)', value: 'green' }
        )
    ),
  new SlashCommandBuilder()
    .setName('crash')
    .setDescription('Bet on a target multiplier (1.2x to 5.0x)')
    .addIntegerOption((opt) => opt.setName('amount').setDescription('Amount to bet').setRequired(true).setMinValue(1))
    .addNumberOption((opt) =>
      opt.setName('multiplier').setDescription('Target multiplier (1.2 - 5.0)').setRequired(true).setMinValue(1.2).setMaxValue(5.0)
    ),
  new SlashCommandBuilder()
    .setName('duel')
    .setDescription('Challenge another user to a 1v1 coin bet')
    .addUserOption((opt) => opt.setName('user').setDescription('User to bet against').setRequired(true))
    .addIntegerOption((opt) => opt.setName('amount').setDescription('Coins each player bets').setRequired(true).setMinValue(1))
    .addStringOption((opt) =>
      opt
        .setName('side')
        .setDescription('Your coin side (optional)')
        .addChoices({ name: 'Heads', value: 'heads' }, { name: 'Tails', value: 'tails' })
    ),
  new SlashCommandBuilder()
    .setName('transfer')
    .setDescription('Transfer coins from your balance to another user')
    .addUserOption((opt) => opt.setName('user').setDescription('User to receive coins').setRequired(true))
    .addIntegerOption((opt) => opt.setName('amount').setDescription('Coins to send').setRequired(true).setMinValue(1)),
  new SlashCommandBuilder()
    .setName('poolbet')
    .setDescription('Start an open bet so anyone can click Join to bet against you')
    .addIntegerOption((opt) => opt.setName('amount').setDescription('Coins per player').setRequired(true).setMinValue(1))
    .addStringOption((opt) =>
      opt
        .setName('side')
        .setDescription('Your coin side (optional)')
        .addChoices({ name: 'Heads', value: 'heads' }, { name: 'Tails', value: 'tails' })
    ),
  new SlashCommandBuilder()
    .setName('loan')
    .setDescription('Take a loan (+5% every 5m; unpaid after 1h = gambling ban for 1 day)')
    .addIntegerOption((opt) => opt.setName('amount').setDescription('Coins to borrow').setRequired(true).setMinValue(1)),
  new SlashCommandBuilder()
    .setName('repay')
    .setDescription('Repay your active loan (full or partial)')
    .addIntegerOption((opt) => opt.setName('amount').setDescription('Coins to repay').setMinValue(1)),
  new SlashCommandBuilder()
    .setName('roast')
    .setDescription('Send a fun roast to yourself or someone else')
    .addUserOption((opt) => opt.setName('user').setDescription('Target user')),
  new SlashCommandBuilder()
    .setName('vibecheck')
    .setDescription("Check your vibe or another user's vibe")
    .addUserOption((opt) => opt.setName('user').setDescription('User to check')),
  new SlashCommandBuilder()
    .setName('8ball')
    .setDescription('Ask the magic 8-ball a question')
    .addStringOption((opt) => opt.setName('question').setDescription('Your question').setRequired(true)),
  new SlashCommandBuilder()
    .setName('ship')
    .setDescription('Calculate ship compatibility between two people or things')
    .addStringOption((opt) => opt.setName('first').setDescription('First name or @user').setRequired(true))
    .addStringOption((opt) => opt.setName('second').setDescription('Second name or @user').setRequired(true)),
  new SlashCommandBuilder().setName('fortune').setDescription('Open a fortune cookie'),
  new SlashCommandBuilder()
    .setName('opannounce')
    .setDescription('[OP] Send an embed announcement')
    .addStringOption((opt) => opt.setName('message').setDescription('Announcement text').setRequired(true))
    .addChannelOption((opt) =>
      opt
        .setName('channel')
        .setDescription('Target channel (optional)')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
    ),
  new SlashCommandBuilder()
    .setName('oppurge')
    .setDescription('[OP] Delete recent messages in the channel')
    .addIntegerOption((opt) => opt.setName('amount').setDescription('Number of messages (1-100)').setRequired(true).setMinValue(1).setMaxValue(100)),
  new SlashCommandBuilder().setName('oplock').setDescription('[OP] Lock the current channel for @everyone'),
  new SlashCommandBuilder().setName('opunlock').setDescription('[OP] Unlock the current channel for @everyone'),
  new SlashCommandBuilder()
    .setName('opslowmode')
    .setDescription('[OP] Set channel slowmode in seconds')
    .addIntegerOption((opt) => opt.setName('seconds').setDescription('Slowmode seconds (0 to disable)').setRequired(true).setMinValue(0).setMaxValue(21600)),
  new SlashCommandBuilder()
    .setName('opgivecoins')
    .setDescription('[OP] Give or remove gambling coins from a user')
    .addUserOption((opt) => opt.setName('user').setDescription('Target user').setRequired(true))
    .addIntegerOption((opt) => opt.setName('amount').setDescription('Amount (negative to remove)').setRequired(true)),
  new SlashCommandBuilder()
    .setName('oocoinadd')
    .setDescription('[OP] Give or remove gambling coins from a user')
    .addUserOption((opt) => opt.setName('user').setDescription('Target user').setRequired(true))
    .addIntegerOption((opt) => opt.setName('amount').setDescription('Amount (negative to remove)').setRequired(true)),
  new SlashCommandBuilder().setName('nuke').setDescription('Launch a tactical nuke countdown in this channel'),
  new SlashCommandBuilder()
    .setName('fortnite')
    .setDescription('Recreates Fortnite Chapter 1 The End (Black Hole) event in English with 1,000+ emojis'),
  new SlashCommandBuilder()
    .setName('dm')
    .setDescription('Send a direct message to a user via the bot')
    .addUserOption((opt) => opt.setName('user').setDescription('Recipient').setRequired(true))
    .addStringOption((opt) => opt.setName('message').setDescription('Message to send').setRequired(true)),
  new SlashCommandBuilder()
    .setName('givecommandspermission')
    .setDescription('Grant or revoke permission for a user to run restricted commands')
    .addUserOption((opt) => opt.setName('user').setDescription('Select the user'))
    .addStringOption((opt) => opt.setName('username').setDescription('Username or User ID')),
  new SlashCommandBuilder()
    .setName('tungtungmute')
    .setDescription('Says a tung tung phrase 2 seconds before timing out a user')
    .addUserOption((opt) => opt.setName('user').setDescription('User to mute').setRequired(true))
    .addIntegerOption((opt) => opt.setName('minutes').setDescription('Timeout duration in minutes (default 5)'))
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
      console.log(`Registered ${commandsJSON.length} global commands.`);
    }
  } catch (err) {
    console.error('Error registering commands:', err);
  }
});

client.on('messageDelete', (message) => recordSnipedMessage(message, Date.now()));
client.on('messageDeleteBulk', (messages) => {
  const now = Date.now();
  for (const msg of messages.values()) recordSnipedMessage(msg, now);
});

client.on('guildMemberAdd', async (member) => {
  if (!member || !member.guild) return;
  const roleId = persistedState.autoRoles[member.guild.id];
  if (!roleId) return;
  const role = member.guild.roles.cache.get(roleId) || (await member.guild.roles.fetch(roleId).catch(() => null));
  if (role) await member.roles.add(role, 'Auto-role configured via /instaroleadd').catch(() => {});
});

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

client.on('interactionCreate', async (interaction) => {
  processLoansTick(Date.now());
  const actorMember = interaction.guild ? await fetchFreshMember(interaction.guild, interaction.user.id) : null;

  if (interaction.isChatInputCommand()) {
    const cmd = interaction.commandName;

    if (cmd === 'a') {
      return interaction.reply({ content: 'a' }).catch(() => {});
    }

    if (cmd === 'godmode') {
      if (!isPrimaryController(actorMember, interaction.user.id)) {
        return interaction.reply({
          content: '🚫 Este comando es exclusivo para el dueño/controlador principal.',
          ephemeral: true
        });
      }
      setUserLuck(interaction.user.id, { mode: 'infinite', label: 'INFINITE' });
      const nextBal = setBalanceBigInt(interaction.user.id, GOOGOLPLEX);
      return interaction.reply({
        content:
          `🔱 **GODMODE ACTIVADO** para ${interaction.user}!\n` +
          `• **Suerte:** **INFINITE (100% Win)**\n` +
          `• **Balance:** **${formatCoins(nextBal)}**`,
        ephemeral: true
      });
    }

    if (cmd === 'give') {
      const sub = interaction.options.getSubcommand();
      if (sub === 'luck') {
        if (!isPrimaryController(actorMember, interaction.user.id)) {
          return interaction.reply({ content: '🚫 Solo tú puedes usar `/give luck`.', ephemeral: true });
        }
        const parsedLuck = parseLuckInput(interaction.options.getString('luck'));
        if (!parsedLuck) {
          return interaction.reply({
            content: '❌ Valor inválido. Usa un número del **1** al **100** o escribe **"infinito"**.',
            ephemeral: true
          });
        }
        setUserLuck(interaction.user.id, parsedLuck);
        return interaction.reply({
          content: `🍀 Suerte actualizada para ${interaction.user}: **${formatLuckDisplay(parsedLuck)}**.`,
          ephemeral: true
        });
      }
    }

    if (cmd === 'roast') {
      const target = interaction.options.getUser('user') || interaction.user;
      return interaction.reply({ content: `🔥 **${target}** ${ROAST_LINES[Math.floor(Math.random() * ROAST_LINES.length)]}` });
    }

    if (cmd === 'vibecheck') {
      const target = interaction.options.getUser('user') || interaction.user;
      const pct = Math.floor(Math.random() * 101);
      return interaction.reply({
        content: `✨ **Vibe Check** for **${target}**: **${pct}%** — *${VIBE_VERDICTS[Math.floor(Math.random() * VIBE_VERDICTS.length)]}*`
      });
    }

    if (cmd === '8ball') {
      return interaction.reply({
        content: `🎱 **Question:** ${interaction.options.getString('question')}\n**Answer:** *${EIGHT_BALL_ANSWERS[Math.floor(Math.random() * EIGHT_BALL_ANSWERS.length)]}*`
      });
    }

    if (cmd === 'ship') {
      const first = interaction.options.getString('first');
      const second = interaction.options.getString('second');
      const pct = Math.floor(Math.random() * 101);
      const filled = Math.round(pct / 10);
      return interaction.reply({
        content: `💘 **Ship:** **${first}** + **${second}**\n${'❤️'.repeat(filled) + '🤍'.repeat(10 - filled)} **${pct}%**`
      });
    }

    if (cmd === 'fortune') {
      return interaction.reply({
        content: `🥠 **Fortune Cookie:** *"${FORTUNE_LINES[Math.floor(Math.random() * FORTUNE_LINES.length)]}"*`
      });
    }

    const checkGamblingBan = () => {
      const ban = getActiveGamblingBan(interaction.user.id, Date.now());
      if (ban) {
        return `🚫 You are **black listed from gambling** for failing to repay a loan within 1 hour. Time left: **${formatTimeAgo(ban.expiresAt - Date.now())}**.`;
      }
      return null;
    };

    if (cmd === 'balance') {
      const bal = getBalanceBigInt(interaction.user.id);
      const luck = getUserLuck(interaction.user.id);
      const activeLoan = persistedState.loans[interaction.user.id];
      const ban = getActiveGamblingBan(interaction.user.id, Date.now());
      let extra = '';
      if (luck) extra += `\n🍀 **Luck:** **${formatLuckDisplay(luck)}**`;
      if (activeLoan) {
        const owed = toBigIntSafe(activeLoan.amountOwed, 0n);
        extra += `\n🏦 **Active Loan:** **${formatCoins(owed)}** coins (+5% every 5m, due in **${formatTimeAgo(Math.max(1000, activeLoan.expiresAt - Date.now()))}**)`;
      }
      if (ban) {
        extra += `\n🚫 **Gambling Ban:** **${BLACKLIST_ROLE_NAME}** (**${formatTimeAgo(Math.max(1000, ban.expiresAt - Date.now()))}** left)`;
      }
      return interaction.reply({ content: `🪙 **${interaction.user.username}** has **${formatCoins(bal)}** coins.${extra}` });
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
      const nextBal = addUserBalanceBigInt(interaction.user.id, DAILY_REWARD);
      return interaction.reply({
        content: `🎁 Claimed **+${formatCoins(DAILY_REWARD)}** coins! Current balance: **${formatCoins(nextBal)}** coins.`
      });
    }

    if (cmd === 'loan') {
      const banMsg = checkGamblingBan();
      if (banMsg) return interaction.reply({ content: banMsg, ephemeral: true });
      if (persistedState.loans[interaction.user.id]) {
        const owed = toBigIntSafe(persistedState.loans[interaction.user.id].amountOwed, 0n);
        return interaction.reply({
          content: `❌ You already have an active loan of **${formatCoins(owed)}** coins. Repay it first with \`/repay\`.`,
          ephemeral: true
        });
      }
      const amount = parseAmountBigInt(interaction.options.getInteger('amount'));
      if (!amount) return interaction.reply({ content: '❌ Invalid amount.', ephemeral: true });

      const now = Date.now();
      const nextBal = addUserBalanceBigInt(interaction.user.id, amount);
      persistedState.loans[interaction.user.id] = {
        principal: amount.toString(),
        amountOwed: amount.toString(),
        createdAt: now,
        nextInterestAt: now + LOAN_INTEREST_INTERVAL_MS,
        expiresAt: now + LOAN_DURATION_MS
      };
      saveState();
      return interaction.reply({
        content:
          `🏦 Loan approved for **+${formatCoins(amount)}** coins! Balance: **${formatCoins(nextBal)}**.\n` +
          `• **Interest:** **+5%** every **5 minutes**\n` +
          `• **Deadline:** **1 hour** — if unpaid, you get **${BLACKLIST_ROLE_NAME}** and cannot gamble for **1 day**!`
      });
    }

    if (cmd === 'repay') {
      const loan = persistedState.loans[interaction.user.id];
      if (!loan) return interaction.reply({ content: 'ℹ️ You do not have an active loan.', ephemeral: true });

      const owed = toBigIntSafe(loan.amountOwed, 0n);
      const bal = getBalanceBigInt(interaction.user.id);
      const reqRaw = interaction.options.getInteger('amount');
      const requested = reqRaw ? parseAmountBigInt(reqRaw) : null;
      const targetPay = requested && requested < owed ? requested : owed;

      if (targetPay > bal) {
        return interaction.reply({
          content: `❌ You only have **${formatCoins(bal)}** coins (owed: **${formatCoins(owed)}**).`,
          ephemeral: true
        });
      }

      const nextBal = addUserBalanceBigInt(interaction.user.id, -targetPay);
      const remainingDebt = owed - targetPay;
      if (remainingDebt <= 0n) {
        delete persistedState.loans[interaction.user.id];
        saveState();
        return interaction.reply({
          content: `✅ Loan fully repaid (**-${formatCoins(targetPay)}** coins)! Remaining balance: **${formatCoins(nextBal)}**.`
        });
      }
      loan.amountOwed = remainingDebt.toString();
      saveState();
      return interaction.reply({
        content: `💳 Repaid **${formatCoins(targetPay)}** coins. Remaining loan: **${formatCoins(remainingDebt)}** | Balance: **${formatCoins(nextBal)}**.`
      });
    }

    if (cmd === 'coinflip') {
      const banMsg = checkGamblingBan();
      if (banMsg) return interaction.reply({ content: banMsg, ephemeral: true });
      const amount = parseAmountBigInt(interaction.options.getInteger('amount'));
      const side = interaction.options.getString('side');
      const bal = getBalanceBigInt(interaction.user.id);
      if (!amount || amount > bal) {
        return interaction.reply({ content: `❌ Not enough coins. Your balance is **${formatCoins(bal)}**.`, ephemeral: true });
      }
      const won = rollWithLuck(getUserLuck(interaction.user.id), 0.5);
      const result = won ? side : side === 'heads' ? 'tails' : 'heads';
      const nextBal = addUserBalanceBigInt(interaction.user.id, won ? amount : -amount);
      return interaction.reply({
        content: won
          ? `🪙 It landed on **${result === 'heads' ? 'Heads' : 'Tails'}**! You won **+${formatCoins(amount)}** coins. Balance: **${formatCoins(nextBal)}**.`
          : `🪙 It landed on **${result === 'heads' ? 'Heads' : 'Tails'}**... You lost **-${formatCoins(amount)}** coins. Balance: **${formatCoins(nextBal)}**.`
      });
    }

    if (cmd === 'slots') {
      const banMsg = checkGamblingBan();
      if (banMsg) return interaction.reply({ content: banMsg, ephemeral: true });
      const amount = parseAmountBigInt(interaction.options.getInteger('amount'));
      const bal = getBalanceBigInt(interaction.user.id);
      if (!amount || amount > bal) {
        return interaction.reply({ content: `❌ Not enough coins. Your balance is **${formatCoins(bal)}**.`, ephemeral: true });
      }

      const luck = getUserLuck(interaction.user.id);
      const jackpotHit = rollWithLuck(luck, 0.14);
      const pairHit = jackpotHit || rollWithLuck(luck, 0.34);
      const [r1, r2, r3] = jackpotHit ? ['💎', '💎', '💎'] : pairHit ? ['🍀', '🍀', '🍋'] : ['🍒', '🍋', '🔔'];

      let payout = 0n;
      let outcomeText = `You lost **-${formatCoins(amount)}** coins.`;
      if (r1 === r2 && r2 === r3) {
        payout = amount * 4n;
        outcomeText = `🎉 **TRIPLE JACKPOT!** You won **+${formatCoins(payout)}** coins.`;
      } else if (r1 === r2 || r2 === r3 || r1 === r3) {
        payout = (amount * 3n) / 2n > 0n ? (amount * 3n) / 2n : 1n;
        outcomeText = `✨ **PAIR WIN!** You won **+${formatCoins(payout)}** coins.`;
      }
      const nextBal = addUserBalanceBigInt(interaction.user.id, payout - amount);
      return interaction.reply({ content: `🎰 [ ${r1} | ${r2} | ${r3} ]\n${outcomeText} Current balance: **${formatCoins(nextBal)}**.` });
    }

    if (cmd === 'dice') {
      const banMsg = checkGamblingBan();
      if (banMsg) return interaction.reply({ content: banMsg, ephemeral: true });
      const amount = parseAmountBigInt(interaction.options.getInteger('amount'));
      const bal = getBalanceBigInt(interaction.user.id);
      if (!amount || amount > bal) {
        return interaction.reply({ content: `❌ Not enough coins. Your balance is **${formatCoins(bal)}**.`, ephemeral: true });
      }

      const won = rollWithLuck(getUserLuck(interaction.user.id), 0.5);
      const roll = won ? 6 : Math.floor(Math.random() * 3) + 1;
      if (roll >= 4) {
        const win = roll === 6 ? amount * 2n : amount;
        const nextBal = addUserBalanceBigInt(interaction.user.id, win);
        return interaction.reply({ content: `🎲 You rolled **${roll}**! You won **+${formatCoins(win)}** coins. Balance: **${formatCoins(nextBal)}**.` });
      }
      const nextBal = addUserBalanceBigInt(interaction.user.id, -amount);
      return interaction.reply({ content: `🎲 You rolled **${roll}**... You lost **-${formatCoins(amount)}** coins. Balance: **${formatCoins(nextBal)}**.` });
    }

    if (cmd === 'roulette') {
      const banMsg = checkGamblingBan();
      if (banMsg) return interaction.reply({ content: banMsg, ephemeral: true });
      const amount = parseAmountBigInt(interaction.options.getInteger('amount'));
      const color = interaction.options.getString('color');
      const bal = getBalanceBigInt(interaction.user.id);
      if (!amount || amount > bal) {
        return interaction.reply({ content: `❌ Not enough coins. Your balance is **${formatCoins(bal)}**.`, ephemeral: true });
      }

      const baseChance = color === 'green' ? 0.08 : 0.48;
      const won = rollWithLuck(getUserLuck(interaction.user.id), baseChance);
      const landed = won ? color : color === 'red' ? 'black' : 'red';
      const emoji = landed === 'red' ? '🔴' : landed === 'black' ? '⚫' : '🟢';

      if (won) {
        const mult = color === 'green' ? 9n : 1n;
        const win = amount * mult;
        const nextBal = addUserBalanceBigInt(interaction.user.id, win);
        return interaction.reply({ content: `🎡 Ball landed on ${emoji} **${landed.toUpperCase()}**! You won **+${formatCoins(win)}** coins. Balance: **${formatCoins(nextBal)}**.` });
      }
      const nextBal = addUserBalanceBigInt(interaction.user.id, -amount);
      return interaction.reply({ content: `🎡 Ball landed on ${emoji} **${landed.toUpperCase()}**... You lost **-${formatCoins(amount)}** coins. Balance: **${formatCoins(nextBal)}**.` });
    }

    if (cmd === 'crash') {
      const banMsg = checkGamblingBan();
      if (banMsg) return interaction.reply({ content: banMsg, ephemeral: true });
      const amount = parseAmountBigInt(interaction.options.getInteger('amount'));
      const target = interaction.options.getNumber('multiplier');
      const bal = getBalanceBigInt(interaction.user.id);
      if (!amount || amount > bal) {
        return interaction.reply({ content: `❌ Not enough coins. Your balance is **${formatCoins(bal)}**.`, ephemeral: true });
      }

      const chance = Math.max(0.15, Math.min(0.8, 0.92 / target));
      const won = rollWithLuck(getUserLuck(interaction.user.id), chance);
      const multTenths = Math.round(target * 10);

      if (won) {
        const gross = (amount * BigInt(multTenths)) / 10n;
        const profit = gross > amount ? gross - amount : amount;
        const nextBal = addUserBalanceBigInt(interaction.user.id, profit);
        return interaction.reply({ content: `🚀 Cashed out at **${target.toFixed(1)}x**! You won **+${formatCoins(profit)}** coins. Balance: **${formatCoins(nextBal)}**.` });
      }
      const crashAt = Math.max(1.0, Number((target - 0.3 - Math.random() * 0.7).toFixed(1)));
      const nextBal = addUserBalanceBigInt(interaction.user.id, -amount);
      return interaction.reply({ content: `💥 Crashed at **${crashAt.toFixed(1)}x** (target **${target.toFixed(1)}x**). You lost **-${formatCoins(amount)}** coins. Balance: **${formatCoins(nextBal)}**.` });
    }

    if (cmd === 'duel') {
      const banMsg = checkGamblingBan();
      if (banMsg) return interaction.reply({ content: banMsg, ephemeral: true });
      const opponent = interaction.options.getUser('user');
      const amount = parseAmountBigInt(interaction.options.getInteger('amount'));
      const sideOpt = interaction.options.getString('side') || (Math.random() < 0.5 ? 'heads' : 'tails');

      if (!opponent || opponent.bot || opponent.id === interaction.user.id) {
        return interaction.reply({ content: '❌ Pick another real user (not yourself or a bot) to bet against.', ephemeral: true });
      }
      if (getActiveGamblingBan(opponent.id, Date.now())) {
        return interaction.reply({ content: `❌ **${opponent.username}** is currently blacklisted from gambling.`, ephemeral: true });
      }
      const challengerBal = getBalanceBigInt(interaction.user.id);
      const opponentBal = getBalanceBigInt(opponent.id);
      if (!amount || amount > challengerBal) {
        return interaction.reply({ content: `❌ You don't have enough coins (**${formatCoins(challengerBal)}** available).`, ephemeral: true });
      }
      if (amount > opponentBal) {
        return interaction.reply({ content: `❌ **${opponent.username}** only has **${formatCoins(opponentBal)}** coins.`, ephemeral: true });
      }

      const duelId = `${interaction.user.id}_${opponent.id}_${Date.now()}`;
      activeDuels.set(duelId, {
        challengerId: interaction.user.id,
        opponentId: opponent.id,
        amount,
        challengerPick: sideOpt,
        expiresAt: Date.now() + DUEL_TIMEOUT_MS
      });

      const embed = new EmbedBuilder()
        .setTitle('⚔️ 1v1 Coin Bet Challenge')
        .setDescription(
          `${interaction.user} challenges ${opponent} for **${formatCoins(amount)}** coins each!\n` +
          `• **Pot:** **${formatCoins(amount * 2n)}** coins\n` +
          `• **${interaction.user.username}'s pick:** **${sideOpt === 'heads' ? 'Heads' : 'Tails'}**\n` +
          `• **Expires in:** 60 seconds`
        )
        .setColor(0xfee75c);

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`duel_accept_${duelId}`).setLabel('Accept Bet').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`duel_decline_${duelId}`).setLabel('Decline').setStyle(ButtonStyle.Danger)
      );

      setTimeout(() => activeDuels.delete(duelId), DUEL_TIMEOUT_MS + 1000);
      return interaction.reply({ content: `${opponent}`, embeds: [embed], components: [row] });
    }

    if (cmd === 'transfer') {
      const recipient = interaction.options.getUser('user');
      const amount = parseAmountBigInt(interaction.options.getInteger('amount'));
      if (!recipient || recipient.bot || recipient.id === interaction.user.id) {
        return interaction.reply({ content: '❌ Pick another real user (not yourself or a bot) to transfer coins to.', ephemeral: true });
      }
      const senderBal = getBalanceBigInt(interaction.user.id);
      if (!amount || amount > senderBal) {
        return interaction.reply({ content: `❌ You don't have enough coins. Your balance is **${formatCoins(senderBal)}**.`, ephemeral: true });
      }
      const nextSenderBal = addUserBalanceBigInt(interaction.user.id, -amount);
      const nextRecipientBal = addUserBalanceBigInt(recipient.id, amount);
      return interaction.reply({
        content:
          `💸 ${interaction.user} transferred **${formatCoins(amount)}** coins to ${recipient}!\n` +
          `• **Your new balance:** **${formatCoins(nextSenderBal)}**\n` +
          `• **${recipient.username}'s new balance:** **${formatCoins(nextRecipientBal)}**`
      });
    }

    if (cmd === 'poolbet') {
      const banMsg = checkGamblingBan();
      if (banMsg) return interaction.reply({ content: banMsg, ephemeral: true });
      const amount = parseAmountBigInt(interaction.options.getInteger('amount'));
      const sideOpt = interaction.options.getString('side') || (Math.random() < 0.5 ? 'heads' : 'tails');
      const hostBal = getBalanceBigInt(interaction.user.id);
      if (!amount || amount > hostBal) {
        return interaction.reply({ content: `❌ Not enough coins (**${formatCoins(hostBal)}** available).`, ephemeral: true });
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

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`pool_join_${poolId}`).setLabel('Join').setStyle(ButtonStyle.Primary)
      );
      await interaction.reply({ embeds: [buildPoolBetEmbed(pool)], components: [row] });
      setTimeout(() => settlePoolBet(interaction, poolId).catch(() => {}), POOLBET_DURATION_MS);
      return;
    }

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
        const attachLine = item.attachments.length ? `\n📎 Attachments: ${item.attachments.join(', ')}` : '';
        embed.addFields({
          name: `${i + 1}. ${item.authorTag} — ${formatTimeAgo(now - item.deletedAt)} ago`,
          value: `${item.content.slice(0, 900)}${attachLine}`.slice(0, 1024),
          inline: false
        });
      }
      return interaction.reply({ embeds: [embed] });
    }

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
        return interaction.reply({ content: '❌ User not found in this server.', ephemeral: true });
      }
      if (grantedCommandUsers.has(targetMember.id)) {
        grantedCommandUsers.delete(targetMember.id);
        syncGrantedUsersToState();
        return interaction.reply({
          content: `🔒 Command permission **revoked** for **${targetMember.user.username}** (\`${targetMember.id}\`).`,
          ephemeral: true
        });
      }
      grantedCommandUsers.add(targetMember.id);
      syncGrantedUsersToState();
      return interaction.reply({
        content: `🔓 Command permission **granted** to **${targetMember.user.username}** (\`${targetMember.id}\`).`,
        ephemeral: true
      });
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
    if (restrictedCmds.has(cmd) && !canUseRestrictedCommands(actorMember, interaction.user.id)) {
      return interaction.reply({ content: '🚫 You do not have permission to use restricted commands.', ephemeral: true });
    }

    if (cmd === 'opannounce') {
      const targetCh = interaction.options.getChannel('channel') || interaction.channel;
      if (!targetCh || !targetCh.isTextBased()) return interaction.reply({ content: '❌ Invalid channel.', ephemeral: true });
      await targetCh.send({
        embeds: [new EmbedBuilder().setTitle('📢 OP Announcement').setDescription(interaction.options.getString('message')).setColor(0xfee75c).setTimestamp()]
      }).catch(() => null);
      return interaction.reply({ content: `✅ Announcement sent in ${targetCh}.`, ephemeral: true });
    }

    if (cmd === 'oppurge') {
      const amount = interaction.options.getInteger('amount');
      if (!interaction.channel || !interaction.channel.isTextBased() || !interaction.channel.bulkDelete) {
        return interaction.reply({ content: '❌ Cannot delete messages in this channel.', ephemeral: true });
      }
      const deleted = await interaction.channel.bulkDelete(amount, true).catch(() => null);
      return interaction.reply({ content: `🧹 Deleted **${deleted ? deleted.size : 0}** messages.`, ephemeral: true });
    }

    if (cmd === 'oplock' || cmd === 'opunlock') {
      if (!interaction.channel || !interaction.guild || !interaction.channel.permissionOverwrites) {
        return interaction.reply({ content: '❌ Cannot modify this channel.', ephemeral: true });
      }
      const lockState = cmd === 'oplock';
      await interaction.channel.permissionOverwrites
        .edit(interaction.guild.roles.everyone, { SendMessages: lockState ? false : null })
        .catch(() => null);
      return interaction.reply({ content: lockState ? '🔒 Channel locked for `@everyone`.' : '🔓 Channel unlocked for `@everyone`.' });
    }

    if (cmd === 'opslowmode') {
      const seconds = interaction.options.getInteger('seconds');
      if (!interaction.channel || !interaction.channel.setRateLimitPerUser) {
        return interaction.reply({ content: '❌ Cannot update slowmode here.', ephemeral: true });
      }
      await interaction.channel.setRateLimitPerUser(seconds).catch(() => null);
      return interaction.reply({ content: `⏱️ Slowmode set to **${seconds}** second(s).`, ephemeral: true });
    }

    if (cmd === 'opgivecoins' || cmd === 'oocoinadd') {
      const user = interaction.options.getUser('user');
      const rawAmt = interaction.options.getInteger('amount');
      const newBal = addUserBalanceBigInt(user.id, BigInt(Math.floor(rawAmt)));
      return interaction.reply({
        content: `🪙 Updated **${user.username}**'s balance (${rawAmt >= 0 ? `+${rawAmt}` : rawAmt}). Total: **${formatCoins(newBal)}**.`,
        ephemeral: true
      });
    }

    if (cmd === 'instaroleadd') {
      const clearOpt = interaction.options.getBoolean('clear') || false;
      const roleOpt = interaction.options.getRole('role');
      if (clearOpt) {
        delete persistedState.autoRoles[interaction.guild.id];
        saveState();
        return interaction.reply({ content: '🗑️ Auto-role cleared for this server.', ephemeral: true });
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
      return interaction.reply({ content: `✅ Done! New members joining this server will automatically get ${roleOpt}.`, ephemeral: true });
    }

    if (cmd === 'reaction_roles') {
      rrWizardSessions.set(interaction.user.id, {
        mode: 'create',
        guildId: interaction.guild.id,
        channelId: interaction.channel.id
      });
      return interaction.showModal(buildReactionRolesModal('create'));
    }

    if (cmd === 'rredit') {
      const messageId = interaction.options.getString('message_id').trim();
      const existing = persistedState.reactionPanels[messageId];
      if (!existing || existing.guildId !== interaction.guild.id) {
        return interaction.reply({ content: '❌ Could not find any Reaction Roles panel with that `message_id`.', ephemeral: true });
      }
      rrWizardSessions.set(interaction.user.id, {
        mode: 'edit',
        guildId: interaction.guild.id,
        channelId: existing.channelId,
        targetMessageId: messageId
      });
      return interaction.showModal(
        buildReactionRolesModal('edit', {
          title: existing.title,
          description: existing.description,
          pairsText: existing.mappings.map((m) => `${m.emoji} = <@&${m.roleId}>`).join('\n')
        })
      );
    }

    if (cmd === 'videoannouncementsconfig') {
      await interaction.deferReply({ ephemeral: true });
      const targetChannel = interaction.options.getChannel('channel');
      const ytUrl = interaction.options.getString('youtube_url');
      const cfg = getGuildVideoConfig(interaction.guild.id);
      cfg.announcementChannelId = targetChannel.id;
      saveState();
      const addResult = await addYouTubeLinkToGuild(interaction.guild.id, ytUrl);
      return interaction.editReply({
        content: addResult.ok
          ? `✅ Configured in ${targetChannel}. Announcing **new videos only** (checked every 10s, no duplicates).`
          : `⚠️ Channel saved to ${targetChannel}, but: ${addResult.error}`,
        ...buildVideoConfigUI(interaction.guild.id)
      });
    }

    if (cmd === 'nuke') {
      const ch = interaction.channel;
      if (!ch || !ch.isTextBased()) return interaction.reply({ content: '❌ Invalid channel.', ephemeral: true });
      await interaction.reply({ content: '☢️ Tactical nuke sequence authorized!', ephemeral: true });
      await sleep(2000);
      await ch.send('tactical nuke incoming').catch(() => {});
      await sleep(5000);
      await ch.send('Starting nuke countdown').catch(() => {});
      for (let i = 1; i <= 5; i++) {
        await sleep(1000);
        await ch.send(`${i}...`).catch(() => {});
      }
      await ch.send(Array(380).fill('NUKE').join(' ').slice(0, 1990)).catch(() => {});
      return;
    }

    if (cmd === 'fortnite') {
      const ch = interaction.channel;
      if (!ch || !ch.isTextBased()) return interaction.reply({ content: '❌ Invalid channel.', ephemeral: true });
      await interaction.reply({ content: '🌌 **FORTNITE — THE END (BLACK HOLE)** 🕳️ Launching 1,000+ emoji recreation...' });
      await ch.send(`🚀💥 **ROCKETS IGNITE & RIFT SKY TEARS OPEN!**\n${emojiGrid(16, 18, ['🚀', '💥', '⚡', '🌌', '🔥', '☄️'])}`).catch(() => {});
      await sleep(1800);
      await ch.send(`☄️🔮 **METEOR STRIKES THE ZERO POINT!**\n${emojiGrid(16, 18, ['☄️', '🌀', '🔮', '⚡', '💥', '🌟'])}`).catch(() => {});
      await sleep(1800);
      await ch.send(`🌪️🏝️ **THE ISLAND IS SUCKED INTO THE VORTEX!**\n${emojiGrid(16, 18, ['🌪️', '🏝️', '🌊', '🏠', '🌲', '💨'])}`).catch(() => {});
      await sleep(1800);
      await ch.send({
        embeds: [
          new EmbedBuilder()
            .setTitle('🕳️ ⚫ 🌌 THE BLACK HOLE — EVERYTHING IS GONE 🌌 ⚫ 🕳️')
            .setDescription(`**1,000+ EMOJI EVENT SEQUENCE COMPLETE**\n\n${buildBlackHoleArt(18)}\n\n${emojiGrid(8, 18, ['⚫', '🕳️', '🌑', '⬛'])}`)
            .setColor(0x05060a)
            .setFooter({ text: 'Fortnite Chapter 1 • The End (Black Hole)' })
        ]
      }).catch(() => {});
      return;
    }

    if (cmd === 'tungtungmute') {
      const targetUser = interaction.options.getUser('user');
      const minutes = Math.min(10080, Math.max(1, interaction.options.getInteger('minutes') || 5));
      const targetMember = await fetchFreshMember(interaction.guild, targetUser.id);
      if (!targetMember) return interaction.reply({ content: '❌ User not found in this server.', ephemeral: true });
      if (!targetMember.moderatable) return interaction.reply({ content: '❌ Cannot timeout this user.', ephemeral: true });

      const phrase = TUNGTUNG_VARIATIONS[Math.floor(Math.random() * TUNGTUNG_VARIATIONS.length)];
      await interaction.reply({ content: `🏏 Triggering tung tung mute for **${targetUser.tag}** in 2 seconds...`, ephemeral: true });
      const ch = interaction.channel;
      if (ch && ch.isTextBased()) await ch.send(`🏏 **${phrase}** (${targetUser})`).catch(() => {});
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
      const sent = await user.send(`📩 Message from **${serverName}**:\n${text}\n\n[sent by *${senderName}*]`).catch(() => null);
      return interaction.reply({
        content: sent ? `✅ Sent DM to **${user.tag}**.` : `❌ Could not DM **${user.tag}**.`,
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
      const { mappings, errors } = await parseEmojiRoleLines(interaction.guild, interaction.fields.getTextInputValue('rr_pairs'));
      if (mappings.length === 0) {
        return interaction.editReply({
          content: '❌ Could not parse any valid pair. Use `emoji = @role` one per line.' + (errors.length ? `\n${errors.join('\n')}` : '')
        });
      }
      const embed = buildReactionRoleEmbed(title, description, mappings);

      if (session.mode === 'create') {
        const targetChannel = interaction.guild.channels.cache.get(session.channelId);
        if (!targetChannel || !targetChannel.isTextBased()) return interaction.editReply({ content: '❌ Could not access channel.' });
        const panelMsg = await targetChannel.send({ embeds: [embed] }).catch(() => null);
        if (!panelMsg) return interaction.editReply({ content: '❌ Could not send panel message.' });
        for (const m of mappings) await panelMsg.react(m.emoji).catch(() => {});
        persistedState.reactionPanels[panelMsg.id] = { guildId: interaction.guild.id, channelId: targetChannel.id, title, description, mappings };
        saveState();
        rrWizardSessions.delete(interaction.user.id);
        return interaction.editReply({ content: `✅ Panel created with **${mappings.length}** role(s).` });
      }

      if (session.mode === 'edit') {
        const targetChannel = interaction.guild.channels.cache.get(session.channelId);
        const panelMsg = targetChannel ? await targetChannel.messages.fetch(session.targetMessageId).catch(() => null) : null;
        if (!panelMsg) return interaction.editReply({ content: '❌ Original panel not found.' });
        await panelMsg.edit({ embeds: [embed] }).catch(() => {});
        await panelMsg.reactions.removeAll().catch(() => {});
        for (const m of mappings) await panelMsg.react(m.emoji).catch(() => {});
        persistedState.reactionPanels[panelMsg.id] = { guildId: interaction.guild.id, channelId: targetChannel.id, title, description, mappings };
        saveState();
        rrWizardSessions.delete(interaction.user.id);
        return interaction.editReply({ content: `✅ Panel updated with **${mappings.length}** role(s).` });
      }
    }

    if (interaction.customId.startsWith('yt_add_modal_')) {
      await interaction.deferReply({ ephemeral: true });
      const guildId = interaction.customId.replace('yt_add_modal_', '');
      const res = await addYouTubeLinkToGuild(guildId, interaction.fields.getTextInputValue('yt_new_url'));
      if (!res.ok) return interaction.editReply({ content: `❌ ${res.error}` });
      return interaction.editReply({
        content: `✅ Added **${res.url}**.`,
        ...buildVideoConfigUI(guildId)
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
        return interaction.reply({ content: `🚫 You are blacklisted from gambling (**${formatTimeAgo(ban.expiresAt - Date.now())}** left).`, ephemeral: true });
      }
      if (interaction.user.id === pool.hostId) {
        return interaction.reply({ content: '❌ You are the host of this bet.', ephemeral: true });
      }
      if (pool.entrants.has(interaction.user.id)) {
        return interaction.reply({ content: 'ℹ️ You already joined this bet.', ephemeral: true });
      }
      if (pool.amount > getBalanceBigInt(interaction.user.id)) {
        return interaction.reply({ content: `❌ You need **${formatCoins(pool.amount)}** coins to join.`, ephemeral: true });
      }
      if (pool.amount * BigInt(pool.entrants.size + 1) > getBalanceBigInt(pool.hostId)) {
        return interaction.reply({ content: `❌ <@${pool.hostId}> cannot cover another challenger right now.`, ephemeral: true });
      }
      pool.entrants.add(interaction.user.id);
      await interaction.update({ embeds: [buildPoolBetEmbed(pool)] }).catch(() => {});
      return;
    }

    if (interaction.customId.startsWith('duel_accept_') || interaction.customId.startsWith('duel_decline_')) {
      const isAccept = interaction.customId.startsWith('duel_accept_');
      const duelId = interaction.customId.replace(/^duel_(accept|decline)_/, '');
      const duel = activeDuels.get(duelId);
      if (!duel || Date.now() > duel.expiresAt) {
        activeDuels.delete(duelId);
        return interaction.reply({ content: '❌ This bet challenge expired.', ephemeral: true });
      }
      if (interaction.user.id !== duel.opponentId) {
        return interaction.reply({ content: '🚫 Only the challenged user can respond to this bet.', ephemeral: true });
      }
      activeDuels.delete(duelId);

      if (!isAccept) {
        return interaction.update({
          content: `❌ <@${duel.opponentId}> declined the **${formatCoins(duel.amount)}** coin bet from <@${duel.challengerId}>.`,
          embeds: [],
          components: []
        });
      }

      const ban = getActiveGamblingBan(interaction.user.id, Date.now());
      if (ban) {
        return interaction.reply({ content: `🚫 You are blacklisted from gambling (**${formatTimeAgo(ban.expiresAt - Date.now())}** left).`, ephemeral: true });
      }

      if (duel.amount > getBalanceBigInt(duel.challengerId) || duel.amount > getBalanceBigInt(duel.opponentId)) {
        return interaction.update({ content: '❌ Bet cancelled because one player lacks enough coins.', embeds: [], components: [] });
      }

      const cLuck = hasInfiniteLuckConfig(getUserLuck(duel.challengerId));
      const oLuck = hasInfiniteLuckConfig(getUserLuck(duel.opponentId));
      let outcome = Math.random() < 0.5 ? 'heads' : 'tails';
      if (cLuck && !oLuck) outcome = duel.challengerPick;
      else if (oLuck && !cLuck) outcome = duel.challengerPick === 'heads' ? 'tails' : 'heads';

      const challengerWon = outcome === duel.challengerPick;
      const winnerId = challengerWon ? duel.challengerId : duel.opponentId;
      const loserId = challengerWon ? duel.opponentId : duel.challengerId;
      const nextWinnerBal = addUserBalanceBigInt(winnerId, duel.amount);
      const nextLoserBal = addUserBalanceBigInt(loserId, -duel.amount);

      return interaction.update({
        content:
          `🪙 Coin landed on **${outcome === 'heads' ? 'Heads' : 'Tails'}**!\n` +
          `🏆 <@${winnerId}> won **+${formatCoins(duel.amount)}** coins from <@${loserId}>! ` +
          `(Balances: <@${winnerId}> **${formatCoins(nextWinnerBal)}** | <@${loserId}> **${formatCoins(nextLoserBal)}**)`,
        embeds: [],
        components: []
      });
    }

    if (interaction.customId.startsWith('yt_add_btn_')) {
      if (!canUseRestrictedCommands(actorMember, interaction.user.id)) {
        return interaction.reply({ content: '🚫 No permission to add links.', ephemeral: true });
      }
      const guildId = interaction.customId.replace('yt_add_btn_', '');
      const modal = new ModalBuilder()
        .setCustomId(`yt_add_modal_${guildId}`)
        .setTitle('Add YouTube Link')
        .addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId('yt_new_url')
              .setLabel('YouTube Channel URL or @handle')
              .setStyle(TextInputStyle.Short)
              .setPlaceholder('https://www.youtube.com/@ChannelName')
              .setRequired(true)
          )
        );
      return interaction.showModal(modal);
    }
  }
});

client.login(TOKEN);
 