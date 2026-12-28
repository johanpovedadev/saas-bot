'use strict';
/**
 * Leo para negocios en la versión paga (Johan, 28 dic 2026):
 *  - Al entrar al agente, Leo pregunta una vez: ¿personal o negocio? Con negocio pide el nombre. Se cambia de modo
 *    después ("pasame a mi negocio", "volvamos a lo personal").
 *  - Factura en foto → proveedor, fecha, número, IVA y total; compra o venta; queda en el cuaderno del negocio, aparte
 *    de la plata personal. Resumen del mes con ventas, compras, resultado e IVA.
 *  - Inventario: "llegaron 3 iPhone 13 azules a 1.200.000", "vendí 1 iPhone 13 azul", avisa cuando se acaba y no
 *    resta lo que no hay.
 * IA simulada (transporte falso, sin red). Uso: node test_finance_agente_negocio.js
 */
const assert = require('assert');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const fs = require('fs');

const TMP_DB = path.join(os.tmpdir(), `leo_agente_negocio_${process.pid}.db`);
process.env.NODE_ENV = 'test';
process.env.BUSINESS_KEY = 'finance';
process.env.FINANCE_DB_PATH = TMP_DB;
process.env.FINANCE_ENCRYPTION_KEY = process.env.FINANCE_ENCRYPTION_KEY || crypto.randomBytes(32).toString('base64');
process.env.TIME_WRITING_SIMULATION_MS = '1';
process.env.FINANCE_AI_USAGE_LOG = path.join(os.tmpdir(), `leo_agente_negocio_usage_${process.pid}.jsonl`);
process.env.OPENROUTER_API_KEY = 'sk-or-test-clave-falsa-0000000000000000';
process.env.GEMINI_API_KEY = 'gemini-test-clave-falsa-000000000000000';
process.env.LEO_TRIAL_PROMO_UNTIL = '2000-01-01';
process.env.LEO_AGENTE_PAGO = '1';

const PHASE = require('./utils/phases');
const provider = require('./services/financeAiProvider');
const business = require('./services/financeBusiness');
const inventory = require('./services/financeInventory');
const financeStore = require('./services/financeStore');
const financeFlow = require('./handlers/flows/finance.flow.js');
const financeAdmin = require('./services/financeAdmin');
const { todayInBogota } = require('./utils/financeDate');

const JID = '5730000097895@telegram';
const OTHER = '5730000097896@telegram';
const TODAY = todayInBogota();
const MONTH = TODAY.slice(0, 7);

