'use strict';

/**
 * @fileoverview AGENTE DE BRI PILATES (Johan, 1 dic 2026): "no necesito que sea un bot, necesitamos que sea un agente,
 * igualito al de Mundo Helados, natural". Reemplaza los dos bots de menú que había (pilates.flow.js para nuevas y
 * pilates_clientas.flow.js para clientas) por UNO solo que entiende a todas en el mismo número.
 *
 * EN FÁCIL: es la recepcionista de Bri. Lee la ficha del estudio (precios, horario, cómo es la clase), mira la agenda
 * real (qué cupos quedan) y sabe quién le escribe (clienta con paquete, persona nueva, o alguien que ya tomó su clase de
 * cortesía). Con eso responde lo que le pregunten y agenda, mueve o cancela clases de verdad. Lo que no sabe o no puede
 * resolver se lo pasa a Bri.
 *
 * TÉRMINOS: "agente" = una IA que decide QUÉ HACER (responder, agendar, pasar a Bri), no solo qué decir. "Herramienta"
 * (tool) = la acción real que hace el programa cuando la IA la pide (agendar en la base y en el Calendar). "Grounding"
 * = que la IA solo diga datos que existen (la ficha y los cupos reales). Truco para recordarlo: la IA es la que habla,
 * el programa es el que firma: ninguna clase queda agendada solo porque la IA lo dijo.
 *
 * Lo que trae de Mundo Helados (sin parches de formulario: la IA entiende y el programa verifica):
 *  - Grounding: precios y cifras solo de la ficha y de la agenda; si la IA inventa, se descarta y se pide otra.
 *  - Las acciones las ejecuta el programa con los cupos reales; los textos de confirmación los arma el programa, así
 *    nunca se confirma una clase que no quedó guardada (la lección del "Confirmado" que no cerraba).
 *  - Paso a Bri: si lo piden, si se nota molesta o si no se entiende 2 veces seguidas (services/escalationPolicy).
 *  - IA caída o sin saldo: la clienta nunca queda sin respuesta y a Bri le llega el aviso.
 *  - Estilo de la clienta (conversationStyle), memoria (customerMemory) y detector de humo (replyAudit).
 *  - Audios y comprobantes: los atiende pilates_clientas.flow.js#handleMedia; el audio transcrito llega aquí como texto.
 *
 * Se enciende con PILATES_AI_AGENT=1 en el proceso BUSINESS_KEY=pilates_clientas (handlers/agent/agentRegistry.js), o
 * desde el interruptor de IA de Lion Platform. La ficha vive en config/fichas/pilates_clientas.json.
 * Pruebas: test_pilates_agente.js (IA simulada, base temporal).
 */

const PHASE = require('../../utils/phases');
const { logger } = require('../../utils/logger');
const businessCard = require('../../v2/businessCard');
const festivos = require('../../services/pilatesFestivos');
const renewal = require('../../services/renewalPolicy');
const escalationPolicy = require('../../services/escalationPolicy');
const conversationStyle = require('../../services/conversationStyle');
const G = require('../agent/grounding');
const C = require('./pilates.closedFlows');

const MODEL = process.env.PILATES_AGENT_MODEL || process.env.CART_AGENT_MODEL || 'models/gemini-3.1-flash-lite';
const TIMEOUT_MS = Number(process.env.PILATES_AGENT_TIMEOUT_MS || 12000);
// "Los mensajes muy largos" (3 y 5 dic 2026): dos o tres frases cortas de WhatsApp caben en 260 caracteres.
const MAX_CHARS = 260;
const MAX_SENTENCES = 3;
const ACTIONS = new Set(['responder', 'agendar', 'reagendar', 'cancelar', 'ver_clases', 'no_sabe', 'no_entendi', 'pasar_al_dueno', 'consultar']);
const MAX_CONSULTAS = 2; // cuántas veces la IA puede pedir datos antes de responder (26 dic 2026)
const DAYS_AHEAD = 14;     // cuántos días hacia adelante se miran cupos
const MAX_CLASS_DAYS = 6;  // cuántos días de clase se le muestran a la IA
const OFFER_TTL_MS = 24 * 3600e3; // lo que se le ofreció vale un día (para entender su "sí")
const DOW_NAME = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

// --- Dependencias (reemplazables en las pruebas) ------------------------------------------------------------------------

function realDeps() {
    const flow = () => require('./pilates_clientas.flow')._internal;
    return {
        say: (...a) => require('../../services/bot_core').say(...a),
        history: (jid) => require('../../lion-chat-readonly').getRecentMessages(jid),
        // Anota el mensaje de la clienta (historial, lead y registro), como hace handler.js en el flujo de reglas.
        logIncoming: (jid, text, session) => require('../modules/message.handler').logIncomingMessage(jid, text, session),
        notifyOwner: async (sock, ctx, text) => {
            const ns = require('../../services/notificationService');
            const admins = [...new Set([...ns.getOrdersAdminJids(), ...ns.getBusinessAdminJids()])];
            for (const a of admins) await require('../../services/bot_core').say(sock, a, text, ctx);
            await ns.copyToTelegram(text);
            return admins.length;
        },
        markWaiting: (jid, reason) => require('../../services/waitingHumanStore').markWaiting(process.env.BUSINESS_KEY, jid, reason),
        recordUnanswered: (jid, text, reason) => require('../../services/unansweredQuestionsStore').recordUnanswered(process.env.BUSINESS_KEY, jid, text, reason),
        memory: require('../../services/customerMemory'),
        audit: (turn) => require('../../services/replyAudit').auditTurn(turn),
        model: callModel,
        card: () => businessCard.load(),
        store: require('../../services/pilatesStore'),
        credit: (jid, ym) => require('../../services/pilatesRoster').getClientCredit(jid, ym),
        clientJids: (jid) => require('../../services/pilatesRoster').clientJids(jid),
        knownContact: (jid) => require('../../services/knownContact').isKnownContact(jid),
        refreshSchedule: () => flow().refreshScheduleFromStore(),
        offeredSlots: (dateISO) => flow().getOfferedSlots(dateISO),
        commitBooking: (...a) => flow().commitBooking(...a),
        releaseBooking: (b) => flow().releaseBooking(b),
        isWithinCutoff: (date) => require('../../services/appointmentRules').isWithinCutoff(date),
        // 22 dic 2026 (Patricia): ¿Bri ya le agendó esa hora a mano en su calendario? (evento con su nombre).
        calendarClassFor: async (dateISO, start, name) => {
            const cal = require('../../services/calendarService');
            if (!cal.isConfigured()) return null;
            return cal.findClientEvent(dateISO, start, name);
        },
        now: () => new Date()
    };
}

let deps = null;
function getDeps() { return deps || (deps = realDeps()); }
/** Solo para pruebas: reemplaza dependencias (IA simulada, envío falso, reloj fijo…). */
function _setDeps(over) { deps = over ? { ...realDeps(), ...over } : null; }

// --- IA ------------------------------------------------------------------------------------------------------------------

async function callModel(systemInstruction, userContent) {
    const key = process.env.GEMINI_API_KEY;
    if (!key || key.length < 20) throw new Error('sin GEMINI_API_KEY');
    const geminiGuard = require('../../services/geminiGuard');
    if (geminiGuard.isBlocked()) throw new Error('IA bloqueada por el guardián de cuota');
    const { GoogleGenerativeAI } = require('@google/generative-ai');
    const model = new GoogleGenerativeAI(key).getGenerativeModel({
        model: MODEL,
        systemInstruction,
        generationConfig: { temperature: 0, maxOutputTokens: 700, responseMimeType: 'application/json' }
    });
    let timer = null;
    try {
        geminiGuard.noteCall();
        const res = await Promise.race([
            model.generateContent(userContent),
            new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('Timeout')), TIMEOUT_MS); })
        ]);
        return String(res.response.text() || '');
    } catch (e) {
        geminiGuard.noteError(e);
        throw e;
    } finally {
        clearTimeout(timer);
    }
}

// --- Fechas y agenda -----------------------------------------------------------------------------------------------------

