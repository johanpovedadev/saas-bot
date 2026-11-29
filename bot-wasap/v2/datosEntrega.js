'use strict';

/**
 * @fileoverview Datos de entrega tomados por el AGENTE (versión 2, 29 nov 2026). Reemplaza, cuando el agente atiende, el
 * "flujo de datos" por pasos fijos del formulario viejo (dirección → nombre → teléfono → pago, con el mensaje largo
 * "sepáralos por comas").
 *
 * EN FÁCIL: cuando el cliente confirma su pedido, el bot mira qué datos YA tiene (los que el cliente dijo en la charla,
 * los de su pedido anterior si ya compró, y su número de WhatsApp) y pregunta TODO lo que falte en UN solo mensaje
 * corto. Si ya tiene todo, muestra el resumen final para que el cliente diga "sí". Así no se pregunta dos veces lo mismo
 * ni se le piden otra vez los datos a quien ya compró (prueba real 28 nov 2026 y pedido de Johan).
 *
 * TÉRMINOS: "relleno previo" (prefill) = completar con datos conocidos; "candados" (guards) = lo que el sistema revisa
 * antes de enviar el pedido (productos válidos, dirección o recogida, nombre, teléfono y pago). El total y los precios
 * siempre los calcula el sistema (checkoutHandler), nunca la IA.
 *
 * Reglas fijas de Mundo Helados que se respetan aquí: nunca se dice cuánto se demora el pedido.
 */

const PHASE = require('../utils/phases');
const { say } = require('../services/bot_core');
const { logger } = require('../utils/logger');

const FIELDS = [
    { key: 'address', label: 'direccion', phase: PHASE.CHECK_DIR },
    { key: 'name', label: 'nombre', phase: PHASE.CHECK_NAME },
    { key: 'telefono', label: 'telefono', phase: PHASE.CHECK_TELEFONO },
    { key: 'paymentMethod', label: 'pago', phase: PHASE.CHECK_PAGO }
];

function profiles() { return require('../services/customerProfileStore'); }

/** Perfil guardado del cliente (último pedido confirmado), o null. Nunca rompe el turno. */
function savedProfile(jid, businessKey = process.env.BUSINESS_KEY) {
    try { return profiles().get(businessKey, jid); } catch (e) { logger.warn(`datosEntrega: sin perfil (${e.message})`); return null; }
}

const isPickupAddress = (a) => /recog|recoge en el local/i.test(String(a || ''));

/** El número de WhatsApp del chat (solo chats normales @c.us; los @lid no traen el número). */
function phoneFromJid(jid) {
    const m = /^(\d{10,13})@c\.us$/.exec(String(jid || ''));
    return m ? m[1] : null;
}

/** Datos guardados utilizables, con nombres claros. */
function savedData(jid) {
    const p = savedProfile(jid);
    if (!p) return null;
    return {
        direccion: p.address && !isPickupAddress(p.address) ? p.address : null,
        nombre: p.name || null,
        telefono: p.phone || null,
        pago: p.paymentMethod || null,
        items: Array.isArray(p.items) ? p.items : [],
        total: p.lastTotal || 0
    };
}

/** Qué datos faltan para poder enviar el pedido. */
function missing(order = {}) {
    return FIELDS.filter((f) => !order[f.key]).map((f) => f.label);
}

/**
 * Completa lo que falte con lo conocido: datos del pedido anterior y el número del chat. Una sola vez por pedido y sin
 * pisar nada que el cliente haya dicho en esta conversación (ni la recogida en el local).
 * @returns {string[]} qué se completó ('telefono_chat' = el número del WhatsApp, no viene del pedido anterior)
 */
function prefill(userSession, jid) {
    userSession.order = userSession.order || {};
    const o = userSession.order;
    if (o._prefillDone) return [];
    o._prefillDone = true;
    const filled = [];
    const s = savedData(jid);
    if (s) {
        if (!o.address && !o.pickup && s.direccion) { o.address = s.direccion; filled.push('direccion'); }
        if (!o.name && s.nombre) { o.name = s.nombre; filled.push('nombre'); }
        if (!o.telefono && s.telefono) { o.telefono = s.telefono; filled.push('telefono'); }
        if (!o.paymentMethod && s.pago) { o.paymentMethod = s.pago; filled.push('pago'); }
    }
    if (!o.telefono) {
        const p = phoneFromJid(jid);
        if (p) { o.telefono = p; filled.push('telefono_chat'); }
    }
    return filled;
}

