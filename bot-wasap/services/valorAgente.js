'use strict';

/**
 * @fileoverview Lo que el agente le deja al dueño, en cifras: mensajes respondidos (de la semana y desde que se instaló)
 * y cuánta plata valen las citas que agendó y las que se salvaron. Lo usan los reportes semanales de valor de TODOS los
 * agentes de citas: el de Bri (services/pilatesWeeklyValue.js) y el de la plantilla (v2/citasValorSemanal.js).
 *
 * Pedido de Johan (28 dic 2026, por llamada): "desde el día que lo instalamos hasta hoy llevamos tantos mensajes en
 * tantos chats, y lo que tú dices del dinero recuperado". Viene de la idea de vender el RESULTADO y no la herramienta.
 *
 * EN FÁCIL: es la calculadora del reporte. Cuenta en el historial del bot cuántos mensajes respondió y a cuántas
 * personas distintas, esta semana y desde el primer día. Y si el negocio dijo cuánto vale una cita, multiplica: las
 * citas que agendó el agente valen tanto, y las que se movieron de día en vez de perderse son plata que se quedó.
 *
 * Reglas que cumple:
 *  - Cifras REALES del historial (services/conversationStore.js#replyStats). No cuenta los avisos al dueño ni grupos.
 *  - Si el negocio no dijo cuánto vale una cita, NO se inventa: la línea de plata simplemente no sale.
 *    El valor sale de, en orden: REPORTE_VALOR_POR_CITA (en el .env del negocio), "reporte_valor.valor_por_cita" en
 *    la ficha (o en su .privado.json, para que el precio no quede en el repo público), o el precio del servicio en la
 *    ficha cuando la cita dice qué servicio fue.
 *  - Nada de nombres ni teléfonos de clientes: solo números.
 *  - "Desde que empezamos" es la fecha de la primera respuesta guardada, o AGENTE_INSTALADO_DESDE (AAAA-MM-DD) si el
 *    historial empezó a guardarse después de instalar el bot.
 *
 * TÉRMINOS: es una métrica de "valor entregado" o ROI (retorno de la inversión): cuánto le devuelve el agente al dueño
 * por lo que paga. Para recordarlo: "el recibo de lo que ganaste".
 * Pruebas: test_reporte_valor_agente.js (IA simulada, base temporal).
 */

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

/** 1250 -> "1.250" (sin depender del idioma instalado en el servidor). */
function miles(n) {
    const v = Math.round(Number(n) || 0);
    return String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, '.').replace(/^/, v < 0 ? '-' : '');
}

/** 90000 -> "$90.000". */
function cop(n) { return `$${miles(n)}`; }

function shortDay(ms) {
    const d = new Date(ms);
    return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** Semana que cerró: del domingo anterior (00:00) a este domingo (00:00). `now` es el domingo del reporte. */
function weekRange(now) {
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7).getTime();
    return { start, end };
}

const plural = (n, uno, varios) => `${miles(n)} ${n === 1 ? uno : varios}`;

/** AGENTE_INSTALADO_DESDE=2026-12-03 -> ms de ese día a las 00:00 (hora local). null si no está o no es fecha. */
function instaladoDesdeEnv() {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(process.env.AGENTE_INSTALADO_DESDE || '').trim());
    if (!m) return null;
    const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
    return Number.isFinite(t) ? t : null;
}

/**
 * Mensajes respondidos en la semana y desde el primer día.
 * @param {object} conv  historial del negocio (conversationStore.forBusiness(...)); null = no hay historial
 * @param {{start:number, end:number, excludeJids?:string[]}} o
 * @returns {{semana:{messages:number,chats:number}, total:{messages:number,chats:number}, desde:number|null}|null}
 */
function conteoMensajes(conv, { start, end, excludeJids = [] }) {
    if (!conv || typeof conv.replyStats !== 'function') return null;
    try {
        const semana = conv.replyStats(start, end, excludeJids);
        const total = conv.replyStats(0, end, excludeJids);
        const primera = typeof conv.firstReplyAt === 'function' ? conv.firstReplyAt(excludeJids) : null;
        const env = instaladoDesdeEnv();
        const desde = env !== null ? env : primera;
        return { semana, total, desde };
    } catch (_) {
        return null; // el reporte sale igual, sin estas líneas
    }
}

/**
 * La línea "desde que empezamos". null si no hay nada que contar.
 * Solo sale cuando el total es mayor que lo de la semana (si no, repetiría la misma cifra).
 */
function lineaDesdeQueEmpezamos(c) {
    if (!c || !c.total || !c.total.messages || !c.desde) return null;
    if (c.semana && c.total.messages <= c.semana.messages) return null;
    return `📈 Desde que empezamos (${shortDay(c.desde)}) llevo ${plural(c.total.messages, 'mensaje respondido', 'mensajes respondidos')} en ${plural(c.total.chats, 'chat', 'chats')}.`;
}

/** "142 mensajes respondidos en 23 chats" (de la semana), o '' si no hubo. */
function textoSemana(c) {
    if (!c || !c.semana || !c.semana.messages) return '';
    return `${plural(c.semana.messages, 'mensaje respondido', 'mensajes respondidos')} en ${plural(c.semana.chats, 'chat', 'chats')}`;
}

/**
 * Cuánto vale una cita para este negocio, sin inventar.
 * @param {object} [card] ficha del negocio (v2/businessCard.load())
 * @returns {number|null}
 */
function valorPorCita(card) {
    const env = Number(process.env.REPORTE_VALOR_POR_CITA);
    if (process.env.REPORTE_VALOR_POR_CITA && Number.isFinite(env) && env > 0) return env;
    const f = card && card.reporte_valor && Number(card.reporte_valor.valor_por_cita);
    return Number.isFinite(f) && f > 0 ? f : null;
}

/** Precio de un servicio de la ficha por su nombre (sin tildes ni mayúsculas). null si no tiene precio. */
function precioServicio(card, nombre) {
    const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    const p = ((card && card.productos) || []).find((x) => x && norm(x.nombre) === norm(nombre));
    const v = p ? Number(p.precio) : NaN;
    return Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * La línea de la plata. null si no hay valor configurado o no hay nada que contar.
 * @param {{agendadas:number, valorAgendadas:number, salvadas:number, valorSalvadas:number, unidad?:[string,string]}} o
 */
function lineaDinero({ agendadas = 0, valorAgendadas = 0, salvadas = 0, valorSalvadas = 0, unidad = ['cita', 'citas'] }) {
    const partes = [];
    if (agendadas && valorAgendadas > 0) {
        partes.push(`${agendadas === 1 ? `la ${unidad[0]} que agendé vale` : `las ${miles(agendadas)} ${unidad[1]} que agendé valen`} cerca de ${cop(valorAgendadas)}`);
    }
    if (salvadas && valorSalvadas > 0) {
        partes.push(`${salvadas === 1 ? `la ${unidad[0]} que se movió de día es` : `las ${miles(salvadas)} ${unidad[1]} que se movieron de día son`} ${cop(valorSalvadas)} que se quedaron en tu negocio`);
    }
    if (!partes.length) return null;
    const txt = partes.join(', y ');
    return `💰 ${txt.charAt(0).toUpperCase()}${txt.slice(1)}.`;
}

module.exports = {
    conteoMensajes, lineaDesdeQueEmpezamos, textoSemana, valorPorCita, precioServicio, lineaDinero,
    miles, cop, shortDay, weekRange, instaladoDesdeEnv
};
