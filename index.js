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

// === VARIABLES DE ENTORNO (RAILWAY) ===
const TOKEN = process.env.TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const GUILD_ID = process.env.GUILD_ID || '';
const OWNER_ID = process.env.OWNER_ID || '';

if (!TOKEN || !CLIENT_ID) {
    console.error('Faltan TOKEN o CLIENT_ID en las variables de Railway.');
    process.exit(1);
}

// === BASE DE DATOS LOCAL (JSON) ===
const DB_FILE = './database.json';
let db = {
    balances: {},     // { userId: cantidad }
    warns: {},        // { userId: cantidad }
    linkPerms: [],    // [userId, ...]
    commandPerms: {}  // { userId: ['comando1', 'comando2'] }
};

if (fs.existsSync(DB_FILE)) {
    try {
        db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    } catch (err) {
        console.error('Error leyendo database.json, usando base limpia:', err.message);
    }
}

function saveDB() {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function getBalance(userId) {
    if (typeof db.balances[userId] !== 'number') {
        db.balances[userId] = 1000; // Saldo inicial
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

// === DEFINICIÓN DE COMANDOS SLASH ===
const commands = [
    // Economía y Administración
    new SlashCommandBuilder()
        .setName('coins')
        .setDescription('Solo dueno: Anade o quita monedas')
        .addUserOption(o => o.setName('usuario').setDescription('Usuario').setRequired(true))
        .addIntegerOption(o => o.setName('cantidad').setDescription('Cantidad').setRequired(true)),
    new SlashCommandBuilder()
        .setName('transfer')
        .setDescription('Regala dinero a otro usuario')
        .addUserOption(o => o.setName('usuario').setDescription('Usuario').setRequired(true))
        .addIntegerOption(o => o.setName('cantidad').setDescription('Cantidad').setRequired(true)),
    new SlashCommandBuilder()
        .setName('balance')
        .setDescription('Mira tu dinero o el de alguien')
        .addUserOption(o => o.setName('usuario').setDescription('Usuario')),
    new SlashCommandBuilder()
        .setName('give-link-perms')
        .setDescription('Permite enviar links https://')
        .addUserOption(o => o.setName('usuario').setDescription('Usuario').setRequired(true)),
    new SlashCommandBuilder()
        .setName('give-command-perms')
        .setDescription('Da permiso para usar un comando')
        .addUserOption(o => o.setName('usuario').setDescription('Usuario').setRequired(true))
        .addStringOption(o => o.setName('comando').setDescription('Nombre del comando').setRequired(true)),
    new SlashCommandBuilder()
        .setName('warn')
        .setDescription('Da 1 strike a un usuario (3 = Ban)')
        .addUserOption(o => o.setName('usuario').setDescription('Usuario').setRequired(true))
        .addStringOption(o => o.setName('razon').setDescription('Razon del strike')),

    // 10 Comandos de Gambling
    new SlashCommandBuilder()
        .setName('coinflip')
        .setDescription('Cara o cruz (2x)')
        .addIntegerOption(o => o.setName('apuesta').setDescription('Cantidad').setRequired(true))
        .addStringOption(o => o.setName('lado').setDescription('cara o cruz').setRequired(true)
            .addChoices({ name: 'Cara', value: 'cara' }, { name: 'Cruz', value: 'cruz' })),
    new SlashCommandBuilder()
        .setName('dice')
        .setDescription('Tira el dado, >4 ganas (2x)')
        .addIntegerOption(o => o.setName('apuesta').setDescription('Cantidad').setRequired(true)),
    new SlashCommandBuilder()
        .setName('slots')
        .setDescription('Tragamonedas Ape Lounge')
        .addIntegerOption(o => o.setName('apuesta').setDescription('Cantidad').setRequired(true)),
    new SlashCommandBuilder()
        .setName('roulette')
        .setDescription('Ruleta rojo/negro/verde')
        .addIntegerOption(o => o.setName('apuesta').setDescription('Cantidad').setRequired(true))
        .addStringOption(o => o.setName('color').setDescription('Color').setRequired(true)
            .addChoices({ name: 'Rojo', value: 'rojo' }, { name: 'Negro', value: 'negro' }, { name: 'Verde', value: 'verde' })),
    new SlashCommandBuilder()
        .setName('blackjack')
        .setDescription('Blackjack vs la casa')
        .addIntegerOption(o => o.setName('apuesta').setDescription('Cantidad').setRequired(true)),
    new SlashCommandBuilder()
        .setName('highlow')
        .setDescription('Mayor o menor a 50')
        .addIntegerOption(o => o.setName('apuesta').setDescription('Cantidad').setRequired(true))
        .addStringOption(o => o.setName('eleccion').setDescription('Eleccion').setRequired(true)
            .addChoices({ name: 'Mayor', value: 'mayor' }, { name: 'Menor', value: 'menor' })),
    new SlashCommandBuilder()
        .setName('crash')
        .setDescription('Retirate antes del crash')
        .addIntegerOption(o => o.setName('apuesta').setDescription('Cantidad').setRequired(true))
        .addNumberOption(o => o.setName('multiplicador').setDescription('Ej: 1.5').setRequired(true)),
    new SlashCommandBuilder()
        .setName('scratch')
        .setDescription('Rasca y gana')
        .addIntegerOption(o => o.setName('apuesta').setDescription('Cantidad').setRequired(true)),
    new SlashCommandBuilder()
        .setName('horserace')
        .setDescription('Carrera de caballos')
        .addIntegerOption(o => o.setName('apuesta').setDescription('Cantidad').setRequired(true))
        .addIntegerOption(o => o.setName('caballo').setDescription('1 a 4').setRequired(true).setMinValue(1).setMaxValue(4)),
    new SlashCommandBuilder()
        .setName('wheel')
        .setDescription('Ruleta de multiplicadores')
        .addIntegerOption(o => o.setName('apuesta').setDescription('Cantidad').setRequired(true)),
].map(c => c.toJSON());

// === CLIENTE DE DISCORD ===
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent
    ]
});