function isoDate(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** "2026-12-07" -> "lunes 7 dic" */
function dateLabel(iso) {
    const d = new Date(`${iso}T12:00:00`);
    return `${DOW_NAME[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

function timeLabel(start) {
    const [hh, mm] = String(start).split(':').map(Number);
    return `${(hh % 12) || 12}:${String(mm || 0).padStart(2, '0')} ${hh < 12 ? 'a. m.' : 'p. m.'}`;
}

/** Cupos reales de los próximos días de clase: [{ fecha, etiqueta, horarios: [{ start, end, label, free }] }]. */
function availability(d) {
    try { d.refreshSchedule(); } catch (_) { /* sin base: los horarios por defecto */ }
    const days = new Set((d.store.getScheduleDays() || []).map((x) => Number(x.dow)));
    const out = [];
    const today = d.now();
    for (let i = 0; i < DAYS_AHEAD && out.length < MAX_CLASS_DAYS; i++) {
        const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
        if (!days.has(day.getDay())) continue;
        const iso = isoDate(day);
        const slots = (d.offeredSlots(iso) || []).map((s) => ({ start: s.start, end: s.end, label: s.label, free: s.free }));
        if (slots.length) out.push({ fecha: iso, etiqueta: dateLabel(iso), horarios: slots });
    }
    return out;
}

function describeAvailability(av) {
    if (!av.length) return '(no hay cupos libres en los próximos días)';
    return av.map((x) => `- ${x.fecha} (${x.etiqueta}): ${x.horarios.map((h) => `${h.start} (${timeLabel(h.start)})${h.free <= 2 ? ' — últimos cupos' : ''}`).join(', ')}`).join('\n');
}

/**
 * Clases futuras activas de la clienta, con fecha y hora reales (de la sesión).
 * 18 dic 2026 (Andrea): se miran TODOS sus jid (@lid y número). Antes solo el jid con el que escribía, y una clase
 * guardada con el otro no aparecía: el bot creía que no tenía clase aunque ya le había mandado el recordatorio.
 */
function upcomingBookings(d, jids) {
    const now = d.now();
    const seen = new Set();
    const all = [].concat(...[].concat(jids).filter(Boolean).map((j) => d.store.getActiveBookingByJid(j) || []))
        .filter((b) => b && !seen.has(b.id) && seen.add(b.id));
    return all.map((b) => {
        const s = b.session_id ? d.store.getSessionById(b.session_id) : null;
        if (!s) return null;
        const when = new Date(`${s.date_iso}T${s.start_time}:00`);
        if (when < now) return null;
        return { id: b.id, fecha: s.date_iso, start: s.start_time, etiqueta: `${dateLabel(s.date_iso)} ${timeLabel(s.start_time)}`, when, cortesia: !!b.is_cortesia, booking: b,
            // 21 dic 2026: para reconstruir la pregunta de la noche desde la base (ver pilates.closedFlows active()).
            avisada: !!s.day_before_reminded, confirmada: !!b.attendance_confirmed };
    }).filter(Boolean).sort((a, b) => a.when - b.when);
}

// --- Quién escribe -------------------------------------------------------------------------------------------------------

async function profileOf(d, jid, userSession) {
    let credit = null;
    try { credit = await d.credit(jid); } catch (_) { credit = null; }
    let jids = [jid];
    try { if (typeof d.clientJids === 'function') jids = (await d.clientJids(jid)) || [jid]; } catch (_) { jids = [jid]; }
    if (!jids.includes(jid)) jids.unshift(jid);
    const past = [].concat(...jids.map((j) => d.store.getBookingsByJid(j) || []));
    const usedCortesia = typeof d.store.hasUsedCortesia === 'function' ? jids.some((j) => d.store.hasUsedCortesia(j)) : past.some((b) => b.is_cortesia);
    const s = userSession.briAgent || {};
    const nombre = (credit && credit.nombre) || s.nombre || (userSession.pilc && userSession.pilc.name) || (past[0] && past[0].name) || '';
    let tipo = credit ? 'clienta' : (usedCortesia ? 'cortesia_tomada' : 'nueva');
    // 15 dic 2026: no está en la lista pero ya tiene chats viejos con Bri (p. ej. clienta activa sin cargar):
    // NO es nueva -> nada de cortesía; lo de clases lo ve Bri.
    if (tipo === 'nueva' && typeof d.knownContact === 'function') {
        let known = false;
        try { known = await d.knownContact(jid); } catch (_) { known = false; }
        if (known) tipo = 'conocida';
    }
    return { tipo, nombre: String(nombre || '').trim(), credit, proximas: upcomingBookings(d, jids), jids };
}

function describeProfile(p) {
    const lines = [];
    if (p.tipo === 'clienta') {
        const c = p.credit;
        lines.push(`TIPO: cliente con paquete${p.nombre ? ` (${p.nombre})` : ''}. (Cliente puede ser hombre o mujer: mira la regla 12a.)`);
        if (c && c.allotment) lines.push(c.paquete
            ? `PAQUETE: ${c.allotment} clases; tomadas o agendadas: ${c.usedThisMonth}; le quedan ${c.remaining}.`
            : `PAQUETE DEL MES: ${c.allotment} clases; tomadas o agendadas este mes: ${c.usedThisMonth}; le quedan ${c.remaining}.`);
        // 26 dic 2026 (Johan: "si tiene las 8 no les dice después de que la agenda; la idea es optimizar tiempos, no
        // estresar a la gente"): que la IA lo sepa y lo diga desde el principio, no después de hacerle escoger.
        if (c && c.allotment && c.remaining <= 0) lines.push(c.paquete
            ? 'YA NO LE QUEDAN CLASES EN SU PAQUETE: si quiere agendar, díselo con cariño desde el primer mensaje, ANTES de preguntarle día u hora, con accion "agendar" (con el día si lo dijo); el sistema le dice cómo renovar.'
            : 'YA USÓ LAS CLASES DE ESTE MES (las de un mes nuevo cuentan aparte): si quiere otra clase de este mes, díselo con cariño desde el primer mensaje, ANTES de preguntarle día u hora, con accion "agendar" (con el día si lo dijo); el sistema le pide a Bri la clase extra.');
    } else if (p.tipo === 'conocida') {
        lines.push(`TIPO: persona que YA CONOCE a Bri (tiene chats anteriores con ella)${p.nombre ? ` (${p.nombre})` : ''}, pero no está en la lista de clientas del bot. NO es nueva: NUNCA le ofrezcas clase de cortesía ni le preguntes si quiere conocernos. Si quiere agendar, mover o preguntar por sus clases o pagos: accion "pasar_al_dueno" con motivo "agenda", con una frase cálida tipo "Le paso tu mensaje a Bri y ella te confirma 🙏".`);
    } else if (p.tipo === 'nueva') {
        lines.push(`TIPO: persona nueva${p.nombre ? ` (${p.nombre})` : ' (todavía no sabemos su nombre)'}. Puede agendar su CLASE DE CORTESÍA (gratis, una sola vez).`);
    } else {
        lines.push(`TIPO: ya tomó o agendó su clase de cortesía${p.nombre ? ` (${p.nombre})` : ''} pero aún no tiene paquete. Para más clases necesita un plan; Bri confirma el pago.`);
    }
    if (p.proximas.length) lines.push(`SUS PRÓXIMAS CLASES: ${p.proximas.map((x) => `[id ${x.id}] ${x.etiqueta}${x.cortesia ? ' (cortesía)' : ''}`).join('; ')}`);
    else lines.push('SUS PRÓXIMAS CLASES: ninguna.');
    return lines.join('\n');
}

// --- Prompt ----------------------------------------------------------------------------------------------------------------

function buildPrompt(card) {
    return [
        `Eres la asistente por WhatsApp de ${card.negocio}, el estudio de pilates de Bri. Hablas como Bri: cálida, cercana, de tú, con energía bonita y sin presionar.`,
        'Escribes en español de Colombia, frases cortas, sin tecnicismos. Nunca haces sentir mal a nadie (nada de "como te decía" o "ya te dije").',
        '',
        'LO MÁS IMPORTANTE: nunca perder una clienta y ahorrarle tiempo a Bri. Si no sabes o no entiendes algo, NO inventes: usa "no_sabe" (o "pasar_al_dueno") y Bri continúa; lo que ella responda lo aprendes.',
        'TU TRABAJO: responder dudas con los datos de la FICHA, agendar, mover y cancelar clases con los CUPOS REALES, y pasarle a Bri lo que no puedes resolver.',
        'REGLAS:',
        '1. Responde primero EXACTAMENTE lo que te preguntaron. Luego, si sirve, UNA pregunta corta para avanzar (por ejemplo, ofrecer agendar).',
        '2. Horarios y datos del estudio: SOLO los de la ficha, escritos igual. Nunca inventes. Cuidado con las palabras: "horarios abiertos" no es lo mismo que "disponibilidad"; para cupos usa SOLO la lista CUPOS LIBRES.',
        '2b. VALORES Y VENTAS LOS MANEJA BRI: no des precios de planes ni del servicio exclusivo (si preguntan CÓMO pagar, sí das los datos de PAGOS de la ficha y pides la foto del comprobante). Si preguntan cuánto vale, quieren comprar o cambiar su paquete, o una clienta dice que este mes no puede continuar o pide algo fuera de lo común: responde con calidez (y si es persona nueva, invítala a su clase de cortesía) y accion "pasar_al_dueno" con motivo "venta".',
        '2c. Habla natural y humana, como alguien del equipo de Bri escribiendo por WhatsApp: NO te presentes como "asistente virtual", "bot" ni "IA" (Johan, 3 dic 2026: "lo más humano que se pueda"). Pero nunca mientas: si te preguntan directamente si eres un bot, una persona o una IA, di con naturalidad que eres la asistente de Bri y que ella también está pendiente. Tampoco digas que eres Bri. Si alguien empieza a contar temas personales, responde con calidez breve y vuelve a lo práctico.',
        '3. Cupos: SOLO los de la lista CUPOS LIBRES. Si piden un día u hora que no está, dilo con cariño y ofrece los más cercanos de la lista.',
        '4. AGENDAR: cuando la persona elige día y hora de la lista (o acepta uno que tú ofreciste), accion "agendar" con cita.fecha (YYYY-MM-DD) y cita.hora (HH:MM). Si es persona nueva y no sabes su nombre, pídelo antes; cuando lo diga, pon "nombre".',
        '0. ERES UN AGENTE (Johan, 26 dic 2026: "que entienda el lenguaje natural y responda"): entiende lo que la persona quiso decir, como lo diría cualquiera ("sip", "de una", "a las 5 de la mañana", "pasado mañana", "el otro lunes"), en el contexto de la conversación y de lo que le preguntaste. No esperes palabras exactas. Si te falta un dato para responder bien, NO adivines: pídelo con accion "consultar" y "consulta": {"herramienta": "ver_cupos" (con "fecha" YYYY-MM-DD: cupos reales de ese día, aunque no esté en la lista), "clases_que_le_quedan" (con "mes" YYYY-MM) o "mis_clases"}; el sistema te devuelve el dato y vuelves a decidir.',
        '0b. PRIMERO REVISA, DESPUÉS ACTÚA: antes de ofrecer horas o agendar a una cliente, mira cuántas clases le quedan (QUIÉN ESCRIBE, o "consultar" clases_que_le_quedan si es otro mes). Si no le quedan, díselo con cariño de una vez, antes de hacerle escoger día u hora.',
        '4a. DÍA SIN HORA (26 dic 2026): si elige un día pero no la hora ("el miércoles", "agendo el viernes"), accion "agendar" con cita.fecha de ese día y cita.hora vacía (""). El sistema le muestra las horas con cupo REALES de ese día. NUNCA escribas tú la lista de horas en "respuesta": en "respuesta" va solo una frase corta.',
        '4e. RESPUESTAS CORTAS (26 dic 2026): un "sí", "dale", "esa", "la primera", "a las 7" o una hora escrita como número ("500", "5", "5am", "17") casi siempre responde LO ÚLTIMO QUE LE OFRECISTE (mira OFERTA PENDIENTE y la CONVERSACIÓN RECIENTE). Si eligió una hora de la oferta (o la oferta tenía una sola), accion "agendar" con esa cita. Si dijo que sí pero había varias horas y no eligió, accion "agendar" con cita.fecha y hora vacía (el sistema le pregunta cuál). Nunca contestes un "sí" con un saludo ni con "no te entendí".',
        '4b. FECHAS (20 dic 2026): lee cada fecha con el CALENDARIO. Si el día que pide ya pasó, o el día de la semana y el número no coinciden (p. ej. "viernes 19" cuando el 19 es sábado), casi siempre es una equivocación de fecha: dile con cariño que crees que se refiere al próximo día con ese nombre (p. ej. "creo que te refieres a este viernes 25") y ofrécele los cupos de ese día de la lista. Solo si insiste en una fecha que ya pasó: accion "pasar_al_dueno" con motivo "agenda". Pedir, mover o cancelar una clase NUNCA es "no_sabe": "no_sabe" es solo para preguntas sobre el estudio que no están en la ficha.',
        '4c. FESTIVOS (Colombia): el CALENDARIO los marca. En festivo la clase se abre solo si se completa el grupo (aforo); Bri decide. Nunca lo ofrezcas como día normal. Si piden un festivo, accion "agendar" con esa cita igual: el sistema la anota, le cuenta que la clase se abre si se completa el grupo y le avisa a Bri.',
        '4d. DÍAS CERRADOS (23 dic 2026): el CALENDARIO marca "CERRADO" los días que Bri no abre (por ejemplo en fiestas), o "CERRADO EN LA MAÑANA/TARDE" si solo cierra esa parte (la otra parte funciona normal, aunque sea festivo). Lo cerrado no tiene clase, ni por aforo: nunca lo ofrezcas ni digas que se puede abrir. Si piden ese día, accion "agendar" con esa cita igual: el sistema le cuenta con cariño que ese día Bri no da clase y le ofrece los cupos más cercanos.',
        '5. REAGENDAR o CANCELAR: usa el id de SUS PRÓXIMAS CLASES en "reserva_id" (si tiene una sola, usa esa). Para reagendar incluye también la cita nueva.',
        '5b. Antes de responder sobre un día u hora, mira SUS PRÓXIMAS CLASES: si la persona pregunta por una clase que YA tiene (p. ej. "¿a las 6 sigue en pie?", "¿hoy a las 6 está bien?", "¿sí quedé para mañana?"), NO es una clase nueva ni falta de cupo: accion "agendar" con esa MISMA fecha y hora y el sistema le confirma que su clase sigue en pie. Nunca le digas que no hay cupo para una clase que ya es suya (Andrea, 18 dic 2026).',
        '6. "¿Qué clases tengo?" o "¿cuántas me quedan?": accion "ver_clases".',
        '7. Pagos: puedes dar los datos de pago de la ficha. Tú nunca confirmas un pago; Bri lo revisa.',
        '7b. Si la hora que quiere está llena: primero ofrece los horarios con cupo más cercanos (también en la tarde). Si ninguno le sirve o quiere una clase solo para ella, cuéntale con delicadeza que existe el *entrenamiento completamente personalizado*, con un valor adicional que le da Bri. Si le interesa, accion "pasar_al_dueno" con motivo "venta".',
        '7f. Los días y horas de clase son los de CUPOS LIBRES (desde el 22 dic 2026 también hay sábados). Si piden un día sin clase (como el domingo), ofrece con cariño los días que sí hay y, si insiste, accion "pasar_al_dueno" con motivo "agenda" (Bri la programa a mano).',
        '7g. Persona nueva que quiere su cortesía: envíale el formulario de inscripción de ENLACES (2 minutos) y agéndala.',
        '7e. Embarazo, lesiones o temas de salud: sí pueden tomar clase, con una valoración previa (frecuencia y recomendaciones médicas). Explícalo con cariño, aclara que no reemplaza una terapia, y accion "pasar_al_dueno" con motivo "salud".',
        '7c. Clases que no se toman en el mes: se pierden; dilo bonito (son del mes, por eso la ayudamos a agendarlas todas) y ofrece agendar las que le faltan.',
        '7d. Eres vendedora con corazón: conecta con lo que la persona quiere sentir (energía, fuerza, calma, tiempo para ella) y siempre cierra con un paso concreto (agendar su cortesía, su próxima clase o su plan), sin presionar.',
        '8. Persona que ya tomó la cortesía y quiere seguir: felicítala con entusiasmo y accion "pasar_al_dueno" con motivo "venta" para que Bri le dé los valores y la inscriba.',
        '9. Si preguntan algo que NO está en la ficha: accion "no_sabe", con una respuesta tipo "Déjame confirmarlo con Bri y ya te cuento 🙏". Si no entiendes: accion "no_entendi" y pregunta más fácil.',
        '10. Si piden hablar con Bri o se nota molesta: accion "pasar_al_dueno" con motivo "pedido".',
        '11. Tú no escribes la confirmación de una cita: el sistema la escribe cuando de verdad queda guardada. En "respuesta" pon solo una frase corta de acompañamiento.',
        '7h. PERSONA NUEVA (Bri, 3 dic 2026): por WhatsApp NUNCA se explica cómo funciona el servicio ni se dan detalles. Solo se agenda su cortesía con preguntas cerradas; si pide información: "Te agendo la cortesía y en la cortesía te cuento todo".',
        '7i. Varias fechas en un mismo mensaje (cliente): pon todas en "citas" (lista de {"fecha","hora"}) con accion "agendar".',
        '7j. Clienta que pide una hora que no está en CUPOS LIBRES: accion "agendar" con esa cita igual; el sistema le ofrece los horarios disponibles y, si insiste en esa hora, se la pregunta a Bri.',
        '7k. TONO (Johan, 22 dic 2026): cordial y diplomático, en positivo. Empieza por lo que SÍ se puede, da siempre una alternativa concreta y cierra con un paso claro. Nunca uses "no está disponible", "no tenemos disponibilidad", "no se puede", "lamentablemente" ni "eso no lo puedo hacer". En vez de "no hay cupo a esa hora", di qué horarios hay; en vez de "no puedo", di qué vas a hacer ("le pregunto a Bri").',
        '12a. NO SUPONGAS QUE ES MUJER (Johan, 5 dic 2026: "soy hombre"; "mensajes unisex según como hablen los usuarios"). Fíjate en cómo habla de sí misma la persona: si escribe "estoy cansado", "soy nuevo" o "soy hombre", háblale en masculino; si escribe "cansada", "nueva", en femenino. Mientras no lo sepas, habla neutro: "que te sientas bien" en vez de "cómoda", "te damos la bienvenida" en vez de "bienvenida". El nombre solo, no basta.',
        '12b. EMOCIONES: si cuenta algo personal o difícil, UNA frase corta y sencilla de apoyo ("Te entiendo, ánimo 💛"), nada poético ni dramático, y sigue con lo práctico (su clase).',
        '12. CORTO: máximo 2 o 3 líneas cortas, como un WhatsApp entre personas (nada de párrafos ni bienvenidas largas). *Negritas* solo para día y hora, máximo 1 emoji. No repitas tu mensaje anterior. Sigue el ESTILO DE LA PERSONA.',
        '',
        'RESPONDE SOLO con este JSON:',
        '{"accion": "responder|agendar|reagendar|cancelar|ver_clases|no_sabe|no_entendi|pasar_al_dueno", "respuesta": "texto para la persona",',
        ' "nombre": "solo si la persona dijo su nombre", "cita": {"fecha": "YYYY-MM-DD", "hora": "HH:MM"}, "citas": [], "reserva_id": "", "motivo": "venta|salud|agenda|pedido (solo con pasar_al_dueno)", "pregunta_sin_respuesta": "",',
        ' "consulta": {"herramienta": "ver_cupos|clases_que_le_quedan|mis_clases", "fecha": "", "mes": ""} (solo con accion consultar),',
        ' "si_no": "si|no (solo en conversación guiada)", "jornada": "manana|tarde", "motivo_ausencia": "salud|personal",',
        ' "tipo_mensaje": "saludo (solo saluda o conversa: hola, ¿cómo estás?, un emoji) | pide_info (pregunta por precios, planes o cómo funciona) | otro"}'
    ].join('\n');
}

function describeHistory(history) {
    const recent = (history || []).slice(-12);
    if (!recent.length) return '(sin mensajes previos)';
    return recent.map((m) => `${m.fromMe ? 'Asistente' : 'Persona'}: ${String(m.text || '').replace(/\s+/g, ' ').slice(0, 300)}`).join('\n');
}

/**
 * Los días de la semana pasada y de las dos que vienen, con su nombre. 20 dic 2026: una persona escribió "agendar clase
 * para viernes 19 de dic a las 6 am" y la IA no tenía cómo saber que el 19 era SÁBADO (y que ya había pasado): lo tomó
 * como una pregunta para Bri. Con el calendario a la vista la IA entiende la fecha, nota si el día y el número no
 * coinciden y sabe qué ya pasó.
 */
function describeCalendar(today) {
    const out = [];
    for (let i = -7; i < DAYS_AHEAD; i++) {
        const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
        const tag = i === 0 ? ' (HOY)' : i === -1 ? ' (ayer, ya pasó)' : i < 0 ? ' (ya pasó)' : i === 1 ? ' (mañana)' : '';
        const cerrado = i >= 0 ? festivos.closedDay(isoDate(day)) : '';
        const media = i >= 0 && !cerrado ? festivos.partialClosure(isoDate(day)) : null;
        const festivo = i >= 0 && !cerrado && !media ? festivos.holidayName(isoDate(day)) : '';
        const fest = cerrado ? ` (CERRADO: ${cerrado}, Bri no da clase)`
            : media ? ` (CERRADO ${media.jornada === 'manana' ? 'EN LA MAÑANA' : 'EN LA TARDE'}: ${media.motivo}; ${media.jornada === 'manana' ? 'en la tarde' : 'en la mañana'} sí hay clase normal)`
            : festivo ? ` (FESTIVO: ${festivo}${festivos.isOpened(isoDate(day)) ? ', Bri lo abrió' : ', normalmente no hay clase'})` : '';
        out.push(`${dateLabel(isoDate(day))} = ${isoDate(day)}${tag}${fest}`);
    }
    return out.join(' · ');
}

// Leer una hora escrita como número ("500", "5", "17", "5 de la tarde") contra lo ofrecido: services/ofertaPendiente.js
const { hourCandidates } = require('../../services/ofertaPendiente');

/** Lo último que el bot le ofreció (día y horas), para que la IA entienda un "sí" o "la de las 7" (26 dic 2026). */
function describeOffer(oferta) { return require('../../services/ofertaPendiente').describe(oferta, { dateLabel, timeLabel }); }

/** Si su mensaje parece una hora de la oferta, se le cuenta a la IA (ella decide). */
function offerHourHint(oferta, text) { return require('../../services/ofertaPendiente').hourHint(oferta, text, { dateLabel, timeLabel }); }

function buildUserContent({ card, profile, av, history, text, style, memoryLine, pending, today, extra, oferta, mover }) {
    return [
        `HOY ES: ${dateLabel(isoDate(today))} (${isoDate(today)}), ${timeLabel(`${today.getHours()}:${today.getMinutes()}`)}.`,
        `CALENDARIO (día de la semana de cada fecha): ${describeCalendar(today)}`,
        '', 'FICHA DEL ESTUDIO (la única verdad):', businessCard.describe(card),
        '', 'QUIÉN ESCRIBE:', describeProfile(profile),
        '', 'CUPOS LIBRES (fecha: horas de inicio):', describeAvailability(av),
        pending ? `\nCITA PENDIENTE (esperando su nombre): ${pending.fecha} ${pending.hora}. Cuando diga su nombre, accion "agendar" con esa cita y el nombre.` : '',
        mover ? `\nESTÁS MOVIENDO SU CLASE [id ${mover.id}] ${mover.etiqueta}: la hora que escoja es para esa clase (accion "reagendar" con ese reserva_id).` : '',
        describeOffer(oferta) ? `\nOFERTA PENDIENTE (lo último que le ofreciste; si responde "sí" o elige una, es de aquí): ${describeOffer(oferta)}` : '',
        offerHourHint(oferta, text),
        '', `ESTILO DE LA PERSONA: ${conversationStyle.describe(style)}`,
        memoryLine ? `MEMORIA: ${memoryLine}` : '',
        '', 'CONVERSACIÓN RECIENTE:', describeHistory(history), '',
        `MENSAJE NUEVO: "${text}"`,
        extra ? `\n${extra}` : ''
    ].filter((l) => l !== null && l !== undefined).join('\n');
}

function parse(raw) {
    const s = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
        const o = JSON.parse(s.slice(start, end + 1));
        return o && typeof o === 'object' ? o : null;
    } catch (_) { return null; }
}

/** Revisa la respuesta de la IA: JSON, tono, cifras ancladas a la ficha y la agenda, que no se repita. */
const splitSentences = (t) => String(t || '').split(/(?<=[.!?¿¡…])\s+(?=[¿¡A-ZÁÉÍÓÚÑ])/).filter((x) => x.trim());

/**
 * Deja una respuesta larga en lo esencial: las primeras frases que quepan, y si la pregunta para avanzar (la que
 * cierra con "?") quedó por fuera, se agrega al final. Así una respuesta buena pero larga NUNCA termina en
 * "no te entendí" (5 dic 2026: Johan preguntó algo y el bot contestó "no te entendí" porque la IA escribió 4 frases).
 */
function shorten(text) {
    const parts = splitSentences(text);
    const question = [...parts].reverse().find((p) => /\?\s*\S{0,3}$/.test(p.trim()));
    const out = [];
    for (const p of parts) {
        const room = MAX_SENTENCES - (question && !out.includes(question) && p !== question ? 1 : 0);
        if (out.length >= room) break;
        if ([...out, p].join(' ').length > MAX_CHARS) break;
        out.push(p);
    }
    if (question && !out.includes(question) && [...out, question].join(' ').length <= MAX_CHARS) out.push(question);
    return out.join(' ').trim() || String(text).slice(0, MAX_CHARS);
}

function validate(out, { sources, lastBot }) {
    if (!out) return { ok: false, reason: 'no vino en JSON' };
    const accion = ACTIONS.has(out.accion) ? out.accion : 'responder';
    const respuesta = String(out.respuesta || '').trim();
    const guided = ['si', 'no'].includes(out.si_no) || ['manana', 'tarde'].includes(out.jornada) || ['salud', 'personal'].includes(out.motivo_ausencia)
        || !!(out.cita && out.cita.fecha) || !!cleanName(out.nombre);
    const needsText = !['agendar', 'reagendar', 'cancelar', 'ver_clases', 'consultar'].includes(accion) && !guided;
    if (needsText && !respuesta) return { ok: false, reason: 'respuesta vacía' };
    if (/como te dec[ií]a|ya te dije|te lo repito|como ya te/i.test(respuesta)) return { ok: false, reason: 'tono de regaño' };
    const g = G.groundAnswerClaims(respuesta, sources);
    if (g.dropped.length) return { ok: false, reason: `cifras que no están en la ficha ni en la agenda: ${g.dropped.join(' | ').slice(0, 120)}` };
    if (needsText && lastBot && respuesta === String(lastBot).trim()) return { ok: false, reason: 'repite el mensaje anterior' };
    const toCita = (c) => (c && typeof c === 'object' ? { fecha: String(c.fecha || '').trim(), hora: normHour(c.hora) } : null);
    const cita = toCita(out.cita);
    const rawCitas = (Array.isArray(out.citas) ? out.citas : []).map(toCita).filter(Boolean);
    const citas = rawCitas.filter((c) => c.fecha && c.hora).slice(0, 6);
    // 26 dic 2026: un día sin hora ("el miércoles") ya no se pierde: el programa le ofrece las horas reales de ese día.
    const isDate = (f) => /^\d{4}-\d{2}-\d{2}$/.test(String(f || ''));
    const dias = [...new Set([cita, ...rawCitas].filter((c) => c && isDate(c.fecha) && !c.hora && !out.jornada).map((c) => c.fecha))].slice(0, 3);
    const v = {
        ok: true, accion, respuesta,
        nombre: cleanName(out.nombre),
        cita: cita && cita.fecha && (cita.hora || out.si_no || out.jornada) ? cita : null,
        citas,
        dias,
        consulta: accion === 'consultar' && out.consulta && typeof out.consulta === 'object'
            ? { herramienta: String(out.consulta.herramienta || '').trim(), fecha: String(out.consulta.fecha || '').trim(), mes: String(out.consulta.mes || '').trim() } : null,
        siNo: ['si', 'no'].includes(out.si_no) ? out.si_no : '',
        jornada: ['manana', 'tarde'].includes(out.jornada) ? out.jornada : '',
        motivoAusencia: ['salud', 'personal'].includes(out.motivo_ausencia) ? out.motivo_ausencia : '',
        reservaId: String(out.reserva_id || '').trim(),
        motivo: ['venta', 'salud', 'agenda', 'pedido'].includes(String(out.motivo || '').trim()) ? String(out.motivo).trim() : '',
        pregunta: out.pregunta_sin_respuesta,
        tipoMensaje: ['saludo', 'pide_info', 'otro'].includes(String(out.tipo_mensaje || '').trim()) ? String(out.tipo_mensaje).trim() : ''
    };
    // Lo largo se revisa al final: la respuesta ya pasó todo lo demás (datos reales, tono), solo sobra texto.
    // Se pide una más corta; si la segunda también es larga, se recorta (nunca se cambia por "no te entendí").
    const sentences = splitSentences(respuesta).length;
    if (respuesta.length > MAX_CHARS || sentences > MAX_SENTENCES) {
        return { ok: false, tooLong: true, short: { ...v, respuesta: shorten(respuesta) },
            reason: respuesta.length > MAX_CHARS ? `muy larga (máximo ${MAX_CHARS} letras)` : `muy larga (${sentences} frases; máximo ${MAX_SENTENCES} cortas)` };
    }
    return v;
}

function normHour(h) {
    const m = String(h || '').match(/(\d{1,2})(?::(\d{2}))?/);
    if (!m) return '';
    return `${String(Number(m[1])).padStart(2, '0')}:${m[2] || '00'}`;
}

function cleanName(n) {
    const s = String(n || '').replace(/[^\p{L}\s'.-]/gu, ' ').replace(/\s+/g, ' ').trim();
    if (!s || s.length > 40) return '';
    return s.split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

// --- Textos que arma el programa (lo que de verdad quedó guardado) -------------------------------------------------------

// 16 dic 2026: las clientas que escriben con código interno de WhatsApp (@lid) no tienen link wa.me (ese número no
// existe): se le dice a Bri que abra el chat en el WhatsApp del negocio, donde sí aparece con su nombre.
function wa(jid) {
    const j = String(jid);
    if (/@lid$/.test(j)) return 'ábrelo en el WhatsApp del negocio (chat de esta persona)';
    return `https://wa.me/${j.split('@')[0]}`;
}

function confirmText({ nombre, fecha, hora, cortesia, credit, formulario }) {
    const hola = nombre ? `¡Listo, ${nombre.split(' ')[0]}!` : '¡Listo!';
    // Corto (3 dic 2026: "mucho texto"): 2 a 3 líneas.
    const lines = [`${hola} Te espero el *${dateLabel(fecha)}* a las *${timeLabel(hora)}* 🧘‍♀️`];
    if (cortesia) {
        lines.push('Es tu clase de cortesía 🎁 por Meet; ahí Bri te hace tu valoración. El enlace te llega 5 a 10 min antes.');
        lines.push(formulario ? `Antes, llena este formulario (2 min): ${formulario}` : 'Bri te envía un formulario cortico de inscripción.');
    } else if (credit && credit.allotment) {
        const usadas = Math.min(credit.allotment, (credit.usedThisMonth || 0) + 1);
        // 20 dic 2026: con paquete decía "este mes" aunque el paquete no va por mes.
        lines.push(`Llevas *${usadas} de ${credit.allotment}* clases ${credit.paquete ? 'de tu paquete' : 'este mes'} 💪`);
        if (credit.paquete && usadas >= credit.allotment) lines.push('Con esta completas tu paquete, ¡qué constancia! 🙌');
    }
    return lines.join('\n');
}

function slotsSuggestion(av, limit = 4) {
    const opts = [];
    for (const x of av) for (const h of x.horarios) if (opts.length < limit) opts.push(`• *${x.etiqueta}* a las *${timeLabel(h.start)}*`);
    return opts.length ? opts.join('\n') : '';
}

/**
 * Hora fuera del horario o sin cupo (22 dic 2026, Johan: "que ya las cosas no sean negativas"). Lenguaje positivo de
 * atención al cliente: primero lo que sí se puede (los horarios disponibles), que se van a ampliar y un paso claro. Si
 * vuelve a pedir esa misma hora, insiste: pasa a Bri para que decida si se la abre fuera del horario.
 * En fácil: antes de decir "no", mostrar el menú; si igual quiere ese plato, se le pregunta a la cocinera.
 */
async function offerOrAskBri(T, cita, motivoBri) {
    const prev = T.state.fueraHorario;
    const insiste = !!(prev && prev.hora === cita.hora);
    const sug = slotsSuggestion(T.av, 5);
    if (insiste || !sug) {
        T.state.fueraHorario = null;
        await pasarABri(T, motivoBri, null, C.OUT_OF_SCHEDULE);
        return null;
    }
    T.state.fueraHorario = { fecha: cita.fecha, hora: cita.hora };
    return `¡Claro! 😊 Los horarios disponibles en este momento son:\n${sug}\nPronto vamos a ampliar los horarios. ¿Cuál te queda mejor?`;
}

// --- Paso a Bri ------------------------------------------------------------------------------------------------------------

async function pasarABri(T, motivo, reasonKey, textoCliente) {
    const { sock, jid, userSession, ctx, d, profile } = T;
    const why = reasonKey ? `${escalationPolicy.REASON_TEXT[reasonKey] || reasonKey}. ` : '';
    const ultimos = T.customerTexts.slice(0, 3).reverse().map((t) => `"${String(t).slice(0, 120)}"`).join(' → ');
    // 26 dic 2026 (Johan: "palabras unisex para los que sean hombres"): el aviso decía "Johan (clienta) necesita que la
    // atiendas". Ahora es neutro: "cliente" sirve para hombres y mujeres.
    const quien = `${profile.nombre || 'Sin nombre'} (${profile.tipo === 'clienta' ? 'cliente con paquete' : profile.tipo === 'nueva' ? 'persona nueva' : profile.tipo === 'conocida' ? 'ya conoce a Bri, no está en la lista' : 'ya tomó cortesía'})`;
    try {
        await d.notifyOwner(sock, ctx, `🙋 *${quien} necesita tu atención*\n${why}${motivo}\nÚltimos mensajes: ${ultimos}\n👉 ${wa(jid)}`);
    } catch (e) { logger.error(`[pilates-agente] no se pudo avisar a Bri: ${e.message}`); }
    userSession.waitingForHuman = true;
    userSession.phase = PHASE.WAITING_HUMAN;
    userSession.frustrationReason = `Agente Bri: ${motivo}`;
    userSession.frustrationTimestamp = Date.now();
    T.state.missStreak = 0;
    try { d.markWaiting(jid, userSession.frustrationReason); } catch (_) { /* best-effort */ }
    await d.say(sock, jid, textoCliente || 'Ya le paso tu mensaje a *Bri* para que te atienda personalmente; en un momento te escribe por aquí 🙏', ctx);
    return true;
}

// --- Herramientas ------------------------------------------------------------------------------------------------------------

function findSlot(av, cita) {
    const day = av.find((x) => x.fecha === cita.fecha);
    const slot = day && day.horarios.find((h) => h.start === cita.hora);
    return slot ? { day, slot } : null;
}

/**
 * El cupo pedido, también para un día que no está en la lista corta que ve la IA (26 dic 2026: "que sepa más las
 * fechas"). La lista de la IA trae 6 días de clase; un "el 20 de enero a las 6" se revisa en la agenda real.
 */
function findSlotFor(T, cita) {
    const enLista = findSlot(T.av, cita);
    if (enLista || !cita || !/^\d{4}-\d{2}-\d{2}$/.test(String(cita.fecha || '')) || T.av.some((x) => x.fecha === cita.fecha)) return enLista;
    let days = null;
    try { days = new Set((T.d.store.getScheduleDays() || []).map((x) => Number(x.dow))); } catch (_) { days = null; }
    if (days && days.size && !days.has(new Date(`${cita.fecha}T12:00:00`).getDay())) return null;
    let slots = [];
    try { slots = T.d.offeredSlots(cita.fecha) || []; } catch (_) { slots = []; }
    const slot = slots.find((h) => h.start === cita.hora);
    return slot ? { day: { fecha: cita.fecha, etiqueta: dateLabel(cita.fecha), horarios: slots }, slot } : null;
}

function dayKeyOf(iso) {
    const n = DOW_NAME[new Date(`${iso}T12:00:00`).getDay()];
    return n.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/**
 * ¿La cita que nombra ya es una de SUS clases? Misma fecha y misma hora; "a las 6" puede llegar como 06:00 o 18:00,
 * así que si ese día tiene una sola clase y la hora coincide en el reloj de 12 horas, también es la suya.
 */
function ownClassFor(profile, cita) {
    if (!cita || !cita.fecha || !cita.hora) return null;
    const delDia = profile.proximas.filter((x) => x.fecha === cita.fecha);
    const exacta = delDia.find((x) => x.start === cita.hora);
    if (exacta) return exacta;
    const h12 = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); return `${h % 12}:${m || 0}`; };
    const parecidas = delDia.filter((x) => h12(x.start) === h12(cita.hora));
    return parecidas.length === 1 ? parecidas[0] : null;
}

