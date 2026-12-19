const {
    Client,
    GatewayIntentBits,
    SlashCommandBuilder,
    REST,
    Routes,
    PermissionsBitField,
    EmbedBuilder
} = require('discord.js');
const fs = require('fs');

// === CONFIGURACIÓN ===
const TOKEN = 'TU_TOKEN_AQUI';
const CLIENT_ID = 'TU_CLIENT_ID_AQUI';
const GUILD_ID = 'TU_GUILD_ID_AQUI'; // ID de tu servidor para que los comandos carguen rápido
const OWNER_ID = 'TU_USER_ID_AQUI';  // Tu ID de usuario (solo tú usas /coins)

// === BASE DE DATOS LOCAL (JSON) ===
const DB_FILE = './database.json';
let db = {
    balances: {},      // { userId: cantidad }
    warns: {},         // { userId: cantidad }
    linkPerms: [],     // [userId, ...]
    commandPerms: {}   // { userId: ['comando1', 'comando2'] }
};

if (fs.existsSync(DB_FILE)) {
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
}
function saveDB() {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}
function getBalance(userId) {
    if (!db.balances[userId]) db.balances[userId] = 1000; // Dinero inicial
    return db.balances[userId];
}
function addBalance(userId, amount) {
    db.balances[userId] = getBalance(userId) + amount;
    saveDB();
}
function hasCmdPerm(userId, cmdName, member) {
    if (userId === OWNER_ID || member.permissions.has(PermissionsBitField.Flags.Administrator)) return true;
    return db.commandPerms[userId]?.includes(cmdName) || false;
}

// === DEFINICIÓN DE COMANDOS SLASH ===
const commands = [
    // Economía y Administración
    new SlashCommandBuilder().setName('coins').setDescription('Solo dueño: Añade o quita monedas')
        .addUserOption(o => o.setName('usuario').setDescription('Usuario').setRequired(true))
        .addIntegerOption(o => o.setName('cantidad').setDescription('Cantidad').setRequired(true)),
    new SlashCommandBuilder().setName('transfer').setDescription('Regala dinero a otro usuario')
        .addUserOption(o => o.setName('usuario').setDescription('Usuario').setRequired(true))
        .addIntegerOption(o => o.setName('cantidad').setDescription('Cantidad').setRequired(true)),
    new SlashCommandBuilder().setName('balance').setDescription('Mira tu dinero o el de alguien')
        .addUserOption(o => o.setName('usuario').setDescription('Usuario')),
    new SlashCommandBuilder().setName('give-link-perms').setDescription('Permite enviar links https://')
        .addUserOption(o => o.setName('usuario').setDescription('Usuario').setRequired(true)),
    new SlashCommandBuilder().setName('give-command-perms').setDescription('Da permiso para usar un comando')
        .addUserOption(o => o.setName('usuario').setDescription('Usuario').setRequired(true))
        .addStringOption(o => o.setName('comando').setDescription('Nombre del comando').setRequired(true)),
    new SlashCommandBuilder().setName('warn').setDescription('Da 1 strike a un usuario (3 = Ban)')
        .addUserOption(o => o.setName('usuario').setDescription('Usuario').setRequired(true))
        .addStringOption(o => o.setName('razon').setDescription('Razón del strike')),

    // 10 Comandos de Gambling
    new SlashCommandBuilder().setName('coinflip').setDescription('Cara o cruz (2x)')
        .addIntegerOption(o => o.setName('apuesta').setDescription('Cantidad').setRequired(true))
        .addStringOption(o => o.setName('lado').setDescription('cara o cruz').setRequired(true).addChoices({ name: 'Cara', value: 'cara' }, { name: 'Cruz', value: 'cruz' })),
    new SlashCommandBuilder().setName('dice').setDescription('Tira el dado, si sacas más de 4 ganas (2x)')
        .addIntegerOption(o => o.setName('apuesta').setDescription('Cantidad').setRequired(true)),
    new SlashCommandBuilder().setName('slots').setDescription('Tragamonedas de Ape Lounge (hasta 5x)')
        .addIntegerOption(o => o.setName('apuesta').setDescription('Cantidad').setRequired(true)),
    new SlashCommandBuilder().setName('roulette').setDescription('Ruleta: rojo/negro (2x) o verde (14x)')
        .addIntegerOption(o => o.setName('apuesta').setDescription('Cantidad').setRequired(true))
        .addStringOption(o => o.setName('color').setDescription('Color').setRequired(true).addChoices({ name: 'Rojo', value: 'rojo' }, { name: 'Negro', value: 'negro' }, { name: 'Verde', value: 'verde' })),
    new SlashCommandBuilder().setName('blackjack').setDescription('Blackjack simplificado vs la casa (2x)')
        .addIntegerOption(o => o.setName('apuesta').setDescription('Cantidad').setRequired(true)),
    new SlashCommandBuilder().setName('highlow').setDescription('¿El número (1-100) será mayor o menor a 50? (2x)')
        .addIntegerOption(o => o.setName('apuesta').setDescription('Cantidad').setRequired(true))
        .addStringOption(o => o.setName('eleccion').setDescription('Elección').setRequired(true).addChoices({ name: 'Mayor (51-100)', value: 'mayor' }, { name: 'Menor (1-50)', value: 'menor' })),
    new SlashCommandBuilder().setName('crash').setDescription('Retírate antes de que el cohete explote')
        .addIntegerOption(o => o.setName('apuesta').setDescription('Cantidad').setRequired(true))
        .addNumberOption(o => o.setName('multiplicador').setDescription('Ej: 1.5, 2.0, 5.0').setRequired(true)),
    new SlashCommandBuilder().setName('scratch').setDescription('Rasca y gana instantáneo')
        .addIntegerOption(o => o.setName('apuesta').setDescription('Cantidad').setRequired(true)),
    new SlashCommandBuilder().setName('horserace').setDescription('Carrera de caballos (4x)')
        .addIntegerOption(o => o.setName('apuesta').setDescription('Cantidad').setRequired(true))
        .addIntegerOption(o => o.setName('caballo').setDescription('Elige un caballo del 1 al 4').setRequired(true).setMinValue(1).setMaxValue(4)),
    new SlashCommandBuilder().setName('wheel').setDescription('Gira la ruleta de multiplicadores')
        .addIntegerOption(o => o.setName('apuesta').setDescription('Cantidad').setRequired(true)),
].map(c => c.toJSON());

