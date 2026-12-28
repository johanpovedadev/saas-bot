'use strict';

/**
 * Conversaciones de preguntas cerradas que pidió Bri (3 dic 2026, después de probar el agente):
 *
 *  1. CORTESÍA (persona nueva): saludo -> "¿Te gustaría tener tu clase de cortesía?" -> día (solo los dos próximos
 *     lunes/miércoles/viernes) -> mañana o tarde -> hora -> nombre -> agendada. Por chat no se explica el servicio:
 *     "Te agendo la cortesía y en la cortesía te cuento todo".
 *  2. CONFIRMACIÓN de la noche anterior (clientas): "sí" confirma; "no" -> siempre se pregunta el motivo. Salud -> qué
 *     tan fuerte y pasa a Bri para adaptar la clase. Personal -> frase de ánimo y se reprograma con día y hora cerrados.
 *  3. SEMANA (sábado en la mañana): "¿las mismas clases de esta semana?" sí -> se agendan; no -> qué días quiere.
 *
 * En fácil: el programa lleva el orden de las preguntas y entiende las respuestas obvias (sí, no, "el lunes", "en la
 * mañana", "a las 7") sin gastar IA. Si la respuesta no es obvia, la IA la interpreta (campos si_no, jornada,
 * motivo_ausencia, cita) y el programa sigue el orden. Término técnico: máquina de estados con intérprete de respaldo.
 *
 * Estado por chat en userSession.briAgent (cortesia | confirmar | semana): nada en memoria global (regla multitenant).
 */

const CLASS_DOWS = String(process.env.PILATES_CORTESIA_DOWS || '1,3,5').split(',').map(Number);
const CORTESIA_MORNING = String(process.env.PILATES_CORTESIA_HORAS || '06:00,07:00,08:00,09:00,10:00').split(',');
const AFTERNOON_DEFAULT = ['17:00', '18:00'];
const NOON = '12:00';
const WEEK_QUESTION_TTL_MS = 3 * 24 * 60 * 60 * 1000;
// Neutro: todavía no sabemos si escribe un hombre o una mujer (Johan, 5 dic 2026).
const HELLO = '¡Hola! 😊 Te saluda *Bri Pilates – Movimiento Consciente*.';
const NO_INFO = 'Te agendo la cortesía y en la cortesía te cuento todo 😊';
// 22 dic 2026 (Johan): nada de "no tenemos disponibilidad". Antes de esta frase la clienta ya vio los horarios que hay
// (lenguaje positivo: primero lo que sí se puede); esta es para cuando insiste en esa hora y Bri decide si la abre.
const OUT_OF_SCHEDULE = 'Le pregunto a *Bri* si te puede abrir ese horario y te cuento 🙏';
const EMPATHY = ['Deseo que puedas resolverlo pronto 💛', 'Deseo que te sientas mejor 💛', 'Ánimo, todo va a salir bien 💛', 'Gracias por avisarme, que todo se resuelva pronto 💛'];
const HEALTH_RE = /\b(dolor|duele|lesi[oó]n|lesionad|enferm[ao]\b|me siento mal|gripa|fiebre|cirug|embaraz|molestia|mareo|migra[ñn]|espalda|rodilla|cuello|tobillo|m[eé]dic)/i;
const OTHER_PERSON_RE = /\b(hij[oa]|mam[aá]|pap[aá]|esposo|esposa|novio|novia|herman[oa]|beb[eé]|abuel[oa]|familiar|perro|gato)\b/i;

// --- Entender respuestas cerradas -----------------------------------------------------------------------------------------