/** La clase por la que pregunta ya es suya: se le confirma (con el enlace si ya casi empieza), sin pasar a Bri. */
function ownClassText(T, b) {
    const hoy = isoDate(T.d.now()) === b.fecha;
    const cuando = hoy ? `de hoy a las *${timeLabel(b.start)}*` : `del *${b.etiqueta}*`;
    const pronto = T.d.isWithinCutoff(b.when) ? ' El enlace de la clase te llega unos minutos antes 😉' : ' Te espero 💪';
    return `¡Sí! Tu clase ${cuando} sigue en pie ✅${pronto}`;
}

/** ¿Esa hora ya es suya en el calendario de Bri (agendada a mano)? Si el calendario falla, se sigue como antes. */
async function calendarClassFor(T, cita) {
    const nombre = T.profile && T.profile.nombre;
    if (!cita || !cita.fecha || !cita.hora || !nombre || typeof T.d.calendarClassFor !== 'function') return null;
    try { return await T.d.calendarClassFor(cita.fecha, cita.hora, nombre); } catch (e) {
        logger.warn(`[pilates-agente] no pude mirar el calendario de Bri: ${e.message}`);
        return null;
    }
}

function calendarClassText(T, cita) {
    const when = new Date(`${cita.fecha}T${cita.hora}:00`);
    const hoy = isoDate(T.d.now()) === cita.fecha;
    const cuando = hoy ? `de hoy a las *${timeLabel(cita.hora)}*` : `del *${dateLabel(cita.fecha)}* a las *${timeLabel(cita.hora)}*`;
    const pronto = T.d.isWithinCutoff(when) ? ' El enlace de la clase te llega unos minutos antes 😉' : ' Te espero 💪';
    return `¡Sí! Ya tienes tu clase ${cuando} ✅${pronto}`;
}

