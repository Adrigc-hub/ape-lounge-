const fs = require('fs');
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

if (!TOKEN || !CLIENT_ID) {
  console.error('❌ Faltan las variables de entorno TOKEN o CLIENT_ID.');
  process.exit(1);
}

// ==========================================
// BASE DE DATOS LIGERA EN JSON (SIN COMPLICACIONES)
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
      commandsEnabled: {
        ban: true,
        kick: true,
        timeout: true,
        warn: true,
        apply: true,
        reactionroles: true
      },
      automod: {
        enabled: true,
        timeoutMinutes: 10,
        badWords: [
          'puta', 'puto', 'mierda', 'pendejo', 'idiota', 'estupido',
          'fuck', 'shit', 'bitch', 'asshole', 'nigga', 'faggot', 'retard'
        ],
        strikes: {} // userId: count
      },
      applications: {
        open: true,
        reviewChannelId: null,
        templates: {
          staff: {
            label: 'Staff / Moderador',
            description: 'Ayuda a moderar y mantener el orden del servidor',
            questions: [
              '¿Por qué quieres ser parte del Staff?',
              '¿Qué experiencia tienes moderando en Discord?',
              '¿Cuántas horas al día puedes estar activo?',
              '¿Cómo manejarías una pelea entre dos usuarios?'
            ]
          },
          betatester: {
            label: 'Beta Tester',
            description: 'Prueba funciones antes que nadie y reporta errores',
            questions: [
              '¿En qué dispositivo juegas o pruebas (PC, Android, iOS, VR)?',
              '¿Por qué quieres ser Beta Tester?',
              '¿Sabes grabar clips o explicar bugs con detalle?',
              '¿Cuánto tiempo semanal puedes dedicar a probar?'
            ]
          }
        }
      },
      warns: {}, // userId: [{ reason, mod, date }]
      reactionRoles: {} // messageId: { emojiString: roleId }
    };
    saveDB(db);
  }
  return db.guilds[guildId];
}

// ==========================================
// DEFINICIÓN DE COMANDOS SLASH
// ==========================================
const commands = [
  new SlashCommandBuilder()
    .setName('dashboard')
    .setDescription('Abre el panel visual para configurar todo el bot')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  new SlashCommandBuilder()
    .setName('reaction-roles')
    .setDescription('Crea un panel de roles por reacción sin pedir ID de mensaje')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .addStringOption(opt =>
      opt.setName('plantilla')
        .setDescription('Elige una plantilla rápida o crea uno personalizado')
        .setRequired(true)
        .addChoices(
          { name: 'Personalizado (escribir texto y emojis)', value: 'custom' },
          { name: 'Plantilla: Notificaciones (Anuncios / Eventos / Updates)', value: 'notif' },
          { name: 'Plantilla: Plataformas (PC / Android / iOS / Consola)', value: 'platform' }
        )
    ),

  new SlashCommandBuilder()
    .setName('ban')
    .setDescription('Banea a un usuario del servidor')
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .addUserOption(opt => opt.setName('usuario').setDescription('Usuario a banear').setRequired(true))
    .addStringOption(opt => opt.setName('razon').setDescription('Razón del baneo').setRequired(false)),

  new SlashCommandBuilder()
    .setName('kick')
    .setDescription('Expulsa a un usuario del servidor')
    .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers)
    .addUserOption(opt => opt.setName('usuario').setDescription('Usuario a expulsar').setRequired(true))
    .addStringOption(opt => opt.setName('razon').setDescription('Razón de la expulsión').setRequired(false)),

  new SlashCommandBuilder()
    .setName('timeout')
    .setDescription('Aísla temporalmente a un usuario')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption(opt => opt.setName('usuario').setDescription('Usuario a silenciar').setRequired(true))
    .addIntegerOption(opt => opt.setName('minutos').setDescription('Duración en minutos').setRequired(true))
    .addStringOption(opt => opt.setName('razon').setDescription('Razón del timeout').setRequired(false)),

  new SlashCommandBuilder()
    .setName('warn')
    .setDescription('Advierte a un usuario y guarda la falta')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption(opt => opt.setName('usuario').setDescription('Usuario a advertir').setRequired(true))
    .addStringOption(opt => opt.setName('razon').setDescription('Razón de la advertencia').setRequired(true)),

  new SlashCommandBuilder()
    .setName('apply')
    .setDescription('Envía una postulación (Staff, Beta Tester, etc.)')
].map(c => c.toJSON());

