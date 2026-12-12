const fs = require('fs');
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
  TextInputStyle
} = require('discord.js');

const TOKEN = process.env.TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const PORT = process.env.PORT || 3000;
const DASHBOARD_URL = process.env.DASHBOARD_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : `http://localhost:${PORT}`);
const DASHBOARD_PASS = process.env.DASHBOARD_PASS || 'apelounge2026';

if (!TOKEN || !CLIENT_ID) {
  console.error('Missing TOKEN or CLIENT_ID environment variables.');
  process.exit(1);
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
      reactionRoles: {}
    };
    saveDB(db);
  }
  return db.guilds[guildId];
}

// ==========================================
// SLASH COMMANDS (30+ COMMANDS IN ENGLISH)
// ==========================================
const commandBuilders = [
  // Core & Systems
  new SlashCommandBuilder()
    .setName('dashboard')
    .setDescription('Get the link to the Web App Dashboard to configure the entire bot')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  new SlashCommandBuilder()
    .setName('reaction-roles')
    .setDescription('Create a reaction role panel without needing a message ID')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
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

  new SlashCommandBuilder()
    .setName('edit-reaction-roles')
    .setDescription('Edit an existing reaction role message')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .addStringOption(opt =>
      opt.setName('message_id')
        .setDescription('The ID of the reaction role message to edit')
        .setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('apply')
    .setDescription('Submit an application (Staff, Beta Tester, etc.)'),

  // Moderation (12 commands)
  new SlashCommandBuilder()
    .setName('ban')
    .setDescription('Ban a member from the server')
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .addUserOption(opt => opt.setName('user').setDescription('Member to ban').setRequired(true))
    .addStringOption(opt => opt.setName('reason').setDescription('Reason for the ban')),

  new SlashCommandBuilder()
    .setName('kick')
    .setDescription('Kick a member from the server')
    .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers)
    .addUserOption(opt => opt.setName('user').setDescription('Member to kick').setRequired(true))
    .addStringOption(opt => opt.setName('reason').setDescription('Reason for the kick')),

  new SlashCommandBuilder()
    .setName('timeout')
    .setDescription('Temporarily mute/timeout a member')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption(opt => opt.setName('user').setDescription('Member to timeout').setRequired(true))
    .addIntegerOption(opt => opt.setName('minutes').setDescription('Duration in minutes').setRequired(true))
    .addStringOption(opt => opt.setName('reason').setDescription('Reason for timeout')),

  new SlashCommandBuilder()
    .setName('untimeout')
    .setDescription('Remove timeout from a member')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption(opt => opt.setName('user').setDescription('Member to untimeout').setRequired(true)),

  new SlashCommandBuilder()
    .setName('warn')
    .setDescription('Issue a warning to a member')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption(opt => opt.setName('user').setDescription('Member to warn').setRequired(true))
    .addStringOption(opt => opt.setName('reason').setDescription('Reason for warning').setRequired(true)),

  new SlashCommandBuilder()
    .setName('warnings')
    .setDescription('View all warnings for a member')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption(opt => opt.setName('user').setDescription('Member to check').setRequired(true)),

  new SlashCommandBuilder()
    .setName('clearwarns')
    .setDescription('Clear all warnings for a member')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption(opt => opt.setName('user').setDescription('Member to clear').setRequired(true)),

  new SlashCommandBuilder()
    .setName('purge')
    .setDescription('Delete multiple messages at once (1-100)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addIntegerOption(opt => opt.setName('amount').setDescription('Number of messages (1-100)').setRequired(true)),

  new SlashCommandBuilder()
    .setName('slowmode')
    .setDescription('Set slowmode delay in the current channel')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .addIntegerOption(opt => opt.setName('seconds').setDescription('Delay in seconds (0 to disable)').setRequired(true)),

  new SlashCommandBuilder()
    .setName('lock')
    .setDescription('Lock the current channel so @everyone cannot send messages')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),

  new SlashCommandBuilder()
    .setName('unlock')
    .setDescription('Unlock the current channel for @everyone')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),

  new SlashCommandBuilder()
    .setName('nick')
    .setDescription('Change a member nickname')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageNicknames)
    .addUserOption(opt => opt.setName('user').setDescription('Target member').setRequired(true))
    .addStringOption(opt => opt.setName('nickname').setDescription('New nickname (leave empty to reset)')),

  new SlashCommandBuilder()
    .setName('role')
    .setDescription('Add or remove a role from a member')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .addStringOption(opt =>
      opt.setName('action')
        .setDescription('Add or remove')
        .setRequired(true)
        .addChoices({ name: 'Add', value: 'add' }, { name: 'Remove', value: 'remove' })
    )
    .addUserOption(opt => opt.setName('user').setDescription('Target member').setRequired(true))
    .addRoleOption(opt => opt.setName('role').setDescription('Role to toggle').setRequired(true)),

  // Utility & Community (12 commands)
  new SlashCommandBuilder().setName('help').setDescription('Show all available bot commands'),
  new SlashCommandBuilder().setName('ping').setDescription('Check bot latency and API response time'),
  new SlashCommandBuilder().setName('serverinfo').setDescription('Display information about this server'),
  new SlashCommandBuilder().setName('botinfo').setDescription('Display bot stats and uptime'),

  new SlashCommandBuilder()
    .setName('userinfo')
    .setDescription('Display information about a user')
    .addUserOption(opt => opt.setName('user').setDescription('User to inspect')),

  new SlashCommandBuilder()
    .setName('avatar')
    .setDescription('Get the high-res avatar of a user')
    .addUserOption(opt => opt.setName('user').setDescription('User to view')),

  new SlashCommandBuilder()
    .setName('poll')
    .setDescription('Create a quick Yes/No poll')
    .addStringOption(opt => opt.setName('question').setDescription('Poll question').setRequired(true)),

  new SlashCommandBuilder()
    .setName('announce')
    .setDescription('Send a formatted announcement embed')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addStringOption(opt => opt.setName('title').setDescription('Announcement title').setRequired(true))
    .addStringOption(opt => opt.setName('message').setDescription('Announcement body').setRequired(true)),

  new SlashCommandBuilder()
    .setName('say')
    .setDescription('Make the bot send a plain message')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addStringOption(opt => opt.setName('text').setDescription('Message text').setRequired(true)),

  new SlashCommandBuilder()
    .setName('remind')
    .setDescription('Set a quick reminder in minutes')
    .addIntegerOption(opt => opt.setName('minutes').setDescription('Minutes until reminder').setRequired(true))
    .addStringOption(opt => opt.setName('note').setDescription('What to remind you about').setRequired(true)),

  new SlashCommandBuilder()
    .setName('math')
    .setDescription('Calculate a basic math expression')
    .addStringOption(opt => opt.setName('expression').setDescription('Example: (25 * 4) / 2').setRequired(true)),

  new SlashCommandBuilder()
    .setName('snipe')
    .setDescription('View the last deleted message in this channel'),

  // Fun & Talk (4 commands)
  new SlashCommandBuilder()
    .setName('talk')
    .setDescription('Chat with the bot, get a joke, or hear a random fun fact')
    .addStringOption(opt =>
      opt.setName('mode')
        .setDescription('What do you want the bot to say?')
        .setRequired(false)
        .addChoices(
          { name: 'Tell a Joke', value: 'joke' },
          { name: 'Fun Fact', value: 'fact' },
          { name: 'Motivational / Chat', value: 'chat' }
        )
    )
    .addStringOption(opt => opt.setName('prompt').setDescription('Optional message to say to the bot')),

  new SlashCommandBuilder()
    .setName('8ball')
    .setDescription('Ask the magic 8-ball a question')
    .addStringOption(opt => opt.setName('question').setDescription('Your yes/no question').setRequired(true)),

  new SlashCommandBuilder().setName('coinflip').setDescription('Flip a coin (Heads or Tails)'),
  new SlashCommandBuilder()
    .setName('roll')
    .setDescription('Roll a dice')
    .addIntegerOption(opt => opt.setName('sides').setDescription('Number of sides (default 6)'))
];

