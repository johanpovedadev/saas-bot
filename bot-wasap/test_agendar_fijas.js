'use strict';
// Clases fijas de una clienta (17 dic 2026): mismos días y hora entre dos fechas, sin duplicar, con hora fuera del horario.
const { agendar, fechasEntre, slotPara } = require('./scripts/agendar_fijas');
let passed = 0, failed = 0;
const check = (ok, n) => { if (ok) { passed++; console.log(`  ✅ ${n}`); } else { failed++; console.log(`  ❌ ${n}`); } };

(async () => {
    const f = fechasEntre('2026-12-18', '2026-12-31', ['lunes', 'miércoles', 'viernes'], ['2026-12-25']);
    check(f.map((x) => x.iso).join(',') === '2026-12-18,2026-12-21,2026-12-23,2026-12-28,2026-12-30', `lunes, miércoles y viernes sin el 25: ${f.map((x) => x.iso.slice(8)).join(' ')}`);
    const flow = { SLOTS: [{ start: '07:00', end: '08:00', label: '7:00 am', capacity: 6 }], booked: [],
        commitBooking: async (jid, name, phone, day, iso, slot) => { flow.booked.push({ jid, iso, start: slot.start, end: slot.end }); return { ok: true }; } };
    check(slotPara(flow, '20:00').end === '21:00' && slotPara(flow, '20:00').label === '8:00 pm', 'una hora fuera del horario (8 pm) se crea de 1 h');
    const store = { getBookingsForJidBetween: (j, a) => (j === '57300@c.us' && a === '2026-12-23' ? [{}] : []) };
    const roster = { getRosterRows: async () => [{ nombre: 'Ana Prueba ', telefono: '57300', jid: '9@lid' }], phoneToJid: (t) => `${t}@c.us`, rowJid: (r) => r.jid };
    const res = await agendar({ desde: '2026-12-18', hasta: '2026-12-31', saltar: ['2026-12-25'], clientas: [{ nombre: 'Ana', dias: ['miercoles', 'viernes'], hora: '20:00' }, { nombre: 'Nadie', dias: ['lunes'], hora: '07:00' }] }, { flow, store, roster });
    check(flow.booked.map((b) => b.iso).join(',') === '2026-12-18,2026-12-30', `agenda solo los días que no tenía (18 y 30; el 23 ya tenía clase): ${flow.booked.map((b) => b.iso.slice(8)).join(' ')}`);
    check(flow.booked.every((b) => b.jid === '57300@c.us' && b.start === '20:00'), 'con su número y a la hora pedida');
    check(res.some((r) => r.estado === 'ya tenía clase ese día') && res.some((r) => r.nombre === 'Nadie' && r.error), 'avisa lo que saltó y a quién no encontró');
    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