// ==========================================
// CLIENTE DE DISCORD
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

client.once('ready', async () => {
  console.log(`✅ Bot conectado como ${client.user.tag}`);
  const rest = new REST({ version: '10' }).setToken(TOKEN);
  try {
    await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands });
    console.log('✅ Comandos slash registrados globalmente.');
  } catch (err) {
    console.error('Error registrando comandos:', err);
  }
});

// ==========================================
// GENERADOR DE DASHBOARD VISUAL
// ==========================================
function buildDashboardPayload(guild, cfg) {
  const cmds = cfg.commandsEnabled;
  const embed = new EmbedBuilder()
    .setTitle(`⚙️ Dashboard de ${guild.name}`)
    .setColor(0x5865F2)
    .setDescription('Usa los botones y menús de abajo para activar/desactivar funciones en tiempo real.')
    .addFields(
      {
        name: '🛡️ Auto-Mod',
        value: `Estado: **${cfg.automod.enabled ? '🟢 Activado' : '🔴 Desactivado'}**\nCastigo tras 1 aviso DM: **Warn + Timeout (${cfg.automod.timeoutMinutes} min)**\nPalabras bloqueadas: \`${cfg.automod.badWords.length}\``,
        inline: false
      },
      {
        name: '📝 Aplicaciones (/apply)',
        value: `Estado: **${cfg.applications.open ? '🟢 ABIERTAS' : '🔴 CERRADAS'}**\nCanal de revisión: ${cfg.applications.reviewChannelId ? `<#${cfg.applications.reviewChannelId}>` : '⚠️ *No configurado (usa este canal)*'}`,
        inline: false
      },
      {
        name: '⌨️ Estado de Comandos',
        value: [
          `\`/ban\`: ${cmds.ban ? '🟢' : '🔴'}`,
          `\`/kick\`: ${cmds.kick ? '🟢' : '🔴'}`,
          `\`/timeout\`: ${cmds.timeout ? '🟢' : '🔴'}`,
          `\`/warn\`: ${cmds.warn ? '🟢' : '🔴'}`,
          `\`/apply\`: ${cmds.apply ? '🟢' : '🔴'}`,
          `\`/reaction-roles\`: ${cmds.reactionroles ? '🟢' : '🔴'}`
        ].join('  |  '),
        inline: false
      }
    );

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('dash_toggle_automod')
      .setLabel(cfg.automod.enabled ? 'Apagar Auto-Mod' : 'Encender Auto-Mod')
      .setStyle(cfg.automod.enabled ? ButtonStyle.Danger : ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('dash_toggle_apply')
      .setLabel(cfg.applications.open ? 'Cerrar Aplicaciones' : 'Abrir Aplicaciones')
      .setStyle(cfg.applications.open ? ButtonStyle.Danger : ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('dash_set_review_channel')
      .setLabel('Fijar Este Canal para /apply')
      .setStyle(ButtonStyle.Primary)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('dash_edit_badwords')
      .setLabel('Editar Palabras Prohibidas')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('dash_add_apply_type')
      .setLabel('Crear/Editar Puesto /apply')
      .setStyle(ButtonStyle.Secondary)
  );

  const row3 = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('dash_toggle_command_select')
      .setPlaceholder('Activar / Desactivar un comando específico...')
      .addOptions([
        { label: 'Comando /ban', value: 'ban' },
        { label: 'Comando /kick', value: 'kick' },
        { label: 'Comando /timeout', value: 'timeout' },
        { label: 'Comando /warn', value: 'warn' },
        { label: 'Comando /apply', value: 'apply' },
        { label: 'Comando /reaction-roles', value: 'reactionroles' }
      ])
  );

  return { embeds: [embed], components: [row1, row2, row3], ephemeral: true };
}