const allCommandNames = commandBuilders.map(c => c.name);
const commandsJSON = commandBuilders.map(c => c.toJSON());

// ==========================================
// DISCORD CLIENT
// ==========================================
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildMembers
  ],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction]
});

const snipedMessages = new Map();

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
  const rest = new REST({ version: '10' }).setToken(TOKEN);
  try {
    await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commandsJSON });
    console.log(`Registered ${commandsJSON.length} global slash commands.`);
  } catch (err) {
    console.error('Failed to register commands:', err);
  }
});

// ==========================================
// WEB APP DASHBOARD (EXPRESS SERVER)
// ==========================================
const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

function renderDashboardHTML(guild, cfg, msg = '') {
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
        <strong>${tpl.label}</strong> (<code>${key}</code>)
        <p>${tpl.questions.join(' | ')}</p>
        <form method="POST" action="/guild/${guild.id}/delete-app" style="margin-top:6px;">
          <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
          <input type="hidden" name="key" value="${key}">
          <button type="submit" class="btn-danger">Delete Role</button>
        </form>
      </div>
    `)
    .join('');

  const rrCards = Object.entries(cfg.reactionRoles)
    .map(([msgId, map]) => {
      const pairsStr = Object.entries(map).map(([e, r]) => `${e} = ${r}`).join('\n');
      return `
        <form method="POST" action="/guild/${guild.id}/edit-rr" class="subcard">
          <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
          <input type="hidden" name="msgId" value="${msgId}">
          <label>Message ID: <code>${msgId}</code></label>
          <input type="text" name="title" placeholder="New Title (optional)">
          <textarea name="pairs" rows="3">${pairsStr}</textarea>
          <button type="submit">Update Reaction Roles</button>
        </form>
      `;
    })
    .join('') || '<p>No reaction role panels created yet.</p>';

  const channelsOptions = guild.channels.cache
    .filter(c => c.isTextBased() && !c.isThread())
    .map(c => `<option value="${c.id}" ${cfg.applications.reviewChannelId === c.id ? 'selected' : ''}>#${c.name}</option>`)
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${guild.name} - Ape Lounge Dashboard</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #0f1117; color: #e6e8f0; margin: 0; padding: 16px; }
    .container { max-width: 720px; margin: auto; }
    h1, h2 { color: #7289da; }
    .card { background: #181b24; border: 1px solid #2a2f3d; border-radius: 12px; padding: 16px; margin-bottom: 16px; }
    .subcard { background: #12141c; border: 1px solid #252a36; border-radius: 8px; padding: 12px; margin-bottom: 10px; }
    input[type=text], input[type=number], textarea, select {
      width: 100%; box-sizing: border-box; background: #0d0f14; color: #fff;
      border: 1px solid #333a4a; border-radius: 8px; padding: 10px; margin: 6px 0 12px;
    }
    button { background: #5865F2; color: #fff; border: none; border-radius: 8px; padding: 10px 16px; font-weight: 600; cursor: pointer; }
    .btn-danger { background: #ed4245; padding: 6px 12px; font-size: 13px; }
    .chips { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
    .chip { background: #12141c; border: 1px solid #2c3242; padding: 6px 10px; border-radius: 20px; font-size: 13px; }
    .banner { background: #23a55a; color: #fff; padding: 10px; border-radius: 8px; margin-bottom: 12px; }
  </style>
</head>
<body>
  <div class="container">
    <h1>Ape Lounge Web Dashboard</h1>
    <p>Server: <strong>${guild.name}</strong></p>
    ${msg ? `<div class="banner">${msg}</div>` : ''}

    <div class="card">
      <h2>Auto-Mod Settings</h2>
      <form method="POST" action="/guild/${guild.id}/automod">
        <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
        <label><input type="checkbox" name="enabled" ${cfg.automod.enabled ? 'checked' : ''}> Enable Auto-Mod (1st offense DM warning -> 2nd offense Timeout + Warn)</label><br><br>
        <label>Timeout Duration (minutes)</label>
        <input type="number" name="timeoutMinutes" value="${cfg.automod.timeoutMinutes}" min="1" max="10080">
        <label>Banned Words (comma separated)</label>
        <textarea name="badWords" rows="3">${cfg.automod.badWords.join(', ')}</textarea>
        <button type="submit">Save Auto-Mod</button>
      </form>
    </div>

    <div class="card">
      <h2>Applications (/apply)</h2>
      <form method="POST" action="/guild/${guild.id}/apps-settings">
        <input type="hidden" name="pass" value="${DASHBOARD_PASS}">
        <label><input type="checkbox" name="open" ${cfg.applications.open ? 'checked' : ''}> Applications OPEN</label><br><br>
        <label>Review Channel</label>
        <select name="reviewChannelId">${channelsOptions}</select>
        <button type="submit">Save Application Settings</button>
      </form>
      <hr style="border-color:#2a2f3d;margin:16px 0;">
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
      <h2>Edit Reaction Roles</h2>
      ${rrCards}
    </div>

    <div class="card">
      <h2>Toggle Commands</h2>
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
    .map(g => `<li><a style="color:#7289da" href="/guild/${g.id}">${g.name}</a></li>`)
    .join('');
  res.send(`<html><body style="background:#0f1117;color:#fff;font-family:sans-serif;padding:20px;">
    <h2>Ape Lounge Dashboard</h2>
    <p>Select a server or use <code>/dashboard</code> in Discord:</p>
    <ul>${guildsList || '<li>Bot is not in any server yet.</li>'}</ul>
  </body></html>`);
});

app.get('/guild/:id', (req, res) => {
  const guild = client.guilds.cache.get(req.params.id);
  if (!guild) return res.status(404).send('Server not found.');
  if (req.query.pass !== DASHBOARD_PASS) {
    return res.send(`<html><body style="background:#0f1117;color:#fff;font-family:sans-serif;padding:20px;">
      <h2>Login to ${guild.name} Dashboard</h2>
      <form method="GET">
        <input type="password" name="pass" placeholder="Dashboard Password" style="padding:10px;border-radius:6px;">
        <button type="submit" style="padding:10px 16px;background:#5865F2;color:#fff;border:none;border-radius:6px;">Enter</button>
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
  res.send(renderDashboardHTML(guild, cfg, 'Auto-Mod updated!'));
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
  const { msgId, title, pairs } = req.body;

  const newMap = {};
  const lines = [];
  for (const line of (pairs || '').split('\n')) {
    if (!line.includes('=')) continue;
    const [emoji, roleRaw] = line.split('=').map(s => s.trim());
    const clean = roleRaw.replace(/^@/, '').replace(/[<@&>]/g, '');
    const role = guild.roles.cache.get(clean) || guild.roles.cache.find(r => r.name.toLowerCase() === clean.toLowerCase());
    if (emoji && role) {
      newMap[emoji] = role.id;
      lines.push(`${emoji} -> ${role}`);
    }
  }

  if (Object.keys(newMap).length > 0) {
    cfg.reactionRoles[msgId] = newMap;
    saveDB(db);
    for (const ch of guild.channels.cache.values()) {
      if (!ch.isTextBased()) continue;
      const targetMsg = await ch.messages.fetch(msgId).catch(() => null);
      if (targetMsg) {
        const oldEmbed = targetMsg.embeds[0];
        const updatedEmbed = new EmbedBuilder()
          .setTitle(title?.trim() || oldEmbed?.title || 'Reaction Roles')
          .setDescription(`React below to get your roles:\n\n${lines.join('\n')}`)
          .setColor(0x5865F2);
        await targetMsg.edit({ embeds: [updatedEmbed] }).catch(() => {});
        for (const e of Object.keys(newMap)) await targetMsg.react(e).catch(() => {});
        break;
      }
    }
  }
  res.send(renderDashboardHTML(guild, cfg, 'Reaction Roles updated!'));
});

app.listen(PORT, () => console.log(`Web Dashboard running on port ${PORT}`));

// ==========================================
// MESSAGE LISTENER (AUTO-MOD + MULTILINGUAL BETA TESTER)
// ==========================================
client.on('messageCreate', async (message) => {
  if (!message.guild || message.author.bot) return;

  const db = loadDB();
  const cfg = getGuildConfig(db, message.guild.id);
  const contentLower = message.content.toLowerCase();

  // 1. Auto-Mod
  if (cfg.automod.enabled && !message.member.permissions.has(PermissionFlagsBits.Administrator)) {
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

        await message.member.timeout(cfg.automod.timeoutMinutes * 60 * 1000, 'Auto-Mod repeated offense').catch(() => {});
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

  if (interaction.isChatInputCommand()) {
    const cmd = interaction.commandName;

    if (cmd !== 'dashboard' && cfg.disabledCommands.includes(cmd)) {
      return interaction.reply({ content: `🔴 The command \`/${cmd}\` is currently disabled in the Web Dashboard.`, ephemeral: true });
    }

    // /dashboard -> Opens Web App Link
    if (cmd === 'dashboard') {
      const link = `${DASHBOARD_URL}/guild/${interaction.guild.id}?pass=${encodeURIComponent(DASHBOARD_PASS)}`;
      const embed = new EmbedBuilder()
        .setTitle('🌐 Ape Lounge Web App Dashboard')
        .setColor(0x5865F2)
        .setDescription(
          'Click the button below to open the external Web App where you can configure Auto-Mod, Applications, Reaction Roles, and toggle all commands.\n\n' +
          `> **Note:** Make sure your Railway service has a **Public Domain** generated in *Settings -> Networking* so the link opens externally.`
        );

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setLabel('Open Web Dashboard')
          .setStyle(ButtonStyle.Link)
          .setURL(link)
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
      const msgId = interaction.options.getString('message_id').trim();
      const existing = cfg.reactionRoles[msgId];
      if (!existing) {
        return interaction.reply({ content: '❌ No reaction role panel found with that Message ID.', ephemeral: true });
      }
      const pairsStr = Object.entries(existing).map(([e, r]) => `${e} = ${r}`).join('\n');
      const modal = new ModalBuilder().setCustomId(`rr_edit_modal_${msgId}`).setTitle('Edit Reaction Roles');
      modal.addComponents(
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('rr_title').setLabel('New Title').setStyle(TextInputStyle.Short).setValue('Updated Roles').setRequired(true)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('rr_desc').setLabel('New Description').setStyle(TextInputStyle.Paragraph).setValue('React below to receive your roles:').setRequired(true)),
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('rr_pairs').setLabel('Emoji = @Role or RoleID (one per line)').setStyle(TextInputStyle.Paragraph).setValue(pairsStr).setRequired(true))
      );
      return interaction.showModal(modal);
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

    // /ban
    if (cmd === 'ban') {
      const user = interaction.options.getUser('user');
      const reason = interaction.options.getString('reason') || 'No reason provided';
      const member = await interaction.guild.members.fetch(user.id).catch(() => null);
      if (!member || !member.bannable) return interaction.reply({ content: '❌ Cannot ban this user (check role hierarchy).', ephemeral: true });
      await member.ban({ reason });
      return interaction.reply(`🔨 **${user.tag}** has been banned. Reason: *${reason}*`);
    }

    // /kick
    if (cmd === 'kick') {
      const user = interaction.options.getUser('user');
      const reason = interaction.options.getString('reason') || 'No reason provided';
      const member = await interaction.guild.members.fetch(user.id).catch(() => null);
      if (!member || !member.kickable) return interaction.reply({ content: '❌ Cannot kick this user (check role hierarchy).', ephemeral: true });
      await member.kick(reason);
      return interaction.reply(`👢 **${user.tag}** has been kicked. Reason: *${reason}*`);
    }

    // /timeout
    if (cmd === 'timeout') {
      const user = interaction.options.getUser('user');
      const minutes = interaction.options.getInteger('minutes');
      const reason = interaction.options.getString('reason') || 'No reason provided';
      const member = await interaction.guild.members.fetch(user.id).catch(() => null);
      if (!member || !member.moderatable) return interaction.reply({ content: '❌ Cannot timeout this user.', ephemeral: true });
      await member.timeout(minutes * 60 * 1000, reason);
      return interaction.reply(`🔇 **${user.tag}** has been timed out for **${minutes} minutes**. Reason: *${reason}*`);
    }

    // /untimeout
    if (cmd === 'untimeout') {
      const user = interaction.options.getUser('user');
      const member = await interaction.guild.members.fetch(user.id).catch(() => null);
      if (!member || !member.moderatable) return interaction.reply({ content: '❌ Cannot modify this user.', ephemeral: true });
      await member.timeout(null);
      return interaction.reply(`🔊 Timeout removed for **${user.tag}**.`);
    }

    // /warn
    if (cmd === 'warn') {
      const user = interaction.options.getUser('user');
      const reason = interaction.options.getString('reason');
      if (!cfg.warns[user.id]) cfg.warns[user.id] = [];
      cfg.warns[user.id].push({ reason, mod: interaction.user.tag, date: new Date().toISOString() });
      saveDB(db);
      return interaction.reply(`⚠️ **${user.tag}** has been warned.\nReason: *${reason}*\nTotal warnings: **${cfg.warns[user.id].length}**`);
    }

    // /warnings
    if (cmd === 'warnings') {
      const user = interaction.options.getUser('user');
      const list = cfg.warns[user.id] || [];
      if (list.length === 0) return interaction.reply(`✅ **${user.tag}** has 0 warnings.`);
      const formatted = list.map((w, i) => `**${i + 1}.** ${w.reason} *(by ${w.mod})*`).join('\n');
      return interaction.reply({ embeds: [new EmbedBuilder().setTitle(`Warnings for ${user.tag}`).setDescription(formatted).setColor(0xFEE75C)] });
    }

    // /clearwarns
    if (cmd === 'clearwarns') {
      const user = interaction.options.getUser('user');
      cfg.warns[user.id] = [];
      saveDB(db);
      return interaction.reply(`🧹 Cleared all warnings for **${user.tag}**.`);
    }

    // /purge
    if (cmd === 'purge') {
      const amount = Math.min(100, Math.max(1, interaction.options.getInteger('amount')));
      const deleted = await interaction.channel.bulkDelete(amount, true).catch(() => null);
      return interaction.reply({ content: `🗑️ Deleted **${deleted ? deleted.size : 0}** messages.`, ephemeral: true });
    }

    // /slowmode
    if (cmd === 'slowmode') {
      const seconds = Math.max(0, Math.min(21600, interaction.options.getInteger('seconds')));
      await interaction.channel.setRateLimitPerUser(seconds);
      return interaction.reply(`⏱️ Channel slowmode set to **${seconds} seconds**.`);
    }

    // /lock & /unlock
    if (cmd === 'lock' || cmd === 'unlock') {
      const locking = cmd === 'lock';
      await interaction.channel.permissionOverwrites.edit(interaction.guild.roles.everyone, { SendMessages: !locking });
      return interaction.reply(locking ? '🔒 Channel locked.' : '🔓 Channel unlocked.');
    }

    // /nick
    if (cmd === 'nick') {
      const user = interaction.options.getUser('user');
      const nick = interaction.options.getString('nickname') || null;
      const member = await interaction.guild.members.fetch(user.id).catch(() => null);
      if (!member || !member.manageable) return interaction.reply({ content: '❌ Cannot change nickname for this user.', ephemeral: true });
      await member.setNickname(nick);
      return interaction.reply(`✏️ Updated nickname for **${user.tag}** to **${nick || 'default'}**.`);
    }

    // /role
    if (cmd === 'role') {
      const action = interaction.options.getString('action');
      const user = interaction.options.getUser('user');
      const role = interaction.options.getRole('role');
      const member = await interaction.guild.members.fetch(user.id).catch(() => null);
      if (!member) return interaction.reply({ content: '❌ Member not found.', ephemeral: true });
      if (action === 'add') {
        await member.roles.add(role);
        return interaction.reply(`✅ Added ${role} to **${user.tag}**.`);
      } else {
        await member.roles.remove(role);
        return interaction.reply(`✅ Removed ${role} from **${user.tag}**.`);
      }
    }

    // /help
    if (cmd === 'help') {
      const embed = new EmbedBuilder()
        .setTitle('🤖 Ape Lounge Commands')
        .setColor(0x5865F2)
        .addFields(
          { name: '⚙️ Systems & Setup', value: '`/dashboard`, `/reaction-roles`, `/edit-reaction-roles`, `/apply`' },
          { name: '🛡️ Moderation', value: '`/ban`, `/kick`, `/timeout`, `/untimeout`, `/warn`, `/warnings`, `/clearwarns`, `/purge`, `/slowmode`, `/lock`, `/unlock`, `/nick`, `/role`' },
          { name: '🧰 Utility', value: '`/help`, `/ping`, `/serverinfo`, `/userinfo`, `/botinfo`, `/avatar`, `/poll`, `/announce`, `/say`, `/remind`, `/math`, `/snipe`' },
          { name: '🎭 Fun & Talk', value: '`/talk`, `/8ball`, `/coinflip`, `/roll`' }
        );
      return interaction.reply({ embeds: [embed] });
    }

    // /ping
    if (cmd === 'ping') {
      return interaction.reply(`🏓 Pong! WebSocket latency: **${client.ws.ping}ms**`);
    }

    // /serverinfo
    if (cmd === 'serverinfo') {
      const g = interaction.guild;
      const embed = new EmbedBuilder()
        .setTitle(g.name)
        .setThumbnail(g.iconURL())
        .setColor(0x5865F2)
        .addFields(
          { name: 'Owner', value: `<@${g.ownerId}>`, inline: true },
          { name: 'Members', value: `${g.memberCount}`, inline: true },
          { name: 'Channels', value: `${g.channels.cache.size}`, inline: true },
          { name: 'Roles', value: `${g.roles.cache.size}`, inline: true }
        );
      return interaction.reply({ embeds: [embed] });
    }

    // /botinfo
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

    // /userinfo
    if (cmd === 'userinfo') {
      const user = interaction.options.getUser('user') || interaction.user;
      const member = await interaction.guild.members.fetch(user.id).catch(() => null);
      const embed = new EmbedBuilder()
        .setTitle(user.tag)
        .setThumbnail(user.displayAvatarURL())
        .setColor(0x5865F2)
        .addFields(
          { name: 'ID', value: user.id, inline: true },
          { name: 'Account Created', value: `<t:${Math.floor(user.createdTimestamp / 1000)}:R>`, inline: true },
          { name: 'Joined Server', value: member ? `<t:${Math.floor(member.joinedTimestamp / 1000)}:R>` : 'N/A', inline: true }
        );
      return interaction.reply({ embeds: [embed] });
    }

    // /avatar
    if (cmd === 'avatar') {
      const user = interaction.options.getUser('user') || interaction.user;
      return interaction.reply({
        embeds: [new EmbedBuilder().setTitle(`${user.tag}'s Avatar`).setImage(user.displayAvatarURL({ size: 1024 })).setColor(0x5865F2)]
      });
    }

    // /poll
    if (cmd === 'poll') {
      const q = interaction.options.getString('question');
      const msg = await interaction.reply({
        embeds: [new EmbedBuilder().setTitle('📊 Poll').setDescription(q).setColor(0xFEE75C).setFooter({ text: `Started by ${interaction.user.tag}` })],
        fetchReply: true
      });
      await msg.react('👍');
      await msg.react('👎');
      return;
    }

    // /announce
    if (cmd === 'announce') {
      const title = interaction.options.getString('title');
      const body = interaction.options.getString('message');
      await interaction.channel.send({
        embeds: [new EmbedBuilder().setTitle(`📢 ${title}`).setDescription(body).setColor(0x5865F2).setTimestamp()]
      });
      return interaction.reply({ content: '✅ Announcement posted!', ephemeral: true });
    }

    // /say
    if (cmd === 'say') {
      const text = interaction.options.getString('text');
      await interaction.channel.send(text);
      return interaction.reply({ content: '✅ Sent!', ephemeral: true });
    }

    // /remind
    if (cmd === 'remind') {
      const mins = Math.min(1440, Math.max(1, interaction.options.getInteger('minutes')));
      const note = interaction.options.getString('note');
      setTimeout(() => {
        interaction.channel.send(`⏰ ${interaction.user}, reminder: **${note}**`).catch(() => {});
      }, mins * 60 * 1000);
      return interaction.reply(`⏰ I will remind you in **${mins} minute(s)**: *${note}*`);
    }

    // /math
    if (cmd === 'math') {
      const expr = interaction.options.getString('expression');
      if (!/^[0-9+\-*/().\s%]+$/.test(expr)) {
        return interaction.reply({ content: '❌ Invalid characters. Only numbers and `+ - * / ( ) %` are allowed.', ephemeral: true });
      }
      try {
        const result = Function(`"use strict"; return (${expr})`)();
        return interaction.reply(`🧮 \`${expr}\` = **${result}**`);
      } catch {
        return interaction.reply({ content: '❌ Could not evaluate that math expression.', ephemeral: true });
      }
    }

    // /snipe
    if (cmd === 'snipe') {
      const sniped = snipedMessages.get(interaction.channel.id);
      if (!sniped) return interaction.reply({ content: '🕵️ Nothing to snipe in this channel!', ephemeral: true });
      return interaction.reply({
        embeds: [new EmbedBuilder()
          .setAuthor({ name: sniped.author, iconURL: sniped.avatar })
          .setDescription(sniped.content)
          .setColor(0xED4245)
          .setTimestamp(sniped.time)]
      });
    }

    // /talk (Jokes, Fun Facts & Chat)
    if (cmd === 'talk') {
      const mode = interaction.options.getString('mode') || 'joke';
      const prompt = interaction.options.getString('prompt');

      const jokes = [
        "Why do programmers prefer dark mode? Because light attracts bugs!",
        "Why did the Discord bot go to therapy? It had too many unresolved promises!",
        "What do you call a fake noodle? An impasta!",
        "Why don't scientists trust atoms? Because they make up everything!",
        "I told my computer I needed a break, and now it won't stop sending me Kit-Kat ads.",
        "Why was the math book sad? Because it had too many problems."
      ];

      const facts = [
        "Octopuses have three hearts and blue blood.",
        "Honey never spoils—archaeologists have found 3,000-year-old honey in Egyptian tombs that is still edible.",
        "A day on Venus is longer than a year on Venus.",
        "Bananas are berries, while strawberries are not!"
      ];

      const chatReplies = [
        "Hey! Ape Lounge systems are running at 100% power. Need help with anything?",
        "I'm always awake watching the chat so you don't have to!",
        "Pro tip: Use `/dashboard` if you ever want to tweak my settings!"
      ];

      if (prompt) {
        return interaction.reply(`💬 **You:** "${prompt}"\n🤖 **Ape Lounge:** Sounds awesome! Also, here's a quick joke: *${jokes[Math.floor(Math.random() * jokes.length)]}*`);
      }

      if (mode === 'fact') {
        return interaction.reply(`🧠 **Fun Fact:** ${facts[Math.floor(Math.random() * facts.length)]}`);
      } else if (mode === 'chat') {
        return interaction.reply(`🤖 ${chatReplies[Math.floor(Math.random() * chatReplies.length)]}`);
      } else {
        return interaction.reply(`😂 **Joke:** ${jokes[Math.floor(Math.random() * jokes.length)]}`);
      }
    }

    // /8ball
    if (cmd === '8ball') {
      const question = interaction.options.getString('question');
      const answers = ['Yes, definitely!', 'Without a doubt.', 'Ask again later.', 'Better not tell you now.', 'My sources say no.', 'Very doubtful.'];
      return interaction.reply(`🎱 **Question:** ${question}\n**Answer:** ${answers[Math.floor(Math.random() * answers.length)]}`);
    }

    // /coinflip
    if (cmd === 'coinflip') {
      return interaction.reply(`🪙 The coin landed on **${Math.random() < 0.5 ? 'Heads' : 'Tails'}**!`);
    }

    // /roll
    if (cmd === 'roll') {
      const sides = Math.max(2, interaction.options.getInteger('sides') || 6);
      const val = Math.floor(Math.random() * sides) + 1;
      return interaction.reply(`🎲 You rolled a **${val}** (1-${sides})!`);
    }
  }

  // Buttons for Application Review
  if (interaction.isButton()) {
    const id = interaction.customId;
    if (id.startsWith('app_accept_') || id.startsWith('app_reject_')) {
      if (!interaction.member.permissions.has(PermissionFlagsBits.ManageGuild)) {
        return interaction.reply({ content: '❌ Only administrators can review applications.', ephemeral: true });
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

  // Select Menu for /apply
  if (interaction.isStringSelectMenu() && interaction.customId === 'apply_select_role') {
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

  // Modals (Create Reaction Roles, Edit Reaction Roles, Submit Application)
  if (interaction.isModalSubmit()) {
    if (interaction.customId === 'rr_create_modal' || interaction.customId.startsWith('rr_edit_modal_')) {
      const isEdit = interaction.customId.startsWith('rr_edit_modal_');
      const targetMsgId = isEdit ? interaction.customId.replace('rr_edit_modal_', '') : null;

      const title = interaction.fields.getTextInputValue('rr_title');
      const desc = interaction.fields.getTextInputValue('rr_desc');
      const pairsRaw = interaction.fields.getTextInputValue('rr_pairs').split('\n');

      const roleMappings = {};
      const lines = [];

      for (const line of pairsRaw) {
        if (!line.includes('=')) continue;
        const [emojiPart, rolePart] = line.split('=').map(s => s.trim());
        const clean = rolePart.replace(/^@/, '').replace(/[<@&>]/g, '');
        const role = interaction.guild.roles.cache.get(clean) || interaction.guild.roles.cache.find(r => r.name.toLowerCase() === clean.toLowerCase());
        if (role && emojiPart) {
          roleMappings[emojiPart] = role.id;
          lines.push(`${emojiPart} -> ${role}`);
        }
      }

      if (Object.keys(roleMappings).length === 0) {
        return interaction.reply({ content: '❌ No valid roles found. Use `Emoji = @RoleName` or `Emoji = RoleID`.', ephemeral: true });
      }

      const embed = new EmbedBuilder().setTitle(title).setDescription(`${desc}\n\n${lines.join('\n')}`).setColor(0x5865F2);

      if (isEdit) {
        const targetMsg = await interaction.channel.messages.fetch(targetMsgId).catch(() => null);
        if (!targetMsg) return interaction.reply({ content: '❌ Run this command in the same channel as that reaction role message.', ephemeral: true });
        await targetMsg.edit({ embeds: [embed] });
        cfg.reactionRoles[targetMsgId] = roleMappings;
        saveDB(db);
        for (const e of Object.keys(roleMappings)) await targetMsg.react(e).catch(() => {});
        return interaction.reply({ content: '✅ Reaction role panel updated!', ephemeral: true });
      } else {
        const sentMsg = await interaction.channel.send({ embeds: [embed] });
        cfg.reactionRoles[sentMsg.id] = roleMappings;
        saveDB(db);
        for (const e of Object.keys(roleMappings)) await sentMsg.react(e).catch(() => {});
        return interaction.reply({ content: `✅ Reaction role panel created! (Message ID: \`${sentMsg.id}\`)`, ephemeral: true });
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
  if (reaction.partial) await reaction.fetch().catch(() => {});

  const db = loadDB();
  const cfg = getGuildConfig(db, reaction.message.guild.id);
  const msgRoles = cfg.reactionRoles[reaction.message.id];
  if (!msgRoles) return;

  const emojiKey = reaction.emoji.id ? reaction.emoji.toString() : reaction.emoji.name;
  const roleId = msgRoles[emojiKey] || msgRoles[reaction.emoji.name];
  if (!roleId) return;

  const member = await reaction.message.guild.members.fetch(user.id).catch(() => null);
  if (!member) return;

  if (add) await member.roles.add(roleId).catch(() => {});
  else await member.roles.remove(roleId).catch(() => {});
}

client.on('messageReactionAdd', (r, u) => handleReaction(r, u, true));
client.on('messageReactionRemove', (r, u) => handleReaction(r, u, false));

client.login(TOKEN);
