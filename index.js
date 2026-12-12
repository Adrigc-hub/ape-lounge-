const fs = require('fs');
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
  ChannelType
} = require('discord.js');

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

function getGuildConfig(db, guildId) {
  if (!db.guilds[guildId]) {
    db.guilds[guildId] = {
      disabledCommands: [],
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

// ==========================================
// SLASH COMMANDS (120+ COMMANDS IN ENGLISH)
// ==========================================
const commandBuilders = [
  // Core & Systems
  new SlashCommandBuilder().setName('dashboard').setDescription('Open the Web App Dashboard (OP roles & permissions only)'),
  new SlashCommandBuilder()
    .setName('reaction-roles')
    .setDescription('Create a reaction role panel in this channel')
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
  new SlashCommandBuilder().setName('apply').setDescription('Submit an application (Staff, Beta Tester, etc.)'),

  // Activity, Invites & Server Stats
  new SlashCommandBuilder()
    .setName('invites')
    .setDescription('See how many people joined thanks to you or another user')
    .addUserOption(opt => opt.setName('user').setDescription('User to check')),
  new SlashCommandBuilder()
    .setName('messages')
    .setDescription('See how many messages you or another user has written')
    .addUserOption(opt => opt.setName('user').setDescription('User to check')),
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
    .setDescription('Full profile card of a member')
    .addUserOption(opt => opt.setName('user').setDescription('Member to inspect')),

  // Info Commands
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

  // OP Moderation & Punishment Commands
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

  // Super Useful Utilities (Original + 25 Ultra Useful Additions)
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
  new SlashCommandBuilder()
    .setName('stopwatch')
    .setDescription('Start a live stopwatch marker with timestamp'),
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
    .addStringOption(opt => opt.setName('color').setDescription('Optional hex color like #00ff88')),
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

  // Fun, Games & Talk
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
];

const allCommandNames = commandBuilders.map(c => c.name);
const commandsJSON = commandBuilders.map(c => c.toJSON());

const OP_STAFF_COMMANDS = new Set([
  'dashboard', 'edit-reaction-roles', 'ban', 'checkban', 'softban', 'tempban', 'unban',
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
    // Missing Manage Guild permission on bot for invites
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
    }

    const updatedMap = new Map();
    for (const inv of newInvites.values()) {
      updatedMap.set(inv.code, { uses: inv.uses || 0, inviterId: inv.inviter?.id || null });
    }
    inviteCacheByGuild.set(member.guild.id, updatedMap);
  } catch {
    // Ignore if bot lacks invite fetch permission
  }
});

client.on('messageDelete', (msg) => {
  if (!msg.guild || !msg.content || msg.author?.bot) return;
  snipedMessages.set(msg.channel.id, {
    content: msg.content,
    author: msg.author.tag,
    avatar: msg.author.displayAvatarURL(),
    time: Date.now()
  });
});

client.once('ready', async () => {
  console.log(`Bot online as ${client.user.tag}`);
  for (const guild of client.guilds.cache.values()) {
    await snapshotGuildInvites(guild);
  }

  const rest = new REST({ version: '10' }).setToken(TOKEN);
  try {
    await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commandsJSON });
    console.log(`Registered ${commandsJSON.length} global slash commands.`);
  } catch (err) {
    console.error('Failed to register commands:', err);
  }
});

