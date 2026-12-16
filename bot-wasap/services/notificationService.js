// services/notificationService.js
const { logger } = require('../utils/logger');
const { say } = require('./bot_core');
const envConfig = require('../config/env.loader');
const ownerMessages = require('./ownerMessages');
// Números editados desde Lion Platform (29 nov 2026): si el dueño los cambió en el panel, mandan sobre el config.
const settingsStore = require('./settingsStore');

// ISSUE 60: Cola de notificaciones para cuando WhatsApp está offline
const pendingNotifications = [];

function normalizeJid(jid) {
    if (!jid) return jid;
    if (jid.includes('@')) return jid;
    return `${jid}@c.us`;
}

function getBusinessAdminJids() {
    const fromPanel = settingsStore.numbersFor('business');
    if (fromPanel) return fromPanel;
    const config = envConfig.admin?.business_admin_jids;
    if (config && Array.isArray(config) && config.length > 0) {
        return config.map(normalizeJid).filter(Boolean);
    }
    const configJids = envConfig.admin?.jids;
    if (configJids && Array.isArray(configJids) && configJids.length > 0) {
        return configJids.map(normalizeJid).filter(Boolean);
    }
    const adminJid = normalizeJid(envConfig.security.adminJid || process.env.ADMIN_JID);
    const sociaJid = normalizeJid(envConfig.security.sociaJid || process.env.SOCIA_JID);
    const admins = [];
    if (adminJid) admins.push(adminJid);
    if (sociaJid && sociaJid !== adminJid) admins.push(sociaJid);
    return admins;
}

/**
 * Silencio temporal de avisos TÉCNICOS (SYSTEM_ALERTS_MUTED=1): para pruebas con un negocio cuyos administradores son
 * personas reales (ej. Mundo Helados mientras Johan prueba) y no deben recibir avisos de reconexión o de caídas.
 * Solo calla lo técnico: los avisos de clientes (pide una persona, consulta de domicilio, pedidos) SIGUEN saliendo.
 */
const TECHNICAL_ALERT = /DESCONECTADO|RECONECTADO|STARTUP|TIMEOUT|INTERNET|DJANGO|SHEETS|REINICI|CA[IÍ]DO|RECUPERADO|ERROR CR[IÍ]TICO|RESUMEN DEL D[IÍ]A|SALUD/i;
function technicalAlertsMuted(title = '') {
    return process.env.SYSTEM_ALERTS_MUTED === '1' && TECHNICAL_ALERT.test(String(title));
}

/**
 * Administrador del SISTEMA (Johan): recibe lo técnico. Si el negocio no lo configuró no se cae al dueño: los avisos
 * de "BOT DESCONECTADO" o "STARTUP TIMEOUT" no le sirven a quien atiende un negocio (7 oct 2026: a la dueña de Mundo
 * Helados le llegaban cientos).
 */
function getSystemAdminJids() {
    const config = envConfig.admin?.system_admin_jids;
    if (config && Array.isArray(config) && config.length > 0) {
        return config.map(normalizeJid).filter(Boolean);
    }
    return [];
}

/**
 * Admin de PEDIDOS/ESCALAMIENTO HUMANO - pedido de Johan: número separado
 * del admin de sistema/cambios (getBusinessAdminJids), para validar pedidos
 * terminados o chats que necesitan ayuda de una persona. Si el tenant no
 * configuró "orders_admin_jids" todavía, cae de vuelta a business_admin_jids
 * (mismo comportamiento de siempre, sin romper tenants sin el split).
 */
/** Quién recibe los avisos de la red de seguridad: safety_net_admin_jids o, si no hay, la dueña (business). */
function getSafetyNetAdminJids() {
    const fromPanel = settingsStore.numbersFor('safetyNet');
    if (fromPanel) return fromPanel;
    const config = envConfig.admin?.safety_net_admin_jids;
    if (config && Array.isArray(config) && config.length > 0) {
        return config.map(normalizeJid).filter(Boolean);
    }
    return getBusinessAdminJids();
}
const SAFETY_NET_KINDS = new Set(['abandono', 'atascado', 'revisar']);

