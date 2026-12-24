'use strict';

/**
 * @fileoverview ASISTENTE DE BRI (la dueña de Bri Pilates), 20 dic 2026. Pedido de Johan: "la idea es que ella tenga
 * su propio agente y que esos cambios no me los valide a mí... que de una vez vaya, que ella pueda hacer esos cambios".
 *
 * EN FÁCIL: Bri le escribe al bot desde su número, como le escribiría a una secretaria:
 *   - "Agéndale a Andrea todas las clases de este mes los lunes y miércoles a las 6 de la tarde"
 *   - "Quítale a Andrea las clases de la semana que viene"
 *   - "De ahora en adelante las clases van a ser de lunes a sábado en los mismos horarios"
 *   - "¿Cómo está el horario?"
 *   - "Apágalo media hora en el número de Andrea" / "En el número de Carlos apaga el bot indefinidamente" / "Préndelo
 *     otra vez con Andrea" (el bot deja de contestarle a esa persona; Bri le escribe a mano)
 * La IA entiende el pedido y lo devuelve como una orden ordenada (JSON). El programa revisa esa orden contra la agenda
 * real y la aplica con las MISMAS funciones del panel y del bot (cupos, Google Calendar, lista de quién viene). A Bri
 * le contesta con lo que de verdad quedó guardado. Si algo no está claro (dos Andreas, una hora rara), le pregunta a
 * ella, no a Johan.
 *
 * TÉRMINOS: "intérprete" = la IA que convierte el texto en una orden; "esquema" = la forma fija de esa orden (acción,
 * clienta, días, hora, fechas); "validación" = el programa revisa la orden antes de tocar la base. Igual que con las
 * clientas: la IA habla, el programa firma. Ninguna clase ni horario cambia solo porque la IA lo dijo.
 *
 * Quién cuenta como Bri: los números de "negocio" de Lion Platform o, si no hay, business_admin_jids del config de
 * pilates_clientas. Cualquier otro número sigue como clienta (esto ni se mira para ellas: el handler solo llama aquí
 * con administradores). Nada de los otros roles (sistema, pedidos) ni ADMIN_JID: si no hay números de Bri, se apaga.
 *
 * Encendido: solo en BUSINESS_KEY=pilates_clientas. Se apaga con PILATES_OWNER_AGENT=0 o con el interruptor de IA de
 * Lion Platform en apagado. Antes de esto, los mensajes de Bri al bot no se contestaban (regla "admins aparte"), así
 * que no cambia nada de lo que ven las clientas.
 * Pruebas: test_bri_asistente_duena.js (IA simulada, base temporal).
 */

const { logger } = require('../../utils/logger');
const festivos = require('../../services/pilatesFestivos');
const diasCerrados = require('../../services/diasCerrados');
const renewal = require('../../services/renewalPolicy');

const ACCIONES = new Set(['agendar_fijas', 'mover_clase', 'cancelar_clases', 'cambiar_horario', 'ver_horario', 'apagar_bot_chat', 'prender_bot_chat', 'abrir_festivo', 'cerrar_festivo', 'cerrar_dia', 'abrir_dia', 'ensenar_renovacion', 'renovar_paquete', 'preguntar', 'no_es_un_cambio']);
const MAX_MINUTOS_APAGADO = 30 * 24 * 60; // con tiempo, hasta 30 días; más que eso es "indefinidamente"
const DOW = { domingo: 0, lunes: 1, martes: 2, miercoles: 3, jueves: 4, viernes: 5, sabado: 6 };
const DAY_LABEL = { domingo: 'Domingo', lunes: 'Lunes', martes: 'Martes', miercoles: 'Miércoles', jueves: 'Jueves', viernes: 'Viernes', sabado: 'Sábado' };
const DOW_SHORT = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const DOW_NAME = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const MAX_DIAS_RANGO = 62;      // un pedido no agenda más de ~2 meses de una vez
const PENDIENTE_MS = 2 * 60 * 60 * 1000; // una pregunta a Bri sin responder vence a las 2 horas
// "ok", "gracias", "listo"... respuestas a los avisos del bot: no son pedidos y no gastan IA.
const ACUSE = /^(?:(?:ok+|okey|okay|vale|listo|gracias|muchas|mil|perfecto|super|súper|dale|bueno|bien|genial|👍|🙏|🙌|❤️|✅)[\s.,!]*)+$/iu;

// --- Dependencias (reemplazables en las pruebas) ------------------------------------------------------------------------

function realDeps() {
    const flow = () => require('./pilates_clientas.flow')._internal;
    return {
        say: (...a) => require('../../services/bot_core').say(...a),
        model: (...a) => require('./pilates.agent').callModel(...a),
        store: require('../../services/pilatesStore'),
        rosterRows: () => require('../../services/pilatesRoster').getRosterRows(),
        roster: require('../../services/pilatesRoster'),
        flow,
        agendarFijas: (...a) => require('../../scripts/agendar_fijas').agendar(...a),
        ownerJids: () => {
            const fromPanel = require('../../services/settingsStore').numbersFor('business');
            if (fromPanel && fromPanel.length) return fromPanel;
            const env = require('../../config/env.loader');
            return (env.admin && env.admin.business_admin_jids) || [];
        },
        aiEnabled: () => require('../../services/settingsStore').aiEnabled(),
        audit: (entry) => require('../../services/auditLog').record(entry),
        muted: require('../../services/mutedStore'),
        history: (jid) => require('../../lion-chat-readonly').getRecentMessages(jid),
        now: () => new Date()
    };
}

let deps = null;
function getDeps() { return deps || (deps = realDeps()); }
/** Solo para pruebas: IA simulada, envío falso, reloj fijo. */
function _setDeps(over) { deps = over ? { ...realDeps(), ...over } : null; }

// --- Quién es Bri -----------------------------------------------------------------------------------------------------

const digits = (jid) => String(jid || '').split('@')[0].replace(/\D/g, '');

/** true si el asistente está encendido en este proceso. */
function isEnabled() {
    if (process.env.BUSINESS_KEY !== 'pilates_clientas') return false;
    if (process.env.PILATES_OWNER_AGENT === '0') return false;
    try { if (getDeps().aiEnabled() === false) return false; } catch (_) { /* sin panel: manda el .env */ }
    return true;
}

/** true si el número es de Bri (comparación por dígitos, como isAdmin). */
function isOwner(jid) {
    const d = digits(jid);
    if (!d) return false;
    let list = [];
    try { list = getDeps().ownerJids() || []; } catch (_) { list = []; }
    return list.some((j) => digits(j) === d);
}

// --- Fechas -------------------------------------------------------------------------------------------------------------

const norm = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

