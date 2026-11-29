'use strict';
/**
 * Versión 2 de la heladería: TODO el pedido lo atiende el agente, desde el saludo hasta que el pedido se envía
 * (Johan, 29 nov 2026: "que quede todo el proceso del bot, desde que saludan hasta que se envía el pedido, como agente").
 * IA SIMULADA (las decisiones que tomaría), catálogo realista, WhatsApp falso.
 *
 * Revisa, sobre lo que de verdad le llega al cliente:
 *  - Pedido completo: saludo -> producto -> toppings -> "listo" -> "sí" -> datos -> "sí" -> pedido enviado.
 *  - Los datos de entrega los pide el agente en UN mensaje, sin el formulario viejo ("sepáralos por comas", "Escribe *1*").
 *  - Ni "1" en el resumen del carrito abre el formulario viejo.
 *  - Teléfono: el del WhatsApp; no se pregunta.
 *  - Cliente que vuelve: "lo mismo de la vez pasada" (y con cambios), "la misma dirección", no se le piden otra vez los datos.
 *  - Reglas fijas de Isa: lista COMPLETA de toppings al agregar un producto que los admite; nunca el tiempo de entrega.
 *  - Sin excusas inventadas (regla en el redactor).
 * Uso: node test_v2_pedido_completo_agente.js
 */
const os = require('os');
const path = require('path');
const fs = require('fs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-pedido-'));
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
agentAi.decideTurn = async () => (next ? { calls: next, usage: {}, latencyMs: 1, model: 'mock' } : null);
const profiles = require('./services/customerProfileStore');
const reglasFijas = require('./v2/reglasFijas');
const writer = require('./services/conversationWriter');

let failures = 0;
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
            const sock = { sendMessage: async (to, c, o) => { if (to === jid) sent.push(o && o.caption ? `[imagen] ${o.caption}` : String((c && c.text) || c)); return { id: null }; }, getChatById: async () => null };
            next = calls;
            await handler.processIncomingMessage(sock, { from: jid, text }, ctx);
            all.push({ text, sent });
            return sent.join('\n---\n');
        }
    };
}
function oldFormHits(all) {
    const hits = [];
    for (const t of all) for (const m of t.sent) for (const [re, label] of OLD_FORM) if (re.test(m)) hits.push(`"${t.text}" -> ${label}: ${m.slice(0, 90).replace(/\n/g, ' ')}`);
    return hits;
}

