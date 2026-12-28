'use strict';
/**
 * Las dos versiones de Leo (Johan, 28 dic 2026): la normal (la de hoy) y la de agente, que es paga.
 *  - El interruptor LEO_AGENTE_PAGO (apagado por defecto) y quién es pago: plan basic/master vigente (/set_tier).
 *    Los 15 días de IA gratis siguen en la versión normal.
 *  - El agente primero consulta los datos reales (ver_saldo, ver_meta, ver_gastos...) y después responde o actúa.
 *  - Lo que guarda sigue anclado al mensaje del usuario; las cifras de su respuesta salen de los datos.
 *  - Con la IA caída o sin decisión, el usuario recibe la versión normal (nunca se queda sin respuesta).
 * IA simulada (transporte falso de OpenRouter, sin red, claves falsas). Uso: node test_finance_agente_pago.js
 */
const assert = require('assert');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const fs = require('fs');

const TMP_DB = path.join(os.tmpdir(), `leo_agente_pago_${process.pid}.db`);
process.env.NODE_ENV = 'test';
process.env.BUSINESS_KEY = 'finance';
process.env.FINANCE_DB_PATH = TMP_DB;
process.env.FINANCE_ENCRYPTION_KEY = process.env.FINANCE_ENCRYPTION_KEY || crypto.randomBytes(32).toString('base64');
process.env.TIME_WRITING_SIMULATION_MS = '1';
process.env.FINANCE_AI_USAGE_LOG = path.join(os.tmpdir(), `leo_agente_pago_usage_${process.pid}.jsonl`);
process.env.OPENROUTER_API_KEY = 'sk-or-test-clave-falsa-0000000000000000';
process.env.GEMINI_API_KEY = 'gemini-test-clave-falsa-000000000000000';
process.env.LEO_TRIAL_PROMO_UNTIL = '2000-01-01';
process.env.ADMIN_TELEGRAM_ID = '5730000097890';
delete process.env.LEO_AGENTE_PAGO;

const PHASE = require('./utils/phases');
const provider = require('./services/financeAiProvider');
const edition = require('./services/financeEdition');
const agent = require('./services/financeAgent');
const financeStore = require('./services/financeStore');
const financeFlow = require('./handlers/flows/finance.flow.js');
const financeAdmin = require('./services/financeAdmin');
const { todayInBogota } = require('./utils/financeDate');

const PAID = '5730000097891@telegram';
const TRIAL = '5730000097892@telegram';
const FREE = '5730000097893@telegram';
const ADMIN = '5730000097890@telegram';
const TODAY = todayInBogota();

const bodies = [];
let script = [];             // una lista de llamadas por cada vuelta a la IA
let openRouterFails = false;

