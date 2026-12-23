'use strict';
/**
 * Fase 2 (30 nov 2026): DETECTOR DE HUMO de las respuestas (services/replyAudit.js) + revisión diaria de Johan
 * (services/dailyReview.js). Cada respuesta del agente se revisa antes de enviarla y lo sospechoso ("no tenemos X",
 * formulario viejo, IA sin responder, cliente molesto, sin respuesta) queda para revisar ese mismo día.
 * IA SIMULADA, WhatsApp falso. Uso: node test_auditoria_respuestas.js
 */
const os = require('os');
const path = require('path');
const fs = require('fs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'auditoria-'));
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
        const audit = require('./services/replyAudit');
        const store = require('./services/safetyEventsStore');
        const dailyReview = require('./services/dailyReview');
        const sig = (t) => audit.signals(t).map(x => `${x.type}${x.detail ? `:${x.detail}` : ''}`).join(' ');

        // 1. Señales (puras, sin archivos)
        check(sig({ replies: [{ content: '😕 Hoy no tenemos *gomitas*.\nLos sabores de hoy son: Fresa' }] }) === 'said_not_available:gomitas', '1) "no tenemos *gomitas*" -> said_not_available (gomitas)');
        check(sig({ replies: [{ content: '✅ Sin toppings.\n\n¿Cuántas unidades deseas?' }] }) === 'old_form:pregunta de cantidad', '1) "¿Cuántas unidades deseas?" -> formulario viejo');
        check(sig({ replies: [{ content: 'Escribe tu dirección, nombre y pago, sepáralos por comas' }] }) === 'old_form:datos separados por comas', '1) "sepáralos por comas" -> formulario viejo');
        check(sig({ path: 'fallback-legacy', customerText: 'hola' }) === 'ai_down', '1) turno del menú viejo -> ai_down');
        check(sig({ customerText: 'no me entiendes, ya te dije que de fresa', replies: [{ content: 'Listo' }] }) === 'customer_frustrated:no le entienden', '1) "no me entiendes" -> cliente molesto (sin guardar su texto)');
        check(sig({ customerText: 'quiero hablar con una persona', replies: [{ content: 'Ya te paso' }] }) === 'customer_frustrated:pide una persona', '1) "hablar con una persona" -> cliente molesto (pide persona)');
        check(sig({ customerText: 'hola', replies: [] }) === 'empty_reply', '1) sin respuesta -> empty_reply');
        check(sig({ customerText: 'quiero una copa', replies: [{ content: '🍦 Copa Osito — $ 13.000. ¿De qué sabores?' }] }) === '', '1) una respuesta normal no marca nada');

        // 2. De punta a punta: el agente responde "no tenemos" y queda para la revisión diaria de Johan
        const c = chat('573011118001@c.us');
        await c.say('tienen de maracuyá?', [C('productos_con_sabor', { sabor: 'maracuyá' })]);
        await c.say('no me entiendes, yo quería otra cosa', [C('responder_breve', { texto: 'Perdona 🙏 ¿Qué te provoca?' })]);
        const ev = store.listDay('heladeria');
        const noHay = ev.find(e => e.type === 'said_not_available');
        check(noHay && noHay.jid === '573011118001@c.us' && noHay.detail === 'maracuyá', '2) el "no tenemos maracuyá" del agente queda registrado con su chat');
        check(ev.some(e => e.type === 'customer_frustrated' && e.detail === 'no le entienden'), '2) el cliente molesto queda registrado');
        const raw = require('fs').readFileSync(process.env.SAFETY_EVENTS_STORE_PATH, 'utf8');
        check(!/yo quería otra cosa|tienen de/i.test(raw), '2) privacidad (ADR-014): lo que escribió el cliente NO se guarda');

        const txt = dailyReview.buildReview({ businessName: 'Mundo Helados', date: '2026-11-30', stats: { chatsInHours: 1, chatsAfterHours: 0, orders: { count: 0, total: 0 } }, events: ev });
        check(/🧐 Respuestas sospechosas: dijo "no tenemos" 1 \(maracuyá\)/.test(txt) && /cliente molesto 1/.test(txt), '2) la revisión diaria muestra las respuestas sospechosas');
        check(/\+57 301 111 8001 — el cliente se mostró molesto/.test(txt) && /wa\.me\/573011118001/.test(txt), '2) ...y el chat para revisar, con su link');
        console.log('\n' + txt + '\n');

        // 3. Un pedido normal no deja señales
        const before = store.listDay('heladeria').length;
        const d = chat('573011118002@c.us');
        await d.say('una limonada natural', [C('agregar_producto', { producto: 'Limonada Natural', cantidad: 1 })]);
        check(store.listDay('heladeria').length === before, '3) un pedido normal no deja ninguna señal');
    } catch (err) {
        failures++;
        console.error('❌ error inesperado:', err.stack || err.message);
    }
    console.log(failures ? `\n❌ ${failures} falla(s)` : '\n✅ Auditoría de respuestas (detector de humo) para la revisión diaria: OK');
    process.exit(failures ? 1 : 0);
})();