// ==========================================
// DETECTOR DE MENSAJES (AUTO-MOD + BETA TESTER)
// ==========================================
client.on('messageCreate', async (message) => {
  if (!message.guild || message.author.bot) return;

  const db = loadDB();
  const cfg = getGuildConfig(db, message.guild.id);
  const contentLower = message.content.toLowerCase();

  // 1. AUTO-MOD (Solo si está activo y no es administrador)
  if (cfg.automod.enabled && !message.member.permissions.has(PermissionFlagsBits.Administrator)) {
    const foundWord = cfg.automod.badWords.some(word => {
      const regex = new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      return regex.test(contentLower);
    });

    if (foundWord) {
      await message.delete().catch(() => {});
      const userId = message.author.id;
      const currentStrikes = cfg.automod.strikes[userId] || 0;

      if (currentStrikes === 0) {
        // Primera vez: aviso por DM
        cfg.automod.strikes[userId] = 1;
        saveDB(db);

        await message.author.send(
          `⚠️ **Aviso de Auto-Mod en ${message.guild.name}**\n` +
          `Tu mensaje fue eliminado porque contiene lenguaje no permitido.\n` +
          `**Si lo haces 1 vez más, recibirás automáticamente un Timeout y un /warn.**`
        ).catch(async () => {
          // Si tiene los DMs cerrados, le avisa brevemente en el canal y borra el aviso a los 6s
          const warnMsg = await message.channel.send(
            `⚠️ ${message.author}, tu mensaje fue borrado por Auto-Mod. **Si lo haces 1 vez más recibirás Timeout + Warn** (abre tus DMs para avisos privados).`
          );
          setTimeout(() => warnMsg.delete().catch(() => {}), 6000);
        });
        return;
      } else {
        // Segunda vez: Timeout + Warn automático y reinicia contador de strike
        cfg.automod.strikes[userId] = 0;
        if (!cfg.warns[userId]) cfg.warns[userId] = [];
        cfg.warns[userId].push({
          reason: 'Auto-Mod: Reincidencia en lenguaje prohibido tras aviso',
          mod: client.user.tag,
          date: new Date().toISOString()
        });
        saveDB(db);

        const ms = cfg.automod.timeoutMinutes * 60 * 1000;
        await message.member.timeout(ms, 'Auto-Mod: Reincidencia tras aviso').catch(() => {});
        await message.author.send(
          `🔇 **Sanción aplicada en ${message.guild.name}**\n` +
          `Volviste a usar lenguaje prohibido después de la advertencia. Se te aplicó un **Timeout de ${cfg.automod.timeoutMinutes} minutos** y un **/warn** (Total de warns: ${cfg.warns[userId].length}).`
        ).catch(() => {});

        const pub = await message.channel.send(
          `🔨 ${message.author} recibió **Warn + Timeout (${cfg.automod.timeoutMinutes}m)** por reincidir en Auto-Mod.`
        );
        setTimeout(() => pub.delete().catch(() => {}), 7000);
        return;
      }
    }
  }

  // 2. DETECTOR MULTILINGÜE DE "CÓMO CONSEGUIR BETA TESTER"
  const mentionsBeta = /\b(beta\s*tester|beta|tester|testeur|тестер|ベータ)\b/i.test(contentLower);
  const asksHowToGet = /(como|cómo|quiero|ser|conseguir|obtener|puedo|donde|dónde|how|get|become|join|want|apply|can i|comment|devenir|obtenir|como virar|quero ser|wie|bekomme|werde|come diventare|как стать|получить)/i.test(contentLower);

  if (mentionsBeta && asksHowToGet) {
    const statusText = cfg.applications.open
      ? '🟢 **Las aplicaciones están ABIERTAS ahora mismo.**'
      : '🔴 **Las aplicaciones están CERRADAS en este momento.**';

    const embed = new EmbedBuilder()
      .setColor(cfg.applications.open ? 0x57F287 : 0xED4245)
      .setTitle('🧪 Beta Tester Info')
      .setDescription(
        `Para postularte usa el comando **\`/apply\`** y selecciona **Beta Tester**.\n\n` +
        `Estado actual: ${statusText}`
      );

    await message.reply({ embeds: [embed] }).catch(() => {});
  }
});