const toolCalls = (calls) => calls.map((c, i) => ({ id: `c${i}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args || {}) } }));
provider._setTransports({
    openRouter: async (body) => {
        bodies.push(body);
        if (openRouterFails) throw new Error('503 de prueba');
        const calls = script.length > 0 ? script.shift() : [];
        return { model: body.model, choices: [{ message: { content: calls.length ? null : 'nada', tool_calls: toolCalls(calls) } }], usage: { total_tokens: 10, cost: 0 } };
    },
    gemini: async () => { throw new Error('Gemini caído (prueba)'); },
});

const sent = [];
const sock = { sendMessage: async (jid, payload) => { if (typeof payload === 'string') sent.push(payload); }, getChatById: async () => null };
const ctx = { sessions: {}, mutedChats: new Set(), carts: {}, lastSent: {}, botEnabled: true, order: {}, geminiKey: null, geminiAvailable: false, productsCache: [] };

function daysAgo(n) {
    const d = new Date(`${TODAY}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - n);
    return d.toISOString().slice(0, 10);
}

const TXS = [
    { type: 'expense', amount: 20000, date: daysAgo(1), description: 'Almuerzo', category: 'Comida' },
    { type: 'expense', amount: 12000, date: daysAgo(2), description: 'Taxi', category: 'Transporte' },
    { type: 'expense', amount: 30000, date: daysAgo(3), description: 'Mercado', category: 'Comida' },
    { type: 'expense', amount: 90000, date: daysAgo(40), description: 'Zapatos', category: 'Ropa' },
    { type: 'income', amount: 1500000, date: daysAgo(5), description: 'Sueldo', category: 'Ingreso' },
];

function resetUser(jid, extra = {}) {
    financeStore.saveFinance(jid, {
        name: 'Prueba', balance: 500000, todaySpending: 0, transactions: TXS.map((t) => ({ ...t })), loans: [],
        lastCheckinDate: TODAY, goalName: 'Viaje', goalTarget: 2000000, ...extra,
    });
    ctx.sessions[jid] = { phase: PHASE.FIN_MAIN };
    ctx.lastButtons = {};
    bodies.length = 0;
    script = [];
    openRouterFails = false;
}

async function send(jid, text, rounds = []) {
    script = rounds.map((r) => r.slice());
    sent.length = 0;
    await financeFlow.handle(sock, jid, text, ctx.sessions[jid], ctx);
    return sent.join('\n');
}

const saved = (jid) => financeStore.loadFinance(jid).transactions.slice(TXS.length);
const toolNames = (body) => body.tools.map((t) => t.function.name);

(async () => {
    try {
        // --- 1. Quién usa qué versión (función pura) ---
        const env = (v) => ({ LEO_AGENTE_PAGO: v });
        for (const v of [undefined, '', '0', 'off', 'quién sabe']) {
            assert.strictEqual(edition.agentMode(env(v)), 'off', `"${v}" es apagado`);
            assert.strictEqual(edition.editionFor({ isAdmin: true, isPaid: true }, env(v)), 'normal');
        }
        assert.strictEqual(edition.editionFor({ isAdmin: true }, env('admin')), 'agente');
        assert.strictEqual(edition.editionFor({ isPaid: true }, env('admin')), 'normal', 'en modo admin, solo Johan');
        for (const v of ['1', 'on', 'pago', 'SI']) {
            assert.strictEqual(edition.editionFor({ isPaid: true }, env(v)), 'agente', `"${v}": el pago usa el agente`);
            assert.strictEqual(edition.editionFor({ isPaid: false }, env(v)), 'normal', `"${v}": el que no paga sigue en la normal`);
        }
        assert.ok(edition.describe({ isPaid: true }, env('1')).includes('agente'));
        console.log('OK: LEO_AGENTE_PAGO apagado por defecto; "admin" = solo Johan; "1" = Johan y planes pagos; el resto, versión normal');

        financeAdmin.registerUser(PAID, 'Pago');
        financeAdmin.setTier(PAID, 'master', 30);
        financeAdmin.registerUser(TRIAL, 'Prueba15');
        financeAdmin.registerUser(FREE, 'Gratis');

        // --- 2. Con el interruptor apagado, el usuario pago tiene la versión de hoy (una vuelta, sin ver_*) ---
        resetUser(PAID);
        let r = await send(PAID, 'almuerzo 15 mil', [[{ name: 'registrar_gasto', args: { monto: 15000, descripcion: 'almuerzo', categoria: 'Comida' } }]]);
        if (saved(PAID).length === 0) r = await send(PAID, 'si');
        assert.strictEqual(bodies.length, 1, 'una sola llamada a la IA');
        assert.ok(!toolNames(bodies[0]).includes('ver_saldo'), 'sin herramientas del agente');
        assert.deepStrictEqual(saved(PAID).map((t) => t.amount), [15000], r);
        console.log('OK: con LEO_AGENTE_PAGO apagado, nadie cambia: el plan pago usa la IA de siempre');

        process.env.LEO_AGENTE_PAGO = '1';

        // --- 3. Primero revisar, después responder: "¿me alcanza para unos tenis de 200 mil?" ---
        resetUser(PAID);
        r = await send(PAID, '¿me alcanza para unos tenis de 200 mil?', [
            [{ name: 'ver_saldo' }, { name: 'ver_meta' }],
            [{ name: 'responder', args: { texto: 'Sí te alcanza: tenés $500.000 y los tenis son $200.000. Ojo que tu meta Viaje es de $2.000.000.' } }],
        ]);
        assert.strictEqual(bodies.length, 2, 'una vuelta de consulta y una de respuesta');
        assert.ok(toolNames(bodies[0]).includes('ver_saldo') && toolNames(bodies[0]).includes('responder'));
        const toolResult = bodies[1].messages[bodies[1].messages.length - 1].content;
        assert.ok(/Resultado de las herramientas/.test(toolResult) && toolResult.includes('500000') && toolResult.includes('2000000'), toolResult);
        assert.ok(r.includes('$500.000') && r.includes('$200.000'), `responde con los datos reales: ${r}`);
        assert.strictEqual(saved(PAID).length, 0, 'una pregunta no registra nada');
        console.log('OK: "¿me alcanza para unos tenis de 200 mil?" → mira saldo y meta y responde con esos números');

        // --- 4. Una cifra que no está en los datos se quita de la respuesta ---
        resetUser(PAID);
        r = await send(PAID, '¿cuánto gasté en comida esta semana?', [
            [{ name: 'ver_gastos', args: { dias: 7, categoria: 'Comida' } }],
            [{ name: 'responder', args: { texto: 'Esta semana llevás $50.000 en comida. El mes pasado fueron $345.678.' } }],
        ]);
        assert.ok(r.includes('$50.000'), `la suma real de comida en 7 días (20.000 + 30.000): ${r}`);
        assert.ok(!r.includes('345.678'), `la cifra inventada se quita: ${r}`);
        console.log('OK: suma de comida de 7 días con los datos reales; una cifra inventada no sale');

        // --- 5. Actuar: el gasto se guarda con la confirmación de siempre y anclado al mensaje ---
        resetUser(PAID);
        r = await send(PAID, 'hoy almorcé por 18 lucas', [[{ name: 'registrar_gasto', args: { monto: 18000, descripcion: 'almorcé', categoria: 'Comida' } }]]);
        if (saved(PAID).length === 0) r = await send(PAID, 'si');
        assert.deepStrictEqual(saved(PAID).map((t) => t.amount), [18000], r);
        resetUser(PAID);
        r = await send(PAID, 'hoy almorcé por 18 lucas', [[{ name: 'ver_saldo' }], [{ name: 'registrar_gasto', args: { monto: 80000, descripcion: 'almuerzo' } }]]);
        if (saved(PAID).length === 0 && /correcto/i.test(r)) r = await send(PAID, 'si');
        assert.strictEqual(saved(PAID).length, 0, `un monto que no salió del mensaje no se guarda: ${r}`);
        console.log('OK: "18 lucas" se guarda como 18.000; un monto inventado por la IA no se guarda aunque haya consultado antes');

        // --- 6. Recuerda la conversación corta ("y de eso...") ---
        resetUser(PAID);
        await send(PAID, '¿cuánto gasté este mes?', [[{ name: 'ver_gastos', args: { dias: 30 } }], [{ name: 'responder', args: { texto: 'Este mes llevás $62.000.' } }]]);
        bodies.length = 0;
        await send(PAID, 'y de eso cuánto fue comida', [[{ name: 'ver_gastos', args: { dias: 30, categoria: 'Comida' } }], [{ name: 'responder', args: { texto: 'De eso, $50.000 fueron comida.' } }]]);
        const history = JSON.stringify(bodies[0].messages);
        assert.ok(history.includes('¿cuánto gasté este mes?') && history.includes('62.000'), 'el mensaje anterior va como contexto');
        console.log('OK: "y de eso cuánto fue comida" llega con el mensaje anterior como contexto');

        // --- 7. Máximo 2 vueltas de consulta; si sigue consultando, la versión normal responde ---
        resetUser(PAID);
        r = await send(PAID, 'almuerzo 15 mil', [[{ name: 'ver_saldo' }], [{ name: 'ver_saldo' }], [{ name: 'ver_saldo' }],
            [{ name: 'registrar_gasto', args: { monto: 15000, descripcion: 'almuerzo', categoria: 'Comida' } }]]);
        assert.ok(!toolNames(bodies[2]).includes('ver_saldo'), 'la tercera vuelta ya no ofrece consultas');
        if (saved(PAID).length === 0) r = await send(PAID, 'si');
        assert.deepStrictEqual(saved(PAID).map((t) => t.amount), [15000], `la versión normal lo registra: ${r}`);
        console.log('OK: máximo 2 vueltas de consulta; si la IA no decide, la versión normal responde');

        // --- 8. IA caída: el usuario pago igual queda atendido ---
        resetUser(PAID);
        openRouterFails = true;
        r = await send(PAID, 'almuerzo 15 mil');
        if (saved(PAID).length === 0) r = await send(PAID, 'si');
        assert.deepStrictEqual(saved(PAID).map((t) => t.amount), [15000], `nunca sin respuesta: ${r}`);
        console.log('OK: con la IA caída, el agente cae a la versión normal y el gasto se registra');

        // --- 9. Los 15 días de IA gratis y el plan Gratis siguen en la versión normal ---
        resetUser(TRIAL, { aiTrialUntil: Date.now() + 5 * 86400000, aiTrial: { used: 0 } });
        await send(TRIAL, 'almuerzo 15 mil', [[{ name: 'registrar_gasto', args: { monto: 15000, descripcion: 'almuerzo', categoria: 'Comida' } }]]);
        assert.ok(bodies.every((b) => !toolNames(b).includes('ver_saldo')), 'la prueba de 15 días no es plan pago: nunca ve el agente');
        resetUser(FREE);
        await send(FREE, 'almuerzo 15 mil');
        assert.strictEqual(bodies.length, 0, 'el plan Gratis no llama a la IA');
        console.log('OK: la prueba de 15 días y el plan Gratis siguen exactamente como hoy');

        // --- 10. Herramientas de lectura: modo privado, préstamos, categorías (funciones puras) ---
        const fin = { balance: 500000, todaySpending: 0, transactions: TXS, goalName: 'Viaje', goalTarget: 2000000, privateMode: true,
            loans: [{ counterparty: 'Juan', amount: 50000, direction: 'me_deben', status: 'pendiente', date: TODAY }] };
        const saldo = agent.runReadTool({ name: 'ver_saldo' }, fin, TODAY);
        assert.ok(!JSON.stringify(saldo).includes('500000'), 'modo privado: el saldo no le llega a la IA');
        assert.ok(!JSON.stringify(agent.runReadTool({ name: 'ver_meta' }, fin, TODAY)).includes('2000000'), 'ni la meta');
        assert.ok(/MODO PRIVADO/.test(agent.buildAgentPrompt(fin, TODAY)));
        const mes = agent.runReadTool({ name: 'ver_gastos', args: { dias: 30 } }, fin, TODAY);
        assert.deepStrictEqual(mes.por_categoria, { Comida: 50000, Transporte: 12000 }, 'lo de hace 40 días no cuenta en 30');
        assert.strictEqual(mes.total_ingresos, 1500000);
        assert.strictEqual(agent.runReadTool({ name: 'ver_prestamos' }, fin, TODAY).prestamos[0].persona, 'Juan');
        assert.strictEqual(agent.runReadTool({ name: 'ver_movimientos', args: { buscar: 'taxi' } }, fin, TODAY).movimientos.length, 1);
        assert.ok(!/precio|plan/i.test(agent.buildAgentPrompt({}, TODAY).replace(/Nunca hables de precios ni planes de Leo\./, '')), 'el agente no ofrece precios');
        console.log('OK: herramientas de lectura con datos reales; en modo privado el saldo y la meta no salen');

        delete process.env.LEO_AGENTE_PAGO;
        console.log('\nTodos los tests pasaron.');
    } catch (e) {
        console.error('Test failed:', e.stack || e.message);
        process.exitCode = 1;
    } finally {
        delete process.env.LEO_AGENTE_PAGO;
        for (const j of [PAID, TRIAL, FREE, ADMIN]) {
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