function norm(t) {
    return String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[¡!¿?.,;:()*_~"]/g, ' ').replace(/\s+/g, ' ').trim();
}

function siNo(text) {
    const t = norm(text);
    if (/^(si+|sip|claro|dale|listo|ok|okay|okey|de una|confirm\w*|por supuesto|obvio|me gustaria|quiero|yes|perfecto|vale|bueno|asi es|correcto|👍)\b/.test(t) || /^👍/.test(String(text).trim())) return 'si';
    if (/^(no+|nop|nel|negativo|no puedo|imposible|mejor no|esta vez no)\b/.test(t)) return 'no';
    return '';
}

const DAY_WORDS = { domingo: 0, lunes: 1, martes: 2, miercoles: 3, jueves: 4, viernes: 5, sabado: 6 };

/** Elige una de las fechas ofrecidas: "1"/"2", "el lunes", "el 9", "el primero". */
function pickDay(text, opciones) {
    const t = norm(text);
    if (/^(1|uno|el primero|primero|la primera)$/.test(t)) return opciones[0] || '';
    if (/^(2|dos|el segundo|segundo|la segunda)$/.test(t)) return opciones[1] || '';
    for (const [w, dow] of Object.entries(DAY_WORDS)) {
        if (new RegExp(`\\b${w}\\b`).test(t)) {
            const hit = opciones.find((iso) => new Date(`${iso}T12:00:00`).getDay() === dow);
            if (hit) return hit;
        }
    }
    const n = t.match(/\b(\d{1,2})\b/);
    if (n) {
        const hit = opciones.find((iso) => Number(iso.slice(8, 10)) === Number(n[1]));
        if (hit) return hit;
    }
    return '';
}

function pickJornada(text, { numbers = false } = {}) {
    const t = norm(text);
    if (numbers && /^1$/.test(t)) return 'manana';
    if (numbers && /^2$/.test(t)) return 'tarde';
    if (/\b(manana|madrugada|temprano|am|a m)\b/.test(t)) return 'manana';
    if (/\b(tarde|noche|pm|p m)\b/.test(t)) return 'tarde';
    return '';
}

/** Hora entre las opciones: "7", "a las 7", "7:00", "7 am", "17". Con `loose` acepta un número suelto. */
function pickHour(text, opciones, { loose = true, jornada = '' } = {}) {
    const t = norm(text);
    const re = loose ? /\b(\d{1,2})(?::(\d{2}))?\b/ : /\b(?:a las|las)\s+(\d{1,2})(?::(\d{2}))?\b|\b(\d{1,2})(?::(\d{2}))?\s*(?:am|pm|a m|p m)\b/;
    const m = t.match(re);
    if (!m) return '';
    const h = Number(m[1] || m[3]);
    const mm = m[2] || m[4] || '00';
    const pm = /\b(pm|p m|tarde|noche)\b/.test(t) || jornada === 'tarde';
    const cands = h >= 13 ? [h] : (pm ? [h + 12, h] : [h, h + 12]);
    for (const c of cands) {
        const hh = `${String(c).padStart(2, '0')}:${mm}`;
        if (opciones.includes(hh)) return hh;
    }
    return '';
}

/** "Mi nombre es Ana Pérez" / "Ana" -> nombre; nada si parece otra cosa. */
function looksLikeName(text) {
    const s = String(text || '').replace(/^(soy|me llamo|mi nombre es|con)\s+/i, '').trim();
    if (!/^[\p{L}][\p{L}' .-]{1,38}$/u.test(s) || s.split(/\s+/).length > 3) return '';
    if (siNo(s) || /\b(hola|buen|gracias|lunes|martes|miercoles|jueves|viernes|manana|tarde)\b/.test(norm(s))) return '';
    return s.split(/\s+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
}

function isGreeting(text) {
    return /^(hola+|holi|buen[oa]s?( dias| tardes| noches)?|hey|que tal|saludos|buenas)\b/.test(norm(text)) && norm(text).split(' ').length <= 4;
}

// --- Fechas ----------------------------------------------------------------------------------------------------------------

function isoOf(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Los `n` próximos días de clase (lunes, miércoles, viernes) DESPUÉS de `fromIso` (domingo -> lun/mié; vie -> lun/mié). */
function nextClassDays(fromIso, n = 2) {
    const base = new Date(`${fromIso}T12:00:00`);
    const out = [];
    for (let i = 1; i <= 14 && out.length < n; i++) {
        const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i, 12);
        // Festivo (20 dic 2026): no se ofrece como día de cortesía, salvo que Bri lo haya abierto. Día cerrado (23 dic): nunca.
        if (CLASS_DOWS.includes(d.getDay()) && !require('../../services/pilatesFestivos').noClass(isoOf(d))) out.push(isoOf(d));
    }
    return out;
}

function plusHour(start) {
    const [h, m] = start.split(':').map(Number);
    return `${String(h + 1).padStart(2, '0')}:${String(m || 0).padStart(2, '0')}`;
}

function afternoonHours(T, fecha) {
    let slots = [];
    try { slots = (T.d.offeredSlots(fecha) || []).map((s) => s.start).filter((s) => s >= NOON); } catch (_) { slots = []; }
    try {
        const all = (T.d.store.getScheduleSlots ? T.d.store.getScheduleSlots() : []) || [];
        const dow = new Date(`${fecha}T12:00:00`).getDay();
        for (const s of all) {
            const dows = String(s.dows || '').split(',').map(Number);
            if (s.start_time >= NOON && (!s.dows || dows.includes(dow)) && !slots.includes(s.start_time)) slots.push(s.start_time);
        }
    } catch (_) { /* sin horario editable */ }
    return (slots.length ? slots : AFTERNOON_DEFAULT).sort();
}

function hoursList(T, hours) {
    const labels = hours.map((h) => T.h.timeLabel(h).replace(/ (a|p)\. m\.$/, ''));
    const suf = hours[0] < NOON ? 'a. m.' : 'p. m.';
    return `*${labels.length > 1 ? `${labels.slice(0, -1).join(', ')} o ${labels[labels.length - 1]}` : labels[0]} ${suf}*`;
}

function daysQuestion(T, opciones, prefix = '¿Qué día te queda mejor?') {
    return `${prefix}\n*${T.h.dateLabel(opciones[0])}* o *${T.h.dateLabel(opciones[1])}*`;
}

// --- 1. Cortesía ------------------------------------------------------------------------------------------------------------

function cortesiaQuestion(T, c) {
    if (c.step === 'quiere') return '¿Te gustaría tener tu *clase de cortesía*? 🎁 (sí/no)';
    if (c.step === 'dia') return daysQuestion(T, c.opciones);
    if (c.step === 'jornada') return '¿En la *mañana* o en la *tarde*?';
    if (c.step === 'hora') return `¿A qué hora? ${hoursList(T, c.horas)}`;
    if (c.step === 'nombre') return '¿Me regalas tu *nombre*? 😊';
    return '';
}

function cortesiaHoras(T, c) {
    return c.jornada === 'tarde' ? afternoonHours(T, c.fecha) : CORTESIA_MORNING;
}

/** Llena lo que la persona dijo (en el orden que sea) y deja el siguiente paso en lo que falta. */
function fillCortesia(T, c, p) {
    if (p.fecha && c.opciones.includes(p.fecha)) c.fecha = p.fecha;
    if (p.jornada) c.jornada = p.jornada;
    if (p.hora && c.fecha) {
        const j = p.hora < NOON ? 'manana' : 'tarde';
        const horas = j === 'tarde' ? afternoonHours(T, c.fecha) : CORTESIA_MORNING;
        if (horas.includes(p.hora)) { c.hora = p.hora; c.jornada = j; }
    }
    if (p.nombre) c.nombre = p.nombre;
    c.step = !c.fecha ? 'dia' : !c.jornada ? 'jornada' : !c.hora ? 'hora' : !(c.nombre || T.profile.nombre) ? 'nombre' : 'agendar';
    if (c.step === 'hora') c.horas = cortesiaHoras(T, c);
}

async function bookCortesia(T, c) {
    const { d, jid } = T;
    const nombre = c.nombre || T.profile.nombre;
    const day = T.h.dayKeyOf(c.fecha);
    try { d.store.ensureRoom(day, c.fecha, c.hora, plusHour(c.hora)); } catch (_) { /* best-effort */ }
    const res = await d.commitBooking(jid, nombre, String(jid).split('@')[0], day, c.fecha, { start: c.hora, end: plusHour(c.hora), label: T.h.timeLabel(c.hora) }, true);
    if (!res || !res.ok) {
        await T.h.pasarABri(T, `Quería su cortesía el ${T.h.dateLabel(c.fecha)} a las ${T.h.timeLabel(c.hora)} y no se pudo guardar.`, null,
            'Ya le paso tus datos a *Bri* para apartarte la clase; en un momento te confirma 🙏');
        return null;
    }
    T.state.nombre = nombre;
    T.state.cortesia = { step: 'hecha' };
    T.booked = { fecha: c.fecha, hora: c.hora, cortesia: true };
    const cuando = `${T.h.dateLabel(c.fecha)} ${T.h.timeLabel(c.hora)}`;
    try { d.store.recordEvent('cortesia', { jid, name: nombre, detail: cuando }); } catch (_) { /* best-effort */ }
    try { await d.notifyOwner(T.sock, T.ctx, `🎁 *Nueva clase de cortesía*: ${nombre}, ${cuando}\n👉 https://wa.me/${String(jid).split('@')[0]}`); } catch (_) { /* best-effort */ }
    const formulario = T.card && T.card.enlaces ? T.card.enlaces.formulario_inscripcion : '';
    return T.h.confirmText({ nombre, fecha: c.fecha, hora: c.hora, cortesia: true, formulario });
}

function parseForCortesia(T, c, text) {
    const p = {};
    if (c.step === 'quiere' || c.step === 'rechazo') p.si_no = siNo(text) || (/\b(cortesia|agend|reserv|inscrib)/.test(norm(text)) ? 'si' : '');
    const opciones = c.opciones || [];
    p.fecha = pickDay(text, opciones) || '';
    if (['1', '2'].includes(norm(text)) && c.step !== 'dia') p.fecha = '';
    p.jornada = pickJornada(text, { numbers: c.step === 'jornada' });
    const fecha = p.fecha || c.fecha;
    if (fecha) {
        const all = [...CORTESIA_MORNING, ...afternoonHours(T, fecha)];
        p.hora = pickHour(text, all, { loose: c.step === 'hora', jornada: p.jornada || c.jornada });
    }
    if (c.step === 'nombre') p.nombre = looksLikeName(text);
    return p;
}

function anyField(p) { return !!(p.si_no || p.fecha || p.jornada || p.hora || p.nombre); }

/** Avanza la cortesía con lo entendido. Devuelve el texto a enviar, o '' si no entendió nada útil. */
async function advanceCortesia(T, c, p) {
    if (c.step === 'quiere' || c.step === 'rechazo') {
        if (p.si_no === 'no') { c.step = 'rechazo'; return 'Listo 😊 Cuando quieras tu clase de cortesía, me escribes por aquí.'; }
        if (p.si_no !== 'si' && !p.fecha && !p.jornada) return '';
    } else if (!anyField(p)) return '';
    const before = c.step;
    fillCortesia(T, c, p);
    if (c.step === 'agendar') return bookCortesia(T, c);
    const q = cortesiaQuestion(T, c);
    return before === 'quiere' || before === 'rechazo' ? `¡Qué bien! 🙌 ${q}` : q;
}

// --- 2. Confirmación de la noche anterior -------------------------------------------------------------------------------------

async function askReschedule(T, f) {
    f.opciones = nextClassDays(f.fecha);
    f.step = 'dia';
    const frase = EMPATHY[Math.floor(Math.random() * EMPATHY.length)];
    return `${frase}\n${daysQuestion(T, f.opciones, '¿Qué día reprogramamos tu clase?')}`;
}

function freeHours(T, fecha) {
    let slots = [];
    try { slots = (T.d.offeredSlots(fecha) || []).filter((s) => s.free > 0).map((s) => s.start); } catch (_) { slots = []; }
    return slots.sort();
}

async function advanceConfirmar(T, f, p, text) {
    const { d, jid } = T;
    const nombre = T.profile.nombre || f.nombre || '';
    if (f.step === 'si_no') {
        if (p.si_no === 'si') {
            try { d.store.confirmAttendance(f.bookingId); d.store.recordEvent('confirmo', { jid, name: nombre, detail: `${T.h.dateLabel(f.fecha)} ${T.h.timeLabel(f.hora)}` }); } catch (_) { /* best-effort */ }
            T.state.confirmar = null;
            return '¡Perfecto! ✅ Te espero mañana 🧘‍♀️';
        }
        if (p.si_no !== 'no') return '';
        f.step = 'motivo';
        const resto = norm(text).replace(/^(no+|nop|no puedo|imposible)\s*/, '');
        if (resto.split(' ').filter(Boolean).length >= 3) { // ya contó el motivo en el mismo mensaje
            const motivo = HEALTH_RE.test(text) && !OTHER_PERSON_RE.test(text) ? 'salud' : '';
            return motivo ? advanceConfirmar(T, f, { motivo_ausencia: motivo }, text) : ''; // si no es obvio, lo interpreta la IA
        }
        return 'Entiendo 🙏 ¿Me cuentas por qué no puedes asistir?';
    }
    if (f.step === 'motivo') {
        if (!p.motivo_ausencia) return '';
        f.motivo = String(text).replace(/\s+/g, ' ').trim().slice(0, 80);
        if (p.motivo_ausencia === 'salud') {
            f.step = 'salud';
            return 'Lo siento mucho 💛 ¿Qué tan fuerte es la molestia: *leve*, *moderada* o *fuerte*?';
        }
        return askReschedule(T, f);
    }
    if (f.step === 'salud') {
        const nivel = (norm(text).match(/\b(leve|moderad\w*|fuerte|mucho|poco|regular)\b/) || [])[1] || String(text).slice(0, 40);
        try { d.store.recordEvent('salud', { jid, name: nombre, detail: `${f.motivo} (${nivel}) · clase ${T.h.dateLabel(f.fecha)} ${T.h.timeLabel(f.hora)}` }); } catch (_) { /* best-effort */ }
        T.state.confirmar = null;
        await T.h.pasarABri(T, `SALUD: no puede asistir a su clase de ${T.h.dateLabel(f.fecha)} ${T.h.timeLabel(f.hora)}. Motivo: "${f.motivo}". Intensidad: ${nivel}. Adapta la clase o reprográmala.`, null,
            'Gracias por contarme 🙏 Le paso a *Bri* para que adapte tu clase a cómo te sientes; en un momento te escribe.');
        return null;
    }
    if (f.step === 'dia') {
        const fecha = p.fecha && f.opciones.includes(p.fecha) ? p.fecha : '';
        if (!fecha) return '';
        f.nuevaFecha = fecha;
        f.horas = freeHours(T, fecha);
        if (!f.horas.length) {
            T.state.confirmar = null;
            await T.h.pasarABri(T, `Reprogramar su clase (${f.motivo}) para el ${T.h.dateLabel(fecha)}: no hay cupos ese día.`, null, OUT_OF_SCHEDULE);
            return null;
        }
        if (p.hora && f.horas.includes(p.hora)) return reschedule(T, f, p.hora);
        f.step = 'hora';
        return `¿A qué hora? ${f.horas.map((h) => `*${T.h.timeLabel(h)}*`).join(' o ')}`;
    }
    if (f.step === 'hora') {
        if (p.hora && f.horas.includes(p.hora)) return reschedule(T, f, p.hora);
        if (/\d/.test(text)) {
            T.state.confirmar = null;
            await T.h.pasarABri(T, `Quiere reprogramar su clase (${f.motivo}) al ${T.h.dateLabel(f.nuevaFecha)} en un horario sin cupo: "${String(text).slice(0, 60)}".`, null, OUT_OF_SCHEDULE);
            return null;
        }
        return '';
    }
    return '';
}

async function reschedule(T, f, hora) {
    const { d, jid } = T;
    const old = (d.store.getBookingById ? d.store.getBookingById(f.bookingId) : null) || null;
    const nombre = T.profile.nombre || (old && old.name) || '';
    const slot = (d.offeredSlots(f.nuevaFecha) || []).find((s) => s.start === hora) || { start: hora, end: plusHour(hora), label: T.h.timeLabel(hora) };
    const res = await d.commitBooking(jid, nombre, String(jid).split('@')[0], T.h.dayKeyOf(f.nuevaFecha), f.nuevaFecha, slot, !!(old && old.is_cortesia));
    T.state.confirmar = null;
    if (!res || !res.ok) {
        await T.h.pasarABri(T, `No se pudo reprogramar su clase al ${T.h.dateLabel(f.nuevaFecha)} ${T.h.timeLabel(hora)} (cupo lleno).`, null, OUT_OF_SCHEDULE);
        return null;
    }
    if (old) {
        try { d.store.cancelBooking(old.id); await d.releaseBooking(old); } catch (_) { /* best-effort */ }
    }
    const nueva = `${T.h.dateLabel(f.nuevaFecha)} ${T.h.timeLabel(hora)}`;
    try { d.store.recordEvent('reprogramo', { jid, name: nombre, detail: `(${f.motivo || 'sin motivo'}) → ${nueva}` }); } catch (_) { /* best-effort */ }
    T.booked = { fecha: f.nuevaFecha, hora, cortesia: false };
    return `¡Listo! ✅ Tu clase quedó para el *${T.h.dateLabel(f.nuevaFecha)}* a las *${T.h.timeLabel(hora)}*.`;
}

function parseForConfirmar(T, f, text) {
    const p = { si_no: f.step === 'si_no' ? siNo(text) : '' };
    if (f.step === 'dia') { p.fecha = pickDay(text, f.opciones || []); if (p.fecha) p.hora = pickHour(text, freeHours(T, p.fecha), { loose: false }); }
    if (f.step === 'hora') p.hora = pickHour(text, f.horas || [], { loose: true });
    if (f.step === 'motivo') {
        // Lo obvio sin IA: dolor propio = salud; un motivo de otra persona ("mi hijo está enfermo") = personal.
        if (HEALTH_RE.test(text) && !OTHER_PERSON_RE.test(text)) p.motivo_ausencia = 'salud';
    }
    return p;
}

// --- 3. Semana (sábado) ------------------------------------------------------------------------------------------------------

async function advanceSemana(T, w, p) {
    const { d, jid } = T;
    if (w.step === 'dias') {
        // 26 dic 2026 (Johan: "solo me da vueltas y no agenda"): la pregunta abierta "¿qué días y a qué hora quieres?" no
        // tiene respuesta fija (un día, varios, con o sin hora). No se adivina con reglas: la IA la entiende (con la pista
        // de hintFor) y el programa agenda u ofrece las horas reales. Aquí solo se cierra si dijo que esta semana no.
        // En fácil: el formulario no decide; la IA lee y el programa revisa la agenda. Técnico: '' = no resuelto aquí.
        if (p.si_no === 'no' && !p.fecha && !p.dias) {
            T.state.semana = null;
            try { d.store.recordEvent('semana_no', { jid, name: T.profile.nombre || '', detail: 'ninguna' }); } catch (_) { /* solo registro */ }
        }
        return '';
    }
    if (p.si_no === 'no') {
        // 26 dic 2026: después del "no" se le pregunta qué días quiere; esa pregunta queda abierta (antes quedaba en
        // null y su respuesta, "el miércoles", llegaba sin contexto).
        T.state.semana = { step: 'dias', at: d.now().getTime() };
        // 20 dic 2026: contestó (que no); el informe del sábado ya no la cuenta como pendiente.
        try { d.store.recordEvent('semana_no', { jid, name: T.profile.nombre || '' }); } catch (_) { /* solo registro */ }
        return 'Con gusto 😊 ¿Qué días y a qué hora quieres tus clases la próxima semana? (lunes, miércoles o viernes)';
    }
    if (p.si_no !== 'si') return '';
    T.state.semana = null;
    const nombre = T.profile.nombre || '';
    const ok = [];
    const fail = [];
    for (const c of w.clases) {
        const slot = (d.offeredSlots(c.fecha) || []).find((s) => s.start === c.start);
        const F = require('../../services/pilatesFestivos');
        const cerrado = F.closedAt(c.fecha, c.start);
        const festivo = cerrado ? '' : F.closedHoliday(c.fecha);
        const cuando = `${T.h.dateLabel(c.fecha)} ${T.h.timeLabel(c.start)}${cerrado ? ` (Bri cierra: ${cerrado})` : festivo ? ` (festivo: ${festivo})` : ''}`;
        if (!slot) { fail.push(cuando); continue; }
        const res = await d.commitBooking(jid, nombre, String(jid).split('@')[0], T.h.dayKeyOf(c.fecha), c.fecha, slot, false);
        (res && res.ok ? ok : fail).push(cuando);
    }
    if (ok.length) { try { d.store.recordEvent('semana', { jid, name: nombre, detail: ok.join(' · ') }); } catch (_) { /* best-effort */ } }
    if (fail.length) {
        // Queda anotado que contestó, para no reabrir la pregunta del sábado desde la base (weekQuestionFromStore).
        if (!ok.length) { try { d.store.recordEvent('semana', { jid, name: nombre, detail: 'sin cupo: pasó a Bri' }); } catch (_) { /* best-effort */ } }
        await T.h.pasarABri(T, `Confirmó la semana. Agendadas: ${ok.join(', ') || 'ninguna'}. Sin cupo: ${fail.join(', ')}.`, null,
            `${ok.length ? `Listo ✅ Te agendé: ${ok.map((x) => `*${x}*`).join(', ')}.\n` : ''}${OUT_OF_SCHEDULE}`);
        return null;
    }
    T.booked = ok.length ? { semana: ok } : null;
    return `¡Listo! ✅ Tu semana quedó así:\n${ok.map((x) => `• *${x}*`).join('\n')}`;
}

// --- Entrada -------------------------------------------------------------------------------------------------------------------

/** Qué conversación cerrada está abierta para este chat (o se abre ahora, si es una persona nueva). */
function active(T) {
    const s = T.state;
    const now = T.d.now();
    // Una pregunta sin responder no se queda abierta para siempre: la de la noche anterior vence a la hora de la clase
    // y la del sábado a los 3 días; después la conversación vuelve a ser libre.
    if (s.confirmar && now >= new Date(`${s.confirmar.fecha}T${s.confirmar.hora}:00`)) s.confirmar = null;
    if (s.semana && s.semana.at && now - s.semana.at > WEEK_QUESTION_TTL_MS) s.semana = null;
    // 21 dic 2026 (Johan: "no están confirmando"): la pregunta de la noche vivía solo en la memoria del chat al que se
    // mandó. Si contestaba desde su otro identificador de WhatsApp (@lid en vez de su número) o el bot se había
    // reiniciado, su "sí" llegaba sin contexto y no quedaba confirmada. Ahora se reconstruye desde la base: su clase de
    // las próximas 30 horas que ya recibió el aviso de la noche y que aún no confirmó. Técnico: el estado sale de la
    // fuente de verdad (la base), no de la memoria del proceso.
    if (!s.confirmar) {
        const pend = (T.profile.proximas || []).find((b) => b.avisada && !b.confirmada && b.when - now < 30 * 3600e3);
        if (pend) s.confirmar = { step: 'si_no', bookingId: pend.id, fecha: pend.fecha, hora: pend.start, nombre: T.profile.nombre || '' };
    }
    if (s.confirmar) return { kind: 'confirmar', st: s.confirmar };
    if (!s.semana) s.semana = weekQuestionFromStore(T, now);
    if (s.semana) return { kind: 'semana', st: s.semana };
    if (T.profile.tipo === 'nueva' && !T.profile.proximas.length) {
        if (!s.cortesia || s.cortesia.step === 'hecha') s.cortesia = { step: 'quiere' };
        // Las dos fechas se calculan una vez por conversación (y se renuevan si ya pasó la primera).
        const today = T.h.isoDate(T.d.now());
        if (!s.cortesia.opciones || s.cortesia.opciones[0] <= today) s.cortesia.opciones = nextClassDays(today);
        return { kind: 'cortesia', st: s.cortesia };
    }
    return null;
}

/**
 * La pregunta del sábado, reconstruida desde la base (26 dic 2026). Igual que la confirmación de la noche (21 dic): la
 * pregunta vivía solo en la memoria del chat. Si el bot se reiniciaba (cada actualización lo reinicia) o la clienta
 * contestaba desde su otro identificador de WhatsApp (@lid), su "el miércoles" llegaba sin contexto.
 * En fácil: el bot mira su libreta (la base) para saber qué le preguntó, en vez de confiar en su memoria.
 * Técnico: el estado sale del evento 'semana_pregunta' (fuente de verdad), y se cierra si ya contestó.
 */
function weekQuestionFromStore(T, now) {
    const st = T.d.store;
    if (!st || typeof st.getEventsSince !== 'function') return null;
    const jids = new Set(T.profile.jids || [T.jid]);
    let ev = [];
    try { ev = st.getEventsSince(now - WEEK_QUESTION_TTL_MS) || []; } catch (_) { return null; }
    ev = ev.filter((e) => jids.has(e.jid));
    const preg = ev.filter((e) => e.type === 'semana_pregunta').pop();
    if (!preg) return null;
    const after = ev.filter((e) => e.at > preg.at);
    if (after.some((e) => ['semana', 'agendo', 'reprogramo'].includes(e.type))) return null; // ya contestó agendando
    const no = after.filter((e) => e.type === 'semana_no').pop();
    if (no) return no.detail === 'ninguna' ? null : { step: 'dias', at: no.at };
    let plan = [];
    try {
        const camp = require('../../services/pilatesCampaign');
        plan = camp.splitClosedDays(camp.nextWeekPlan(preg.jid, new Date(preg.at))).plan;
    } catch (_) { plan = []; }
    return plan.length ? { step: 'si_no', clases: plan, at: preg.at } : { step: 'dias', at: preg.at };
}

/** La pregunta abierta del sábado, igual a como la recibió (pilatesCampaign.buildWeekMessage, plan vacío). */
const WEEK_OPEN_QUESTION = '¿Qué días y a qué hora quieres tus clases la próxima semana? (lunes, miércoles o viernes)';

/** Pista para la IA cuando la respuesta no es obvia: qué se le preguntó y qué campos debe devolver. */
function hintFor(T, a) {
    const st = a.st;
    if (a.kind === 'cortesia') {
        return `CONVERSACIÓN GUIADA (persona nueva, clase de cortesía). Le acabamos de preguntar: "${cortesiaQuestion(T, st) || '¿Quieres tu clase de cortesía?'}".
Interpreta su mensaje y devuelve lo que diga en los campos: "si_no" (si|no), "cita": {"fecha": una de ${JSON.stringify(st.opciones)}, "hora": "HH:MM"}, "jornada" (manana|tarde), "nombre".
CONVERSA COMO BRI, NATURAL (Johan, 16 dic 2026): primero responde a lo que la persona dijo o quiso decir (un saludo, un comentario, un emoji, una duda) con calidez y en pocas palabras, siguiendo el hilo; luego, solo si encaja, retoma la pregunta pendiente con tus palabras. No repitas una frase que ya le dijiste. Si se nota que ya conoce a Bri o que no viene por una clase, no la presiones con la cortesía.
En "tipo_mensaje" di qué fue: "saludo" (saluda o conversa), "pide_info" (precios, planes, cómo funciona) u "otro".
Si pregunta precios o cómo funciona: NO des información del servicio (eso se lo cuenta Bri en la cortesía). Si es salud (embarazo, lesión) usa "pasar_al_dueno" con motivo "salud"; si pide a Bri, motivo "pedido".`;
    }
    if (a.kind === 'confirmar') {
        const q = { si_no: '¿Confirmas tu clase de mañana? (sí/no)', motivo: '¿Por qué no puedes asistir?', salud: '¿Qué tan fuerte es la molestia?', dia: `¿Qué día reprogramamos? ${JSON.stringify(st.opciones || [])}`, hora: `¿A qué hora? ${JSON.stringify(st.horas || [])}` }[st.step];
        return `CONVERSACIÓN GUIADA (cliente, confirmación de su clase de mañana). Le preguntamos: "${q}".
Devuelve: "si_no" (si|no); si dio el motivo de no asistir, "motivo_ausencia": "salud" (dolor, lesión, enfermedad SUYA) o "personal" (cualquier otro, incluso si el enfermo es un familiar); si eligió día u hora, "cita": {"fecha","hora"}.`;
    }
    if (st.step === 'dias') {
        return `CONVERSACIÓN GUIADA (cliente, semana próxima). En el aviso del sábado le preguntamos: "${WEEK_OPEN_QUESTION}". Su mensaje casi seguro responde eso, aunque venga con un saludo o un apodo: los días que nombre son de la PRÓXIMA semana (léelos con el CALENDARIO).
- Nombra día y hora: accion "agendar" con "cita" (o "citas" si son varias).
- Nombra un día sin hora (p. ej. "el miércoles", "agendo el viernes"): accion "agendar" con "cita": {"fecha": esa fecha, "hora": ""}. El sistema le muestra las horas con cupo de ese día; tú NO escribas la lista de horas.
- Dice que sí sin decir día: accion "agendar" sin cita (el sistema le muestra los cupos).
- Dice que esta semana no puede: responde con cariño y "si_no": "no".`;
    }
    return 'CONVERSACIÓN GUIADA (cliente, semana próxima). Le preguntamos si quiere las mismas clases de esta semana. Devuelve "si_no" (si|no).';
}

/**
 * Turno determinista. Devuelve:
 *  - { done: true }          ya se respondió (o pasó a Bri);
 *  - { hint: '...' }         la respuesta no es obvia: que la IA la interprete con esta pista;
 *  - null                    no hay conversación cerrada abierta.
 */
async function handle(T, text) {
    const a = active(T);
    if (!a) return null;
    // 26 dic 2026 (Johan: "necesito que sea un agente, no tanto de flujo… que entienda 5 de la mañana, 6 de la mañana, lo
    // que sea"; regla 16c del ecosistema): las preguntas pendientes ya NO se deciden con listas de palabras ("sí", "dale",
    // "el lunes"). Van como contexto a la IA, que entiende lo que la persona quiso decir, y el programa aplica lo que
    // la IA entendió (afterAi). Las listas de palabras quedan solo para cuando la IA está caída (onAiDown).
    // En fácil: antes el bot buscaba palabras en una lista; ahora lee como una persona y el programa revisa la agenda.
    if (a.kind === 'cortesia' && a.st.step === 'quiere' && !T.state.saludoCortesia) {
        T.state.saludoCortesia = true;
        T.firstTurn = true; // primer mensaje de una persona nueva: la respuesta va con el saludo de Bri Pilates
    }
    return { hint: hintFor(T, a), kind: a.kind };
}

/** Lo que se entiende con reglas simples. Solo se usa si la IA está caída (onAiDown): nunca decide si la IA responde. */
function deterministic(T, a, text) {
    if (a.kind === 'cortesia') return parseForCortesia(T, a.st, text);
    if (a.kind === 'confirmar') return parseForConfirmar(T, a.st, text);
    if (a.st.step === 'dias') return {}; // pregunta abierta: la entiende la IA (ver advanceSemana)
    return { si_no: siNo(text) };
}

/** Corre un paso. undefined = no entendió (hay que preguntarle a la IA); null = ya se manejó; texto = se envía. */
async function runStep(T, a, p, text) {
    let out;
    if (a.kind === 'cortesia') out = await advanceCortesia(T, a.st, p);
    else if (a.kind === 'confirmar') out = await advanceConfirmar(T, a.st, p, text);
    else out = await advanceSemana(T, a.st, p);
    return out === '' ? undefined : out;
}

/** Después de la IA: aplica sus campos a la conversación cerrada. true si ya quedó respondida. */
async function afterAi(T, v, text) {
    const a = active(T);
    if (!a) return false;
    if (v.accion === 'pasar_al_dueno' && ['salud', 'pedido'].includes(v.motivo)) return false; // sigue el paso a Bri normal
    const p = {
        si_no: v.siNo || '', jornada: v.jornada || '', nombre: v.nombre || '', motivo_ausencia: v.motivoAusencia || '',
        fecha: v.cita ? v.cita.fecha : '', hora: v.cita ? v.cita.hora : '', dias: (v.dias || []).length
    };
    if (a.kind === 'confirmar' && a.st.step === 'motivo' && !p.motivo_ausencia && String(text).trim().length > 2) p.motivo_ausencia = 'personal';
    if (a.kind === 'confirmar' && a.st.step === 'motivo' && p.motivo_ausencia === 'salud' && OTHER_PERSON_RE.test(text)) p.motivo_ausencia = 'personal';
    const msg = await runStep(T, a, p, text);
    if (msg === undefined) {
        // No respondió a la pregunta: persona nueva -> sin información del servicio, y se repite la pregunta.
        const again = a.kind === 'cortesia' ? cortesiaQuestion(T, a.st) || cortesiaQuestion(T, { step: 'quiere' }) : '';
        if (a.kind === 'cortesia') {
            // 16 dic 2026 (Johan: "que sea natural, siga la conversa y entienda la intención"): va lo que la IA le
            // respondió a la persona, siguiendo el hilo; la pregunta pendiente se agrega solo si la IA no preguntó
            // nada y si no fue lo último que se le dijo. Si pidió información, la regla de Bri: se le cuenta en la
            // cortesía. Nunca se manda dos veces seguidas el mismo texto.
            const ia = String(v.respuesta || '').trim();
            const askedAlready = again && String(T.lastBot || '').includes(again.split('\n')[0]);
            let body;
            const charla = ['saludo', 'otro'].includes(v.tipoMensaje);
            if (!charla || !ia) {
                body = String(T.lastBot || '').includes(NO_INFO) ? (again || NO_INFO) : `${NO_INFO}${again ? `\n${again}` : ''}`;
            } else {
                body = /\?\s*\S{0,3}\s*$/.test(ia) || !again || askedAlready ? ia : `${ia}\n${again}`;
            }
            if (body.trim() === String(T.lastBot || '').trim()) body = ia || 'Cuando quieras te agendo tu clase 😊';
            const presenta = T.firstTurn && !/Bri Pilates/i.test(body);
            await T.h.send(`${presenta ? `${HELLO}\n` : ''}${body}`, charla && ia ? 'cortesia_charla' : 'cortesia_sin_info');
            return true;
        }
        // 21 dic 2026: si dijo otra cosa (una pregunta, un comentario), se le contesta como siempre y la confirmación
        // sigue abierta; antes se le repetía "¿Me confirmas con un sí…?" y eso se sentía robótico. Solo si no se le
        // entendió nada, se le pregunta de nuevo, con calidez.
        if (a.kind === 'confirmar' && a.st.step === 'si_no' && v.accion === 'no_entendi') {
            await T.h.send('¿Vienes mañana? Escríbeme un *sí* o un 👍 y listo 😊 Si no puedes, dime y la movemos.', 'confirmar');
            return true;
        }
        return false;
    }
    if (msg) await T.h.send(a.kind === 'cortesia' && T.firstTurn ? `${HELLO}\n${msg.replace(/^¡Qué bien! 🙌 /, '')}` : msg, a.kind);
    return true;
}

/** IA caída en medio de una conversación cerrada: lo obvio ya se intentó; el motivo se clasifica con lo básico. */
async function onAiDown(T, text) {
    const a = active(T);
    if (!a) return false;
    // IA caída: lo más simple se intenta con reglas (un "sí" claro, el motivo de no venir) para no dejar a nadie sin
    // respuesta; si no alcanza, el mensaje pasa a Bri como siempre.
    if (a.kind === 'cortesia' && a.st.step === 'quiere' && T.firstTurn && isGreeting(text)) {
        await T.h.send(`${HELLO}\n${cortesiaQuestion(T, a.st)}`, 'cortesia');
        return true;
    }
    let p = deterministic(T, a, text);
    if (a.kind === 'confirmar' && a.st.step === 'motivo') p = { motivo_ausencia: HEALTH_RE.test(text) && !OTHER_PERSON_RE.test(text) ? 'salud' : 'personal' };
    const msg = await runStep(T, a, p, text);
    if (msg) await T.h.send(a.kind === 'cortesia' && T.firstTurn ? `${HELLO}\n${msg.replace(/^¡Qué bien! 🙌 /, '')}` : msg, a.kind);
    return msg !== undefined;
}

module.exports = {
    handle, afterAi, onAiDown, nextClassDays, weekQuestionFromStore, WEEK_OPEN_QUESTION, siNo, pickDay, pickJornada, pickHour, looksLikeName,
    NO_INFO, OUT_OF_SCHEDULE, CORTESIA_MORNING
};
