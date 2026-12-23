'use strict';
/**
 * Prueba real de Johan (29 nov 2026): pidió "con gomitas" y el bot se equivocó. "Gomitas" puede ser *gomitas trululu*
 * o *gomitas de osito*. Antes: junto con los sabores, el topping se perdía ("Sin toppings"); justo después de agregar,
 * se escogía trululu sin preguntar. Ahora siempre se pregunta cuál, y si la copa ya trae gomitas (Copa Osito) se le dice.
 * Sin producto elegido, "algo con gomitas" sigue ofreciendo las copas que las traen. IA SIMULADA, WhatsApp falso.
 * Uso: node test_toppings_dudosos_agente.js
 */
const os = require('os');
const path = require('path');
const fs = require('fs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'toppings-dudosos-'));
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
        const tops = (it) => (it.toppings || []).map(x => x.nombre || x).join(',');
        // 1. Sabores + "con gomitas" en el mismo mensaje: antes terminaba en "Sin toppings" (prueba real de Johan).
        let c = chat('573011119001@c.us');
        let r = await c.say('quiero una copa osito de fresa lulo y chocolate con gomitas', [C('agregar_producto', { producto: 'Copa Osito', sabores: ['Fresa', 'Lulo', 'Chocolate'], toppings: ['gomitas'] })]);
        check(!/Sin toppings/i.test(r) && /gomitas trululu/.test(r) && /gomitas de osito/.test(r), '1) "con gomitas" junto con los sabores: pregunta cuáles (no dice "Sin toppings")');
        check(/Copa Osito\* ya trae gomitas/.test(r) && /extra/.test(r), '1) la Copa Osito YA trae gomitas: se le dice antes de ofrecer gomitas extra');
        check(c.s.carrito.length === 0 && c.s.phase === 'HELADO_TOPPINGS', '1) la copa espera la respuesta (no se cierra sin las gomitas)');
        r = await c.say('las de osito', [C('elegir_toppings', { toppings: ['gomitas de osito'] })]);
        check(c.s.carrito.length === 1 && tops(c.s.carrito[0]) === 'gomitas de osito' && c.s.carrito[0].precio === 14000, '1) "las de osito": la copa queda con gomitas de osito ($13.000 + $1.000)');

        // 1b. "No, así está bien" (las que ya trae le bastan): la copa queda sin cobrar gomitas extra.
        c = chat('573011119005@c.us');
        await c.say('copa osito de fresa lulo y chocolate con gomitas', [C('agregar_producto', { producto: 'Copa Osito', sabores: ['Fresa', 'Lulo', 'Chocolate'], toppings: ['gomitas'] })]);
        await c.say('no así está bien', [C('sin_toppings')]);
        check(c.s.carrito.length === 1 && !tops(c.s.carrito[0]) && c.s.carrito[0].precio === 13000, '1b) "no, así está bien": la copa queda con lo que trae, sin cobrar extra ($13.000)');

        // 2. "Con gomitas" en el paso de toppings: pregunta y con "1" queda.
        c = chat('573011119002@c.us');
        await c.say('una copa osito de fresa lulo y chocolate', [C('agregar_producto', { producto: 'Copa Osito', sabores: ['Fresa', 'Lulo', 'Chocolate'] })]);
        r = await c.say('con gomitas', [C('elegir_toppings', { toppings: ['gomitas'] })]);
        check(/gomitas trululu/.test(r) && /gomitas de osito/.test(r), '2) "con gomitas" en el paso de toppings: pregunta cuáles');
        await c.say('las trululu', [C('elegir_toppings', { toppings: ['gomitas trululu'] })]);
        check(c.s.carrito.length === 1 && tops(c.s.carrito[0]) === 'gomitas trululu', '2) "las trululu": queda con gomitas trululu');

        // 3. "Y gomitas" justo después de agregar: antes escogía trululu sin preguntar.
        c = chat('573011119003@c.us');
        await c.say('un cono sencillo de fresa', [C('agregar_producto', { producto: 'Cono Sencillo', sabores: ['Fresa'] })]);
        await c.say('sin toppings', [C('sin_toppings')]);
        r = await c.say('y gomitas', [C('elegir_toppings', { toppings: ['gomitas'] })]);
        check(/gomitas trululu/.test(r) && /gomitas de osito/.test(r) && !tops(c.s.carrito[0]), '3) "y gomitas" después de agregar: pregunta cuáles, no escoge sola');
        check(!/ya trae/.test(r), '3) el cono no trae gomitas: pregunta normal, sin "ya trae"');
        await c.say('de osito', [C('elegir_toppings', { toppings: ['gomitas de osito'] })]);
        check(tops(c.s.carrito[0]) === 'gomitas de osito' && c.s.carrito[0].precio === 6000, '3) "de osito": se suman al cono ($5.000 + $1.000)');

        // 4. Sin producto: "algo con gomitas" -> le muestra los productos que traen gomitas (esto ya estaba bien).
        c = chat('573011119004@c.us');
        r = await c.say('quiero algo con gomitas', [C('elegir_toppings', { toppings: ['gomitas'] })]);
        check(/Copa Osito/.test(r) && !c.s.heladoFlow && !c.s.carrito.length, '4) sin producto: "algo con gomitas" ofrece las copas que traen gomitas, sin armar nada solo');

        // 5. "¿Qué hay con gomitas?" (prueba real de Johan, 29 nov 2026): antes "hoy no tenemos gomitas".
        c = chat('573011119006@c.us');
        r = await c.say('Guenas que hay con gomitas señorita me informa por favor', [C('productos_con_sabor', { sabor: 'gomitas' })]);
        check(!/no tenemos/i.test(r) && /Copa Osito/.test(r), `5) "¿qué hay con gomitas?": muestra las copas que las traen, no "no tenemos" (${r.replace(/\n/g, ' ').slice(0, 120)})`);
        check(/gomitas trululu/.test(r) && /gomitas de osito/.test(r), '5) ...y que también las ponen como adición (trululu o de osito, con precio)');
        r = await c.say('y con nucita?', [C('productos_con_sabor', { sabor: 'nucita' })]);
        check(!/no tenemos/i.test(r) && /nucita/i.test(r) && /adición/i.test(r), '5) "¿y con nucita?" (solo es adición): se la ofrece como adición, no "no tenemos"');
        r = await c.say('y de maracuyá?', [C('productos_con_sabor', { sabor: 'maracuyá' })]);
        check(/no tenemos/i.test(r), '5) "¿de maracuyá?" (no existe): ahí sí "hoy no tenemos" y los sabores de hoy');
    } catch (err) {
        failures++;
        console.error('❌ error inesperado:', err.stack || err.message);
    }
    console.log(failures ? `\n❌ ${failures} falla(s)` : '\n✅ Toppings dudosos ("gomitas"): se pregunta cuál, nunca se pierde ni se adivina: OK');
    process.exit(failures ? 1 : 0);
})();
