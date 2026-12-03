'use strict';

/**
 * @fileoverview NÚCLEO GENÉRICO del agente de IA para negocios con carrito.
 *
 * Nació extrayendo de handlers/flows/heladeria.agent.js (piloto, 29 sep 2026)
 * todo lo que NO depende del dominio de heladería. Criterio: si una función
 * funcionaría igual para un restaurante o una panadería sin cambiar una
 * línea, vive acá; si necesita saber qué es un "sabor" o un "topping", vive
 * en el plugin del tenant.
 *
 * Qué hace el núcleo, por turno (processMessage):
 *   1. Gate: flag del tenant apagado / fase que el plugin no cubre /
 *      protocolo numérico que las reglas ya resuelven gratis -> devuelve
 *      false SIN tocar nada y el mensaje sigue por el flujo de reglas.
 *   2. Datos sensibles y mensajes masivos, ANTES de que el texto llegue a la IA.
 *   3. UNA llamada a cartAgentAi.decideTurn (function calling obligatorio).
 *      Si la IA no responde -> false, las reglas del tenant responden.
 *   4. Ejecuta las herramientas en un orden estable (primero lo que no mueve
 *      el pedido, al final navegación y aclaraciones).
 *   5. Cierre del turno: el cliente NUNCA queda sin respuesta ni sin saber
 *      qué sigue.
 *
 * Herramientas GENÉRICAS que trae el núcleo (cualquier negocio con carrito):
 *   datos de entrega (dirección, recogida, nombre, teléfono, pago), ir a
 *   pagar, confirmar (con candado de confirmación explícita antes de ENVIAR),
 *   editar/ver carrito, quitar producto, seguir comprando, precios desde el
 *   catálogo, menú, info del local, preguntas, aclaraciones con opciones del
 *   catálogo, escalar a humano (notifyAdminsAboutCustomerIssue, link wa.me),
 *   cancelar, saludar, respuesta breve.
 *
 * Contrato del PLUGIN (lo que cada tenant aporta) - ver createCartAgent().
 */

const PHASE = require('../../utils/phases');
const { say } = require('../../services/bot_core');
const { logger } = require('../../utils/logger');
const { money } = require('../../utils/util');
const checkoutHandler = require('../checkoutHandler');
const menuHandler = require('../modules/menu.handler');
const messageHandler = require('../modules/message.handler');
const adminHandler = require('../modules/admin.handler');
const frustrationService = require('../../services/frustrationService');
const waitingHumanStore = require('../../services/waitingHumanStore');
const unansweredQuestionsStore = require('../../services/unansweredQuestionsStore');
const notificationService = require('../../services/notificationService');
const agentAi = require('../../services/cartAgentAi');
const chatHistory = require('../../lion-chat-readonly');
const conversationStyle = require('../../services/conversationStyle');
const customerMemory = require('../../services/customerMemory');
const escalationPolicy = require('../../services/escalationPolicy');
const conversationWriter = require('../../services/conversationWriter');
const G = require('./grounding');
const datosEntrega = require('../../v2/datosEntrega');
const reglasFijas = require('../../v2/reglasFijas');
const replyAudit = require('../../services/replyAudit');

const { norm } = G;

// Fases de checkout que existen igual en todos los negocios con carrito.
const CHECKOUT_DATA_PHASES = new Set([
    PHASE.CHECK_DIR, PHASE.CHECK_NAME, PHASE.CHECK_TELEFONO, PHASE.CHECK_PAGO, PHASE.FINALIZE_ORDER
]);
const CART_REVIEW_PHASES = [PHASE.CONFIRM_ORDER, PHASE.FINALIZE_ORDER, PHASE.EDIT_CART_SELECTION, PHASE.EDIT_OPTIONS];

// ---------------------------------------------------------------------------
// Carrito (esquema compartido por checkoutHandler, igual en todo tenant)
// ---------------------------------------------------------------------------

function ensureCarrito(userSession) {
    if (!Array.isArray(userSession.carrito)) userSession.carrito = [];
    return userSession.carrito;
}

function hasCartItems(userSession) {
    if (!userSession) return false;
    if (Array.isArray(userSession.carrito) && userSession.carrito.length > 0) return true;
    if (userSession.order && Array.isArray(userSession.order.items) && userSession.order.items.length > 0) return true;
    return false;
}

function cancelOrderAndClearDelivery(userSession) {
    if (userSession.order) {
        userSession.order.items = [];
        delete userSession.order.address;
        delete userSession.order.name;
        delete userSession.order.telefono;
        delete userSession.order.paymentMethod;
        delete userSession.order.deliveryCost;
        delete userSession.order.pickup;
    }
    if (Array.isArray(userSession.carrito)) userSession.carrito = [];
    userSession.phase = PHASE.MENU_PRINCIPAL;
}

/**
 * La IA se quedó sin saldo o sin cuota (geminiGuard lo detecta): se le avisa UNA vez al día al dueño por WhatsApp, para
 * que no se entere por un cliente confundido con el menú antiguo (29 nov 2026). Nunca rompe el turno.
 */
async function alertOwnerIfAiDown(sock, ctx) {
    try {
        const text = require('../../services/geminiGuard').takeOwnerAlert();
        if (!text) return;
        const admins = [...new Set([...notificationService.getOrdersAdminJids(), ...notificationService.getBusinessAdminJids()])];
        for (const a of admins) await say(sock, a, text, ctx);
        logger.warn(`cartAgent: aviso de IA caída enviado a ${admins.length} número(s) del dueño`);
    } catch (e) {
        logger.warn(`cartAgent: no se pudo avisar al dueño de la IA caída (${e.message})`);
    }
}