client.once('clientReady', async () => {
    console.log(`Conectado como ${client.user.tag}`);
    try {
        const rest = new REST({ version: '10' }).setToken(TOKEN);
        if (GUILD_ID) {
            await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commands });
            console.log('Comandos registrados en el servidor.');
        } else {
            await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands });
            console.log('Comandos registrados globalmente.');
        }
    } catch (e) {
        console.error('Error registrando comandos:', e.message);
    }
});

// === SISTEMA DE STRIKES Y BANEO ===
async function applyWarn(channel, targetMember, reason) {
    const userId = targetMember.id;
    db.warns[userId] = (db.warns[userId] || 0) + 1;
    saveDB();
    const count = db.warns[userId];

    const embed = new EmbedBuilder()
        .setTitle('Advertencia Publica - Ape Lounge')
        .setColor(count >= 3 ? 0xFF0000 : 0xFFA500)
        .setDescription(`Usuario: ${targetMember}\nRazon: ${reason}\nStrikes: ${count}/3`);

    await channel.send({ embeds: [embed] });

    if (count >= 3) {
        if (targetMember.bannable) {
            await targetMember.ban({ reason: '3 strikes automaticos.' });
            await channel.send(`${targetMember.user.tag} baneado por 3 strikes.`);
        } else {
            await channel.send(`Sin permisos para banear a ${targetMember}.`);
        }
        db.warns[userId] = 0;
        saveDB();
    }
}

// === REVISIÓN DE MENSAJES CADA 2 SEGUNDOS ===
const messageQueue = [];
client.on('messageCreate', (message) => {
    if (message.author.bot || !message.guild) return;
    messageQueue.push(message);
});

setInterval(async () => {
    if (!messageQueue.length) return;
    const batch = messageQueue.splice(0, messageQueue.length);

    for (const msg of batch) {
        if (!msg.content.includes('https:/')) continue;
        const member = msg.member;
        if (!member) continue;

        const isMod = member.permissions.has(PermissionsBitField.Flags.ManageRoles) ||
                      member.permissions.has(PermissionsBitField.Flags.Administrator);

        if (!isMod && !db.linkPerms.includes(member.id)) {
            try {
                await msg.delete();
                await applyWarn(msg.channel, member, 'Link https:/ sin permiso.');
            } catch (e) {
                console.error('Anti-link error:', e.message);
            }
        }
    }
}, 2000);

