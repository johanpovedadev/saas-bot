'use strict';

/**
 * @fileoverview Lo programado de los negocios de CITAS 1:1 (demo odontología, 20 dic 2026):
 *  1. RECORDATORIO del día antes al paciente, con "¿nos confirma? sí/no" (lo que más baja las inasistencias).
 *  2. REPORTE DIARIO al dueño: qué hizo el asistente hoy y quién viene mañana, con quién confirmó.
 *  3. REPORTE SEMANAL DE VALOR al dueño (28 dic 2026), los domingos: v2/citasValorSemanal.js.
 *
 * EN FÁCIL: la recepción, a última hora de la tarde, le escribe a cada paciente de mañana para que no se le olvide, y
 * en la noche le deja al odontólogo una notica corta con el resumen del día y la lista de mañana.
 *
 * Reglas que trae de Bri Pilates: hora al azar cada día dentro de una franja (services/randomDailyTime.js: no sale
 * siempre a la misma hora, como un robot) y una sola vez al día aunque el bot se reinicie. Del informe de la dueña
 * (services/ownerReport.js): un solo mensaje al día, y ninguno si no pasó nada.
 *
 * Los recordatorios son mensajes de servicio (sobre una cita que la persona pidió), no publicidad; igual salen entre
 * semana antes de las 7 p. m. y no se mandan domingos ni festivos, como pide la Ley 2300 de 2023 para lo comercial.
 */

const { logger } = require('../utils/logger');
const A = require('./citasAgenda');

const REMINDER_FROM = process.env.CITAS_RECORDATORIO_FROM || '17:30';
const REMINDER_TO = process.env.CITAS_RECORDATORIO_TO || '18:15';
const REPORT_FROM = process.env.CITAS_REPORTE_FROM || '19:30';
const REPORT_TO = process.env.CITAS_REPORTE_TO || '20:00';

const firstName = (n) => String(n || 'Paciente').trim().split(/\s+/)[0];
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

function tomorrowIso(now) {
    return A.isoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
}

/** Citas activas de una fecha, en orden de hora. */
function appointmentsOn(store, businessKey, iso) {
    return (store.listAppointments(businessKey, { date: iso }) || [])
        .filter((a) => a.status === 'BOOKED')
        .sort((a, b) => String(a.startsAt).localeCompare(String(b.startsAt)));
}

/**
 * El reporte del día para el dueño. null si no hubo movimiento hoy ni hay citas mañana (no se le escribe por escribir),
 * salvo con forceSend (la demo lo muestra siempre).
 */
function buildDailyReport({ store, businessKey, card, events, now, forceSend = false }) {
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const ev = events.since(businessKey, startOfDay);
    const count = (t) => ev.filter((e) => e.tipo === t).length;
    const manana = tomorrowIso(now);
    const tomorrow = appointmentsOn(store, businessKey, manana);
    const hubo = ['agendo', 'reagendo', 'cancelo', 'confirmo', 'no_viene', 'urgencia', 'paso_consultorio', 'sin_respuesta'].some((t) => count(t));
    if (!forceSend && !hubo && !tomorrow.length) return null;

    const lines = [`🦷 *Reporte del día — ${card.negocio}*`];
    lines.push(`✅ ${plural(count('agendo'), 'cita agendada', 'citas agendadas')} · 🔁 ${plural(count('reagendo'), 'movida', 'movidas')} · ❌ ${plural(count('cancelo'), 'cancelada', 'canceladas')}`);
    if (count('urgencia')) lines.push(`🚨 ${plural(count('urgencia'), 'urgencia avisada', 'urgencias avisadas')}`);
    if (count('paso_consultorio')) lines.push(`🙋 ${plural(count('paso_consultorio'), 'chat pasó', 'chats pasaron')} a ustedes`);
    if (count('sin_respuesta')) lines.push(`❓ ${plural(count('sin_respuesta'), 'pregunta', 'preguntas')} que no sabía (ya les llegaron; respóndanlas y las aprendo)`);
    if (count('no_viene')) {
        const quienes = ev.filter((e) => e.tipo === 'no_viene').map((e) => firstName(e.nombre));
        lines.push(`⚠️ Avisaron que no vienen: ${quienes.join(', ')}`);
    }
    if (tomorrow.length) {
        const conf = tomorrow.filter((a) => a.confirmedAt).length;
        lines.push('', `📅 *Mañana (${A.dateLabel(manana)})*: ${plural(tomorrow.length, 'cita', 'citas')}`);
        for (const a of tomorrow) {
            const hora = String(a.startsAt).slice(11, 16);
            lines.push(`• ${A.timeLabel(hora)} ${firstName(a.customerName)} — ${a.serviceName || 'cita'}${a.confirmedAt ? ' ✅' : ''}`);
        }
        lines.push(`✅ ${conf} de ${tomorrow.length} ya confirmaron.`);
    } else {
        lines.push('', `📅 Mañana (${A.dateLabel(manana)}): sin citas agendadas.`);
    }
    return lines.join('\n');
}