async function notifyDeliveryQuote(sock, jid, direccion, ctx) {
    try {
        await notificationService.notifyHumanNeeded(sock, ctx, { jid, kind: 'domicilio', address: direccion });
    } catch (e) { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Utilidades de turno que usan núcleo y plugins
// ---------------------------------------------------------------------------

function markPrompted(T) { T.prompted = true; }

function recentHistory(jid) { return chatHistory.getRecentMessages(jid); }

/** Lo que escribió el CLIENTE: el mensaje de este turno + sus mensajes recientes. */
function customerTexts(T) {
    const past = recentHistory(T.jid).filter(m => !m.fromMe).slice(-6).map(m => m.text);
    return [T.text, ...past];
}

function lastBotText(T) {
    const lastBot = [...recentHistory(T.jid)].reverse().find(m => m.fromMe);
    return lastBot ? lastBot.text : '';
}

/**
 * Aclaración con opciones REALES del catálogo: la pregunta de la IA pasa por
 * sanitizeFreeText (sin precios inventados) y cada opción lleva el precio del
 * catálogo, formateado por código. Mientras las opciones estén pendientes, un
 * "1"/"2" suelto del cliente se interpreta contra ESTA lista.
 */
async function sendClarification(T, pregunta, candidates) {
    const { nameOf, priceOf } = T.acc;
    const q = G.sanitizeFreeText(pregunta, 300) || '¿Cuál de estas opciones quieres? 😊';
    let body = q;
    if (candidates && candidates.length) {
        const lines = candidates.map((p, i) => {
            const pr = priceOf(p);
            return `*${i + 1})* ${nameOf(p)}${pr ? ` — ${money(pr)}` : ''}`;
        });
        body += `\n\n${lines.join('\n')}`;
        T.userSession.lastMentionedProducts = candidates.map(nameOf);
        T.userSession._agentPendingOptions = candidates.map(nameOf);
        // Lo que dijo el cliente antes de la aclaración ("quiero 2 jugos naturales"): si después elige una opción
        // ("leche"), la cantidad que ya dijo sigue valiendo (qtyGroundedFor).
        T.userSession._agentPendingOptionsText = T.text;
    }
    await say(T.sock, T.jid, body, T.ctx);
    T.clarified = true;
    markPrompted(T);
}

/**
 * Nivel 2: ni la IA puede resolverlo -> una persona. Reusa el mecanismo que
 * ya existe (el mismo de frustrationService.handleFrustration):
 * notifyAdminsAboutCustomerIssue (admin de PEDIDOS, con link wa.me al chat),
 * fase WAITING_HUMAN, registro compartido para el panel y la pregunta como
 * candidata a FAQ. Solo cambia el texto al cliente (del plugin).
 */
async function escalate(T, motivo) {
    const { sock, jid, userSession, ctx } = T;
    try {
        const why = T.escalationReason ? `${escalationPolicy.REASON_TEXT[T.escalationReason] || T.escalationReason}. ` : '';
        const last = customerTexts(T).slice(0, 3).reverse().map(t => `"${String(t).slice(0, 120)}"`).join(' → ');
        await notificationService.notifyAdminsAboutCustomerIssue(sock, jid, `🤖 Agente IA: ${why}${motivo} | Últimos mensajes del cliente: ${last}`, ctx);
    } catch (e) { logger.error(`[${T.plugin.logTag}] error notificando escalamiento: ${e.message}`); }
    userSession.waitingForHuman = true;
    userSession.phase = PHASE.WAITING_HUMAN;
    userSession.frustrationReason = `Agente IA: ${motivo}`;
    userSession.frustrationTimestamp = Date.now();
    userSession.errorCount = 0;
    userSession._agentMissStreak = 0;
    waitingHumanStore.markWaiting(process.env.BUSINESS_KEY, jid, userSession.frustrationReason);
    try { unansweredQuestionsStore.recordUnanswered(process.env.BUSINESS_KEY, jid, String(T.text).slice(0, 300), userSession.frustrationReason); } catch (_) { /* best-effort */ }
    await say(sock, jid, T.plugin.texts.escalated, ctx);
    T.escalated = true;
    T.ended = true;
}

/**
 * Red de seguridad (services/escalationPolicy): un turno en el que el bot NO le entendió al cliente. Cuenta una vez por
 * turno; al llegar al límite (2 seguidos por defecto) devuelve true y la conversación pasa a la dueña.
 */
function noteMiss(T, why) {
    if (T.plugin.escalationPolicy === false) return false;
    if (!T.missWhy) {
        T.missWhy = why;
        T.userSession._agentMissStreak = (T.userSession._agentMissStreak || 0) + 1;
    }
    return T.userSession._agentMissStreak >= escalationPolicy.missLimit(T.plugin);
}

async function escalateForMisses(T) {
    const n = T.userSession._agentMissStreak;
    T.escalationReason = 'no_entiende';
    await escalate(T, `No le entendió ${n} veces seguidas (la última: ${T.missWhy})`);
}

/** Historial reciente para la IA (resolver "sí"/"el otro" contra lo que preguntó el bot). */
function describeHistory(jid) {
    const recent = recentHistory(jid).slice(-10);
    if (!recent.length) return '(sin mensajes previos)';
    return recent.map(m => {
        const t = String(m.text || '').replace(/\s+/g, ' ').trim();
        return m.fromMe ? `Bot: ${t.length > 380 ? t.slice(0, 380) + '…' : t}` : `Cliente: ${t}`;
    }).join('\n');
}

/** Línea de datos de entrega del estado (igual en todo negocio con checkout). */
function describeDelivery(userSession) {
    const o = userSession.order || {};
    const entrega = o.pickup ? 'RECOGE EN EL LOCAL' : (o.address ? `dirección: ${o.address}` : 'dirección: (falta)');
    return `DATOS DE ENTREGA: ${entrega} | nombre: ${o.name || '(falta)'} | teléfono: ${o.telefono || '(falta)'} | pago: ${o.paymentMethod || '(falta)'}`;
}

/** Líneas genéricas de estado conversacional (opciones pendientes, productos mencionados). */
function describePendingOptions(userSession) {
    const offer = userSession._agentPendingOffer;
    if (offer && offer.producto && Date.now() - (offer.at || 0) <= OFFER_TTL_MS) {
        return `OFERTA PENDIENTE: el bot dio el precio y preguntó "¿Quieres pedir ${offer.producto}? Sí/No". Un sí (aunque traiga sabores/adiciones) = agregar_producto de ${offer.producto} con lo que dijo; otra cosa = atiéndela normal.`;
    }
    if (Array.isArray(userSession._agentPendingOptions) && userSession._agentPendingOptions.length) {
        return `OPCIONES NUMERADAS QUE EL BOT ACABA DE OFRECER (si el cliente responde un número o "la primera"/"la otra", es de ESTA lista): ${userSession._agentPendingOptions.map((n, i) => `${i + 1}) ${n}`).join('  ')}`;
    }
    return null;
}

/**
 * Qué hacer DESPUÉS de dar un precio (solo si el plugin activó `intent`):
 *   - null: nada (hay un producto en armado, la IA ya lo agregó en este turno,
 *     o lo consultado no es un producto pedible, ej. un topping).
 *   - start: el cliente lo pidió explícito ("quiero / para pedir una X").
 *   - confirm: solo preguntó el precio de UN producto -> "¿Quieres pedir X? Sí/No".
 *   - choose: preguntó por varios -> lista numerada "¿cuál te preparo?".
 */
function priceOfferPlan(T, items) {
    const intent = T.plugin.intent;
    if (!intent || !items.length) return null;
    if (T.plugin.hooks.hasItemInProgress(T.userSession)) return null;
    const buy = G.classifyBuyIntent(T.text);
    if ((T.callNames || []).includes(intent.addTool)) {
        // La IA quiso agregar el producto, pero el cliente SOLO preguntó el
        // precio: se le confirma primero (el agregar se descarta este turno).
        if (buy !== 'price') return null;
        T.priceOnlyTurn = true;
    }
    if (CHECKOUT_DATA_PHASES.has(T.userSession.phase) || T.userSession.phase === PHASE.CONFIRM_ORDER) return null;
    const orderable = new Set(T.plugin.catalog.orderable(T.ctx));
    const pedibles = items.filter(p => orderable.has(p));
    if (!pedibles.length) return null;
    if (pedibles.length > 1) return { kind: 'choose', items: pedibles.slice(0, 6) };
    return { kind: buy === 'order' ? 'start' : 'confirm', items: pedibles };
}

// Una oferta "¿Quieres pedir X?" vale para la respuesta inmediata del cliente
// (con margen por si se demora en contestar).
const OFFER_TTL_MS = 30 * 60 * 1000;

/**
 * Respuesta a la oferta pendiente, resuelta con código ANTES de la IA: un
 * "sí"/"dale" arranca el producto ofrecido y un "no"/"no gracias" se responde
 * con calidez sin perder la conversación. Cualquier otra cosa ("sí pero de
 * fresa", "no, mejor la copa") la decide la IA, que ve la oferta en el estado.
 */
function freshOffer(plugin, userSession) {
    const offer = userSession._agentPendingOffer;
    if (!plugin.intent || !offer || !offer.producto || Date.now() - (offer.at || 0) > OFFER_TTL_MS) return null;
    return plugin.hooks.hasItemInProgress(userSession) ? null : offer;
}
function decisionForPendingOffer(plugin, userSession, text) {
    const offer = freshOffer(plugin, userSession);
    if (!offer) return null;
    const answer = G.classifyYesNo(text);
    if (answer === 'yes') {
        return { calls: [{ name: plugin.intent.addTool, args: { producto: offer.producto, ...(offer.sabores ? { sabores: offer.sabores } : {}) } }], usage: {}, latencyMs: 0, model: 'offer-yes' };
    }
    if (answer === 'no') {
        return { calls: [{ name: 'responder_breve', args: { texto: plugin.intent.texts.offerDeclined } }], usage: {}, latencyMs: 0, model: 'offer-no' };
    }
    return null;
}

/** "Nombre | $precio" de todo el catálogo cargado (productos, sabores, toppings): fuente de cifras del redactor. */
function catalogLines(plugin, ctx) {
    try {
        const acc = G.catalogAccessors(plugin.fields);
        return (ctx && Array.isArray(ctx.productsCache) ? ctx.productsCache : []).map(p => `${acc.nameOf(p)} | $${acc.priceOf(p)}`);
    } catch (_) { return []; }
}

/** Registro para la revisión diaria (services/safetyNet.js; no hace nada con SAFETY_NET apagada). Nunca lanza. */
function safetyEvent(type, jid, phase, detail) {
    try { require('../../services/safetyNet').recordEvent(type, jid, phase, detail); } catch (_) { /* best-effort */ }
}

/** Fuente de verdad para las respuestas libres: la del plugin o, por defecto, el catálogo. */
function answerSources(T) {
    if (typeof T.plugin.hooks.answerSources === 'function') return T.plugin.hooks.answerSources(T);
    const { nameOf, priceOf } = T.acc;
    return T.plugin.catalog.orderable(T.ctx).map(p => `${nameOf(p)} | $${priceOf(p)} | ${p.Descripcion || p.descripcion || ''}`).join('\n');
}

// ---------------------------------------------------------------------------
// Herramientas GENÉRICAS (declaración + ejecutor)
// ---------------------------------------------------------------------------

const S = { type: 'STRING' };
const SA = { type: 'ARRAY', items: { type: 'STRING' } };
const INT = { type: 'INTEGER' };
const obj = (properties, required) => ({ type: 'OBJECT', properties, ...(required ? { required } : {}) });

/**
 * Declaraciones por defecto. El plugin puede reemplazar la `description` de
 * cualquiera (vocabulario de su rubro) sin tocar el ejecutor.
 */
const CORE_TOOL_DECLARATIONS = {
    quitar_producto_del_carrito: { name: 'quitar_producto_del_carrito', description: 'Quita un producto ya agregado al carrito (o cancela el que se está armando).',
        parameters: obj({ producto: { ...S, description: 'Nombre exacto del producto a quitar.' } }, ['producto']) },
    cambiar_cantidad_en_pedido: { name: 'cambiar_cantidad_en_pedido', description: 'El producto YA está en el pedido y el cliente corrige o repite cuántos quiere en TOTAL ("son 2, no 3", "2 jugos no 1", "mejor 3", "solo uno"). No uses quitar ni agregar para eso.',
        parameters: obj({
            producto: { ...S, description: 'Nombre exacto del producto que ya está en el pedido.' },
            cantidad: { ...INT, description: 'Cuántos quiere en TOTAL de ese producto (0 = ninguno).' }
        }, ['producto', 'cantidad']) },
    seguir_comprando: { name: 'seguir_comprando', description: 'El cliente quiere agregar más productos (sin nombrar cuál todavía).' },
    ir_a_pagar: { name: 'ir_a_pagar', description: 'El cliente quiere pagar / terminar el pedido / ver el total para pagar.' },
    confirmar_pedido: { name: 'confirmar_pedido', description: 'El cliente confirma lo que el bot le preguntó: en CONFIRM_ORDER confirma el carrito (pasa a datos de entrega); en FINALIZE_ORDER confirma y ENVÍA el pedido final.' },
    editar_pedido: { name: 'editar_pedido', description: 'El cliente quiere editar/corregir el pedido (quitar productos).' },
    ver_carrito: { name: 'ver_carrito', description: 'El cliente quiere ver qué lleva pedido hasta ahora.' },
    fijar_direccion: { name: 'fijar_direccion', description: 'Dirección de entrega a domicilio.', parameters: obj({ direccion: S }, ['direccion']) },
    fijar_recogida_en_local: { name: 'fijar_recogida_en_local', description: 'El cliente recoge el pedido en el local (sin domicilio).' },
    fijar_nombre: { name: 'fijar_nombre', description: 'Nombre de quien recibe el pedido.', parameters: obj({ nombre: S }, ['nombre']) },
    fijar_telefono: { name: 'fijar_telefono', description: 'Teléfono de contacto.', parameters: obj({ telefono: S }, ['telefono']) },
    fijar_metodo_pago: { name: 'fijar_metodo_pago', description: 'Método de pago. Nequi/Daviplata/Bancolombia/QR = transferencia.',
        parameters: obj({ metodo: { type: 'STRING', format: 'enum', enum: ['efectivo', 'transferencia'] } }, ['metodo']) },
    // Versión 2 (29 nov 2026): cliente que vuelve. "La misma dirección" / "lo mismo de la vez pasada".
    usar_datos_anteriores: { name: 'usar_datos_anteriores', description: 'El cliente dice que use sus datos de la vez pasada: "la misma dirección", "a nombre del mismo", "lo mismo de siempre" (datos de entrega). Solo si en el estado aparecen DATOS GUARDADOS.',
        parameters: obj({ dato: { type: 'string', enum: ['direccion', 'nombre', 'telefono', 'pago', 'todos'] } }, ['dato']) },
    repetir_ultimo_pedido: { name: 'repetir_ultimo_pedido', description: 'El cliente quiere repetir su pedido de la vez pasada ("lo mismo de la otra vez", "lo de siempre"). Agrega ese pedido al carrito; si pide cambios ("pero con fresa", "sin el queso", "y una malteada"), llama DESPUÉS las herramientas de esos cambios.' },
    informar_precios: { name: 'informar_precios', description: 'El cliente pregunta cuánto vale uno o varios productos. El sistema responde con el precio REAL del catálogo.',
        parameters: obj({ productos: { ...SA, description: 'Nombres exactos de productos.' }, sabor: { ...S, description: 'Si preguntó por un sabor ("litro de fresa"), el sabor tal cual.' } }, ['productos']) },
    mostrar_menu: { name: 'mostrar_menu', description: 'Mostrar el menú porque el cliente lo pide o no sabe qué pedir.' },
    info_local: { name: 'info_local', description: 'Dirección del local y horarios de atención.' },
    responder_pregunta: { name: 'responder_pregunta', description: 'Responder una pregunta del cliente (ingredientes, qué trae un producto, horarios, domicilio, tiempos, pagos). La respuesta sale de las FAQs y el menú reales.',
        parameters: obj({ pregunta: { ...S, description: 'La pregunta del cliente, reformulada clara y completa.' } }, ['pregunta']) },
    preguntar_aclaracion: { name: 'preguntar_aclaracion', description: 'Pedir una aclaración cuando hay AMBIGÜEDAD REAL (varios candidatos). No adivinar.',
        parameters: obj({
            pregunta: { ...S, description: 'Pregunta corta y cálida, SIN precios.' },
            opciones: { ...SA, description: 'Nombres exactos del catálogo entre los que debe elegir (el sistema agrega los precios reales).' }
        }, ['pregunta']) },
    escalar_a_humano: { name: 'escalar_a_humano', description: 'Pasar el chat a la dueña SOLO si el cliente pide hablar con una persona/la dueña, o si se nota frustrado o a punto de irse (queja, enojo, demora, reclamo de pago). Una pregunta que no sabes NO es motivo: usa responder_pregunta.',
        parameters: obj({ motivo: S }, ['motivo']) },
    cancelar_pedido: { name: 'cancelar_pedido', description: 'El cliente quiere cancelar TODO el pedido (vaciar carrito y datos).' },
    saludar: { name: 'saludar', description: 'El cliente saluda. Si ya hay un pedido en curso NO lo reinicia: saluda corto y se sigue donde iba (para empezar de cero está cancelar_pedido).' },
    responder_breve: { name: 'responder_breve', description: 'Respuesta corta para charla/agradecimientos o mensajes que no requieren acción. Sin precios.',
        parameters: obj({ texto: S }, ['texto']) }
};

// Orden de ejecución dentro de un turno: primero lo que no mueve el estado
// del pedido (saludo, respuestas), luego datos de entrega, luego el armado del
// producto (el plugin ubica sus herramientas entre 5 y 8), y al final la
// navegación (pagar/confirmar) y las aclaraciones - así el ÚLTIMO mensaje que
// ve el cliente es siempre lo que falta responder.
const CORE_EXEC_ORDER = {
    escalar_a_humano: 0, saludar: 1, cancelar_pedido: 2, responder_pregunta: 3, responder_breve: 3, informar_precios: 3,
    fijar_recogida_en_local: 4, fijar_direccion: 4, fijar_nombre: 4, fijar_telefono: 4, fijar_metodo_pago: 4,
    usar_datos_anteriores: 4, repetir_ultimo_pedido: 4,
    quitar_producto_del_carrito: 5, cambiar_cantidad_en_pedido: 5,
    mostrar_menu: 8, info_local: 8,
    ver_carrito: 9, seguir_comprando: 9, editar_pedido: 9, ir_a_pagar: 9,
    confirmar_pedido: 10, preguntar_aclaracion: 11
};
// Desde este orden en adelante, los productos simples pendientes se agregan
// antes de ejecutar (el mensaje de navegación ya muestra el carrito).
const NAVIGATION_ORDER = 8;
const NAVIGATING_TOOLS = ['ir_a_pagar', 'confirmar_pedido', 'ver_carrito', 'editar_pedido'];

/**
 * EFECTOS de cada herramienta. Candado del núcleo, igual para todo tenant:
 * una herramienta que toca PLATA (precio/total/cobro), DATOS DEL CLIENTE o el
 * ESTADO FINAL del pedido tiene que traer un `ground(args, T)` que valide sus
 * argumentos contra datos reales ANTES de ejecutarse. createCartAgent se
 * niega a arrancar si un plugin declara una así sin `ground` (falla cerrado:
 * un negocio nuevo no puede olvidarse del candado).
 */
const SENSITIVE_EFFECTS = new Set(['money', 'customer_data', 'order_final']);
const CORE_TOOL_EFFECTS = {
    fijar_direccion: ['customer_data'], fijar_nombre: ['customer_data'], fijar_telefono: ['customer_data'],
    fijar_metodo_pago: ['customer_data', 'money'], fijar_recogida_en_local: ['order_state'],
    confirmar_pedido: ['order_final'], cancelar_pedido: ['order_final'], quitar_producto_del_carrito: ['order_state'],
    cambiar_cantidad_en_pedido: ['order_state'],
    usar_datos_anteriores: ['customer_data'], repetir_ultimo_pedido: ['order_state'],
    editar_pedido: ['order_state'], ir_a_pagar: ['order_state'], seguir_comprando: [], ver_carrito: [],
    informar_precios: [], mostrar_menu: [], info_local: [], responder_pregunta: [], preguntar_aclaracion: [],
    escalar_a_humano: [], saludar: [], responder_breve: []
};

/**
 * Validaciones del núcleo para sus herramientas sensibles. Devuelven
 * { ok: true } o { ok: false, reason, reply? } (reply = lo que se le dice al
 * cliente en vez de guardar un dato que él no dio).
 */
const CORE_GROUNDS = {
    // Regla de Johan (20 nov 2026): a la dueña SOLO si el cliente la pide o se nota frustrado / a punto de irse. Lo demás
    // lo sigue atendiendo el bot y la pregunta le llega a la dueña en su informe (services/escalationPolicy).
    escalar_a_humano(args, T) {
        if (T.plugin.escalationPolicy === false) return { ok: true };
        const d = escalationPolicy.shouldEscalate(customerTexts(T));
        if (d.ok) return { ok: true, args: { ...args, razon: d.reason } };
        try { unansweredQuestionsStore.recordUnanswered(process.env.BUSINESS_KEY, T.jid, String(T.text).slice(0, 300), `Sin escalar: ${String(args.motivo || '').slice(0, 120)}`); } catch (_) { /* best-effort */ }
        return { ok: false, reason: 'sin frustración ni pedido de persona: el bot sigue atendiendo', reply: (T.plugin.texts && T.plugin.texts.noEscalation) || 'Eso no lo resuelvo por aquí, pero ya le dejé la nota a la dueña para que lo revise 🙏 ¿Te ayudo con algo más mientras tanto?' };
    },
    fijar_nombre(args, T) {
        return G.nameGrounded(args.nombre, customerTexts(T)) ? { ok: true } : { ok: false, reason: `nombre "${args.nombre}" no escrito por el cliente` };
    },
    fijar_telefono(args, T) {
        const digits = String(args.telefono || '').replace(/[^0-9]/g, '');
        if (digits.length < 7 || digits.length > 13) return { ok: true }; // el ejecutor ya pide que lo repita
        return G.phoneGrounded(digits, customerTexts(T)) ? { ok: true } : {
            ok: false, reason: `teléfono ${digits} no escrito por el cliente`,
            reply: '📞 ¿Me confirmas tu número de teléfono? Escríbemelo completo, por favor.'
        };
    },
    fijar_direccion(args, T) {
        const dir = String(args.direccion || '').trim();
        if (dir.length < 5) return { ok: true }; // el ejecutor ya pide la dirección completa
        return G.addressGrounded(dir, customerTexts(T)) ? { ok: true } : {
            ok: false, reason: `dirección "${dir}" no escrita por el cliente`,
            reply: '📍 ¿Me escribes la dirección de entrega completa? (ej: Calle 10 #20-30, barrio)'
        };
    },
    fijar_metodo_pago(args, T) {
        if (G.paymentGrounded(args.metodo, T.text, lastBotText(T))) return { ok: true };
        // "¿Y para pagar con tarjeta?" (prueba real 30 nov 2026): se respondía "¿Qué te provoca hoy?". Se le dice qué
        // formas de pago hay, sin escoger una por él.
        const card = /\b(tarjeta|dat[aá]fono|cr[eé]dito|d[eé]bito|visa|mastercard)\b/i.test(String(T.text || ''));
        return {
            ok: false, reason: `método de pago "${args.metodo}" no dicho por el cliente`,
            reply: card ? '💳 Por ahora recibimos *transferencia* (Nequi, Daviplata, Bancolombia) o *efectivo*. ¿Con cuál te queda mejor?' : undefined
        };
    },
    // Repetir el pedido de la VEZ PASADA solo si el cliente lo pidió así (prueba real 30 nov 2026: "¿y mi pedido?" se
    // tomó como "repite el anterior" y se confirmó un pedido viejo en vez del que estaba armando).
    repetir_ultimo_pedido(args, T) {
        if (/\b(lo|la|el|los|las) mism[oa]s?\b|lo de siempre|el de siempre|repet\w*|otra vez lo|(la|el) (vez|dia|día) pasad[oa]|(pedido|orden) (anterior|pasad[oa])|la [uú]ltima vez|igual (que|a) (la|el|lo)|de nuevo (lo|el|la)/i.test(String(T.text || ''))) return { ok: true };
        return {
            ok: false, reason: 'el cliente no pidió repetir el pedido de la vez pasada',
            reply: hasCartItems(T.userSession) ? undefined : '🙏 No tengo un pedido abierto tuyo en este momento. ¿Quieres que te repita el de la vez pasada, o me dices qué querías y te lo armo?'
        };
    },
    // Solo se usan datos que de verdad están guardados del pedido anterior de ESE chat (nunca inventados por la IA).
    usar_datos_anteriores(args, T) {
        const s = datosEntrega.savedData(T.jid);
        const key = args.dato === 'todos' ? null : args.dato;
        const map = { direccion: 'direccion', nombre: 'nombre', telefono: 'telefono', pago: 'pago' };
        if (s && (key ? s[map[key]] : (s.direccion || s.nombre || s.telefono || s.pago))) return { ok: true };
        const what = { direccion: 'una dirección', nombre: 'un nombre', telefono: 'un teléfono', pago: 'una forma de pago' }[key] || 'datos';
        return { ok: false, reason: `no hay ${what} guardados de un pedido anterior`, reply: `Todavía no tengo ${what} tuya guardada de otro pedido 🙏 ¿Me la escribes, por favor?` };
    },
    // confirmar_pedido y cancelar_pedido validan dentro de su ejecutor
    // (resumen final ya en pantalla + confirmación explícita / intención
    // explícita de cancelar) porque su candado depende de la fase del turno.
    confirmar_pedido: () => ({ ok: true }),
    cancelar_pedido: () => ({ ok: true }),
    cambiar_cantidad_en_pedido(args, T) {
        const n = parseInt(args.cantidad, 10);
        if (Number.isInteger(n) && n >= 0 && n <= 100 && (n === 0 || G.qtyIsGrounded(n, T.text))) return { ok: true };
        return {
            ok: false, reason: `cantidad ${args.cantidad} no dicha por el cliente ("${T.text}")`,
            reply: `🤔 ¿Cuántas *${String(args.producto || 'unidades').slice(0, 60)}* quieres en total?`
        };
    }
};

/**
 * ¿La cantidad `n` la dijo el cliente? En su mensaje, o (si está eligiendo una de las opciones que el bot acaba de
 * ofrecer) en el mensaje que llevó a esa aclaración: "quiero 2 jugos naturales" -> "¿agua o leche?" -> "leche" = 2
 * (5 nov 2026, Mundo Helados: se anotaba 1).
 */
function qtyGroundedFor(n, productName, T) {
    if (G.qtyIsGrounded(n, T.text)) return true;
    const offered = (T.pendingBefore || []).some(o => norm(o) === norm(productName));
    return offered && !!T.pendingOptionsText && G.qtyIsGrounded(n, T.pendingOptionsText);
}

/** "14:00" -> "2:00 pm". */
function hour12(hhmm) {
    const [h, m] = String(hhmm).split(':').map(Number);
    const suffix = h >= 12 ? 'pm' : 'am';
    return `${((h + 11) % 12) + 1}:${String(m || 0).padStart(2, '0')} ${suffix}`;
}

/** Dos líneas son "la misma" si son el mismo producto con las mismas opciones (sabores, toppings, notas) y precio. */
function sameLine(a, b) {
    return a.codigo === b.codigo && a.nombre === b.nombre && (Number(a.precio) || 0) === (Number(b.precio) || 0) &&
        (a.observaciones || '') === (b.observaciones || '') &&
        JSON.stringify(a.sabores || []) === JSON.stringify(b.sabores || []) &&
        JSON.stringify(a.toppings || []) === JSON.stringify(b.toppings || []);
}

/**
 * El mismo producto con las mismas opciones va en UNA línea (5 nov 2026, Mundo Helados: "1x Jugos Naturales Leche" y
 * "2x Jugos Naturales Leche" en dos líneas y el cliente corrigiendo "son 2, no 3"). Recalcula el subtotal.
 */
function mergeIdenticalLines(userSession) {
    const carrito = ensureCarrito(userSession);
    const out = [];
    for (const it of carrito) {
        const same = out.find(o => sameLine(o, it));
        if (same) {
            same.cantidad = (Number(same.cantidad) || 1) + (Number(it.cantidad) || 1);
            if (same.subtotal !== undefined) same.subtotal = (Number(same.precio) || 0) * same.cantidad;
        } else out.push(it);
    }
    if (out.length !== carrito.length) carrito.splice(0, carrito.length, ...out);
    return carrito;
}

/** order.items refleja el carrito (misma sincronización idempotente que editar_pedido / handleCartSummary). */
function syncOrderItems(userSession) {
    if (!Array.isArray(userSession.carrito) || !userSession.order || !Array.isArray(userSession.order.items)) return;
    if (!userSession.order.items.some(i => i._fromCarrito)) return;
    const existing = userSession.order.items.filter(i => !i._fromCarrito);
    userSession.order.items = existing.concat(userSession.carrito.map(item => ({
        codigo: item.codigo, nombre: item.nombre, precio: item.precio || 0, cantidad: item.cantidad || 1,
        sabores: [...(item.sabores || [])], toppings: [...(item.toppings || [])], observaciones: item.observaciones || '', _fromCarrito: true
    })));
}

const CORE_EXECUTORS = {
    async cambiar_cantidad_en_pedido(args, T) {
        const { sock, jid, userSession, ctx } = T;
        const n = parseInt(args.cantidad, 10);
        const target = norm(args.producto);
        const carrito = mergeIdenticalLines(userSession);
        const matches = carrito.filter(it => norm(it.nombre) === target || (target.length >= 4 && norm(it.nombre).includes(target)));
        if (!matches.length) { await say(sock, jid, `🤔 No veo *${String(args.producto || '').slice(0, 60)}* en tu pedido.`, ctx); T.cartChanged = true; return; }
        const distinctNames = [...new Set(matches.map(m => m.nombre))];
        if (distinctNames.length > 1) {
            await sendClarification(T, '¿De cuál cambio la cantidad?', distinctNames.map(nm => ({ NombreProducto: nm })));
            return;
        }
        // Varias líneas del mismo producto con distintas opciones (ej. dos copas con sabores distintos): no se adivina
        // cuál cambia; se abre la edición del pedido.
        if (matches.length > 1) {
            await say(sock, jid, `🤔 Tienes *${matches[0].nombre}* con opciones distintas. Dime cuál quitas o cambias:`, ctx);
            await CORE_EXECUTORS.editar_pedido({}, T);
            return;
        }
        const item = matches[0];
        if (n === 0) {
            carrito.splice(carrito.indexOf(item), 1);
            syncOrderItems(userSession);
            await say(sock, jid, `🗑️ Se quitó *${item.nombre}* de tu pedido.`, ctx);
            T.cartChanged = true;
            return;
        }
        item.cantidad = n;
        if (item.subtotal !== undefined) item.subtotal = (Number(item.precio) || 0) * n;
        syncOrderItems(userSession);
        await say(sock, jid, `✏️ Listo: *${n}x ${item.nombre}* - *${money((Number(item.precio) || 0) * n)}*`, ctx);
        T.cartChanged = true;
    },

    async quitar_producto_del_carrito(args, T) {
        const { sock, jid, userSession, ctx, plugin } = T;
        // Primero: ¿es el producto que se está armando ahora mismo?
        if (await plugin.hooks.cancelItemInProgress(T, args.producto)) {
            T.cartChanged = true;
            return;
        }
        const target = norm(args.producto);
        const carrito = ensureCarrito(userSession);
        const matches = carrito.filter(it => norm(it.nombre) === target || (target.length >= 4 && norm(it.nombre).includes(target)));
        if (!matches.length) { await say(sock, jid, `🤔 No veo *${String(args.producto || '').slice(0, 60)}* en tu pedido.`, ctx); T.cartChanged = true; return; }
        const distinctNames = [...new Set(matches.map(m => m.nombre))];
        if (distinctNames.length > 1) {
            await sendClarification(T, '¿Cuál de estos quito?', distinctNames.map(n => ({ NombreProducto: n })));
            return;
        }
        // Mismo ajuste que checkoutHandler.handleEditPhase: se quita del
        // carrito y de order.items (si ya se había sincronizado).
        const item = matches[matches.length - 1];
        carrito.splice(carrito.indexOf(item), 1);
        if (userSession.order && Array.isArray(userSession.order.items)) {
            const idx = userSession.order.items.findIndex(i => i._fromCarrito && i.nombre === item.nombre);
            if (idx >= 0) userSession.order.items.splice(idx, 1);
        }
        await say(sock, jid, `🗑️ Se quitó *${item.nombre}* de tu pedido.`, ctx);
        T.cartChanged = true;
    },

    async seguir_comprando(args, T) {
        const { sock, jid, userSession, ctx, plugin } = T;
        if (userSession.phase === plugin.postAddPhase) {
            await plugin.hooks.continueShoppingFromPostAdd(T);
        } else if (userSession.phase === PHASE.CONFIRM_ORDER) {
            await checkoutHandler.handleConfirmOrderChoice(sock, jid, '2', userSession, ctx);
        } else {
            await say(sock, jid, plugin.texts.askWhatElse, ctx);
        }
        markPrompted(T);
    },

    async ir_a_pagar(args, T) {
        const { sock, jid, userSession, ctx, plugin } = T;
        const inProgress = plugin.hooks.itemInProgressName(userSession);
        if (inProgress) {
            await say(sock, jid, `🙌 Antes de pagar terminemos tu *${inProgress}*:`, ctx);
            await plugin.hooks.reshowCurrentStep(T);
            markPrompted(T);
            return;
        }
        if (userSession.phase === PHASE.CONFIRM_ORDER) return CORE_EXECUTORS.confirmar_pedido(args, T);
        if (CHECKOUT_DATA_PHASES.has(userSession.phase)) { T.checkoutNeedsAdvance = true; return; }
        plugin.hooks.clearInProgress(userSession);
        await checkoutHandler.handleCartSummary(sock, jid, userSession, ctx);
        markPrompted(T);
    },

    async confirmar_pedido(args, T) {
        const { sock, jid, userSession, ctx, plugin } = T;
        const phase = userSession.phase;
        if (phase === PHASE.FINALIZE_ORDER) {
            // Irreversible (envía el pedido real): solo si el cliente ya tenía
            // el resumen final en pantalla ANTES de este mensaje.
            if (T.startPhase !== PHASE.FINALIZE_ORDER) { T.checkoutNeedsAdvance = true; return; }
            // Segundo candado (replay real): la IA tomó "Ya te la escribí"
            // como confirmación y el pedido se habría enviado. Para ENVIAR el
            // pedido el mensaje tiene que ser una confirmación explícita.
            if (!G.isExplicitConfirmation(T.text)) {
                logger.warn(`[${plugin.logTag}] ${jid} confirmar_pedido bloqueado: "${T.text}" no es una confirmación explícita`);
                await say(sock, jid, '🙏 Antes de enviar tu pedido necesito tu confirmación: escribe *1* o *sí* si todo está correcto, o *2* para editar.', ctx);
                markPrompted(T);
                return;
            }
            await checkoutHandler.handleFinalizeOrder(sock, jid, '1', userSession, ctx);
            T.checkoutAdvanced = true;
            markPrompted(T);
            return;
        }
        if (phase === PHASE.CONFIRM_ORDER) {
            const o = userSession.order || {};
            // La dirección que el propio cliente dictó (fijar_direccion) no se
            // vuelve a pedir; la que capturó el captador pasivo sí se
            // reconfirma, igual que en el flujo de reglas.
            if (plugin.datosPorAgente) {
                await datosEntrega.next(T);
            } else if (o.pickup || T.addressSetThisTurn || (o.address && userSession._agentAddressFromCustomer === o.address)) {
                await checkoutHandler.askNextMissingCheckoutField(sock, jid, userSession, ctx);
            } else {
                await checkoutHandler.handleConfirmOrderChoice(sock, jid, '1', userSession, ctx);
            }
            T.checkoutAdvanced = true;
            markPrompted(T);
            return;
        }
        if (phase === plugin.postAddPhase) return CORE_EXECUTORS.ir_a_pagar(args, T);
        if (CHECKOUT_DATA_PHASES.has(phase)) { T.checkoutNeedsAdvance = true; return; }
        // "Confirmado" sin ningún pedido abierto (prueba real 30 nov 2026: el pedido se había borrado): decirlo claro y
        // ofrecer armarlo, nunca "¿Qué te provoca hoy?" como si no hubiera pasado nada.
        if (!hasCartItems(userSession) && !plugin.hooks.hasItemInProgress(userSession)) {
            await say(sock, jid, '🙏 No tengo un pedido abierto tuyo en este momento. ¿Me dices qué querías y te lo armo de una? Si es lo mismo de la vez pasada, dime *"lo mismo de la otra vez"*.', ctx);
            markPrompted(T);
            return;
        }
        // En cualquier otra fase "confirmar" no tiene un significado propio:
        // se deja que el cierre del turno vuelva a mostrar el paso actual.
    },

    async editar_pedido(args, T) {
        const { sock, jid, userSession, ctx, plugin } = T;
        if (!hasCartItems(userSession)) { await say(sock, jid, plugin.texts.emptyCart, ctx); markPrompted(T); return; }
        if (userSession.phase === PHASE.FINALIZE_ORDER) {
            await checkoutHandler.handleFinalizeOrder(sock, jid, '2', userSession, ctx);
            markPrompted(T);
            return;
        }
        // startEditCart necesita order.items sincronizado con el carrito - la
        // misma sincronización idempotente que hace handleCartSummary.
        if (Array.isArray(userSession.carrito)) {
            const existing = ((userSession.order && userSession.order.items) || []).filter(i => !i._fromCarrito);
            userSession.order = userSession.order || {};
            userSession.order.items = existing.concat(userSession.carrito.map(item => ({
                codigo: item.codigo, nombre: item.nombre, precio: item.precio || 0, cantidad: item.cantidad || 1,
                sabores: [...(item.sabores || [])], toppings: [...(item.toppings || [])], observaciones: item.observaciones || '', _fromCarrito: true
            })));
        }
        await checkoutHandler.startEditCart(sock, jid, userSession, ctx);
        markPrompted(T);
    },

    async ver_carrito(args, T) {
        const { sock, jid, userSession, ctx, plugin } = T;
        if (plugin.hooks.hasItemInProgress(userSession)) {
            await plugin.hooks.showCartWhileBuilding(T);
            return;
        }
        await checkoutHandler.handleCartSummary(sock, jid, userSession, ctx);
        markPrompted(T);
    },

    async usar_datos_anteriores(args, T) {
        const r = datosEntrega.useSaved(T.userSession, T.jid, args.dato || 'todos');
        if (!r.ok) return;
        if (r.used.includes('direccion')) { T.addressSetThisTurn = true; T.userSession._agentAddressFromCustomer = T.userSession.order.address; }
        T.checkoutNeedsAdvance = true;
    },

    async repetir_ultimo_pedido(args, T) {
        const { sock, jid, userSession, ctx, plugin } = T;
        const profile = (() => { try { return require('../../services/customerProfileStore').get(process.env.BUSINESS_KEY, jid); } catch (_) { return null; } })();
        if (!profile) { await sendClarification(T, 'No encuentro un pedido anterior tuyo 🙏 Dime qué te provoca hoy y te lo armo.', null); return; }
        const cart = require('../modules/recurringCustomer').buildRepeatCart(profile, plugin.catalog.products(ctx));
        if (!cart.items.length) { await say(sock, jid, 'Lo que pediste la última vez ya no está disponible 😅 Dime qué te provoca hoy.', ctx); markPrompted(T); return; }
        const notes = [];
        for (const c of cart.changed) notes.push(`💲 El precio de *${c.nombre}* cambió: antes ${money(c.antes)}, ahora ${money(c.ahora)}.`);
        for (const m of cart.missing) notes.push(`⚠️ *${m}* ya no está disponible, lo dejé fuera.`);
        if (notes.length) await say(sock, jid, notes.join('\n'), ctx);
        const carrito = ensureCarrito(userSession);
        for (const it of cart.items) carrito.push({ ...it });
        T.cartChanged = true;
    },

    async fijar_direccion(args, T) {
        const { sock, jid, userSession, ctx } = T;
        const dir = String(args.direccion || '').trim();
        // Replay real: la IA llegó a tomar "s1 s2 s3" (códigos de opciones
        // reenviados) como dirección. Un dato de entrega que no tiene forma
        // de dirección no se guarda: se pregunta.
        const looksLikeCodes = /^([st]\d{1,2}[\s,]*)+$/i.test(dir);
        const onlyDigits = /^[\d\s+-]+$/.test(dir);
        if (dir.length < 5 || looksLikeCodes || onlyDigits || !/[a-záéíóúñ]{2,}/i.test(dir)) {
            await sendClarification(T, '📍 ¿Me escribes la dirección de entrega completa? (ej: Calle 10 #20-30, barrio)', null);
            return;
        }
        userSession.order = userSession.order || {};
        userSession.order.address = dir.charAt(0).toUpperCase() + dir.slice(1);
        userSession.order.pickup = false;
        userSession._agentAddressFromCustomer = userSession.order.address;
        T.addressSetThisTurn = true;
        if (userSession.pendingDomicilioQuery) {
            userSession.pendingDomicilioQuery = false;
            await notifyDeliveryQuote(sock, jid, userSession.order.address, ctx);
            await say(sock, jid, `📍 ¡Gracias! Ya estoy validando el valor del domicilio para *${userSession.order.address}* con mi equipo, en un momento te confirmamos. Mientras tanto, ¡sigamos con tu pedido! 😊`, ctx);
        } else if (!CHECKOUT_DATA_PHASES.has(userSession.phase) && userSession.phase !== PHASE.CONFIRM_ORDER) {
            await say(sock, jid, `📍 Anoté tu dirección: *${userSession.order.address}*.`, ctx);
        }
        T.checkoutNeedsAdvance = true;
    },

    async fijar_recogida_en_local(args, T) {
        const { sock, jid, userSession, ctx } = T;
        userSession.order = userSession.order || {};
        const already = !!userSession.order.pickup;
        userSession.order.pickup = true;
        userSession.order.address = 'Recoge en el local';
        userSession.order.deliveryCost = 0;
        T.addressSetThisTurn = true;
        if (!already && !CHECKOUT_DATA_PHASES.has(userSession.phase) && userSession.phase !== PHASE.CONFIRM_ORDER) {
            await say(sock, jid, '👍 Anotado — cuando termines tu pedido lo recoges en el local, sin domicilio.', ctx);
        }
        T.checkoutNeedsAdvance = true;
    },

    async fijar_nombre(args, T) {
        const nombre = String(args.nombre || '').trim();
        if (nombre.length < 2 || /\d{3,}/.test(nombre)) return;
        T.userSession.order = T.userSession.order || {};
        T.userSession.order.name = nombre;
        T.checkoutNeedsAdvance = true;
    },

    async fijar_telefono(args, T) {
        const digits = String(args.telefono || '').replace(/[^0-9]/g, '');
        if (digits.length < 7 || digits.length > 13) {
            await sendClarification(T, '📞 Ese número no me cuadra, ¿me lo escribes de nuevo? (mínimo 7 dígitos)', null);
            return;
        }
        T.userSession.order = T.userSession.order || {};
        T.userSession.order.telefono = digits;
        T.checkoutNeedsAdvance = true;
    },

    async fijar_metodo_pago(args, T) {
        const { sock, jid, userSession, ctx } = T;
        const metodo = args.metodo === 'transferencia' ? 'transferencia' : (args.metodo === 'efectivo' ? 'efectivo' : null);
        if (!metodo) return;
        if (userSession.phase === PHASE.CHECK_PAGO) {
            // Mismo handler de siempre: manda el QR si es transferencia y
            // muestra el resumen final.
            await checkoutHandler.handleEnterPaymentMethod(sock, jid, metodo, userSession, ctx);
            T.checkoutAdvanced = true;
            markPrompted(T);
            return;
        }
        userSession.order = userSession.order || {};
        userSession.order.paymentMethod = metodo;
        T.checkoutNeedsAdvance = true;
    },

    async mostrar_menu(args, T) {
        const { sock, jid, userSession, ctx, plugin } = T;
        if (T.greeted) return; // la bienvenida de este mismo turno ya mandó el menú
        await plugin.hooks.sendMenu(T);
        if (!plugin.hooks.hasItemInProgress(userSession) && !CHECKOUT_DATA_PHASES.has(userSession.phase) && userSession.phase !== PHASE.CONFIRM_ORDER) {
            userSession.phase = PHASE.SELECCION_OPCION;
            await say(sock, jid, plugin.texts.menuShown, ctx);
            markPrompted(T);
        }
    },

    async informar_precios(args, T) {
        const { nameOf, priceOf } = T.acc;
        const pool = T.plugin.catalog.priceable(T.ctx);
        const items = [];
        const notFound = [];
        for (const n of (Array.isArray(args.productos) ? args.productos : []).slice(0, 8)) {
            const r = G.resolveIn(pool, n, T.acc);
            if (r.item) items.push(r.item);
            else if (r.ambiguous) items.push(...r.ambiguous.slice(0, 5));
            else notFound.push(String(n).slice(0, 40));
        }
        const unique = [...new Set(items)];
        const offer = priceOfferPlan(T, unique);
        // Sabor que nombró ("un litro de fresa"): se confirma que existe o se dice claro que hoy no hay.
        let flavor = null;
        if (args.sabor && typeof T.plugin.hooks.checkFlavor === 'function') {
            const f = T.plugin.hooks.checkFlavor(String(args.sabor).slice(0, 40), T);
            if (f && f.name) flavor = f.name;
            else if (f && f.missing) {
                await say(T.sock, T.jid, `😕 Hoy no tenemos *${String(args.sabor).slice(0, 40)}*.${f.available && f.available.length ? `\nLos sabores de hoy son: ${f.available.join(', ')}.` : ''}`, T.ctx);
            }
        }
        if (offer && offer.kind === 'choose') {
            // Varios productos pedibles: precios numerados + "¿cuál te preparo?"
            // (un "1"/"la primera" se resuelve contra ESTA lista).
            await sendClarification(T, T.plugin.intent.texts.chooseAfterPrice, offer.items);
        } else if (unique.length) {
            // Respuesta directa y fácil (Johan, 20 nov 2026): "el litro vale 24 mil, cualquier sabor vale lo mismo". Si
            // vuelve a preguntar lo mismo, no quedó claro: se repite con amabilidad ("¡Claro que sí!"), nunca "como te decía",
            // que suena a regaño (Johan: el bot es vendedor y ayuda, no hace sentir mal a nadie).
            const asked = new Set(T.userSession._pricesAsked || []);
            const note = (p) => (typeof T.plugin.hooks.priceNote === 'function' ? T.plugin.hooks.priceNote(p) : '');
            let msg;
            if (unique.length === 1) {
                const p = unique[0];
                const again = asked.has(nameOf(p));
                const n = note(p);
                msg = `💰 ${again ? '¡Claro que sí! 😊 ' : ''}*${nameOf(p)}*${flavor ? ` de *${flavor}*` : ''} vale *${money(priceOf(p))}*${n ? ` (${n})` : ''}.`;
            } else {
                msg = `💰 Precios:\n\n${unique.map(p => { const n = note(p); return `• *${nameOf(p)}* — ${money(priceOf(p))}${n ? ` (${n})` : ''}`; }).join('\n')}`;
            }
            await say(T.sock, T.jid, msg, T.ctx);
            T.userSession._pricesAsked = [...new Set([...asked, ...unique.map(nameOf)])].slice(-20);
            T.userSession.lastMentionedProducts = unique.map(nameOf);
        }
        if (notFound.length) await say(T.sock, T.jid, `😅 No encontré *${notFound.join(', ')}* en el menú.`, T.ctx);
        if (!offer) return;
        if (offer.kind === 'start') {
            // "Para pedir una X, ¿cuánto vale?": lo pidió explícito -> se arranca.
            await T.agentExecutors[T.plugin.intent.addTool]({ producto: nameOf(offer.items[0]) }, T);
        } else if (offer.kind === 'confirm') {
            // Solo preguntó el precio: se confirma, nunca se deja suelto.
            const name = nameOf(offer.items[0]);
            T.userSession._agentPendingOffer = { producto: name, sabores: flavor ? [flavor] : undefined, at: Date.now() };
            await say(T.sock, T.jid, T.plugin.intent.texts.confirmAfterPrice(name, flavor), T.ctx);
            markPrompted(T);
        }
    },

    async info_local(args, T) {
        // handleDireccionOption deja al cliente en el menú inicial (es la opción 3 del menú). Si preguntó por el horario
        // a mitad de un pedido, se conserva su fase: si no, su siguiente "2" ("ir a pagar") se leía como la opción 2
        // del menú (encargos) y el pedido que llevaba quedaba huérfano.
        const faseAntes = T.userSession.phase;
        await menuHandler.handleDireccionOption(T.sock, T.jid, T.userSession, T.ctx);
        if (faseAntes !== PHASE.SELECCION_OPCION && faseAntes !== PHASE.BROWSE_IMAGES) T.userSession.phase = faseAntes;
        // "¿A qué horas paso?" con un pedido armado antes de abrir: la hora de hoy, no solo el horario general.
        const opens = hasCartItems(T.userSession) ? require('../../utils/businessHours').opensLaterToday() : null;
        if (opens) await say(T.sock, T.jid, `🕑 Hoy abrimos a las *${hour12(opens)}*: desde esa hora puedes pasar por tu pedido 😊`, T.ctx);
    },

    async responder_pregunta(args, T) {
        const { sock, jid, userSession, ctx, plugin } = T;
        const pregunta = String(args.pregunta || T.text).slice(0, 400);
        // Valor del domicilio: nunca lo sabe la IA ni las FAQs (varía por
        // zona) - mismo manejo de siempre: pedir dirección / avisar al equipo.
        if (/\b(domicilio|env[ií]o|delivery)\b/i.test(pregunta) && /\b(cu[aá]nto|valor|precio|cuesta|cobran|vale)\b/i.test(pregunta)) {
            const dir = userSession.order && !userSession.order.pickup && userSession.order.address;
            if (dir) {
                await notifyDeliveryQuote(sock, jid, dir, ctx);
                await say(sock, jid, `📍 ¡Ya estoy validando el valor del domicilio para *${dir}* con mi equipo, en un momento te confirmamos. Mientras tanto, sigamos con tu pedido! 😊`, ctx);
            } else {
                userSession.pendingDomicilioQuery = true;
                await say(sock, jid, '📍 Para saber el valor del domicilio necesito tu dirección — ¿cuál es?', ctx);
                markPrompted(T);
            }
            return;
        }
        const rawAnswer = await plugin.hooks.answerQuestion(pregunta, T);
        // Candado de RESPUESTAS LIBRES: toda cifra (volumen, peso, porciones,
        // tiempo, precio) tiene que estar en la fuente de verdad del tenant
        // (catálogo + FAQs). Las oraciones con cifras inventadas se quitan;
        // si no queda nada verdadero que decir, es "no tengo el dato".
        let answer = rawAnswer;
        if (rawAnswer) {
            const g = G.groundAnswerClaims(rawAnswer, answerSources(T));
            if (g.dropped.length) logger.warn(`[${plugin.logTag}] ${jid} respuesta con cifras que no están en el catálogo/FAQs, descartado: ${g.dropped.join(' | ').slice(0, 300)}`);
            answer = g.text;
        }
        // La respuesta "no sé" legítima escala; una respuesta NEGATIVA
        // legítima ("no tenemos agua sola, pero hay jugos...") no. Replay
        // real: con el agente, que manda MÁS preguntas por acá, confundir las
        // dos escalaba preguntas normales.
        const admitsNoData = !answer ||
            /no\s+(tengo|manejo|cuento\s+con|dispongo\s+de)\s+(ese|esa|el|la|esta|este)?\s*(dato|informaci[oó]n|precio)/i.test(answer) ||
            /no\s+estoy\s+(muy\s+)?segur/i.test(answer) ||
            /\bno\s+(lo\s+)?s[ée]\b/i.test(answer) ||
            /(conect|comunic|pas)\w*\s+(con\s+)?(una\s+persona|alguien|el\s+equipo|mi\s+equipo)/i.test(answer);
        if (admitsNoData) {
            await escalate(T, `No supe responder: "${pregunta}"`);
            return;
        }
        userSession.lastMentionedProducts = plugin.hooks.extractMentionedProducts(answer, ctx);
        userSession.lastBotReply = answer.slice(0, 300);
        await say(sock, jid, `😊 ${answer}`, ctx);
    },

    async preguntar_aclaracion(args, T) {
        const { nameOf } = T.acc;
        const opts = [];
        const all = T.plugin.catalog.clarifiable(T.ctx);
        const orderable = T.plugin.catalog.orderable(T.ctx);
        for (const o0 of (Array.isArray(args.opciones) ? args.opciones : []).slice(0, 10)) {
            // La IA a veces copia el código de la lista ("S1 Lulo"): al cliente se le muestra el nombre, nunca el código.
            const o = String(o0).replace(/^[ST]\d{1,2}[.:)\s-]+/i, '').trim() || String(o0);
            // Primero coincidencia EXACTA en todo el catálogo; después
            // producto por similitud. Si no es nada del catálogo se muestra
            // como texto, SIN precio - replay real: la IA ofreció variantes
            // que no existían y el código las "resolvía" a productos con otro
            // precio.
            const exact = all.find(p => norm(nameOf(p)) === norm(o));
            let item = exact || null;
            if (!item) {
                const r = G.resolveIn(orderable, o, T.acc);
                if (r.item) item = r.item;
            }
            if (!item) item = { NombreProducto: G.sanitizeFreeText(String(o), 60), _soloTexto: true };
            if (!opts.some(x => norm(nameOf(x)) === norm(nameOf(item)))) opts.push(item);
        }
        // Volver a hacer la MISMA pregunta = el bot no le entendió la respuesta (el bucle que hace cancelar).
        if (escalationPolicy.isRepeatedQuestion(args.pregunta, lastBotText(T)) && noteMiss(T, 'volvió a hacer la misma pregunta')) {
            await escalateForMisses(T);
            return;
        }
        // Nivel 2 automático: 4 turnos seguidos de aclaraciones sin que el
        // cliente pueda avanzar = algo que la IA no está logrando resolver.
        if (!T.countedClarify) {
            T.countedClarify = true;
            T.userSession._agentClarifyStreak = (T.userSession._agentClarifyStreak || 0) + 1;
        }
        if (T.userSession._agentClarifyStreak >= 4) {
            await escalate(T, 'Tres aclaraciones seguidas sin poder resolver el pedido');
            return;
        }
        await sendClarification(T, args.pregunta, opts);
    },

    async escalar_a_humano(args, T) {
        T.escalationReason = args.razon || null;
        await escalate(T, String(args.motivo || 'El cliente necesita a una persona').slice(0, 200));
    },

    async cancelar_pedido(args, T) {
        const { sock, jid, userSession, ctx, plugin } = T;
        // Vaciar el pedido completo solo con una intención explícita de cancelar.
        if (!/\b(cancel\w*|anul\w*|borr\w*|vac[ií]\w*|olvid\w*|ya no (lo )?quiero|no quiero nada|d[eé]jalo as[ií]|mejor no)\b/i.test(T.text)) {
            await sendClarification(T, '¿Quieres cancelar todo el pedido? Si es así escríbeme *cancelar* 🙏', null);
            return;
        }
        cancelOrderAndClearDelivery(userSession);
        plugin.hooks.clearInProgress(userSession);
        plugin.hooks.resetPluginState(userSession);
        userSession.phase = PHASE.SELECCION_OPCION;
        await say(sock, jid, plugin.texts.orderCancelled, ctx);
        T.ended = true;
    },

    async saludar(args, T) {
        const { sock, jid, userSession, ctx, plugin } = T;
        // Saludo A MITAD de un pedido (29 nov 2026, pedido real: "se equivoca, vuelve y saluda"): el cliente solo está
        // siendo amable o retomando la charla. NO se reinicia nada - ni la fase, ni el producto que se está armando,
        // ni el carrito ni los datos de entrega. Un saludo corto y se sigue donde iba. Para empezar de cero está
        // cancelar_pedido.
        if (hasCartItems(userSession) || plugin.hooks.hasItemInProgress(userSession)) {
            if (typeof plugin.hooks.greetShort === 'function') await plugin.hooks.greetShort(T);
            else await say(sock, jid, '¡Hola! 😊', ctx);
            T.greeted = true;
            // Si el saludo vino solo (sin otra herramienta en el turno), se le recuerda en qué va el pedido.
            if (T.callCount <= 1) {
                if (plugin.hooks.hasItemInProgress(userSession)) await plugin.hooks.showCartWhileBuilding(T);
                else await say(sock, jid, 'Seguimos con tu pedido, lo tengo guardado 😊 ¿Qué más te anoto o te ayudo a terminarlo?', ctx);
                markPrompted(T);
            }
            return;
        }
        // Sin pedido en curso: vuelve a la fase inicial y muestra la bienvenida (mismo comportamiento que el saludo en
        // handler.js). Solo "hola": el resto del mensaje (si traía un pedido) lo manejan las otras herramientas que la
        // IA llamó en este mismo turno.
        userSession.phase = plugin.flow.getInitialPhase();
        userSession.errorCount = 0;
        plugin.hooks.resetPluginState(userSession);
        // Saludo CON pedido ("hola, quiero una copa..."): un saludo corto y
        // directo al pedido - no el menú de bienvenida con opciones numeradas
        // (feedback de la dueña de Mundo Helados, 3 oct 2026: "si el bot no le
        // responde a las personas de una... no pega").
        if (T.callCount > 1 && typeof plugin.hooks.greetShort === 'function') {
            plugin.hooks.clearInProgress(userSession);
            await plugin.hooks.greetShort(T);
            T.greeted = true;
            return;
        }
        await plugin.flow.showWelcome(sock, jid, ctx, 'hola');
        markPrompted(T);
        T.greeted = true;
    },

    async responder_breve(args, T) {
        // El texto libre de la IA nunca puede afirmar que CAMBIÓ algo del
        // pedido ("ya te quité...", "te anoté...") - los cambios solo los hace
        // una herramienta real, y su propio mensaje lo confirma. Una frase así
        // en texto libre sería una promesa sin respaldo en el carrito.
        const claimsAction = /\b(ya\s+)?(agregu[eé]|anot[eé]|quit[eé]|elimin[eé]|borr[eé]|cambi[eé]|ajust[eé]|modifiqu[eé]|actualic[eé]|organic[eé]|separ[eé]|puse|dej[eé]\s+(listo|anotad|los|las|lo|la)|he\s+(quitado|agregado|anotado|eliminado|cambiado|borrado|ajustado|puesto)|no\s+(agregar[eé]|pondr[eé])|qued[oó]\s+(anotad|agregad|quitad|registrad|ajustad|list))/i;
        // Prueba real (20 nov 2026): "Ya te ajusté los sabores para que cada litro sea diferente" sin que nada cambiara.
        // UNA sola pregunta por mensaje (lo que le gustó a la dueña de Mundo Helados: el bot le seguía el hilo con una
        // pregunta corta, no con varias). Se queda la primera.
        let asked = false;
        // Corto (3 dic 2026, cliente real de Mundo Helados: "esto es mucho texto"): máximo 2 frases.
        const texto = G.sanitizeFreeText(args.texto, 220)
            .split(/(?<=[.!?])\s+/).filter(s => !claimsAction.test(s))
            .filter(s => { if (!/\?\s*\S{0,3}$/.test(s)) return true; if (asked) return false; asked = true; return true; })
            .slice(0, 2)
            .join(' ').trim();
        if (!texto) return;
        await say(T.sock, T.jid, texto, T.ctx);
    }
};

