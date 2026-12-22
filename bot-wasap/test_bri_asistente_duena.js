'use strict';

/**
 * Pruebas de la ASISTENTE DE BRI (handlers/flows/pilates.owner.agent.js), 20 dic 2026 — IA SIMULADA, base temporal.
 * Nunca gasta tokens ni toca data/pilates.db. Correr: node test_bri_asistente_duena.js
 *
 * Pedido de Johan: Bri le escribe al bot desde su número ("agéndale a Andrea todo el mes a las 6 p. m.", "de ahora en
 * adelante las clases son de lunes a sábado en los mismos horarios") y el cambio se aplica de una vez, sin que él lo
 * valide. Qué se prueba:
 *  - Solo los números de Bri; cualquier otro sigue como clienta. Solo en pilates_clientas; PILATES_OWNER_AGENT=0 apaga.
 *  - Un "ok"/"gracias" a un aviso no gasta IA ni recibe respuesta (como antes).
 *  - Agendar a una clienta los mismos días y hora entre dos fechas: quedan en la base, no duplica, confirma lo guardado.
 *  - Dos clientas con el mismo nombre: le pregunta a Bri cuál, y con su respuesta agenda la correcta.
 *  - Lunes a sábado en los mismos horarios: el horario cambia en la base y una clienta ya ve cupos el sábado.
 *  - Un horario que quedaría vacío no se aplica: le pregunta a Bri.
 *  - Quitarle clases a una clienta libera los cupos.
 *  - IA caída: Bri recibe respuesta y nada cambia.
 *  - Apagar el bot en el chat de una persona por un rato (vuelve solo) o indefinidamente, y prenderlo otra vez.
 *  - El handler llama a la asistente solo para pilates_clientas y antes de ignorar al admin.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bri-asistente-'));
process.env.PILATES_DB_PATH = path.join(tmp, 'pilates.db');
process.env.MUTED_STORE_PATH = path.join(tmp, 'muted_chats.json');
process.env.BUSINESS_KEY = 'pilates_clientas';
process.env.NODE_ENV = 'test';
process.env.LION_TEST = '1';
delete process.env.GOOGLE_CALENDAR_ID;
delete process.env.PILATES_OWNER_AGENT;

const store = require('./services/pilatesStore');
const owner = require('./handlers/flows/pilates.owner.agent');
const flow = require('./handlers/flows/pilates_clientas.flow')._internal;

// 22 dic 2026: la base nueva trae el horario ampliado de Bri. Esta prueba revisa la lógica con el horario de antes
// (mañana L-M-V 6 y 7, tarde L-V 5 y 6), así que lo fija al empezar.
const HORARIO_VIEJO = [[['lunes', 'Lunes', 1], ['martes', 'Martes', 2], ['miercoles', 'Miércoles', 3], ['jueves', 'Jueves', 4], ['viernes', 'Viernes', 5]],
    [['06:00', '07:00', '1,3,5'], ['07:00', '08:00', '1,3,5'], ['17:00', '18:00', '1,2,3,4,5'], ['18:00', '19:00', '1,2,3,4,5']]];
store.replaceSchedule(...HORARIO_VIEJO);

let passed = 0;
let failed = 0;
function check(cond, msg) {
    if (cond) { passed++; console.log(`  ✅ ${msg}`); } else { failed++; console.log(`  ❌ ${msg}`); }
}

// --- Reloj fijo: un domingo a las 10 a. m., siempre en el futuro para que los cupos no dependan del día real --------
function nextSunday(from) {
    const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 30, 10, 0, 0);
    while (d.getDay() !== 0) d.setDate(d.getDate() + 1);
    return d;
}
const NOW = nextSunday(new Date());
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const plus = (n) => { const d = new Date(NOW); d.setDate(d.getDate() + n); return iso(d); };
const TODAY = iso(NOW);

const BRI = '573125674344@c.us';
const OTRA = '573001112233@c.us';
const sent = [];        // { jid, text }
let script = [];        // respuestas de la IA simulada, en orden
const prompts = [];
let aiCalls = 0;

owner._setDeps({
    say: async (sock, jid, text) => { sent.push({ jid, text }); },
    model: async (system, content) => {
        aiCalls++;
        prompts.push(content);
        const step = script.shift();
        if (!step) throw new Error('la IA simulada no tenía respuesta preparada');
        const out = typeof step === 'function' ? step(content) : step;
        if (out === 'throw') throw new Error('503 IA caída (simulada)');
        return JSON.stringify(out);
    },
    ownerJids: () => ['573028465015@c.us', BRI],
    aiEnabled: () => null,
    audit: () => {},
    history: () => [],
    now: () => new Date(NOW)
});

async function bri(text, session, jid = BRI) {
    const before = sent.length;
    const handled = await owner.processMessage(null, jid, text, session, {});
    return { handled, reply: sent.slice(before).map((m) => m.text).join('\n') };
}

const activeFor = (jid) => store.getBookingsForJidBetween(jid, TODAY, plus(60));

(async () => {
    store.upsertLocalClient('573101000001@c.us', 'Andrea Gómez', '3101000001', 4);
    store.upsertLocalClient('573101000002@c.us', 'Lijia Torres', '3101000002', 8);
    const ANDREA = '573101000001@c.us';

    console.log('\n1) Quién cuenta como Bri');
    check(owner.isOwner(BRI) && owner.isOwner('573028465015@lid') === true, 'los números de Bri (por dígitos) cuentan como dueña');
    check(!owner.isOwner(OTRA), 'otro número no es la dueña');
    check(owner.isEnabled(), 'encendida en pilates_clientas');
    process.env.PILATES_OWNER_AGENT = '0';
    check(!owner.isEnabled(), 'PILATES_OWNER_AGENT=0 la apaga');
    delete process.env.PILATES_OWNER_AGENT;
    process.env.BUSINESS_KEY = 'heladeria';
    check(!owner.isEnabled(), 'en otro negocio no existe');
    process.env.BUSINESS_KEY = 'pilates_clientas';
    let r = await bri('agéndale a Andrea el mes', {}, OTRA);
    check(r.handled === false && aiCalls === 0, 'una clienta que escribe lo mismo no llega a la asistente');

    console.log('\n2) "ok" a un aviso: sin IA y sin respuesta');
    r = await bri('Ok gracias', {});
    check(r.handled === false && aiCalls === 0 && !r.reply, 'no gasta IA ni contesta');

    console.log('\n3) Agéndale a Andrea todas las clases del mes, lunes y miércoles a las 6 p. m.');
    const hasta = plus(13); // dos semanas: lun/mié = 4 clases
    script = [(content) => {
        check(content.includes('Andrea Gómez') && content.includes('Días de clase:'), 'la IA ve las clientas y el horario real');
        return { accion: 'agendar_fijas', clienta: 'Andrea', dias: ['lunes', 'miercoles'], hora: '18:00', desde: TODAY, hasta };
    }];
    r = await bri('Agéndale a Andrea todas las clases de las próximas dos semanas lunes y miércoles a las 6 de la tarde', {});
    const fechas = activeFor(ANDREA).map((b) => `${b.date_iso} ${b.start_time}`);
    check(r.handled && fechas.length === 4 && fechas.every((f) => f.endsWith('18:00')), `quedaron 4 clases en la base (${fechas.join(', ')})`);
    check(/Listo ✅ Le agendé a Andrea Gómez 4 clases a las 6:00 p\. m\./.test(r.reply), `confirma lo guardado: "${r.reply.split('\n')[0]}"`);
    const ses = store.getSessionAvailability(plus(1))['18:00'];
    check(ses && ses.booked_count === 1, 'el cupo de la clase cuenta a Andrea');

    script = [{ accion: 'agendar_fijas', clienta: 'andrea gomez', dias: ['lunes', 'miercoles'], hora: '18:00', desde: TODAY, hasta }];
    r = await bri('agéndale otra vez lo mismo a Andrea', {});
    check(activeFor(ANDREA).length === 4 && /Ya tenía clase/.test(r.reply), 'repetir el pedido no duplica clases');

    console.log('\n4) Dos clientas con el mismo nombre: pregunta cuál');
    store.upsertLocalClient('573101000003@c.us', 'Andrea Ruiz', '3101000003', 4);
    const session = {};
    script = [{ accion: 'agendar_fijas', clienta: 'Andrea', dias: ['viernes'], hora: '17:00', desde: TODAY, hasta }];
    r = await bri('ponle a Andrea los viernes a las 5 pm', session);
    check(/Tengo 2 con ese nombre: .*Andrea Gómez.*Andrea Ruiz|Tengo 2 con ese nombre: .*Andrea Ruiz.*Andrea Gómez/.test(r.reply), `le pregunta a Bri cuál: "${r.reply}"`);
    check(activeFor('573101000003@c.us').length === 0 && session.duenaPendiente, 'no agenda nada hasta que Bri responda');
    script = [(content) => {
        check(content.includes('Antes le preguntaste a Bri'), 'con la respuesta, la IA ve la pregunta y el pedido de antes');
        return { accion: 'agendar_fijas', clienta: 'Andrea Ruiz', dias: ['viernes'], hora: '17:00', desde: TODAY, hasta };
    }];
    r = await bri('la Ruiz', session);
    check(activeFor('573101000003@c.us').length === 2 && /Andrea Ruiz 2 clases/.test(r.reply), 'agenda a Andrea Ruiz (2 viernes)');

    console.log('\n5) "De ahora en adelante, de lunes a sábado en los mismos horarios"');
    let sabado = plus(6);
    flow.refreshScheduleFromStore();
    check(flow.getOfferedSlots(sabado).length === 0, 'antes del cambio, el sábado no tiene cupos');
    script = [(content) => {
        const actual = owner.currentSchedule({ store });
        return {
            accion: 'cambiar_horario',
            horario: {
                dias: ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'],
                horas: actual.horas.map((h) => ({ inicio: h.inicio, fin: h.fin, cupo: h.cupo, dias: (h.dias.length ? h.dias : actual.dias).concat('sabado') }))
            }
        };
    }];
    r = await bri('De ahora en adelante las clases van a ser de lunes a sábado en los mismos horarios', {});
    const dias = store.getScheduleDays().map((d) => d.day_key);
    check(dias.includes('sabado') && dias.length === 6, 'el sábado quedó como día de clase en la base');
    check(store.getScheduleSlots().length === 4 && store.getScheduleSlots().every((s) => !s.dows || String(s.dows).split(',').includes('6')), 'las 4 horas también valen el sábado (vacío = todos los días de clase)');
    check(/Días de clase: lunes a sábado/.test(r.reply) && /Las clientas ya pueden pedir/.test(r.reply), `le muestra lo que quedó: "${r.reply.split('\n').slice(0, 2).join(' | ')}"`);
    check(flow.getOfferedSlots(sabado).length === 4, 'una clienta ya ve 4 cupos el sábado');

    console.log('\n6) Un horario que quedaría vacío no se aplica');
    script = [{ accion: 'cambiar_horario', horario: { dias: ['lunes'], horas: [] } }];
    r = await bri('quita todas las horas', {});
    check(store.getScheduleSlots().length === 4 && /sin ninguna hora/.test(r.reply), 'no borra el horario y le pregunta');

    console.log('\n7) Quitarle a Andrea los lunes');
    script = [{ accion: 'cancelar_clases', clienta: 'Andrea Gómez', dias: ['lunes'], desde: TODAY, hasta }];
    r = await bri('quítale a Andrea Gómez los lunes', {});
    const quedan = activeFor(ANDREA);
    check(quedan.length === 2 && quedan.every((b) => new Date(`${b.date_iso}T12:00:00`).getDay() === 3), 'le quedan solo los miércoles');
    check(store.getSessionAvailability(plus(1))['18:00'].booked_count === 0 && /Le quité a Andrea Gómez 2 clases/.test(r.reply), 'el cupo del lunes quedó libre');

    console.log('\n8) Clienta que no existe');
    script = [{ accion: 'agendar_fijas', clienta: 'Marcela', dias: ['lunes'], hora: '06:00', desde: TODAY, hasta }];
    r = await bri('agéndale a Marcela los lunes a las 6 am', {});
    check(/No encontré a "Marcela"/.test(r.reply), 'le dice que no la encontró y cómo cargarla');

    console.log('\n9) IA caída o respuesta rara');
    const before = JSON.stringify(store.getScheduleSlots());
    script = ['throw'];
    r = await bri('pon clases los domingos', {});
    check(r.handled && /No pude leer tu pedido/.test(r.reply) && JSON.stringify(store.getScheduleSlots()) === before, 'Bri recibe respuesta y nada cambia');
    script = [{ accion: 'borrar_todo' }];
    r = await bri('algo raro', {});
    check(/No te entendí bien/.test(r.reply) && JSON.stringify(store.getScheduleSlots()) === before, 'una acción que no existe no hace nada');

    console.log('\n10) Ver el horario y charla');
    script = [{ accion: 'ver_horario' }];
    r = await bri('¿cómo quedó el horario?', {});
    check(/Días de clase: lunes a sábado/.test(r.reply), 'le muestra el horario');
    script = [{ accion: 'no_es_un_cambio' }];
    r = await bri('qué día tan bonito', {});
    check(r.handled === false && !r.reply, 'charla sin pedido: como antes, no contesta');

    console.log('\n11) Apagar y prender el bot en el chat de una persona');
    const muted = require('./services/mutedStore');
    const admin = require('./handlers/modules/admin.handler');
    script = [{ accion: 'apagar_bot_chat', clienta: 'Andrea Gómez', minutos: 30 }];
    r = await bri('En el número de Andrea Gómez apágalo media hora mientras hacemos unos cambios', {});
    check(muted.isMuted('pilates_clientas', ANDREA, NOW.getTime() + 60000) && admin.isChatMuted(ANDREA, {}), 'el bot deja de contestarle a Andrea');
    check(!muted.isMuted('pilates_clientas', ANDREA, NOW.getTime() + 31 * 60000), 'a la media hora vuelve a contestarle solo');
    check(/Apagué el bot en el chat de Andrea Gómez por media hora \(hasta las 10:30 a\. m\.\)/.test(r.reply), `le confirma a Bri: "${r.reply}"`);
    check(!muted.isMuted('pilates_clientas', '573101000002@c.us', NOW.getTime()), 'a otra clienta el bot le sigue contestando');
    script = [{ accion: 'apagar_bot_chat', clienta: 'Carlos' }];
    const ses2 = {};
    r = await bri('en el número de Carlos apaga el bot indefinidamente', ses2);
    check(/¿Me pasas su número\?/.test(r.reply) && ses2.duenaPendiente, 'Carlos no es clienta: le pide el número');
    script = [{ accion: 'apagar_bot_chat', clienta: 'Carlos', numero: '320 999 8877' }];
    r = await bri('320 999 8877', ses2);
    const CARLOS = '573209998877@c.us';
    check(muted.isMuted('pilates_clientas', CARLOS, NOW.getTime() + 400 * 86400000) && muted.mutedUntil('pilates_clientas', CARLOS) === null, 'con el número, lo apaga indefinidamente');
    check(/hasta que me digas que lo prenda/.test(r.reply), 'le dice que queda apagado hasta que ella diga');
    script = [{ accion: 'prender_bot_chat', clienta: 'Andrea Gómez' }];
    r = await bri('préndelo otra vez con Andrea', {});
    check(!muted.isMuted('pilates_clientas', ANDREA, NOW.getTime()) && /ya le vuelve a contestar a Andrea Gómez/.test(r.reply), 'se prende otra vez');
    muted.muteChat('pilates_clientas', ANDREA, NOW.getTime() + 60000);
    muted.muteChat('pilates_clientas', ANDREA);
    check(muted.mutedUntil('pilates_clientas', ANDREA) === null && Array.isArray(JSON.parse(fs.readFileSync(process.env.MUTED_STORE_PATH, 'utf8')).pilates_clientas)
        && Object.keys(JSON.parse(fs.readFileSync(process.env.MUTED_STORE_PATH, 'utf8'))).join() === 'pilates_clientas', 'silenciar sin tiempo quita el vencimiento; el archivo de silenciados sigue con solo llaves de negocio (panel y aislamiento)');
    muted.unmuteChat('pilates_clientas', ANDREA);

    console.log('\n12) Normalización');
    check(owner.normHour('6 pm') === '18:00' && owner.normHour('06:00') === '06:00' && owner.normHour('25:00') === null, 'horas a 24 h');
    check(owner.daysText(['lunes', 'miercoles', 'viernes']) === 'lunes, miércoles y viernes', 'días salteados');

    console.log('\n13) El handler la llama solo en pilates_clientas, antes de ignorar al admin');
    const src = fs.readFileSync(path.join(__dirname, 'handlers', 'handler.js'), 'utf8');
    const iHook = src.indexOf("require('./flows/pilates.owner.agent').processMessage");
    const iIgnore = src.indexOf('Admin detectado — mensaje NO procesado como cliente');
    check(iHook > 0 && iHook < iIgnore && /BUSINESS_KEY === 'pilates_clientas'[\s\S]{0,120}pilates\.owner\.agent/.test(src), 'hook en el bloque de admins, solo para pilates_clientas');

    console.log('\n14) Mover una clase (22 dic 2026, caso Martha: de las 6 p. m. a las 8 a. m. del mismo día)');
    const MARTHA = '573101000009@c.us';
    store.upsertLocalClient(MARTHA, 'Martha Prueba', '3101000009', 8);
    const martes = plus(2);
    const s6 = store.findOrCreateSession('martes', martes, '18:00', '19:00');
    store.incrementSessionCount(s6.id);
    store.saveBooking({ id: 'martha-6pm', jid: MARTHA, name: 'Martha Prueba', day: 'Martes', timeLabel: '6:00 p. m.', sessionId: s6.id, status: 'confirmada' });
    // Lo que pasaba: la IA lo tomaba como "agendar" y como ese día ya tenía clase, no cambiaba nada.
    script = [{ accion: 'agendar_fijas', clienta: 'Martha', dias: ['martes'], hora: '08:00', desde: martes, hasta: martes }];
    r = await bri('Agéndale a Martha el martes a las 8 a. m.', {});
    let clasesM = activeFor(MARTHA).map((b) => `${b.date_iso} ${b.start_time}`);
    check(/Ya tenía clase/.test(r.reply) && clasesM.join() === `${martes} 18:00`, 'así pasó: "agendar" no mueve la clase, sigue a las 6 p. m.');
    script = [{ accion: 'mover_clase', clienta: 'Martha', fecha: martes, hora: '08:00' }];
    r = await bri('Pásale a Martha la clase del martes para las 8 a. m.', {});
    clasesM = activeFor(MARTHA).map((b) => `${b.date_iso} ${b.start_time}`);
    check(clasesM.join() === `${martes} 08:00`, `queda solo la clase de las 8 a. m. (${clasesM.join(', ')})`);
    check(store.getSessionAvailability(martes)['18:00'].booked_count === 0, 'el cupo de las 6 p. m. queda libre');
    check(/Listo ✅ Pasé a Martha Prueba del .* 6:00 p\. m\. al .* 8:00 a\. m\.\n[\s\S]*Ya le avisé/.test(r.reply), `le confirma a Bri: "${r.reply}"`);
    check(sent.some((m) => m.jid === MARTHA && /movió tu clase.*8:00 a\. m\./.test(m.text)), 'a Martha le llega el aviso con la hora nueva');
    check(prompts.length && /mover_clase/.test(owner.buildPrompt()), 'el prompt le enseña a la IA a mover');

    console.log('\n15) Mover a una clase llena: la vieja no se toca');
    const s7 = store.findOrCreateSession('jueves', plus(4), '17:00', '18:00');
    for (let i = 0; i < s7.capacity; i++) store.incrementSessionCount(s7.id);
    script = [{ accion: 'mover_clase', clienta: 'Martha', fecha: plus(4), hora: '17:00', origen: { fecha: martes, hora: '08:00' } }];
    r = await bri('muévele a Martha la del martes al jueves a las 5', {});
    clasesM = activeFor(MARTHA).map((b) => `${b.date_iso} ${b.start_time}`);
    check(/está llena/.test(r.reply) && clasesM.join() === `${martes} 08:00`, `no la deja sin clase: "${r.reply}"`);

    console.log('\n16) Clases que agenda o mueve Bri: el enlace sale 10 min antes, igual que las de las clientas');
    const links = require('./services/pilatesClassLinks');
    const enviados = [];
    const linkDeps = (at) => ({
        store, say: async (sk, jid, text) => enviados.push({ jid, text }), wait: async () => {},
        timeLabel: (h) => owner.normHour(h) && h, now: () => at.getTime(),
        calendar: { ensureMeet: async () => '', findMeetLink: async () => 'https://meet.google.com/clase-prueba' }
    });
    // La clase movida por Bri (martes 8 a. m.): 10 min antes le llega el enlace a Martha.
    await links.checkAndSendLinks(null, {}, { deps: linkDeps(new Date(`${martes}T07:50:00`)) });
    check(enviados.some((m) => m.jid === MARTHA && /meet\.google\.com\/clase-prueba/.test(m.text)), 'Martha recibe el enlace de su clase de las 8 a. m.');
    // La clase vieja de las 6 p. m. ya no tiene a nadie: no se manda ningún enlace.
    const antes6 = enviados.length;
    await links.checkAndSendLinks(null, {}, { deps: linkDeps(new Date(`${martes}T17:50:00`)) });
    check(enviados.length === antes6, 'a las 6 p. m. ya no le llega nada (su clase vieja quedó libre)');
    // Las que agendó Bri con "agéndale" (Andrea, lunes 6 p. m.) también reciben su enlace.
    const lunes = activeFor(ANDREA).find((b) => b.start_time === '18:00');
    await links.checkAndSendLinks(null, {}, { deps: linkDeps(new Date(`${lunes.date_iso}T17:52:00`)) });
    check(enviados.some((m) => m.jid === ANDREA && /meet\.google\.com/.test(m.text)), 'Andrea (agendada por Bri) recibe su enlace');

    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* limpieza */ }
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
