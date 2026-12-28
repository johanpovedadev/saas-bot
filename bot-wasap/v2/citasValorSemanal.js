'use strict';

/**
 * @fileoverview REPORTE SEMANAL DE VALOR de la plantilla de citas (28 dic 2026): lo que el asistente le dejó al dueño en
 * la semana, para TODOS los negocios de citas nuevos (odontología, barbería, estética…), no solo para Bri.
 *
 * Pedido de Johan (28 dic 2026, por llamada): vender el resultado y no la herramienta. "Desde el día que lo instalamos
 * hasta hoy llevamos tantos mensajes en tantos chats, y lo que tú dices del dinero recuperado."
 *
 * EN FÁCIL: cada domingo en la mañana el dueño recibe un mensaje corto con el recibo de su semana: cuántas citas agendó
 * el asistente, cuántas recordó y confirmaron, cuántas se movieron de día en vez de perderse, cuántos mensajes respondió
 * y a cuántas personas, cuánta plata valen esas citas y cuánto lleva desde el primer día. Lo aprendido con Bri Pilates
 * (services/pilatesWeeklyValue.js) viene de fábrica: todo en positivo, una línea en cero no sale, semana quieta = no se
 * manda nada, hora al azar en la franja y una sola vez aunque el bot se reinicie.
 *
 * La plata solo sale si el negocio la dio: el precio del servicio en la ficha, o "reporte_valor.valor_por_cita" (ficha o
 * .privado.json), o REPORTE_VALOR_POR_CITA en su .env. Nunca se inventa (services/valorAgente.js).
 * Datos: el registro de eventos de citas (v2/citasEventos.js) y el historial del bot (services/conversationStore.js).
 * Sin nombres ni teléfonos de pacientes: solo números.
 *
 * Se apaga con CITAS_REPORTE_SEMANAL=0. Franja: CITAS_SEMANAL_FROM / CITAS_SEMANAL_TO (10:00 a 10:30 por defecto).
 * TÉRMINOS: métrica de valor entregado (ROI para el dueño). Para recordarlo: "el recibo de lo que ganaste".
 * Prueba: test_reporte_valor_agente.js.
 */

const valor = require('../services/valorAgente');

const FROM = process.env.CITAS_SEMANAL_FROM || '10:00';
const TO = process.env.CITAS_SEMANAL_TO || '10:30';

const { weekRange } = valor;

/** Cómo llama el negocio a sus clientes: un consultorio dice "pacientes". Se puede fijar en ficha.citas.palabra_clientes. */
function palabraClientes(card) {
    const fija = card && card.citas && String(card.citas.palabra_clientes || '').trim();
    if (fija) return fija;
    return /odont|dental|consultorio|m[eé]dic|cl[ií]nica|salud/i.test(`${(card && card.tipo) || ''} ${(card && card.negocio) || ''}`) ? 'pacientes' : 'clientes';
}

/** Lo que vale una cita apuntada ("Limpieza · mar 30 dic 9:00 am"): el precio de su servicio o el valor general. */
function valorDeEvento(card, e, porDefecto) {
    const servicio = String(e.detalle || '').split(' · ')[0];
    return valor.precioServicio(card, servicio) || porDefecto || 0;
}

/**
 * Las cifras reales de la semana.
 * @param {{events:{since:Function}, businessKey:string, card:object, now:Date, conv?:object|null, excludeJids?:string[]}} o
 */
function weekStats({ events, businessKey, card, now, conv = null, excludeJids = [] }) {
    const { start, end } = weekRange(now);
    const ev = (events.since(businessKey, new Date(start)) || []).filter((e) => new Date(e.at).getTime() < end);
    const of = (t) => ev.filter((e) => e.tipo === t);
    const porDefecto = valor.valorPorCita(card);
    const suma = (list) => list.reduce((a, e) => a + valorDeEvento(card, e, porDefecto), 0);
    return {
        start, end,
        agendadas: of('agendo').length,
        valorAgendadas: suma(of('agendo')),
        movidas: of('reagendo').length,
        valorMovidas: suma(of('reagendo')),
        recordadas: of('recordatorio').length,
        confirmaron: of('confirmo').length,
        avisaronNoVienen: of('no_viene').length,
        mensajes: valor.conteoMensajes(conv, { start, end, excludeJids })
    };
}

/** El mensaje para el dueño, o null si la semana no tuvo nada que contar (no se manda nada). */
function buildWeeklyValueReport(o) {
    const s = weekStats(o);
    const card = o.card || {};
    const quienes = palabraClientes(card);
    const plural = (n, uno, varios) => `${valor.miles(n)} ${n === 1 ? uno : varios}`;
    const lines = [];
    if (s.agendadas) lines.push(`📅 Agendé ${plural(s.agendadas, 'cita', 'citas')} por ti.`);
    if (s.recordadas || s.confirmaron) {
        const partes = [];
        if (s.recordadas) partes.push(`Recordé ${plural(s.recordadas, 'cita', 'citas')} el día antes`);
        if (s.confirmaron) partes.push(`${plural(s.confirmaron, quienes.replace(/s$/, ''), quienes)} ${s.confirmaron === 1 ? 'confirmó' : 'confirmaron'}`);
        lines.push(`✅ ${partes.join(' y ')}: así se evitan las inasistencias.`);
    }
    if (s.movidas) lines.push(`🔁 ${plural(s.movidas, 'cita se movió', 'citas se movieron')} de día en vez de perderse.`);
    if (s.avisaronNoVienen) lines.push(`🪑 ${plural(s.avisaronNoVienen, `${quienes.replace(/s$/, '')} avisó`, `${quienes} avisaron`)} a tiempo, y ese espacio quedó libre para otra persona.`);
    const semanaMsgs = valor.textoSemana(s.mensajes);
    if (semanaMsgs) lines.push(`💬 Esta semana: ${semanaMsgs}.`);
    if (!lines.length) return null;
    const dinero = valor.lineaDinero({ agendadas: s.agendadas, valorAgendadas: s.valorAgendadas, salvadas: s.movidas, valorSalvadas: s.valorMovidas });
    if (dinero) lines.push(dinero);
    const desde = valor.lineaDesdeQueEmpezamos(s.mensajes);
    if (desde) lines.push(desde);
    const titulo = `🌟 *Tu semana con tu asistente${card.negocio ? ` — ${card.negocio}` : ''}* (${valor.shortDay(s.start)} al ${valor.shortDay(s.end - 1)})`;
    return [titulo, ...lines, `Yo atiendo el WhatsApp para que tú te dediques a tus ${quienes} 💛 ¡Que tengas una linda semana!`].join('\n');
}

/**
 * Domingos, una vez, a una hora al azar en la franja. Lo arranca v2/citasReporte.js#startScheduledJobs.
 * @returns {boolean} si quedó programado
 */
function isDueNow(ctx, now) {
    if (process.env.CITAS_REPORTE_SEMANAL === '0') return false;
    return require('../services/randomDailyTime').isDue(ctx, 'citas-semana-valor', now, FROM, TO, { days: [0] });
}

module.exports = { buildWeeklyValueReport, weekStats, weekRange, palabraClientes, isDueNow, FROM, TO };