// ---------------------------------------------------------------------------
// Cierre del turno
// ---------------------------------------------------------------------------

/**
 * Productos simples (sin personalización) pedidos en este turno. Se agregan
 * con la función del plugin (addPlainItem). Si justo después viene una
 * navegación (ir a pagar, confirmar...), o si hay un producto a medio armar,
 * solo se anotan con una línea - el resumen o el paso pendiente que sigue ya
 * muestra el carrito completo.
 */
async function flushPlainAdds(T, navigatingNext) {
    const { sock, jid, userSession, ctx, plugin } = T;
    const { nameOf } = T.acc;
    if (!T.plainAdds.length) return;
    // Candado de PLATA: el precio de lo que entra al carrito se recalcula
    // desde el catálogo real (por código), sin importar qué haya armado el
    // plugin; un producto que no está en el catálogo no entra.
    const catalog = plugin.catalog.orderable(ctx);
    const { codeOf, priceOf } = T.acc;
    const adds = [];
    for (const r of T.plainAdds.splice(0)) {
        // El mismo objeto del catálogo (lo normal: el plugin lo resolvió de
        // ahí) o, si el plugin armó una copia, el producto con el mismo
        // código. Un producto sin código en el catálogo solo entra por identidad.
        const real = r && r.product && (catalog.find(p => p === r.product) ||
            catalog.find(p => codeOf(p) && codeOf(p) === codeOf(r.product)));
        if (!real) { logger.warn(`[${plugin.logTag}] ${jid} producto fuera del catálogo descartado: ${r && r.product && nameOf(r.product)}`); continue; }
        const cantidad = Number.isInteger(r.cantidad) && r.cantidad >= 1 && r.cantidad <= 100 ? r.cantidad : 1;
        adds.push({ ...r, product: real, precio: priceOf(real), cantidad });
    }
    if (!adds.length) return;
    for (const r of adds) {
        plugin.hooks.addPlainItem(userSession, r);
        if (r.notas) {
            const carrito = ensureCarrito(userSession);
            carrito[carrito.length - 1].observaciones = r.notas;
        }
    }
    mergeIdenticalLines(userSession);
    const lineas = adds.map(r => `• ${r.cantidad}x ${nameOf(r.product)}${r.notas ? ` (${r.notas})` : ''} - *${money(r.precio * r.cantidad)}*`).join('\n');
    const building = plugin.hooks.hasItemInProgress(userSession);
    if (building || navigatingNext) {
        await say(sock, jid, `📝 Anoté:\n\n${lineas}`, ctx);
        if (building && !T.prompted && !navigatingNext) { await plugin.hooks.reshowCurrentStep(T); markPrompted(T); }
    } else {
        // Mismo cierre que el flujo de reglas al agregar (fase post-compra + opciones).
        userSession.pendingVoiceGuided = null;
        userSession.phase = plugin.postAddPhase;
        userSession.awaitingField = null;
        userSession.errorCount = 0;
        await say(sock, jid, `${plugin.texts.addedHeader}\n\n${lineas}`, ctx);
        await plugin.hooks.sendPostAddOptions(T);
        markPrompted(T);
    }
}

