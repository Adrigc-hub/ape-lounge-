const {
    Client,
    GatewayIntentBits,
    SlashCommandBuilder,
    REST,
    Routes,
    PermissionsBitField,
    EmbedBuilder,
    MessageFlags
} = require('discord.js');
const fs = require('fs');

const TOKEN = process.env.TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const GUILD_ID = process.env.GUILD_ID || '';
const OWNER_ID = process.env.OWNER_ID || '';

if (!TOKEN || !CLIENT_ID) {
    console.error('Missing TOKEN or CLIENT_ID in Railway environment variables.');
    process.exit(1);
}

const DB_FILE = './database.json';
let db = {
    balances: {},
    warns: {},
    linkPerms: [],
    commandPerms: {},
    banAnnouncement: {},
    bannedUsers: [] // [{ id, username, reason }]
};

if (fs.existsSync(DB_FILE)) {
    try {
        const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
        db = { ...db, ...parsed };
        if (!Array.isArray(db.bannedUsers)) db.bannedUsers = [];
    } catch (err) {
        console.error('Failed to read database.json, using a fresh database:', err.message);
    }
}

function saveDB() {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function getBalance(userId) {
    if (typeof db.balances[userId] !== 'number') {
        db.balances[userId] = 1000;
    }
    return db.balances[userId];
}

function addBalance(userId, amount) {
    db.balances[userId] = getBalance(userId) + amount;
    saveDB();
}

function hasCmdPerm(userId, cmdName, member) {
    if (!member) return false;
    if (OWNER_ID && userId === OWNER_ID) return true;
    if (member.permissions.has(PermissionsBitField.Flags.Administrator)) return true;
    return Array.isArray(db.commandPerms[userId]) && db.commandPerms[userId].includes(cmdName);
}

function isBannedUser(user) {
    const uname = user.username.toLowerCase();
    return db.bannedUsers.find(
        b => b.id === user.id || b.username.toLowerCase() === uname
    );
}

function addBannedUser(user, reason) {
    if (!isBannedUser(user)) {
        db.bannedUsers.push({
            id: user.id,
            username: user.username,
            reason: reason || 'Reached 3 automatic strikes.'
        });
        saveDB();
    }
}

const commands = [
    new SlashCommandBuilder()
        .setName('coins')
        .setDescription('Owner only: Add or remove gambling coins')
        .addUserOption(o => o.setName('user').setDescription('Target user').setRequired(true))
        .addIntegerOption(o => o.setName('amount').setDescription('Amount to add or subtract').setRequired(true)),
    new SlashCommandBuilder()
        .setName('transfer')
        .setDescription('Send coins to another user')
        .addUserOption(o => o.setName('user').setDescription('Recipient user').setRequired(true))
        .addIntegerOption(o => o.setName('amount').setDescription('Amount to send').setRequired(true)),
    new SlashCommandBuilder()
        .setName('balance')
        .setDescription('Check your balance or another user’s balance')
        .addUserOption(o => o.setName('user').setDescription('Target user')),
    new SlashCommandBuilder()
        .setName('give-link-perms')
        .setDescription('Allow a user to post blocked links')
        .addUserOption(o => o.setName('user').setDescription('Target user').setRequired(true)),
    new SlashCommandBuilder()
        .setName('give-command-perms')
        .setDescription('Grant a user permission to use a specific command')
        .addUserOption(o => o.setName('user').setDescription('Target user').setRequired(true))
        .addStringOption(o => o.setName('command').setDescription('Command name').setRequired(true)),
    new SlashCommandBuilder()
        .setName('warn')
        .setDescription('Issue 1 public strike to a user (3 strikes = Kick + Blacklist)')
        .addUserOption(o => o.setName('user').setDescription('Target user').setRequired(true))
        .addStringOption(o => o.setName('reason').setDescription('Reason for the strike')),
    new SlashCommandBuilder()
        .setName('ban-announcement-edit')
        .setDescription('Set the channel for automatic ban announcements')
        .addChannelOption(o =>
            o.setName('channel')
                .setDescription('Channel where ban announcements will be sent')
                .setRequired(true)
        ),
    new SlashCommandBuilder()
        .setName('coinflip')
        .setDescription('Heads or tails (2x)')
        .addIntegerOption(o => o.setName('bet').setDescription('Bet amount').setRequired(true))
        .addStringOption(o => o.setName('side').setDescription('Heads or tails').setRequired(true)
            .addChoices({ name: 'Heads', value: 'heads' }, { name: 'Tails', value: 'tails' })),
    new SlashCommandBuilder()
        .setName('dice')
        .setDescription('Roll the dice, >4 wins (2x)')
        .addIntegerOption(o => o.setName('bet').setDescription('Bet amount').setRequired(true)),
    new SlashCommandBuilder()
        .setName('slots')
        .setDescription('Ape Lounge slot machine')
        .addIntegerOption(o => o.setName('bet').setDescription('Bet amount').setRequired(true)),
    new SlashCommandBuilder()
        .setName('roulette')
        .setDescription('Roulette: red, black, or green')
        .addIntegerOption(o => o.setName('bet').setDescription('Bet amount').setRequired(true))
        .addStringOption(o => o.setName('color').setDescription('Color').setRequired(true)
            .addChoices({ name: 'Red', value: 'red' }, { name: 'Black', value: 'black' }, { name: 'Green', value: 'green' })),
    new SlashCommandBuilder()
        .setName('blackjack')
        .setDescription('Simplified blackjack vs the house')
        .addIntegerOption(o => o.setName('bet').setDescription('Bet amount').setRequired(true)),
    new SlashCommandBuilder()
        .setName('highlow')
        .setDescription('Will the number (1-100) be higher or lower than 50?')
        .addIntegerOption(o => o.setName('bet').setDescription('Bet amount').setRequired(true))
        .addStringOption(o => o.setName('choice').setDescription('Higher or lower').setRequired(true)
            .addChoices({ name: 'Higher', value: 'higher' }, { name: 'Lower', value: 'lower' })),
    new SlashCommandBuilder()
        .setName('crash')
        .setDescription('Cash out before the rocket crashes')
        .addIntegerOption(o => o.setName('bet').setDescription('Bet amount').setRequired(true))
        .addNumberOption(o => o.setName('multiplier').setDescription('Target multiplier, e.g. 1.5').setRequired(true)),
    new SlashCommandBuilder()
        .setName('scratch')
        .setDescription('Instant scratch-off ticket')
        .addIntegerOption(o => o.setName('bet').setDescription('Bet amount').setRequired(true)),
    new SlashCommandBuilder()
        .setName('horserace')
        .setDescription('Bet on a horse race')
        .addIntegerOption(o => o.setName('bet').setDescription('Bet amount').setRequired(true))
        .addIntegerOption(o => o.setName('horse').setDescription('Horse 1 to 4').setRequired(true).setMinValue(1).setMaxValue(4)),
    new SlashCommandBuilder()
        .setName('wheel')
        .setDescription('Spin the multiplier wheel')
        .addIntegerOption(o => o.setName('bet').setDescription('Bet amount').setRequired(true)),
].map(c => c.toJSON());

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent
    ]
});

