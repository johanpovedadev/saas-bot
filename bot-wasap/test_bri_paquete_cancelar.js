'use strict';
/**
 * Bri, 17 dic 2026: "si la cancelan antes no la debe contar, a menos que la reagende".
 * Paquete de 12: 10 tomadas + 1 agendada (reservada desde su número, aunque esté cargada por código interno @lid).
 * Uso: node test_bri_paquete_cancelar.js   (base temporal, nada real)
 */
const fs = require('fs'); const os = require('os'); const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paq-'));
process.env.PILATES_DB_PATH = path.join(dir, 'pilates.db');
let passed = 0, failed = 0;
const check = (ok, name) => { if (ok) { passed++; console.log(`  ✅ ${name}`); } else { failed++; console.log(`  ❌ ${name}`); } };

(async () => {
    const roster = require('./services/pilatesRoster');
    const store = require('./services/pilatesStore');
    const { cargar } = require('./scripts/cargar_clientas');
    const LID = '90000000000001@lid';
    const NUM = '61400000000@c.us';
    cargar([{ jid: LID, nombre: 'Clienta P', telefono: '61400000000', clases: 12, ya_tomadas: 10 }]);
    const ses1 = store.findOrCreateSession('viernes', '2027-01-08', '18:00', '19:00');
    store.saveBooking({ id: 'r1', jid: NUM, name: 'Clienta P', day: 'Viernes', timeLabel: '6:00 p. m.', sessionId: ses1.id, status: 'confirmada' });

    let c = await roster.getClientCredit(NUM);
    check(c.usedThisMonth === 11 && c.remaining === 1, `10 tomadas + 1 agendada desde su número: le queda 1 (salió ${c.remaining})`);
    c = await roster.getClientCredit(LID);
    check(c.remaining === 1, `visto desde su código interno también le queda 1 (salió ${c.remaining})`);

    store.cancelBooking('r1');
    c = await roster.getClientCredit(NUM);
    check(c.usedThisMonth === 10 && c.remaining === 2, `si cancela, la clase se le devuelve: le quedan 2 (salió ${c.remaining})`);

    const ses2 = store.findOrCreateSession('lunes', '2027-01-11', '07:00', '08:00');
    store.saveBooking({ id: 'r2', jid: NUM, name: 'Clienta P', day: 'Lunes', timeLabel: '7:00 a. m.', sessionId: ses2.id, status: 'confirmada' });
    c = await roster.getClientCredit(NUM);
    check(c.usedThisMonth === 11 && c.remaining === 1, `si la reagenda (cancela una, toma otra), cuenta una sola: le queda 1 (salió ${c.remaining})`);

    fs.rmSync(dir, { recursive: true, force: true });
    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
