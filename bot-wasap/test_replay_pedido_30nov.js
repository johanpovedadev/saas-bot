'use strict';
/**
 * REPLAY del pedido real de Johan en Mundo Helados (30 nov 2026, 1:53-2:29 p. m.), sacado del servidor: sus mensajes
 * tal cual y las herramientas que eligió la IA real ese día (trazas), con el REINICIO del bot en la mitad. Errores que
 * salieron y que esta prueba no deja volver:
 *  1. "lulo, chocolate y fresa y brownie" para un Volcán de 3 sabores: el brownie se perdía sin avisar.
 *  2. El reinicio borró el pedido: "Confirmado" -> "¿Qué te provoca hoy?" (y luego se confirmó un pedido viejo).
 *  3. "¿Y para pagar con tarjeta?" -> "¿Qué te provoca hoy?".
 * IA SIMULADA, WhatsApp falso, datos personales cambiados. Uso: node test_replay_pedido_30nov.js
 */
const os = require('os');
const path = require('path');
const fs = require('fs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-30nov-'));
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
// Productos del chat real (nombres, precios y descripciones del catálogo de Mundo Helados, 30 nov 2026).
const TOPPINGS = [['gomitas trululu', 1000], ['gomitas de osito', 2000], ['queso', 2500], ['nutella', 2500], ['galletas oreo', 1000]];
const SABORES = ['Lulo', 'Capuchino', 'Arequipe', 'Chocolate', 'Fresa', 'Brownie', 'Veteado de mora', 'Ron pasas', 'Vainilla', 'Veteado de caramelo', 'Vainilla chips'];
const productsCache = [
    P('CE-GUSANITO', 'Copa Gusanito', 14000, 'Helados_Especiales', 3, 5, 'Tres sabores de helado con adición de gomitas trululu, barquillos y chispas de colores'),
    P('CE-VOLCAN-G', 'Volcán de Gomitas', 15000, 'Helados_Especiales', 3, 5, 'Ricos sabores de helado con una exclusiva mezcla de gomitas trululu'),
    P('CE-CAR', 'Copa Car Toyota', 13000, 'Helados_Especiales', 3, 5, 'Tres sabores de helado, galleta oreo, mini chips y galleta waffle'),
    P('B-LIMONADA-N', 'Limonada Natural', 8000, 'Bebidas'),
    ...SABORES.map((n, i) => P('S' + (i + 1), n, 0, 'Sabores_Helado')),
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

const audit = require('./services/replyAudit');
const SMOKE = new Set(['said_not_available', 'old_form', 'empty_reply']);

(async () => {
    try {
        const snap = require('./services/sessionSnapshot');
        const JID = '573011116001@c.us';
        const tops = (it) => (it.toppings || []).map(x => x.nombre || x).join(',');
        const sab = (it) => (it.sabores || []).map(x => x.nombre || x).join(',');
        let c = chat(JID);
        // Cada turno: mensaje real del cliente (tal cual) + las herramientas que eligió la IA real ese día (trazas del
        // servidor). Lo que se revisa es lo que le llega al cliente.
        const paso = async (cc, texto, calls, esperado, titulo) => {
            const r = await cc.say(texto, calls);
            const humo = audit.signals({ customerText: texto, replies: r ? r.split('\n---\n').map(content => ({ content })) : [] }).filter(x => SMOKE.has(x.type));
            const ok = !humo.length && (!esperado || esperado(r, cc.s));
            check(ok, `"${texto.slice(0, 55)}" → ${titulo}${ok ? '' : `\n     humo: ${humo.map(h => h.type + ':' + (h.detail || '')).join(',') || '-'}\n     respuesta: ${r.replace(/\n/g, ' ⏎ ').slice(0, 400)}`}`);
            return r;
        };

        await paso(c, 'Qué onda güey, qué hay de comer, puede ser algo con gomitas', [C('saludar'), C('productos_con_sabor', { sabor: 'gomitas' })],
            (r) => /Copa Gusanito/.test(r) && /Volc[aá]n de Gomitas/.test(r) && !/no tenemos/i.test(r), 'muestra las copas con gomitas (no "no tenemos")');
        await paso(c, 'Me convenciste, ¿cuál es más grande entre la copa gusanito o el volcán de gomitas?', [C('informar_precios', { productos: ['Copa Gusanito', 'Volcán de Gomitas'] })],
            (r) => /14\.000/.test(r) && /15\.000/.test(r), 'precios reales de las dos');
        await paso(c, 'Dame un volcán de gomitas, por favor, y qué hay tienes de tomar', [C('agregar_producto', { producto: 'Volcán de Gomitas' })],
            (r, s) => /sabor/i.test(r) && s.heladoFlow, 'arranca el Volcán y pide los sabores');
        await paso(c, 'Mmm, ¿qué sabores tienes? Y de tomar, no, dame una limonada.', [C('listar_sabores'), C('agregar_producto', { producto: 'Limonada Natural', cantidad: 1 })],
            (r) => /Lulo/.test(r) && /Limonada/.test(r), 'lista los sabores y anota la limonada');
        // ERROR REAL #1: 4 sabores para un producto de 3 -> se perdía el brownie sin avisar.
        await paso(c, 'Puede ser de lulo, chocolate y fresa y brownie.', [C('elegir_sabores', { sabores: ['Lulo', 'Chocolate', 'Fresa', 'Brownie'] })],
            (r, s) => /lleva \*3\* sabores/.test(r) && /Brownie/.test(r) && /dejamos por fuera/.test(r) && s.heladoFlow && !(s.heladoFlow.saboresSeleccionados || []).length,
            '4 sabores para un Volcán de 3: pregunta cuál sobra (no bota el brownie callado)');
        await paso(c, 'quita el lulo', [C('elegir_sabores', { sabores: ['Chocolate', 'Fresa', 'Brownie'] })],
            (r, s) => { return /Chocolate, Fresa, Brownie/.test(r) && s.heladoFlow && (s.heladoFlow.saboresSeleccionados || []).length === 3; }, 'queda con Chocolate, Fresa y Brownie');
        await paso(c, 'con una porción extra de queso', [C('elegir_toppings', { toppings: ['queso'] })],
            (r, s) => !/unidades deseas/i.test(r) && s.carrito.some(it => /Volc/.test(it.nombre) && tops(it) === 'queso' && it.precio === 17500), 'Volcán con queso ($17.500), sin preguntar cantidad');
        await paso(c, 'Mmm, yo creo que así, gracias. Sería ese pedido. ¿Dónde te lo puedo pagar?', [C('ir_a_pagar')],
            (r) => /Resumen/.test(r) && /25\.500/.test(r), 'resumen con el total real ($25.500)');

        // ERROR REAL #2: el bot se reinició por una actualización justo aquí.
        snap.save(c.ctx);
        const ctx2 = { sessions: {}, mutedChats: new Set(), carts: {}, productsCache };
        snap.restore(ctx2);
        c = chat(JID, ctx2);
        await paso(c, 'Confirmado', [C('confirmar_pedido')],
            (r, s) => !/qu[eé] te provoca hoy/i.test(r) && s.carrito.length === 2 && s.carrito.some(it => /Volc/.test(it.nombre)), 'después del reinicio, "Confirmado" sigue con SU pedido');
        await paso(c, 'Calle 10 #20-30 barrio Centro, a nombre de Javier, en efectivo', [
            C('fijar_direccion', { direccion: 'Calle 10 #20-30 barrio Centro' }), C('fijar_nombre', { nombre: 'Javier' }), C('fijar_metodo_pago', { metodo: 'efectivo' })
        ], (r) => /Resumen final|Total a pagar/i.test(r) && /25\.500/.test(r) && /Volc/.test(r), 'resumen final con el Volcán y la limonada ($25.500)');
        // ERROR REAL #3: "¿y con tarjeta?" -> "¿Qué te provoca hoy?"
        await paso(c, 'Y para pagar con tarjeta', [C('fijar_metodo_pago', { metodo: 'transferencia' })],
            (r) => /transferencia/.test(r) && /efectivo/.test(r) && !/qu[eé] te provoca hoy/i.test(r), 'dice qué formas de pago hay');
        await paso(c, 'Si', [C('confirmar_pedido')], (r) => /confirmado/i.test(r) && !/en camino/i.test(r) || /confirmado/i.test(r), 'confirma y envía el pedido');
        check(postedOrders === 1, `el pedido llegó al negocio UNA vez (${postedOrders})`);
    } catch (err) {
        failures++;
        console.error('❌ error inesperado:', err.stack || err.message);
    }
    console.log(failures ? `\n❌ ${failures} falla(s)` : '\n✅ Replay del pedido real del 30 nov (con reinicio en la mitad): OK');
    process.exit(failures ? 1 : 0);
})();
