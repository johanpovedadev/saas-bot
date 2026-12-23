'use strict';

/**
 * Informe de Bri sin repetirse y con la semana completa el sábado (20 dic 2026). Sin WhatsApp ni IA, base temporal.
 * Correr: node test_bri_informe_sin_repetir.js
 *
 * Qué pasó: el sábado 19 dic el informe de la noche le llegó 4 veces. "Ya salió hoy" vivía solo en memoria y el bot se
 * reinició 4 veces en la franja (actualización automática tras mezclar PR). Además, el del sábado solo decía quién
 * dijo "sí" a repetir la semana (Jennifer), no la semana completa ni quién faltaba por contestar.
 * Qué se prueba:
 *  - Un reinicio (ctx nuevo) dentro de la franja ya no vuelve a mandar el informe, la pregunta del sábado ni la
 *    confirmación de la noche; al día siguiente sí sale. Cada negocio lleva su propia marca.
 *  - El informe del sábado trae la semana que viene, día por día con quién viene, y quién falta por contestar.
 *  - Entre semana el informe sigue igual (sin la sección de la semana).
 *  - Enviar la pregunta del sábado deja anotado a quién se le preguntó.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bri-informe-'));
process.env.PILATES_DB_PATH = path.join(tmp, 'pilates.db');
process.env.DAILY_TIMES_STORE_PATH = path.join(tmp, 'horas_al_azar.json');
process.env.BUSINESS_KEY = 'pilates_clientas';
process.env.NODE_ENV = 'test';
delete process.env.GOOGLE_CALENDAR_ID;

let passed = 0;
let failed = 0;
const check = (ok, msg) => { if (ok) { passed++; console.log(`  ✅ ${msg}`); } else { failed++; console.log(`  ❌ ${msg}`); } };

const D = require('./services/randomDailyTime');
const store = require('./services/pilatesStore');
const report = require('./services/pilatesNightlyReport');

function firstDue(ctxFn, key, day, from, to, opts) {
    let n = 0;
    for (let m = 0; m < 24 * 60; m++) if (D.isDue(ctxFn(), key, new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, m), from, to, opts)) n++;
    return n;
}
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

(async () => {
    console.log('1) Un reinicio no vuelve a mandar lo de hoy');
    const sab = new Date(2027, 0, 9); // sábado
    // ctx nuevo en CADA minuto = el peor caso: el bot se reinicia todo el tiempo.
    check(firstDue(() => ({}), 'pilates-informe', sab, '20:00', '20:30') === 1, 'informe de la noche: una sola vez aunque el bot se reinicie cada minuto');
    check(firstDue(() => ({}), 'pilates-sabado', sab, '08:00', '10:00', { days: [6] }) === 1, 'pregunta del sábado a clientas: una sola vez');
    check(firstDue(() => ({}), 'pilates-confirmacion', sab, '19:00', '19:30') === 1, 'confirmación de la noche: una sola vez');
    check(firstDue(() => ({}), 'pilates-informe', new Date(2027, 0, 10), '20:00', '20:30') === 1, 'al día siguiente vuelve a salir');
    process.env.BUSINESS_KEY = 'heladeria';
    check(firstDue(() => ({}), 'pilates-informe', sab, '20:00', '20:30') === 1, 'la marca de un negocio no apaga la de otro');
    process.env.BUSINESS_KEY = 'pilates_clientas';
    const saved = JSON.parse(fs.readFileSync(process.env.DAILY_TIMES_STORE_PATH, 'utf8'));
    check(Object.keys(saved).sort().join() === 'heladeria,pilates_clientas', 'el archivo guarda una llave por negocio');

    console.log('\n2) Informe del sábado con la semana completa');
    const now = new Date(2027, 0, 9, 20, 10); // sábado 9 ene 2027
    const add = (fecha, hora, jid, name, cortesia = false) => {
        const s = store.findOrCreateSession('x', fecha, hora, `${String(Number(hora.slice(0, 2)) + 1).padStart(2, '0')}:00`);
        store.incrementSessionCount(s.id);
        store.saveBooking({ id: `${fecha}_${hora}_${jid}`, jid, name, phone: '', day: 'x', timeLabel: hora, status: 'confirmada', sessionId: s.id, calendarSynced: false, calendarEventId: null, isCortesia: cortesia });
    };
    add('2027-01-11', '18:00', '57301@c.us', 'Jennifer Ruiz');
    add('2027-01-11', '06:00', '57302@c.us', 'Laura Gómez');
    add('2027-01-13', '18:00', '57301@c.us', 'Jennifer Ruiz');
    add('2027-01-15', '07:00', '57303@c.us', 'Camila Díaz', true);
    const t = now.getTime() - 3600e3;
    store.recordEvent('semana_pregunta', { jid: '57301@c.us', name: 'Jennifer Ruiz' }, t);
    store.recordEvent('semana_pregunta', { jid: '57302@c.us', name: 'Laura Gómez' }, t);
    store.recordEvent('semana_pregunta', { jid: '57304@c.us', name: 'Sofía Pérez' }, t);
    store.recordEvent('semana', { jid: '9999@lid', name: 'Jennifer Ruiz', detail: 'lun 11 ene 6:00 p. m. · mié 13 ene 6:00 p. m.' }, t + 60000);
    store.recordEvent('semana_no', { jid: '57302@c.us', name: 'Laura Gómez' }, t + 120000);
    const txt = report.buildReport(now);
    check(/🗓️ \*Semana que viene\* \(lun 11 ene a dom 17 ene\): 4 clases/.test(txt), 'dice cuántas clases hay la semana que viene');
    check(/• lun 11 ene: 6:00 a\. m\. Laura · 6:00 p\. m\. Jennifer/.test(txt) && /• mié 13 ene: 6:00 p\. m\. Jennifer/.test(txt) && /• vie 15 ene: 7:00 a\. m\. Camila 🎁/.test(txt), 'día por día, con quién viene');
    check(/⏳ Falta que respondan la pregunta de la semana: Sofía$/m.test(txt), 'quién falta por contestar (Jennifer dijo sí desde su @lid, Laura dijo no)');
    check(/🗓️ Agendaron: Jennifer/.test(txt), 'sigue diciendo quién agendó hoy');
    console.log(txt.split('\n').map((l) => `      ${l}`).join('\n'));

    console.log('\n3) Entre semana, igual que antes');
    const vie = report.buildReport(new Date(2027, 0, 8, 20, 10));
    check(!/Semana que viene/.test(vie) && /Resumen de hoy/.test(vie), 'sin la sección de la semana');

    console.log('\n4) La pregunta del sábado queda anotada');
    store.upsertLocalClient('57305@c.us', 'Ana Prueba', '57305', 4);
    const camp = require('./services/pilatesCampaign');
    const sent = [];
    const before = store.getEventsSince(0).filter((e) => e.type === 'semana_pregunta').length;
    await camp.runWeekConfirmation(null, { sessions: {} }, { say: async (s, jid, text) => { sent.push({ jid, text }); }, now: () => now, minDelayMs: 0, maxDelayMs: 1 });
    const after = store.getEventsSince(0).filter((e) => e.type === 'semana_pregunta');
    check(sent.length >= 1 && after.length === before + sent.length && after.some((e) => /Ana/.test(e.name)), 'a cada clienta que se le pregunta queda anotada');

    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* limpieza */ }
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