function getOrdersAdminJids() {
    const fromPanel = settingsStore.numbersFor('orders');
    if (fromPanel) return fromPanel;
    const config = envConfig.admin?.orders_admin_jids;
    if (config && Array.isArray(config) && config.length > 0) {
        return config.map(normalizeJid).filter(Boolean);
    }
    return getBusinessAdminJids();
}

// ISSUE #29 - Compatibilidad: getAdminJids retorna business_admin_jids
function getAdminJids() {
    return getBusinessAdminJids();
}

async function _sendToJids(sock, jids, msg, ctx) {
    for (const jid of jids) {
        try {
            if (jid) {
                let resolved = jid;
                if (sock && typeof sock.getNumberId === 'function') {
                    try {
                        const clean = jid.replace(/@[a-zA-Z.]+$/, '');
                        const resolvedWid = await sock.getNumberId(clean);
                        if (resolvedWid && resolvedWid._serialized) {
                            resolved = resolvedWid._serialized;
                        }
                    } catch (_) { /* usar jid original si falla resolucion */ }
                }
                await say(sock, resolved, msg, ctx);
            }
        } catch (e) {
            logger.error(`Error notificando a ${jid}: ${e.message}`);
        }
    }
}

/**
 * Avisa a quien atiende los pedidos (la dueña) que un cliente necesita a una persona, con un mensaje que se entiende
 * sin abrir nada más (ver services/ownerMessages.js). Un mismo cliente no genera más de un aviso cada 10 minutos.
 *
 * @param {Object} p
 * @param {string} p.jid
 * @param {'persona'|'ayuda'|'domicilio'|'sensible'} [p.kind]
 * @param {string} [p.said] lo que escribió el cliente
 * @param {string} [p.reason] por qué se avisa
 * @param {string} [p.address]
 * @param {number} [p.now] solo para pruebas
 */
/**
 * Copia por Telegram (Jarvis) de los avisos de "atiende a este cliente" (8 dic 2026). En fácil: mientras el bot de Bri
 * vive en un número de prueba, sus avisos le llegaban a ese mismo número y nadie los veía; con HANDOFF_TELEGRAM=1 también
 * le llegan a Johan por Telegram. Usa HERMES_BOT_TOKEN y ADMIN_TELEGRAM_ID (los mismos de la revisión diaria).
 * @returns {Promise<boolean>}
 */
async function copyToTelegram(text, deps = {}) {
    if (process.env.HANDOFF_TELEGRAM !== '1') return false;
    try {
        const negocio = process.env.OWNER_TELEGRAM_LABEL || process.env.BUSINESS_KEY || 'bot';
        return await require('./dailyReview').sendTelegram(`📲 ${negocio}\n\n${String(text).replace(/\*/g, '')}`, {
            token: process.env.HANDOFF_TELEGRAM_TOKEN || undefined,
            chatId: process.env.HANDOFF_TELEGRAM_CHAT || undefined,
            fetchImpl: deps.fetchImpl
        });
    } catch (e) {
        logger.error(`No se pudo copiar el aviso a Telegram: ${e.message}`);
        return false;
    }
}