client.once('clientReady', async () => {
    console.log(`Logged in as ${client.user.tag}`);
    try {
        const rest = new REST({ version: '10' }).setToken(TOKEN);
        if (GUILD_ID) {
            await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commands });
            console.log('Guild slash commands registered.');
        } else {
            await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands });
            console.log('Global slash commands registered.');
        }
    } catch (e) {
        console.error('Failed to register commands:', e.message);
    }
});

async function sendBanAnnouncement(guild, username, reason) {
    if (!db.banAnnouncement) db.banAnnouncement = {};
    const channelId = db.banAnnouncement[guild.id];
    if (!channelId) return;

    const announceChannel = guild.channels.cache.get(channelId) ||
        await guild.channels.fetch(channelId).catch(() => null);
    if (!announceChannel || !announceChannel.isTextBased()) return;

    const text = `user: ${username}\nStatus: banned\nReason: ${reason || 'No reason provided.'}\nTime: perm`;
    await announceChannel.send(text).catch(e => console.error('Ban announcement error:', e.message));
}

async function applyWarn(channel, targetMember, reason) {
    const userId = targetMember.id;
    db.warns[userId] = (db.warns[userId] || 0) + 1;
    saveDB();
    const count = db.warns[userId];

    const embed = new EmbedBuilder()
        .setTitle('Public Warning - Ape Lounge')
        .setColor(count >= 3 ? 0xFF0000 : 0xFFA500)
        .setDescription(`User: ${targetMember}\nReason: ${reason}\nStrikes: ${count}/3`);

    await channel.send({ embeds: [embed] });

    if (count >= 3) {
        const banReason = 'Reached 3 automatic strikes.';
        addBannedUser(targetMember.user, banReason);

        if (targetMember.kickable) {
            await targetMember.kick(banReason);
            await channel.send(`${targetMember.user.tag} has been kicked and permanently blacklisted for reaching 3 strikes.`);
            await sendBanAnnouncement(targetMember.guild, targetMember.user.username, banReason);
        } else {
            await channel.send(`Added ${targetMember.user.username} to the blacklist, but missing permissions to kick them.`);
        }
        db.warns[userId] = 0;
        saveDB();
    }
}

