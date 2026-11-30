'use strict';
/**
 * Prueba real de Johan (30 nov 2026, 1:58-2:29 p. m.): armó Volcán de Gomitas + limonada ($25.500), el bot se reinició
 * por una actualización, "Confirmado" -> "¿Qué te provoca hoy?", "¿y mi pedido?" -> cargó y confirmó su pedido de la
 * VEZ PASADA, y "¿con tarjeta?" -> "¿Qué te provoca hoy?". IA SIMULADA, WhatsApp falso.
 * Uso: node test_pedido_sobrevive_reinicio.js
 */
const os = require('os');
const path = require('path');
const fs = require('fs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'reinicio-'));
Object.assign(process.env, {
    BUSINESS_KEY: 'heladeria', HELADERIA_AI_AGENT: '1', CART_AGENT_WRITER: '0',
    CONVERSATION_LOG_PATH: path.join(TMP, 'c.log'), WAITING_HUMAN_STORE_PATH: path.join(TMP, 'w.json'),
    DAILY_ACTIVITY_STORE_PATH: path.join(TMP, 'd.json'), MUTED_STORE_PATH: path.join(TMP, 'm.json'),
    UNANSWERED_QUESTIONS_STORE_PATH: path.join(TMP, 'u.json'), CUSTOMER_PROFILES_PATH: path.join(TMP, 'profiles.db'),
    SETTINGS_STORE_PATH: path.join(TMP, 's.json'), OWNER_STATS_STORE_PATH: path.join(TMP, 'o.json'),
    SAFETY_EVENTS_STORE_PATH: path.join(TMP, 'se.json'), SESSION_SNAPSHOT_PATH: path.join(TMP, 'sessions.json'), FOLLOWUP_STORE_PATH: path.join(TMP, 'f.json'),
    TIME_WRITING_SIMULATION_MS: '1', LOG_LEVEL: 'fatal'
});
const axios = require('axios');
let postedOrders = 0;
axios.post = async () => { postedOrders++; return { status: 200, data: { ok: true } }; };

const handler = require('./handlers/handler.js');
const flowRegistry = require('./handlers/flowRegistry');
const heladeriaFlow = require('./handlers/flows/heladeria.flow.js');
const envConfig = require('./config/env.loader');
const PHASE = require('./utils/phases');
flowRegistry.register('heladeria', heladeriaFlow);
flowRegistry.register('ICE_CREAM', heladeriaFlow);
envConfig.admin = Object.assign({}, envConfig.admin, { orders_admin_jids: ['573000000001@c.us'], business_admin_jids: ['573000000001@c.us'], system_admin_jids: ['573000000001@c.us'] });
const heladeriaAi = require('./services/heladeriaAi');
heladeriaAi.isAutomatedBroadcast = async () => false;
heladeriaAi.interpretOrderText = async () => null;
let doubtAnswer = '¡Claro! 😊';
heladeriaAi.answerDoubt = async () => doubtAnswer;
const agentAi = require('./services/cartAgentAi');
let next = null;
let decide = async () => (next ? { calls: next, usage: {}, latencyMs: 1, model: 'mock' } : null);
agentAi.decideTurn = async (...a) => decide(...a);
const geminiGuard = require('./services/geminiGuard');
const profiles = require('./services/customerProfileStore');
const reglasFijas = require('./v2/reglasFijas');
const writer = require('./services/conversationWriter');

let failures = 0;
const toOthers = [];
function check(cond, msg) { if (cond) console.log('✅', msg); else { failures++; console.log('❌', msg); } }

const P = (CodigoProducto, NombreProducto, Precio_Venta, Categoria, s = '0', t = '0', Descripcion = '') => ({ CodigoProducto, NombreProducto, Precio_Venta: String(Precio_Venta), Categoria, Numero_de_Sabores: String(s), Numero_de_Toppings: String(t), Descripcion });
const TOPPINGS = [['gomitas trululu', 1000], ['queso', 2500], ['galletas oreo', 1500], ['chantilly', 1000], ['Salsa de chocolate', 1000], ['gomitas de osito', 1000], ['galletas wafer', 1500], ['brownie', 2000], ['zucaritas', 1000], ['mani', 1000], ['coco rallado', 1000], ['leche condensada', 1500], ['nucita', 2000]];
const productsCache = [
    P('CI-OSITO', 'Copa Osito', 13000, 'Helados_Especiales', 3, 23, 'Tres sabores con gomitas de osito y chantilly'),
    P('CI-ENSALADA', 'Ensalada de Frutas con Helado', 14000, 'Ensaladas', 2, 23, 'Frutas frescas con helado'),
    P('CO-SENCILLO', 'Cono Sencillo', 5000, 'Conos', 1, 5, 'Una bola de helado'),
    P('B-LIMONADA-N', 'Limonada Natural', 8000, 'Bebidas'),
    ...['Lulo', 'Fresa', 'Chocolate', 'Vainilla', 'Mora'].map((n, i) => P('S' + (i + 1), n, 0, 'Sabores_Helado')),
    ...TOPPINGS.map(([n, p], i) => P('T' + (i + 1), n, p, 'Toppings'))
];

const C = (name, args) => ({ name, args: args || {} });
const OLD_FORM = [
    [/separad[oa]s? por comas|SOLO MENSAJE/i, 'formulario viejo "separados por comas"'],
    [/Escribe \*1\*|escribe tu \*dirección de entrega\*/i, 'instrucción del formulario viejo'],
    [/\b\d+\s*(min(uto)?s?|horas?)\b[^.\n]*\b(lleg|demor|tard|entreg)/i, 'tiempo de entrega']
];

function chat(jid, existingCtx) {
    const ctx = existingCtx || { sessions: {}, mutedChats: new Set(), carts: {}, productsCache };
    if (!ctx.sessions[jid]) ctx.sessions[jid] = { phase: PHASE.SELECCION_OPCION, errorCount: 0, order: { items: [] }, carrito: [] };
    const all = [];
    return {
        ctx,
        get s() { return ctx.sessions[jid]; },
        all,
        async say(text, calls) {
            const sent = [];
            const sock = { sendMessage: async (to, c, o) => { const t = o && o.caption ? `[imagen] ${o.caption}` : String((c && c.text) || c); if (to === jid) sent.push(t); else toOthers.push({ to, t }); return { id: null }; }, getChatById: async () => null };
            next = calls;
            await handler.processIncomingMessage(sock, { from: jid, text }, ctx);
            all.push({ text, sent });
            return sent.join('\n---\n');
        }
    };
}

(async () => {
    try {
        const snap = require('./services/sessionSnapshot');
        const JID = '573011117001@c.us';
        // 1. El pedido real del 30 nov: Volcán (aquí Copa Osito) + limonada, hasta el resumen.
        let c = chat(JID);
        await c.say('dame una copa osito de lulo chocolate y fresa', [C('agregar_producto', { producto: 'Copa Osito', sabores: ['Lulo', 'Chocolate', 'Fresa'] })]);
        await c.say('con queso', [C('elegir_toppings', { toppings: ['queso'] })]);
        await c.say('y una limonada natural', [C('agregar_producto', { producto: 'Limonada Natural', cantidad: 1 })]);
        let r = await c.say('Sería ese pedido. ¿Dónde te lo puedo pagar?', [C('ir_a_pagar')]);
        check(/Resumen/.test(r) && c.s.carrito.length === 2, '1) el cliente llega al resumen con sus 2 productos');
        check(snap.save(c.ctx) === 1, '1) la foto guarda su pedido abierto');

        // 2. Reinicio: memoria nueva, se recupera la foto
        const ctx2 = { sessions: {}, mutedChats: new Set(), carts: {}, productsCache };
        check(snap.restore(ctx2) === 1 && ctx2.sessions[JID].carrito.length === 2, '2) después del reinicio el pedido vuelve (2 productos)');
        const c2 = chat(JID, ctx2);
        r = await c2.say('Confirmado', [C('confirmar_pedido')]);
        check(!/qu[eé] te provoca hoy/i.test(r) && !/No tengo un pedido abierto/.test(r), `2) "Confirmado" sigue con SU pedido, no "¿qué te provoca hoy?" (${r.replace(/\n/g, ' ').slice(0, 140)})`);
        check(c2.s.carrito.length === 2 && c2.s.carrito.some(it => /Copa Osito/.test(it.nombre)), '2) ...y el pedido sigue siendo el de hoy (Copa Osito + limonada)');

        // 3. Sin foto (el pedido de verdad se perdió): se dice claro
        const c3 = chat('573011117002@c.us');
        r = await c3.say('Confirmado', [C('confirmar_pedido')]);
        check(/No tengo un pedido abierto/.test(r) && !/qu[eé] te provoca hoy/i.test(r), '3) "Confirmado" sin pedido abierto: lo dice claro y ofrece armarlo');

        // 4. "¿Y mi pedido qué?" NO es "repite el de la vez pasada"
        r = await c3.say('Y mi pedido que ?', [C('repetir_ultimo_pedido')]);
        check(/No tengo un pedido abierto/.test(r) && c3.s.carrito.length === 0, '4) "¿y mi pedido?" no carga un pedido viejo: pregunta');
        r = await c3.say('lo mismo de la vez pasada', [C('repetir_ultimo_pedido')]);
        check(/pedido anterior/i.test(r), '4) "lo mismo de la vez pasada" sí usa la herramienta (aquí no hay pedido anterior y lo dice)');

        // 5. "¿Y para pagar con tarjeta?"
        r = await c2.say('Y para pagar con tarjeta', [C('fijar_metodo_pago', { metodo: 'transferencia' })]);
        check(/transferencia/.test(r) && /efectivo/.test(r) && !/qu[eé] te provoca hoy/i.test(r), '5) "¿con tarjeta?": dice qué formas de pago hay, sin escoger por él');

        // 6. La foto solo guarda pedidos abiertos y no los muy viejos
        const s = snap.snapshot({ a: { carrito: [] }, b: { carrito: [{ nombre: 'x' }], lastPromptAt: 1 }, c: { heladoFlow: { product: {} } } });
        check(Object.keys(s).join(',') === 'b,c', '6) solo se guardan chats con pedido abierto');
        const ctx4 = { sessions: {} };
        require('fs').writeFileSync(process.env.SESSION_SNAPSHOT_PATH, JSON.stringify({ sessions: { viejo: { at: Date.now() - 4 * 3600 * 1000, session: { carrito: [{ nombre: 'x' }] } } } }));
        check(snap.restore(ctx4) === 0, '6) un pedido de hace más de 3 horas no se recupera');
    } catch (err) {
        failures++;
        console.error('❌ error inesperado:', err.stack || err.message);
    }
    console.log(failures ? `\n❌ ${failures} falla(s)` : '\n✅ El pedido sobrevive a un reinicio y "confirmado" nunca confirma otra cosa: OK');
    process.exit(failures ? 1 : 0);
})();