// === MANEJO DE COMANDOS ===
client.on('interactionCreate', async (interaction) => {
    if (!interaction.isChatInputCommand()) return;
    const { commandName, options, user, member, channel } = interaction;
    const eph = { flags: MessageFlags.Ephemeral };

    try {
        if (commandName === 'coins') {
            if (!OWNER_ID || user.id !== OWNER_ID) {
                return interaction.reply({ content: 'Solo el dueno (configura OWNER_ID en Railway).', ...eph });
            }
            const target = options.getUser('usuario');
            const amount = options.getInteger('cantidad');
            addBalance(target.id, amount);
            return interaction.reply(`Saldo de ${target}: **${getBalance(target.id)}**.`);
        }

        if (commandName === 'transfer') {
            const target = options.getUser('usuario');
            const amount = options.getInteger('cantidad');
            if (amount <= 0 || getBalance(user.id) < amount) {
                return interaction.reply({ content: 'Monto invalido o sin saldo.', ...eph });
            }
            addBalance(user.id, -amount);
            addBalance(target.id, amount);
            return interaction.reply(`${user} envio **${amount}** a ${target}.`);
        }

        if (commandName === 'balance') {
            const target = options.getUser('usuario') || user;
            return interaction.reply(`Saldo de ${target}: **${getBalance(target.id)}**.`);
        }

        if (commandName === 'give-link-perms') {
            if (!hasCmdPerm(user.id, 'give-link-perms', member)) {
                return interaction.reply({ content: 'Sin permiso.', ...eph });
            }
            const target = options.getUser('usuario');
            if (!db.linkPerms.includes(target.id)) {
                db.linkPerms.push(target.id);
                saveDB();
            }
            return interaction.reply(`${target} ya puede enviar links.`);
        }

        if (commandName === 'give-command-perms') {
            const isAdmin = (OWNER_ID && user.id === OWNER_ID) ||
                            member?.permissions.has(PermissionsBitField.Flags.Administrator);
            if (!isAdmin) {
                return interaction.reply({ content: 'Solo admin o dueno.', ...eph });
            }
            const target = options.getUser('usuario');
            const cmd = options.getString('comando').toLowerCase();
            if (!db.commandPerms[target.id]) db.commandPerms[target.id] = [];
            if (!db.commandPerms[target.id].includes(cmd)) {
                db.commandPerms[target.id].push(cmd);
                saveDB();
            }
            return interaction.reply(`${target} ahora puede usar /${cmd}.`);
        }

        if (commandName === 'warn') {
            if (!hasCmdPerm(user.id, 'warn', member)) {
                return interaction.reply({ content: 'Sin permiso.', ...eph });
            }
            const targetMember = options.getMember('usuario');
            if (!targetMember) {
                return interaction.reply({ content: 'Usuario no encontrado.', ...eph });
            }
            const reason = options.getString('razon') || 'Sin razon.';
            await interaction.reply({ content: 'Strike aplicado.', ...eph });
            return applyWarn(channel, targetMember, reason);
        }

        const gambling = [
            'coinflip', 'dice', 'slots', 'roulette', 'blackjack',
            'highlow', 'crash', 'scratch', 'horserace', 'wheel'
        ];

        if (gambling.includes(commandName)) {
            const bet = options.getInteger('apuesta');
            if (bet <= 0 || getBalance(user.id) < bet) {
                return interaction.reply({ content: 'Apuesta invalida o sin saldo.', ...eph });
            }

            let delta = 0;
            let text = '';

            if (commandName === 'coinflip') {
                const r = Math.random() < 0.5 ? 'cara' : 'cruz';
                delta = options.getString('lado') === r ? bet : -bet;
                text = `Salio **${r}**.`;
            } else if (commandName === 'dice') {
                const r = Math.floor(Math.random() * 6) + 1;
                delta = r >= 5 ? bet : -bet;
                text = `Dado: **${r}**.`;
            } else if (commandName === 'slots') {
                const em = ['🦍', '🍌', '💎', '🍒'];
                const s = [0, 1, 2].map(() => em[Math.floor(Math.random() * em.length)]);
                delta = (s[0] === s[1] && s[1] === s[2]) ? bet * 4 : (s[0] === s[1] || s[1] === s[2] || s[0] === s[2]) ? bet : -bet;
                text = `[ ${s.join(' | ')} ]`;
            } else if (commandName === 'roulette') {
                const n = Math.floor(Math.random() * 37);
                const c = n === 0 ? 'verde' : (n % 2 === 0 ? 'rojo' : 'negro');
                delta = options.getString('color') === c ? (c === 'verde' ? bet * 13 : bet) : -bet;
                text = `${n} (${c}).`;
            } else if (commandName === 'blackjack') {
                const p = Math.floor(Math.random() * 10) + 12;
                const d = Math.floor(Math.random() * 10) + 12;
                delta = (p <= 21 && (d > 21 || p > d)) ? bet : (p === d ? 0 : -bet);
                text = `Tu ${p} vs Casa ${d}.`;
            } else if (commandName === 'highlow') {
                const n = Math.floor(Math.random() * 100) + 1;
                const ok = (options.getString('eleccion') === 'mayor' && n > 50) || (options.getString('eleccion') === 'menor' && n <= 50);
                delta = ok ? bet : -bet;
                text = `Numero: **${n}**.`;
            } else if (commandName === 'crash') {
                const t = options.getNumber('multiplicador');
                const cp = +(1 + Math.random() * 4).toFixed(2);
                delta = t <= cp ? Math.floor(bet * (t - 1)) : -bet;
                text = `Crash en **${cp}x**.`;
            } else if (commandName === 'scratch') {
                const r = Math.random();
                delta = r > 0.85 ? bet * 2 : r > 0.5 ? Math.floor(bet * 0.5) : -bet;
                text = 'Rasca listo.';
            } else if (commandName === 'horserace') {
                const w = Math.floor(Math.random() * 4) + 1;
                delta = options.getInteger('caballo') === w ? bet * 3 : -bet;
                text = `Gano el #${w}.`;
            } else if (commandName === 'wheel') {
                const m = [0, 0, 0.5, 1, 1.5, 2, 3][Math.floor(Math.random() * 7)];
                delta = Math.floor(bet * m) - bet;
                text = `Ruleta: **${m}x**.`;
            }

            addBalance(user.id, delta);
            return interaction.reply(`${text} Cambio: **${delta >= 0 ? '+' : ''}${delta}** (Saldo: **${getBalance(user.id)}**)`);
        }
    } catch (err) {
        console.error('Interaction error:', err);
    }
});

client.on('error', (e) => console.error('Client error:', e.message));
process.on('unhandledRejection', (e) => console.error('Unhandled:', e));

client.login(TOKEN);
