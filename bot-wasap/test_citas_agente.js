'use strict';
/**
 * Agente de CITAS 1:1 (v2/citas.agent.js) con la ficha de la demo odontológica, con IA SIMULADA (nunca gasta tokens).
 * Revisa lo que trae de Bri (calendario, festivos, fechas pasadas, su propia cita, confirmaciones del programa, paso al
 * consultorio) y lo propio de un consultorio: duración y profesional por servicio, nada de medicamentos ni dosis,
 * urgencias, autorización de datos (Ley 1581), recordatorio del día antes con sí/no, reporte del dueño y la demo.
 * Uso: node test_citas_agente.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'citas-agente-'));
process.env.BUSINESS_KEY = 'demo-odontologia';
process.env.FICHA_PATH = path.join(__dirname, 'config', 'fichas', 'demo-odontologia.json');
process.env.BOOKING_STORE_PATH = path.join(TMP, 'appointments.json');
process.env.CITAS_EVENTS_STORE_PATH = path.join(TMP, 'citas_eventos.json');
process.env.SETTINGS_STORE_PATH = path.join(TMP, 'settings.json');

const PHASE = require('./utils/phases');
const card = require('./v2/businessCard');
const A = require('./v2/citasAgenda');
const agent = require('./v2/citas.agent');
const reporte = require('./v2/citasReporte');
const store = require('./services/bookingStore');
const eventos = require('./v2/citasEventos');
const festivos = require('./services/festivosColombia');

let failures = 0;
function check(ok, label) { console.log(`${ok ? '✅' : '❌'} ${label}`); if (!ok) failures++; }

// Lunes 21 dic 2026, 9:00 a. m. (hora del negocio). El 25 es festivo (Navidad) y el 27 es domingo.
const NOW = new Date(2026, 11, 21, 9, 0, 0);
const BK = 'demo-odontologia';
let n = 0;
const newJid = () => `5730011100${String(++n).padStart(2, '0')}@c.us`;

function world({ replies = [], jid = newJid(), presented = true, now = NOW } = {}) {
    const w = { jid, sent: [], owner: [], waiting: [], unanswered: [], prompts: [], history: [], forgotten: [] };
    const queue = [...replies];
    agent._setDeps({
        say: async (_s, to, text) => { w.sent.push({ to, text }); if (to === jid) w.history.push({ fromMe: true, text }); },
        history: () => w.history,
        notifyOwner: async (_s, _c, text) => { w.owner.push(text); return 1; },
        markWaiting: (_j, reason) => w.waiting.push(reason),
        recordUnanswered: (_j, text) => w.unanswered.push(text),
        learnedAnswers: () => [],
        memory: { recordTurn: () => {}, describeCustomer: () => '', forget: (b, j) => w.forgotten.push(j) },
        audit: () => {},
        model: async (system, content) => {
            w.prompts.push({ system, content });
            const next = queue.shift();
            if (next instanceof Error) throw next;
            if (next === undefined) throw new Error('la prueba no esperaba otra llamada a la IA');
            return typeof next === 'string' ? next : JSON.stringify(next);
        },
        now: () => now
    });
    w.session = { phase: 'MENU', citasAgent: presented ? { presentado: true } : {} };
    w.say = async (text) => {
        const handled = await agent.processMessage({}, jid, text, w.session, {});
        w.history.push({ fromMe: false, text });
        return handled;
    };
    w.toPatient = () => w.sent.filter((s) => s.to === jid).map((s) => s.text);
    w.last = () => w.toPatient().slice(-1)[0] || '';
    return w;
}

function bookDirect(jid, { fecha, hora, servicio = 'Limpieza dental (profilaxis)', nombre = 'Carlos' }) {
    const s = A.findService(card.load(), servicio);
    return store.bookAppointment(BK, { professionalId: s.profesionalId, phone: jid.split('@')[0], customerName: nombre, serviceName: s.nombre,
        startsAt: `${fecha}T${hora}:00`, durationMinutes: s.duracion, consentAt: NOW.toISOString() }).appointment;
}

(async () => {
    try {
        // ---- La ficha y la agenda ----
        const c = card.load();
        check(card.validate(c).length === 0, 'la ficha de la demo está completa');
        check(A.services(c).length === 7 && A.findService(c, 'limpieza').duracion === 45, 'servicios con su duración ("limpieza" encuentra la limpieza de 45 min)');
        check(A.findService(c, 'control de ortodoncia').profesionalId === 'ortodoncia', 'cada servicio con su profesional');
        check(festivos.holidayName('2026-12-25') && A.dayRanges(c, '2026-12-25').length === 0, 'festivo (Navidad): no hay atención');
        check(A.dayRanges(c, '2026-12-27').length === 0 && A.dayRanges(c, '2026-12-26').length === 1, 'domingo cerrado, sábado solo en la mañana');
        const libresHoy = A.freeHours({ store, businessKey: BK, card: c, service: A.findService(c, 'limpieza'), iso: '2026-12-21', now: NOW });
        check(!libresHoy.includes('08:30') && libresHoy.includes('09:30') && !libresHoy.includes('11:30'), 'hoy no ofrece horas pasadas ni una limpieza de 45 min que se salga del horario (11:30)');

        // 1. Demo: se presenta una vez, a Johan le llega quién la prueba, y un saludo no se responde dos veces.
        let w = world({ presented: false, replies: [{ accion: 'responder', respuesta: '¡Hola! ¿En qué le puedo ayudar?', tipo_mensaje: 'saludo' }] });
        check(await w.say('hola') === true, '1) el agente atiende');
        check(/demo para consultorios odontológicos/.test(w.toPatient()[0]) && w.toPatient().length === 1, '1) se presenta como la demo y no saluda dos veces');
        check(/Alguien está probando la demo/.test(w.owner[0]) && /wa\.me\/573001110001/.test(w.owner[0]), '1) a Johan le llega quién está probando la demo, con el enlace');
        check(/CALENDARIO/.test(w.prompts[0].content) && /FESTIVO: Navidad/.test(w.prompts[0].content) && /45 min/.test(w.prompts[0].content), '1) la IA recibe calendario con festivos y servicios con duración');
        check(/NUNCA des diagnósticos, nombres de medicamentos/.test(w.prompts[0].system), '1) instrucciones: nada de diagnósticos ni medicamentos');
        await w.say('hola de nuevo');
        check(w.toPatient().filter((t) => /demo para consultorios/.test(t)).length === 1, '1) la presentación sale una sola vez');

        // 2. Agendar: pide nombre, pide autorización de datos, guarda y confirma con lo que de verdad quedó.
        w = world({ replies: [
            { accion: 'agendar', servicio: 'Limpieza dental (profilaxis)', cita: { fecha: '2026-12-22', hora: '08:00' }, respuesta: '¡Claro!' },
            { accion: 'responder', nombre: 'Ana Pérez', respuesta: 'Gracias Ana' }
        ] });
        const ana = w.jid;
        await w.say('quiero una limpieza mañana a las 8');
        check(/nombre/.test(w.last()) && w.session.citasAgent.pending, '2) sin nombre: lo pide y guarda la cita pendiente');
        await w.say('Ana Pérez');
        check(/Ley 1581/.test(w.last()) && /¿Está de acuerdo\? \(sí\/no\)/.test(w.last()), '2) antes de la primera cita pide la autorización de datos');
        check(store.listAppointments(BK, { phone: ana.split('@')[0] }).length === 0, '2) sin autorización todavía no se guarda nada');
        await w.say('sí');
        check(w.prompts.length === 3, '2) el "sí" primero lo lee la IA (agente, 26 dic 2026); aquí está caída y responde el respaldo');
        const citaAna = store.listAppointments(BK, { phone: ana.split('@')[0] })[0];
        check(citaAna && citaAna.startsAt === '2026-12-22T08:00:00' && citaAna.durationMinutes === 45 && citaAna.professionalId === 'general' && citaAna.consentAt, '2) la cita queda guardada con duración, profesional y fecha de autorización');
        check(w.toPatient().some((t) => /Quedó su cita de \*Limpieza dental \(profilaxis\)\* el \*martes 22 dic\* a las \*8:00 a\. m\.\* con Dra\. Laura/.test(t)), '2) la confirmación la escribe el programa con lo guardado');
        check(w.owner.some((t) => /Nueva cita/.test(t) && /Ana Pérez/.test(t)), '2) al consultorio le llega la nueva cita');
        check(w.toPatient().some((t) => /Así le llega este aviso al consultorio/.test(t) && !/wa\.me/.test(t)), '2) en la demo, quien prueba ve el aviso del consultorio (sin el enlace)');

        // 3. Dos citas del mismo profesional no se cruzan; con otro profesional sí se puede a esa hora.
        w = world({ replies: [{ accion: 'agendar', servicio: 'Limpieza dental (profilaxis)', nombre: 'Luis', cita: { fecha: '2026-12-22', hora: '08:30' }, respuesta: 'Listo' }] });
        w.session.citasAgent.consentAt = NOW.toISOString();
        await w.say('limpieza mañana 8:30, soy Luis');
        check(/no tengo espacio/.test(w.last()) && /9:00 a\. m\./.test(w.last()), '3) misma profesional ocupada (8:00 a 8:45): no se cruza y ofrece otra hora');
        w = world({ replies: [{ accion: 'agendar', servicio: 'Valoración de ortodoncia', nombre: 'Luis', cita: { fecha: '2026-12-22', hora: '08:30' }, respuesta: 'Listo' }] });
        w.session.citasAgent.consentAt = NOW.toISOString();
        await w.say('valoración de ortodoncia mañana 8:30');
        check(/Valoración de ortodoncia/.test(w.last()) && /Dr\. Andrés/.test(w.last()), '3) con otro profesional esa hora sí está libre');

        // 4. Festivo y domingo: no se agenda, se dice por qué y se ofrecen otras horas.
        w = world({ replies: [{ accion: 'agendar', servicio: 'Valoración odontológica', nombre: 'Marta', cita: { fecha: '2026-12-25', hora: '09:00' } }] });
        w.session.citasAgent.consentAt = NOW.toISOString();
        await w.say('el 25 a las 9');
        check(/festivo \(Navidad\)/.test(w.last()) && /¿Cuál le sirve\?/.test(w.last()), '4) festivo: no hay atención y ofrece otras horas');
        w = world({ replies: [{ accion: 'agendar', servicio: 'Valoración odontológica', nombre: 'Marta', cita: { fecha: '2026-12-27', hora: '09:00' } }] });
        w.session.citasAgent.consentAt = NOW.toISOString();
        await w.say('el domingo a las 9');
        check(/no atendemos/.test(w.last()), '4) domingo: no atendemos');

        // 5. Fecha pasada: primero propone el próximo día con ese nombre; si insiste, pasa al consultorio.
        w = world({ replies: [
            { accion: 'agendar', servicio: 'Valoración odontológica', nombre: 'Pedro', cita: { fecha: '2026-12-15', hora: '10:00' } },
            { accion: 'agendar', servicio: 'Valoración odontológica', nombre: 'Pedro', cita: { fecha: '2026-12-15', hora: '10:00' } }
        ] });
        w.session.citasAgent.consentAt = NOW.toISOString();
        await w.say('el martes 15 a las 10');
        check(/ya pasó/.test(w.last()) && /este \*martes 22 dic\*/.test(w.last()), '5) fecha pasada: "creo que se refiere a este martes 22"');
        await w.say('no, el 15');
        check(w.session.phase === PHASE.WAITING_HUMAN && w.owner.some((t) => /Insiste/.test(t)), '5) si insiste en una fecha pasada, pasa al consultorio');

        // 6. Nada de medicamentos ni dosis: la respuesta se descarta y se pide otra.
        w = world({ replies: [
            { accion: 'responder', respuesta: 'Tómese un ibuprofeno de 400 mg y le pasa.' },
            { accion: 'responder', respuesta: 'Eso lo revisa el odontólogo en la cita 🙏 ¿Le busco el primer espacio?' }
        ] });
        await w.say('me duele un poquito la muela, qué me tomo?');
        check(w.prompts.length === 2 && /consejo médico/.test(w.prompts[1].content), '6) consejo médico: se descarta y se pide otra respuesta');
        check(!w.toPatient().some((t) => /ibuprofeno|mg/i.test(t)) && /odontólogo/.test(w.last()), '6) al paciente nunca le llega un medicamento ni una dosis');

        // 7. Urgencias: la prioritaria avisa y ofrece las primeras horas; la grave da la indicación y pasa al consultorio.
        w = world({ replies: [{ accion: 'responder', urgencia: 'prioritaria', respuesta: 'Lo siento mucho' }] });
        await w.say('se me partió un diente y me duele');
        check(w.owner.some((t) => /Urgencia \(dolor o diente roto\)/.test(t)) && /primeros espacios/.test(w.last()), '7) urgencia: avisa al consultorio y ofrece los primeros espacios');
        check(w.session.citasAgent.servicio === 'Urgencia (dolor o diente roto)' && w.session.phase !== PHASE.WAITING_HUMAN, '7) sigue la conversación para agendar la urgencia');
        w = world({ replies: [{ accion: 'responder', urgencia: 'grave', respuesta: '' }] });
        await w.say('tengo la cara muy hinchada y me cuesta tragar');
        check(/123/.test(w.last()) || w.toPatient().some((t) => /123/.test(t)), '7) urgencia grave: la indicación de urgencias de la ficha (línea 123)');
        check(w.session.phase === PHASE.WAITING_HUMAN && w.owner.some((t) => /URGENCIA GRAVE/.test(t)), '7) urgencia grave: pasa al consultorio de inmediato');

        // 8. Su propia cita, ver citas, reagendar y cancelar.
        w = world({ replies: [{ accion: 'agendar', cita: { fecha: '2026-12-23', hora: '10:00' } }] });
        bookDirect(w.jid, { fecha: '2026-12-23', hora: '10:00' });
        w.session.citasAgent.nombre = 'Carlos';
        await w.say('¿sí quedé para el miércoles a las 10?');
        check(/sigue en pie/.test(w.last()), '8) pregunta por su cita: se le confirma, no se agenda otra');
        w = world({ jid: w.jid, replies: [{ accion: 'ver_citas' }] });
        await w.say('qué citas tengo');
        check(/miércoles 23 dic 10:00 a\. m\./.test(w.last()), '8) ver citas');
        w = world({ jid: w.jid, replies: [{ accion: 'reagendar', cita: { fecha: '2026-12-23', hora: '14:00' } }] });
        w.session.citasAgent.nombre = 'Carlos';
        await w.say('la puedo pasar a las 2 de la tarde?');
        const movida = store.listAppointments(BK, { phone: w.jid.split('@')[0] }).find((a) => a.status === 'BOOKED');
        check(movida.startsAt === '2026-12-23T14:00:00' && /Moví su cita/.test(w.last()), '8) reagendar: la cita queda en la hora nueva');
        check(w.owner.some((t) => /Cita movida/.test(t)), '8) al consultorio le llega que se movió');
        w = world({ jid: w.jid, replies: [{ accion: 'cancelar' }] });
        w.session.citasAgent.nombre = 'Carlos';
        await w.say('mejor cancélela');
        check(store.getAppointment(BK, movida.id).status === 'CANCELLED' && /cancelé/.test(w.last()), '8) cancelar con tiempo: se cancela');
        w = world({ replies: [{ accion: 'cancelar' }] });
        const prontito = bookDirect(w.jid, { fecha: '2026-12-21', hora: '11:00', servicio: 'Valoración odontológica', nombre: 'Rosa' });
        await w.say('cancelo la de hoy');
        check(store.getAppointment(BK, prontito.id).status === 'BOOKED' && w.session.phase === PHASE.WAITING_HUMAN && /menos de 4 horas/.test(w.last()), '8) a menos de 4 horas no cancela solo: pasa al consultorio');

        // 9. IA caída: nunca sin respuesta, con la indicación de urgencias, y el consultorio se entera.
        w = world({ replies: [new Error('Timeout')] });
        await w.say('necesito una cita');
        check(/consultorio/.test(w.last()) && /123/.test(w.last()) && /no pudo responder/.test(w.owner[0]), '9) IA caída: respuesta segura y aviso al consultorio');

        // 10. Pide una persona: no gasta IA y pasa al consultorio.
        w = world({ replies: [] });
        await w.say('quiero hablar con una persona');
        check(w.session.phase === PHASE.WAITING_HUMAN && w.prompts.length === 0, '10) pide una persona: pasa sin preguntarle a la IA');
        check(await w.say('hola?') === false, '10) mientras lo atiende el consultorio, el agente no se mete');

        // 11. No sabe: anota la pregunta y avisa; la segunda vez seguida pasa al consultorio.
        w = world({ replies: [
            { accion: 'no_sabe', respuesta: 'Déjeme confirmarlo con el consultorio y ya le cuento 🙏', pregunta_sin_respuesta: '¿tienen parqueadero?' },
            { accion: 'no_sabe', respuesta: 'Déjeme confirmarlo 🙏', pregunta_sin_respuesta: '¿hacen implantes?' }
        ] });
        await w.say('tienen parqueadero?');
        check(w.unanswered[0] === '¿tienen parqueadero?' && w.owner.some((t) => /no sé responder/.test(t)), '11) pregunta fuera de la ficha: la anota y avisa');
        await w.say('y hacen implantes?');
        check(w.session.phase === PHASE.WAITING_HUMAN, '11) segunda vez sin resolver: pasa al consultorio');

        // 12. Autorización negada: no se guarda nada y lo agenda el consultorio.
        w = world({ replies: [{ accion: 'agendar', servicio: 'Valoración odontológica', nombre: 'Sofía', cita: { fecha: '2026-12-22', hora: '15:00' } }] });
        await w.say('valoración mañana a las 3, soy Sofía');
        await w.say('no');
        check(store.listAppointments(BK, { phone: w.jid.split('@')[0] }).length === 0 && w.session.phase === PHASE.WAITING_HUMAN, '12) sin autorización no se guarda la cita y pasa al consultorio');

        // 13. Niño: el nombre es el del paciente y queda la nota del acudiente.
        w = world({ replies: [{ accion: 'agendar', servicio: 'Valoración odontológica', nombre: 'Tomás', paciente_menor: true, acudiente: 'Lucía', cita: { fecha: '2026-12-22', hora: '16:00' } }] });
        w.session.citasAgent.consentAt = NOW.toISOString();
        await w.say('una valoración para mi hijo Tomás mañana a las 4, soy Lucía');
        const tomas = store.listAppointments(BK, { phone: w.jid.split('@')[0] })[0];
        check(tomas && tomas.customerName === 'Tomás' && /acudiente: Lucía/.test(tomas.notes), '13) cita de un niño a su nombre, con la nota del acudiente');

        // 14. Recordatorio del día antes y la respuesta del paciente.
        eventos._reset();
        const mandados = [];
        const enviados = await reporte.sendReminders({ store, businessKey: BK, card: c, now: new Date(2026, 11, 21, 17, 45), events: eventos, send: async (to, text) => mandados.push({ to, text }) });
        const aAna = mandados.find((m) => m.to === ana);
        check(enviados >= 3 && aAna && /Ana/.test(aAna.text) && /mañana, \*martes 22 dic\* a las \*8:00 a\. m\.\*/.test(aAna.text) && /sí\* o \*no/.test(aAna.text), '14) recordatorio del día antes con la pregunta sí/no');
        const reenviados = await reporte.sendReminders({ store, businessKey: BK, card: c, now: new Date(2026, 11, 21, 18, 0), events: eventos, send: async () => {} });
        check(reenviados === 0, '14) una cita no se recuerda dos veces');
        check(reporte.canRemindToday(new Date(2026, 11, 27, 18, 0)) === false && reporte.canRemindToday(new Date(2026, 11, 25, 18, 0)) === false, '14) domingos y festivos no salen recordatorios');
        w = world({ jid: ana, replies: [] });
        w.session.citasAgent.nombre = 'Ana Pérez';
        await w.say('Sí');
        check(store.getAppointment(BK, citaAna.id).confirmedAt && /Lo esperamos/.test(w.last()) && w.prompts.length === 1, '14) responde "sí": primero lo lee la IA; aquí está caída y el respaldo la confirma');
        const tomasJid = `${tomas.phone}@c.us`;
        w = world({ jid: tomasJid, replies: [] });
        await w.say('no');
        check(/Gracias por avisar/.test(w.last()) && w.owner.some((t) => /No viene/.test(t)), '14) responde "no": avisa al consultorio y le ofrece moverla');

        // 15. Reporte del día para el dueño.
        const texto = reporte.buildDailyReport({ store, businessKey: BK, card: c, events: eventos, now: new Date(2026, 11, 21, 19, 45) });
        check(/Reporte del día/.test(texto) && /Mañana \(martes 22 dic\)/.test(texto) && /8:00 a\. m\. Ana — Limpieza/.test(texto) && /✅/.test(texto), '15) reporte: quién viene mañana y quién confirmó');
        check(/Avisaron que no vienen: Tomás/.test(texto), '15) reporte: quién avisó que no viene');
        const vacio = reporte.buildDailyReport({ store: { listAppointments: () => [] }, businessKey: 'otro-negocio', card: c, events: eventos, now: NOW });
        check(vacio === null, '15) sin movimiento ni citas mañana: no se le escribe al dueño');
        w = world({ replies: [] });
        await w.say('Reporte');
        check(/le llega al dueño cada noche/.test(w.last()) && w.prompts.length === 0, '15) en la demo, "reporte" muestra lo que recibe el dueño');

        // 15b. Demo: un dueño que pregunta cómo tenerlo es un posible cliente; a Johan le llega y la demo sigue.
        w = world({ replies: [{ accion: 'pasar_al_consultorio', motivo: 'otro', respuesta: 'Con gusto 🙌 Johan le escribe para contarle cómo quedaría en su consultorio.' }] });
        await w.say('soy odontóloga, cuánto me cuesta tener esto en mi consultorio?');
        check(w.owner.some((t) => /Posible cliente de la demo/.test(t)) && w.session.phase !== PHASE.WAITING_HUMAN && /Johan/.test(w.last()), '15b) demo: posible cliente avisado a Johan y la demo sigue');

        // 16. Borrar mis datos.
        w = world({ replies: [{ accion: 'borrar_datos', respuesta: 'Listo' }] });
        await w.say('borren mis datos por favor');
        check(w.forgotten.includes(w.jid) && w.owner.some((t) => /Pide borrar sus datos/.test(t)), '16) borrar mis datos: se olvida y el consultorio recibe la solicitud');

        // 17. Aislamiento: todo queda en la llave de este negocio.
        const raw = JSON.parse(fs.readFileSync(process.env.BOOKING_STORE_PATH, 'utf8'));
        check(Object.keys(raw).length === 1 && raw[BK].appointments.length >= 4, '17) las citas quedan solo en la llave de demo-odontologia');

        // 18. Registro de agentes: CITAS_AI_AGENT=1 prende este agente.
        process.env.CITAS_AI_AGENT = '1';
        const registry = require('./handlers/agent/agentRegistry');
        check(registry.active() === agent, '18) CITAS_AI_AGENT=1 enciende el agente de citas');
        delete process.env.CITAS_AI_AGENT;
        check(registry.active() === agent, '18) sin la variable, un negocio con "flow_module": "citas.flow.js" se prende solo (contenedor de Evolution)');
        process.env.CITAS_AI_AGENT = '0';
        check(registry.active() === null, '18) CITAS_AI_AGENT=0 lo apaga aunque su config sea de citas');
        delete process.env.CITAS_AI_AGENT;
        process.env.BUSINESS_KEY = 'pescaderia';
        check(registry.active() === null, '18) un negocio que no es de citas sigue como estaba');
        process.env.BUSINESS_KEY = BK;
        // 20. Lenguaje natural (26 dic 2026, lección 8c de Bri): "el martes" sin hora, "sí" y "900" contra lo ofrecido.
        w = world({ replies: [
            { accion: 'responder', servicio: 'Limpieza dental (profilaxis)', cita: { fecha: '2026-12-22', hora: '' }, respuesta: '¡Claro!' },
            { accion: 'agendar', cita: { fecha: '2026-12-22', hora: '' }, respuesta: '' },
            { accion: 'responder', respuesta: '' }, { accion: 'responder', respuesta: '' }, // la IA falla dos veces con "900"
            { accion: 'responder', nombre: 'Rosa Díaz', respuesta: 'Gracias' }
        ] });
        await w.say('una limpieza el martes');
        const horasMartes = A.freeHours({ store, businessKey: BK, card: c, service: A.findService(c, 'limpieza'), iso: '2026-12-22', now: NOW });
        check(/El \*martes 22 dic\* tengo libre para \*Limpieza dental \(profilaxis\)\* a las/.test(w.last()) && /¿Cuál le sirve\?$/.test(w.last()), '20) día sin hora: el programa muestra las horas libres reales de ese día');
        check(w.session.citasAgent.oferta && w.session.citasAgent.oferta.dias[0].fecha === '2026-12-22', '20) lo ofrecido queda guardado');
        await w.say('sí');
        check(/OFERTA PENDIENTE/.test(w.prompts[1].content) && /^¿A qué hora le aparto el \*martes 22 dic\*\?/.test(w.last()), '20) con "sí" la IA ve la oferta y, sin hora elegida, se le pregunta cuál');
        if (horasMartes.includes('09:00')) {
            await w.say('900');
            check(/SU MENSAJE PARECE UNA HORA DE LA OFERTA/.test(w.prompts[2].content) && w.prompts[2].content.includes('09:00'), '20) "900" se lee como 9:00 a. m. de la oferta');
            check(!/no le entend/i.test(w.last()) && /nombre/.test(w.last()), '20) aunque la IA falle, sigue con la cita de las 9:00 (pide el nombre) en vez de "no le entendí"');
        }
        // 21. Agente (26 dic 2026, regla 16c): las preguntas pendientes las entiende la IA y puede consultar la agenda.
        const formas = ['sip, ahí estaré', 'de una', 'claro que sí, allá nos vemos', '👍 listo'];
        let k = 0;
        for (const forma of formas) {
            const jid = `5730099911${String(++k).padStart(2, '0')}@c.us`;
            const cita = bookDirect(jid, { fecha: '2026-12-23', hora: ['08:00', '10:00', '14:00', '16:00'][k - 1], nombre: `Prueba ${k}` });
            store.markDayBeforeReminded(BK, cita.id);
            w = world({ jid, replies: [{ accion: 'responder', respuesta: '', si_no: 'si' }] });
            await w.say(forma);
            check(store.getAppointment(BK, cita.id).confirmedAt && w.prompts.length === 1 && /PREGUNTA PENDIENTE: le recordamos su cita/.test(w.prompts[0].content), `21) "${forma}": la IA lo entiende con la pregunta pendiente y queda confirmada`);
        }
        const lejos = '2027-01-12'; // martes, fuera de la lista corta de horas que ve la IA
        w = world({ replies: [
            { accion: 'consultar', respuesta: '', consulta: { herramienta: 'ver_horas', fecha: lejos, servicio: 'Limpieza dental (profilaxis)' } },
            { accion: 'agendar', servicio: 'Limpieza dental (profilaxis)', cita: { fecha: lejos, hora: '09:00' }, respuesta: '' }
        ] });
        await w.say('tienen espacio para limpieza el 12 de enero a las 9 de la mañana?');
        check(/RESULTADO DE TU CONSULTA/.test(w.prompts[1].content) && w.prompts[1].content.includes(`ver_horas ${lejos}`) && w.prompts[1].content.includes('09:00'), '21) la IA consulta las horas reales de un día lejano antes de responder');
        check(/nombre/.test(w.last()), '21) con el dato sigue a agendar (pide el nombre)');
        check(/0b\. PRIMERO REVISA, DESPUÉS ACTÚA/.test(w.prompts[0].system) && /ERES UN AGENTE/.test(w.prompts[0].system), '21) el prompt: agente y primero revisar');
    } catch (e) {
        console.error(e);
        failures++;
    } finally {
        agent._setDeps(null);
        fs.rmSync(TMP, { recursive: true, force: true });
    }
    console.log(failures ? `\n${failures} prueba(s) fallaron.` : '\nTodas las pruebas pasaron.');
    process.exit(failures ? 1 : 0);
})();