async function notifyHumanNeeded(sock, ctx, { jid, kind = 'persona', said, reason, address, now, botSaid, cartText }) {
    try {
        const gate = ownerMessages.shouldNotify(kind, jid, now);
        if (!gate.send) { logger.info(`Aviso a la administración omitido (ya se avisó hace poco por ${jid})`); return false; }
        const session = ctx && ctx.sessions && ctx.sessions[jid];
        let orderCount = 0;
        try { const profile = require('./customerProfileStore').get(process.env.BUSINESS_KEY, jid); orderCount = profile ? profile.orderCount || 0 : 0; } catch (_) { /* sin perfil: no pasa nada */ }
        const msg = ownerMessages.buildHumanNeededMessage({ jid, session, kind, said, reason, address, more: gate.more, orderCount, botSaid, cartText });
        const admins = SAFETY_NET_KINDS.has(kind) ? getSafetyNetAdminJids() : getOrdersAdminJids();
        await _sendToJids(sock, admins, msg, ctx);
        await copyToTelegram(msg);
        if (admins.length === 0) logger.warn(`Cliente ${jid} necesita una persona pero no hay administradores de pedidos configurados`);
        return admins.length > 0;
    } catch (e) {
        logger.error(`Error en notifyHumanNeeded: ${e.message}`);
        return false;
    }
}

/** Compatibilidad: los textos internos de siempre se traducen a un motivo que la dueña entienda. */
async function notifyAdminsAboutCustomerIssue(sock, jid, lastMessage, ctx) {
    const { reason, said } = ownerMessages.interpretLegacyReason(lastMessage);
    return notifyHumanNeeded(sock, ctx, { jid, kind: 'ayuda', said, reason });
}

async function notifyAdminsAboutMIAError(sock, jid, error, ctx) {
    try {
        const admins = getOrdersAdminJids();
        const chatLink = `https://wa.me/${jid.split('@')[0]}`;
        const msg = `🔴 Error de MIA\n\nCliente: ${jid.split('@')[0]}\nError: ${error.message}\nAbrir chat: ${chatLink}\n\nLa IA ha sido desactivada para este chat.`;
        await _sendToJids(sock, admins, msg, ctx);
        logger.info(`Notificados admins negocio sobre error MIA con ${jid}`);
    } catch (e) {
        logger.error(`Error en notifyAdminsAboutMIAError: ${e.message}`);
    }
}

async function notifyAdminsAboutReservation(sock, jid, reserva, ctx) {
    try {
        const admins = getOrdersAdminJids();
        const msg = `📣 Nueva reserva registrada:\n\n- ID: ${reserva.id || 'N/A'}\n- Cliente: ${jid.split('@')[0]}\n- Nombre: ${reserva.name || 'N/A'}\n- Telefono: ${reserva.telefono || 'N/A'}\n- Tipo: ${reserva.tipo || 'N/A'}\n- Direccion: ${reserva.address || 'N/A'}\n- Pago: ${reserva.payment || 'efectivo'}`;
        await _sendToJids(sock, admins, msg, ctx);
    } catch (e) {
        logger.error(`Error en notifyAdminsAboutReservation: ${e.message}`);
    }
}

async function notifyAdminsAboutCriticalError(sock, jid, message, error, ctx) {
    try {
        if (technicalAlertsMuted('ERROR CRITICO')) return;
        const admins = getSystemAdminJids();
        const msg = `🔴 *Error Critico en el Bot* 🔴\n\n- *Cliente:* ${jid}\n- *Mensaje:* "${message}"\n- *Error:* ${error.message}\n\nPor favor, revisa la consola o los logs para mas detalles.`;
        await _sendToJids(sock, admins, msg, ctx);
        logger.error(`Notificados admins sistema sobre error critico con ${jid}`);
    } catch (e) {
        logger.error(`Error en notifyAdminsAboutCriticalError: ${e.message}`);
    }
}

