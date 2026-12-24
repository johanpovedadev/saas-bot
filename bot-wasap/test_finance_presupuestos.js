'use strict';
/**
 * Presupuesto por categoría (idea de Kebo, Johan 23 dic 2026: "actualiza leo con esos temas").
 *  - "presupuesto comida 400 mil", "mis presupuestos", "quitar presupuesto comida", sin IA (también plan Gratis).
 *  - Barra de avance del mes; en modo privado solo el porcentaje.
 *  - Aviso una sola vez al 80 % y una al 100 %, sin culpa. Se guarda cifrado.
 * Base temporal, ID de prueba, IA simulada. Uso: node test_finance_presupuestos.js
 */
const assert = require('assert');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const fs = require('fs');

const TMP_DB = path.join(os.tmpdir(), `leo_presupuestos_${process.pid}.db`);
process.env.NODE_ENV = 'test';
process.env.BUSINESS_KEY = 'finance';
process.env.FINANCE_DB_PATH = TMP_DB;
process.env.FINANCE_ENCRYPTION_KEY = process.env.FINANCE_ENCRYPTION_KEY || crypto.randomBytes(32).toString('base64');
process.env.LEO_TRIAL_PROMO_UNTIL = '2000-01-01';
process.env.TIME_WRITING_SIMULATION_MS = '1';

const budgets = require('./services/financeBudgets');

const TODAY = '2026-12-24';
const tx = (amount, date, category = 'Comida') => ({ type: 'expense', amount, date, description: 'x', category });

// --- 1. Leer el comando (sin dependencias) ---
assert.deepStrictEqual(budgets.parseCommand('presupuesto comida 400 mil'), { action: 'set', category: 'Comida', amount: 400000 });
assert.deepStrictEqual(budgets.parseCommand('Presupuesto de transporte 200.000 al mes'), { action: 'set', category: 'Transporte', amount: 200000 });
assert.deepStrictEqual(budgets.parseCommand('presupuesto ropa: 150 mil'), { action: 'set', category: 'Ropa', amount: 150000 });
assert.deepStrictEqual(budgets.parseCommand('presupuesto mercado 300k'), { action: 'set', category: 'Comida', amount: 300000 });
assert.deepStrictEqual(budgets.parseCommand('mis presupuestos'), { action: 'list' });
assert.deepStrictEqual(budgets.parseCommand('¿cómo voy con el presupuesto?'), { action: 'list' });
assert.deepStrictEqual(budgets.parseCommand('quitar presupuesto de comida'), { action: 'remove', category: 'Comida' });
assert.strictEqual(budgets.parseCommand('presupuesto bitcoin 100 mil').action, 'unknown_category');
assert.strictEqual(budgets.parseCommand('presupuesto comida').action, 'help');
assert.strictEqual(budgets.parseCommand('¿cómo hago un presupuesto para el mes?'), null, 'una pregunta no es comando: sigue a la IA o a la biblioteca');
assert.strictEqual(budgets.parseCommand('almuerzo 15 mil'), null);
console.log('OK: entiende poner, ver y quitar presupuestos, y deja pasar lo que no es comando');

// --- 2. Avance del mes y avisos ---
const fin = { transactions: [tx(300000, '2026-12-10'), tx(50000, '2026-11-28'), tx(90000, '2026-12-11', 'Transporte')] };
budgets.setBudget(fin, 'Comida', 400000);
assert.strictEqual(budgets.spentInMonth(fin, 'Comida', TODAY), 300000, 'solo este mes y solo esa categoría');
let list = budgets.formatList(fin, TODAY);
assert.ok(/Comida:\* ▓▓▓▓▓▓▓▓░░ 75 % · \$\s?300\.000 de \$\s?400\.000/.test(list), list);
const t1 = tx(30000, TODAY);
fin.transactions.push(t1);
let alert = budgets.alertAfterExpense(fin, t1, TODAY);
assert.ok(/Vas en el 83 % de tu presupuesto de \*Comida\*/.test(alert) && /Te quedan \$\s?70\.000/.test(alert), alert);
assert.strictEqual(budgets.alertAfterExpense(fin, t1, TODAY), '', 'el aviso del 80 % sale una vez');
const t2 = tx(80000, TODAY, 'comida');
fin.transactions.push(t2);
alert = budgets.alertAfterExpense(fin, t2, TODAY);
assert.ok(/Ya usaste tu presupuesto de \*Comida\*/.test(alert) && /No pasa nada/.test(alert), alert);
assert.ok(!/(deber[ií]as|mal|cuidado|exceso)/i.test(alert), 'sin culpa');
assert.strictEqual(budgets.alertAfterExpense(fin, tx(1000, TODAY), TODAY), '', 'el del 100 % también una vez');
assert.strictEqual(budgets.alertAfterExpense(fin, tx(5000, TODAY, 'Salud'), TODAY), '', 'sin presupuesto en esa categoría no avisa');
assert.deepStrictEqual(Object.keys(fin.budgetAlerts), ['2026-12:Comida']);
const enero = tx(400000, '2027-01-02');
fin.transactions.push(enero);
assert.ok(/Ya usaste/.test(budgets.alertAfterExpense(fin, enero, '2027-01-02')));
fin.transactions.pop();
assert.deepStrictEqual(Object.keys(fin.budgetAlerts), ['2027-01:Comida'], 'en el mes nuevo se avisa otra vez y se olvidan los viejos');
fin.privateMode = true;
list = budgets.formatList(fin, TODAY);
assert.ok(/Comida:\* ▓▓▓▓▓▓▓▓▓▓ 102 %\n/.test(list) && !/\$/.test(list), `modo privado: solo porcentaje: ${list}`);
assert.ok(budgets.removeBudget(fin, 'Comida') && !budgets.removeBudget(fin, 'Comida'));
console.log('OK: barra del mes, aviso al 80 % y al 100 % una sola vez, y en modo privado sin montos');