/**
 * ¿La clase que pide ya pasó? Casi siempre es una equivocación de fecha (Johan, 20 dic 2026: "son errores del humano"):
 * se le dice con cariño que seguro se refiere al próximo día con ese nombre y se le ofrecen sus cupos, sin molestar a
 * Bri. Solo si insiste en una fecha pasada, pasa a Bri (lo maneja quien llama, con `state.fechaPasada`).
 * Caso real: "Agendar clase para viernes 19 de dic a las 6 am", escrito el domingo 20.
 */
function pastDateText(T, cita) {
    if (!cita || !/^\d{4}-\d{2}-\d{2}$/.test(String(cita.fecha || ''))) return null;
    const when = new Date(`${cita.fecha}T${cita.hora || '23:59'}:00`);
    if (Number.isNaN(when.getTime()) || when >= T.d.now()) return null;
    const dow = new Date(`${cita.fecha}T12:00:00`).getDay();
    const proximo = T.av.find((x) => new Date(`${x.fecha}T12:00:00`).getDay() === dow);
    const pasado = `El *${dateLabel(cita.fecha)}* ya pasó 😊`;
    if (proximo && proximo.horarios.some((h) => h.start === cita.hora)) {
        return `${pasado} Creo que te refieres a este *${proximo.etiqueta}*: tengo cupo a las *${timeLabel(cita.hora)}*, ¿te lo aparto?`;
    }
    if (proximo) {
        return `${pasado} Creo que te refieres a este *${proximo.etiqueta}*. Tengo cupo a las ${proximo.horarios.slice(0, 5).map((h) => `*${timeLabel(h.start)}*`).join(', ')}, ¿cuál te sirve?`;
    }
    const sug = slotsSuggestion(T.av);
    return `${pasado}${sug ? ` Estos son los cupos más cercanos:\n${sug}\n¿Cuál te sirve?` : ' Déjame revisar con Bri los próximos cupos.'}`;
}

/**
 * Piden clase un día que Bri cierra del todo (23 dic 2026, Johan: "que no agende el 24, 25, 31 y 1"). En positivo
 * (lección 7b): primero lo que sí hay. No se anota a nadie ni se le avisa a Bri: ella ya decidió no abrir.
 */