const ASK = {
    direccion: 'la *dirección* de entrega (o si prefieres, lo recoges en el local)',
    nombre: 'a *nombre de quién* va el pedido',
    telefono: 'un *teléfono* de contacto',
    pago: 'si pagas con *transferencia* o en *efectivo*'
};

function joinEs(parts) {
    if (parts.length <= 1) return parts.join('');
    return `${parts.slice(0, -1).join(', ')} y ${parts[parts.length - 1]}`;
}

/** El mensaje que pide, de una vez y sin formulario, todo lo que falta. */
function askText(faltan) {
    if (faltan.length === 1) return `Para enviarte el pedido solo me falta ${ASK[faltan[0]]} 😊`;
    return `Para enviarte el pedido me falta ${joinEs(faltan.map((f) => ASK[f]))} 😊`;
}

/**
 * Siguiente paso de la entrega cuando atiende el agente: pide lo que falta en un mensaje, o muestra el resumen final.
 * Deja la fase en el primer dato que falta (las fases CHECK_* siguen existiendo para que la IA sepa en qué va).
 */
async function next(T) {
    const { sock, jid, userSession, ctx } = T;
    const filled = prefill(userSession, jid);
    const faltan = missing(userSession.order);
    if (faltan.length) {
        const first = FIELDS.find((f) => f.label === faltan[0]);
        userSession.phase = first.phase;
        const fromBefore = filled.filter((f) => f !== 'telefono_chat');
        const intro = fromBefore.length ? 'Tomé los datos de tu pedido anterior 😊 ' : '';
        await say(sock, jid, `${intro}${askText(faltan)}`, ctx);
        return { asked: faltan };
    }
    const checkout = require('../handlers/checkoutHandler');
    if (filled.some((f) => f !== 'telefono_chat')) {
        await say(sock, jid, 'Te dejé los mismos datos de tu pedido anterior 😊 Si algo cambió, dímelo antes de confirmar.', ctx);
    }
    await checkout.askNextMissingCheckoutField(sock, jid, userSession, ctx);
    return { asked: [] };
}

/**
 * "La misma dirección", "lo mismo de siempre" (datos): copia del pedido anterior el dato pedido.
 * @param {'direccion'|'nombre'|'telefono'|'pago'|'todos'} dato
 * @returns {{ ok: boolean, used: string[] }}
 */
function useSaved(userSession, jid, dato = 'todos') {
    const s = savedData(jid);
    if (!s) return { ok: false, used: [] };
    userSession.order = userSession.order || {};
    const o = userSession.order;
    const want = dato === 'todos' ? ['direccion', 'nombre', 'telefono', 'pago'] : [dato];
    const used = [];
    for (const k of want) {
        if (k === 'direccion' && s.direccion) { o.address = s.direccion; o.pickup = false; used.push(k); }
        if (k === 'nombre' && s.nombre) { o.name = s.nombre; used.push(k); }
        if (k === 'telefono' && s.telefono) { o.telefono = s.telefono; used.push(k); }
        if (k === 'pago' && s.pago) { o.paymentMethod = s.pago; used.push(k); }
    }
    return { ok: used.length > 0, used };
}

/** Líneas para la IA: qué sabe del cliente que vuelve (para entender "la misma", "lo de siempre"). */
function describeForAgent(jid) {
    const s = savedData(jid);
    if (!s) return '';
    const datos = [
        s.direccion ? `dirección: ${s.direccion}` : null,
        s.nombre ? `nombre: ${s.nombre}` : null,
        s.telefono ? `teléfono: ${s.telefono}` : null,
        s.pago ? `pago: ${s.pago}` : null
    ].filter(Boolean).join('; ');
    const pedido = s.items.slice(0, 6).map((i) => `${i.cantidad > 1 ? `${i.cantidad}x ` : ''}${i.nombre}`).join(', ');
    return `\n\nDATOS GUARDADOS DE SU ÚLTIMO PEDIDO (si dice "la misma dirección", "lo mismo", "a nombre del mismo" -> usar_datos_anteriores; ` +
        `si quiere repetir el pedido de la vez pasada -> repetir_ultimo_pedido y después los cambios que pida): ${datos || 'sin datos de entrega'}` +
        `${pedido ? `. Último pedido: ${pedido}` : ''}.`;
}

module.exports = { next, prefill, missing, useSaved, savedData, describeForAgent, askText, phoneFromJid, FIELDS };