// --- 3. En el chat (con la base temporal) ---
const financeStore = require('./services/financeStore');
const financeFlow = require('./handlers/flows/finance.flow.js');
const financeAdmin = require('./services/financeAdmin');
const { todayInBogota } = require('./utils/financeDate');
const PHASE = require('./utils/phases');

const JID = '573000009773@telegram';
const sent = [];
const sock = { sendMessage: async (jid, payload) => { sent.push(typeof payload === 'string' ? payload : payload.text); }, getChatById: async () => null };
const ctx = { sessions: {}, mutedChats: new Set(), carts: {}, lastSent: {}, botEnabled: true, order: {}, geminiKey: null, geminiAvailable: false, productsCache: [] };
async function send(text) {
    sent.length = 0;
    // FIN_MAIN: el chat ya arrancó (como en test_finance_sin_ia). Sin fase, un gasto escrito va al camino con IA.
    ctx.sessions[JID] = ctx.sessions[JID] || { phase: PHASE.FIN_MAIN };
    await financeFlow.handle(sock, JID, text, ctx.sessions[JID], ctx);
    return sent.join('\n');
}

(async () => {
    try {
        const today = todayInBogota();
        financeStore.saveFinance(JID, { name: 'Prueba', balance: 2000000, todaySpending: 0, transactions: [tx(350000, today)], loans: [], lastCheckinDate: today, firstTransactionDone: true });
        financeAdmin.registerUser(JID, 'Prueba');
        ctx.sessions[JID] = { phase: PHASE.FIN_MAIN };
        let r = await send('presupuesto comida 400 mil');
        assert.ok(/Listo: presupuesto de \*Comida\*/.test(r) && /88 %/.test(r), r);
        assert.deepStrictEqual(financeStore.loadFinance(JID).budgets, { Comida: 400000 }, 'queda guardado (cifrado)');
        r = await send('mis presupuestos');
        assert.ok(/Tus presupuestos de este mes/.test(r) && /Comida/.test(r), r);
        r = await send('almuerzo 60 mil');
        if (/¿Es correcto\?/.test(r)) r += '\n' + await send('sí');
        assert.ok(/Ya usaste tu presupuesto de \*Comida\*/.test(r), `avisa al pasar el 100 %: ${r}`);
        r = await send('presupuesto bitcoin 100 mil');
        assert.ok(/No tengo la categoría "bitcoin"/.test(r), r);
        r = await send('quitar presupuesto comida');
        assert.ok(/quité el presupuesto de \*Comida\*/.test(r), r);
        assert.deepStrictEqual(financeStore.loadFinance(JID).budgets, {});
        console.log('OK: en el chat se pone, se ve, avisa y se quita el presupuesto, sin IA');

        console.log('\nTodos los tests pasaron.');
    } catch (e) {
        console.error('Test failed:', e.stack || e.message);
        process.exitCode = 1;
    } finally {
        try {
            const d = require('better-sqlite3')(path.join(__dirname, 'data', 'admin.db'));
            d.prepare('DELETE FROM admin_users WHERE jid = ?').run(JID);
            d.close();
        } catch (e) { /* nada */ }
        try { financeStore.closeDb(); } catch (e) { /* nada */ }
        for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(TMP_DB + s); } catch (e) { /* no existe */ } }
    }
})();