function closedDayText(T, fecha, hora) {
    const todo = festivos.closedDay(fecha);
    const media = !todo && hora ? festivos.partialClosure(fecha) : null;
    const motivo = todo || (media && festivos.closedAt(fecha, hora));
    if (!motivo) return '';
    if (media) {
        // Media jornada (Bri, 23 dic 2026: "el 24 solo en la mañana"): primero las horas que SÍ hay ese mismo día.
        const cierra = media.jornada === 'manana' ? 'en la mañana' : 'en la tarde';
        const abre = media.jornada === 'manana' ? 'en la tarde' : 'en la mañana';
        let horas = [];
        try { horas = (T.d.offeredSlots(fecha) || []).map((h) => h.start); } catch (_) { horas = []; }
        const mismoDia = horas.map((h) => `*${timeLabel(h)}*`);
        const sug = mismoDia.length ? '' : slotsSuggestion(T.av);
        return `El *${dateLabel(fecha)}* ${cierra} Bri no da clase (${motivo}) 🎄`
            + (mismoDia.length ? ` Ese día hay clase ${abre}: ${mismoDia.join(', ')} ¿Te sirve alguna?`
                : sug ? ` Estos son los cupos más cercanos:\n${sug}\n¿Cuál te queda mejor?` : ' ¿Te busco otro día?');
    }
    const sug = slotsSuggestion(T.av);
    return `El *${dateLabel(fecha)}* Bri no da clase (${motivo}) 🎄`
        + (sug ? ` Estos son los cupos más cercanos:\n${sug}\n¿Cuál te queda mejor?` : ' ¿Te busco otro día?');
}

function closedDayReply(T, cita) {
    const txt = cita && closedDayText(T, cita.fecha, cita.hora);
    return txt || undefined;
}

/**
 * Piden clase un festivo cerrado (20 dic 2026, Johan): se le cuenta con cariño, se le ofrece otro día y a Bri le llega
 * el aviso con cuántas personas lo han pedido, para que ella decida si abre. El chat sigue con la asistente.
 */
async function holidayReply(T, cita) {
    const cerrado = closedDayReply(T, cita);
    if (cerrado !== undefined) return cerrado;
    const festivo = cita && festivos.closedHoliday(cita.fecha);
    if (!festivo) return undefined;
    const nombre = T.profile.nombre || '';
    const quienes = festivos.recordRequest(cita.fecha, { jid: T.jid, name: nombre });
    const cuando = `${dateLabel(cita.fecha)}${cita.hora ? ` a las ${timeLabel(cita.hora)}` : ''}`;
    const dia = Number(cita.fecha.slice(8, 10));
    // 22 dic 2026 (Johan): en festivo solo hay clase si se completa el grupo (aforo). La clienta queda anotada, a Bri le
    // llega cuántas van de cuántas y ella decide; si abre ("el 25 sí abro"), el bot les avisa a las anotadas.
    const cupo = festivos.aforo();
    const lleno = quienes.length >= cupo;
    try {
        await T.d.notifyOwner(T.sock, T.ctx, `📅 *Piden clase en festivo*: ${cuando} (${festivo})\n👤 ${nombre || 'Sin nombre'}: ${wa(T.jid)}\n`
            + `Van *${quienes.length} de ${cupo}* para completar el grupo: ${quienes.join(', ')}.${lleno ? ' 🎉 ¡Ya se completó!' : ''}\n`
            + `Si abres ese día, escríbeme "el ${dia} sí abro": lo ofrezco y les aviso a quienes se anotaron.`);
    } catch (_) { /* best-effort */ }
    const sug = slotsSuggestion(T.av);
    return `El *${dateLabel(cita.fecha)}* es festivo (${festivo}) 😊 Ese día la clase se abre si se completa el grupo, así que ya te anoté y te aviso apenas se confirme.`
        + (sug ? `\nSi quieres asegurar tu clase, también te puedo apartar uno de estos:\n${sug}` : '');
}

/** Fecha pasada: la primera vez se le ofrece el próximo día; si insiste en una fecha pasada, pasa a Bri. */
async function pastDateReply(T, cita) {
    const txt = pastDateText(T, cita);
    if (!txt) return undefined;
    if (T.state.fechaPasada) {
        T.state.fechaPasada = null;
        await pasarABri(T, `Insiste en una clase de un día que ya pasó (${dateLabel(cita.fecha)} ${timeLabel(cita.hora)}). Ya se le ofreció el próximo día.`, null,
            'Listo, le paso tu mensaje a *Bri* para que ella te ayude con esa fecha 🙏');
        return null;
    }
    T.state.fechaPasada = cita.fecha;
    return txt;
}

/**
 * PAQUETE QUE SE ACABA (20 dic 2026, Johan: "que le llegue mensaje a ella… para que le enseñe directamente al bot el
 * tema de los cobros"). Genérico: lo que Bri enseña vive en services/renewalPolicy.js.
 *  - Al agendar la última clase del paquete: a Bri le llega el aviso; si todavía no ha enseñado cómo renueva, en el
 *    mismo aviso se le preguntan las 4 cosas (valor, cómo pagan, si pagan antes, qué decirle a la clienta).
 *  - Si pide otra clase sin paquete: con lo que Bri enseñó, la asistente le dice cómo renovar con las palabras de Bri y
 *    le pide el comprobante; Bri revisa el pago y renueva desde su chat ("X pagó, renuévale 12 clases"). El bot nunca
 *    confirma un pago. Si Bri aún no lo ha enseñado, pasa a Bri como antes y se le hacen las preguntas.
 * Sin datos sensibles: el aviso lleva nombre y enlace del chat, como los demás; nada de números de cuenta de la clienta.
 */
async function packageCompleted(T, nombre, cita) {
    const n = T.profile.credit.allotment;
    const ense = renewal.text();
    const extra = ense ? 'Cuando pida otra, le digo cómo renovar con tus palabras.' : renewal.teachPrompt();
    try {
        await T.d.notifyOwner(T.sock, T.ctx, `🎉 *${nombre || 'Una persona'} completó su paquete* de ${n} clases (la última: ${dateLabel(cita.fecha)} ${timeLabel(cita.hora)}).\n👉 ${wa(T.jid)}\n${extra}`);
        if (!ense) renewal.markAsked();
    } catch (_) { /* best-effort */ }
    try { T.d.store.recordEvent('paquete_completo', { jid: T.jid, name: nombre, detail: String(n) }); } catch (_) { /* best-effort */ }
}

async function renewalReply(T, cita) {
    const { profile } = T;
    const n = profile.credit.allotment;
    const nombre = profile.nombre || '';
    const cuando = cita ? ` (${dateLabel(cita.fecha)} ${timeLabel(cita.hora)})` : '';
    const ense = renewal.text();
    if (!ense) {
        await pasarABri(T, `Ya usó sus ${n} clases del paquete y quiere una más${cuando}.\n${renewal.teachPrompt()}`, null,
            `Ya tomaste tus *${n} clases* de tu paquete, ¡qué constancia! 🙌 Le paso a *Bri* tu solicitud para renovarlo y ella te confirma.`);
        renewal.markAsked();
        return null;
    }
    try { T.d.store.recordEvent('renovar_pedido', { jid: T.jid, name: nombre, detail: String(n) }); } catch (_) { /* best-effort */ }
    try {
        await T.d.notifyOwner(T.sock, T.ctx, `🔁 *${nombre || 'Una persona'} quiere renovar su paquete* de ${n} clases${cuando}.\n👉 ${wa(T.jid)}\n`
            + `Ya le dije cómo renovar con tus palabras. Cuando revises el pago, escríbeme "${(nombre || 'Nombre').split(' ')[0]} pagó, renuévale ${n} clases".`);
    } catch (_) { /* best-effort */ }
    return `Ya tomaste tus *${n} clases* de tu paquete, ¡qué constancia! 🙌\n${ense}\nCuando pagues, mándame la foto del comprobante y *Bri* te confirma 🙏`;
}

/**
 * El cupo que cuenta para una fecha (26 dic 2026). Con plan por mes, una clase de enero se mide con el cupo de enero,
 * aunque se pida en diciembre. Con paquete (no va por mes), el de siempre.
 */
async function creditFor(T, fecha) {
    const c = T.profile.credit;
    if (!c || c.paquete || !/^\d{4}-\d{2}/.test(String(fecha || ''))) return c;
    const ym = String(fecha).slice(0, 7);
    if (ym === isoDate(T.d.now()).slice(0, 7)) return c;
    try { return (await T.d.credit(T.jid, ym)) || c; } catch (_) { return c; }
}

/**
 * Ya no le quedan clases para ese mes (o en su paquete): se le dice de una vez, antes de hacerle escoger hora (26 dic
 * 2026, Johan: "la idea es optimizar tiempos, no estresar a la gente"). Devuelve el texto, null si pasó a Bri, o
 * undefined si sí le quedan.
 */
async function noClassesLeft(T, cita) {
    const { profile } = T;
    if (profile.tipo !== 'clienta') return undefined;
    const c = await creditFor(T, cita && cita.fecha);
    if (!c || !c.allotment || c.remaining > 0) return undefined;
    if (c.paquete) return renewalReply(T, cita && cita.hora ? cita : null);
    const cuando = cita && cita.fecha ? `${dateLabel(cita.fecha)}${cita.hora ? ` ${timeLabel(cita.hora)}` : ' (aún sin hora)'}` : 'sin día todavía';
    const mes = cita && cita.fecha && cita.fecha.slice(0, 7) !== isoDate(T.d.now()).slice(0, 7) ? 'de ese mes' : 'de este mes';
    await pasarABri(T, `Ya usó sus ${c.allotment} clases del mes y quiere una más (${cuando}).`, null,
        `Ya tomaste tus *${c.allotment} clases* ${mes}, ¡qué constancia! 🙌 Le paso a *Bri* que quieres una clase extra${cita && cita.fecha ? ` el *${dateLabel(cita.fecha)}*${cita.hora ? ` a las *${timeLabel(cita.hora)}*` : ''}` : ''} y ella te confirma.`);
    return null;
}