/**
 * Siguiente paso de los datos de entrega. Con `plugin.datosPorAgente` (versión 2) los pide el agente en un solo mensaje
 * y usa lo que ya sabe (v2/datosEntrega.js); si no, el paso de siempre del formulario (checkoutHandler).
 */
async function advanceCheckout(T) {
    if (T.plugin.datosPorAgente) return datosEntrega.next(T);
    return checkoutHandler.askNextMissingCheckoutField(T.sock, T.jid, T.userSession, T.ctx);
}

async function closeTurn(T) {
    const { sock, jid, userSession, ctx, plugin } = T;
    if (T.ended) return;

    await flushPlainAdds(T, false);

    // El negocio cierra lo que el turno dejó a medias y no necesita al cliente (heladería: sin número explícito, la
    // cantidad es 1 y no se pregunta "¿cuántas unidades?" - pedido de Johan, 29 nov 2026).
    if (typeof plugin.hooks.settleTurn === 'function') await plugin.hooks.settleTurn(T);

    // En el resumen del carrito (CONFIRM_ORDER), mandar los datos de entrega
    // equivale a confirmar el carrito ("adelantó la dirección").
    if (T.checkoutNeedsAdvance && !T.checkoutAdvanced && T.startPhase === PHASE.CONFIRM_ORDER && userSession.phase === PHASE.CONFIRM_ORDER && T.addressSetThisTurn) {
        await advanceCheckout(T);
        T.checkoutAdvanced = true;
        markPrompted(T);
    }

    // Datos de entrega recibidos en plena etapa de checkout: pedir el
    // siguiente que falte (o mostrar el resumen final).
    if (T.checkoutNeedsAdvance && !T.checkoutAdvanced && CHECKOUT_DATA_PHASES.has(userSession.phase)) {
        await advanceCheckout(T);
        markPrompted(T);
    }

    // En post-compra, mandar datos de entrega (nombre, teléfono, "lo recojo",
    // pago...) es avanzar hacia pagar: se muestra el resumen del pedido en vez
    // de repetir las mismas opciones (replay real: el cliente mandaba sus
    // datos uno por uno y el bot le repetía "1) Seguir comprando...").
    if (T.checkoutNeedsAdvance && !T.prompted && T.startPhase === plugin.postAddPhase &&
        userSession.phase === plugin.postAddPhase && !plugin.hooks.hasItemInProgress(userSession) && hasCartItems(userSession)) {
        await checkoutHandler.handleCartSummary(sock, jid, userSession, ctx);
        markPrompted(T);
    }

    if (T.cartChanged && !T.prompted) {
        if (CART_REVIEW_PHASES.includes(userSession.phase)) {
            await checkoutHandler.handleCartSummary(sock, jid, userSession, ctx);
        } else if (ensureCarrito(userSession).length) {
            userSession.phase = plugin.postAddPhase;
            await plugin.hooks.sendPostAddOptions(T);
        } else {
            userSession.phase = PHASE.SELECCION_OPCION;
            await say(sock, jid, plugin.texts.cartNowEmpty, ctx);
        }
        markPrompted(T);
    }

    // Si en este turno solo se respondió algo (pregunta, charla, un dato) y
    // hay un paso pendiente, se vuelve a mostrar ese paso SIN perder nada -
    // el cliente nunca queda sin saber qué sigue.
    if (!T.prompted) {
        const phase = userSession.phase;
        if (plugin.hooks.hasItemInProgress(userSession) && plugin.isBuildingPhase(phase)) {
            await plugin.hooks.reshowCurrentStep(T);
        } else if (phase === plugin.postAddPhase && T.sentSomething()) {
            await plugin.hooks.sendPostAddOptions(T);
        } else if (phase === PHASE.CONFIRM_ORDER && T.sentSomething()) {
            await checkoutHandler.handleCartSummary(sock, jid, userSession, ctx);
        } else if (CHECKOUT_DATA_PHASES.has(phase) && phase !== PHASE.FINALIZE_ORDER) {
            await advanceCheckout(T);
        } else if (phase === PHASE.FINALIZE_ORDER && T.sentSomething() === false) {
            await advanceCheckout(T);
        }
    }

    // Regla dura: el cliente nunca queda sin respuesta.
    if (!T.sentSomething()) {
        const phase = userSession.phase;
        if (phase === PHASE.CONFIRM_ORDER || phase === PHASE.EDIT_CART_SELECTION || phase === PHASE.EDIT_OPTIONS) {
            await checkoutHandler.handleCartSummary(sock, jid, userSession, ctx);
        } else if (phase === plugin.postAddPhase) {
            await plugin.hooks.sendPostAddOptions(T);
        } else {
            await say(sock, jid, plugin.texts.idlePrompt, ctx);
        }
    }
}