(async () => {
    try {
        // ---------------------------------------------------------------------------------------------------------
        // 1. Cliente nuevo: todo el pedido con el agente.
        // ---------------------------------------------------------------------------------------------------------
        const JID = '573011112233@c.us';
        const a = chat(JID);
        let r = await a.say('hola buenas', [C('saludar')]);
        check(r.length > 0, '1) saludo: el bot responde');

        r = await a.say('quiero una copa osito de fresa, lulo y chocolate', [C('agregar_producto', { producto: 'Copa Osito', cantidad: 1, sabores: ['Fresa', 'Lulo', 'Chocolate'] })]);
        const listed = TOPPINGS.filter(([n]) => r.toLowerCase().includes(n.toLowerCase())).length;
        check(listed === TOPPINGS.length, `1) regla de Isa: al agregar la copa llega la lista COMPLETA de toppings (${listed}/${TOPPINGS.length})`);

        r = await a.say('con queso y zucaritas', [C('elegir_toppings', { toppings: ['queso', 'zucaritas'] })]);
        check(!/¿Cuántas unidades de/i.test(r), '1) falla #2 de la prueba real: no pregunta "¿cuántas unidades de Zucaritas?"');
        check(a.s.carrito.length === 1 && a.s.carrito[0].toppings.length === 2, '1) la copa queda en el carrito con sus 2 toppings');

        r = await a.say('listo eso es todo', [C('ir_a_pagar')]);
        check(a.s.phase === PHASE.CONFIRM_ORDER, '1) "listo": muestra el resumen del carrito');

        r = await a.say('1', [C('confirmar_pedido')]);
        check(!/separad|comas|Escribe/i.test(r), '1) "1" en el resumen ya NO abre el formulario viejo');
        check(/dirección/i.test(r) && /nombre/i.test(r) && /transferencia|efectivo/i.test(r), '1) pide en UN mensaje todo lo que falta (dirección, nombre y pago)');
        check(!/tel[eé]fono/i.test(r) && a.s.order.telefono === '573011112233', '1) el teléfono es el del WhatsApp: no se pregunta');

        r = await a.say('Calle 10 #20-30 barrio Centro, a nombre de Ana Pérez, pago en efectivo', [
            C('fijar_direccion', { direccion: 'Calle 10 #20-30 barrio Centro' }), C('fijar_nombre', { nombre: 'Ana Pérez' }), C('fijar_metodo_pago', { metodo: 'efectivo' })
        ]);
        check(a.s.phase === PHASE.FINALIZE_ORDER && /Resumen final/i.test(r), '1) con todo junto pasa directo al resumen final');
        if (process.env.DEBUG_V2) console.log('RESUMEN 1:', JSON.stringify(r));
        check(/Calle 10 #20-30/.test(r) && /Ana Pérez/.test(r) && /Total a pagar:[^\n]*16\.500/.test(r), '1) el resumen trae los datos y el total del sistema ($13.000 + queso $2.500 + zucaritas $1.000 = $16.500)');

        const before = postedOrders;
        r = await a.say('sí, confirmo', [C('confirmar_pedido')]);
        check(postedOrders > before, '1) "sí": el pedido se ENVÍA al negocio');
        check(profiles.get('heladeria', JID) && profiles.get('heladeria', JID).address === 'Calle 10 #20-30 barrio Centro', '1) quedan guardados sus datos y su pedido para la próxima vez');
        const hits1 = oldFormHits(a.all);
        check(hits1.length === 0, `1) en TODA la conversación: nada del formulario viejo ni tiempo de entrega${hits1.length ? `\n   ${hits1.join('\n   ')}` : ''}`);

        // ---------------------------------------------------------------------------------------------------------
        // 2. Vuelve: "lo mismo de la vez pasada, pero de mora" -> no se le piden los datos otra vez.
        // ---------------------------------------------------------------------------------------------------------
        const b = chat(JID);
        r = await b.say('quiero lo mismo de la vez pasada pero con mora en vez de lulo', [
            C('repetir_ultimo_pedido'),
            C('editar_producto_del_pedido', { producto: 'Copa Osito', sabores: ['Fresa', 'Mora', 'Chocolate'] })
        ]);
        const item = (b.s.carrito || [])[0];
        const sabores = item ? (item.sabores || []).map((x) => (x && (x.NombreProducto || x.nombre)) || x) : [];
        check(b.s.carrito.length === 1 && item.nombre === 'Copa Osito', '2) "lo mismo de la vez pasada": la copa vuelve al carrito');
        check(sabores.includes('Mora') && !sabores.includes('Lulo'), `2) ...con el cambio pedido (${sabores.join(', ')})`);
        check((item.toppings || []).length === 2, '2) ...y con sus toppings de siempre');

        r = await b.say('listo', [C('ir_a_pagar')]);
        r = await b.say('sí', [C('confirmar_pedido')]);
        check(b.s.phase === PHASE.FINALIZE_ORDER, '2) al confirmar NO le pide datos: va directo al resumen final');
        check(/mismos datos de tu pedido anterior/i.test(r) && /Calle 10 #20-30/.test(r) && /Ana Pérez/.test(r), '2) le avisa que usó sus datos de la vez pasada (y puede cambiarlos)');
        const before2 = postedOrders;
        await b.say('sí', [C('confirmar_pedido')]);
        check(postedOrders > before2, '2) "sí": pedido enviado');

        // ---------------------------------------------------------------------------------------------------------
        // 3. "A la misma dirección" a mitad del pedido.
        // ---------------------------------------------------------------------------------------------------------
        const c = chat(JID);
        c.s.order = { items: [], _prefillDone: true }; // como si fuera a otra persona: sin relleno automático
        await c.say('una limonada natural', [C('agregar_producto', { producto: 'Limonada Natural', cantidad: 1 })]);
        await c.say('listo', [C('ir_a_pagar')]);
        r = await c.say('sí', [C('confirmar_pedido')]);
        check(/dirección/i.test(r), '3) sin relleno: pide la dirección');
        r = await c.say('a la misma dirección de la otra vez', [C('usar_datos_anteriores', { dato: 'direccion' })]);
        check(c.s.order.address === 'Calle 10 #20-30 barrio Centro', '3) "la misma dirección": usa la guardada (falla #4 de la prueba real)');
        check(!/dirección/i.test(r.split('\n').pop() || ''), '3) y no vuelve a pedir la dirección');

        // ---------------------------------------------------------------------------------------------------------
        // 4. Cliente nuevo pide "la misma dirección": no se inventa.
        // ---------------------------------------------------------------------------------------------------------
        const d = chat('573099990000@c.us');
        await d.say('un cono sencillo de fresa', [C('agregar_producto', { producto: 'Cono Sencillo', cantidad: 1, sabores: ['Fresa'] }), C('sin_toppings')]);
        r = await d.say('mándalo a la misma dirección', [C('usar_datos_anteriores', { dato: 'direccion' })]);
        check(!d.s.order.address && /no tengo/i.test(r), '4) cliente nuevo: no inventa una dirección, la pide');

        // ---------------------------------------------------------------------------------------------------------
        // 5. Regla de Isa: nunca el tiempo de entrega (aunque la IA lo diga).
        // ---------------------------------------------------------------------------------------------------------
        doubtAnswer = 'Te llega en 30 minutos aprox 🛵 ¡Gracias por pedir!';
        const e = chat('573088887777@c.us');
        r = await e.say('en cuanto tiempo me llega el pedido?', [C('responder_pregunta', { pregunta: 'en cuanto tiempo me llega el pedido?' })]);
        check(!/30 minutos/.test(r), '5) "¿en cuánto tiempo llega?": la cifra inventada no sale (candado de cifras)');
        const f = chat('573077776666@c.us'); // otro chat: el anterior quedó con una persona del equipo
        r = await f.say('ok gracias', [C('responder_breve', { texto: '¡Con gusto! Tu pedido llega en 20 minutos 😊' })]);
        if (process.env.DEBUG_V2) console.log('RESPUESTA 5b:', JSON.stringify(r));
        check(r.length > 0 && !/20 minutos/.test(r), '5) aunque la IA escriba "llega en 20 minutos", al cliente no le llega la cifra (último filtro)');
        const filtrado = reglasFijas.aplicar([{ content: 'Listo 🙌 Llega en 20 a 30 min.\n¿Algo más?' }, { content: { imagen: true } }], { sinTiempoDeEntrega: true });
        check(filtrado[0].content.includes(reglasFijas.FRASE_TIEMPO) && /¿Algo más\?/.test(filtrado[0].content) && filtrado[1].content.imagen, '5) el filtro cambia solo la frase del tiempo por la de Isa (lo demás y las imágenes quedan igual)');
        check(reglasFijas.sinTiempoDeEntrega('Abrimos de 2 a 10 pm').changed === false, '5) el horario del local no se toca');

        // ---------------------------------------------------------------------------------------------------------
        // 6. Sin excusas inventadas.
        // ---------------------------------------------------------------------------------------------------------
        const prompt = writer.buildPrompt({ businessName: 'Mundo Helados' });
        check(/Nunca inventes excusas/.test(prompt) && /Nunca digas cuánto se demora/.test(prompt), '6) el redactor tiene la regla: sin excusas y sin tiempos (falla #5 de la prueba real)');
    } catch (e) {
        failures++;
        console.error('Error en la prueba:', e.stack || e.message);
    } finally {
        try { profiles.close(); } catch (_) {}
        fs.rmSync(TMP, { recursive: true, force: true });
        console.log(failures ? `\n❌ ${failures} prueba(s) fallaron` : '\n✅ Versión 2: el pedido completo con el agente, todo bien');
        process.exit(failures ? 1 : 0);
    }
})();