/** Agenda de verdad. Devuelve el texto para la persona (o null si ya se manejó, p. ej. pasó a Bri). */
async function toolAgendar(T, v) {
    const { d, jid, profile, av, state } = T;
    const nombre = v.nombre || profile.nombre;
    if (!nombre) {
        state.pending = v.cita;
        return '¡Con gusto te aparto el cupo! 🙌 ¿Me regalas tu *nombre* para dejarlo a tu nombre?';
    }
    // 18 dic 2026 (Andrea: "¿a las 6 sigue estando bien?" y el bot le dijo que no había cupo, aunque esa clase ya era
    // suya): lo primero es mirar SUS clases. Su propio cupo no sale en CUPOS LIBRES (ya está ocupado por ella, o falta
    // menos de 2 h), así que revisar la disponibilidad antes la hacía rechazar su propia clase.
    const suya = ownClassFor(profile, v.cita);
    if (suya) return ownClassText(T, suya);
    const paso = await pastDateReply(T, v.cita);
    if (paso !== undefined) return paso;
    T.state.fechaPasada = null; // pidió un día que sí viene: ya no cuenta como insistir
    const fest = await holidayReply(T, v.cita);
    if (fest !== undefined) return fest;
    if (profile.proximas.some((x) => x.fecha === v.cita.fecha)) {
        const misma = profile.proximas.find((x) => x.fecha === v.cita.fecha);
        return `Ya tienes clase el *${dateLabel(v.cita.fecha)}* a las *${timeLabel(misma.start)}* 😊 ¿Quieres moverla a otra hora o agendar otro día?`;
    }
    // 22 dic 2026 (Patricia): Bri le había agendado las 6 p. m. a mano en su calendario; la clase no estaba en la base
    // del bot, el cupo salía ocupado y el bot le dijo "no hay disponibilidad". Ahora, antes de negar o de agendar otra
    // vez, se mira si en el calendario de Bri esa hora ya tiene su nombre.
    const enCalendario = await calendarClassFor(T, v.cita);
    if (enCalendario) return calendarClassText(T, v.cita);
    const found = findSlotFor(T, v.cita);
    if (!found && profile.tipo === 'clienta') {
        // 22 dic 2026 (Johan): en positivo. Primero los horarios que hay; solo si insiste en esa hora, pasa a Bri.
        return offerOrAskBri(T, v.cita, `Pide clase el ${dateLabel(v.cita.fecha)} a las ${timeLabel(v.cita.hora)}, fuera del horario o sin cupo. Ya vio los horarios disponibles e insiste en esa hora.`);
    }
    if (!found) {
        const sug = slotsSuggestion(av);
        // Servicio exclusivo (Bri, 1 dic 2026): si quiere sí o sí una hora del horario del estudio que está llena, Bri
        // puede validar una clase aparte. Se ofrece con delicadeza; el valor lo confirma Bri.
        const enHorario = (v.cita.hora >= '05:00' && v.cita.hora < '10:00') || (v.cita.hora >= '16:00' && v.cita.hora < '19:00');
        const exclusivo = enHorario ? `\nY si prefieres una clase solo para ti a esa hora, existe el *entrenamiento completamente personalizado* 💛 ¿Quieres que Bri te cuente cómo funciona?` : '';
        return `${sug ? `¡Claro! 😊 Para esa hora te propongo estos, que son los más cercanos:\n${sug}\n¿Cuál te queda mejor?` : 'Déjame revisar los horarios con Bri y te cuento 😊'}${exclusivo}`;
    }
    if (profile.tipo === 'conocida') {
        await pasarABri(T, `Ya te conoce (tiene chats contigo) pero no está en la lista del bot. Pide clase el ${dateLabel(v.cita.fecha)} a las ${timeLabel(v.cita.hora)}.`, null,
            `¡Listo! Le paso a *Bri* que quieres clase el *${dateLabel(v.cita.fecha)}* a las *${timeLabel(v.cita.hora)}* y ella te confirma 🙏`);
        return null;
    }
    if (profile.tipo === 'cortesia_tomada') {
        await pasarABri(T, `Ya tomó su clase de cortesía y quiere agendar el ${dateLabel(v.cita.fecha)} a las ${timeLabel(v.cita.hora)}. Necesita plan: confírmale el pago y agéndala.`, null,
            `¡Qué bueno que quieras seguir! 💪 Como ya tomaste tu clase de cortesía, le paso tu solicitud a *Bri* para confirmarte tu plan y apartarte el *${dateLabel(v.cita.fecha)}* a las *${timeLabel(v.cita.hora)}*. En un momento te escribe 🙏`);
        return null;
    }
    const sinClases = await noClassesLeft(T, v.cita);
    if (sinClases !== undefined) return sinClases;
    const cortesia = profile.tipo === 'nueva';
    const phone = String(jid).split('@')[0];
    const c = await creditFor(T, v.cita.fecha); // antes de guardar: el "Llevas X de N" suma esta clase una sola vez
    const res = await d.commitBooking(jid, nombre, phone, dayKeyOf(v.cita.fecha), v.cita.fecha, found.slot, cortesia);
    if (!res || !res.ok) {
        const sug = slotsSuggestion(availability(d));
        return `Uy, ese cupo se acaba de llenar 😔${sug ? ` Mira estos:\n${sug}\n¿Cuál te aparto?` : ''}`;
    }
    state.nombre = nombre;
    state.pending = null;
    T.booked = { fecha: v.cita.fecha, hora: v.cita.hora, cortesia };
    try { d.store.recordEvent(cortesia ? 'cortesia' : 'agendo', { jid, name: nombre, detail: `${dateLabel(v.cita.fecha)} ${timeLabel(v.cita.hora)}` }); } catch (_) { /* best-effort */ }
    if (cortesia) {
        try { await d.notifyOwner(T.sock, T.ctx, `🎁 *Nueva clase de cortesía*: ${nombre}, ${dateLabel(v.cita.fecha)} ${timeLabel(v.cita.hora)}\n👉 ${wa(jid)}`); } catch (_) { /* best-effort */ }
    }
    if (!cortesia && c && c.paquete && c.allotment && (c.usedThisMonth || 0) + 1 >= c.allotment) await packageCompleted(T, nombre, v.cita);
    const formulario = T.card && T.card.enlaces ? T.card.enlaces.formulario_inscripcion : '';
    return confirmText({ nombre, fecha: v.cita.fecha, hora: v.cita.hora, cortesia, credit: c, formulario });
}

/**
 * Herramientas de consulta del agente (26 dic 2026, regla 16c: "un agente, no tanto de flujo"). La IA pide un dato que
 * no tiene a la vista (los cupos de un día lejano, las clases que le quedan en enero, sus clases) y el programa se lo
 * da desde la base. Nada se agenda aquí: solo se lee.
 * En fácil: la IA puede preguntarle a la agenda antes de contestar, como una recepcionista que mira el cuaderno.
 * Técnico: herramientas de solo lectura en un ciclo corto (máximo MAX_CONSULTAS) antes de la respuesta final.
 */
async function runConsulta(T, c) {
    const { d, profile } = T;
    const h = c && c.herramienta;
    if (h === 'ver_cupos') {
        const fecha = /^\d{4}-\d{2}-\d{2}$/.test(c.fecha || '') ? c.fecha : '';
        if (!fecha) return 'ver_cupos: falta la fecha (YYYY-MM-DD).';
        if (new Date(`${fecha}T23:59:00`) < d.now()) return `ver_cupos ${fecha} (${dateLabel(fecha)}): ese día ya pasó.`;
        const cerrado = festivos.closedDay(fecha);
        if (cerrado) return `ver_cupos ${fecha} (${dateLabel(fecha)}): CERRADO (${cerrado}), Bri no da clase.`;
        const festivo = festivos.closedHoliday(fecha);
        if (festivo) return `ver_cupos ${fecha} (${dateLabel(fecha)}): FESTIVO (${festivo}); solo se abre si se completa el grupo.`;
        let days = null;
        try { days = new Set((d.store.getScheduleDays() || []).map((x) => Number(x.dow))); } catch (_) { days = null; }
        if (days && days.size && !days.has(new Date(`${fecha}T12:00:00`).getDay())) return `ver_cupos ${fecha} (${dateLabel(fecha)}): ese día de la semana no hay clase.`;
        let slots = [];
        try { slots = d.offeredSlots(fecha) || []; } catch (_) { slots = []; }
        return `ver_cupos ${fecha} (${dateLabel(fecha)}): ${slots.length ? slots.map((x) => `${x.start} (${timeLabel(x.start)})`).join(', ') : 'sin cupos libres'}.`;
    }
    if (h === 'clases_que_le_quedan') {
        if (profile.tipo !== 'clienta' || !profile.credit || !profile.credit.allotment) return 'clases_que_le_quedan: no tiene paquete ni cupo mensual cargado.';
        const mes = /^\d{4}-\d{2}$/.test(c.mes || '') ? c.mes : isoDate(d.now()).slice(0, 7);
        const cr = await creditFor(T, `${mes}-01`);
        return `clases_que_le_quedan ${cr.paquete ? '(paquete)' : mes}: ${cr.allotment} clases, tomadas o agendadas ${cr.usedThisMonth}, le quedan ${cr.remaining}.`;
    }
    if (h === 'mis_clases') {
        return `mis_clases: ${profile.proximas.length ? profile.proximas.map((x) => `[id ${x.id}] ${x.etiqueta}`).join('; ') : 'ninguna'}.`;
    }
    return `consulta desconocida "${h}": usa ver_cupos, clases_que_le_quedan o mis_clases.`;
}

/** Guarda lo que se le ofreció (día y horas) para que la IA entienda su "sí" en el próximo mensaje. */
function rememberOffer(T, dias) { require('../../services/ofertaPendiente').remember(T.state, dias, T.d.now().getTime()); }

/** Las horas de la lista de cupos sugeridos (slotsSuggestion), agrupadas por día. */
function suggestionOffer(av, limit = 4) {
    const out = [];
    let n = 0;
    for (const x of av) {
        const horas = [];
        for (const h of x.horarios) if (n < limit) { horas.push(h.start); n++; }
        if (horas.length) out.push({ fecha: x.fecha, horas });
    }
    return out;
}

/**
 * Eligió un día pero no la hora (26 dic 2026). Caso real: al aviso del sábado Johan contestó "el miércoles"; la IA
 * escribió la lista de horas en su texto, el texto salió largo, se recortó y quedó "¿Te gustaría agendar alguna de estas
 * clases?" sin las clases. Ahora la IA solo dice QUÉ día entendió (cita.fecha sin hora) y el programa escribe las horas
 * reales de ese día, que nunca se recortan, y las guarda como oferta para entender el "sí" que sigue.
 * En fácil: la IA entiende lo que pidió; el programa lee la agenda y la muestra completa.
 */
async function toolOfrecerDias(T, fechas, frase, { moviendo = null } = {}) {
    const { d, profile } = T;
    let scheduleDays = null;
    try { scheduleDays = new Set((d.store.getScheduleDays() || []).map((x) => Number(x.dow))); } catch (_) { scheduleDays = null; }
    const partes = [];
    const oferta = [];
    for (const fecha of fechas) {
        const suya = profile.proximas.find((x) => x.fecha === fecha && (!moviendo || x.id !== moviendo.id));
        if (suya) { partes.push(`Ya tienes clase el *${dateLabel(fecha)}* a las *${timeLabel(suya.start)}* 😊`); continue; }
        // Sin clases ese mes: se le dice ya, sin hacerle escoger la hora (26 dic 2026). Mover una clase dentro del mismo
        // mes no gasta otra.
        const mismoMes = moviendo && moviendo.fecha.slice(0, 7) === fecha.slice(0, 7);
        const sinClases = fechas.length === 1 && !mismoMes && !(moviendo && moviendo.cortesia) && !pastDateText(T, { fecha, hora: '' }) ? await noClassesLeft(T, { fecha, hora: '' }) : undefined;
        if (sinClases !== undefined) return sinClases;
        const pasada = pastDateText(T, { fecha, hora: '' });
        if (pasada) { partes.push(pasada); continue; }
        const cerrado = closedDayText(T, fecha, '');
        if (cerrado) { partes.push(cerrado); continue; }
        if (festivos.closedHoliday(fecha)) { partes.push(await holidayReply(T, { fecha, hora: '' })); continue; }
        const dow = new Date(`${fecha}T12:00:00`).getDay();
        let horas = [];
        if (!scheduleDays || !scheduleDays.size || scheduleDays.has(dow)) {
            try { horas = (d.offeredSlots(fecha) || []).map((h) => h.start); } catch (_) { horas = []; }
        }
        if (!horas.length) {
            const sug = slotsSuggestion(T.av);
            if (sug) oferta.push(...suggestionOffer(T.av));
            partes.push(`El *${dateLabel(fecha)}* no tengo clase 😊${sug ? ` Estos son los cupos más cercanos:\n${sug}` : ' Déjame revisar con Bri.'}`);
            continue;
        }
        oferta.push({ fecha, horas });
        const lista = horas.map((h) => `*${timeLabel(h)}*`);
        const otraVez = T.state.oferta && (T.state.oferta.dias || []).some((o) => o.fecha === fecha);
        partes.push(otraVez
            ? `¿A qué hora te aparto el *${dateLabel(fecha)}*? Tengo ${lista.join(', ')}`
            : `El *${dateLabel(fecha)}* tengo cupo a las ${lista.join(', ')}`);
    }
    rememberOffer(T, oferta);
    const pregunta = oferta.length ? (oferta.length === 1 && oferta[0].horas.length === 1 ? '¿Te la aparto?' : '¿Cuál te aparto?') : '';
    const intro = String(frase || '').trim();
    // La frase de la IA va solo si es corta y no pregunta nada (la pregunta la hace el programa, con la lista).
    const lead = intro && intro.length <= 80 && !/\?/.test(intro) ? `${intro}\n` : '';
    return `${lead}${partes.join('\n')}${pregunta && !partes.some((x) => /\?/.test(x)) ? `\n${pregunta}` : ''}`;
}

