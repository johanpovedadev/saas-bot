'use strict';

/**
 * Reporte semanal de valor para Bri (services/pilatesWeeklyValue.js), 20 dic 2026. Base temporal, IA SIMULADA.
 * Correr: node test_bri_reporte_semanal.js
 *
 * Pedido de Johan: cada domingo, un mensaje en positivo con lo que el bot hizo por Bri en la semana (clases agendadas,
 * confirmaciones, clases movidas en vez de perdidas, conversaciones y cuántas de noche) y cuánto tiempo le ahorró.
 * Qué se prueba:
 *  - Cifras reales de la base: reservas creadas en la semana, eventos confirmo/reprogramo/chat; lo de otras semanas no cuenta.
 *  - Tiempo ahorrado = 5 min por clase agendada o movida + 1 min por confirmación (configurable).
 *  - Todo en positivo: una línea en cero no sale; semana sin nada = no se manda.
 *  - El agente cuenta cada conversación una sola vez al día, y marca las de noche.
 *  - Sale solo los domingos, una vez, aunque el bot se reinicie.
 *  - (31 dic 2026) Las clases que Bri pone a mano en su calendario (copiadas al bot como "cal_...") no cuentan como
 *    "Agendé por ti": esas las agendó ella.
 *  - (31 dic 2026) Vista previa para Johan antes del primer envío: una sola vez, solo a él, con la semana en curso.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bri-semanal-'));
process.env.PILATES_DB_PATH = path.join(tmp, 'pilates.db');
process.env.DAILY_TIMES_STORE_PATH = path.join(tmp, 'horas.json');
process.env.BUSINESS_KEY = 'pilates_clientas';
process.env.NODE_ENV = 'test';
process.env.CONVERSATION_DB_PATH = path.join(tmp, 'conv.db'); // el historial de la prueba, nunca el de data/
fs.copyFileSync(path.join(__dirname, 'config', 'fichas', 'pilates_clientas.json'), path.join(tmp, 'pilates_clientas.json'));
fs.writeFileSync(path.join(tmp, 'pilates_clientas.privado.json'), JSON.stringify({ pagos: ['Prueba'], enlaces: { formulario_inscripcion: 'https://forms.gle/PRUEBA' } }));
process.env.FICHA_PATH = path.join(tmp, 'pilates_clientas.json');
delete process.env.GOOGLE_CALENDAR_ID;
delete process.env.PILATES_MIN_POR_CLASE;
delete process.env.PILATES_MIN_POR_CONFIRMACION;

let passed = 0;
let failed = 0;
const check = (ok, msg) => { if (ok) { passed++; console.log(`  ✅ ${msg}`); } else { failed++; console.log(`  ❌ ${msg}`); } };

const store = require('./services/pilatesStore');
const W = require('./services/pilatesWeeklyValue');

// El domingo del reporte: el próximo domingo después de hoy (las reservas de la prueba se crean "ahora").
const real = new Date();
const sunday = new Date(real.getFullYear(), real.getMonth(), real.getDate() + 1, 10, 15);
while (sunday.getDay() !== 0) sunday.setDate(sunday.getDate() + 1);
const { start, end } = W.weekRange(sunday);
const inWeek = (h) => start + h * 3600e3;

(async () => {
    console.log('1) Semana sin movimiento');
    check(W.buildWeeklyReport(sunday) === null, 'no se manda nada (nada negativo que mostrar)');

    console.log('\n2) Cifras de la semana');
    let n = 0;
    const book = (cortesia) => {
        const s = store.findOrCreateSession('lunes', '2030-01-07', '18:00', '19:00');
        store.incrementSessionCount(s.id);
        store.saveBooking({ id: `b${n++}`, jid: `5730${n}@c.us`, name: 'Prueba', phone: '', day: 'Lunes', timeLabel: '6:00 pm', status: 'confirmada', sessionId: s.id, calendarSynced: false, calendarEventId: null, isCortesia: cortesia });
    };
    for (let i = 0; i < 9; i++) book(false);
    for (let i = 0; i < 3; i++) book(true);
    for (let i = 0; i < 18; i++) store.recordEvent('confirmo', { jid: `57${i}@c.us`, name: 'X', detail: 'lun' }, inWeek(20 + i));
    store.recordEvent('reprogramo', { jid: '571@c.us', name: 'X', detail: '(viaje) → mié' }, inWeek(30));
    store.recordEvent('reprogramo', { jid: '572@c.us', name: 'X', detail: '(trabajo) → vie' }, inWeek(31));
    for (let i = 0; i < 30; i++) store.recordEvent('chat', { jid: `58${i}@c.us`, detail: i < 9 ? 'noche' : 'dia' }, inWeek(40 + i));
    // Sábado de día (fin de semana): cuenta aparte de las de noche.
    for (let i = 0; i < 4; i++) store.recordEvent('chat', { jid: `59${i}@c.us`, detail: 'dia' }, start + 6 * 86400e3 + (11 + i) * 3600e3);
    // De otra semana: no cuenta.
    store.recordEvent('confirmo', { jid: '599@c.us', name: 'X' }, start - 3600e3);
    store.recordEvent('chat', { jid: '598@c.us', detail: 'noche' }, end + 3600e3);
    const s = W.weekStats(sunday);
    check(s.agendadas === 12 && s.cortesias === 3, `12 clases agendadas, 3 de cortesía (${s.agendadas}, ${s.cortesias})`);
    check(s.confirmaron === 18 && s.movidas === 2, `18 confirmaron y 2 se movieron (${s.confirmaron}, ${s.movidas})`);
    check(s.conversaciones === 34 && s.noche === 9 && s.finde === 4, `34 conversaciones, 9 de noche y 4 el fin de semana (${s.conversaciones}, ${s.noche}, ${s.finde})`);
    check(s.minutos === 12 * 5 + 2 * 5 + 18, `tiempo ahorrado estimado: ${s.minutos} min`);
    const txt = W.buildWeeklyReport(sunday);
    console.log(txt.split('\n').map((l) => `      ${l}`).join('\n'));
    check(/^🌟 \*Tu semana con tu asistente\*/.test(txt), 'empieza en positivo');
    check(/📅 Agendé 12 clases por ti, 3 de cortesía\./.test(txt) && /✅ 18 clientas confirmaron/.test(txt) && /🔁 2 clases se movieron de día en vez de perderse\./.test(txt) && /💬 Atendí 34 conversaciones\./.test(txt), 'cada cifra en su línea');
    check(/🌙 De esas, 9 fueron de noche y 4 en el fin de semana: mientras tú descansabas o estabas con tu familia, yo contesté por ti\./.test(txt), 'lo de noche y fin de semana, como tiempo con su familia');
    check(/⏱️ Te ahorré cerca de 1 h 28 min esta semana: es como una comida en familia sin estar pendiente del celular\./.test(txt), 'tiempo ahorrado en horas y minutos, dicho como algo que se vive');
    check(/disfrutes a los tuyos 💛/.test(txt), 'cierra con paz y familia');
    check(W.comoSeVive(30) === 'un café tranquilo para ti' && W.comoSeVive(150) === 'una tarde completa con tu familia' && W.comoSeVive(300) === 'más de medio día para ti y los tuyos', 'la equivalencia crece con el tiempo real, sin exagerar');
    check(!/\bno\b|nadie|perdi|cancel|falt|sin respuesta/i.test(txt.replace('en vez de perderse', '')), 'sin palabras negativas');
    process.env.PILATES_MIN_POR_CLASE = '10';
    check(W.weekStats(sunday).minutos === 14 * 10 + 18, 'los minutos por clase se pueden ajustar');
    delete process.env.PILATES_MIN_POR_CLASE;
    check(W.duracion(45) === '45 min' && W.duracion(120) === '2 h', 'duraciones');

    console.log('\n2b) Las clases que Bri puso en su calendario no cuentan como agendadas por el bot');
    const antes = W.weekStats(sunday);
    for (let i = 0; i < 4; i++) {
        const s2 = store.findOrCreateSession('martes', '2030-01-08', '07:00', '08:00');
        store.incrementSessionCount(s2.id);
        store.saveBooking({ id: `cal_evento${i}_2030-01-08`, jid: `5731${i}@c.us`, name: 'Martha', phone: '', day: 'martes', timeLabel: '07:00', status: 'confirmada', sessionId: s2.id, calendarSynced: true, calendarEventId: `evento${i}`, isCortesia: false });
    }
    const despues = W.weekStats(sunday);
    check(despues.agendadas === antes.agendadas && despues.minutos === antes.minutos, `4 clases copiadas del calendario: siguen ${despues.agendadas} agendadas por el bot y ${despues.minutos} min`);
    check(/📅 Agendé 12 clases por ti/.test(W.buildWeeklyReport(sunday)), 'el reporte no se pone medallas que no se ganó');

    console.log('\n2c) Vista previa para Johan antes del primer envío');
    // Miércoles de esa semana a las 3 p. m.: la vista previa va del domingo a ese momento.
    const miercoles = new Date(start + 3 * 86400e3 + 15 * 3600e3);
    check(W.thisSundayStart(miercoles) === start && W.nextReportDay(miercoles).getTime() === end + 10 * 3600e3, 'la semana en curso va del domingo a hoy y el reporte de verdad es el domingo siguiente');
    const prev = W.buildPreview(miercoles);
    check(/^🧪 PRUEBA SOLO PARA TI \(a Bri no le llegó nada\)/.test(prev) && /🌟 \*Tu semana con tu asistente\*/.test(prev), 'dice que es una prueba solo para Johan y trae el reporte');
    const enviados = [];
    const eventos = [];
    const memStore = { getEventsSince: () => eventos, recordEvent: (type, o) => { eventos.push({ type, detail: o.detail }); return true; } };
    const antesDelPrimero = new Date(2027, 0, 1, 12, 0);
    check(await W.sendPreviewOnce(async (t) => { enviados.push(t); return true; }, { now: antesDelPrimero, store: memStore, build: () => 'prueba' }) === true, 'sale antes del primer reporte de Bri');
    check(await W.sendPreviewOnce(async (t) => { enviados.push(t); return true; }, { now: antesDelPrimero, store: memStore, build: () => 'prueba' }) === false && enviados.length === 1, 'una sola vez, aunque el bot se reinicie');
    const otroStore = { getEventsSince: () => [], recordEvent: () => true };
    check(await W.sendPreviewOnce(async () => true, { now: new Date(2027, 0, 3, 10, 0), store: otroStore, build: () => 'x' }) === false, 'después del primer reporte de verdad ya no sale');
    process.env.PILATES_WEEKLY_PREVIEW = '0';
    check(await W.sendPreviewOnce(async () => true, { now: antesDelPrimero, store: otroStore, build: () => 'x' }) === false, 'se apaga con PILATES_WEEKLY_PREVIEW=0');
    delete process.env.PILATES_WEEKLY_PREVIEW;
    const srcW = fs.readFileSync(path.join(__dirname, 'services', 'pilatesWeeklyValue.js'), 'utf8');
    check(/copyToTelegram\(text\)/.test(srcW) && !/sendPreviewOnce\(notify\)/.test(srcW), 'la vista previa va por Telegram a Johan, nunca por el camino de los mensajes a Bri');

    console.log('\n3) El agente cuenta cada conversación una vez al día');
    const agent = require('./handlers/flows/pilates.agent');
    let clock = new Date(2030, 0, 8, 22, 15); // martes 10:15 p. m.
    agent._setDeps({
        say: async () => {}, history: () => [], notifyOwner: async () => 1, markWaiting: () => {}, recordUnanswered: () => {},
        memory: { recordTurn: () => {}, describeCustomer: () => '' }, audit: () => [],
        model: async () => JSON.stringify({ accion: 'responder', respuesta: 'Con gusto 🙌' }),
        credit: async () => null, clientJids: async (j) => [j], knownContact: async () => false,
        now: () => new Date(clock)
    });
    const before = store.getEventsSince(new Date(2030, 0, 8).getTime()).filter((e) => e.type === 'chat').length;
    await agent.processMessage(null, '573990001@c.us', 'hola', {}, {});
    await agent.processMessage(null, '573990001@c.us', 'otra cosa', {}, {});
    const evs = store.getEventsSince(new Date(2030, 0, 8).getTime()).filter((e) => e.type === 'chat');
    check(evs.length === before + 1 && evs[evs.length - 1].detail === 'noche', 'dos mensajes el mismo día = una conversación, marcada de noche');
    clock = new Date(2030, 0, 9, 10, 0);
    await agent.processMessage(null, '573990001@c.us', 'buenos días', {}, {});
    const evs2 = store.getEventsSince(new Date(2030, 0, 8).getTime()).filter((e) => e.type === 'chat');
    check(evs2.length === before + 2 && evs2[evs2.length - 1].detail === 'dia', 'al otro día cuenta otra vez, de día');

    console.log('\n4) Solo domingos, una vez');
    const D = require('./services/randomDailyTime');
    let veces = 0;
    for (let dd = 0; dd < 7; dd++) for (let m = 0; m < 24 * 60; m++) {
        if (D.isDue({}, 'pilates-semana-valor', new Date(2030, 0, 6 + dd, 0, m), '10:00', '10:30', { days: [0] })) veces++;
    }
    check(veces === 1, `una vez en la semana, aunque el bot se reinicie cada minuto (${veces})`);
    const src = fs.readFileSync(path.join(__dirname, 'services', 'pilatesWeeklyValue.js'), 'utf8');
    check(/'pilates-semana-valor', now, FROM, TO, \{ days: \[0\] \}/.test(src) && /PILATES_WEEKLY_VALUE === '0'/.test(src), 'programado para el domingo y se puede apagar');
    const flow = fs.readFileSync(path.join(__dirname, 'handlers', 'flows', 'pilates_clientas.flow.js'), 'utf8');
    check(/pilatesWeeklyValue'\)\.startWeeklyValueReport/.test(flow), 'arranca con los demás mensajes programados de Bri');

    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* limpieza */ }
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