// === REGISTRAR COMANDOS ===
const rest = new REST({ version: '10' }).setToken(TOKEN);
(async () => {
    try {
        await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commands });
        console.log('Comandos de Ape Lounge registrados.');
    } catch (e) { console.error(e); }
})();

// === INICIAR CLIENTE ===
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent
    ]
});

client.once('ready', () => {
    console.log(`¡${client.user.tag} está en línea!`);
});

// === FUNCIÓN DE WARN Y BANEO ===
async function applyWarn(guild, channel, targetMember, reason) {
    const userId = targetMember.id;
    db.warns[userId] = (db.warns[userId] || 0) + 1;
    saveDB();
    const count = db.warns[userId];

    const embed = new EmbedBuilder()
        .setTitle('⚠️ Advertencia Pública - Ape Lounge')
        .setColor(count >= 3 ? 0xFF0000 : 0xFFA500)
        .setDescription(`**Usuario:** ${targetMember}\n**Razón:** ${reason}\n**Strikes:** ${count}/3`);

    await channel.send({ embeds: [embed] });

    if (count >= 3) {
        if (targetMember.bannable) {
            await targetMember.ban({ reason: 'Alcanzó 3 strikes automáticos.' });
            await channel.send(`🔨 **${targetMember.user.tag}** ha sido baneado por alcanzar 3 strikes.`);
        } else {
            await channel.send(`❌ No tengo permisos suficientes para banear a ${targetMember}.`);
        }
        db.warns[userId] = 0; // Reinicia strikes después del baneo
        saveDB();
    }
}

// === REVISIÓN AUTOMÁTICA DE LINKS (COLA CADA 2 SEGUNDOS) ===
const messageQueue = [];
client.on('messageCreate', (message) => {
    if (message.author.bot || !message.guild) return;
    messageQueue.push(message);
});

setInterval(async () => {
    if (messageQueue.length === 0) return;
    const toCheck = messageQueue.splice(0, messageQueue.length);

    for (const msg of toCheck) {
        if (!msg.content.includes('https:/')) continue;

        const member = msg.member;
        if (!member) continue;

        const isAdminOrMod = member.permissions.has(PermissionsBitField.Flags.ManageRoles) ||
                             member.permissions.has(PermissionsBitField.Flags.Administrator);
        const hasLinkPerm = db.linkPerms.includes(member.id);

        if (!isAdminOrMod && !hasLinkPerm) {
            try {
                await msg.delete();
                await applyWarn(msg.guild, msg.channel, member, 'Enviar un mensaje con link "https:/" sin permisos.');
            } catch (err) {
                console.error('Error al borrar/advertir:', err);
            }
        }
    }
}, 2000);