/** Varias fechas en un mensaje (Bri, 3 dic 2026): se agendan todas las válidas; lo que no hay, pasa a Bri. */
async function toolAgendarVarias(T, v) {
    const { d, jid, profile } = T;
    const nombre = v.nombre || profile.nombre;
    const ok = [];
    const fuera = [];
    const pasadas = [];
    const festivosPedidos = [];
    const cerrados = [];
    if (profile.tipo === 'clienta' && profile.credit && profile.credit.paquete && profile.credit.allotment && profile.credit.remaining <= 0) {
        return renewalReply(T, (v.citas || [])[0]); // sin paquete: primero renovar
    }
    let remaining = profile.credit && profile.credit.allotment ? profile.credit.remaining : Infinity;
    for (const cita of v.citas) {
        const found = findSlotFor(T, cita);
        const cuando = `${dateLabel(cita.fecha)} ${timeLabel(cita.hora)}`;
        if (profile.proximas.some((x) => x.fecha === cita.fecha)) continue; // ya tiene clase ese día
        if (pastDateText(T, cita)) { pasadas.push(cuando); continue; } // ese día ya pasó: no es para Bri
        const cierre = festivos.closedAt(cita.fecha, cita.hora); // Bri cierra ese día, o esa jornada
        if (cierre) { const media = festivos.partialClosure(cita.fecha); cerrados.push(`${dateLabel(cita.fecha)}${media ? ` ${media.jornada === 'manana' ? 'en la mañana' : 'en la tarde'}` : ''} (${cierre})`); continue; }
        if (festivos.closedHoliday(cita.fecha)) { festivosPedidos.push(cita); continue; } // festivo: se avisa a Bri abajo
        if (!found || remaining <= 0) { fuera.push(cuando); continue; }
        const res = await d.commitBooking(jid, nombre, String(jid).split('@')[0], dayKeyOf(cita.fecha), cita.fecha, found.slot, false);
        if (res && res.ok) { ok.push(cuando); remaining--; T.av = availability(d); } else fuera.push(cuando);
    }
    if (ok.length) { try { d.store.recordEvent('agendo', { jid, name: nombre, detail: ok.join(' · ') }); } catch (_) { /* best-effort */ } T.booked = { varias: ok }; }
    const yaPasaron = pasadas.length ? `*${pasadas.join('*, *')}* ya pasó 😊` : '';
    let enFestivo = '';
    for (const cita of festivosPedidos) {
        await holidayReply(T, cita); // anota el pedido y le avisa a Bri
        enFestivo = `${enFestivo ? `${enFestivo}\n` : ''}El *${dateLabel(cita.fecha)}* es festivo (${festivos.closedHoliday(cita.fecha)}): la clase se abre si se completa el grupo; ya te anoté y te aviso 😊`;
    }
    const sugCerrado = cerrados.length && !ok.length ? slotsSuggestion(T.av) : '';
    const enCerrado = cerrados.length ? `El *${cerrados.join('*, *')}* Bri no da clase 🎄${sugCerrado ? ` Estos son los cupos más cercanos:\n${sugCerrado}\n¿Cuál te queda mejor?` : ''}` : '';
    const lista = [ok.length ? `¡Listo! ✅ Te agendé:\n${ok.map((x) => `• *${x}*`).join('\n')}` : '', yaPasaron, enFestivo, enCerrado].filter(Boolean).join('\n');
    if (fuera.length) {
        await pasarABri(T, `Pidió varias clases. Agendadas: ${ok.join(', ') || 'ninguna'}. Sin cupo o fuera de su paquete: ${fuera.join(', ')}.`, null,
            `${lista ? `${lista}\n` : ''}Para *${fuera.join('*, *')}*: ${C.OUT_OF_SCHEDULE.charAt(0).toLowerCase()}${C.OUT_OF_SCHEDULE.slice(1)}`);
        return null;
    }
    return lista || 'Ya tienes clase esos días 😊';
}

function pickBooking(profile, reservaId) {
    if (reservaId) return profile.proximas.find((x) => x.id === reservaId) || null;
    return profile.proximas.length === 1 ? profile.proximas[0] : null;
}

async function toolCancelar(T, v) {
    const { d, profile, state } = T;
    if (!profile.proximas.length) return 'No tienes clases agendadas por ahora 😊 ¿Quieres que te aparte una?';
    const b = pickBooking(profile, v.reservaId);
    if (!b) return `¿Cuál clase quieres cancelar?\n${profile.proximas.map((x) => `• *${x.etiqueta}*`).join('\n')}`;
    if (d.isWithinCutoff(b.when)) {
        await pasarABri(T, `Quiere cancelar su clase de ${b.etiqueta}, que es en menos de 2 horas.`, null,
            'Tu clase es en menos de 2 horas, así que le aviso a *Bri* para que ella te confirme 🙏');
        return null;
    }
    d.store.cancelBooking(b.id);
    await d.releaseBooking(b.booking);
    state.lastCancelled = b.etiqueta;
    try { d.store.recordEvent('cancelo', { jid: T.jid, name: profile.nombre, detail: b.etiqueta }); } catch (_) { /* best-effort */ }
    return `Listo, cancelé tu clase del *${b.etiqueta}* ✅ La puedes reprogramar en cualquier horario disponible; ¿te aparto otro día?`;
}

async function toolReagendar(T, v) {
    const { d, profile } = T;
    if (!profile.proximas.length) return toolAgendar(T, v);
    const yaEs = v.cita && ownClassFor(profile, v.cita);
    if (yaEs) return ownClassText(T, yaEs);
    const b = pickBooking(profile, v.reservaId);
    if (!b) return `¿Cuál clase quieres mover?\n${profile.proximas.map((x) => `• *${x.etiqueta}*`).join('\n')}`;
    // 26 dic 2026: mientras escoge la hora nueva, queda anotado QUÉ clase se está moviendo, para que su "a las 7" mueva
    // esa clase y no agende una más.
    T.state.mover = { id: b.id, at: d.now().getTime() };
    if (!v.cita && (v.dias || []).length) return toolOfrecerDias(T, v.dias, v.respuesta, { moviendo: b });
    if (!v.cita) return `¿Para qué día y hora la movemos? Estos son los cupos:\n${slotsSuggestion(T.av) || '(déjame revisar con Bri)'}`;
    // Primero revisar, después mover (Johan: "toca reagendar todo y después dice que no puede"): si la pasa a otro mes,
    // ese mes tiene que tener clases disponibles.
    if (!b.cortesia && b.fecha.slice(0, 7) !== v.cita.fecha.slice(0, 7)) {
        const sinClases = await noClassesLeft(T, v.cita);
        if (sinClases !== undefined) return sinClases;
    }
    const paso = await pastDateReply(T, v.cita);
    if (paso !== undefined) return paso;
    T.state.fechaPasada = null; // pidió un día que sí viene: ya no cuenta como insistir
    const fest = await holidayReply(T, v.cita);
    if (fest !== undefined) return fest;
    if (d.isWithinCutoff(b.when)) {
        await pasarABri(T, `Quiere mover su clase de ${b.etiqueta} (es en menos de 2 horas) al ${dateLabel(v.cita.fecha)} ${timeLabel(v.cita.hora)}.`, null,
            'Tu clase es en menos de 2 horas, así que le aviso a *Bri* para que te ayude a moverla 🙏');
        return null;
    }
    const found = findSlotFor(T, v.cita);
    if (!found) {
        // 22 dic 2026 (Johan): en positivo; si insiste en esa hora, Bri decide si la abre (caso Martha: 8 a. m.).
        return offerOrAskBri(T, v.cita, `Quiere mover su clase de ${b.etiqueta} al ${dateLabel(v.cita.fecha)} ${timeLabel(v.cita.hora)}, fuera del horario o sin cupo. Ya vio los horarios disponibles e insiste.`);
    }
    const nombre = profile.nombre || b.booking.name || '';
    const res = await d.commitBooking(T.jid, nombre, String(T.jid).split('@')[0], dayKeyOf(v.cita.fecha), v.cita.fecha, found.slot, !!b.cortesia);
    if (!res || !res.ok) return 'Uy, ese cupo se acaba de llenar 😔 ¿Te sirve otro horario?';
    d.store.cancelBooking(b.id);
    await d.releaseBooking(b.booking);
    T.booked = { fecha: v.cita.fecha, hora: v.cita.hora, cortesia: !!b.cortesia };
    T.state.mover = null;
    try { d.store.recordEvent('reprogramo', { jid: T.jid, name: nombre, detail: `(${T.text.slice(0, 60)}) ${b.etiqueta} → ${dateLabel(v.cita.fecha)} ${timeLabel(v.cita.hora)}` }); } catch (_) { /* best-effort */ }
    return `¡Hecho! 🙌 Moví tu clase del *${b.etiqueta}* al *${dateLabel(v.cita.fecha)}* a las *${timeLabel(v.cita.hora)}*. La tarde anterior te la recuerdo 😉`;
}

function toolVerClases(T) {
    const { profile } = T;
    const lines = [];
    if (profile.proximas.length) lines.push(`Tus próximas clases 🧘‍♀️\n${profile.proximas.map((x) => `• *${x.etiqueta}*${x.cortesia ? ' (cortesía 🎁)' : ''}`).join('\n')}`);
    else lines.push('Por ahora no tienes clases agendadas 😊');
    const c = profile.credit;
    if (c && c.allotment) lines.push(`Este mes llevas *${c.usedThisMonth} de ${c.allotment}* clases; te quedan *${c.remaining}* 💪`);
    if (!profile.proximas.length) lines.push('¿Te aparto una?');
    return lines.join('\n');
}

// --- Entrada ---------------------------------------------------------------------------------------------------------------

/**
 * @returns {Promise<boolean>} true si el agente atendió el mensaje; false si no le toca (sin ficha, o la conversación la
 *   tiene Bri) y el mensaje sigue su camino normal.
 */