// Insta-kick on join if blacklisted
client.on('guildMemberAdd', async (member) => {
    const entry = isBannedUser(member.user);
    if (entry && member.kickable) {
        await member.kick(`Blacklisted user (${entry.reason})`).catch(() => {});
    }
});

// Check all cached members every 1 second for blacklisted users
setInterval(async () => {
    if (!db.bannedUsers.length) return;

    for (const guild of client.guilds.cache.values()) {
        for (const member of guild.members.cache.values()) {
            if (member.user.bot) continue;
            const entry = isBannedUser(member.user);
            if (entry && member.kickable) {
                await member.kick(`Blacklisted user (${entry.reason})`).catch(() => {});
            }
        }
    }
}, 1000);

const BLOCKED_DOMAINS = [
    'mediafire.com',
    'mega.nz',
    'mega.io',
    'anonfiles',
    'gofile.io',
    'zippyshare',
    'sendspace.com',
    '1fichier.com',
    'rapidgator.net',
    'ddownload.com'
];

const BLOCKED_EXTENSIONS = [
    '.apk', '.exe', '.msi', '.bat', '.cmd', '.scr', '.jar', '.zip', '.rar', '.7z', '.iso'
];

const SAFE_MEDIA_DOMAINS = [
    'tenor.com',
    'giphy.com',
    'media.discordapp.net',
    'cdn.discordapp.com',
    'images-ext-1.discordapp.net',
    'images-ext-2.discordapp.net'
];

function isRiskyLink(content) {
    const matches = content.match(/https?:\/\/[^\s<>]+/gi);
    if (!matches) return false;

    for (const rawUrl of matches) {
        let url;
        try {
            url = new URL(rawUrl);
        } catch {
            continue;
        }

        const host = url.hostname.toLowerCase();
        const path = url.pathname.toLowerCase();

        if (SAFE_MEDIA_DOMAINS.some(d => host === d || host.endsWith('.' + d))) {
            continue;
        }

        if (BLOCKED_DOMAINS.some(d => host === d || host.endsWith('.' + d))) {
            return true;
        }

        if (BLOCKED_EXTENSIONS.some(ext => path.endsWith(ext) || rawUrl.toLowerCase().includes(ext + '/'))) {
            return true;
        }
    }

    return false;
}

const messageQueue = [];
client.on('messageCreate', (message) => {
    if (message.author.bot || !message.guild) return;
    messageQueue.push(message);
});

