'use strict';
/**
 * Pedido real 29 nov 2026 (Johan): "el bot se confundió en el último pedido... de cuántas unidades del mismo producto,
 * se equivoca, vuelve y saluda". IA SIMULADA, WhatsApp falso.
 *  1. "Hola" a mitad del pedido: no se reinicia nada (carrito, producto a medio armar, fase); saludo corto y se sigue.
 *  2. La IA sin saldo (402 Payment Required): se reconoce, se pausa y el dueño recibe UN aviso por WhatsApp.
 * Uso: node test_saludo_y_cantidad_agente.js
 */
const os = require('os');
const path = require('path');
const fs = require('fs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'saludo-cantidad-'));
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
        // ---------------------------------------------------------------------------------------------------------
        // 1. "Hola" a mitad del pedido (pedido real 29 nov 2026: "se equivoca, vuelve y saluda").
        // ---------------------------------------------------------------------------------------------------------
        const a = chat('573011110001@c.us');
        await a.say('una limonada natural', [C('agregar_producto', { producto: 'Limonada Natural', cantidad: 1 })]);
        check(a.s.carrito.length === 1, '1) la limonada queda en el carrito');
        const phaseBefore = a.s.phase;
        let r = await a.say('hola', [C('saludar')]);
        check(a.s.carrito.length === 1, '1) "hola" a mitad del pedido: el carrito se conserva');
        check(a.s.phase === phaseBefore, `1) ...y la fase no vuelve al inicio (${phaseBefore} -> ${a.s.phase})`);
        check(/Holiii/.test(r) && /Seguimos con tu pedido/i.test(r), '1) saluda corto y le dice que sigue con su pedido');
        check(!/Bienvenid|\*1\*.*\*2\*/is.test(r), '1) no vuelve a mostrar la bienvenida con opciones');

        // Saludo con otra cosa en el mismo mensaje: saluda corto, sin el recordatorio, y hace lo demás.
        r = await a.say('hola, y un cono sencillo de fresa', [C('saludar'), C('agregar_producto', { producto: 'Cono Sencillo', sabores: ['Fresa'] })]);
        check(/Holiii/.test(r) && !/Seguimos con tu pedido/i.test(r), '1) "hola + pedido": saludo corto sin recordatorio');
        check(a.s.carrito.length === 1 && a.s.heladoFlow, '1) ...y el cono se empieza a armar sin perder la limonada');

        // Saludo mientras arma un helado: no se pierde lo que estaba armando.
        r = await a.say('holaa', [C('saludar')]);
        check(a.s.heladoFlow && a.s.heladoFlow.product && a.s.heladoFlow.product.CodigoProducto === 'CO-SENCILLO', '1) "hola" mientras arma el cono: el cono sigue a medio armar');
        check(a.s.carrito.length === 1, '1) ...y la limonada sigue en el carrito');

        // Sin pedido en curso, el saludo de siempre (bienvenida).
        const b = chat('573011110002@c.us');
        r = await b.say('hola', [C('saludar')]);
        check(r.length > 0 && !/Seguimos con tu pedido/i.test(r), '1) sin pedido: la bienvenida de siempre');

        // ---------------------------------------------------------------------------------------------------------
        // 2. La IA sin saldo (402): se reconoce, se pausa y se le avisa UNA vez al dueño.
        // ---------------------------------------------------------------------------------------------------------
        geminiGuard._reset();
        const e402 = new Error('[GoogleGenerativeAI Error]: Error fetching from https://generativelanguage.googleapis.com/...: [402 Payment Required] Your prepayment credits are depleted.');
        check(geminiGuard.isBillingError(e402), '2) "402 Payment Required" se reconoce como falta de saldo');
        check(!geminiGuard.isBillingError(new Error('[503 Service Unavailable] high demand')), '2) un 503 no es falta de saldo');
        decide = async () => { geminiGuard.noteError(e402); return null; };
        const g = chat('573011110006@c.us');
        toOthers.length = 0;
        await g.say('hola', null);
        const avisos = toOthers.filter((m) => m.to === '573000000001@c.us' && /sin saldo/i.test(m.t));
        check(avisos.length === 1, `2) al dueño le llega UN aviso de "la IA se quedó sin saldo" (${avisos.length})`);
        check(/bloquead|saldo/i.test(geminiGuard.status().blockReason), `2) se pausan las llamadas a Gemini (${geminiGuard.status().blockReason})`);
        toOthers.length = 0;
        await g.say('quiero un helado', null);
        check(toOthers.filter((m) => /sin saldo/i.test(m.t)).length === 0, '2) el aviso no se repite en cada mensaje');
        check(geminiGuard.takeOwnerAlert() === '', '2) no queda otro aviso pendiente');
    } catch (err) {
        failures++;
        console.error('❌ error inesperado:', err.stack || err.message);
    }
    console.log(failures ? `\n❌ ${failures} falla(s)` : '\n✅ Saludo a mitad de pedido y aviso de IA sin saldo: OK');
    process.exit(failures ? 1 : 0);
})();