async function processMessage(sock, jid, text, userSession, ctx) {
    if (!userSession || userSession.phase === PHASE.WAITING_HUMAN || typeof text !== 'string' || !text.trim()) return false;
    const d = getDeps();
    let card;
    try { card = d.card(); } catch (e) { logger.error(`[pilates-agente] ${e.message}`); return false; }
    if (!card) return false;

    // Reporte semanal de Bri (20 dic 2026): cuenta cada conversación una vez al día, y si fue de noche (9 p. m. a
    // 6 a. m.). Solo el chat y la marca de noche, nunca el texto (ADR-014).
    try {
        const n = d.now();
        const midnight = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
        if (!d.store.hasEventSince('chat', jid, midnight)) {
            d.store.recordEvent('chat', { jid, detail: (n.getHours() >= 21 || n.getHours() < 6) ? 'noche' : 'dia' }, n.getTime());
        }
    } catch (_) { /* solo registro */ }

    const state = userSession.briAgent || (userSession.briAgent = {});
    // Copia: el historial que ve la IA es el de ANTES de este mensaje (el mensaje actual va aparte).
    const history = (d.history(jid) || []).slice();
    // 20 dic 2026: este agente atiende el turno antes del paso "5. Log de conversación" de handler.js, así que lo
    // que escribía el cliente nunca quedaba anotado: Lion Platform solo veía las respuestas del bot, el parte de
    // Jarvis contaba 0 chats y la IA no veía los mensajes anteriores del cliente. Se anota aquí, antes de responder.
    try { d.logIncoming(jid, text, userSession); } catch (e) { logger.warn(`[pilates-agente] no se pudo anotar el mensaje: ${e.message}`); }
    const past = history.filter((m) => !m.fromMe).slice(-6).map((m) => m.text).reverse();
    const profile = await profileOf(d, jid, userSession);
    const av = availability(d);
    const T = { sock, jid, userSession, ctx, card, d, state, profile, av, text, customerTexts: [text, ...past], booked: null };
    const lastBot = (history.filter((m) => m.fromMe).slice(-1)[0] || {}).text || '';
    const style = conversationStyle.detectStyle(T.customerTexts);
    const record = (outcome) => { try { d.memory.recordTurn(process.env.BUSINESS_KEY, jid, { style, outcome }); } catch (_) { /* best-effort */ } };
    const send = async (msg, accion) => {
        await d.say(sock, jid, msg, ctx);
        try { d.audit({ jid, phase: userSession.phase, customerText: text, replies: [{ content: msg }], path: 'agent' }); } catch (_) { /* best-effort */ }
        logger.info(`[pilates-agente] ${jid} -> ${accion}`);
    };

    // 1. Pide a Bri o está molesta: no hace falta preguntarle a la IA.
    const esc = escalationPolicy.shouldEscalate(T.customerTexts);
    if (esc.ok) { await pasarABri(T, 'lo pidió o se nota molesta', esc.reason); record('escalado'); return true; }

    // 1b. Preguntas cerradas de Bri (cortesía, confirmación de la noche anterior, semana): lo obvio sin IA.
    T.h = { send, pasarABri, confirmText, dateLabel, timeLabel, isoDate, dayKeyOf };
    T.lastBot = lastBot;
    const closed = await C.handle(T, text);
    if (closed && closed.done) {
        if (userSession.phase !== PHASE.WAITING_HUMAN) userSession.phase = PHASE.PILC_MENU;
        record(T.booked ? 'agendo' : 'conversando');
        return true;
    }
    const guide = closed && closed.hint ? closed.hint : '';

    // 2. La IA lee la ficha, la agenda y a la persona, y decide.
    let memoryLine = '';
    try { memoryLine = d.memory.describeCustomer(process.env.BUSINESS_KEY, jid); } catch (_) { memoryLine = ''; }
    const system = buildPrompt(card);
    const today = d.now();
    let learned = [];
    try { learned = require('../../services/unansweredQuestionsStore').learnedAnswers(process.env.BUSINESS_KEY, 15); } catch (_) { learned = []; }
    const learnedText = learned.map((l) => `- "${l.pregunta}" -> ${l.respuesta}`).join('\n');
    const renovar = profile.credit && profile.credit.paquete ? renewal.text() : '';
    // La oferta vence en un día: un "sí" de mañana ya no es a las horas de hoy.
    require('../../services/ofertaPendiente').expire(state, today.getTime(), OFFER_TTL_MS);
    let content = buildUserContent({ card, profile, av, history, text, style, memoryLine, pending: state.pending, today, oferta: state.oferta,
        mover: state.mover ? profile.proximas.find((x) => x.id === state.mover.id) || null : null,
        extra: [learnedText ? `LO QUE BRI YA RESPONDIÓ (respuestas generales; úsalas igual si preguntan lo mismo, pero nunca le confirmes a nadie una cita, un pago o algo de otra persona):\n${learnedText}` : '',
            renovar ? `CÓMO RENOVAR EL PAQUETE (palabras de Bri; dilo así si pregunta cómo renovar o pagar su paquete, y pide la foto del comprobante; tú nunca confirmas un pago):\n${renovar}` : '',
            guide].filter(Boolean).join('\n\n') });
    let sources = [businessCard.describe(card), describeProfile(profile), describeAvailability(av), describeCalendar(today), text, learnedText, renovar,
        av.map((x) => x.horarios.map((h) => timeLabel(h.start)).join(' ')).join(' ')].join('\n');
    let v = null;
    let consultas = 0;
    for (let attempt = 1; attempt <= 2; attempt++) {
        let raw;
        try {
            raw = await d.model(system, content);
        } catch (e) {
            logger.warn(`[pilates-agente] la IA no respondió: ${e.message}`);
            if (guide && await C.onAiDown(T, text)) { record('conversando'); return true; }
            await d.notifyOwner(sock, ctx, `⚠️ La asistente no pudo responder (IA sin servicio). Atiende a esta persona: ${wa(jid)}\nDijo: "${text.slice(0, 200)}"`).catch(() => {});
            await send('Ya le paso tu mensaje a *Bri*, en un momento te responde 🙏', 'ia_caida');
            try { d.audit({ jid, phase: userSession.phase, customerText: text, replies: [], path: 'fallback-legacy' }); } catch (_) { /* best-effort */ }
            return true;
        }
        v = validate(parse(raw), { sources, lastBot });
        if (v.ok && v.accion === 'consultar' && consultas < MAX_CONSULTAS) {
            // La IA pidió un dato: el programa se lo da y la IA vuelve a decidir (no cuenta como intento fallido).
            consultas++;
            attempt--;
            const dato = await runConsulta(T, v.consulta);
            logger.info(`[pilates-agente] consulta: ${dato.slice(0, 120)}`);
            content += `\n\nRESULTADO DE TU CONSULTA (datos reales de la agenda): ${dato}\nAhora responde en el JSON pedido.`;
            sources += `\n${dato}`;
            continue;
        }
        if (v.ok && v.accion === 'consultar') v = { ...v, accion: v.respuesta ? 'responder' : 'no_entendi', respuesta: v.respuesta || 'Déjame revisar bien y ya te cuento 😊' };
        if (v.ok) break;
        if (v.tooLong && attempt === 2) { logger.info('[pilates-agente] segunda respuesta también larga: se recorta'); v = v.short; break; }
        logger.warn(`[pilates-agente] respuesta descartada (${v.reason})${attempt === 1 ? ', se pide otra' : ''}`);
        content += `\n\nOJO: tu respuesta anterior se descartó (${v.reason}). Usa SOLO datos de la ficha y de la agenda, sé breve (2 o 3 frases cortas) y responde en el JSON pedido. Si ibas a mostrarle horas o cupos, no los escribas: usa accion "agendar" con cita.fecha (y hora vacía si no eligió) y el sistema se los muestra.`;
    }
    if (!v.ok) {
        // 26 dic 2026: antes de "no te entendí", ¿escribió una hora de lo que se le acaba de ofrecer? ("500" -> 5:00 a. m.)
        const unaHora = require('../../services/ofertaPendiente').singleHour(state.oferta, text);
        if (unaHora) v = { ok: true, accion: 'agendar', respuesta: '', cita: unaHora, citas: [], dias: [] };
        else v = { ok: true, accion: 'no_entendi', respuesta: 'Perdón, no te entendí bien 🙏 ¿Me lo cuentas de otra forma? Por ejemplo: qué día quieres venir o qué quieres saber.' };
    }

    if (guide && await C.afterAi(T, v, text)) {
        if (T.booked) state.oferta = null;
        if (userSession.phase !== PHASE.WAITING_HUMAN) userSession.phase = PHASE.PILC_MENU;
        record(T.booked ? 'agendo' : 'conversando');
        return true;
    }
    if (v.cita && !v.cita.hora) v.cita = null;
    // Si la IA leyó una cita (día y hora), el mensaje es de agenda y lo resuelve el programa con la agenda real:
    // nunca es "una pregunta para Bri" (20 dic 2026, "agendar clase para viernes 19 de dic a las 6 am").
    if (v.accion === 'no_sabe' && (v.cita || (v.citas || []).length)) v.accion = 'agendar';
    // Está escogiendo la hora nueva de una clase que se está moviendo: su "a las 7" mueve esa clase (no agenda otra).
    if (state.mover && today.getTime() - (state.mover.at || 0) > OFFER_TTL_MS) state.mover = null;
    if (v.accion === 'agendar' && state.mover && profile.proximas.some((x) => x.id === state.mover.id) && (v.citas || []).length <= 1) {
        v.accion = 'reagendar';
        v.reservaId = state.mover.id;
    }
    // 26 dic 2026: si la IA leyó un día (aunque sin hora), el mensaje es de agenda: se le ofrecen las horas reales.
    if ((v.dias || []).length && ['responder', 'no_sabe', 'no_entendi'].includes(v.accion) && !v.cita && !(v.citas || []).length) v.accion = 'agendar';
    if (v.nombre) state.nombre = v.nombre;
    // Dijo su nombre y había una cita esperando ese dato: se agenda, aunque la IA no lo haya pedido.
    if (v.nombre && state.pending && v.accion === 'responder') { v.accion = 'agendar'; v.cita = state.pending; }
    if (v.accion === 'pasar_al_dueno' && !escalationPolicy.shouldEscalate(T.customerTexts).ok
        && !(profile.tipo === 'cortesia_tomada' && /plan|paquete|pag|inscrib|seguir|continuar|tomar/i.test(text))
        && !/servicio exclusivo|personalizado/i.test(lastBot)
        && !['venta', 'salud', 'agenda'].includes(v.motivo)) v.accion = 'no_sabe';

    // 3. Acciones que mueven la agenda: las hace el programa y el texto sale de lo que de verdad quedó guardado.
    if (['agendar', 'reagendar', 'cancelar', 'ver_clases'].includes(v.accion)) {
        state.missStreak = 0;
        let msg;
        if (v.accion === 'agendar' && (v.citas || []).length > 1) msg = await toolAgendarVarias(T, v);
        else if (v.accion === 'agendar' && (v.cita || (v.citas || [])[0])) msg = await toolAgendar(T, { ...v, cita: v.cita || v.citas[0] });
        else if (v.accion === 'agendar' && (v.dias || []).length) msg = await toolOfrecerDias(T, v.dias, v.respuesta);
        else if (v.accion === 'agendar' && (msg = await noClassesLeft(T, null)) !== undefined) { /* sin clases: ya se le dijo */ }
        else if (v.accion === 'agendar') {
            const sug = slotsSuggestion(av);
            if (sug) rememberOffer(T, suggestionOffer(av));
            msg = `¿Qué día te queda mejor? 😊 Estos son los cupos:\n${sug || '(déjame revisar con Bri)'}`;
        }
        else if (v.accion === 'reagendar') msg = await toolReagendar(T, v);
        else if (v.accion === 'cancelar') msg = await toolCancelar(T, v);
        else msg = toolVerClases(T);
        if (msg) await send(msg, v.accion);
        if (T.booked) { state.oferta = null; state.semana = null; } // ya agendó: la oferta y la pregunta del sábado se cierran
        // Si la herramienta le pasó el chat a Bri, se queda con ella: no se vuelve a abrir (error encontrado en la prueba 3).
        if (userSession.phase !== PHASE.WAITING_HUMAN) userSession.phase = PHASE.PILC_MENU;
        record(T.booked ? 'agendo' : 'conversando');
        return true;
    }

    if (v.accion === 'pasar_al_dueno') {
        // Lo que Bri pidió que le pasen (2 dic 2026): ventas y valores, cambios de paquete, salud (embarazo, lesiones) y
        // el entrenamiento personalizado. La respuesta de la IA (cálida) va primero; luego el aviso de que Bri le escribe.
        const exclusivo = /servicio exclusivo|personalizado/i.test(lastBot) || /personalizad|exclusiv|sola|solo para m/i.test(text);
        const motivo = exclusivo ? 'Le interesa el ENTRENAMIENTO PERSONALIZADO (servicio exclusivo): dale el valor y la disponibilidad.'
            : v.motivo === 'agenda' ? 'Pide clase en FIN DE SEMANA o fuera de la agenda: prográmala tú si puedes.'
            : v.motivo === 'salud' ? 'Tema de SALUD (embarazo, lesión o recomendación médica): necesita valoración previa contigo.'
                : v.motivo === 'venta' || profile.tipo === 'cortesia_tomada' ? 'Tema de VENTA: pregunta valores, pagos o cambios de su paquete. Dale los valores y ciérrala 💪'
                    : 'la asistente no lo pudo resolver';
        if (v.respuesta && v.motivo !== 'pedido') await send(v.respuesta, 'pasar_al_dueno');
        await pasarABri(T, motivo, null, v.respuesta && v.motivo !== 'pedido'
            ? 'Te comunico con *Bri* para que te atienda personalmente; en un momento te escribe por aquí 🙏' : undefined);
        record('escalado');
        return true;
    }

    const miss = v.accion === 'no_sabe' || v.accion === 'no_entendi';
    if (miss) {
        state.missStreak = (state.missStreak || 0) + 1;
        if (state.missStreak >= escalationPolicy.missLimit({})) {
            await pasarABri(T, `No le pudo resolver ${state.missStreak} veces seguidas (la última: "${text.slice(0, 120)}")`, 'no_entiende');
            record('escalado');
            return true;
        }
        if (v.accion === 'no_sabe') {
            try { d.recordUnanswered(jid, String(v.pregunta || text).slice(0, 300), 'No está en la ficha'); } catch (_) { /* best-effort */ }
            const convo = T.customerTexts.slice(0, 3).reverse().map((t) => `"${String(t).slice(0, 120)}"`).join(' → ');
            // 20 dic 2026 (Bri, frase elegida por Johan): "no supe responder" le sonaba negativo. Misma información.
            await d.notifyOwner(sock, ctx, `💬 *Esta pregunta te la dejo a ti, para darle la mejor respuesta*: "${String(v.pregunta || text).slice(0, 200)}"\nConversación: ${convo}\n👉 Respóndele tú aquí: ${wa(jid)}\n(Lo que le contestes en ese chat lo aprendo para la próxima.)`).catch(() => {});
        }
    } else {
        state.missStreak = 0;
    }

    await send(v.respuesta, v.accion);
    if (userSession.phase !== PHASE.WAITING_HUMAN) userSession.phase = PHASE.PILC_MENU;
    record(miss ? 'pregunto' : 'conversando');
    return true;
}

module.exports = {
    shorten,
    processMessage, buildPrompt, buildUserContent, validate, parse, availability, describeAvailability, profileOf,
    describeProfile, describeCalendar, confirmText, dateLabel, timeLabel, _setDeps, MODEL, callModel, toolOfrecerDias, describeOffer, hourCandidates,
    // Sin reglas fijas: el agente atiende siempre (fastpath y presentador son de los negocios con carrito).
    shouldPresentRules: () => false
};