const isQuestion = (m) => typeof m.content === 'string' && /\?/.test(m.content);

/**
 * Orden de lo que ve el cliente (5 nov 2026, replay de Mundo Helados: "¿De qué sabores?" salía ANTES de "Anoté el
 * jugo", y "¿agua o leche?" y "¿de qué sabores?" iban en el mismo turno):
 *  - lo que informa va primero y la PREGUNTA al final (es lo que el cliente tiene que contestar);
 *  - si el turno trae una aclaración, esa es la única pregunta: el paso del producto en armado se vuelve a mostrar en
 *    el turno siguiente (el cierre del turno lo re-muestra).
 */
function orderForCustomer(messages, T) {
    const questions = messages.filter(isQuestion);
    if (questions.length === 0) return messages;
    const drop = (T && T.clarified && questions.length > 1) ? new Set(questions.slice(0, -1)) : new Set();
    const kept = messages.filter((m) => !drop.has(m));
    // Con imágenes o archivos (el menú con fotos) se respeta el orden del flujo: solo se quita la pregunta de más.
    if (kept.some((m) => typeof m.content !== 'string')) return kept;
    return kept.filter((m) => !isQuestion(m)).concat(kept.filter(isQuestion));
}

/**
 * Envía los mensajes retenidos del turno, presentados por el plugin. Siempre
 * envía algo si hubo mensajes (si el plugin falla, van tal cual): el cliente
 * nunca se queda sin respuesta por culpa de la presentación.
 */
