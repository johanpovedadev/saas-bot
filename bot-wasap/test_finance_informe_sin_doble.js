'use strict';
/**
 * El informe de la noche nunca sale doble (Johan, 20 dic 2026).
 *  1. Si una barrida tarda más de 15 min, la vuelta siguiente no empieza encima: se salta y nadie recibe dos informes.
 *  2. "Ya se mandó hoy" usa la fecha de Bogotá, no la del servidor (en Oracle el reloj va en UTC: a las 9 p. m. de
 *     Bogotá allá ya es el día siguiente). Acepta el formato viejo para la noche del cambio.
 * Base temporal, ID de prueba, IA simulada. Uso: node test_finance_informe_sin_doble.js
 */
const assert = require('assert');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const fs = require('fs');

const TMP_DB = path.join(os.tmpdir(), `leo_sin_doble_${process.pid}.db`);
process.env.NODE_ENV = 'test';
process.env.BUSINESS_KEY = 'finance';
process.env.LEO_TRIAL_PROMO_UNTIL = '2000-01-01';   // sin la promo de los 15 días: esta prueba no es de eso
process.env.FINANCE_DB_PATH = TMP_DB;
process.env.FINANCE_ENCRYPTION_KEY = process.env.FINANCE_ENCRYPTION_KEY || crypto.randomBytes(32).toString('base64');

const financeStore = require('./services/financeStore');
const financeFlow = require('./handlers/flows/finance.flow.js');
const financeAdmin = require('./services/financeAdmin');
const { todayInBogota } = require('./utils/financeDate');

const JID = '573000009772@telegram';
const TODAY = todayInBogota();
const sentTo = {};
let lento = 0;
const sock = {
    sendMessage: async (jid, payload) => {
        if (lento) await new Promise((r) => setTimeout(r, lento));
        (sentTo[jid] = sentTo[jid] || []).push(typeof payload === 'string' ? payload : payload.text);
    },
    getChatById: async () => null,
};
const ctx = { sessions: {}, mutedChats: new Set(), carts: {}, lastSent: {}, botEnabled: true, order: {}, geminiKey: null, geminiAvailable: false, productsCache: [] };
const informes = () => (sentTo[JID] || []).filter((t) => /Informe de la noche/.test(t || '')).length;

(async () => {
    try {
        // --- 1. La fecha de Bogotá, con el formato viejo aceptado ---
        const { alreadyReportedTonight } = financeFlow._test;
        // 20 dic 2026, 9:30 p. m. en Bogotá = 21 dic, 02:30 UTC (lo que ve el reloj de Oracle).
        const nueveYMedia = new Date('2026-12-21T02:30:00Z');
        assert.strictEqual(alreadyReportedTonight({ lastReportDate: '2026-12-20' }, '2026-12-20', nueveYMedia), true);
        assert.strictEqual(alreadyReportedTonight({ lastReportDate: '2026-12-19' }, '2026-12-20', nueveYMedia), false, 'ayer no cuenta');
        assert.strictEqual(alreadyReportedTonight({ lastReportDate: '' }, '2026-12-20', nueveYMedia), false);
        assert.strictEqual(alreadyReportedTonight({}, '2026-12-20', nueveYMedia), false);
        assert.strictEqual(alreadyReportedTonight({ lastReportDate: nueveYMedia.toDateString() }, '2026-12-20', nueveYMedia), true,
            'el formato viejo de la misma noche cuenta: la noche del cambio nadie recibe dos informes');
        console.log('OK: "ya se mandó hoy" va con la fecha de Bogotá y acepta el formato viejo');

        financeAdmin.registerUser(JID, 'Prueba');
        financeStore.saveFinance(JID, {
            name: 'Prueba', balance: 100000, todaySpending: 0, loans: [], lastCheckinDate: TODAY, lastReportDate: '',
            transactions: [{ type: 'expense', amount: 15000, date: TODAY, description: 'almuerzo', category: 'Comida' }]
        });

        // --- 2. Dos vueltas encima: la segunda se salta y sale un solo informe ---
        lento = 150;
        const [a, b] = await Promise.all([
            financeFlow._internal.runNightReportSweep(sock, ctx),
            financeFlow._internal.runNightReportSweep(sock, ctx)
        ]);
        lento = 0;
        assert.ok(a.informes >= 1, `la primera manda: ${JSON.stringify(a)}`);
        assert.deepStrictEqual(b, { skipped: true }, 'la segunda no empieza encima');
        assert.strictEqual(informes(), 1, `un solo informe, no dos: ${informes()}`);
        assert.strictEqual(financeStore.loadFinance(JID).lastReportDate, TODAY, 'se guarda la fecha de Bogotá');
        console.log('OK: si una vuelta empieza mientras otra sigue, se salta y sale un solo informe');

        // --- 3. Al terminar se puede volver a barrer, y la misma noche no se repite ---
        const c = await financeFlow._internal.runNightReportSweep(sock, ctx);
        assert.ok(!c.skipped, 'terminada la primera, la siguiente vuelta sí corre');
        assert.strictEqual(c.informes, 0);
        assert.strictEqual(informes(), 1, 'la misma noche no se repite');
        console.log('OK: la vuelta siguiente corre normal y no repite el informe');

        console.log('\nTODO OK: test_finance_informe_sin_doble');
        process.exitCode = 0;
    } catch (e) {
        console.error('FALLA:', e && e.stack ? e.stack : e);
        process.exitCode = 1;
    } finally {
        try {
            const d = require('better-sqlite3')(path.join(__dirname, 'data', 'admin.db'));
            d.prepare('DELETE FROM admin_users WHERE jid = ?').run(JID);
            d.close();
        } catch (e) { /* nada */ }
        try { financeStore.closeDb(); } catch (e) { /* nada */ }
        for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(TMP_DB + s); } catch (e) { /* no existe */ } }
        setTimeout(() => process.exit(process.exitCode), 50);
    }
})();