/** El texto del recordatorio (corto, con la pregunta cerrada al final). */
function reminderText(card, a) {
    const fecha = String(a.startsAt).slice(0, 10);
    const hora = String(a.startsAt).slice(11, 16);
    const prof = A.professionalName(card, a.professionalId);
    return `Hola, ${firstName(a.customerName)} 👋 Le recuerdo su cita de *${a.serviceName || 'odontología'}* mañana, *${A.dateLabel(fecha)}* a las *${A.timeLabel(hora)}*${prof ? ` con ${prof.replace(/\s*\(.*\)$/, '')}` : ''}.\n¿Nos confirma su asistencia? Responda *sí* o *no* 😊`;
}

/** ¿Hoy se pueden mandar recordatorios? No domingos ni festivos (Ley 2300 de 2023, por cuidado). */
function canRemindToday(now) {
    if (now.getDay() === 0) return false;
    return !require('../services/festivosColombia').holidayName(A.isoDate(now));
}

/**
 * Manda los recordatorios de las citas de mañana que no se han recordado. Si mañana es lunes (o hay festivo), las del
 * día siguiente hábil salen hoy sábado, así nadie se queda sin recordatorio por el domingo.
 * @returns {Promise<number>} cuántos se enviaron
 */
async function sendReminders({ store, businessKey, card, now, send, events }) {
    if (!canRemindToday(now)) return 0;
    const fechas = [];
    for (let i = 1; i <= 3; i++) {
        const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
        fechas.push(A.isoDate(day));
        if (canRemindToday(day)) break; // el próximo día en que sí se puede recordar se encarga de los siguientes
    }
    let sent = 0;
    for (const iso of fechas) {
        for (const a of appointmentsOn(store, businessKey, iso)) {
            if (a.dayBeforeRemindedAt || !/^\d{7,15}$/.test(String(a.phone || ''))) continue;
            try {
                await send(`${a.phone}@c.us`, reminderText(card, a));
                store.markDayBeforeReminded(businessKey, a.id);
                if (events) events.record(businessKey, 'recordatorio', { jid: `${a.phone}@c.us`, nombre: a.customerName || '', detalle: a.serviceName || '' }, now);
                sent++;
            } catch (e) {
                logger.error(`citasReporte: no se pudo recordar la cita ${a.id}: ${e.message}`);
            }
        }
    }
    return sent;
}

/**
 * Arranca lo programado del negocio de citas (lo llama index.js con flow.startScheduledJobs). Cada minuto revisa si ya
 * es la hora sorteada del día; cada cosa sale una sola vez al día.
 */
function startScheduledJobs(sock, ctx, { notifyOwner, say } = {}) {
    const daily = require('../services/randomDailyTime');
    const store = require('../services/bookingStore');
    const events = require('./citasEventos');
    const businessCard = require('./businessCard');
    const semanal = require('./citasValorSemanal');
    const bk = process.env.BUSINESS_KEY;
    setInterval(() => {
        const now = new Date();
        let card;
        try { card = businessCard.load(); } catch (e) { logger.error(`citasReporte: ficha: ${e.message}`); return; }
        if (!card || !A.citasOf(card)) return;
        if (process.env.CITAS_RECORDATORIOS !== '0' && daily.isDue(ctx, 'citas-recordatorio', now, REMINDER_FROM, REMINDER_TO)) {
            sendReminders({ store, businessKey: bk, card, now, events, send: (jid, text) => say(sock, jid, text, ctx) })
                .then((n) => logger.info(`citasReporte: ${n} recordatorios enviados`))
                .catch((e) => logger.error(`citasReporte: recordatorios: ${e.message}`));
        }
        if (process.env.CITAS_REPORTE !== '0' && daily.isDue(ctx, 'citas-reporte', now, REPORT_FROM, REPORT_TO)) {
            const text = buildDailyReport({ store, businessKey: bk, card, events, now });
            if (text) Promise.resolve(notifyOwner(text)).catch((e) => logger.error(`citasReporte: reporte: ${e.message}`));
        }
        // Reporte semanal de valor (28 dic 2026): domingos en la mañana, el recibo de lo que el asistente le dejó al
        // dueño (citas, confirmaciones, mensajes, plata). Ver v2/citasValorSemanal.js. Se apaga con CITAS_REPORTE_SEMANAL=0.
        if (semanal.isDueNow(ctx, now)) {
            let conv = null;
            try { const c = require('../services/conversationStore').forBusiness(bk); conv = c.exists() ? c : null; } catch (_) { conv = null; }
            let excludeJids = [];
            try { const ns = require('../services/notificationService'); excludeJids = [...ns.getOrdersAdminJids(), ...ns.getBusinessAdminJids(), ...ns.getSystemAdminJids()]; } catch (_) { /* sin admins */ }
            const text = semanal.buildWeeklyValueReport({ events, businessKey: bk, card, now, conv, excludeJids });
            if (text) Promise.resolve(notifyOwner(text)).catch((e) => logger.error(`citasReporte: reporte semanal: ${e.message}`));
            else logger.info('citasReporte: semana sin movimiento, no se envía el reporte semanal');
        }
    }, 60 * 1000);
    logger.info(`citasReporte: recordatorios entre ${REMINDER_FROM} y ${REMINDER_TO}; reporte al dueño entre ${REPORT_FROM} y ${REPORT_TO} (hora al azar cada día); reporte semanal de valor los domingos entre ${semanal.FROM} y ${semanal.TO}`);
}

module.exports = { buildDailyReport, reminderText, sendReminders, canRemindToday, startScheduledJobs };