// === MANEJO DE COMANDOS SLASH ===
client.on('interactionCreate', async (interaction) => {
    if (!interaction.isChatInputCommand()) return;
    const { commandName, options, user, member, guild, channel } = interaction;

    // 1. /coins (Solo dueño)
    if (commandName === 'coins') {
        if (user.id !== OWNER_ID) return interaction.reply({ content: 'Solo el dueño del bot puede usar esto.', ephemeral: true });
        const target = options.getUser('usuario');
        const amount = options.getInteger('cantidad');
        addBalance(target.id, amount);
        return interaction.reply(`Se han añadido **${amount}** monedas a ${target}. Nuevo saldo: **${getBalance(target.id)}**.`);
    }

    // 2. /transfer
    if (commandName === 'transfer') {
        const target = options.getUser('usuario');
        const amount = options.getInteger('cantidad');
        if (amount <= 0) return interaction.reply({ content: 'La cantidad debe ser mayor a 0.', ephemeral: true });
        if (getBalance(user.id) < amount) return interaction.reply({ content: 'No tienes suficientes monedas.', ephemeral: true });

        addBalance(user.id, -amount);
        addBalance(target.id, amount);
        return interaction.reply(`💸 ${user} le transfirió **${amount}** monedas a ${target}.`);
    }

    // 3. /balance
    if (commandName === 'balance') {
        const target = options.getUser('usuario') || user;
        return interaction.reply(`💰 El saldo de ${target} es de **${getBalance(target.id)}** monedas.`);
    }

    // 4. /give-link-perms
    if (commandName === 'give-link-perms') {
        if (!hasCmdPerm(user.id, 'give-link-perms', member)) return interaction.reply({ content: 'No tienes permiso.', ephemeral: true });
        const target = options.getUser('usuario');
        if (!db.linkPerms.includes(target.id)) {
            db.linkPerms.push(target.id);
            saveDB();
        }
        return interaction.reply(`✅ ${target} ahora tiene permiso para enviar links.`);
    }

    // 5. /give-command-perms
    if (commandName === 'give-command-perms') {
        if (user.id !== OWNER_ID && !member.permissions.has(PermissionsBitField.Flags.Administrator)) {
            return interaction.reply({ content: 'Solo un administrador o el dueño puede dar permisos de comandos.', ephemeral: true });
        }
        const target = options.getUser('usuario');
        const cmd = options.getString('comando').toLowerCase();
        if (!db.commandPerms[target.id]) db.commandPerms[target.id] = [];
        if (!db.commandPerms[target.id].includes(cmd)) {
            db.commandPerms[target.id].push(cmd);
            saveDB();
        }
        return interaction.reply(`✅ ${target} ahora puede usar \`/${cmd}\`.`);
    }

    // 6. /warn
    if (commandName === 'warn') {
        if (!hasCmdPerm(user.id, 'warn', member)) return interaction.reply({ content: 'No tienes permiso.', ephemeral: true });
        const targetMember = options.getMember('usuario');
        const reason = options.getString('razon') || 'Sin razón especificada.';
        await interaction.reply({ content: 'Advertencia aplicada.', ephemeral: true });
        return applyWarn(guild, channel, targetMember, reason);
    }

    // === VALIDACIÓN PARA COMANDOS DE GAMBLING ===
    const gamblingCommands = ['coinflip', 'dice', 'slots', 'roulette', 'blackjack', 'highlow', 'crash', 'scratch', 'horserace', 'wheel'];
    if (gamblingCommands.includes(commandName)) {
        const bet = options.getInteger('apuesta');
        if (bet <= 0) return interaction.reply({ content: 'Apuesta inválida.', ephemeral: true });
        if (getBalance(user.id) < bet) return interaction.reply({ content: 'No tienes suficientes monedas.', ephemeral: true });

        let winAmount = 0;
        let resultMsg = '';

        if (commandName === 'coinflip') {
            const side = options.getString('lado');
            const flip = Math.random() < 0.5 ? 'cara' : 'cruz';
            if (side === flip) { winAmount = bet; resultMsg = `🪙 Salió **${flip}**. ¡Ganaste **${bet}**!`; }
            else { winAmount = -bet; resultMsg = `🪙 Salió **${flip}**. Perdiste **${bet}**.`; }
        }
        else if (commandName === 'dice') {
            const roll = Math.floor(Math.random() * 6) + 1;
            if (roll >= 5) { winAmount = bet; resultMsg = `🎲 Sacaste un **${roll}**. ¡Ganaste **${bet}**!`; }
            else { winAmount = -bet; resultMsg = `🎲 Sacaste un **${roll}**. Perdiste **${bet}**.`; }
        }
        else if (commandName === 'slots') {
            const emojis = ['🦍', '🍌', '💎', '🍒'];
            const r = [emojis[Math.floor(Math.random() * 4)], emojis[Math.floor(Math.random() * 4)], emojis[Math.floor(Math.random() * 4)]];
            if (r[0] === r[1] && r[1] === r[2]) { winAmount = bet * 4; resultMsg = `🎰 [ ${r.join(' | ')} ] ¡JACKPOT! Ganaste **${winAmount}**!`; }
            else if (r[0] === r[1] || r[1] === r[2] || r[0] === r[2]) { winAmount = bet; resultMsg = `🎰 [ ${r.join(' | ')} ] ¡Dos iguales! Ganaste **${bet}**.`; }
            else { winAmount = -bet; resultMsg = `🎰 [ ${r.join(' | ')} ] Perdiste **${bet}**.`; }
        }
        else if (commandName === 'roulette') {
            const color = options.getString('color');
            const num = Math.floor(Math.random() * 37);
            const res = num === 0 ? 'verde' : (num % 2 === 0 ? 'rojo' : 'negro');
            if (color === res) {
                winAmount = res === 'verde' ? bet * 13 : bet;
                resultMsg = `🎡 Salió **${num} (${res})**. ¡Ganaste **${winAmount}**!`;
            } else { winAmount = -bet; resultMsg = `🎡 Salió **${num} (${res})**. Perdiste **${bet}**.`; }
        }
        else if (commandName === 'blackjack') {
            const p = Math.floor(Math.random() * 10) + 12;
            const d = Math.floor(Math.random() * 10) + 12;
            if (p > 21) { winAmount = -bet; resultMsg = `🃏 Tienes ${p} (te pasaste). Perdiste **${bet}**.`; }
            else if (d > 21 || p > d) { winAmount = bet; resultMsg = `🃏 Tienes **${p}** vs Casa **${d}**. ¡Ganaste **${bet}**!`; }
            else if (p === d) { winAmount = 0; resultMsg = `🃏 Empate en **${p}**. Te devolvemos tu apuesta.`; }
            else { winAmount = -bet; resultMsg = `🃏 Tienes **${p}** vs Casa **${d}**. Perdiste **${bet}**.`; }
        }
        else if (commandName === 'highlow') {
            const choice = options.getString('eleccion');
            const num = Math.floor(Math.random() * 100) + 1;
            const win = (choice === 'mayor' && num > 50) || (choice === 'menor' && num <= 50);
            if (win) { winAmount = bet; resultMsg = `🔢 Número: **${num}**. ¡Ganaste **${bet}**!`; }
            else { winAmount = -bet; resultMsg = `🔢 Número: **${num}**. Perdiste **${bet}**.`; }
        }
        else if (commandName === 'crash') {
            const target = options.getNumber('multiplicador');
            const crashPoint = +(1 + Math.random() * 4).toFixed(2);
            if (target <= crashPoint) {
                winAmount = Math.floor(bet * (target - 1));
                resultMsg = `🚀 Explotó en **${crashPoint}x**. ¡Retiraste a tiempo y ganaste **${winAmount}**!`;
            } else { winAmount = -bet; resultMsg = `💥 Explotó en **${crashPoint}x**. Perdiste **${bet}**.`; }
        }
        else if (commandName === 'scratch') {
            const chance = Math.random();
            if (chance > 0.85) { winAmount = bet * 2; resultMsg = `🎫 ¡Rascaste un premio mayor! Ganaste **${winAmount}**!`; }
            else if (chance > 0.5) { winAmount = Math.floor(bet * 0.5); resultMsg = `🎫 ¡Rascaste un premio pequeño! Ganaste **${winAmount}**.`; }
            else { winAmount = -bet; resultMsg = `🎫 Nada por aquí. Perdiste **${bet}**.`; }
        }
        else if (commandName === 'horserace') {
            const horse = options.getInteger('caballo');
            const winner = Math.floor(Math.random() * 4) + 1;
            if (horse === winner) { winAmount = bet * 3; resultMsg = `🐎 ¡Ganó el caballo **#${winner}**! Ganaste **${winAmount}**!`; }
            else { winAmount = -bet; resultMsg = `🐎 Ganó el caballo **#${winner}**. Perdiste **${bet}**.`; }
        }
        else if (commandName === 'wheel') {
            const mults = [0, 0, 0.5, 1, 1.5, 2, 3];
            const m = mults[Math.floor(Math.random() * mults.length)];
            winAmount = Math.floor(bet * m) - bet;
            resultMsg = `🎡 La ruleta cayó en **${m}x**. Cambio en tu saldo: **${winAmount >= 0 ? '+' : ''}${winAmount}**.`;
        }

        addBalance(user.id, winAmount);
        return interaction.reply(`${resultMsg}\n*(Saldo actual: **${getBalance(user.id)}**)*`);
    }
});

client.login(TOKEN);
