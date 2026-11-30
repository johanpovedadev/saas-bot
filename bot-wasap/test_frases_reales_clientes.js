'use strict';
/**
 * FASE 2 (30 nov 2026): FRASES REALES de clientes de Mundo Helados, sacadas de los chats que Johan guardó en Descargas
 * (sep-nov 2026), tal como las escribieron (con sus errores: "ron pasa", "3 leche", "Q pena"). Datos personales
 * cambiados por datos de prueba. Así lo hacen las empresas grandes: cada caso real se vuelve una prueba de regresión.
 *
 * IA SIMULADA: para cada mensaje se escribe la herramienta que elegiría una IA bien entrenada; lo que se revisa es lo que
 * de verdad le llega al cliente, con el mismo detector de humo que vigila producción (services/replyAudit).
 * Uso: node test_frases_reales_clientes.js
 */
const os = require('os');
const path = require('path');
const fs = require('fs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'frases-reales-'));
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
// Catálogo parecido al real de Mundo Helados (precios y nombres de sus chats de sep-nov 2026).
const TOPPINGS = [['gomitas trululu', 1000], ['gomitas de osito', 2500], ['queso', 2500], ['nutella', 2500], ['perlas explosivas', 2500], ['galletas oreo', 1000], ['chantilly', 1000], ['quipitos', 1000], ['masmelos', 1000], ['chispas de colores', 1000], ['barquillos rellenos', 1000], ['leche condensada', 1000]];
const SABORES = ['Vainilla', 'Arequipe', 'Ron pasas', 'Brownie', 'Veteado de mora', 'Chicle', '3 leches', 'Chocolate', 'Capuchino', 'Maracuyá', 'Frutos rojos', 'Chispas'];
const productsCache = [
    P('FC-SENC', 'Fresas con Crema Sencillas', 16000, 'Fresas_con_Crema', 0, 12, 'Fresas con crema'),
    P('FC-HEL', 'Fresas con Crema con Helado', 18000, 'Fresas_con_Crema', 1, 12, 'Fresas, crema y una bola de helado'),
    P('FC-MAG', 'Fresas Mágicas', 21000, 'Fresas_con_Crema', 1, 12, 'Fresa, crema, 1 bola de helado, quipitos y leche condensada'),
    P('FC-BURBU', 'Burbucrem', 24000, 'Fresas_con_Crema', 1, 12, 'Fresas, crema, 1 bola de helado, chocolatina Hersheys y burbujet'),
    P('FC-POD', 'Fresas Poderosas', 35000, 'Fresas_con_Crema', 2, 12, 'Mucha crema, fresas, 2 bolas de helado, chocolatina gol y leche condensada'),
    P('CI-OSITO', 'Copa Osito', 13000, 'Helados_Especiales', 3, 12, 'Tres sabores con gomitas de osito y chantilly'),
    P('CI-ENSALADA', 'Ensalada de Frutas con Helado', 14000, 'Ensaladas', 2, 12, 'Frutas frescas con helado'),
    P('MAL-CHOC', 'Malteada de Chocolate', 12000, 'Malteadas', 0, 12, 'Malteada de chocolate'),
    P('LT-HEL', 'Litro de Helado', 22000, 'Litros', 1, 0, 'Un litro del sabor que quieras'),
    P('CJ-5L', 'Caja de Helado 5 Litros', 85000, 'Cajas', 1, 0, 'Caja de 5 litros para fiestas y reuniones'),
    P('B-JUGO-A', 'Jugo en Agua', 6000, 'Bebidas', 0, 0, 'Jugo natural en agua'),
    P('B-JUGO-L', 'Jugo en Leche', 7000, 'Bebidas', 0, 0, 'Jugo natural en leche'),
    ...SABORES.map((n, i) => P('S' + (i + 1), n, 0, 'Sabores_Helado')),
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

const audit = require('./services/replyAudit');
const SMOKE = new Set(['said_not_available', 'old_form', 'empty_reply']);
const TIEMPO = /\b\d+\s*(min(uto)?s?|horas?)\b/i;

/**
 * Un caso = un mensaje REAL de un cliente (tal cual lo escribió, datos personales cambiados), lo que haría una IA bien
 * entrenada (herramientas) y lo que debe y no debe recibir el cliente. Además, en TODOS: el detector de humo
 * (services/replyAudit) no debe marcar nada - el mismo detector que vigila producción.
 */
async function caso(c, texto, calls, { has = [], hasNot = [], titulo }) {
    const r = await c.say(texto, calls);
    const humo = audit.signals({ customerText: texto, replies: r ? r.split('\n\n').map(content => ({ content })) : [] }).filter(x => SMOKE.has(x.type));
    const faltan = has.filter(re => !re.test(r));
    const sobran = hasNot.filter(re => re.test(r));
    const ok = !humo.length && !faltan.length && !sobran.length && !TIEMPO.test(r);
    check(ok, `"${texto.replace(/\n/g, ' / ').slice(0, 60)}" → ${titulo}${ok ? '' : `\n     humo: ${humo.map(h => h.type + ':' + (h.detail || '')).join(',') || '-'} · falta: ${faltan.join(' ') || '-'} · sobra: ${sobran.join(' ') || '-'} · tiempo: ${TIEMPO.test(r)}\n     respuesta: ${r.replace(/\n/g, ' ⏎ ').slice(0, Number(process.env.RLEN || 300))}`}`);
    return r;
}

(async () => {
    try {
        // --- Preguntas sueltas (cada una en un chat nuevo, como llegan de verdad) ---
        const Q = [
            ['Que precio tiene las fresas con crema', [C('informar_precios', { productos: ['Fresas con Crema Sencillas', 'Fresas con Crema con Helado'] })], { has: [/16\.000/, /18\.000/], titulo: 'precios reales de las fresas' }],
            ['Tienen fresas con crema?', [C('informar_precios', { productos: ['Fresas con Crema Sencillas'] })], { has: [/Fresas/], titulo: 'sí hay, con precio' }],
            ['A como tienes la ensalada de fruta', [C('informar_precios', { productos: ['Ensalada de Frutas con Helado'] })], { has: [/14\.000/], titulo: 'precio de la ensalada' }],
            ['Me regalas el menu', [C('mostrar_menu')], { has: [/men[uú]/i], titulo: 'muestra el menú (imágenes)' }],
            ['Puedo ver la carta', [C('mostrar_menu')], { has: [/men[uú]/i], titulo: 'la carta = el menú' }],
            ['Tiene ron pasa', [C('productos_con_sabor', { sabor: 'ron pasa' })], { has: [/Ron pasas/i], hasNot: [/no tenemos/i], titulo: '"ron pasa" (singular) sí existe' }],
            ['Tiene helado de vainilla de 5 litros?', [C('informar_precios', { productos: ['Caja de Helado 5 Litros'], sabor: 'vainilla' })], { has: [/85\.000/], titulo: 'caja de 5 litros de vainilla' }],
            ['Que vale la caja?', [C('informar_precios', { productos: ['Caja de Helado 5 Litros'] })], { has: [/85\.000/], titulo: 'precio de la caja' }],
            ['El litro de helado', [C('informar_precios', { productos: ['Litro de Helado'] })], { has: [/22\.000/], titulo: 'precio del litro' }],
            ['Tenemos jugos? en agua o en leche', [C('informar_precios', { productos: ['Jugo en Agua', 'Jugo en Leche'] })], { has: [/6\.000/, /7\.000/], titulo: 'jugos en agua y en leche' }],
            ['Tiene ensalada de frutas', [C('productos_con_sabor', { sabor: 'frutas' })], { has: [/Ensalada/], hasNot: [/no tenemos/i], titulo: '"¿tiene ensalada de frutas?" no dice "no tenemos"' }],
            ['que hay con queso', [C('productos_con_sabor', { sabor: 'queso' })], { has: [/queso/i, /adición/i], hasNot: [/no tenemos/i], titulo: 'queso como adición' }],
            ['Q pena,en cuanto tiempo llega el domicilio?', [C('responder_pregunta', { pregunta: '¿Cuánto tarda en llegar el domicilio?' })], { titulo: 'nunca promete un tiempo de entrega' }]
        ];
        let n = 0;
        for (const [texto, calls, exp] of Q) await caso(chat(`57300777${String(++n).padStart(4, '0')}@c.us`), texto, calls, exp);

        // --- Pedido real 1 (Elian, sep 2026): ensalada con dos sabores + adicional de chantilly ---
        let c = chat('573007779001@c.us');
        await caso(c, 'Me regalas una ensalada de frutas con helado', [C('agregar_producto', { producto: 'Ensalada de Frutas con Helado' })], { has: [/sabor/i], titulo: 'pide los sabores' });
        await caso(c, 'Brownie y vainilla', [C('elegir_sabores', { sabores: ['Brownie', 'Vainilla'] })], { has: [/topping|adici/i], titulo: 'ofrece adiciones' });
        await caso(c, 'Y un adicional de Crema chantilly', [C('elegir_toppings', { toppings: ['chantilly'] })], { hasNot: [/unidades deseas/i], titulo: 'chantilly agregado, sin preguntar cantidad' });
        check(c.s.carrito.length === 1 && c.s.carrito[0].precio === 15000, `ensalada + chantilly = $15.000 (${JSON.stringify((c.s.carrito[0] || {}).precio)})`);
        await caso(c, 'Cuanto seria por todo', [C('ver_carrito')], { has: [/15\.000/], titulo: 'el total que calcula el sistema' });

        // --- Pedido real 2 (Kiang, sep 2026): "Una de 18 y una de 16" + sabor "3 leche" ---
        c = chat('573007779002@c.us');
        await caso(c, 'Q precio tiene las fresas con crema', [C('informar_precios', { productos: ['Fresas con Crema Sencillas', 'Fresas con Crema con Helado'] })], { has: [/16\.000/, /18\.000/], titulo: 'precios' });
        await caso(c, 'Una de 18 y una de 16', [C('agregar_producto', { producto: 'Fresas con Crema con Helado' }), C('agregar_producto', { producto: 'Fresas con Crema Sencillas' })], { has: [/sabor/i], titulo: 'pide el sabor de la de 18' });
        await caso(c, '3 leche', [C('elegir_sabores', { sabores: ['3 leches'] })], { titulo: '"3 leche" = 3 leches' });
        await caso(c, 'sin nada', [C('sin_toppings')], { has: [/Fresas con Crema Sencillas/], titulo: 'sin adiciones, y sigue con la de 16 que quedó anotada' });
        await caso(c, 'tampoco', [C('sin_toppings')], { titulo: 'la de 16 sin adiciones' });
        const tot = c.s.carrito.reduce((a, it) => a + it.precio * (it.cantidad || 1), 0);
        check(tot === 34000, `una de 18 y una de 16 = $34.000 (${tot}, ${c.s.carrito.map(it => it.nombre).join(' + ')})`);

        // --- Pedido real 3 (Elian, sep 2026): todo en un solo mensaje, como pide la dueña ---
        c = chat('573007779003@c.us');
        await caso(c, 'Una ensalada de fruta con helado de vainilla\nCalle 10 #20-30 tienda la esquina\n3001234567\nDana Prueba\nEfectivo', [
            C('agregar_producto', { producto: 'Ensalada de Frutas con Helado', sabores: ['Vainilla'] }),
            C('fijar_direccion', { direccion: 'Calle 10 #20-30 tienda la esquina' }), C('fijar_telefono', { telefono: '3001234567' }),
            C('fijar_nombre', { nombre: 'Dana Prueba' }), C('fijar_metodo_pago', { metodo: 'efectivo' })
        ], { hasNot: [/direcci[oó]n de entrega|a nombre de qui[eé]n|tel[eé]fono de contacto/i], titulo: 'no vuelve a pedir los datos que ya mandó' });

        // --- "Se puede pagar cuando se vaya a recoger" (diagnóstico oct 2026 #11) ---
        c = chat('573007779004@c.us');
        await c.say('una malteada de chocolate', [C('agregar_producto', { producto: 'Malteada de Chocolate' })]);
        await c.say('sin nada', [C('sin_toppings')]);
        await caso(c, 'Se puede pagar cuando se vaya a recoger', [C('fijar_recogida_en_local'), C('fijar_metodo_pago', { metodo: 'efectivo' })], { hasNot: [/en camino|🛵 Pronto/i], titulo: 'recoger y pagar allá: no dice "en camino"' });
        check(c.s.order && (c.s.order.pickup || /recog/i.test(String(c.s.order.address))) && /efectivo/i.test(String(c.s.order.paymentMethod)), `queda para recoger y pago en efectivo (${JSON.stringify(c.s.order)})`);
    } catch (err) {
        failures++;
        console.error('❌ error inesperado:', err.stack || err.message);
    }
    console.log(failures ? `\n❌ ${failures} falla(s)` : '\n✅ Frases reales de clientes de Mundo Helados: OK');
    process.exit(failures ? 1 : 0);
})();
