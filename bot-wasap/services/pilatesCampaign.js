'use strict';

/**
 * Campana automatica de los sabados para clientas recurrentes de Bri
 * Pilates: le pregunta a cada clienta con cupo mensual activo (roster del
 * Google Sheet) si mantiene su horario habitual, lo cambia, o salta esta
 * semana. Disparada por cron (ver el hook en index.js), no por el cliente.
 */

const { say } = require('./bot_core');
const { logger } = require('../utils/logger');
const sessionService = require('./sessionService');
const pilatesRoster = require('./pilatesRoster');
const PHASE = require('../utils/phases');
const pilatesStore = require('./pilatesStore');
const { sendStaggered, pickRandom } = require('./humanBroadcast');

// Variantes de redaccion del mismo mensaje — nunca el mismo texto exacto
// para todas, para no verse como un blast identico de bot. Ya NO se ofrece
// "esta semana no" como opcion visible (pedido explicito) — el foco es que
// la clienta se ilusione con su proximo horario, no que le resulte facil
// saltarselo. Si alguien de verdad no puede ir, sigue pudiendo decirlo con
// sus propias palabras (ver handleSaturdayReply) y Bri lo gestiona directo.
const MESSAGE_VARIANTS = [
    (nombre, dayLabel, timeLabel) =>
        `¡Hola ${nombre}! 🧘‍♀️ Estoy armando tu semana ideal — ¿seguimos con ${dayLabel} ${timeLabel} como siempre, o prefieres otro horario?`,
    (nombre, dayLabel, timeLabel) =>
        `¡Hola ${nombre}! 🧘‍♀️ Ya casi cierro la agenda de la próxima semana — ¿tu clase de ${dayLabel} ${timeLabel} sigue en pie, o la movemos?`,
    (nombre, dayLabel, timeLabel) =>
        `Hola ${nombre} 🙌 Quiero apartarte tu cupo de la semana que viene — ¿${dayLabel} ${timeLabel} de siempre te sigue funcionando, o cambiamos?`,
    (nombre, dayLabel, timeLabel) =>
        `¡Hola ${nombre}! 🧘‍♀️ ¿Cómo vamos con la próxima semana? ¿${dayLabel} ${timeLabel} de siempre, u otro horario?`
];

function buildCampaignMessage(client, dayLabel, timeLabel) {
    const variant = pickRandom(MESSAGE_VARIANTS);
    return `${variant(client.nombre || '', dayLabel, timeLabel)}\n\n` +
        `1️⃣ Igual que siempre\n` +
        `2️⃣ Cambiar horario`;
}

/**
 * Recorre las clientas activas del roster y les manda el mensaje de la
 * campana en orden aleatorio, espaciado de 1 a 5 minutos entre cada una
 * (nunca todas al tiempo, para no verse como un bot), dejando su sesion
 * lista para recibir la respuesta (1/2/3) en
 * pilates_clientas.flow.js#handleSaturdayReply.
 *
 * `opts` permite overridear el rango de espera (usado por los tests para
 * no esperar minutos reales) — en produccion se usa el default de
 * sendStaggered (1-5 min).
 */
/** Lunes (YYYY-MM-DD local) de la semana que contiene `now`. */
function mondayOf(now) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d;
}

function isoOf(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Las clases de ESTA semana de la clienta, llevadas a la semana que viene: [{ fecha, start }]. */
function nextWeekPlan(jid, now = new Date()) {
    const mon = mondayOf(now);
    const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6, 12);
    const seen = new Set();
    const out = [];
    for (const b of pilatesStore.getBookingsForJidBetween(jid, isoOf(mon), isoOf(sun))) {
        const d = new Date(`${b.date_iso}T12:00:00`);
        const next = isoOf(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7, 12));
        const key = `${next} ${b.start_time}`;
        if (!seen.has(key)) { seen.add(key); out.push({ fecha: next, start: b.start_time }); }
    }
    return out;
}

/**
 * Separa del plan las clases que caen en un día que Bri cierra (23 dic 2026: fiestas). Esas no se proponen; se le
 * cuenta a la clienta en una línea. Devuelve { plan, cerradas: [{ fecha, motivo }] }.
 */
function splitClosedDays(plan) {
    const F = require('./pilatesFestivos');
    const cerradas = [];
    const abiertas = [];
    const vistas = new Set();
    for (const c of plan || []) {
        const motivo = F.closedAt(c.fecha, c.start); // el día entero o esa jornada (23 dic 2026: medias jornadas)
        if (!motivo) { abiertas.push(c); continue; }
        const media = F.partialClosure(c.fecha);
        const jornada = media ? media.jornada : null;
        const key = `${c.fecha}|${jornada || ''}`;
        if (!vistas.has(key)) { vistas.add(key); cerradas.push({ fecha: c.fecha, motivo, jornada }); }
    }
    return { plan: abiertas, cerradas };
}