// ISSUE #29 - notificaciones comerciales a orders_admin_jids (validar
// pedidos terminados) - separado de business_admin_jids (cambios/informes).
async function notifyAdminsNewOrder(sock, jid, payload, total, ctx) {
    try {
        const admins = getOrdersAdminJids();
        const chatLink = `https://wa.me/${jid.split('@')[0]}`;

        if (payload.plan) {
            const msg = `📋 *NUEVO LEAD SEGUROS*\n\n👤 *Titular:* ${payload.nombreTitular || 'N/A'}\n📞 *Telefono:* ${payload.telefono || 'N/A'}\n🏠 *Direccion:* ${payload.direccion || 'N/A'}\n📧 *Email:* ${payload.correoElectronico || 'N/A'}\n\n🐾 *Mascota:* ${payload.nombreMascota || 'N/A'}\n🎂 *Edad:* ${payload.edadMascota || 'N/A'} anos\n🦴 *Raza:* ${payload.raza || 'N/A'}\n🎨 *Color:* ${payload.color || 'N/A'}\n⚤ *Genero:* ${payload.genero || 'N/A'}\n\n📦 *Plan:* ${payload.plan}${payload.tipoMascota ? ' (' + payload.tipoMascota + ')' : ''}\n📊 *Estado:* ${payload.estado || 'pendiente'}${payload.motivoCancelacion ? '\n❌ Motivo: ' + payload.motivoCancelacion : ''}\n\n🔗 Abrir chat: ${chatLink}`;
            await _sendToJids(sock, admins, msg, ctx);
            logger.info(`Notificados admins negocio sobre lead seguro de ${jid}`);
            return;
        }

        const msg = `📦 *NUEVO PEDIDO CONFIRMADO*\n\n👤 *Cliente:* ${payload.nombre || jid.split('@')[0]}\n📞 *Telefono:* ${payload.telefono || 'N/A'}\n🏠 *Direccion:* ${payload.direccion || 'N/A'}\n\n🛒 *Productos:*\n${payload.producto || 'N/A'}\n\n💰 *Total:* $${total.toLocaleString('es-CO')}\n💳 *Metodo de pago:* ${payload.pago || 'N/A'}\n📊 *Estado:* ${payload.estado || 'Por despachar'}\n\n🔗 Abrir chat: ${chatLink}`;
        // NUNCA excluir al admin aunque su JID coincida con el del cliente (ej:
        // Johan probando desde su propio numero, que tambien es admin) - bug
        // real: se filtraba silenciosamente y el admin nunca veia el aviso.
        await _sendToJids(sock, admins, msg, ctx);
        // Auditoría 23/9: este log se imprimía igual aunque `admins` viniera
        // vacío (tenant mal configurado, sin ningún JID de admin) - un pedido
        // confirmado se veía en los logs como "notificado" sin que nadie lo
        // recibiera de verdad, ocultando justo el tipo de problema de
        // configuración (ej. JIDs de admin mezclados entre tenants) que ya se
        // dio en esta sesión.
        if (admins.length === 0) {
            logger.warn(`Pedido de ${jid} confirmado pero NO se notificó a ningún admin (orders_admin_jids/business_admin_jids vacío para este tenant)`);
        } else {
            logger.info(`Notificados admins negocio sobre pedido de ${jid}`);
        }
    } catch (e) {
        logger.error(`Error en notifyAdminsNewOrder: ${e.message}`);
    }
}

// ISSUE #39 - Resumen diario automatico al dueno del negocio (push, no
// on-demand) + preguntas graduales de conocimiento. Van a business_admin_jids
// (el dueno del negocio), por el MISMO bot de WhatsApp que ya le habla a sus
// clientes - no requiere numero ni bot nuevo.

/**
 * Mensaje de texto libre para el dueno del negocio (usado por el resumen
 * diario y por la pregunta gradual de onboarding/aprendizaje).
 */
async function notifyAdmin(sock, ctx, text) {
    const admins = getBusinessAdminJids();
    if (admins.length === 0) return;
    await _sendToJids(sock, admins, text, ctx);
}

/**
 * Resumen diario: cuantas conversaciones respondio el bot hoy vs cuantas
 * siguen esperando atencion humana. Ver services/dailySummaryScheduler.js
 * para cuando se dispara.
 */
