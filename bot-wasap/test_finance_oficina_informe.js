'use strict';
/**
 * El informe de la noche de Leo, anotado en la Oficina de agentes (Johan, 20 dic 2026).
 *  - runNightReportSweep devuelve solo conteos (personas, informes, recordatorios, avisos, errores), sin nombres ni montos.
 *  - Con la tarjeta (financeOffice.conRegistro) el barrido manda lo mismo que sin ella.
 *  - Solo la primera vuelta de cada noche (Bogotá) se anota: la hora de las 9 tiene 4 vueltas de 15 min.
 * Base temporal, ID de prueba, IA simulada, sin red (transporte falso). Uso: node test_finance_oficina_informe.js
 */
const assert = require('assert');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const fs = require('fs');

const TMP_DB = path.join(os.tmpdir(), `leo_oficina_${process.pid}.db`);
process.env.NODE_ENV = 'test';
process.env.BUSINESS_KEY = 'finance';
process.env.LEO_TRIAL_PROMO_UNTIL = '2000-01-01';   // sin la promo de los 15 días: esta prueba no es de eso
process.env.FINANCE_DB_PATH = TMP_DB;
process.env.FINANCE_ENCRYPTION_KEY = process.env.FINANCE_ENCRYPTION_KEY || crypto.randomBytes(32).toString('base64');
process.env.LION_OFFICE_TOKEN = 'llave-de-la-oficina-solo-para-pruebas-0123';

const financeStore = require('./services/financeStore');
const financeFlow = require('./handlers/flows/finance.flow.js');
const financeAdmin = require('./services/financeAdmin');
const financeOffice = require('./services/financeOffice');
const { todayInBogota } = require('./utils/financeDate');

const JID = '573000009771@telegram';
const TODAY = todayInBogota();
const sentTo = {};
const sock = {
    sendMessage: async (jid, payload) => { (sentTo[jid] = sentTo[jid] || []).push(typeof payload === 'string' ? payload : payload.text); },
    getChatById: async () => null,
};
const ctx = { sessions: {}, mutedChats: new Set(), carts: {}, lastSent: {}, botEnabled: true, order: {}, geminiKey: null, geminiAvailable: false, productsCache: [] };

(async () => {
    try {
        const llamadas = [];
        financeOffice._setLogger(() => {});
        financeOffice._setTransport(async (method, url, headers, body) => {
            llamadas.push({ method, url, body });
            return { status: method === 'POST' ? 201 : 200, json: { id: 41 } };
        });

        financeAdmin.registerUser(JID, 'Prueba');
        financeStore.saveFinance(JID, {
            name: 'Prueba', balance: 100000, todaySpending: 0, loans: [], lastCheckinDate: TODAY, lastReportDate: '',
            transactions: [{ type: 'expense', amount: 15000, date: TODAY, description: 'almuerzo', category: 'Comida' }]
        });

        // --- 1. El barrido con la tarjeta manda el informe y anota solo conteos ---
        const cuenta = await financeOffice.conRegistro(() => financeFlow._internal.runNightReportSweep(sock, ctx),
            { resumen: financeOffice.resumenNoche });
        assert.ok((sentTo[JID] || []).join('\n').includes('Informe de la noche'), 'el usuario recibe su informe como siempre');
        assert.ok(cuenta.informes >= 1 && cuenta.usuarios >= 1, `cuenta: ${JSON.stringify(cuenta)}`);
        const fin = llamadas[llamadas.length - 1];
        assert.strictEqual(fin.method, 'PATCH');
        assert.strictEqual(fin.body.status, 'OK');
        // Solo conteos: "Informe de la noche: 1 informe (1 persona)", nunca el nombre, el gasto ni el monto.
        assert.ok(/^Informe de la noche: [\d a-zñ,]+ \(\d+ personas?\)$/.test(fin.body.summary), fin.body.summary);
        assert.ok(!/\$|Prueba|almuerzo|15\.?000/.test(fin.body.summary), `sin nombres ni montos: ${fin.body.summary}`);
        console.log('OK: el informe de la noche sale igual y en la oficina queda solo "N informes (N personas)"');

        // --- 2. La misma noche no se repite el informe (ni con tarjeta) ---
        delete sentTo[JID];
        const otra = await financeFlow._internal.runNightReportSweep(sock, ctx);
        assert.strictEqual((sentTo[JID] || []).length, 0, 'ya se mandó hoy');
        assert.strictEqual(otra.informes, 0);
        console.log('OK: la segunda vuelta de la noche no repite el informe');

        // --- 3. Solo la primera vuelta de cada noche se anota ---
        const { oficinaTurno } = financeFlow._test;
        const turnos = {};
        const nueve = new Date('2026-12-21T02:00:00Z');      // 20 dic, 9:00 p. m. en Bogotá
        const nueveYCuarto = new Date('2026-12-21T02:15:00Z');
        const otraNoche = new Date('2026-12-22T02:00:00Z');  // 21 dic, 9:00 p. m.
        assert.strictEqual(oficinaTurno(turnos, 'noche', nueve), true);
        assert.strictEqual(oficinaTurno(turnos, 'noche', nueveYCuarto), false);
        assert.strictEqual(oficinaTurno(turnos, 'semana', nueveYCuarto), true, 'la semana lleva su propio turno');
        assert.strictEqual(oficinaTurno(turnos, 'noche', otraNoche), true);
        console.log('OK: una corrida anotada por noche (y otra para el informe del sábado)');

        console.log('\nTODO OK: test_finance_oficina_informe');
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
