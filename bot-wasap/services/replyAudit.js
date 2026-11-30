'use strict';

/**
 * @fileoverview AUDITORÍA DE RESPUESTAS (fase 2, 30 nov 2026): revisa cada respuesta del agente ANTES de enviarla y anota
 * las señales de que algo pudo salir mal, para que la revisión diaria de Johan (services/dailyReview.js, por Telegram)
 * diga QUÉ chats mirar. Así se hace en las empresas grandes de agentes de chat: un programa marca lo sospechoso, una
 * persona lo revisa, y cada error real se vuelve una prueba (ver docs/FASE_2.md).
 *
 * EN FÁCIL: es un "detector de humo". No arregla nada ni cambia lo que se envía; solo apunta "aquí olió raro".
 * TÉRMINOS: "observabilidad" (observability) = poder ver qué pasa adentro del bot en producción; "señal" = una pista
 * barata (una frase, un camino del código) de que hubo un problema.
 *
 * Señales (sin IA, sin costo):
 *  - said_not_available: el bot dijo "no tenemos X" (prueba real 29 nov: "¿qué hay con gomitas?" -> "no tenemos gomitas").
 *  - old_form: se coló el formulario viejo ("¿Cuántas unidades deseas?", "sepáralos por comas", "Escribe *1*").
 *  - ai_down: ese turno lo atendió el menú viejo porque la IA no respondió (sin saldo, sin cuota, caída).
 *  - customer_frustrated: el cliente se mostró molesto o confundido ("no entiendes", "ya te dije", "con una persona").
 *  - empty_reply: el turno terminó sin ninguna respuesta para el cliente.
 *
 * Privacidad (ADR-014): no se guarda lo que escribió el cliente. Solo el tipo de señal y un detalle técnico corto (el
 * producto que el BOT dijo que no hay, o cuál frase del formulario viejo salió).
 */

const { logger } = require('../utils/logger');

const OLD_FORM = [
    [/¿\s*cu[aá]ntas unidades deseas/i, 'pregunta de cantidad'],
    [/sep[aá]ralos por comas/i, 'datos separados por comas'],
    [/escribe \*?\d\*?\s+(para|si)\b/i, 'menú numerado'],
    [/responde con el n[uú]mero/i, 'menú numerado']
];

const FRUSTRATION = [
    [/\bno (me )?entiend(es|e|o)\b|\bno me entendi(ste|ó)\b/i, 'no le entienden'],
    [/\bya te (lo )?dije\b|\bte acabo de decir\b|\botra vez (lo mismo|la misma)\b/i, 'repite lo que ya dijo'],
    [/\b(hablar|comunicar(me)?) con (una |un )?(persona|humano|asesor|alguien)\b|\bpersona real\b|\beres (un )?(robot|bot)\b/i, 'pide una persona'],
    [/\bno sirve\b|\bqu[eé] (fue lo que )?pas[oó]\b|\bpara qu[eé] pregunt/i, 'confundido o molesto']
];

const textOf = (m) => (m && typeof m.content === 'string' ? m.content : (m && m.content && typeof m.content.text === 'string' ? m.content.text : ''));

/**
 * Señales de un turno. Pura (sin archivos), para probarla sola.
 * @param {{ customerText?: string, replies?: Array<{content:any}>, path?: string }} turn
 * @returns {Array<{ type: string, detail: string|null }>}
 */
function signals({ customerText = '', replies = [], path = 'agent' } = {}) {
    const out = [];
    if (path === 'fallback-legacy') {
        out.push({ type: 'ai_down', detail: null });
    } else {
        const texts = (Array.isArray(replies) ? replies : []).map(textOf).filter(Boolean);
        const all = texts.join('\n');
        if (!(Array.isArray(replies) && replies.length)) out.push({ type: 'empty_reply', detail: null });
        const nt = /no tenemos\s+(?:el sabor\s+|la\s+|el\s+)?\*?([^*.\n!?,]{2,30})/i.exec(all);
        if (nt) out.push({ type: 'said_not_available', detail: nt[1].trim().toLowerCase() });
        const old = OLD_FORM.find(([re]) => re.test(all));
        if (old) out.push({ type: 'old_form', detail: old[1] });
    }
    const fr = FRUSTRATION.find(([re]) => re.test(String(customerText || '')));
    if (fr) out.push({ type: 'customer_frustrated', detail: fr[1] });
    return out;
}

/** ¿Se puede escribir en el registro? Nunca en pruebas que no apuntaron el registro a una carpeta temporal. */
function canRecord() {
    if (process.env.REPLY_AUDIT === '0' || !process.env.BUSINESS_KEY) return false;
    const testing = process.env.NODE_ENV === 'test' || process.env.LION_TEST === '1' || /test|tests_sim/i.test(String(process.argv[1] || ''));
    return !testing || !!process.env.SAFETY_EVENTS_STORE_PATH;
}

/**
 * Revisa un turno y anota las señales en safetyEventsStore. Nunca rompe el turno.
 * @returns {Array<{type:string, detail:string|null}>} las señales encontradas (para pruebas y trazas)
 */
function auditTurn({ jid, phase = null, customerText = '', replies = [], path = 'agent' } = {}) {
    let found = [];
    try {
        found = signals({ customerText, replies, path });
        if (!found.length || !canRecord()) return found;
        const store = require('./safetyEventsStore');
        for (const s of found) store.record(process.env.BUSINESS_KEY, { type: s.type, jid, phase, detail: s.detail });
    } catch (e) {
        logger.warn(`replyAudit: no se pudo auditar el turno (${e.message})`);
    }
    return found;
}

module.exports = { signals, auditTurn, _internal: { OLD_FORM, FRUSTRATION, canRecord } };