/**
 * Bug real (pedido de Johan, 24/9): el resumen decía "8 conversaciones
 * necesitan tu atención" sin ninguna forma de saber si son NUEVAS de hoy o
 * las MISMAS de días anteriores que nadie cerró todavía. Ahora separa las
 * dos cosas y, si hay acumuladas, lista los números para que se puedan
 * revisar/cerrar puntualmente (con "reactivar mia <número>" una vez
 * resueltas - si no, seguirán apareciendo cada noche).
 */
function conteoLines(conteo) {
    if (!conteo || !conteo.ayer || !conteo.semana) return '';
    const m = (n) => `${n} mensaje${n === 1 ? '' : 's'}`;
    const c = (n) => `${n} chat${n === 1 ? '' : 's'}`;
    return `📊 *Ayer* respondí ${m(conteo.ayer.messages)} en ${c(conteo.ayer.chats)}\n` +
        `📅 *Últimos 7 días*: ${m(conteo.semana.messages)} en ${c(conteo.semana.chats)}\n`;
}

async function notifyDailySummary(sock, ctx, { respondidas, pendientes, pendientesNuevas = 0, pendientesAcumuladas = 0, numerosAcumulados = [], conteo = null }) {
    const businessName = envConfig.business?.name || 'tu negocio';
    const semana = conteo && conteo.semana ? conteo.semana.messages : 0;
    // Un día sin movimiento no merece un mensaje: a quien atiende un negocio le sobra ruido.
    if (!respondidas && !pendientes && !semana) { logger.info('Resumen diario omitido: hoy no hubo conversaciones'); return; }
    let pendientesLine;
    if (pendientes === 0) {
        pendientesLine = `✅ No quedó ninguna conversación pendiente.`;
    } else if (pendientesAcumuladas === 0) {
        pendientesLine = `⚠️ ${pendientes} conversacion${pendientes === 1 ? '' : 'es'} de HOY necesita${pendientes === 1 ? '' : 'n'} tu atención.`;
    } else {
        const listado = numerosAcumulados.slice(0, 5).map(n => `   • ${n}`).join('\n');
        const masTexto = numerosAcumulados.length > 5 ? `\n   _(+${numerosAcumulados.length - 5} más)_` : '';
        pendientesLine = `⚠️ ${pendientes} conversacion${pendientes === 1 ? '' : 'es'} pendiente${pendientes === 1 ? '' : 's'}:\n` +
            `   ${pendientesNuevas} nueva${pendientesNuevas === 1 ? '' : 's'} de hoy\n` +
            `   ${pendientesAcumuladas} de días anteriores, todavía sin cerrar:\n${listado}${masTexto}\n\n` +
            `_Apenas resuelvas una, escribe "reactivar mia <número>" para que deje de salir aquí._`;
    }
    const msg = `¡Hola! Resumen de hoy en ${businessName}:\n\n` +
        conteoLines(conteo) +
        (respondidas ? `✅ Hoy ya respondí en ${respondidas} conversacion${respondidas === 1 ? '' : 'es'}\n` : '') +
        `${pendientesLine}\n\n` +
        `¿Necesitas algo más? Escríbeme.`;
    await notifyAdmin(sock, ctx, msg);
    logger.info(`Resumen diario enviado a admins negocio: ${respondidas} respondidas, ${pendientes} pendientes (${pendientesNuevas} nuevas, ${pendientesAcumuladas} acumuladas)`);
}

// =====================================================
// ISSUE #30 - Alerta de desconexion WhatsApp
// ISSUE #31 - Alerta de reconexion WhatsApp
// ISSUE #32 - Monitoreo Google Sheets
// ISSUE #33 - Health Check Django
// ISSUE #34 - Heartbeat General
// =====================================================
// Todas estas notificaciones tecnicas van a system_admin_jids

