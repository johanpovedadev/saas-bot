'use strict';
/**
 * Pedido de Johan (29 nov 2026): quitar del todo "¿Cuántas unidades deseas?". Con el agente, si el cliente no dice un
 * número, el helado entra al pedido con 1 unidad; si después quiere más, lo dice ("2", "que sean 2", "la otra de fresa").
 * IA SIMULADA, WhatsApp falso. Uso: node test_cantidad_1_por_defecto_agente.js
 */
const os = require('os');
const path = require('path');
const fs = require('fs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cantidad-1-'));
Object.assign(process.env, {
    BUSINESS_KEY: 'heladeria', HELADERIA_AI_AGENT: '1', CART_AGENT_WRITER: '0',
    CONVERSATION_LOG_PATH: path.join(TMP, 'c.log'), WAITING_HUMAN_STORE_PATH: path.join(TMP, 'w.json'),
    DAILY_ACTIVITY_STORE_PATH: path.join(TMP, 'd.json'), MUTED_STORE_PATH: path.join(TMP, 'm.json'),
    UNANSWERED_QUESTIONS_STORE_PATH: path.join(TMP, 'u.json'), CUSTOMER_PROFILES_PATH: path.join(TMP, 'profiles.db'),
    SETTINGS_STORE_PATH: path.join(TMP, 's.json'), OWNER_STATS_STORE_PATH: path.join(TMP, 'o.json'),
    SAFETY_EVENTS_STORE_PATH: path.join(TMP, 'se.json'), FOLLOWUP_STORE_PATH: path.join(TMP, 'f.json'),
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

function chat(jid) {
    const ctx = { sessions: {}, mutedChats: new Set(), carts: {}, productsCache };
    ctx.sessions[jid] = { phase: PHASE.SELECCION_OPCION, errorCount: 0, order: { items: [] }, carrito: [] };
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
        let r;
        // ---------------------------------------------------------------------------------------------------------
        // Nunca "¿Cuántas unidades deseas?": sin número, es 1.
        // ---------------------------------------------------------------------------------------------------------
        const c = chat('573011110003@c.us');
        r = await c.say('una copa osito de fresa, lulo y chocolate', [C('agregar_producto', { producto: 'Copa Osito', sabores: ['Fresa', 'Lulo', 'Chocolate'] })]);
        r = await c.say('con queso', [C('elegir_toppings', { toppings: ['queso'] })]);
        check(!/unidades deseas/i.test(r), 'con toppings: no pregunta "¿cuántas unidades?"');
        check(c.s.carrito.length === 1 && (c.s.carrito[0].cantidad || 1) === 1, '...la copa queda en el carrito con cantidad 1');

        const d = chat('573011110004@c.us');
        await d.say('un cono sencillo de mora', [C('agregar_producto', { producto: 'Cono Sencillo', sabores: ['Mora'] })]);
        r = await d.say('sin toppings', [C('sin_toppings')]);
        check(!/unidades deseas/i.test(r), '"sin toppings": no pregunta "¿cuántas unidades?"');
        check(d.s.carrito.length === 1 && (d.s.carrito[0].cantidad || 1) === 1, '...el cono queda en el carrito con cantidad 1');

        const e = chat('573011110005@c.us');
        await e.say('dos conos sencillos de fresa', [C('agregar_producto', { producto: 'Cono Sencillo', cantidad: 2, sabores: ['Fresa'] })]);
        r = await e.say('sin toppings', [C('sin_toppings')]);
        check(/2 unidades/.test(r) && !/unidades deseas/i.test(r), 'si dice un número ("dos"), se respetan las 2 unidades');

        const f = reglasFijas.aplicar([{ content: '✅ Sin toppings.\n\n¿Cuántas unidades deseas?' }, { content: '✅ *Cono* seleccionado.\n\n¿Cuántas unidades deseas?\n\n_Ejemplos:_\n• *1* (una unidad)\n• *2* (dos unidades)' }], { sinPreguntaDeCantidad: true });
        check(f.length === 2 && f[0].content === '✅ Sin toppings.' && f[1].content === '✅ *Cono* seleccionado.', 'el filtro quita la pregunta y sus ejemplos, y deja lo demás');

    } catch (err) {
        failures++;
        console.error('❌ error inesperado:', err.stack || err.message);
    }
    console.log(failures ? `\n❌ ${failures} falla(s)` : '\n✅ Cantidad 1 por defecto (sin preguntar): OK');
    process.exit(failures ? 1 : 0);
})();