const bodies = [];
let script = [];   // por vuelta: lista de llamadas a herramientas, o un string (respuesta JSON de texto, para la foto)
provider._setTransports({
    openRouter: async (body) => {
        bodies.push(body);
        const next = script.length > 0 ? script.shift() : [];
        if (typeof next === 'string') return { model: body.model, choices: [{ message: { content: next } }], usage: {} };
        return {
            model: body.model,
            choices: [{ message: { content: next.length ? null : 'nada', tool_calls: next.map((c, i) => ({ id: `c${i}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args || {}) } })) } }],
            usage: {},
        };
    },
    gemini: async () => { throw new Error('Gemini caído (prueba)'); },
});

const sent = [];
const sock = { sendMessage: async (jid, payload) => { if (typeof payload === 'string') sent.push(payload); }, getChatById: async () => null };
const ctx = { sessions: {}, mutedChats: new Set(), carts: {}, lastSent: {}, botEnabled: true, order: {}, geminiKey: null, geminiAvailable: false, productsCache: [] };

function resetUser(jid, extra = {}) {
    financeStore.saveFinance(jid, { name: 'Prueba', balance: 300000, todaySpending: 0, transactions: [], loans: [], lastCheckinDate: TODAY, ...extra });
    ctx.sessions[jid] = { phase: PHASE.FIN_MAIN, jid };
    ctx.lastButtons = {};
    bodies.length = 0;
    script = [];
}

async function send(jid, text, rounds = []) {
    script = rounds.map((r) => (typeof r === 'string' ? r : r.slice()));
    sent.length = 0;
    await financeFlow.handle(sock, jid, text, ctx.sessions[jid], ctx);
    return sent.join('\n');
}

async function sendPhoto(jid, invoiceJson) {
    script = [JSON.stringify(invoiceJson)];
    const mark = await financeFlow.transcribeImage('QUFBQQ==', ctx.sessions[jid], 'image/jpeg');
    return send(jid, mark);
}

const biz = (jid) => financeStore.loadFinance(jid).business || {};

(async () => {
    try {
        for (const j of [JID, OTHER]) { financeAdmin.registerUser(j, 'Negocio'); financeAdmin.setTier(j, 'master', 30); }

        // --- 1. La pregunta de entrada: una vez, después de atender su primer mensaje ---
        resetUser(JID);
        let r = await send(JID, '¿cuánto tengo?', [[{ name: 'ver_saldo' }], [{ name: 'responder', args: { texto: 'Tenés $300.000.' } }]]);
        assert.ok(r.includes('$300.000') && r.includes(business.MODE_QUESTION.split('\n')[0]), `responde y pregunta: ${r}`);
        r = await send(JID, 'almuerzo 15 mil', [[{ name: 'registrar_gasto', args: { monto: 15000, descripcion: 'almuerzo', categoria: 'Comida' } }]]);
        assert.ok(!r.includes('para *tus gastos personales*'), 'la pregunta va una sola vez');
        console.log('OK: al entrar al agente Leo atiende el mensaje y pregunta una sola vez si es personal o negocio');

        // --- 2. Botón "Mi negocio" → pide el nombre; el nombre sale de sus palabras ---
        r = await send(JID, business.BUTTON.BUSINESS);
        assert.ok(r.includes(business.ASK_NAME), r);
        assert.strictEqual(biz(JID).pending, 'nombre');
        r = await send(JID, 'se llama Celulares Lion', [[{ name: 'cambiar_modo', args: { modo: 'negocio', nombre_negocio: 'Celulares Lion' } }]]);
        assert.ok(/Celulares Lion/.test(r), r);
        assert.strictEqual(biz(JID).mode, 'negocio');
        assert.strictEqual(biz(JID).businesses[0].name, 'Celulares Lion');
        console.log('OK: "Mi negocio" pide el nombre y "se llama Celulares Lion" abre el cuaderno del negocio');

        // Un nombre que la IA inventa no se guarda: vuelve a pedir el nombre.
        resetUser(OTHER, { business: { mode: 'negocio', pending: 'nombre', asked: true, businesses: [], docs: [] } });
        r = await send(OTHER, 'mi tienda de barrio', [[{ name: 'cambiar_modo', args: { modo: 'negocio', nombre_negocio: 'Supermercados Éxito' } }]]);
        assert.strictEqual((biz(OTHER).businesses || []).length, 0, `nombre inventado: ${r}`);
        assert.ok(r.includes(business.ASK_NAME), r);
        // Con la IA caída y el nombre pendiente, lo que escribió es el nombre.
        r = await send(OTHER, 'Tienda Doña Rosa', [[], [], []]);
        assert.strictEqual(biz(OTHER).businesses[0].name, 'Tienda Doña Rosa', r);
        console.log('OK: un nombre de negocio inventado por la IA no se guarda; sin IA, lo escrito es el nombre');

        // --- 3. Factura en foto → compra; queda en el negocio y NO toca la plata personal ---
        const before = financeStore.loadFinance(JID);
        r = await sendPhoto(JID, { es_factura: true, proveedor: 'Distrimóvil SAS', nit: '900123456-1', numero: 'FE-881', fecha: `${MONTH}-05`, subtotal: 2000000, iva: 380000, total: 2380000 });
        assert.ok(r.includes('Distrimóvil SAS') && r.includes('$2.380.000') && r.includes('$380.000') && /compra o como venta/.test(r), r);
        r = await send(JID, business.BUTTON.INVOICE_EXPENSE);
        assert.ok(/compra \(gasto\)/.test(r) && r.includes('Celulares Lion'), r);
        const after = financeStore.loadFinance(JID);
        assert.strictEqual(after.balance, before.balance, 'la factura del negocio no toca el saldo personal');
        assert.strictEqual(after.transactions.length, before.transactions.length, 'ni los gastos personales');
        assert.deepStrictEqual(after.business.docs.map((d) => [d.tipo, d.total, d.iva]), [['gasto', 2380000, 380000]]);
        console.log('OK: foto de factura → proveedor, número, IVA y total; "Compra" la guarda en el negocio, sin tocar lo personal');

        // La misma factura otra vez avisa que ya está; una venta con lenguaje natural.
        r = await sendPhoto(JID, { proveedor: 'Distrimóvil SAS', numero: 'FE-881', fecha: `${MONTH}-05`, subtotal: 2000000, iva: 380000, total: 2380000 });
        assert.ok(/ya la anotaste/.test(r), r);
        r = await send(JID, 'no, esa no la anotes', [[{ name: 'guardar_factura', args: { tipo: 'descartar' } }]]);
        assert.strictEqual(biz(JID).docs.length, 1, r);
        r = await sendPhoto(JID, { proveedor: 'Celulares Lion', numero: 'V-12', fecha: `${MONTH}-10`, subtotal: 2521008, iva: 478992, total: 3000000, cliente: 'Pedro' });
        r = await send(JID, 'esa es una venta que hice', [[{ name: 'guardar_factura', args: { tipo: 'ingreso' } }]]);
        assert.ok(/venta \(ingreso\)/.test(r), r);
        // Una foto que no es factura no se anota.
        r = await sendPhoto(JID, { es_factura: false });
        assert.ok(r.includes('No alcancé a leer bien esa factura'), r);
        console.log('OK: factura repetida avisa; "esa es una venta" la guarda como ingreso; una foto que no es factura no se anota');

        // --- 4. Resumen del mes con ventas, compras, resultado e IVA ---
        const s = business.monthSummary(financeStore.loadFinance(JID), MONTH);
        assert.deepStrictEqual([s.facturas, s.ingresos, s.gastos, s.resultado, s.iva_ventas, s.iva_compras], [2, 3000000, 2380000, 620000, 478992, 380000]);
        r = await send(JID, '¿cómo me fue este mes en el negocio?', [
            [{ name: 'ver_negocio', args: {} }],
            [{ name: 'responder', args: { texto: 'Este mes vendiste $3.000.000 y compraste $2.380.000: te quedan $620.000. Y $999.999 de impuestos.' } }],
        ]);
        assert.ok(r.includes('$620.000') && !r.includes('999.999'), `resumen con datos reales y sin cifras inventadas: ${r}`);
        assert.ok(bodies[0].tools.some((t) => t.function.name === 'ver_negocio'), 'en modo negocio el agente puede ver el negocio');
        assert.ok(business.formatMonthSummary(s, (n) => `$${n}`).includes('no una declaración de impuestos'));
        console.log('OK: resumen del mes: 2 facturas, ventas 3.000.000, compras 2.380.000, resultado 620.000 e IVA de cada lado');

        // --- 5. Inventario: entra, sale, avisa y no resta lo que no hay ---
        r = await send(JID, 'llegaron 3 iPhone 13 azules a 1.200.000', [[{ name: 'inventario_entrada', args: { producto: 'iPhone 13', variante: 'azul', cantidad: 3, costo_unitario: 1200000 } }]]);
        assert.ok(/\+3 \*iPhone 13 azul\*/.test(r) && /Ahora tenés 3/.test(r) && r.includes('$3.600.000'), r);
        r = await send(JID, 'también me llegaron dos iPhone 12 negros', [[{ name: 'inventario_entrada', args: { producto: 'iPhone 12', variante: 'negro', cantidad: 2 } }]]);
        assert.ok(/Ahora tenés 2/.test(r), r);
        r = await send(JID, 'vendí 2 iPhone 13 azules en 1.500.000 cada uno', [[{ name: 'inventario_venta', args: { producto: 'iPhone 13', variante: 'azul', cantidad: 2, precio_unitario: 1500000 } }]]);
        assert.ok(/Te queda 1/.test(r) && /se está acabando/.test(r) && r.includes('$3.000.000'), `vende, cuenta la venta y avisa: ${r}`);
        r = await send(JID, 'vendí 5 iPhone 12 negros', [[{ name: 'inventario_venta', args: { producto: 'iPhone 12', variante: 'negro', cantidad: 5 } }]]);
        assert.ok(/solo tengo 2/.test(r), `primero revisa que alcance: ${r}`);
        r = await send(JID, 'vendí 1 iPhone', [[{ name: 'inventario_venta', args: { producto: 'iPhone', cantidad: 1 } }]]);
        assert.ok(/varios parecidos/.test(r), `con dos parecidos pregunta cuál: ${r}`);
        r = await send(JID, 'llegaron 4 Samsung A15', [[{ name: 'inventario_entrada', args: { producto: 'Samsung A15', cantidad: 40 } }]]);
        assert.ok(!/Ahora tenés 40/.test(r), `una cantidad que no dijo no se anota: ${r}`);
        const inv = financeStore.loadFinance(JID).business.inventory.map((i) => [inventory.label(i), i.cantidad]);
        assert.deepStrictEqual(inv, [['iPhone 13 azul', 1], ['iPhone 12 negro', 2]]);
        r = await send(JID, '¿qué celulares me quedan?', [
            [{ name: 'ver_inventario', args: {} }],
            [{ name: 'responder', args: { texto: 'Te queda 1 iPhone 13 azul y 2 iPhone 12 negro.' } }],
        ]);
        assert.ok(/iPhone 13 azul/.test(r), r);
        console.log('OK: inventario por mensaje: entra con color y costo, la venta resta y suma a las cuentas, avisa cuando se acaba y no resta lo que no hay');

        // --- 6. Cambiar de modo y volver: lo personal sigue igual ---
        r = await send(JID, 'volvamos a lo personal', [[{ name: 'cambiar_modo', args: { modo: 'personal' } }]]);
        assert.strictEqual(biz(JID).mode, 'personal', r);
        bodies.length = 0;
        r = await send(JID, 'almuerzo 15 mil', [[{ name: 'registrar_gasto', args: { monto: 15000, descripcion: 'almuerzo', categoria: 'Comida' } }]]);
        if (!/Registrado/.test(r)) r = await send(JID, 'si');
        assert.ok(bodies.every((b) => !b.tools.some((t) => t.function.name === 'inventario_entrada')), 'en modo personal no hay herramientas de negocio');
        r = await send(JID, 'pasame a mi negocio', [[{ name: 'cambiar_modo', args: { modo: 'negocio' } }]]);
        assert.ok(/seguimos con \*Celulares Lion\*/.test(r), r);
        assert.strictEqual(biz(JID).docs.length, 4, 'el cuaderno del negocio sigue ahí');
        console.log('OK: "volvamos a lo personal" y "pasame a mi negocio" cambian de modo sin perder nada');

        // --- 7. La versión normal no ve nada de esto ---
        process.env.LEO_AGENTE_PAGO = '0';
        resetUser(OTHER);
        r = await send(OTHER, 'almuerzo 15 mil', [[{ name: 'registrar_gasto', args: { monto: 15000, descripcion: 'almuerzo', categoria: 'Comida' } }]]);
        assert.ok(!r.includes('para *tus gastos personales*'), 'la versión normal no pregunta por negocio');
        assert.ok(bodies.every((b) => !b.tools.some((t) => t.function.name === 'cambiar_modo')));
        console.log('OK: con la versión normal no hay pregunta de negocio ni herramientas de negocio');

        console.log('\nTodos los tests pasaron.');
    } catch (e) {
        console.error('Test failed:', e.stack || e.message);
        process.exitCode = 1;
    } finally {
        delete process.env.LEO_AGENTE_PAGO;
        for (const j of [JID, OTHER]) {
            try {
                const d = require('better-sqlite3')(path.join(__dirname, 'data', 'admin.db'));
                d.prepare('DELETE FROM admin_users WHERE jid = ?').run(j);
                d.close();
            } catch (e) { /* nada */ }
        }
        try { financeStore.closeDb(); } catch (e) { /* nada */ }
        for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(TMP_DB + s); } catch (e) { /* no existe */ } }
        try { fs.unlinkSync(process.env.FINANCE_AI_USAGE_LOG); } catch (e) { /* no existe */ }
    }
})();