// ==========================================
// MANEJO DE COMANDOS, BOTONES, MENÚS Y MODALES
// ==========================================
client.on('interactionCreate', async (interaction) => {
  if (!interaction.guild) return;
  const db = loadDB();
  const cfg = getGuildConfig(db, interaction.guild.id);

  // 1. SLASH COMMANDS
  if (interaction.isChatInputCommand()) {
    const cmd = interaction.commandName;

    if (cmd === 'dashboard') {
      return interaction.reply(buildDashboardPayload(interaction.guild, cfg));
    }

    // Verificar si el comando está encendido en el dashboard
    const mapKey = cmd === 'reaction-roles' ? 'reactionroles' : cmd;
    if (cfg.commandsEnabled[mapKey] === false) {
      return interaction.reply({
        content: `🔴 El comando \`/${cmd}\` está desactivado en el \`/dashboard\`.`,
        ephemeral: true
      });
    }

    // /ban
    if (cmd === 'ban') {
      const user = interaction.options.getUser('usuario');
      const reason = interaction.options.getString('razon') || 'Sin razón especificada';
      const member = await interaction.guild.members.fetch(user.id).catch(() => null);
      if (!member || !member.bannable) {
        return interaction.reply({ content: '❌ No puedo banear a ese usuario (revisa la jerarquía de roles).', ephemeral: true });
      }
      await member.ban({ reason });
      return interaction.reply(`🔨 **${user.tag}** fue baneado. Razón: *${reason}*`);
    }

    // /kick
    if (cmd === 'kick') {
      const user = interaction.options.getUser('usuario');
      const reason = interaction.options.getString('razon') || 'Sin razón especificada';
      const member = await interaction.guild.members.fetch(user.id).catch(() => null);
      if (!member || !member.kickable) {
        return interaction.reply({ content: '❌ No puedo expulsar a ese usuario (revisa la jerarquía de roles).', ephemeral: true });
      }
      await member.kick(reason);
      return interaction.reply(`👢 **${user.tag}** fue expulsado. Razón: *${reason}*`);
    }

    // /timeout
    if (cmd === 'timeout') {
      const user = interaction.options.getUser('usuario');
      const minutes = interaction.options.getInteger('minutos');
      const reason = interaction.options.getString('razon') || 'Sin razón especificada';
      const member = await interaction.guild.members.fetch(user.id).catch(() => null);
      if (!member || !member.moderatable) {
        return interaction.reply({ content: '❌ No puedo aplicar timeout a ese usuario.', ephemeral: true });
      }
      await member.timeout(minutes * 60 * 1000, reason);
      return interaction.reply(`🔇 **${user.tag}** recibió timeout por **${minutes} minutos**. Razón: *${reason}*`);
    }

    // /warn
    if (cmd === 'warn') {
      const user = interaction.options.getUser('usuario');
      const reason = interaction.options.getString('razon');
      if (!cfg.warns[user.id]) cfg.warns[user.id] = [];
      cfg.warns[user.id].push({
        reason,
        mod: interaction.user.tag,
        date: new Date().toISOString()
      });
      saveDB(db);
      return interaction.reply(
        `⚠️ **${user.tag}** recibió una advertencia.\nRazón: *${reason}*\nTotal de advertencias: **${cfg.warns[user.id].length}**`
      );
    }

    // /reaction-roles
    if (cmd === 'reaction-roles') {
      const plantilla = interaction.options.getString('plantilla');
      const modal = new ModalBuilder()
        .setCustomId('rr_create_modal')
        .setTitle('Crear Panel de Reaction Roles');

      let defaultTitle = 'Elige tus Roles';
      let defaultDesc = 'Reacciona abajo para recibir tu rol automáticamente.';
      let defaultPairs = '🔔 = @Anuncios\n🎮 = @Gamer';

      if (plantilla === 'notif') {
        defaultTitle = '🔔 Notificaciones del Servidor';
        defaultDesc = 'Reacciona para enterarte de novedades sin pings molestos:';
        defaultPairs = '📢 = @Anuncios\n🎉 = @Eventos\n🧪 = @Actualizaciones';
      } else if (plantilla === 'platform') {
        defaultTitle = '🕹️ Elige tu Plataforma';
        defaultDesc = 'Selecciona dónde juegas:';
        defaultPairs = '💻 = @PC\n📱 = @Movil\n🥽 = @VR';
      }

      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('rr_title')
            .setLabel('Título del mensaje')
            .setStyle(TextInputStyle.Short)
            .setValue(defaultTitle)
            .setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('rr_desc')
            .setLabel('Texto / Descripción')
            .setStyle(TextInputStyle.Paragraph)
            .setValue(defaultDesc)
            .setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('rr_pairs')
            .setLabel('Emoji = @Rol o ID (uno por línea)')
            .setStyle(TextInputStyle.Paragraph)
            .setValue(defaultPairs)
            .setRequired(true)
        )
      );

      return interaction.showModal(modal);
    }

    // /apply
    if (cmd === 'apply') {
      if (!cfg.applications.open) {
        return interaction.reply({
          content: '🔴 **Las aplicaciones están cerradas en este momento.** Vuelve a intentarlo más tarde.',
          ephemeral: true
        });
      }

      const templates = cfg.applications.templates;
      const keys = Object.keys(templates);
      if (keys.length === 0) {
        return interaction.reply({ content: '⚠️ No hay puestos configurados todavía.', ephemeral: true });
      }

      const menu = new StringSelectMenuBuilder()
        .setCustomId('apply_select_role')
        .setPlaceholder('Selecciona el puesto al que quieres aplicar...')
        .addOptions(
          keys.map(k => ({
            label: templates[k].label,
            description: templates[k].description.slice(0, 95),
            value: k
          }))
        );

      return interaction.reply({
        content: '📋 Elige la aplicación que deseas llenar:',
        components: [new ActionRowBuilder().addComponents(menu)],
        ephemeral: true
      });
    }
  }

  // 2. BOTONES DEL DASHBOARD Y DE REVISIÓN DE /apply
  if (interaction.isButton()) {
    const id = interaction.customId;

    if (id === 'dash_toggle_automod') {
      cfg.automod.enabled = !cfg.automod.enabled;
      saveDB(db);
      return interaction.update(buildDashboardPayload(interaction.guild, cfg));
    }

    if (id === 'dash_toggle_apply') {
      cfg.applications.open = !cfg.applications.open;
      saveDB(db);
      return interaction.update(buildDashboardPayload(interaction.guild, cfg));
    }

    if (id === 'dash_set_review_channel') {
      cfg.applications.reviewChannelId = interaction.channel.id;
      saveDB(db);
      return interaction.update(buildDashboardPayload(interaction.guild, cfg));
    }

    if (id === 'dash_edit_badwords') {
      const modal = new ModalBuilder()
        .setCustomId('modal_edit_badwords')
        .setTitle('Palabras Prohibidas (Auto-Mod)');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('badwords_list')
            .setLabel('Palabras separadas por coma')
            .setStyle(TextInputStyle.Paragraph)
            .setValue(cfg.automod.badWords.join(', '))
            .setRequired(true)
        )
      );
      return interaction.showModal(modal);
    }

    if (id === 'dash_add_apply_type') {
      const modal = new ModalBuilder()
        .setCustomId('modal_add_apply_type')
        .setTitle('Configurar Puesto de /apply');
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('apply_key')
            .setLabel('ID corto (ej: staff, betatester, mod)')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('apply_label')
            .setLabel('Nombre visible del puesto')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('apply_questions')
            .setLabel('Preguntas (1 por línea, máx 5)')
            .setStyle(TextInputStyle.Paragraph)
            .setValue('¿Por qué quieres este puesto?\n¿Qué experiencia tienes?\n¿Cuánto tiempo disponible tienes?')
            .setRequired(true)
        )
      );
      return interaction.showModal(modal);
    }

    // Botones de Aceptar / Rechazar aplicación
    if (id.startsWith('app_accept_') || id.startsWith('app_reject_')) {
      if (!interaction.member.permissions.has(PermissionFlagsBits.ManageGuild)) {
        return interaction.reply({ content: '❌ Solo administradores pueden revisar aplicaciones.', ephemeral: true });
      }
      const accepted = id.startsWith('app_accept_');
      const applicantId = id.split('_')[2];
      const applicant = await client.users.fetch(applicantId).catch(() => null);

      if (applicant) {
        await applicant.send(
          accepted
            ? `🎉 ¡Tu aplicación en **${interaction.guild.name}** fue **ACEPTADA** por ${interaction.user.tag}!`
            : `❌ Tu aplicación en **${interaction.guild.name}** fue **RECHAZADA** por ${interaction.user.tag}.`
        ).catch(() => {});
      }

      const oldEmbed = EmbedBuilder.from(interaction.message.embeds[0])
        .setColor(accepted ? 0x57F287 : 0xED4245)
        .addFields({
          name: 'Resolución',
          value: `${accepted ? '✅ Aceptada' : '❌ Rechazada'} por ${interaction.user}`
        });

      return interaction.update({ embeds: [oldEmbed], components: [] });
    }
  }

  // 3. MENÚS DESPLEGABLES
  if (interaction.isStringSelectMenu()) {
    if (interaction.customId === 'dash_toggle_command_select') {
      const selected = interaction.values[0];
      cfg.commandsEnabled[selected] = !cfg.commandsEnabled[selected];
      saveDB(db);
      return interaction.update(buildDashboardPayload(interaction.guild, cfg));
    }

    if (interaction.customId === 'apply_select_role') {
      const key = interaction.values[0];
      const template = cfg.applications.templates[key];
      if (!template) {
        return interaction.reply({ content: '❌ Ese puesto ya no existe.', ephemeral: true });
      }

      const modal = new ModalBuilder()
        .setCustomId(`submit_apply_${key}`)
        .setTitle(`Aplicación: ${template.label}`.slice(0, 45));

      template.questions.slice(0, 5).forEach((q, idx) => {
        modal.addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId(`q_${idx}`)
              .setLabel(q.slice(0, 45))
              .setStyle(TextInputStyle.Paragraph)
              .setRequired(true)
          )
        );
      });

      return interaction.showModal(modal);
    }
  }

  // 4. FORMULARIOS (MODALS)
  if (interaction.isModalSubmit()) {
    // Guardar palabras prohibidas
    if (interaction.customId === 'modal_edit_badwords') {
      const raw = interaction.fields.getTextInputValue('badwords_list');
      cfg.automod.badWords = raw
        .split(',')
        .map(w => w.trim().toLowerCase())
        .filter(Boolean);
      saveDB(db);
      return interaction.reply({
        content: `✅ Lista actualizada (${cfg.automod.badWords.length} palabras bloqueadas).`,
        ephemeral: true
      });
    }

    // Crear o editar puesto de /apply
    if (interaction.customId === 'modal_add_apply_type') {
      const key = interaction.fields.getTextInputValue('apply_key').toLowerCase().replace(/[^a-z0-9_-]/g, '');
      const label = interaction.fields.getTextInputValue('apply_label');
      const questions = interaction.fields
        .getTextInputValue('apply_questions')
        .split('\n')
        .map(q => q.trim())
        .filter(Boolean)
        .slice(0, 5);

      cfg.applications.templates[key] = {
        label,
        description: `Postulación para ${label}`,
        questions
      };
      saveDB(db);
      return interaction.reply({
        content: `✅ Puesto **${label}** guardado. Los usuarios ya pueden elegirlo en \`/apply\`.`,
        ephemeral: true
      });
    }

    // Crear panel de Reaction Roles sin pedir ID
    if (interaction.customId === 'rr_create_modal') {
      const title = interaction.fields.getTextInputValue('rr_title');
      const desc = interaction.fields.getTextInputValue('rr_desc');
      const pairsRaw = interaction.fields.getTextInputValue('rr_pairs').split('\n');

      const roleMappings = {};
      const lines = [];

      for (const line of pairsRaw) {
        if (!line.includes('=')) continue;
        const [emojiPart, rolePart] = line.split('=').map(s => s.trim());
        const cleanRoleName = rolePart.replace(/^@/, '').replace(/[<@&>]/g, '');

        const role =
          interaction.guild.roles.cache.get(cleanRoleName) ||
          interaction.guild.roles.cache.find(r => r.name.toLowerCase() === cleanRoleName.toLowerCase());

        if (role && emojiPart) {
          roleMappings[emojiPart] = role.id;
          lines.push(`${emojiPart} ➔ ${role}`);
        }
      }

      if (Object.keys(roleMappings).length === 0) {
        return interaction.reply({
          content: '❌ No encontré ninguno de esos roles. Asegúrate de escribir el nombre exacto o el ID del rol (ej: `🔔 = @Anuncios`).',
          ephemeral: true
        });
      }

      const embed = new EmbedBuilder()
        .setTitle(title)
        .setDescription(`${desc}\n\n${lines.join('\n')}`)
        .setColor(0x5865F2);

      const sentMsg = await interaction.channel.send({ embeds: [embed] });
      cfg.reactionRoles[sentMsg.id] = roleMappings;
      saveDB(db);

      for (const emoji of Object.keys(roleMappings)) {
        await sentMsg.react(emoji).catch(() => {});
      }

      return interaction.reply({
        content: '✅ Panel de Reaction Roles publicado y reacciones añadidas.',
        ephemeral: true
      });
    }

    // Enviar aplicación de usuario
    if (interaction.customId.startsWith('submit_apply_')) {
      const key = interaction.customId.replace('submit_apply_', '');
      const template = cfg.applications.templates[key];
      const reviewChannelId = cfg.applications.reviewChannelId || interaction.channel.id;
      const reviewChannel = interaction.guild.channels.cache.get(reviewChannelId);

      const embed = new EmbedBuilder()
        .setTitle(`📩 Nueva Aplicación: ${template ? template.label : key}`)
        .setColor(0xFEE75C)
        .setAuthor({ name: interaction.user.tag, iconURL: interaction.user.displayAvatarURL() })
        .setTimestamp();

      template.questions.slice(0, 5).forEach((q, idx) => {
        const ans = interaction.fields.getTextInputValue(`q_${idx}`);
        embed.addFields({ name: q, value: ans || '*Sin respuesta*' });
      });

      const buttons = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`app_accept_${interaction.user.id}`)
          .setLabel('Aceptar')
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(`app_reject_${interaction.user.id}`)
          .setLabel('Rechazar')
          .setStyle(ButtonStyle.Danger)
      );

      if (reviewChannel) {
        await reviewChannel.send({ embeds: [embed], components: [buttons] });
      }

      return interaction.reply({
        content: '✅ ¡Tu aplicación fue enviada al equipo! Te avisaremos por DM cuando la revisen.',
        ephemeral: true
      });
    }
  }
});

// ==========================================
// DAR / QUITAR ROLES AL REACCIONAR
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

  if (add) {
    await member.roles.add(roleId).catch(() => {});
  } else {
    await member.roles.remove(roleId).catch(() => {});
  }
}

client.on('messageReactionAdd', (reaction, user) => handleReaction(reaction, user, true));
client.on('messageReactionRemove', (reaction, user) => handleReaction(reaction, user, false));

client.login(TOKEN);