async function notifySystemAlert(sock, ctx, level, title, body) {
    if (technicalAlertsMuted(title)) { logger.info(`Aviso técnico silenciado (SYSTEM_ALERTS_MUTED): ${title}`); return; }
    // Lo técnico va al administrador de sistema; lo demás (un cliente pide una persona, consulta de domicilio...) es
    // de quien atiende los pedidos. Antes todo iba al de sistema y, al restaurar el número de Johan, la dueña dejaba
    // de enterarse de sus clientes.
    const admins = TECHNICAL_ALERT.test(String(title)) ? getSystemAdminJids() : getOrdersAdminJids();
    if (admins.length === 0) return;
    const msg = `${level} *${title}*\n\n${body}`;
    await _sendToJids(sock, admins, msg, ctx);
    logger.info(`Alerta de sistema enviada a admins sistema: ${title}`);
}

// ISSUE 60: Seguimiento de desconexion para informar duracion al reconectar
let _disconnectedAt = null;

async function notifyBotDisconnected(sock, ctx, reason) {
    _disconnectedAt = new Date();
    const neg = envConfig.business?.name || 'Desconocido';
    try {
        await notifySystemAlert(sock, ctx, '🚨', 'BOT DESCONECTADO',
            `Negocio: ${neg}\nFecha: ${_disconnectedAt.toLocaleString('es-CO')}\nMotivo: ${reason}`
        );
    } catch (_) {
        logger.warn('No se pudo notificar desconexion (WhatsApp probablemente offline). Pendiente para cuando reconecte.');
    }
}

async function notifyBotReconnected(sock, ctx) {
    const neg = envConfig.business?.name || 'Desconocido';
    const ahora = new Date();
    let body = `Negocio: ${neg}\nReconectado: ${ahora.toLocaleString('es-CO')}`;

    if (_disconnectedAt) {
        const diffMin = Math.round((ahora - _disconnectedAt) / 60000);
        if (diffMin >= 1) {
            const hrs = Math.floor(diffMin / 60);
            const mins = diffMin % 60;
            const duracion = hrs > 0
                ? `${hrs}h ${mins}min`
                : `${mins}min`;
            body += `\nTiempo caido: ${duracion}`;
        }
        _disconnectedAt = null;
    }

    await notifySystemAlert(sock, ctx, '✅', 'BOT RECONECTADO', body);
}

async function notifySheetsError(sock, ctx, errorMsg) {
    const neg = envConfig.business?.name || 'Desconocido';
    await notifySystemAlert(sock, ctx, '⚠️', 'ERROR GOOGLE SHEETS',
        `Negocio: ${neg}\nError: ${errorMsg}\nFecha: ${new Date().toLocaleString('es-CO')}`
    );
}

async function notifyDjangoOffline(sock, ctx) {
    const neg = envConfig.business?.name || 'Desconocido';
    await notifySystemAlert(sock, ctx, '🚨', 'DJANGO OFFLINE',
        `Negocio: ${neg}\nFecha: ${new Date().toLocaleString('es-CO')}`
    );
}

async function notifyDjangoRecovered(sock, ctx) {
    const neg = envConfig.business?.name || 'Desconocido';
    await notifySystemAlert(sock, ctx, '✅', 'DJANGO RECONECTADO',
        `Negocio: ${neg}\nFecha: ${new Date().toLocaleString('es-CO')}`
    );
}

module.exports = {
    copyToTelegram,
    technicalAlertsMuted,
    getAdminJids,
    getBusinessAdminJids,
    getSystemAdminJids,
    getOrdersAdminJids,
    notifyHumanNeeded,
    getSafetyNetAdminJids,
    notifyAdminsAboutCustomerIssue,
    notifyAdminsAboutMIAError,
    notifyAdminsAboutReservation,
    notifyAdminsAboutCriticalError,
    notifyAdminsNewOrder,
    notifyAdmin,
    notifyDailySummary,
    notifyBotDisconnected,
    notifyBotReconnected,
    notifySheetsError,
    notifyDjangoOffline,
    notifyDjangoRecovered,
    notifySystemAlert
};