// ==========================================
// WEB APP DASHBOARD (EXPRESS)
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
          <button type="submit">Save & Sync Panel</button>
        </form>
      `;
    })
    .join('') || '<p class="muted">No reaction role panels created yet. Use /reaction-roles in Discord.</p>';

  const channelsOptions = guild.channels.cache
    .filter(c => c.isTextBased() && !c.isThread())
    .map(c => `<option value="${c.id}" ${cfg.applications.reviewChannelId === c.id ? 'selected' : ''}>#${c.name}</option>`)
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${guild.name} • Ape Lounge Dashboard</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: system-ui, -apple-system, sans-serif; background: #0b0d13; color: #eef1f8; margin: 0; padding: 16px; }
    .container { max-width: 840px; margin: auto; }
    .header { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; margin-bottom: 16px; }
    h1 { margin: 0; font-size: 22px; color: #8ea1ff; }
    h2 { margin: 0 0 12px; font-size: 18px; color: #fff; }
    h3 { margin: 14px 0 8px; font-size: 15px; color: #c7d0f0; }
    .muted { color: #9aa3bd; font-size: 13px; margin: 4px 0 0; }
    .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-bottom: 16px; }
    .stat { background: #151924; border: 1px solid #262d40; border-radius: 10px; padding: 12px; text-align: center; }
    .stat strong { display: block; font-size: 20px; color: #8ea1ff; }
    .stat span { font-size: 12px; color: #9aa3bd; }
    .card { background: #151924; border: 1px solid #262d40; border-radius: 14px; padding: 16px; margin-bottom: 16px; }
    .subcard { background: #10131c; border: 1px solid #222838; border-radius: 10px; padding: 12px; margin-bottom: 12px; }
    .row-between { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
    .badge { background: #22293d; color: #b8c4e8; padding: 3px 8px; border-radius: 6px; font-size: 11px; }
    input[type=text], input[type=number], textarea, select {
      width: 100%; background: #0b0e15; color: #fff;
      border: 1px solid #2f374d; border-radius: 8px; padding: 10px; margin: 6px 0 12px; font-size: 14px;
    }
    button { background: #5865F2; color: #fff; border: none; border-radius: 8px; padding: 10px 16px; font-weight: 600; cursor: pointer; font-size: 14px; }
    .btn-danger { background: #da373c; padding: 6px 12px; font-size: 12px; }
    .btn-ghost { background: #23293a; color: #dce3f7; text-decoration: none; padding: 8px 12px; border-radius: 8px; font-size: 13px; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 14px; }
    .chip { background: #10131c; border: 1px solid #2a3247; padding: 5px 9px; border-radius: 20px; font-size: 12px; cursor: pointer; }
    .banner { background: #1d7a46; color: #fff; padding: 12px 14px; border-radius: 10px; margin-bottom: 14px; font-weight: 500; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <div>
        <h1>🦍 Ape Lounge Control Center</h1>
        <p class="muted">Server: <strong>${guild.name}</strong> • OP Roles: <code>Co Owner, Owner, Staff, Control, Kurixxa's Helper</code></p>
      </div>
      <a class="btn-ghost" href="/guild/${guild.id}?pass=${encodeURIComponent(DASHBOARD_PASS)}">↻ Refresh</a>
    </div>

    ${msg ? `<div class="banner">✅ ${msg}</div>` : ''}

    <div class="stats">
      <div class="stat"><strong>${rrCount}</strong><span>Reaction Panels</span></div>
      <div class="stat"><strong>${appCount}</strong><span>Application Roles</span></div>
      <div class="stat"><strong>${activeCmdCount}</strong><span>Active Commands</span></div>
    </div>

    <div class="card">
      <h2>🛡️ Auto-Moderation</h2>
      <form method="POST" action="/guild/${guild.id}/automod">
        <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
        <label><input type="checkbox" name="enabled" ${cfg.automod.enabled ? 'checked' : ''}> Enable Auto-Mod (1st offense DM warning → 2nd offense Timeout + Warn)</label><br><br>
        <label>Timeout Duration (minutes)</label>
        <input type="number" name="timeoutMinutes" value="${cfg.automod.timeoutMinutes}" min="1" max="10080">
        <label>Banned Words (comma separated)</label>
        <textarea name="badWords" rows="3">${cfg.automod.badWords.join(', ')}</textarea>
        <button type="submit">Save Auto-Mod</button>
      </form>
    </div>

    <div class="card">
      <h2>📝 Applications (/apply)</h2>
      <form method="POST" action="/guild/${guild.id}/apps-settings">
        <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
        <label><input type="checkbox" name="open" ${cfg.applications.open ? 'checked' : ''}> Applications OPEN</label><br><br>
        <label>Review Channel</label>
        <select name="reviewChannelId">${channelsOptions}</select>
        <button type="submit">Save Application Settings</button>
      </form>
      <h3>Existing Application Roles</h3>
      ${appCards}
      <h3>Add / Edit Application Role</h3>
      <form method="POST" action="/guild/${guild.id}/add-app">
        <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
        <input type="text" name="key" placeholder="Short ID (e.g. moderator, builder)" required>
        <input type="text" name="label" placeholder="Display Name (e.g. Discord Moderator)" required>
        <textarea name="questions" rows="4" placeholder="One question per line (max 5)" required></textarea>
        <button type="submit">Save Application Role</button>
      </form>
    </div>

    <div class="card">
      <h2>🎭 Reaction Role Panels</h2>
      ${rrCards}
    </div>

    <div class="card">
      <h2>🎛️ Command Toggles (${allCommandNames.length} Total)</h2>
      <form method="POST" action="/guild/${guild.id}/commands">
        <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
        <div class="chips">${cmdCheckboxes}</div>
        <button type="submit">Save Command Toggles</button>
      </form>
    </div>
  </div>
</body>
</html>`;
}

app.get('/', (req, res) => {
  const guildsList = client.guilds.cache
    .map(g => `<li><a style="color:#8ea1ff" href="/guild/${g.id}?pass=${encodeURIComponent(DASHBOARD_PASS)}">${g.name}</a></li>`)
    .join('');
  res.send(`<html><body style="background:#0b0d13;color:#fff;font-family:sans-serif;padding:24px;">
    <h2>🦍 Ape Lounge Dashboard</h2>
    <p>Select a server or use <code>/dashboard</code> in Discord:</p>
    <ul>${guildsList || '<li>Bot is not in any server yet.</li>'}</ul>
  </body></html>`);
});

app.get('/guild/:id', (req, res) => {
  const guild = client.guilds.cache.get(req.params.id);
  if (!guild) return res.status(404).send('Server not found.');
  if (req.query.pass !== DASHBOARD_PASS) {
    return res.send(`<html><body style="background:#0b0d13;color:#fff;font-family:sans-serif;padding:24px;">
      <h2>Login to ${guild.name} Dashboard</h2>
      <form method="GET">
        <input type="password" name="pass" placeholder="Dashboard Password" style="padding:10px;border-radius:8px;border:1px solid #333;background:#151924;color:#fff;">
        <button type="submit" style="padding:10px 16px;background:#5865F2;color:#fff;border:none;border-radius:8px;">Enter</button>
      </form>
    </body></html>`);
  }
  const db = loadDB();
  const cfg = getGuildConfig(db, guild.id);
  res.send(renderDashboardHTML(guild, cfg));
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

app.post('/guild/:id/commands', (req, res) => {
  if (req.body.pass !== DASHBOARD_PASS) return res.status(403).send('Invalid password');
  const guild = client.guilds.cache.get(req.params.id);
  const db = loadDB();
  const cfg = getGuildConfig(db, guild.id);
  const enabledList = Array.isArray(req.body.enabledCmds) ? req.body.enabledCmds : (req.body.enabledCmds ? [req.body.enabledCmds] : []);
  cfg.disabledCommands = allCommandNames.filter(n => n !== 'dashboard' && !enabledList.includes(n));
  saveDB(db);
  res.send(renderDashboardHTML(guild, cfg, 'Command toggles saved!'));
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
          .setColor(0x5865F2);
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
// MESSAGE LISTENER (MSG COUNTER + AUTO-MOD + AFK + BETA DETECTOR)
// ==========================================
client.on('messageCreate', async (message) => {
  if (!message.guild || message.author.bot) return;

  const db = loadDB();
  const cfg = getGuildConfig(db, message.guild.id);

  cfg.messageCounts[message.author.id] = (cfg.messageCounts[message.author.id] || 0) + 1;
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

  // 1. Auto-Mod (exempts OP roles/permissions)
  if (cfg.automod.enabled && !hasAuthorizedRoleOrPerm(freshAuthorMember)) {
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

  // 2. Multilingual "How to get Beta Tester" Detector (Responds in English)
  const mentionsBeta = /\b(beta\s*tester|beta|tester|testeur|тестер|ベータ)\b/i.test(contentLower);
  const asksHow = /(how|get|become|join|want|apply|can i|como|cómo|quiero|ser|conseguir|obtener|puedo|comment|devenir|obtenir|como virar|quero ser|wie|bekomme|werde|come diventare|как стать|получить)/i.test(contentLower);

  if (mentionsBeta && asksHow) {
    const statusText = cfg.applications.open
      ? '🟢 **Applications are currently OPEN.**'
      : '🔴 **Applications are currently CLOSED.**';

    const embed = new EmbedBuilder()
      .setColor(cfg.applications.open ? 0x57F287 : 0xED4245)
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
        ephemeral: true
      });
    }

    if (cmd !== 'dashboard' && cfg.disabledCommands.includes(cmd)) {
      return interaction.reply({ content: `🔴 The command \`/${cmd}\` is currently disabled in the Web Dashboard.`, ephemeral: true });
    }

    const targetUserOption = interaction.options.getUser('user');
    if (SELF_PUNISH_BLOCKED.has(cmd) && targetUserOption && targetUserOption.id === interaction.user.id) {
      return interaction.reply({
        content: `❌ You cannot use \`/${cmd}\` on yourself!`,
        ephemeral: true
      });
    }

    // /invites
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
        // Ignore if bot lacks permission to read guild invites
      }

      const totalInvites = Math.max(trackedJoins, activeInviteUses);
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle(`📨 Invites — ${target.tag}`)
          .setColor(0x5865F2)
          .addFields(
            { name: 'People Joined', value: `**${totalInvites}**`, inline: true },
            { name: 'Tracked Joins', value: `**${trackedJoins}**`, inline: true },
            { name: 'Active Link Uses', value: `**${activeInviteUses}**`, inline: true }
          )]
      });
    }

    // /messages
    if (cmd === 'messages') {
      const target = interaction.options.getUser('user') || interaction.user;
      const count = cfg.messageCounts[target.id] || 0;
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle(`💬 Messages Written — ${target.tag}`)
          .setColor(0x57F287)
          .setDescription(`**${target.tag}** has written **${count}** message(s) in **${interaction.guild.name}**.`)]
      });
    }

    // /members & /membercount
    if (cmd === 'members' || cmd === 'membercount') {
      await interaction.guild.members.fetch().catch(() => {});
      const total = interaction.guild.memberCount;
      const bots = interaction.guild.members.cache.filter(m => m.user.bot).size;
      const humans = Math.max(0, total - bots);
      const embed = new EmbedBuilder()
        .setTitle(`👥 ${interaction.guild.name} — Members`)
        .setColor(0x5865F2)
        .addFields(
          { name: 'Total Members', value: `**${total}**`, inline: true },
          { name: 'Humans', value: `**${humans}**`, inline: true },
          { name: 'Bots', value: `**${bots}**`, inline: true }
        );
      return interaction.reply({ embeds: [embed] });
    }

    // /serverstats
    if (cmd === 'serverstats') {
      const g = interaction.guild;
      const textCh = g.channels.cache.filter(c => c.isTextBased() && !c.isThread()).size;
      const voiceCh = g.channels.cache.filter(c => c.type === ChannelType.GuildVoice).size;
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle(`📊 ${g.name} Statistics`)
          .setColor(0x5865F2)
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

    // /uptime & /invitebot
    if (cmd === 'uptime') {
      const totalSec = Math.floor(client.uptime / 1000);
      const h = Math.floor(totalSec / 3600);
      const m = Math.floor((totalSec % 3600) / 60);
      const s = totalSec % 60;
      return interaction.reply(`⏱️ Uptime: **${h}h ${m}m ${s}s**`);
    }

    if (cmd === 'invitebot') {
      const url = `https://discord.com/api/oauth2/authorize?client_id=${CLIENT_ID}&permissions=8&scope=bot%20applications.commands`;
      return interaction.reply({ content: `🔗 Invite **Ape Lounge**: ${url}`, ephemeral: true });
    }

    // /rolecheck & /perms & /whois
    if (cmd === 'rolecheck') {
      const u = interaction.options.getUser('user') || interaction.user;
      const m = await fetchFreshMember(interaction.guild, u.id);
      if (!m) return interaction.reply({ content: '❌ Member not found.', ephemeral: true });
      const roles = m.roles.cache.filter(r => r.id !== interaction.guild.id).map(r => r.name);
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle(`Role Check: ${u.tag}`)
          .setColor(0x5865F2)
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
        ephemeral: true
      });
    }

    if (cmd === 'whois') {
      const u = interaction.options.getUser('user') || interaction.user;
      const m = await fetchFreshMember(interaction.guild, u.id);
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle(`🪪 ${u.tag}`)
          .setThumbnail(u.displayAvatarURL())
          .setColor(m?.displayColor || 0x5865F2)
          .addFields(
            { name: 'ID', value: u.id, inline: true },
            { name: 'Messages Written', value: `${cfg.messageCounts[u.id] || 0}`, inline: true },
            { name: 'Tracked Invites', value: `${cfg.inviteCounts[u.id] || 0}`, inline: true },
            { name: 'Warnings', value: `${(cfg.warns[u.id] || []).length}`, inline: true },
            { name: 'Account Created', value: `<t:${Math.floor(u.createdTimestamp / 1000)}:R>`, inline: true },
            { name: 'Joined Server', value: m ? `<t:${Math.floor(m.joinedTimestamp / 1000)}:R>` : 'N/A', inline: true }
          )]
      });
    }

    // /dashboard
    if (cmd === 'dashboard') {
      const link = `${DASHBOARD_URL}/guild/${interaction.guild.id}?pass=${encodeURIComponent(DASHBOARD_PASS)}`;
      const embed = new EmbedBuilder()
        .setTitle('🌐 Ape Lounge Web App Dashboard')
        .setColor(0x5865F2)
        .setDescription('Click the button below to open the Web App where you can edit Auto-Mod, Applications, Reaction Roles, and commands.');
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('Open Web Dashboard').setStyle(ButtonStyle.Link).setURL(link)
      );
      return interaction.reply({ embeds: [embed], components: [row], ephemeral: true });
    }

    // /reaction-roles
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

    // /edit-reaction-roles
    if (cmd === 'edit-reaction-roles') {
      const channelPanels = Object.entries(cfg.reactionRoles).filter(([msgId, data]) => {
        if (data.channelId) return data.channelId === interaction.channel.id;
        return interaction.channel.messages.cache.has(msgId);
      });

      if (channelPanels.length === 0) {
        return interaction.reply({
          content: '❌ No reaction role panels created with `/reaction-roles` were found in this channel.',
          ephemeral: true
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
        ephemeral: true
      });
    }

    // /apply
    if (cmd === 'apply') {
      if (!cfg.applications.open) {
        return interaction.reply({ content: '🔴 **Applications are currently closed.** Please check back later!', ephemeral: true });
      }
      const keys = Object.keys(cfg.applications.templates);
      if (keys.length === 0) return interaction.reply({ content: '⚠️ No application roles are configured yet.', ephemeral: true });

      const menu = new StringSelectMenuBuilder()
        .setCustomId('apply_select_role')
        .setPlaceholder('Select the position you want to apply for...')
        .addOptions(keys.map(k => ({
          label: cfg.applications.templates[k].label,
          description: cfg.applications.templates[k].description.slice(0, 95),
          value: k
        })));

      return interaction.reply({ content: '📋 Choose an application below:', components: [new ActionRowBuilder().addComponents(menu)], ephemeral: true });
    }

    // OP Moderation & Punishment commands
    if (cmd === 'ban') {
      const user = interaction.options.getUser('user');
      const reason = interaction.options.getString('reason') || 'No reason provided';
      const member = await fetchFreshMember(interaction.guild, user.id);
      if (!member || !member.bannable) return interaction.reply({ content: '❌ Cannot ban this user.', ephemeral: true });
      await member.ban({ reason });
      return interaction.reply(`🔨 **${user.tag}** has been banned. Reason: *${reason}*`);
    }

    if (cmd === 'checkban') {
      const userId = interaction.options.getString('userid').trim();
      const banInfo = await interaction.guild.bans.fetch(userId).catch(() => null);
      if (!banInfo) return interaction.reply({ content: `✅ User ID \`${userId}\` is **not** banned.`, ephemeral: true });
      return interaction.reply({ content: `🔨 User **${banInfo.user.tag}** (\`${userId}\`) is banned. Reason: *${banInfo.reason || 'None'}*`, ephemeral: true });
    }

    if (cmd === 'softban') {
      const user = interaction.options.getUser('user');
      const reason = interaction.options.getString('reason') || 'Softban cleanup';
      const member = await fetchFreshMember(interaction.guild, user.id);
      if (!member || !member.bannable) return interaction.reply({ content: '❌ Cannot softban this user.', ephemeral: true });
      await member.ban({ deleteMessageSeconds: 604800, reason });
      await interaction.guild.members.unban(user.id, 'Softban complete').catch(() => {});
      return interaction.reply(`🧹 **${user.tag}** was softbanned (messages cleared).`);
    }

    if (cmd === 'tempban') {
      const user = interaction.options.getUser('user');
      const minutes = Math.max(1, interaction.options.getInteger('minutes'));
      const reason = interaction.options.getString('reason') || 'Temporary ban';
      const member = await fetchFreshMember(interaction.guild, user.id);
      if (!member || !member.bannable) return interaction.reply({ content: '❌ Cannot tempban this user.', ephemeral: true });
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
      if (!member || !member.kickable) return interaction.reply({ content: '❌ Cannot kick this user.', ephemeral: true });
      await member.kick(reason);
      return interaction.reply(`👢 **${user.tag}** has been kicked. Reason: *${reason}*`);
    }

    if (cmd === 'timeout') {
      const user = interaction.options.getUser('user');
      const minutes = interaction.options.getInteger('minutes');
      const reason = interaction.options.getString('reason') || 'No reason provided';
      const member = await fetchFreshMember(interaction.guild, user.id);
      if (!member || !member.moderatable) return interaction.reply({ content: '❌ Cannot timeout this user.', ephemeral: true });
      await member.timeout(minutes * 60 * 1000, reason);
      return interaction.reply(`🔇 **${user.tag}** has been timed out for **${minutes} minutes**. Reason: *${reason}*`);
    }

    if (cmd === 'untimeout') {
      const user = interaction.options.getUser('user');
      const member = await fetchFreshMember(interaction.guild, user.id);
      if (!member || !member.moderatable) return interaction.reply({ content: '❌ Cannot modify this user.', ephemeral: true });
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
      return interaction.reply({ content: `🗑️ Deleted **${deleted ? deleted.size : 0}** messages.`, ephemeral: true });
    }

    if (cmd === 'purgeuser') {
      const user = interaction.options.getUser('user');
      const limit = Math.min(100, Math.max(1, interaction.options.getInteger('limit') || 50));
      const msgs = await interaction.channel.messages.fetch({ limit }).catch(() => null);
      const userMsgs = msgs ? msgs.filter(m => m.author.id === user.id) : null;
      const deleted = userMsgs ? await interaction.channel.bulkDelete(userMsgs, true).catch(() => null) : null;
      return interaction.reply({ content: `🧹 Deleted **${deleted ? deleted.size : 0}** messages from **${user.tag}**.`, ephemeral: true });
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
      return interaction.reply({ content: entries.length ? `💤 **AFK Users:**\n${entries.join('\n')}` : '✅ Nobody is currently AFK.', ephemeral: true });
    }

    if (cmd === 'clearafk') {
      afkUsers.delete(interaction.user.id);
      return interaction.reply({ content: '✅ Your AFK status has been cleared.', ephemeral: true });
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
      if (!member || !member.manageable) return interaction.reply({ content: '❌ Cannot change nickname.', ephemeral: true });
      await member.setNickname(nick);
      return interaction.reply(`✏️ Updated nickname for **${user.tag}** to **${nick || 'default'}**.`);
    }

    if (cmd === 'role') {
      const action = interaction.options.getString('action');
      const user = interaction.options.getUser('user');
      const role = interaction.options.getRole('role');
      const member = await fetchFreshMember(interaction.guild, user.id);
      if (!member) return interaction.reply({ content: '❌ Member not found.', ephemeral: true });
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
      if (!member || !member.voice.channel) return interaction.reply({ content: '❌ User is not in a voice channel.', ephemeral: true });
      await member.voice.setChannel(channel);
      return interaction.reply(`🔊 Moved **${user.tag}** to ${channel}.`);
    }

    if (cmd === 'vckick') {
      const user = interaction.options.getUser('user');
      const member = await fetchFreshMember(interaction.guild, user.id);
      if (!member || !member.voice.channel) return interaction.reply({ content: '❌ User is not in a voice channel.', ephemeral: true });
      await member.voice.disconnect();
      return interaction.reply(`🔇 Disconnected **${user.tag}** from voice.`);
    }

    // /dm with sender signature
    if (cmd === 'dm') {
      const user = interaction.options.getUser('user');
      const text = interaction.options.getString('message');
      const senderName = actorMember?.displayName || interaction.user.username;
      const sent = await user.send(
        `📩 Message from **${interaction.guild.name}**:\n${text}\n\n[sent by *${senderName}*]`
      ).catch(() => null);
      return interaction.reply({
        content: sent ? `✅ Sent DM to **${user.tag}** ([sent by *${senderName}*]).` : `❌ Could not DM **${user.tag}**.`,
        ephemeral: true
      });
    }

    // Info & Server commands
    if (cmd === 'help') {
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle('🤖 Ape Lounge Command Hub')
          .setColor(0x5865F2)
          .setDescription(`Total commands available: **${allCommandNames.length}**`)
          .addFields(
            { name: '📈 Activity & Server', value: '`/invites`, `/messages`, `/members`, `/membercount`, `/serverstats`, `/uptime`, `/invitebot`, `/rolecheck`, `/perms`, `/whois`, `/serverinfo`, `/botinfo`, `/userinfo`, `/avatar`, `/banner`, `/roleinfo`, `/roleid`, `/channelinfo`, `/channelid`, `/userid`, `/boostinfo`, `/emojis`, `/roleslist`, `/slowinfo`, `/afklist`, `/clearafk`' },
            { name: '🛡️ OP & Systems', value: '`/dashboard`, `/reaction-roles`, `/edit-reaction-roles`, `/apply`, `/ban`, `/checkban`, `/softban`, `/tempban`, `/unban`, `/kick`, `/timeout`, `/untimeout`, `/warn`, `/warnings`, `/clearwarns`, `/purge`, `/purgeuser`, `/slowmode`, `/lock`, `/unlock`, `/nick`, `/role`, `/vcmove`, `/vckick`, `/dm`, `/announce`, `/say`, `/threadcreate`' },
            { name: '🧰 Tools & Fun', value: '`/poll`, `/remind`, `/timer`, `/stopwatch`, `/math`, `/snipe`, `/calc`, `/percentchange`, `/splitbill`, `/age`, `/roman`, `/binary`, `/hexencode`, `/rot13`, `/slug`, `/extracturls`, `/randomnum`, `/dicepool`, `/coinflipmany`, `/tz`, `/tempconvert`, `/unitconvert`, `/unix`, `/uuid`, `/password`, `/hash`, `/base64`, `/color`, `/wordcount`, `/reverse`, `/uppercase`, `/lowercase`, `/embed`, `/note`, `/delnote`, `/noteinfo`, `/todo`, `/deltodo`, `/todoinfo`, `/pick`, `/teams`, `/countdown`, `/afk`, `/qr`, `/shorten`, `/jsonfmt`, `/pinghost`, `/inviteinfo`, `/talk`, `/8ball`, `/coinflip`, `/roll`, `/rps`, `/joke`, `/fact`, `/quote`, `/roast`, `/compliment`, `/rate`, `/ship`, `/trivia`, `/riddle`, `/emojify`, `/clap`, `/mock`, `/choose`, `/fortune`, `/slots`' }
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
          .setColor(0x5865F2)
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
          .setColor(0x57F287)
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
          .setColor(0x5865F2)
          .addFields(
            { name: 'ID', value: user.id, inline: true },
            { name: 'Created', value: `<t:${Math.floor(user.createdTimestamp / 1000)}:R>`, inline: true },
            { name: 'Joined', value: member ? `<t:${Math.floor(member.joinedTimestamp / 1000)}:R>` : 'N/A', inline: true }
          )]
      });
    }

    if (cmd === 'userid') {
      const u = interaction.options.getUser('user') || interaction.user;
      return interaction.reply({ content: `🆔 ID for **${u.tag}**: \`${u.id}\``, ephemeral: true });
    }

    if (cmd === 'roleid') {
      const r = interaction.options.getRole('role');
      return interaction.reply({ content: `🏷️ ID for **${r.name}**: \`${r.id}\``, ephemeral: true });
    }

    if (cmd === 'channelid') {
      const c = interaction.options.getChannel('channel') || interaction.channel;
      return interaction.reply({ content: `📌 ID for **#${c.name}**: \`${c.id}\``, ephemeral: true });
    }

    if (cmd === 'avatar') {
      const user = interaction.options.getUser('user') || interaction.user;
      return interaction.reply({ embeds: [new EmbedBuilder().setTitle(`${user.tag}'s Avatar`).setImage(user.displayAvatarURL({ size: 1024 })).setColor(0x5865F2)] });
    }

    if (cmd === 'banner') {
      const user = await interaction.options.getUser('user')?.fetch() || await interaction.user.fetch();
      const url = user.bannerURL({ size: 1024 });
      if (!url) return interaction.reply({ content: `❌ **${user.tag}** does not have a banner set.`, ephemeral: true });
      return interaction.reply({ embeds: [new EmbedBuilder().setTitle(`${user.tag}'s Banner`).setImage(url).setColor(0x5865F2)] });
    }

    if (cmd === 'roleinfo') {
      const role = interaction.options.getRole('role');
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setTitle(`Role: ${role.name}`)
          .setColor(role.color || 0x5865F2)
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
          .setColor(0x5865F2)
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
      return interaction.reply({ embeds: [new EmbedBuilder().setTitle('Custom Emojis').setDescription(list).setColor(0x5865F2)] });
    }

    if (cmd === 'roleslist') {
      const list = interaction.guild.roles.cache.filter(r => r.id !== interaction.guild.id).map(r => `${r}`).slice(0, 35).join(', ') || 'None';
      return interaction.reply({ embeds: [new EmbedBuilder().setTitle('Server Roles').setDescription(list).setColor(0x5865F2)] });
    }

    // Utility commands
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
        embeds: [new EmbedBuilder().setTitle(`📢 ${interaction.options.getString('title')}`).setDescription(interaction.options.getString('message')).setColor(0x5865F2).setTimestamp()]
      });
      return interaction.reply({ content: '✅ Announcement posted!', ephemeral: true });
    }

    if (cmd === 'say') {
      await interaction.channel.send(interaction.options.getString('text'));
      return interaction.reply({ content: '✅ Sent!', ephemeral: true });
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
      if (!/^[0-9+\-*/().\s%]+$/.test(expr)) return interaction.reply({ content: '❌ Invalid math expression.', ephemeral: true });
      try {
        return interaction.reply(`🧮 \`${expr}\` = **${Function(`"use strict"; return (${expr})`)()}**`);
      } catch {
        return interaction.reply({ content: '❌ Could not calculate expression.', ephemeral: true });
      }
    }

    if (cmd === 'snipe') {
      const sniped = snipedMessages.get(interaction.channel.id);
      if (!sniped) return interaction.reply({ content: '🕵️ Nothing to snipe here.', ephemeral: true });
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
      if (oldVal === 0) return interaction.reply({ content: '❌ Old value cannot be 0.', ephemeral: true });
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
        return interaction.reply({ content: '❌ Enter a valid past birth date.', ephemeral: true });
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
      if (!rom) return interaction.reply({ content: '❌ Enter an integer from 1 to 3999.', ephemeral: true });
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
        ephemeral: true
      });
    }

    if (cmd === 'randomnum') {
      const min = interaction.options.getInteger('min');
      const max = interaction.options.getInteger('max');
      if (min > max) return interaction.reply({ content: '❌ Min must be less than or equal to max.', ephemeral: true });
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
      if (offset < -12 || offset > 14) return interaction.reply({ content: '❌ Offset must be between -12 and +14.', ephemeral: true });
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
      return interaction.reply({ content: `🔐 Generated password: \`${pass}\``, ephemeral: true });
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
      if (!/^[0-9a-fA-F]{6}$/.test(raw)) return interaction.reply({ content: '❌ Provide a 6-digit hex color like `#5865F2`.', ephemeral: true });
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
      const cRaw = (interaction.options.getString('color') || '#5865F2').replace('#', '');
      const color = /^[0-9a-fA-F]{6}$/.test(cRaw) ? parseInt(cRaw, 16) : 0x5865F2;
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
        if (!content) return interaction.reply({ content: '❌ Provide note content.', ephemeral: true });
        cfg.notes[uid].push(content);
        saveDB(db);
        return interaction.reply({ content: '🗒️ Note saved!', ephemeral: true });
      } else if (action === 'list') {
        const txt = cfg.notes[uid].length ? cfg.notes[uid].map((n, i) => `${i + 1}. ${n}`).join('\n') : 'No saved notes.';
        return interaction.reply({ content: `🗒️ **Your Notes:**\n${txt}`, ephemeral: true });
      } else {
        cfg.notes[uid] = [];
        saveDB(db);
        return interaction.reply({ content: '🧹 Notes cleared.', ephemeral: true });
      }
    }

    if (cmd === 'delnote') {
      const idx = interaction.options.getInteger('index') - 1;
      const uid = interaction.user.id;
      cfg.notes[uid] = cfg.notes[uid] || [];
      if (idx < 0 || idx >= cfg.notes[uid].length) return interaction.reply({ content: '❌ Invalid note number.', ephemeral: true });
      const [removed] = cfg.notes[uid].splice(idx, 1);
      saveDB(db);
      return interaction.reply({ content: `🗑️ Deleted note: *${removed}*`, ephemeral: true });
    }

    if (cmd === 'noteinfo') {
      const count = (cfg.notes[interaction.user.id] || []).length;
      return interaction.reply({ content: `🗒️ You have **${count}** saved note(s).`, ephemeral: true });
    }

    if (cmd === 'todo') {
      const action = interaction.options.getString('action');
      const uid = interaction.user.id;
      cfg.todos[uid] = cfg.todos[uid] || [];
      if (action === 'add') {
        const task = interaction.options.getString('task');
        if (!task) return interaction.reply({ content: '❌ Provide a task.', ephemeral: true });
        cfg.todos[uid].push(task);
        saveDB(db);
        return interaction.reply({ content: `✅ Added task: **${task}**`, ephemeral: true });
      } else if (action === 'list') {
        const txt = cfg.todos[uid].length ? cfg.todos[uid].map((t, i) => `⬜ ${i + 1}. ${t}`).join('\n') : 'To-do list is empty.';
        return interaction.reply({ content: `📋 **Your To-Do List:**\n${txt}`, ephemeral: true });
      } else {
        cfg.todos[uid] = [];
        saveDB(db);
        return interaction.reply({ content: '🎉 Cleared your to-do list!', ephemeral: true });
      }
    }

    if (cmd === 'deltodo') {
      const idx = interaction.options.getInteger('index') - 1;
      const uid = interaction.user.id;
      cfg.todos[uid] = cfg.todos[uid] || [];
      if (idx < 0 || idx >= cfg.todos[uid].length) return interaction.reply({ content: '❌ Invalid task number.', ephemeral: true });
      const [removed] = cfg.todos[uid].splice(idx, 1);
      saveDB(db);
      return interaction.reply({ content: `✅ Removed task: *${removed}*`, ephemeral: true });
    }

    if (cmd === 'todoinfo') {
      const count = (cfg.todos[interaction.user.id] || []).length;
      return interaction.reply({ content: `📋 You have **${count}** active task(s).`, ephemeral: true });
    }

    if (cmd === 'pick') {
      const items = interaction.options.getString('options').split(',').map(s => s.trim()).filter(Boolean);
      if (items.length < 2) return interaction.reply({ content: '❌ Enter at least 2 options separated by commas.', ephemeral: true });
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
      return interaction.reply({ embeds: [new EmbedBuilder().setTitle('📱 QR Code').setImage(qrUrl).setColor(0x5865F2)] });
    }

    if (cmd === 'shorten') {
      return interaction.reply(`\`\`\`\n${interaction.options.getString('text')}\n\`\`\``);
    }

    if (cmd === 'jsonfmt') {
      try {
        const parsed = JSON.parse(interaction.options.getString('raw'));
        return interaction.reply(`\`\`\`json\n${JSON.stringify(parsed, null, 2).slice(0, 1800)}\n\`\`\``);
      } catch {
        return interaction.reply({ content: '❌ Invalid JSON string.', ephemeral: true });
      }
    }

    if (cmd === 'pinghost') {
      const target = interaction.options.getString('url').trim();
      const start = Date.now();
      try {
        const resp = await fetch(target.startsWith('http') ? target : `https://${target}`);
        return interaction.reply(`🌐 **${target}** responded with status **${resp.status}** in **${Date.now() - start}ms**.`);
      } catch {
        return interaction.reply({ content: `❌ Could not reach **${target}**.`, ephemeral: true });
      }
    }

    if (cmd === 'inviteinfo') {
      const raw = interaction.options.getString('invite').trim().split('/').pop();
      try {
        const inv = await client.fetchInvite(raw);
        return interaction.reply(`📨 Invite to **${inv.guild?.name || 'Server'}** | Members: **${inv.memberCount || 'N/A'}** | Expires: ${inv.expiresTimestamp ? `<t:${Math.floor(inv.expiresTimestamp / 1000)}:R>` : 'Never'}`);
      } catch {
        return interaction.reply({ content: '❌ Invalid or expired invite.', ephemeral: true });
      }
    }

    if (cmd === 'threadcreate') {
      const thread = await interaction.channel.threads.create({
        name: interaction.options.getString('name').slice(0, 90),
        autoArchiveDuration: 1440
      });
      return interaction.reply(`🧵 Created thread ${thread}`);
    }

    // Fun & Talk commands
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
    if (cmd === 'trivia') {
      return interaction.reply('❓ **Trivia:** Which planet is known as the Red Planet?\n||Answer: Mars||');
    }
    if (cmd === 'riddle') {
      return interaction.reply('🧩 **Riddle:** What has keys that open no locks, space but no room, and you can enter without going inside?\n||Answer: A keyboard||');
    }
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

  // Buttons for Application Review (OP roles/perms only)
  if (interaction.isButton()) {
    const id = interaction.customId;
    if (id.startsWith('app_accept_') || id.startsWith('app_reject_')) {
      if (!hasAuthorizedRoleOrPerm(actorMember)) {
        return interaction.reply({
          content: '🚫 Only **Co Owner, Owner, Staff, Control, Kurixxa\'s Helper**, or OP permission holders can review applications.',
          ephemeral: true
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
        .setColor(accepted ? 0x57F287 : 0xED4245)
        .addFields({ name: 'Decision', value: `${accepted ? '✅ Accepted' : '❌ Rejected'} by ${interaction.user}` });

      return interaction.update({ embeds: [oldEmbed], components: [] });
    }
  }

  // Select Menus
  if (interaction.isStringSelectMenu()) {
    if (interaction.customId === 'rr_pick_panel_to_edit') {
      const msgId = interaction.values[0];
      const panel = cfg.reactionRoles[msgId];
      if (!panel) return interaction.reply({ content: '❌ Panel not found.', ephemeral: true });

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
      if (!tpl) return interaction.reply({ content: '❌ That role no longer exists.', ephemeral: true });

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

  // Modals
  if (interaction.isModalSubmit()) {
    if (interaction.customId === 'rr_create_modal' || interaction.customId.startsWith('rr_edit_modal_')) {
      const isEdit = interaction.customId.startsWith('rr_edit_modal_');
      const targetMsgId = isEdit ? interaction.customId.replace('rr_edit_modal_', '') : null;

      const title = interaction.fields.getTextInputValue('rr_title').trim();
      const desc = interaction.fields.getTextInputValue('rr_desc').trim();
      const pairsRaw = interaction.fields.getTextInputValue('rr_pairs');

      const { roleMap, lines } = parseRolePairs(interaction.guild, pairsRaw);
      if (Object.keys(roleMap).length === 0) {
        return interaction.reply({ content: '❌ No valid roles found. Use `Emoji = @RoleName` or `Emoji = RoleID`.', ephemeral: true });
      }

      const embed = new EmbedBuilder().setTitle(title).setDescription(`${desc}\n\n${lines.join('\n')}`).setColor(0x5865F2);

      if (isEdit) {
        const oldPanel = cfg.reactionRoles[targetMsgId] || {};
        const targetChannel = oldPanel.channelId ? interaction.guild.channels.cache.get(oldPanel.channelId) : interaction.channel;
        const targetMsg = targetChannel ? await targetChannel.messages.fetch(targetMsgId).catch(() => null) : null;
        if (!targetMsg) return interaction.reply({ content: '❌ Could not find that reaction role message.', ephemeral: true });

        await targetMsg.edit({ embeds: [embed] });
        cfg.reactionRoles[targetMsgId] = { channelId: targetChannel.id, title, description: desc, roles: roleMap };
        saveDB(db);
        for (const e of Object.keys(roleMap)) await enqueueRoleAction(() => targetMsg.react(e));
        return interaction.reply({ content: '✅ Reaction role panel updated!', ephemeral: true });
      } else {
        const sentMsg = await interaction.channel.send({ embeds: [embed] });
        cfg.reactionRoles[sentMsg.id] = { channelId: interaction.channel.id, title, description: desc, roles: roleMap };
        saveDB(db);
        for (const e of Object.keys(roleMap)) await enqueueRoleAction(() => sentMsg.react(e));
        return interaction.reply({ content: '✅ Reaction role panel created!', ephemeral: true });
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
      return interaction.reply({ content: '✅ Your application has been submitted! You will receive a DM once reviewed.', ephemeral: true });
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