async function flushOutbox(T, realSock, outbox, turnStartIso) {
    const { jid, ctx, plugin } = T;
    if (ctx.__agentBufferingJids) ctx.__agentBufferingJids.delete(jid);
    if (!outbox.length) {
        if (!T.escalated) replyAudit.auditTurn({ jid, phase: T.userSession && T.userSession.phase, customerText: T.text, replies: [] });
        return;
    }
    let final = outbox;
    try {
        const presented = plugin.hooks.present(outbox.map(m => ({ ...m })), T);
        if (Array.isArray(presented) && presented.length) final = orderForCustomer(presented, T);
    } catch (e) {
        logger.error(`[${plugin.logTag}] ${jid} error presentando la respuesta, se envía tal cual: ${e.message}`);
    }
    // Tono del cliente (corto si va de afán, de usted si es formal): solo cortesía, nunca datos del pedido.
    if (plugin.styleAdaptation !== false) {
        try {
            const style = conversationStyle.detectStyle(customerTexts(T));
            if (T.userSession) T.userSession.estiloCliente = style;
            const adapted = conversationStyle.adaptMessages(final, style, { customerText: T.text });
            if (Array.isArray(adapted) && adapted.length) final = adapted;
        } catch (e) {
            logger.warn(`[${plugin.logTag}] ${jid} no se pudo ajustar el tono, se envía tal cual: ${e.message}`);
        }
    }
    // El historial registró el texto crudo (say lo anota al "enviar"): se
    // reemplaza por lo que el cliente de verdad va a ver.
    try { chatHistory.removeBotMessagesSince(jid, turnStartIso); } catch (_) { /* best-effort */ }
    try { await require('../../services/bot_core').sendTypingIndicator(realSock, jid); } catch (_) { /* opcional */ }
    // El volteo (services/conversationWriter): la IA escribe la respuesta como vendedor con los datos verdaderos del
    // sistema; lo estructurado (resumen, total, pago, imágenes) va tal cual. Si algo no cuadra, va la versión segura.
    if (!T.escalated && conversationWriter.enabled(plugin)) {
        try {
            const biz = process.env.BUSINESS_KEY;
            const style = (T.userSession && T.userSession.estiloCliente) || 'neutral';
            let extra = `ESTILO DEL CLIENTE: ${conversationStyle.describe(style)}`;
            if (plugin.customerMemory !== false && biz) {
                try {
                    extra += `\nCLIENTE: ${customerMemory.describeCustomer(biz, jid)}`;
                    const ex = customerMemory.ownerExamples(biz);
                    if (ex.length) extra += `\nASÍ ESCRIBE LA DUEÑA (imita el tono, nunca copies datos): ${ex.map(e => `"${e}"`).join(' · ')}`;
                } catch (_) { /* sin memoria: sigue */ }
            }
            const lastBot = [...recentHistory(jid)].reverse().find(m => m.fromMe);
            const r = await conversationWriter.rewrite({
                messages: final, customerText: String(T.text || ''), history: describeHistory(jid),
                lastBotText: lastBot ? lastBot.text : '', extra, plugin,
                businessName: (require('../../config/env.loader').business || {}).name,
                model: ctx.__writerModel,
                // Fuente de verdad para las cifras: lo que dijo el sistema en este turno + el catálogo completo
                // (precios de productos y toppings). Prueba real 20 nov: "La Copa Unicornio ($13.000) trae…" se
                // descartaba solo porque ese precio no salió en este turno, aunque es el del catálogo.
                sourceTexts: [
                    ...outbox.filter(m => typeof m.content === 'string').map(m => m.content),
                    ...catalogLines(plugin, ctx)
                ]
            });
            if (r.rewritten) final = r.messages;
            else if (r.reason && r.reason !== 'nada que reescribir') logger.info(`[${plugin.logTag}] ${jid} respuesta segura (${r.reason})`);
        } catch (e) {
            logger.warn(`[${plugin.logTag}] ${jid} el redactor falló, se envía la versión segura: ${e.message}`);
        }
    }
    // Reglas fijas del negocio (v2/reglasFijas.js): el último filtro, después de la IA y del redactor.
    if (plugin.reglasFijas) {
        try { final = reglasFijas.aplicar(final, { ...plugin.reglasFijas, sinPreguntaDeCantidad: !!T.qtyDefaulted }); } catch (e) { logger.warn(`[${plugin.logTag}] ${jid} reglas fijas: ${e.message}`); }
    }
    // Detector de humo (services/replyAudit): anota lo sospechoso para la revisión diaria; no cambia lo que se envía.
    replyAudit.auditTurn({ jid, phase: T.userSession && T.userSession.phase, customerText: T.text, replies: final });
    const writingMs = Number(process.env.TIME_WRITING_SIMULATION_MS || process.env.WRITING_SIMULATION_MS || 900) || 900;
    await new Promise(r => setTimeout(r, Math.min(writingMs, 1500)));
    for (const m of final) {
        try {
            const sent = await realSock.sendMessage(jid, m.content, m.opts);
            if (typeof m.content === 'string') {
                chatHistory.recordMessage(jid, true, m.content);
                const messageId = sent && sent.id && sent.id._serialized;
                if (messageId) { try { require('../../lion-leads-readonly').recordOutboundMessage(jid, messageId); } catch (_) { /* best-effort */ } }
            }
        } catch (e) {
            logger.error(`[${plugin.logTag}] ${jid} no se pudo enviar un mensaje del turno: ${e.message}`);
        }
    }
}

