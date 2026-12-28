'use strict';

/**
 * Reporte semanal de VALOR del agente de citas (28 dic 2026). Base temporal, IA SIMULADA (aquí no hay IA).
 * Correr: node test_reporte_valor_agente.js
 *
 * Pedido de Johan (por llamada): "desde el día que lo instalamos hasta hoy llevamos tantos mensajes en tantos chats, y
 * lo que tú dices del dinero recuperado". Vender el resultado, no la herramienta.
 * Qué se prueba:
 *  1) services/valorAgente.js: mensajes de la semana y desde el primer día (sin avisos al dueño ni grupos), plata solo
 *     con valor configurado, cifras con puntos de miles.
 *  2) Bri (services/pilatesWeeklyValue.js): el reporte suma mensajes, chats, total desde que empezamos y plata.
 *     Sin valor por clase, la línea de plata no sale (no se inventa).
 *  3) Plantilla de citas (v2/citasValorSemanal.js): mismo recibo para cualquier negocio de citas, con el precio de cada
 *     servicio de la ficha; semana quieta = no se manda; sin nombres ni teléfonos de pacientes.
 *  4) Programado: domingos, una vez, y se apaga con CITAS_REPORTE_SEMANAL=0.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'valor-agente-'));
process.env.NODE_ENV = 'test';
process.env.BUSINESS_KEY = 'pilates_clientas';
process.env.PILATES_DB_PATH = path.join(tmp, 'pilates.db');
process.env.DAILY_TIMES_STORE_PATH = path.join(tmp, 'horas.json');
process.env.CONVERSATION_DB_PATH = path.join(tmp, 'conv.db');
fs.copyFileSync(path.join(__dirname, 'config', 'fichas', 'pilates_clientas.json'), path.join(tmp, 'pilates_clientas.json'));
process.env.FICHA_PATH = path.join(tmp, 'pilates_clientas.json');
delete process.env.REPORTE_VALOR_POR_CITA;
delete process.env.AGENTE_INSTALADO_DESDE;
delete process.env.CITAS_REPORTE_SEMANAL;
delete process.env.GOOGLE_CALENDAR_ID;

let passed = 0;
let failed = 0;
const check = (ok, msg) => { if (ok) { passed++; console.log(`  ✅ ${msg}`); } else { failed++; console.log(`  ❌ ${msg}`); } };
const show = (txt) => console.log(String(txt).split('\n').map((l) => `      ${l}`).join('\n'));

const V = require('./services/valorAgente');
const conv = require('./services/conversationStore').forBusiness('pilates_clientas');

// El domingo del reporte: el próximo domingo después de hoy.
const real = new Date();
const sunday = new Date(real.getFullYear(), real.getMonth(), real.getDate() + 1, 10, 15);
while (sunday.getDay() !== 0) sunday.setDate(sunday.getDate() + 1);
const start = sunday.getTime() - 7 * 86400e3 - (10 * 60 + 15) * 60e3;
const end = start + 7 * 86400e3;
const DUENA = '573000001202@c.us';

// Historial: 3 semanas antes (el "día de instalación") y esta semana.
const put = (ts, jid, fromMe) => conv.record({ ts, jid, fromMe, text: 'x' });
const antes = start - 21 * 86400e3 + 9 * 3600e3;
for (let i = 0; i < 40; i++) put(antes + i * 3600e3, `57301000${i % 10}@c.us`, true);   // 40 respuestas en 10 chats
for (let i = 0; i < 25; i++) put(start + (10 + i) * 3600e3, `${100 + (i % 6)}@lid`, true); // semana: 25 en 6 chats
put(start + 5 * 3600e3, '57301000@c.us', false);                                          // lo que escriben no cuenta
put(start + 6 * 3600e3, DUENA, true);                                                      // aviso a Bri: no cuenta
put(start + 7 * 3600e3, '12345@g.us', true);                                               // grupo: no cuenta
put(end + 3600e3, '999@lid', true);                                                        // semana siguiente: no cuenta

(async () => {
    console.log('1) La calculadora (services/valorAgente.js)');
    const c = V.conteoMensajes(conv, { start, end, excludeJids: [DUENA] });
    check(c.semana.messages === 25 && c.semana.chats === 6, `semana: 25 mensajes en 6 chats (${c.semana.messages}/${c.semana.chats})`);
    check(c.total.messages === 65 && c.total.chats === 16, `desde el primer día: 65 mensajes en 16 chats (${c.total.messages}/${c.total.chats})`);
    check(c.desde === antes, 'el primer día es la primera respuesta guardada');
    check(/^📈 Desde que empezamos \(\d+ \w{3}\) llevo 65 mensajes respondidos en 16 chats\.$/.test(V.lineaDesdeQueEmpezamos(c)), 'línea "desde que empezamos"');
    process.env.AGENTE_INSTALADO_DESDE = '2026-12-02';
    check(/\(2 dic\)/.test(V.lineaDesdeQueEmpezamos(V.conteoMensajes(conv, { start, end, excludeJids: [DUENA] }))), 'la fecha de instalación se puede fijar (AGENTE_INSTALADO_DESDE)');
    delete process.env.AGENTE_INSTALADO_DESDE;
    check(V.lineaDesdeQueEmpezamos({ semana: { messages: 5, chats: 2 }, total: { messages: 5, chats: 2 }, desde: start }) === null, 'si todo fue esta semana, no repite la cifra');
    check(V.conteoMensajes(null, { start, end }) === null, 'sin historial, sin líneas de mensajes (el reporte sale igual)');
    check(V.miles(1250) === '1.250' && V.cop(1250000) === '$1.250.000', 'cifras con puntos de miles');
    check(V.valorPorCita({}) === null && V.valorPorCita({ reporte_valor: { valor_por_cita: 40000 } }) === 40000, 'valor por cita: de la ficha, o nada');
    process.env.REPORTE_VALOR_POR_CITA = '35000';
    check(V.valorPorCita({ reporte_valor: { valor_por_cita: 40000 } }) === 35000, 'el .env del negocio manda sobre la ficha');
    delete process.env.REPORTE_VALOR_POR_CITA;
    check(V.lineaDinero({ agendadas: 3, valorAgendadas: 0 }) === null, 'sin valor, la plata no sale (no se inventa)');
    check(V.lineaDinero({ agendadas: 4, valorAgendadas: 160000, salvadas: 1, valorSalvadas: 40000 }) === '💰 Las 4 citas que agendé valen cerca de $160.000, y la cita que se movió de día es $40.000 que se quedaron en tu negocio.', 'línea de plata con citas agendadas y salvadas');

    console.log('\n2) Reporte de Bri con mensajes, chats y plata');
    const store = require('./services/pilatesStore');
    const W = require('./services/pilatesWeeklyValue');
    let n = 0;
    const book = (cortesia) => {
        const s = store.findOrCreateSession('lunes', '2030-01-07', '18:00', '19:00');
        store.incrementSessionCount(s.id);
        store.saveBooking({ id: `b${n++}`, jid: `5730${n}@c.us`, name: 'Prueba', phone: '', day: 'Lunes', timeLabel: '6:00 pm', status: 'confirmada', sessionId: s.id, calendarSynced: false, calendarEventId: null, isCortesia: cortesia });
    };
    for (let i = 0; i < 6; i++) book(false);
    book(true);
    for (let i = 0; i < 5; i++) store.recordEvent('confirmo', { jid: `57${i}@c.us`, name: 'X' }, start + (20 + i) * 3600e3);
    store.recordEvent('reprogramo', { jid: '571@c.us', name: 'X', detail: '(viaje) → mié' }, start + 30 * 3600e3);
    for (let i = 0; i < 8; i++) store.recordEvent('chat', { jid: `58${i}@c.us`, detail: 'dia' }, start + (40 + i) * 3600e3);
    const sinPlata = W.buildWeeklyReport(sunday, { excludeJids: [DUENA] });
    show(sinPlata);
    check(/💬 Atendí 8 conversaciones: 25 mensajes respondidos en 6 chats\./.test(sinPlata), 'mensajes y chats de la semana en la línea de conversaciones');
    check(/📈 Desde que empezamos \(.+\) llevo 65 mensajes respondidos en 16 chats\./.test(sinPlata), 'total desde que empezamos');
    check(!/💰/.test(sinPlata), 'Bri no ha dicho cuánto vale una clase: no sale plata');
    const conPlata = W.buildWeeklyReport(sunday, { excludeJids: [DUENA], card: { reporte_valor: { valor_por_cita: 30000 } } });
    show(conPlata);
    check(/💰 Las 6 clases que agendé valen cerca de \$180\.000, y la clase que se movió de día es \$30\.000 que se quedaron en tu negocio\./.test(conPlata), 'plata: solo las clases pagas (la de cortesía es gratis) y la movida');
    check(!/\bno\b|nadie|perdi|cancel|falt|sin respuesta/i.test(conPlata.replace('en vez de perderse', '')), 'todo en positivo');
    check(!/573\d{7}|@c\.us|@lid|Prueba/.test(conPlata), 'sin teléfonos ni nombres de clientas');
    check(W.buildWeeklyReport(sunday, { conv: null, excludeJids: [] }).includes('💬 Atendí 8 conversaciones.'), 'sin historial, el reporte de siempre');

    console.log('\n3) Plantilla de citas para todos los negocios');
    const S = require('./v2/citasValorSemanal');
    const events = require('./v2/citasEventos');
    events._reset();
    const card = JSON.parse(fs.readFileSync(path.join(__dirname, 'config', 'fichas', 'demo-odontologia.json'), 'utf8'));
    const bk = 'demo-odontologia';
    check(S.buildWeeklyValueReport({ events, businessKey: bk, card, now: sunday, conv: null }) === null, 'semana quieta: no se manda nada');
    const conPrecio = (card.productos || []).find((p) => Number(p.precio) > 0);
    const at = (h) => new Date(start + h * 3600e3);
    events.record(bk, 'agendo', { jid: '573001@c.us', nombre: 'Ana Pérez', detalle: `${conPrecio.nombre} · mar 9:00 am` }, at(10));
    events.record(bk, 'agendo', { jid: '573002@c.us', nombre: 'Luis', detalle: `${conPrecio.nombre} · mié 3:00 pm` }, at(11));
    events.record(bk, 'agendo', { jid: '573003@c.us', nombre: 'Marta', detalle: 'Valoración odontológica · jue 8:00 am' }, at(12));
    events.record(bk, 'reagendo', { jid: '573001@c.us', nombre: 'Ana Pérez', detalle: `${conPrecio.nombre} · mar 9:00 am → vie 9:00 am` }, at(30));
    events.record(bk, 'recordatorio', { jid: '573001@c.us', nombre: 'Ana Pérez', detalle: conPrecio.nombre }, at(40));
    events.record(bk, 'recordatorio', { jid: '573002@c.us', nombre: 'Luis', detalle: conPrecio.nombre }, at(41));
    events.record(bk, 'confirmo', { jid: '573001@c.us', nombre: 'Ana Pérez', detalle: conPrecio.nombre }, at(42));
    events.record(bk, 'no_viene', { jid: '573002@c.us', nombre: 'Luis', detalle: conPrecio.nombre }, at(43));
    events.record(bk, 'agendo', { jid: '573009@c.us', nombre: 'Otra', detalle: `${conPrecio.nombre} · x` }, new Date(start - 3600e3)); // semana anterior
    const st = S.weekStats({ events, businessKey: bk, card, now: sunday, conv, excludeJids: [DUENA] });
    check(st.agendadas === 3 && st.movidas === 1 && st.recordadas === 2 && st.confirmaron === 1 && st.avisaronNoVienen === 1, 'cuenta solo lo de la semana');
    check(st.valorAgendadas === 2 * Number(conPrecio.precio), `la valoración gratis no suma; las otras al precio de la ficha (${V.cop(st.valorAgendadas)})`);
    const txt = S.buildWeeklyValueReport({ events, businessKey: bk, card, now: sunday, conv, excludeJids: [DUENA] });
    show(txt);
    check(/^🌟 \*Tu semana con tu asistente — /.test(txt), 'empieza en positivo, con el nombre del negocio');
    check(/📅 Agendé 3 citas por ti\./.test(txt) && /✅ Recordé 2 citas el día antes y 1 paciente confirmó: así se evitan las inasistencias\./.test(txt), 'citas agendadas, recordadas y confirmadas (inasistencias evitadas)');
    check(/🔁 1 cita se movió de día en vez de perderse\./.test(txt) && /🪑 1 paciente avisó a tiempo/.test(txt), 'citas salvadas y espacios liberados');
    check(/💬 Esta semana: 25 mensajes respondidos en 6 chats\./.test(txt) && /📈 Desde que empezamos/.test(txt), 'mensajes de la semana y desde el primer día');
    check(/💰 Las 3 citas que agendé valen cerca de \$[\d.]+, y la cita que se movió de día es \$[\d.]+ que se quedaron en tu negocio\./.test(txt), 'plata con el precio de cada servicio');
    check(!/Ana|Luis|Marta|573\d+/.test(txt), 'sin nombres ni teléfonos de pacientes');
    check(S.palabraClientes({ tipo: 'barbería' }) === 'clientes' && S.palabraClientes(card) === 'pacientes', 'consultorio dice "pacientes", barbería "clientes"');

    console.log('\n4) Domingos, una vez, y se puede apagar');
    let veces = 0;
    for (let d = 0; d < 7; d++) for (let m = 0; m < 24 * 60; m++) if (S.isDueNow({}, new Date(2030, 0, 6 + d, 0, m))) veces++;
    check(veces === 1, `una vez por semana (${veces})`);
    process.env.CITAS_REPORTE_SEMANAL = '0';
    let apagado = 0;
    for (let m = 0; m < 24 * 60; m++) if (S.isDueNow({}, new Date(2030, 0, 13, 0, m))) apagado++;
    check(apagado === 0, 'CITAS_REPORTE_SEMANAL=0 lo apaga');
    delete process.env.CITAS_REPORTE_SEMANAL;
    const src = fs.readFileSync(path.join(__dirname, 'v2', 'citasReporte.js'), 'utf8');
    check(/semanal\.isDueNow\(ctx, now\)/.test(src) && /buildWeeklyValueReport/.test(src), 'arranca con lo programado de la plantilla de citas');

    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    try { require('./services/conversationStore').closeAll(); fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* limpieza */ }
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