setInterval(async () => {
    if (!messageQueue.length) return;
    const batch = messageQueue.splice(0, messageQueue.length);

    for (const msg of batch) {
        if (!isRiskyLink(msg.content)) continue;
        const member = msg.member;
        if (!member) continue;

        const isMod = member.permissions.has(PermissionsBitField.Flags.ManageRoles) ||
            member.permissions.has(PermissionsBitField.Flags.Administrator);

        if (!isMod && !db.linkPerms.includes(member.id)) {
            try {
                await msg.delete();
                await applyWarn(msg.channel, member, 'Blocked file/download link without permission.');
            } catch (e) {
                console.error('Anti-link error:', e.message);
            }
        }
    }
}, 2000);

client.on('interactionCreate', async (interaction) => {
    if (!interaction.isChatInputCommand()) return;
    const { commandName, options, user, member, channel } = interaction;
    const eph = { flags: MessageFlags.Ephemeral };

    try {
        if (commandName === 'coins') {
            if (!OWNER_ID || user.id !== OWNER_ID) {
                return interaction.reply({ content: 'Owner only (set OWNER_ID in Railway).', ...eph });
            }
            const target = options.getUser('user');
            const amount = options.getInteger('amount');
            addBalance(target.id, amount);
            return interaction.reply(`${target}’s balance is now **${getBalance(target.id)}**.`);
        }

        if (commandName === 'transfer') {
            const target = options.getUser('user');
            const amount = options.getInteger('amount');
            if (amount <= 0 || getBalance(user.id) < amount) {
                return interaction.reply({ content: 'Invalid amount or insufficient balance.', ...eph });
            }
            addBalance(user.id, -amount);
            addBalance(target.id, amount);
            return interaction.reply(`${user} sent **${amount}** coins to ${target}.`);
        }

        if (commandName === 'balance') {
            const target = options.getUser('user') || user;
            return interaction.reply(`${target}’s balance is **${getBalance(target.id)}** coins.`);
        }

        if (commandName === 'give-link-perms') {
            if (!hasCmdPerm(user.id, 'give-link-perms', member)) {
                return interaction.reply({ content: 'You do not have permission to use this command.', ...eph });
            }
            const target = options.getUser('user');
            if (!db.linkPerms.includes(target.id)) {
                db.linkPerms.push(target.id);
                saveDB();
            }
            return interaction.reply(`${target} can now post blocked links.`);
        }

        if (commandName === 'give-command-perms') {
            const isAdmin = (OWNER_ID && user.id === OWNER_ID) ||
                member?.permissions.has(PermissionsBitField.Flags.Administrator);
            if (!isAdmin) {
                return interaction.reply({ content: 'Admins or the bot owner only.', ...eph });
            }
            const target = options.getUser('user');
            const cmd = options.getString('command').toLowerCase();
            if (!db.commandPerms[target.id]) db.commandPerms[target.id] = [];
            if (!db.commandPerms[target.id].includes(cmd)) {
                db.commandPerms[target.id].push(cmd);
                saveDB();
            }
            return interaction.reply(`${target} can now use /${cmd}.`);
        }

        if (commandName === 'warn') {
            if (!hasCmdPerm(user.id, 'warn', member)) {
                return interaction.reply({ content: 'You do not have permission to use this command.', ...eph });
            }
            const targetMember = options.getMember('user');
            if (!targetMember) {
                return interaction.reply({ content: 'User not found in this server.', ...eph });
            }
            const reason = options.getString('reason') || 'No reason provided.';
            await interaction.reply({ content: 'Strike applied.', ...eph });
            return applyWarn(channel, targetMember, reason);
        }

        if (commandName === 'ban-announcement-edit') {
            if (!hasCmdPerm(user.id, 'ban-announcement-edit', member)) {
                return interaction.reply({ content: 'You do not have permission to use this command.', ...eph });
            }
            const targetChannel = options.getChannel('channel');
            if (!targetChannel.isTextBased()) {
                return interaction.reply({ content: 'Please select a text channel.', ...eph });
            }
            if (!db.banAnnouncement) db.banAnnouncement = {};
            db.banAnnouncement[interaction.guild.id] = targetChannel.id;
            saveDB();
            return interaction.reply(`Ban announcements will now be sent to ${targetChannel}.`);
        }

        const gambling = [
            'coinflip', 'dice', 'slots', 'roulette', 'blackjack',
            'highlow', 'crash', 'scratch', 'horserace', 'wheel'
        ];

        if (gambling.includes(commandName)) {
            const bet = options.getInteger('bet');
            if (bet <= 0 || getBalance(user.id) < bet) {
                return interaction.reply({ content: 'Invalid bet or insufficient balance.', ...eph });
            }

            let delta = 0;
            let text = '';

            if (commandName === 'coinflip') {
                const r = Math.random() < 0.5 ? 'heads' : 'tails';
                delta = options.getString('side') === r ? bet : -bet;
                text = `Landed on **${r}**.`;
            } else if (commandName === 'dice') {
                const r = Math.floor(Math.random() * 6) + 1;
                delta = r >= 5 ? bet : -bet;
                text = `Rolled **${r}**.`;
            } else if (commandName === 'slots') {
                const em = ['🦍', '🍌', '💎', '🍒'];
                const s = [0, 1, 2].map(() => em[Math.floor(Math.random() * em.length)]);
                delta = (s[0] === s[1] && s[1] === s[2]) ? bet * 4 : (s[0] === s[1] || s[1] === s[2] || s[0] === s[2]) ? bet : -bet;
                text = `[ ${s.join(' | ')} ]`;
            } else if (commandName === 'roulette') {
                const n = Math.floor(Math.random() * 37);
                const c = n === 0 ? 'green' : (n % 2 === 0 ? 'red' : 'black');
                delta = options.getString('color') === c ? (c === 'green' ? bet * 13 : bet) : -bet;
                text = `${n} (${c}).`;
            } else if (commandName === 'blackjack') {
                const p = Math.floor(Math.random() * 10) + 12;
                const d = Math.floor(Math.random() * 10) + 12;
                delta = (p <= 21 && (d > 21 || p > d)) ? bet : (p === d ? 0 : -bet);
                text = `You ${p} vs House ${d}.`;
            } else if (commandName === 'highlow') {
                const n = Math.floor(Math.random() * 100) + 1;
                const ok = (options.getString('choice') === 'higher' && n > 50) || (options.getString('choice') === 'lower' && n <= 50);
                delta = ok ? bet : -bet;
                text = `Number: **${n}**.`;
            } else if (commandName === 'crash') {
                const t = options.getNumber('multiplier');
                const cp = +(1 + Math.random() * 4).toFixed(2);
                delta = t <= cp ? Math.floor(bet * (t - 1)) : -bet;
                text = `Crashed at **${cp}x**.`;
            } else if (commandName === 'scratch') {
                const r = Math.random();
                delta = r > 0.85 ? bet * 2 : r > 0.5 ? Math.floor(bet * 0.5) : -bet;
                text = 'Scratch card revealed.';
            } else if (commandName === 'horserace') {
                const w = Math.floor(Math.random() * 4) + 1;
                delta = options.getInteger('horse') === w ? bet * 3 : -bet;
                text = `Horse #${w} won.`;
            } else if (commandName === 'wheel') {
                const m = [0, 0, 0.5, 1, 1.5, 2, 3][Math.floor(Math.random() * 7)];
                delta = Math.floor(bet * m) - bet;
                text = `Wheel landed on **${m}x**.`;
            }

            addBalance(user.id, delta);
            return interaction.reply(`${text} Change: **${delta >= 0 ? '+' : ''}${delta}** (Balance: **${getBalance(user.id)}**)`);
        }
    } catch (err) {
        console.error('Interaction error:', err);
    }
});

client.on('error', (e) => console.error('Client error:', e.message));
process.on('unhandledRejection', (e) => console.error('Unhandled rejection:', e));

client.login(TOKEN);