// ---------------------------------------------------------------------------
// Fábrica
// ---------------------------------------------------------------------------

const REQUIRED_HOOKS = [
    'hasItemInProgress', 'itemInProgressName', 'reshowCurrentStep', 'clearInProgress', 'resetPluginState', 'cancelItemInProgress',
    'continueShoppingFromPostAdd', 'showCartWhileBuilding', 'sendPostAddOptions', 'sendMenu', 'addPlainItem',
    'answerQuestion', 'extractMentionedProducts', 'detectSensitive', 'escalateSensitive', 'isBroadcast'
];
const REQUIRED_TEXTS = [
    'escalated', 'askWhatElse', 'emptyCart', 'menuShown', 'orderCancelled', 'addedHeader', 'cartNowEmpty', 'idlePrompt'
];

/**
 * Crea el agente de un tenant a partir de su plugin.
 *
 * @param {Object} plugin
 * @param {string} plugin.id                - ej. 'heladeria' (solo para logs).
 * @param {string} plugin.logTag            - prefijo de logs, ej. 'agente-heladeria'.
 * @param {Object} plugin.activation        - { businessKey, flagEnv, jidsEnv, fastpathEnv }.
 * @param {Object} plugin.flow              - el flow de reglas del tenant (getInitialPhase, showWelcome).
 * @param {Function} plugin.fields          - () => envConfig.backend.fields (columnas del catálogo).
 * @param {Object} plugin.catalog           - { products(ctx), orderable(ctx), priceable(ctx), clarifiable(ctx) }.
 * @param {Set} plugin.agentPhases          - fases donde el agente toma la comprensión.
 * @param {Set} plugin.repeatAllowedPhases  - fases donde repetir el mismo texto NO es loop.
 * @param {string} plugin.postAddPhase      - fase "producto agregado, ¿qué sigue?".
 * @param {Function} plugin.isBuildingPhase - (phase) => bool: fases de armado de un ítem.
 * @param {Function} plugin.fastPathApplies - (text, phase) => bool: protocolo que las reglas resuelven gratis.
 * @param {Function} plugin.buildSystemInstruction - (ctx) => reglas + catálogo para la IA.
 * @param {Function} plugin.describeState   - (userSession, helpers) => estado del pedido para la IA.
 * @param {Array}  plugin.tools             - [{ declaration, exec(args, T), order }] herramientas del dominio.
 * @param {string[]} plugin.toolOrder       - orden final de TODAS las declaraciones que ve la IA.
 * @param {Object} plugin.toolDescriptions  - reemplazo de descripción de herramientas genéricas (vocabulario del rubro).
 * @param {Object} plugin.hooks             - ver REQUIRED_HOOKS.
 * @param {Object} plugin.texts             - ver REQUIRED_TEXTS.
 */