/** Bri, 3 dic 2026: "¿las mismas clases y horarios de esta semana? sí/no". */
function buildWeekMessage(nombre, plan, cerradas = []) {
    const agent = require('../handlers/flows/pilates.agent');
    const first = String(nombre || '').trim().split(/\s+/)[0];
    const hola = `¡Hola${first ? ` ${first}` : ''}! 🧘‍♀️`;
    const aviso = cerradas.length
        ? `\nEl *${cerradas.map((c) => `${agent.dateLabel(c.fecha)}*${c.jornada ? ` ${c.jornada === 'manana' ? 'en la mañana' : 'en la tarde'}` : ''} (${c.motivo})`).join(', *')} Bri no da clase 🎄`
        : '';
    if (!plan.length) return `${hola} ¿Qué días y a qué hora quieres tus clases la próxima semana? (lunes, miércoles o viernes)${aviso}`;
    return `${hola} ¿Te dejo las mismas clases y horarios de esta semana?\n${plan.map((c) => `• *${agent.dateLabel(c.fecha)} ${agent.timeLabel(c.start)}*`).join('\n')}${aviso}\nResponde *sí* o *no*.`;
}

function pilatesAgentOn() {
    try { return require('../handlers/agent/agentRegistry').active() === require('../handlers/flows/pilates.agent'); } catch (_) { return false; }
}

async function runSaturdayCampaign(sock, ctx, opts = {}) {
    if (opts.agent || (opts.agent === undefined && pilatesAgentOn())) return runWeekConfirmation(sock, ctx, opts);
    const pilcFlow = require('../handlers/flows/pilates_clientas.flow.js');
    const { AVAILABLE_DAYS, SLOTS, matchDay, slotKey, extractTimeKey } = pilcFlow._internal;

    const regulars = await pilatesRoster.getActiveRegulars();
    logger.info(`pilatesCampaign: ${regulars.length} clientas activas para la campana de sabados`);

    const result = await sendStaggered(regulars, async (client) => {
        const dayKey = matchDay(client.dia);
        const dayLabel = dayKey ? AVAILABLE_DAYS[dayKey] : (client.dia || 'tu día habitual');
        const timeKey = extractTimeKey(client.hora);
        const matchedSlot = timeKey ? SLOTS.find(s => slotKey(s.start) === timeKey) : null;
        const timeLabel = matchedSlot ? matchedSlot.label : (client.hora || SLOTS[0].label);

        sessionService.resetChat(client.jid, ctx);
        const userSession = ctx.sessions[client.jid];
        userSession.phase = PHASE.PILC_SATURDAY_REPLY;
        userSession.pilc = { saturdayDay: dayKey, saturdayTime: timeLabel };

        await say(sock, client.jid, buildCampaignMessage(client, dayLabel, timeLabel), ctx);
    }, opts);

    logger.info(`pilatesCampaign: campana enviada a ${result.sent}/${result.total} clientas`);
    return result;
}

/** Con el agente encendido: la pregunta cerrada de Bri, y la respuesta la atiende el agente (closedFlows "semana"). */
async function runWeekConfirmation(sock, ctx, opts = {}) {
    const send = opts.say || say;
    const now = opts.now ? opts.now() : new Date();
    const regulars = await pilatesRoster.getActiveRegulars();
    const result = await sendStaggered(regulars, async (client) => {
        const { plan, cerradas } = splitClosedDays(nextWeekPlan(client.jid, now));
        if (ctx.sessions && !ctx.sessions[client.jid]) sessionService.resetChat(client.jid, ctx);
        const us = ctx.sessions && ctx.sessions[client.jid];
        if (us) {
            us.briAgent = us.briAgent || {};
            // 26 dic 2026: sin clases que repetir, la pregunta es abierta ("¿qué días y a qué hora?") y también queda
            // anotada: antes quedaba en null y su respuesta ("el miércoles") llegaba sin contexto.
            us.briAgent.semana = plan.length ? { step: 'si_no', clases: plan, at: now.getTime() } : { step: 'dias', at: now.getTime() };
        }
        await send(sock, client.jid, buildWeekMessage(client.nombre, plan, cerradas), ctx);
        // 20 dic 2026: queda anotado a quién se le preguntó, para que el informe del sábado diga quién falta por contestar.
        try { pilatesStore.recordEvent('semana_pregunta', { jid: client.jid, name: client.nombre || '' }, now.getTime()); } catch (_) { /* solo registro */ }
    }, opts);
    logger.info(`pilatesCampaign: confirmación de semana enviada a ${result.sent}/${result.total} clientas`);
    return result;
}

/**
 * Programa la campana de sabados dentro del proceso ya conectado — mismo
 * patron de polling liviano que finance.flow.js#startNightReporter (revisa
 * cada 15 min si estamos en la ventana objetivo), en vez de una dependencia
 * de cron aparte. Se llama una sola vez, despues de que el bot quede listo
 * (ver el hook en index.js).
 */
function startSaturdayCampaign(sock, ctx) {
    // Sábados, a una hora distinta cada semana entre 8:00 y 10:00 a. m. (Johan, 5 dic 2026: "todo es aleatorio").
    const daily = require('./randomDailyTime');
    setInterval(() => {
        if (!daily.isDue(ctx, 'pilates-sabado', new Date(), '08:00', '10:00', { days: [6] })) return;
        runSaturdayCampaign(sock, ctx).catch(e => logger.error(`pilatesCampaign: error corriendo la campana: ${e.message}`));
    }, 60 * 1000);
    logger.info('pilatesCampaign: sábados a una hora al azar entre 8:00 y 10:00 a. m.');
}

module.exports = { runSaturdayCampaign, startSaturdayCampaign, buildCampaignMessage, buildWeekMessage, nextWeekPlan, splitClosedDays, runWeekConfirmation };