function isoDate(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function addDays(iso, n) {
    const d = new Date(`${iso}T12:00:00`);
    d.setDate(d.getDate() + n);
    return isoDate(d);
}
function dateLabel(iso) {
    const d = new Date(`${iso}T12:00:00`);
    return `${DOW_SHORT[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}
function timeLabel(start) {
    const [hh, mm] = String(start).split(':').map(Number);
    return `${(hh % 12) || 12}:${String(mm || 0).padStart(2, '0')} ${hh < 12 ? 'a. m.' : 'p. m.'}`;
}
const validIso = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(new Date(`${s}T12:00:00`).getTime());

/** "6", "6:00", "18", "6 pm" -> "HH:MM" (24 h) o null. La IA ya debe mandar HH:MM; esto solo lo normaliza. */
function normHour(h) {
    const m = String(h || '').trim().toLowerCase().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.\s*m\.|p\.\s*m\.)?$/);
    if (!m) return null;
    let hh = Number(m[1]);
    const mm = Number(m[2] || 0);
    if (m[3] && m[3][0] === 'p' && hh < 12) hh += 12;
    if (m[3] && m[3][0] === 'a' && hh === 12) hh = 0;
    if (hh > 23 || mm > 59) return null;
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}
function plusOneHour(start) {
    const [h, m] = start.split(':').map(Number);
    return `${String((h + 1) % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
function dayKeys(list) {
    const out = [];
    for (const d of [].concat(list || [])) {
        const k = norm(d).replace(/[^a-z]/g, '');
        if (DOW[k] !== undefined && !out.includes(k)) out.push(k);
    }
    return out.sort((a, b) => ((DOW[a] + 6) % 7) - ((DOW[b] + 6) % 7)); // lunes primero
}
/** ["lunes","martes",...,"sabado"] -> "lunes a sábado"; ["lunes","miercoles"] -> "lunes y miércoles". */
function daysText(keys) {
    const names = keys.map((k) => DOW_NAME[DOW[k]]);
    if (!names.length) return '';
    const dows = keys.map((k) => (DOW[k] + 6) % 7);
    const consecutive = dows.every((v, i) => i === 0 || v === dows[i - 1] + 1);
    if (names.length >= 3 && consecutive) return `${names[0]} a ${names[names.length - 1]}`;
    return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
}

// --- Horario actual -----------------------------------------------------------------------------------------------------

function currentSchedule(d) {
    const days = (d.store.getScheduleDays() || []).map((x) => x.day_key).filter((k) => DOW[k] !== undefined);
    const slots = (d.store.getScheduleSlots() || []).map((s) => ({
        inicio: s.start_time, fin: s.end_time, cupo: s.capacity,
        dias: s.dows ? dayKeys(String(s.dows).split(',').filter(Boolean).map((n) => Object.keys(DOW).find((k) => DOW[k] === Number(n)))) : []
    }));
    return { dias: dayKeys(days), horas: slots };
}

function describeSchedule(sch) {
    const lines = [`Días de clase: ${daysText(sch.dias) || '(ninguno)'}`];
    for (const h of sch.horas) {
        const dias = h.dias.length ? h.dias.filter((k) => sch.dias.includes(k)) : sch.dias;
        lines.push(`- ${timeLabel(h.inicio)} (${h.cupo} cupos): ${daysText(dias) || 'ningún día de clase'}`);
    }
    return lines.join('\n');
}

// --- IA -----------------------------------------------------------------------------------------------------------------

function buildPrompt() {
    return [
        'Eres la asistente interna de Bri, la dueña de "Bri Pilates". Bri te escribe para cambiar la agenda del estudio.',
        'Tu trabajo es ENTENDER su pedido y devolverlo como UNA orden en JSON. Tú no escribes en la base; el programa',
        'aplica la orden y le confirma a Bri lo que quedó. No inventes clientas, días ni horas que ella no dijo.',
        '',
        'Responde SOLO un JSON con esta forma (campos que no apliquen, omítelos):',
        '{"accion": "agendar_fijas|mover_clase|cancelar_clases|cambiar_horario|ver_horario|apagar_bot_chat|prender_bot_chat|abrir_festivo|cerrar_festivo|cerrar_dia|abrir_dia|ensenar_renovacion|renovar_paquete|preguntar|no_es_un_cambio",',
        ' "clienta": "nombre como lo dijo Bri", "dias": ["lunes", ...], "hora": "HH:MM (24 h)",',
        ' "desde": "YYYY-MM-DD", "hasta": "YYYY-MM-DD", "origen": {"fecha": "YYYY-MM-DD", "hora": "HH:MM"},',
        ' "horario": {"dias": [...], "horas": [{"inicio": "HH:MM", "fin": "HH:MM", "cupo": 6, "dias": [...]}]},',
        ' "numero": "teléfono si Bri lo da", "minutos": 30, "fecha": "YYYY-MM-DD", "clases": 12, "texto": "lo que Bri dijo",',
        ' "fechas": ["YYYY-MM-DD", ...], "motivo": "por qué cierra, si Bri lo dice", "jornada": "manana|tarde (solo con cerrar_dia, la parte del día que NO abre)",',
        ' "cierres": [{"fecha": "YYYY-MM-DD", "jornada": "manana|tarde"}], "pregunta": "pregunta corta para Bri"}',
        '',
        'Acciones:',
        '- agendar_fijas: agendarle a UNA clienta la misma clase cada semana (días + hora) entre dos fechas. "Todo este',
        '  mes" = desde hoy hasta el último día del mes. "La próxima semana" = de lunes a domingo de la semana que viene.',
        '  Si Bri no dice los días, usa los días de clase del horario actual.',
        '- mover_clase: cambiarle a UNA clienta UNA clase que ya tiene a otro día u hora ("pásale a Martha la clase de',
        '  mañana a las 8 a. m.", "muévele a Ana la del jueves para el viernes a las 6"). "fecha" y "hora" = la clase NUEVA.',
        '  "origen" = la clase que tenía (fecha y hora si Bri las dijo; si no, omítelo y se toma su próxima clase).',
        '  Si la clienta ya tiene clase y Bri pide otra hora para ese día, es mover_clase, NO agendar_fijas.',
        '- cancelar_clases: quitarle a una clienta sus clases entre dos fechas (dias y hora solo si Bri los dijo).',
        '- cambiar_horario: cambia los días de clase o las horas. Devuelve en "horario" el horario COMPLETO como debe',
        '  quedar: copia lo que no cambia del horario actual y aplica solo lo que Bri pidió. "En los mismos horarios" =',
        '  las mismas horas de hoy, también en los días nuevos. "dias" de una hora = en qué días vale esa hora.',
        '- ver_horario: Bri pregunta cómo está el horario.',
        '- apagar_bot_chat: que el bot deje de contestarle a UNA persona (clienta o no). Usa "clienta" con el nombre o',
        '  "numero" con el teléfono si Bri lo da, y "minutos" si dice por cuánto (media hora = 30, dos horas = 120,',
        '  hasta mañana = minutos hasta las 6 a. m.). Si dice "indefinidamente" o no dice tiempo, omite "minutos".',
        '- prender_bot_chat: que el bot vuelva a contestarle a esa persona (clienta o numero).',
        '- abrir_festivo: Bri sí va a dar clase un festivo ("el 25 sí abro"). "fecha" = ese festivo (mira PRÓXIMOS FESTIVOS).',
        '  El bot vuelve a ofrecer ese día con el horario normal.',
        '- cerrar_festivo: Bri ya no va a dar clase ese festivo que había abierto. "fecha" = ese festivo.',
        '- cerrar_dia: Bri NO abre uno o varios días, ni por aforo (fiestas, vacaciones, un viaje): "el 24 y el 31 no abro",',
        '  "cierro del 24 al 1", "el 25 no doy clase ni aunque se llene". "fechas" = TODOS esos días (un rango va día por día).',
        '  "motivo" solo si Bri lo dice. Vale para festivos y días normales. Si Bri solo dice que un festivo que había abierto',
        '  ya no lo abre (vuelve al aforo), es cerrar_festivo.',
        '  MEDIA JORNADA: si Bri da clase solo una parte del día ("el 24 solo en la mañana", "el 25 solo en la noche"), es',
        '  cerrar_dia con la parte que NO abre: "jornada" = "tarde" (de las 12 en adelante; "noche" también es tarde) o',
        '  "manana". Si cada día cierra una parte distinta, usa "cierres": [{"fecha", "jornada"}, ...] con todos.',
        '  La parte que abre queda con el horario normal, aunque sea festivo.',
        '- abrir_dia: Bri vuelve a abrir un día que había cerrado (mira DÍAS CERRADOS): "al final el 31 sí abro". "fechas" = esos días.',
        '- ensenar_renovacion: Bri te cuenta cómo renueva un paquete (valor, cómo pagan, si pagan antes, qué decirle a la',
        '  clienta), por ejemplo respondiendo a lo que le preguntaste (mira CÓMO RENUEVAS). En "texto" pon lo que hay que decirle',
        '  a la clienta, en segunda persona y con las MISMAS cifras y datos que dio Bri, sin inventar nada.',
        '- renovar_paquete: Bri confirma que una clienta pagó y le renueva el paquete ("Ana pagó, renuévale 12 clases").',
        '  "clienta" (o "numero") y "clases" si Bri dice cuántas (si no, el mismo número de su paquete).',
        '- preguntar: falta algo que solo Bri sabe (qué clienta, qué hora, qué días). Pregunta UNA cosa, corta.',
        '- no_es_un_cambio: saludos, agradecimientos o charla que no pide ningún cambio.',
        'Días siempre en minúscula y sin tilde: lunes, martes, miercoles, jueves, viernes, sabado, domingo.',
        'Horas en 24 h: 6 de la mañana = "06:00", 6 de la tarde = "18:00". Si Bri dice solo "a las 6" y en el horario',
        'hay clase a las 6 a. m. y a las 6 p. m., pregunta cuál.'
    ].join('\n');
}

function buildUserContent({ today, sch, clientas, pendiente, history, text }) {
    const d = new Date(`${today}T12:00:00`);
    const parts = [
        `Hoy es ${DOW_NAME[d.getDay()]} ${today}.`,
        '',
        'Horario actual del estudio:',
        describeSchedule(sch),
        '',
        `Clientas cargadas: ${clientas.length ? clientas.slice(0, 80).join(', ') : '(ninguna)'}`,
        '',
        `PRÓXIMOS FESTIVOS: ${describeHolidays(today)}`,
        `DÍAS CERRADOS (Bri no abre, ni por aforo): ${describeClosedDays(today)}`,
        '',
        `CÓMO RENUEVAS UN PAQUETE: ${renewal.text() ? `"${renewal.text()}"` : renewal.wasAsked()
            ? `aún no me lo has enseñado; te pregunté: ${renewal.TEACH_QUESTIONS.join(' ')} Si su mensaje responde eso, es ensenar_renovacion.`
            : 'aún no me lo has enseñado.'}`
    ];
    if (history && history.length) parts.push('', 'Últimos mensajes con Bri:', ...history.slice(-6).map((m) => `${m.fromMe ? 'Asistente' : 'Bri'}: ${String(m.text || '').slice(0, 200)}`));
    if (pendiente) parts.push('', `Antes le preguntaste a Bri: "${pendiente.pregunta}" sobre su pedido: "${pendiente.pedido}". Si su mensaje responde eso, junta las dos cosas en una sola orden.`);
    parts.push('', `Mensaje de Bri: ${text}`);
    return parts.join('\n');
}

/** Festivos de los próximos 60 días: si Bri los abrió y quién los ha pedido (20 dic 2026). */
function describeHolidays(today) {
    const out = [];
    for (let i = 0; i <= 60; i++) {
        const f = addDays(today, i);
        const n = festivos.holidayName(f);
        if (!n) continue;
        const pid = festivos.requesters(f);
        out.push(`${dateLabel(f)} = ${f} (${n}, ${festivos.isOpened(f) ? 'ABIERTO por Bri' : 'cerrado'}${pid.length ? `, lo pidieron: ${pid.join(', ')}` : ''})`);
    }
    return out.length ? out.join(' · ') : '(ninguno en los próximos 60 días)';
}

/** Días que Bri cierra del todo en los próximos 60 días (23 dic 2026). */
function describeClosedDays(today) {
    const dias = festivos.upcomingClosedDays(today, 60);
    return dias.length ? dias.map((x) => `${dateLabel(x.fecha)} = ${x.fecha} (${x.motivo}${x.jornada ? `; solo cierra ${x.jornada === 'manana' ? 'la mañana' : 'la tarde'}` : ''})`).join(' · ') : '(ninguno)';
}

function parse(raw) {
    const s = String(raw || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try {
        const out = JSON.parse(s.slice(a, b + 1));
        return out && ACCIONES.has(out.accion) ? out : null;
    } catch (_) { return null; }
}

// --- Clientas -----------------------------------------------------------------------------------------------------------

/**
 * Busca la clienta por nombre: completo exacto, o todas las palabras que dijo Bri al principio de palabras del nombre.
 * Devuelve { row } | { varias: [nombres] } | { ninguna: true }. Si no está en el roster, se busca en las reservas.
 */
async function resolveClienta(d, nombre) {
    const want = norm(nombre).split(/\s+/).filter(Boolean);
    if (!want.length) return { ninguna: true };
    const rows = (await d.rosterRows()) || [];
    const matches = (list) => {
        const exact = list.filter((r) => norm(r.nombre) === want.join(' '));
        if (exact.length) return exact;
        return list.filter((r) => {
            const words = norm(r.nombre).split(/\s+/);
            return want.every((w) => words.some((x) => x.startsWith(w)));
        });
    };
    let found = matches(rows);
    if (!found.length) {
        // No está en la lista de clientas (por ejemplo, vino de cortesía): se busca entre quienes ya reservaron.
        const seen = new Set();
        const fromBookings = (d.store.getAllBookings({ limit: 1000 }) || [])
            .filter((b) => b.name && !seen.has(b.jid) && seen.add(b.jid))
            .map((b) => ({ nombre: b.name, telefono: b.phone || '', jid: b.jid }));
        found = matches(fromBookings);
    }
    const byPerson = new Map();
    for (const r of found) byPerson.set(r.jid || digits(r.telefono) || norm(r.nombre), r);
    const uniq = [...byPerson.values()];
    if (uniq.length === 1) return { row: uniq[0] };
    if (uniq.length > 1) return { varias: uniq.map((r) => String(r.nombre).trim()) };
    return { ninguna: true };
}

function jidOf(d, row) {
    if (row.telefono) return d.roster.phoneToJid(row.telefono);
    return d.roster.rowJid ? d.roster.rowJid(row) : row.jid;
}

// --- Validar el rango de fechas -----------------------------------------------------------------------------------------

function rango(v, today) {
    let desde = validIso(v.desde) ? v.desde : today;
    if (desde < today) desde = today;
    const hasta = validIso(v.hasta) ? v.hasta : null;
    if (!hasta) return { error: '¿Hasta qué fecha? Por ejemplo, hasta fin de mes.' };
    if (hasta < desde) return { error: 'Las fechas quedaron al revés. ¿Desde y hasta cuándo?' };
    const days = Math.round((new Date(`${hasta}T12:00:00`) - new Date(`${desde}T12:00:00`)) / 86400000);
    if (days > MAX_DIAS_RANGO) return { error: `Puedo hacerlo hasta por dos meses de una vez. ¿Lo hago hasta el ${dateLabel(addDays(desde, MAX_DIAS_RANGO))}?` };
    return { desde, hasta };
}

// --- Acciones -----------------------------------------------------------------------------------------------------------

async function preguntar(T, pregunta) {
    T.session.duenaPendiente = { pregunta, pedido: T.pedido, at: T.d.now().getTime() };
    await T.d.say(T.sock, T.jid, pregunta, T.ctx);
    return true;
}

async function clientaOPreguntar(T, v) {
    if (!v.clienta) return { preguntado: await preguntar(T, '¿A qué clienta?') };
    const r = await resolveClienta(T.d, v.clienta);
    if (r.varias) return { preguntado: await preguntar(T, `Tengo ${r.varias.length} con ese nombre: ${r.varias.slice(0, 5).join(', ')}. ¿A cuál?`) };
    if (r.ninguna) {
        await T.d.say(T.sock, T.jid, `No encontré a "${v.clienta}" entre tus clientas ni en las reservas. Cárgala en el panel con su número y me vuelves a escribir.`, T.ctx);
        return { listo: true };
    }
    return { row: r.row };
}

async function accionAgendarFijas(T, v) {
    const c = await clientaOPreguntar(T, v);
    if (!c.row) return true;
    const hora = normHour(v.hora);
    if (!hora) return preguntar(T, `¿A qué hora le agendo las clases a ${String(c.row.nombre).trim()}?`);
    const sch = currentSchedule(T.d);
    const dias = dayKeys(v.dias).length ? dayKeys(v.dias) : sch.dias;
    if (!dias.length) return preguntar(T, '¿Qué días?');
    const r = rango(v, T.today);
    if (r.error) return preguntar(T, r.error);
    // Si hoy ya pasó la hora, se empieza mañana (una clase en el pasado no sirve).
    let desde = r.desde;
    if (desde === T.today && new Date(`${T.today}T${hora}:00`) <= T.d.now()) desde = addDays(T.today, 1);
    if (desde > r.hasta) {
        await T.d.say(T.sock, T.jid, 'En esas fechas ya no queda ninguna clase por delante.', T.ctx);
        return true;
    }

    try { T.d.flow().refreshScheduleFromStore(); } catch (_) { /* sin base: horarios por defecto */ }
    const nombre = String(c.row.nombre).trim();
    const res = await T.d.agendarFijas({ desde, hasta: r.hasta, saltar: [], clientas: [{ nombre, row: c.row, dias, hora }] },
        { flow: T.d.flow(), store: T.d.store, roster: T.d.roster });
    const nuevas = res.filter((x) => x.estado === 'agendada');
    const ya = res.filter((x) => x.estado === 'ya tenía clase ese día');
    const fallo = res.filter((x) => x.fecha && x.estado !== 'agendada' && x.estado !== 'ya tenía clase ese día');

    const lines = [];
    if (nuevas.length) lines.push(`Listo ✅ Le agendé a ${nombre} ${nuevas.length} ${nuevas.length === 1 ? 'clase' : 'clases'} a las ${timeLabel(hora)}: ${nuevas.map((x) => dateLabel(x.fecha)).join(', ')}.`);
    else lines.push(`No le agendé clases nuevas a ${nombre}.`);
    if (ya.length) lines.push(`Ya tenía clase: ${ya.map((x) => dateLabel(x.fecha)).join(', ')}.`);
    if (fallo.length) lines.push(`No se pudo (clase llena o error): ${fallo.map((x) => dateLabel(x.fecha)).join(', ')}.`);
    const enHorario = sch.horas.some((h) => h.inicio === hora);
    if (nuevas.length && !enHorario) lines.push(`Las ${timeLabel(hora)} no está en el horario de clases, así que la creé solo para ella.`);
    await T.d.say(T.sock, T.jid, lines.join('\n'), T.ctx);

    try { T.d.store.recordEvent('duena_agendo', { jid: jidOf(T.d, c.row), name: nombre, detail: `${nuevas.length} clases ${daysText(dias)} ${hora} ${desde}..${r.hasta}` }); } catch (_) { /* solo registro */ }
    T.d.audit({ action: 'owner_schedule_client', actor: T.jid, role: 'owner', text: T.pedido, details: { clienta: nombre, dias, hora, desde, hasta: r.hasta, agendadas: nuevas.length, yaTenia: ya.length, fallidas: fallo.length } });
    return true;
}

/**
 * Mover UNA clase de una clienta (22 dic 2026, caso Martha). Bri pidió pasar la clase de las 6 p. m. a las 8 a. m.; el
 * asistente solo sabía AGENDAR, vio que ese día ya tenía clase ("ya tenía clase ese día") y no hizo nada: la clase
 * siguió a las 6 p. m. y el bot le mandó a Martha el recordatorio y el enlace de las 6.
 * En fácil: mover = soltar la silla vieja y tomar la nueva, en ese orden y sin que se pierda ninguna.
 * Técnico: busca la reserva de origen, reserva la nueva (si no se puede, no toca la vieja), cancela la vieja, libera su
 * cupo y le avisa a la clienta y a Bri.
 */
async function accionMoverClase(T, v) {
    const c = await clientaOPreguntar(T, v);
    if (!c.row) return true;
    const nombre = String(c.row.nombre).trim();
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(String(v.fecha || '')) ? v.fecha : null;
    const hora = normHour(v.hora);
    if (!fecha || !hora) return preguntar(T, `¿Para qué día y hora le paso la clase a ${nombre}?`);
    const nueva = new Date(`${fecha}T${hora}:00`);
    if (nueva <= T.d.now()) return preguntar(T, `Esa hora ya pasó. ¿Para cuándo le paso la clase a ${nombre}?`);

    const main = jidOf(T.d, c.row);
    let jids = [main, c.row.jid].filter(Boolean);
    try { jids = [...new Set(jids.concat(await T.d.roster.clientJids(main) || []))]; } catch (_) { /* con los que hay */ }
    const now = T.d.now();
    const hasta = addDays(T.today, 60);
    const seen = new Set();
    let futuras = [].concat(...jids.map((j) => T.d.store.getBookingsForJidBetween(j, T.today, hasta) || []))
        .filter((b) => !seen.has(b.id) && seen.add(b.id))
        .filter((b) => new Date(`${b.date_iso}T${b.start_time}:00`) > now)
        .sort((a, b) => `${a.date_iso}${a.start_time}`.localeCompare(`${b.date_iso}${b.start_time}`));
    const o = v.origen && typeof v.origen === 'object' ? v.origen : {};
    const oFecha = /^\d{4}-\d{2}-\d{2}$/.test(String(o.fecha || '')) ? o.fecha : null;
    const oHora = normHour(o.hora);
    if (oFecha) futuras = futuras.filter((b) => b.date_iso === oFecha);
    if (oHora) futuras = futuras.filter((b) => b.start_time === oHora);
    if (!oFecha && !oHora) {
        // Sin origen: la del mismo día de la nueva, si tiene; si no, su próxima clase.
        const delDia = futuras.filter((b) => b.date_iso === fecha);
        futuras = delDia.length ? delDia : futuras.slice(0, 1);
    }
    if (!futuras.length) {
        await T.d.say(T.sock, T.jid, `${nombre} no tiene una clase por delante que pueda mover${oFecha ? ` el ${dateLabel(oFecha)}` : ''}. Si quieres agendarle una nueva, dime "agéndale".`, T.ctx);
        return true;
    }
    if (futuras.length > 1) {
        return preguntar(T, `${nombre} tiene ${futuras.length} clases ese día: ${futuras.map((b) => timeLabel(b.start_time)).join(', ')}. ¿Cuál le muevo?`);
    }
    const vieja = futuras[0];
    if (vieja.date_iso === fecha && vieja.start_time === hora) {
        await T.d.say(T.sock, T.jid, `${nombre} ya tiene su clase el ${dateLabel(fecha)} a las ${timeLabel(hora)} ✅`, T.ctx);
        return true;
    }

    try { T.d.flow().refreshScheduleFromStore(); } catch (_) { /* sin base: horarios por defecto */ }
    const { slotPara } = require('../../scripts/agendar_fijas');
    const slot = slotPara(T.d.flow(), hora);
    const dayKey = Object.keys(DOW).find((k) => DOW[k] === new Date(`${fecha}T12:00:00`).getDay());
    // Primero la nueva: si no se puede, la vieja queda como estaba (nunca se queda sin clase).
    let r = null;
    try { r = await T.d.flow().commitBooking(main, nombre, c.row.telefono || '', dayKey, fecha, slot, !!vieja.is_cortesia); } catch (e) { r = { ok: false, reason: e.message }; }
    if (!r || !r.ok) {
        await T.d.say(T.sock, T.jid, `No pude pasar a ${nombre} al ${dateLabel(fecha)} a las ${timeLabel(hora)} (${(r && r.reason) === 'llena' ? 'esa clase está llena' : 'hubo un error'}). Su clase del ${dateLabel(vieja.date_iso)} a las ${timeLabel(vieja.start_time)} sigue igual.`, T.ctx);
        return true;
    }
    T.d.store.cancelBooking(vieja.id);
    try { await T.d.flow().releaseBooking(vieja); } catch (e) { logger.warn(`asistente Bri: liberar cupo ${vieja.id}: ${e.message}`); }

    const enHorario = currentSchedule(T.d).horas.some((h) => h.inicio === hora);
    let avisada = false;
    const primer = nombre.split(/\s+/)[0];
    try {
        await T.d.say(T.sock, main, `¡Hola ${primer}! 😊 Bri movió tu clase: ahora es el *${dateLabel(fecha)}* a las *${timeLabel(hora)}* ✅ El enlace te llega unos minutos antes.`, T.ctx);
        avisada = true;
    } catch (_) { /* best-effort */ }
    await T.d.say(T.sock, T.jid, [
        `Listo ✅ Pasé a ${nombre} del ${dateLabel(vieja.date_iso)} ${timeLabel(vieja.start_time)} al ${dateLabel(fecha)} ${timeLabel(hora)}`,
        enHorario ? '' : `Las ${timeLabel(hora)} no está en el horario de clases, así que la creé solo para ella.`,
        avisada ? 'Ya le avisé.' : 'No pude avisarle; escríbele tú, porfa.'
    ].filter(Boolean).join('\n'), T.ctx);
    try { T.d.store.recordEvent('duena_movio', { jid: main, name: nombre, detail: `${vieja.date_iso} ${vieja.start_time} -> ${fecha} ${hora}` }); } catch (_) { /* solo registro */ }
    T.d.audit({ action: 'owner_move_class', actor: T.jid, role: 'owner', text: T.pedido, details: { clienta: nombre, de: `${vieja.date_iso} ${vieja.start_time}`, a: `${fecha} ${hora}` } });
    return true;
}

async function accionCancelarClases(T, v) {
    const c = await clientaOPreguntar(T, v);
    if (!c.row) return true;
    const r = rango(v, T.today);
    if (r.error) return preguntar(T, r.error);
    const nombre = String(c.row.nombre).trim();
    const main = jidOf(T.d, c.row);
    let jids = [main, c.row.jid].filter(Boolean);
    try { jids = [...new Set(jids.concat(await T.d.roster.clientJids(main) || []))]; } catch (_) { /* con los que hay */ }
    const dias = dayKeys(v.dias);
    const hora = normHour(v.hora);
    const now = T.d.now();
    const seen = new Set();
    const bookings = [].concat(...jids.map((j) => T.d.store.getBookingsForJidBetween(j, r.desde, r.hasta) || []))
        .filter((b) => !seen.has(b.id) && seen.add(b.id))
        .filter((b) => new Date(`${b.date_iso}T${b.start_time}:00`) > now)
        .filter((b) => !dias.length || dias.includes(Object.keys(DOW).find((k) => DOW[k] === new Date(`${b.date_iso}T12:00:00`).getDay())))
        .filter((b) => !hora || b.start_time === hora);
    if (!bookings.length) {
        await T.d.say(T.sock, T.jid, `${nombre} no tiene clases por delante en esas fechas.`, T.ctx);
        return true;
    }
    const hechas = [];
    for (const b of bookings) {
        T.d.store.cancelBooking(b.id);
        try { await T.d.flow().releaseBooking(b); } catch (e) { logger.warn(`asistente Bri: liberar cupo ${b.id}: ${e.message}`); }
        hechas.push(`${dateLabel(b.date_iso)} ${timeLabel(b.start_time)}`);
    }
    await T.d.say(T.sock, T.jid, `Listo ✅ Le quité a ${nombre} ${hechas.length} ${hechas.length === 1 ? 'clase' : 'clases'}: ${hechas.join(', ')}. Esos cupos quedaron libres.`, T.ctx);
    try { T.d.store.recordEvent('duena_cancelo', { jid: main, name: nombre, detail: `${hechas.length} clases ${r.desde}..${r.hasta}` }); } catch (_) { /* solo registro */ }
    T.d.audit({ action: 'owner_cancel_client', actor: T.jid, role: 'owner', text: T.pedido, details: { clienta: nombre, desde: r.desde, hasta: r.hasta, canceladas: hechas.length } });
    return true;
}

/** Revisa el horario que mandó la IA. Devuelve { sch } limpio o { error } con la pregunta para Bri. */
function validarHorario(h, actual) {
    if (!h || typeof h !== 'object') return { error: '¿Qué quieres cambiar del horario?' };
    const dias = dayKeys(h.dias);
    if (!dias.length) return { error: 'Así quedaría sin ningún día de clase. ¿Qué días van a ser las clases?' };
    const horas = [];
    for (const x of [].concat(h.horas || [])) {
        const inicio = normHour(x && x.inicio);
        if (!inicio) continue;
        const fin = normHour(x.fin) && normHour(x.fin) > inicio ? normHour(x.fin) : plusOneHour(inicio);
        const antes = actual.horas.find((a) => a.inicio === inicio);
        const cupo = Number.isInteger(Number(x.cupo)) && Number(x.cupo) > 0 && Number(x.cupo) <= 50 ? Number(x.cupo) : (antes ? antes.cupo : 6);
        const dx = dayKeys(x.dias).filter((k) => dias.includes(k));
        if (!horas.some((y) => y.inicio === inicio)) horas.push({ inicio, fin, cupo, dias: dx.length === dias.length ? [] : dx });
    }
    if (!horas.length) return { error: 'Así quedaría sin ninguna hora de clase. ¿A qué horas van a ser?' };
    horas.sort((a, b) => a.inicio.localeCompare(b.inicio));
    return { sch: { dias, horas } };
}

async function accionCambiarHorario(T, v) {
    const actual = currentSchedule(T.d);
    const val = validarHorario(v.horario, actual);
    if (val.error) return preguntar(T, val.error);
    const nuevo = val.sch;

    const diasQuitados = actual.dias.filter((k) => !nuevo.dias.includes(k));
    const horasQuitadas = actual.horas.filter((a) => !nuevo.horas.some((n) => n.inicio === a.inicio));
    for (const k of nuevo.dias) if (!actual.dias.includes(k)) T.d.store.upsertScheduleDay(k, DAY_LABEL[k], DOW[k]);
    for (const k of diasQuitados) T.d.store.removeScheduleDay(k);
    for (const h of nuevo.horas) T.d.store.upsertScheduleSlot(h.inicio, h.fin, h.cupo, h.dias.map((k) => DOW[k]).join(','));
    for (const h of horasQuitadas) T.d.store.removeScheduleSlot(h.inicio);
    try { T.d.flow().refreshScheduleFromStore(); } catch (_) { /* el siguiente mensaje lo recarga */ }

    // Lo que de verdad quedó guardado (se lee de la base, no de la IA).
    const quedo = currentSchedule(T.d);
    const lines = ['Listo ✅ El horario quedó así:', describeSchedule(quedo)];
    if (diasQuitados.length || horasQuitadas.length) {
        // Las clases ya agendadas en lo que se quitó no se borran solas: se le avisa a Bri cuántas son.
        const futuras = (T.d.store.getSessionsWithBookings(T.today, addDays(T.today, 60)) || []).filter((s) => {
            const k = Object.keys(DOW).find((x) => DOW[x] === new Date(`${s.date_iso}T12:00:00`).getDay());
            return diasQuitados.includes(k) || horasQuitadas.some((h) => h.inicio === s.start_time);
        });
        const n = futuras.reduce((acc, s) => acc + (s.booked_count || 0), 0);
        if (n) lines.push(`Ojo: hay ${n} ${n === 1 ? 'clase ya agendada' : 'clases ya agendadas'} en lo que quitaste; esas siguen en pie.`);
    }
    lines.push('Las clientas ya pueden pedir clase con este horario.');
    await T.d.say(T.sock, T.jid, lines.join('\n'), T.ctx);
    T.d.audit({ action: 'owner_schedule_change', actor: T.jid, role: 'owner', text: T.pedido, details: { antes: actual, despues: quedo } });
    return true;
}

/** Todos los jid con los que escribe una persona: su número y, si es clienta, su código interno (@lid). */
async function jidsDe(d, row) {
    const main = jidOf(d, row);
    let jids = [main, row.jid].filter(Boolean);
    try { jids = jids.concat((await d.roster.clientJids(main)) || []); } catch (_) { /* con los que hay */ }
    return [...new Set(jids.filter((j) => /@(c\.us|lid|s\.whatsapp\.net)$/.test(String(j))))];
}

/** La persona por número (si Bri lo dio) o por nombre. Devuelve { row } o null si ya se le preguntó/contestó a Bri. */
async function personaDe(T, v) {
    const num = digits(v.numero);
    if (num.length >= 10) {
        const tel = num.length === 10 ? `57${num}` : num; // número colombiano sin el 57
        return { row: { nombre: `el número ${tel.slice(-10)}`, telefono: tel, jid: `${tel}@c.us` }, porNumero: true };
    }
    if (!v.clienta) { await preguntar(T, '¿A qué persona? Dime su nombre o su número.'); return null; }
    const r = await resolveClienta(T.d, v.clienta);
    if (r.varias) { await preguntar(T, `Tengo ${r.varias.length} con ese nombre: ${r.varias.slice(0, 5).join(', ')}. ¿A cuál?`); return null; }
    if (r.ninguna) { await preguntar(T, `No tengo a "${v.clienta}" entre tus clientas. ¿Me pasas su número?`); return null; }
    return { row: r.row };
}

function horaCorta(ms) {
    const d = new Date(ms);
    const hh = d.getHours();
    return `${(hh % 12) || 12}:${String(d.getMinutes()).padStart(2, '0')} ${hh < 12 ? 'a. m.' : 'p. m.'}`;
}
function duracionTexto(min) {
    if (min % 1440 === 0) return `${min / 1440} ${min === 1440 ? 'día' : 'días'}`;
    if (min % 60 === 0) return `${min / 60} ${min === 60 ? 'hora' : 'horas'}`;
    if (min === 30) return 'media hora';
    return `${min} minutos`;
}

async function accionApagarBotChat(T, v) {
    const p = await personaDe(T, v);
    if (!p) return true;
    const quien = p.porNumero ? p.row.nombre : String(p.row.nombre).trim();
    const min = Number(v.minutos);
    const conTiempo = Number.isFinite(min) && min > 0;
    if (conTiempo && min > MAX_MINUTOS_APAGADO) return preguntar(T, `¿Lo apago indefinidamente con ${quien}? Con tiempo puedo hasta 30 días.`);
    const until = conTiempo ? T.d.now().getTime() + Math.round(min) * 60000 : undefined;
    const jids = await jidsDe(T.d, p.row);
    for (const j of jids) T.d.muted.muteChat(process.env.BUSINESS_KEY, j, until);
    const cuando = conTiempo ? `por ${duracionTexto(Math.round(min))} (hasta las ${horaCorta(until)}); después vuelve a contestarle solo` : 'hasta que me digas que lo prenda';
    await T.d.say(T.sock, T.jid, `Listo ✅ Apagué el bot en el chat de ${quien} ${cuando}. Mientras tanto le respondes tú. Los recordatorios de clase le siguen llegando.`, T.ctx);
    T.d.audit({ action: 'owner_mute_chat', actor: T.jid, role: 'owner', text: T.pedido, details: { persona: quien, jids, minutos: conTiempo ? Math.round(min) : null } });
    return true;
}

async function accionPrenderBotChat(T, v) {
    const p = await personaDe(T, v);
    if (!p) return true;
    const quien = p.porNumero ? p.row.nombre : String(p.row.nombre).trim();
    const jids = await jidsDe(T.d, p.row);
    let estaba = false;
    for (const j of jids) {
        if (T.d.muted.isMuted(process.env.BUSINESS_KEY, j)) estaba = true;
        T.d.muted.unmuteChat(process.env.BUSINESS_KEY, j);
        if (T.ctx && T.ctx.mutedChats) T.ctx.mutedChats.delete(j); // silencios viejos del comando "silenciar"
    }
    await T.d.say(T.sock, T.jid, estaba ? `Listo ✅ El bot ya le vuelve a contestar a ${quien}.` : `El bot no estaba apagado con ${quien}; ya le contesta.`, T.ctx);
    T.d.audit({ action: 'owner_unmute_chat', actor: T.jid, role: 'owner', text: T.pedido, details: { persona: quien, jids } });
    return true;
}

async function accionFestivo(T, v, abrir) {
    const f = validIso(v.fecha) ? v.fecha : null;
    if (!f) return preguntar(T, '¿Qué festivo? Dime el día, por ejemplo "el 25".');
    const n = festivos.holidayName(f);
    // 23 dic 2026: si el día no es festivo pero Bri lo cierra o lo reabre, es un día cerrado (cerrar_dia / abrir_dia).
    if (!n && !abrir) return accionCerrarDia(T, { fechas: [f] });
    if (!n && tieneCierre(f)) return accionAbrirDia(T, { fechas: [f] });
    if (!n) {
        await T.d.say(T.sock, T.jid, `El *${dateLabel(f)}* no es festivo 😊 Si quieres cambiar las clases de ese día, dime cómo y ajusto el horario.`, T.ctx);
        return true;
    }
    if (abrir && tieneCierre(f)) festivos.reopenDay(f, { by: T.jid }); // lo había cerrado (todo o una parte): ahora abre
    if (abrir) festivos.openHoliday(f, T.jid); else festivos.closeHoliday(f, T.jid);
    // 22 dic 2026 (Johan): al abrir un festivo por aforo, el bot les avisa a las que se anotaron para que agenden.
    let avisadas = [];
    if (abrir) {
        for (const p of festivos.requesterChats(f)) {
            const primer = String(p.name || '').trim().split(/\s+/)[0];
            try {
                await T.d.say(T.sock, p.jid, `¡Buenas noticias${primer ? `, ${primer}` : ''}! 🎉 Se completó el grupo y Bri abre clase el *${dateLabel(f)}* (${n}). ¿A qué hora te agendo?`, T.ctx);
                avisadas.push(p.name || String(p.jid).split('@')[0]);
            } catch (_) { /* best-effort */ }
        }
    }
    const texto = abrir
        ? `Listo ✅ Abrí el *${dateLabel(f)}* (${n}) con el horario normal; ya lo ofrezco a quien pregunte.${avisadas.length ? `\nYa les avisé a las que se anotaron: ${avisadas.join(', ')}.` : ''}`
        : `Listo ✅ El *${dateLabel(f)}* (${n}) queda cerrado; no lo ofrezco.`;
    await T.d.say(T.sock, T.jid, texto, T.ctx);
    T.d.audit({ action: abrir ? 'owner_open_holiday' : 'owner_close_holiday', actor: T.jid, role: 'owner', text: T.pedido, details: { fecha: f, festivo: n } });
    return true;
}

/** Fechas válidas que dijo Bri ("fechas", "cierres" o "fecha" si la IA mandó una sola), sin repetir, en orden, desde hoy. */
function fechasDe(T, v) {
    const lista = [].concat(Array.isArray(v.fechas) ? v.fechas : [], v.fecha ? [v.fecha] : [],
        Array.isArray(v.cierres) ? v.cierres.map((c) => c && c.fecha) : []);
    return [...new Set(lista.filter(validIso))].filter((f) => f >= T.today).sort();
}

/** Qué parte cierra cada fecha: { fecha, jornada } (jornada null = todo el día). "cierres" gana sobre "jornada". */
function cierresDe(T, v) {
    const porFecha = new Map();
    for (const c of Array.isArray(v.cierres) ? v.cierres : []) if (c && validIso(c.fecha)) porFecha.set(c.fecha, diasCerrados.normJornada(c.jornada));
    return fechasDe(T, v).map((f) => ({ fecha: f, jornada: porFecha.has(f) ? porFecha.get(f) : diasCerrados.normJornada(v.jornada) }));
}

/** ¿Bri cerró ese día, todo o una parte? */
const tieneCierre = (f) => !!(festivos.closedDay(f) || festivos.partialClosure(f));

/** Clases ya agendadas en lo que se cierra: [{ fecha, hora, nombre }] (para que Bri decida qué hacer con ellas). */
function clasesEn(T, cierres) {
    const out = [];
    for (const { fecha: f, jornada } of cierres) {
        for (const s of T.d.store.getSessionsWithBookings(f, f) || []) {
            if (jornada && diasCerrados.jornadaOf(s.start_time) !== jornada) continue; // esa jornada sí abre
            for (const b of s.bookings || []) { // solo las activas (pendiente / confirmada)
                out.push({ fecha: f, hora: s.start_time, nombre: b.name || String(b.jid || '').split('@')[0] });
            }
        }
    }
    return out;
}

/**
 * Bri cierra del todo uno o varios días (23 dic 2026, Johan: "que no agende el 24, 25, 31 y 1"). El bot deja de
 * ofrecerlos, no anota a nadie (ni por aforo) y no pide la confirmación de la noche. Las clases que ya había en esos
 * días no se borran solas: se le dice a Bri quiénes son para que las mueva o las cancele (ella decide).
 */
async function accionCerrarDia(T, v) {
    const cierres = cierresDe(T, v);
    const fechas = cierres.map((c) => c.fecha);
    if (!fechas.length) return preguntar(T, '¿Qué días no abres? Dímelos así: "el 24 y el 31".');
    const cerradas = cierres.map((c) => ({ ...c, motivo: festivos.closeDay(c.fecha, { by: T.jid, motivo: v.motivo, jornada: c.jornada }) }));
    const linea = (c) => c.jornada
        ? `• *${dateLabel(c.fecha)}* (${c.motivo}): sin clase ${c.jornada === 'manana' ? 'en la mañana' : 'en la tarde'}; ${c.jornada === 'manana' ? 'en la tarde' : 'en la mañana'} sí, con el horario normal`
        : `• *${dateLabel(c.fecha)}* (${c.motivo}): sin clase todo el día`;
    const lines = [`Listo ✅ Así quedan esos días (lo cerrado no lo ofrezco ni anoto a nadie):\n${cerradas.map(linea).join('\n')}`];
    const ya = clasesEn(T, cierres);
    if (ya.length) {
        lines.push(`Ojo: ya tenían clase esos días:\n${ya.map((c) => `• ${c.nombre}: ${dateLabel(c.fecha)} ${timeLabel(c.hora)}`).join('\n')}`,
            'Esas siguen agendadas y no les pido confirmación. Si quieres, dime "muévele a [nombre] la clase del [día] para el [día] a las [hora]" o "cancélale a [nombre] la del [día]".');
    }
    lines.push('Si cambias de idea, dime "al final el [día] sí abro".');
    await T.d.say(T.sock, T.jid, lines.join('\n'), T.ctx);
    T.d.audit({ action: 'owner_close_days', actor: T.jid, role: 'owner', text: T.pedido, details: { fechas, conClase: ya.length } });
    return true;
}

/** Bri vuelve a abrir un día que había cerrado. Si era festivo, vuelve a quedar como festivo (se abre por aforo). */
async function accionAbrirDia(T, v) {
    const fechas = fechasDe(T, v);
    if (!fechas.length) return preguntar(T, '¿Qué día vuelves a abrir? Por ejemplo: "el 31".');
    const lines = [];
    for (const f of fechas) {
        if (!tieneCierre(f)) { lines.push(`• *${dateLabel(f)}*: no estaba cerrado.`); continue; }
        festivos.reopenDay(f, { by: T.jid });
        const fest = festivos.holidayName(f);
        lines.push(fest && !festivos.isOpened(f)
            ? `• *${dateLabel(f)}* (${fest}): vuelve a ser festivo; la clase se abre si se completa el grupo (o dime "el ${Number(f.slice(8))} sí abro").`
            : `• *${dateLabel(f)}*: abierto con el horario normal; ya lo ofrezco.`);
    }
    await T.d.say(T.sock, T.jid, `Listo ✅\n${lines.join('\n')}`, T.ctx);
    T.d.audit({ action: 'owner_reopen_days', actor: T.jid, role: 'owner', text: T.pedido, details: { fechas } });
    return true;
}

async function accionEnsenarRenovacion(T, v) {
    const texto = String(v.texto || '').trim();
    if (!texto) return preguntar(T, `${renewal.teachPrompt()}`);
    renewal.teach(texto, T.jid);
    await T.d.say(T.sock, T.jid, `Listo ✅ Aprendí cómo renuevas. Cuando a una clienta se le acabe el paquete le digo:\n«${texto}»\nY le pido la foto del comprobante; el pago lo confirmas tú.`, T.ctx);
    T.d.audit({ action: 'owner_teach_renewal', actor: T.jid, role: 'owner', text: T.pedido, details: {} });
    return true;
}

/** Bri confirma el pago y renueva: el conteo vuelve a empezar desde hoy y a la clienta le llega el aviso. */
async function accionRenovarPaquete(T, v) {
    const p = await personaDe(T, v);
    if (!p) return true;
    const jids = await jidsDe(T.d, p.row);
    const locales = (T.d.store.getLocalClients() || []);
    const local = locales.find((c) => jids.includes(c.jid));
    if (!local) {
        await T.d.say(T.sock, T.jid, `No encuentro a ${p.row.nombre} en tu lista de clientas del bot 🙏 Cárgala primero en el panel y luego me dices.`, T.ctx);
        return true;
    }
    const clases = Number.isInteger(Number(v.clases)) && Number(v.clases) > 0 && Number(v.clases) <= 60 ? Number(v.clases) : (local.allotment || 0);
    if (!clases) return preguntar(T, `¿Cuántas clases le renuevo a ${local.nombre}?`);
    // Desde ahora (la hora de la base es UTC, como created_at de las reservas): solo cuentan las reservas nuevas.
    const desde = T.d.now().toISOString().replace('T', ' ').slice(0, 19);
    T.d.store.upsertLocalClient(local.jid, local.nombre, local.telefono || '', clases);
    T.d.store.setClientPackage(local.jid, 0, desde);
    try { T.d.store.recordEvent('renovo', { jid: local.jid, name: local.nombre, detail: String(clases) }); } catch (_) { /* best-effort */ }
    const nombre = String(local.nombre || '').trim().split(' ')[0];
    let avisada = false;
    try { await T.d.say(T.sock, local.jid, `¡Listo${nombre ? `, ${nombre}` : ''}! 🙌 Bri confirmó tu pago y renovó tu paquete: tienes *${clases} clases* nuevas. ¿Te agendo la próxima?`, T.ctx); avisada = true; } catch (_) { /* best-effort */ }
    await T.d.say(T.sock, T.jid, `Listo ✅ Renové a ${local.nombre}: ${clases} clases desde hoy.${avisada ? ' Ya le avisé.' : ' No pude avisarle; escríbele tú, porfa.'}`, T.ctx);
    T.d.audit({ action: 'owner_renew_package', actor: T.jid, role: 'owner', text: T.pedido, details: { clases } });
    return true;
}

// --- Entrada ------------------------------------------------------------------------------------------------------------

/**
 * Atiende un mensaje de Bri. Devuelve true si lo atendió (o le contestó algo), false si no era para el asistente
 * (un "ok" a un aviso, charla): en ese caso el handler sigue como siempre, sin contestarle nada.
 */
async function processMessage(sock, jid, text, userSession, ctx) {
    if (!isEnabled() || !isOwner(jid)) return false;
    const msg = String(text || '').trim();
    if (!msg || ACUSE.test(msg)) return false;
    const d = getDeps();
    const session = userSession || {};
    const now = d.now();
    const today = isoDate(now);
    let pendiente = session.duenaPendiente || null;
    if (pendiente && now.getTime() - (pendiente.at || 0) > PENDIENTE_MS) pendiente = null;
    session.duenaPendiente = null;

    const sch = currentSchedule(d);
    let clientas = [];
    try { clientas = ((await d.rosterRows()) || []).map((r) => String(r.nombre || '').trim()).filter(Boolean); } catch (_) { clientas = []; }
    let history = [];
    try { history = (d.history ? d.history(jid) : []) || []; } catch (_) { history = []; }

    let v = null;
    try {
        v = parse(await d.model(buildPrompt(), buildUserContent({ today, sch, clientas, pendiente, history, text: msg })));
    } catch (e) {
        logger.warn(`asistente Bri: IA no respondió: ${e.message}`);
        await d.say(sock, jid, 'No pude leer tu pedido en este momento 🙏 Escríbemelo de nuevo en unos minutos, o hazlo desde el panel.', ctx);
        return true;
    }
    if (!v) {
        await d.say(sock, jid, 'No te entendí bien 🙏 ¿Me lo dices de otra forma? Por ejemplo: "agéndale a Andrea los lunes a las 6 p. m. hasta fin de mes".', ctx);
        return true;
    }

    const pedido = pendiente ? `${pendiente.pedido} / ${msg}` : msg;
    const T = { sock, jid, ctx, d, session, today, pedido };
    logger.info(`[asistente Bri] acción=${v.accion}`);
    switch (v.accion) {
        case 'agendar_fijas': return accionAgendarFijas(T, v);
        case 'mover_clase': return accionMoverClase(T, v);
        case 'cancelar_clases': return accionCancelarClases(T, v);
        case 'cambiar_horario': return accionCambiarHorario(T, v);
        case 'apagar_bot_chat': return accionApagarBotChat(T, v);
        case 'prender_bot_chat': return accionPrenderBotChat(T, v);
        case 'abrir_festivo': return accionFestivo(T, v, true);
        case 'cerrar_festivo': return accionFestivo(T, v, false);
        case 'cerrar_dia': return accionCerrarDia(T, v);
        case 'abrir_dia': return accionAbrirDia(T, v);
        case 'ensenar_renovacion': return accionEnsenarRenovacion(T, v);
        case 'renovar_paquete': return accionRenovarPaquete(T, v);
        case 'ver_horario':
            await d.say(sock, jid, describeSchedule(sch), ctx);
            return true;
        case 'preguntar':
            return preguntar(T, String(v.pregunta || '¿Me das un poco más de detalle?').slice(0, 300));
        default:
            return false; // no_es_un_cambio: como antes, el bot no le contesta
    }
}

module.exports = {
    processMessage, isEnabled, isOwner, _setDeps,
    // Para las pruebas
    buildPrompt, buildUserContent, parse, validarHorario, currentSchedule, describeSchedule, resolveClienta, normHour, daysText
};