function createCartAgent(plugin) {
    const missingHooks = REQUIRED_HOOKS.filter(h => typeof (plugin.hooks || {})[h] !== 'function');
    const missingTexts = REQUIRED_TEXTS.filter(t => typeof (plugin.texts || {})[t] !== 'string');
    if (missingHooks.length || missingTexts.length) {
        throw new Error(`cartAgent(${plugin.id}): al plugin le faltan hooks [${missingHooks.join(', ')}] / textos [${missingTexts.join(', ')}]`);
    }

    if (plugin.intent) {
        const it = plugin.intent;
        const okTexts = it.texts && typeof it.texts.confirmAfterPrice === 'function' &&
            typeof it.texts.offerDeclined === 'string' && typeof it.texts.chooseAfterPrice === 'string';
        if (!okTexts || !(plugin.tools || []).some(t => t.declaration.name === it.addTool)) {
            throw new Error(`cartAgent(${plugin.id}): 'intent' necesita addTool (herramienta del plugin) y textos confirmAfterPrice(nombre), offerDeclined, chooseAfterPrice`);
        }
    }

    const acc = G.catalogAccessors(plugin.fields);
    const pluginTools = new Map(plugin.tools.map(t => [t.declaration.name, t]));
    const unguarded = plugin.tools.filter(t => !Array.isArray(t.effects) ||
        (t.effects.some(e => SENSITIVE_EFFECTS.has(e)) && typeof t.ground !== 'function'));
    if (unguarded.length) {
        throw new Error(`cartAgent(${plugin.id}): herramientas sin 'effects' declarados o que tocan plata/datos del cliente/pedido final sin 'ground': ${unguarded.map(t => t.declaration.name).join(', ')}`);
    }

    // Declaraciones que ve la IA, en el orden que fija el plugin (el orden y
    // el texto de las descripciones son parte del prompt).
    const declarationFor = (name) => {
        if (pluginTools.has(name)) return pluginTools.get(name).declaration;
        const base = CORE_TOOL_DECLARATIONS[name];
        if (!base) throw new Error(`cartAgent(${plugin.id}): herramienta desconocida en toolOrder: ${name}`);
        const desc = (plugin.toolDescriptions || {})[name];
        if (!desc) return base;
        const override = { ...base, description: desc.description || base.description };
        if (desc.parameters) override.parameters = desc.parameters;
        return override;
    };
    const order = plugin.toolOrder || [...Object.keys(CORE_TOOL_DECLARATIONS), ...pluginTools.keys()];
    const TOOLS = order.map(declarationFor);
    const TOOL_NAMES = new Set(TOOLS.map(t => t.name));
    const EXEC_ORDER = { ...CORE_EXEC_ORDER };
    for (const t of plugin.tools) EXEC_ORDER[t.declaration.name] = t.order;
    const EXECUTORS = { ...CORE_EXECUTORS };
    for (const t of plugin.tools) EXECUTORS[t.declaration.name] = t.exec;
    const GROUNDS = { ...CORE_GROUNDS };
    for (const t of plugin.tools) if (t.ground) GROUNDS[t.declaration.name] = t.ground;
    const EFFECTS = { ...CORE_TOOL_EFFECTS };
    for (const t of plugin.tools) EFFECTS[t.declaration.name] = t.effects;

    const { businessKey, flagEnv, jidsEnv } = plugin.activation;

    function isEnabled() {
        return process.env[flagEnv] === '1' && process.env.BUSINESS_KEY === businessKey;
    }

    /**
     * Canario opcional: con <jidsEnv>="573001112233,57300..." el agente solo
     * atiende esos números y todos los demás clientes siguen por reglas.
     * Vacío = todos.
     */
    function isEnabledFor(jid) {
        if (!isEnabled()) return false;
        const allow = String(process.env[jidsEnv] || '').split(',').map(s => s.trim().replace(/@.*$/, '')).filter(Boolean);
        return allow.length === 0 || allow.includes(String(jid || '').replace(/@.*$/, ''));
    }

    let traceListener = null;
    function setTraceListener(fn) { traceListener = typeof fn === 'function' ? fn : null; }
    function emitTrace(trace) {
        try {
            logger.info(`[${plugin.logTag}] ${trace.jid} path=${trace.path} calls=${(trace.calls || []).map(c => c.name).join(',')} ms=${trace.latencyMs || 0}`);
            if (traceListener) traceListener(trace);
        } catch (_) { /* nunca romper el turno por una traza */ }
    }

    /** Ficha del cliente y ejemplos de la dueña (services/customerMemory): unas líneas, una lectura SQLite. */
    function memoryLines(jid) {
        if (plugin.customerMemory === false || !process.env.BUSINESS_KEY) return '';
        try {
            const biz = process.env.BUSINESS_KEY;
            const examples = customerMemory.ownerExamples(biz);
            const ex = examples.length
                ? `\n\nASÍ RESPONDE LA DUEÑA (ejemplos reales: imita el TONO en tus textos libres, nunca copies datos):\n${examples.map(e => `- "${e}"`).join('\n')}`
                : '';
            const saved = plugin.datosPorAgente ? datosEntrega.describeForAgent(jid) : '';
            return `\n\nCLIENTE: ${customerMemory.describeCustomer(biz, jid)}${saved}${ex}`;
        } catch (e) {
            logger.warn(`[${plugin.logTag}] memoria del cliente no disponible: ${e.message}`);
            return '';
        }
    }

    function buildUserContent(userSession, jid, text) {
        const pastCustomer = recentHistory(jid).filter(m => !m.fromMe).slice(-6).map(m => m.text);
        const style = conversationStyle.detectStyle([text, ...pastCustomer]);
        const styleLine = plugin.styleAdaptation === false ? '' : `\n\nESTILO DEL CLIENTE: ${conversationStyle.describe(style)} (Aplica a tus textos libres, como responder_breve.)`;
        return `ESTADO DEL PEDIDO:\n${plugin.describeState(userSession)}${styleLine}${memoryLines(jid)}\n\nHISTORIAL RECIENTE (más viejo arriba):\n${describeHistory(jid)}\n\nMENSAJE NUEVO DEL CLIENTE:\n"${text}"`;
    }

    /**
     * Punto de entrada (lo llama handler.js SOLO con el flag del tenant).
     *
     * @returns {Promise<boolean>} true si el agente se hizo cargo del mensaje;
     *   false si debe seguir el flujo de reglas de siempre (fase no cubierta,
     *   protocolo numérico, o la IA no respondió). Cuando devuelve false NO
     *   tocó nada de la sesión ni mandó nada.
     */
    async function processMessage(sock, jid, text, userSession, ctx) {
        if (!isEnabledFor(jid)) return false;
        if (typeof text !== 'string' || !text.trim()) return false;
        const phase = userSession.phase;
        if (!plugin.agentPhases.has(phase)) { emitTrace({ jid, text, path: 'legacy-phase', phase }); return false; }
        const hasPendingOptions = (Array.isArray(userSession._agentPendingOptions) && userSession._agentPendingOptions.length > 0) ||
            !!freshOffer(plugin, userSession);
        if (!hasPendingOptions && plugin.fastPathApplies(text, phase)) { emitTrace({ jid, text, path: 'fastpath', phase }); return false; }

        // Datos sensibles: mismo guard de siempre, ANTES de que el texto llegue a la IA.
        if (plugin.hooks.detectSensitive(text)) {
            await plugin.hooks.escalateSensitive(sock, jid, text, userSession, ctx);
            emitTrace({ jid, text, path: 'sensitive', phase });
            return true;
        }

        // Mensajes masivos/publicitarios de terceros: el bot no les responde.
        if (await plugin.hooks.isBroadcast(text)) {
            messageHandler.logIncomingMessage(jid, text, userSession);
            emitTrace({ jid, text, path: 'broadcast-ignored', phase });
            return true;
        }

        const t0 = Date.now();
        userSession.productsCache = plugin.catalog.products(ctx);
        // "¿Quieres pedir X?" pendiente: un sí/no claro se resuelve con código.
        const offerBefore = freshOffer(plugin, userSession);
        let decision = decisionForPendingOffer(plugin, userSession, text);
        if (decision) safetyEvent(decision.model === 'offer-yes' ? 'offer_accepted' : 'offer_declined', jid, phase, offerBefore && offerBefore.producto);
        if (!decision) {
            try {
                decision = await agentAi.decideTurn({
                    systemInstruction: plugin.buildSystemInstruction(ctx),
                    userContent: buildUserContent(userSession, jid, text),
                    tools: TOOLS
                });
            } catch (e) {
                logger.error(`[${plugin.logTag}] ${jid} error decidiendo: ${e.message}`);
                decision = null;
            }
        }
        const calls = decision ? decision.calls.filter(c => TOOL_NAMES.has(c.name)) : [];
        if (!decision || calls.length === 0) {
            // La IA no respondió: el mensaje sigue por el flujo de reglas, que
            // todavía no ha tocado nada de este turno.
            userSession._agentPendingOptions = null;
            userSession._agentPendingOptionsText = null;
            userSession._agentPendingOffer = null;
            emitTrace({ jid, text, path: 'fallback-legacy', phase, latencyMs: Date.now() - t0 });
            replyAudit.auditTurn({ jid, phase, customerText: text, path: 'fallback-legacy' });
            await alertOwnerIfAiDown(sock, ctx);
            return false;
        }
        // Las opciones numeradas pendientes ya se le mostraron a la IA en este
        // turno; si hace falta otra aclaración, sendClarification las vuelve a fijar.
        const pendingBefore = Array.isArray(userSession._agentPendingOptions) ? userSession._agentPendingOptions : null;
        const pendingOptionsText = pendingBefore ? String(userSession._agentPendingOptionsText || '') : '';
        userSession._agentPendingOptions = null;
        userSession._agentPendingOptionsText = null;
        // La oferta vale para UNA respuesta: este turno la consume (sí, no u otra cosa).
        userSession._agentPendingOffer = null;

        // Desde acá el agente es dueño del turno: mismos pasos de registro que
        // hace handler.js para cualquier mensaje.
        messageHandler.logIncomingMessage(jid, text, userSession);
        if (await adminHandler.handleAdminCommand(sock, jid, text, userSession, ctx)) return true;
        const isBareMenuDigit = /^\d{1,2}$/.test(text.trim());
        const isLoop = frustrationService.checkMessageLoop(userSession, text);
        if (isLoop && !plugin.repeatAllowedPhases.has(phase) && !isBareMenuDigit && !frustrationService.isHarmlessRepeat(text)) {
            await frustrationService.handleFrustration(sock, jid, userSession, ctx, `Mensaje repetido (posible loop): "${text.substring(0, 100)}"`);
            emitTrace({ jid, text, path: 'loop', phase, calls, latencyMs: decision.latencyMs, usage: decision.usage });
            return true;
        }

        // Mensajes al cliente de este turno: si el plugin sabe "presentarlos"
        // (hooks.present), se retienen y se envían juntos al final, ya
        // reescritos en tono conversacional (sin menús numerados ni códigos,
        // sin preguntas intermedias que el mismo mensaje ya contestó). Los
        // mensajes a otros números (avisos a admins) salen de inmediato.
        let sentCount = 0;
        const buffering = typeof plugin.hooks.present === 'function';
        const outbox = [];
        const turnStartIso = new Date().toISOString();
        if (buffering) {
            ctx.__agentBufferingJids = ctx.__agentBufferingJids || new Set();
            ctx.__agentBufferingJids.add(jid);
        }
        const countingSock = new Proxy(sock, {
            get(target, prop) {
                if (prop === 'sendMessage') {
                    return async (to, content, opts) => {
                        sentCount++;
                        if (buffering && to === jid) { outbox.push({ content, opts }); return { id: null }; }
                        return target.sendMessage(to, content, opts);
                    };
                }
                const v = target[prop];
                return typeof v === 'function' ? v.bind(target) : v;
            }
        });
        const T = {
            sock: countingSock, jid, text, userSession, ctx, startPhase: phase, pendingBefore, pendingOptionsText, callCount: calls.length, callNames: calls.map(c => c.name), pendingOffer: offerBefore ? offerBefore.producto : null,
            plugin, acc, agentExecutors: EXECUTORS, history: () => recentHistory(jid),
            mentionedBefore: Array.isArray(userSession.lastMentionedProducts) ? [...userSession.lastMentionedProducts] : [],
            plainAdds: [], prompted: false, checkoutNeedsAdvance: false, checkoutAdvanced: false,
            addressSetThisTurn: false, cartChanged: false, clarified: false, escalated: false, ended: false,
            sentSomething: () => sentCount > 0
        };

        // Varias aclaraciones en un mismo turno se juntan en UN solo mensaje
        // con UNA sola lista numerada.
        const clarifs = calls.filter(c => c.name === 'preguntar_aclaracion');
        let effectiveCalls = calls;
        if (clarifs.length > 1) {
            const merged = {
                name: 'preguntar_aclaracion',
                args: {
                    pregunta: clarifs.map(c => String((c.args && c.args.pregunta) || '').trim()).filter(Boolean).join(' '),
                    opciones: clarifs.flatMap(c => (c.args && Array.isArray(c.args.opciones)) ? c.args.opciones : [])
                }
            };
            effectiveCalls = calls.filter(c => c.name !== 'preguntar_aclaracion').concat([merged]);
        }

        const ordered = effectiveCalls
            .map((c, i) => ({ ...c, i }))
            .sort((a, b) => ((EXEC_ORDER[a.name] ?? 50) - (EXEC_ORDER[b.name] ?? 50)) || (a.i - b.i));
        const toRun = ordered.some(c => c.name === 'escalar_a_humano') ? ordered.filter(c => c.name === 'escalar_a_humano').slice(0, 1) : ordered;
        const executed = [];
        for (const c of toRun) {
            if (T.ended) break;
            if ((EXEC_ORDER[c.name] ?? 50) >= NAVIGATION_ORDER && T.plainAdds.length) {
                await flushPlainAdds(T, NAVIGATING_TOOLS.includes(c.name));
            }
            if (T.priceOnlyTurn && plugin.intent && c.name === plugin.intent.addTool) {
                logger.warn(`[${plugin.logTag}] ${jid} ${c.name} descartada: el cliente solo preguntó el precio (se le confirmó Sí/No)`);
                executed.push(`${c.name}!price-only`);
                continue;
            }
            try {
                const args = c.args || {};
                const g = GROUNDS[c.name] ? await GROUNDS[c.name](args, T) : { ok: true };
                if (g && g.ok === false) {
                    logger.warn(`[${plugin.logTag}] ${jid} ${c.name} BLOQUEADA por grounding (${(EFFECTS[c.name] || []).join('/')}): ${g.reason}`);
                    safetyEvent('grounding_blocked', jid, phase, c.name);
                    if (c.name === 'escalar_a_humano' && noteMiss(T, 'pidió algo que el bot no resuelve')) {
                        await escalateForMisses(T);
                        executed.push(`${c.name}!no_entiende`);
                        continue;
                    }
                    if (g.reply) await sendClarification(T, g.reply, null);
                    executed.push(`${c.name}!blocked`);
                    continue;
                }
                await EXECUTORS[c.name]((g && g.args) || args, T);
                executed.push(c.name);
            } catch (e) {
                logger.error(`[${plugin.logTag}] ${jid} herramienta ${c.name} falló: ${e.stack || e.message}`);
                executed.push(`${c.name}!error`);
                if (!T.ended && noteMiss(T, `falló ${c.name}`)) await escalateForMisses(T);
            }
        }
        // No encontró lo que pidió por segunda vez seguida: en vez de otro "no lo encuentro", pasa a la dueña.
        if (T.notFound && !T.ended && noteMiss(T, 'no encontró lo que el cliente pidió')) {
            if (buffering) outbox.length = 0;
            await escalateForMisses(T);
        }
        try {
            await closeTurn(T);
        } finally {
            if (buffering) await flushOutbox(T, sock, outbox, turnStartIso);
        }

        // Memoria del cliente (sin su texto): estilo y cómo quedó la conversación. Después de responder: no demora nada.
        if (plugin.customerMemory !== false && process.env.BUSINESS_KEY) {
            try {
                const ok = (n) => executed.includes(n);
                const outcome = T.escalated ? 'escalado'
                    : (ok('confirmar_pedido') && userSession.phase !== phase && !(userSession.carrito || []).length) ? 'pidio'
                        : (executed.length && executed.every(n => /^(responder_pregunta|informar_precios|saludar|responder_breve)/.test(n))) ? 'pregunto'
                            : 'conversando';
                customerMemory.recordTurn(process.env.BUSINESS_KEY, jid, { style: userSession.estiloCliente, outcome });
            } catch (e) {
                logger.warn(`[${plugin.logTag}] ${jid} no se pudo guardar la memoria del cliente: ${e.message}`);
            }
        }
        if (!T.clarified) userSession._agentClarifyStreak = 0;
        if (!T.missWhy && !T.escalated) userSession._agentMissStreak = 0;
        if (!T.escalated && !T.notFound) userSession.errorCount = 0;
        if (T.notFound && !T.prompted) userSession.errorCount = (userSession.errorCount || 0) + 1;

        emitTrace({
            jid, text, path: 'agent', phase, phaseAfter: userSession.phase, calls, executed,
            latencyMs: decision.latencyMs, totalMs: Date.now() - t0, usage: decision.usage, model: decision.model
        });
        return true;
    }

    /**
     * ¿Este mensaje lo va a resolver el flujo de reglas por ser protocolo numérico ("1", "2", "S1 S3") y conviene
     * presentarle al cliente la respuesta del flujo en tono conversacional? (mismo criterio que processMessage).
     */
    function shouldPresentRules(text, userSession, jid) {
        if (!isEnabledFor(jid) || !userSession || typeof plugin.hooks.present !== 'function') return false;
        if (typeof text !== 'string' || !text.trim()) return false;
        if (!plugin.agentPhases.has(userSession.phase)) return false;
        const hasPendingOptions = Array.isArray(userSession._agentPendingOptions) && userSession._agentPendingOptions.length > 0;
        return !hasPendingOptions && plugin.fastPathApplies(text, userSession.phase);
    }

    /**
     * Corre `run(sockBuffered)` (el flujo de reglas) reteniendo lo que le escribe a ESTE cliente y lo envía al final
     * ya presentado (sin menús numerados ni códigos), igual que los turnos del agente. Los avisos a otros números
     * (administración) salen de inmediato. Si la presentación falla, los mensajes van tal cual.
     */
    async function runWithPresentation(sock, jid, text, userSession, ctx, run) {
        const outbox = [];
        const turnStartIso = new Date().toISOString();
        ctx.__agentBufferingJids = ctx.__agentBufferingJids || new Set();
        ctx.__agentBufferingJids.add(jid);
        const bufferedSock = new Proxy(sock, {
            get(target, prop) {
                if (prop === 'sendMessage') {
                    return async (to, content, opts) => {
                        if (to === jid) { outbox.push({ content, opts }); return { id: null }; }
                        return target.sendMessage(to, content, opts);
                    };
                }
                const v = target[prop];
                return typeof v === 'function' ? v.bind(target) : v;
            }
        });
        try {
            await run(bufferedSock);
        } finally {
            await flushOutbox({ jid, ctx, plugin, text, userSession: (ctx.sessions && ctx.sessions[jid]) || userSession }, sock, outbox, turnStartIso);
        }
    }

    return {
        isEnabled,
        isEnabledFor,
        shouldPresentRules,
        runWithPresentation,
        processMessage,
        setTraceListener,
        _internal: { TOOLS, EXECUTORS, EXEC_ORDER, GROUNDS, EFFECTS, buildUserContent, describeHistory }
    };
}

module.exports = {
    createCartAgent,
    // Helpers para los plugins (y sus tests):
    sendClarification,
    escalate,
    markPrompted,
    ensureCarrito,
    qtyGroundedFor,
    mergeIdenticalLines,
    orderForCustomer,
    hasCartItems,
    cancelOrderAndClearDelivery,
    describeDelivery,
    describePendingOptions,
    describeHistory,
    CHECKOUT_DATA_PHASES,
    CORE_TOOL_DECLARATIONS,
    CORE_EXEC_ORDER,
    CORE_TOOL_EFFECTS,
    SENSITIVE_EFFECTS
};
