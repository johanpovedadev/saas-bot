'use strict';

/**
 * @fileoverview AGENTE DE CITAS 1:1 (demo para consultorios odontológicos, Johan, 20 dic 2026: "todo lo que hemos
 * aprendido con este bot, lo pasemos al negocio de esa persona").
 *
 * EN FÁCIL: es la recepción por WhatsApp de un negocio que trabaja con citas de una persona a la vez (consultorio
 * odontológico, y luego barbería, estética…). Lee la ficha del negocio (servicios, cuánto dura cada uno, con quién,
 * horario), mira el cuaderno de citas real y con eso responde, agenda, mueve y cancela citas de verdad. Lo que no sabe,
 * lo urgente y lo que es del odontólogo se lo pasa al consultorio.
 *
 * TÉRMINOS: "agente" = una IA que decide QUÉ HACER (responder, agendar, pasar al consultorio), no solo qué decir;
 * "herramienta" = la acción real que hace el programa (guardar la cita); "grounding" = la IA solo dice datos que
 * existen (la ficha y las horas libres). Truco para recordarlo (el mismo de Bri): la IA habla, el programa firma.
 *
 * Lo que trae del agente de Bri Pilates (handlers/flows/pilates.agent.js), sin tocarlo:
 *  - CALENDARIO con el nombre de cada día y los festivos de Colombia (services/festivosColombia.js).
 *  - Fechas pasadas: "creo que te refieres a este martes 29" y solo si insiste, pasa al consultorio.
 *  - Su propia cita: "¿sí quedé para mañana?" se confirma, no se trata como cita nueva.
 *  - Las confirmaciones las escribe el programa con lo que de verdad quedó guardado.
 *  - Paso a una persona si lo pide, si se nota molesta o si no se le entiende 2 veces (services/escalationPolicy).
 *  - IA caída: nunca sin respuesta, y al consultorio le llega el aviso.
 *  - Lo que el consultorio responde a una pregunta que no se sabía, se usa la próxima vez (unansweredQuestionsStore).
 *
 * Lo propio de un consultorio (riesgos del rubro, docs/DEMO_ODONTOLOGIA.md):
 *  - Nunca da diagnósticos, medicamentos ni dosis: si la respuesta de la IA los trae, se descarta.
 *  - Urgencias: la IA las reconoce; las graves reciben la indicación de urgencias / línea 123 de la ficha y pasan al
 *    consultorio; el dolor o un diente roto se le avisa al consultorio con prioridad y se ofrecen las primeras horas.
 *  - Datos personales (Ley 1581 de 2012): antes de la primera cita se pide la autorización, y queda la fecha en la cita.
 *    No se preguntan síntomas ni historia médica; el registro del día guarda qué pasó, no lo que escribió el paciente.
 *  - Cada servicio con su duración y su profesional: dos citas del mismo profesional nunca se cruzan.
 *
 * DEMO (ficha con "demo.activa"): al primer mensaje se presenta como la demo, a Johan le llega quién la está probando,
 * los avisos del "consultorio" también se le muestran a quien prueba ("así le llega al consultorio") y con *reporte*
 * ve el reporte diario del dueño.
 *
 * Se enciende con CITAS_AI_AGENT=1 en el .env del negocio (handlers/agent/agentRegistry.js) y su ficha en
 * config/fichas/<negocio>.json con la sección "citas". Pruebas: test_citas_agente.js (IA simulada).
 */

const PHASE = require('../utils/phases');
const { logger } = require('../utils/logger');
const businessCard = require('./businessCard');
const A = require('./citasAgenda');
const escalationPolicy = require('../services/escalationPolicy');
const conversationStyle = require('../services/conversationStyle');
const G = require('../handlers/agent/grounding');
const O = require('../services/ofertaPendiente'); // 26 dic 2026: entender "sí", "el miércoles" o "500" (lección 8c)

const MODEL = process.env.CITAS_AGENT_MODEL || process.env.CART_AGENT_MODEL || 'models/gemini-3.1-flash-lite';
const TIMEOUT_MS = Number(process.env.CITAS_AGENT_TIMEOUT_MS || 12000);
// Mensajes cortos (lo aprendido con Mundo Helados y Bri: "esto es mucho texto").
const MAX_CHARS = 300;
const MAX_SENTENCES = 3;
const ACTIONS = new Set(['responder', 'agendar', 'reagendar', 'cancelar', 'ver_citas', 'no_sabe', 'no_entendi', 'pasar_al_consultorio', 'ver_reporte', 'borrar_datos', 'consultar']);
const MAX_CONSULTAS = 2; // cuántas veces la IA puede pedir datos antes de responder (26 dic 2026, regla 16c)
const MOTIVOS = new Set(['pedido', 'precio', 'clinico', 'urgencia', 'agenda', 'otro']);
const DEFAULT_CUTOFF_HOURS = 4;
const REPORT_COMMAND = /^(ver\s+)?(el\s+)?reporte(\s+del\s+dia)?$/;
// Un consultorio no receta por chat: medicamentos, dosis o "tómese…" en la respuesta de la IA = se descarta.
const CLINICAL_ADVICE_RE = /\b\d+\s?(mg|ml|miligramos)\b|\b(ibuprofeno|acetaminof[eé]n|paracetamol|amoxicilina|antibi[oó]tico|analg[eé]sico|antiinflamatorio|naproxeno|dipirona|diclofenaco|clorhexidina)\b|\bt[oó]mese\b|\bdosis\b/i;
// Lo obvio no gasta IA (lo mismo que con Bri): un sí o un no a una pregunta cerrada.
// 26 dic 2026 (regla 16c, "agentes, no flujos de palabras"): estas listas ya NO deciden cuando la IA responde; solo se usan
// de respaldo si la IA está caída (un "sí" o un "no" pelado a la pregunta pendiente).
const YES_RE = /^(si|sí|claro|dale|de acuerdo|ok|okay|listo|acepto|confirmo|correcto|perfecto|bueno|si señor|si señora|sí señor|sí señora|si claro|sí claro|si gracias|sí gracias)[\s!.👍🙏😊]*$/i;
const NO_RE = /^(no|nop|no gracias|no puedo|no acepto|no voy|no podre|no podré)[\s!.]*$/i;

// --- Dependencias (reemplazables en las pruebas) ------------------------------------------------------------------------

function realDeps() {
    return {
        say: (...a) => require('../services/bot_core').say(...a),
        history: (jid) => require('../lion-chat-readonly').getRecentMessages(jid),
        notifyOwner: async (sock, ctx, text) => {
            const ns = require('../services/notificationService');
            const admins = [...new Set([...ns.getOrdersAdminJids(), ...ns.getBusinessAdminJids()])];
            for (const a of admins) await require('../services/bot_core').say(sock, a, text, ctx);
            await ns.copyToTelegram(text);
            return admins.length;
        },
        markWaiting: (jid, reason) => require('../services/waitingHumanStore').markWaiting(process.env.BUSINESS_KEY, jid, reason),
        recordUnanswered: (jid, text, reason) => require('../services/unansweredQuestionsStore').recordUnanswered(process.env.BUSINESS_KEY, jid, text, reason),
        learnedAnswers: () => require('../services/unansweredQuestionsStore').learnedAnswers(process.env.BUSINESS_KEY, 15),
        memory: require('../services/customerMemory'),
        audit: (turn) => require('../services/replyAudit').auditTurn(turn),
        model: callModel,
        card: () => businessCard.load(),
        store: require('../services/bookingStore'),
        events: require('./citasEventos'),
        now: () => new Date()
    };
}

let deps = null;
function getDeps() { return deps || (deps = realDeps()); }
/** Solo para pruebas: reemplaza dependencias (IA simulada, envío falso, reloj fijo…). */
function _setDeps(over) { deps = over ? { ...realDeps(), ...over } : null; }

const businessKey = () => process.env.BUSINESS_KEY;

// --- IA ------------------------------------------------------------------------------------------------------------------

async function callModel(systemInstruction, userContent) {
    const key = process.env.GEMINI_API_KEY;
    if (!key || key.length < 20) throw new Error('sin GEMINI_API_KEY');
    const geminiGuard = require('../services/geminiGuard');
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

// --- Prompt ----------------------------------------------------------------------------------------------------------------

function buildPrompt(card) {
    const c = A.citasOf(card) || {};
    const cutoff = Number(c.horas_minimas_para_cambiar) > 0 ? Number(c.horas_minimas_para_cambiar) : DEFAULT_CUTOFF_HOURS;
    return [
        `Eres la persona de recepción que atiende el WhatsApp de ${card.negocio}. Tono: ${card.tono || 'amable, claro y tranquilizador'}.`,
        'Escribes en español de Colombia, frases cortas, sin tecnicismos. Nunca haces sentir mal a nadie (nada de "como le decía" o "ya le dije").',
        '',
        'LO MÁS IMPORTANTE: que ningún paciente se pierda y ahorrarle tiempo al consultorio. Si no sabes algo, NO inventes: "no_sabe" y el consultorio responde; lo que responda lo aprendes.',
        'TU TRABAJO: responder dudas con la FICHA, agendar, mover y cancelar citas con las HORAS LIBRES REALES, y pasar al consultorio lo que no puedes resolver.',
        'REGLAS:',
        '1. Responde primero EXACTAMENTE lo que preguntaron. Luego, si sirve, UNA pregunta corta para avanzar (casi siempre: ofrecer la cita).',
        '2. Datos, precios y horarios: SOLO los de la ficha, escritos igual. Si un servicio dice "valor: lo da el profesional", dilo así y ofrece la valoración. Para horas libres usa SOLO la lista HORAS LIBRES.',
        '3. SALUD (muy importante): NUNCA des diagnósticos, nombres de medicamentos, dosis ni remedios caseros, aunque insistan. Di con calidez que eso lo revisa el odontólogo en la cita y ofrece la cita. Si preguntan algo clínico que necesita respuesta del profesional: accion "pasar_al_consultorio" con motivo "clinico".',
        '4. URGENCIAS: si cuenta un dolor fuerte, un diente roto o partido, sangrado, golpe o inflamación, pon "urgencia": "prioritaria" (el sistema le avisa al consultorio y le ofrece las primeras horas de "Urgencia"). Si es grave (la cara se hincha rápido, le cuesta respirar o tragar, sangrado que no para, golpe fuerte en la cara, fiebre alta), pon "urgencia": "grave" (el sistema le da la indicación de urgencias de la ficha). No preguntes detalles del síntoma.',
        '5. NO PREGUNTES síntomas, enfermedades, medicamentos ni historia médica: para agendar solo hace falta el SERVICIO, el día, la hora y el NOMBRE de quien viene. Si no sabe qué servicio necesita, es una "Valoración".',
        '6. AGENDAR: cuando elige día y hora de HORAS LIBRES (o acepta una que ofreciste), accion "agendar" con "servicio" (el nombre exacto de la ficha), cita.fecha (YYYY-MM-DD) y cita.hora (HH:MM). Si no sabes su nombre, pídelo; cuando lo diga, ponlo en "nombre". Si la cita es para un niño o niña, el nombre es el del paciente y pon "paciente_menor": true y en "acudiente" el nombre del adulto que lo trae si lo dijo.',
        '0. ERES UN AGENTE (regla 16c del ecosistema, 26 dic 2026): entiende lo que la persona quiso decir, como lo diría cualquiera ("sip", "de una", "a las 9 de la mañana", "pasado mañana", "el otro martes"), en el contexto de la conversación y de lo que le preguntaste (PREGUNTA PENDIENTE). No esperes palabras exactas. Si te falta un dato, NO adivines: pídelo con accion "consultar" y "consulta": {"herramienta": "ver_horas" (con "fecha" YYYY-MM-DD y "servicio": horas libres reales de ese día, aunque no esté en la lista) o "mis_citas"}; el sistema te devuelve el dato y vuelves a decidir.',
        '0b. PRIMERO REVISA, DESPUÉS ACTÚA: antes de ofrecer una hora o mover una cita, mira si ese día se atiende y si hay espacio para ese servicio (HORAS LIBRES o "consultar" ver_horas).',
        `6a. ${O.PROMPT_RULES[0]}`,
        `6c. ${O.PROMPT_RULES[1]}`,
        '6b. Las horas cambian según el servicio (cada uno dura distinto y tiene su profesional). Si el servicio del que hablan es otro al de la lista, pon igual "servicio" y "agendar": el sistema revisa la hora real.',
        '7. FECHAS: lee cada fecha con el CALENDARIO. Si el día que pide ya pasó, o el día de la semana y el número no coinciden, casi siempre es una equivocación: pon igual la cita con lo que entendiste y accion "agendar"; el sistema le propone el próximo día. FESTIVOS y días sin atención: el CALENDARIO los marca; no los ofrezcas.',
        `8. REAGENDAR o CANCELAR: usa el id de SUS PRÓXIMAS CITAS en "reserva_id" (si tiene una sola, usa esa). Para reagendar incluye la cita nueva. Con menos de ${cutoff} horas para la cita no se cambia por aquí: el sistema avisa al consultorio.`,
        '8b. Si pregunta por una cita que YA tiene ("¿sí quedé para mañana?"): accion "agendar" con esa MISMA fecha y hora y el sistema le confirma que sigue en pie.',
        '9. "¿Qué citas tengo?": accion "ver_citas". Si pide que borren sus datos o que no lo vuelvan a contactar: accion "borrar_datos".',
        '10. Si pregunta algo que NO está en la ficha: accion "no_sabe" con una respuesta tipo "Déjeme confirmarlo con el consultorio y ya le cuento 🙏" y pon la pregunta en "pregunta_sin_respuesta". Si no entiendes: accion "no_entendi" y pregunta más fácil.',
        '11. Si pide hablar con una persona o con el odontólogo, o se nota molesto: accion "pasar_al_consultorio" con motivo "pedido". Si quiere negociar precios o un plan de pagos: motivo "precio".',
        '12. Nunca digas que eres un bot o una IA de entrada, pero nunca mientas: si preguntan directamente, di con naturalidad que eres el asistente virtual del consultorio y que el equipo está pendiente.',
        '13. No supongas si es hombre o mujer: fíjate en cómo habla. Mientras no lo sepas, habla neutro. Si habla de usted, de usted; si habla de tú, de tú.',
        '14. Tú no escribes la confirmación de una cita: el sistema la escribe cuando de verdad queda guardada. En "respuesta" pon solo una frase corta de acompañamiento.',
        '15. CORTO: 2 o 3 líneas, como un WhatsApp entre personas. *Negritas* solo para día y hora, máximo 1 emoji. No repitas tu mensaje anterior. Sigue el ESTILO DEL PACIENTE.',
        card.demo && card.demo.activa
            ? `16. ESTO ES UNA DEMO: quien escribe puede ser un dueño de consultorio probándote. Si pregunta qué haces, cuánto cuesta el asistente o cómo se instala en su consultorio, explícale en 2 líneas con DEMO de la ficha y accion "pasar_al_consultorio" con motivo "otro" para que Johan le escriba. Si pregunta qué recibe el dueño: accion "ver_reporte".`
            : '',
        '',
        'RESPONDE SOLO con este JSON:',
        '{"accion": "responder|agendar|reagendar|cancelar|ver_citas|no_sabe|no_entendi|pasar_al_consultorio|ver_reporte|borrar_datos|consultar", "respuesta": "texto para la persona",',
        ' "consulta": {"herramienta": "ver_horas|mis_citas", "fecha": "", "servicio": ""} (solo con accion consultar),',
        ' "servicio": "nombre exacto del servicio de la ficha", "nombre": "solo si lo dijo", "cita": {"fecha": "YYYY-MM-DD", "hora": "HH:MM"}, "reserva_id": "",',
        ' "urgencia": "grave|prioritaria|", "paciente_menor": false, "acudiente": "", "motivo": "pedido|precio|clinico|urgencia|agenda|otro (solo con pasar_al_consultorio)",',
        ' "pregunta_sin_respuesta": "", "si_no": "si|no (solo si responde a una pregunta de sí o no que le hicimos)", "tipo_mensaje": "saludo|pregunta|agenda|otro"}'
    ].filter((l) => l !== '').join('\n').replace(/\nREGLAS:/, '\n\nREGLAS:');
}

function describeHistory(history) {
    const recent = (history || []).slice(-12);
    if (!recent.length) return '(sin mensajes previos)';
    return recent.map((m) => `${m.fromMe ? 'Recepción' : 'Paciente'}: ${String(m.text || '').replace(/\s+/g, ' ').slice(0, 300)}`).join('\n');
}

function describeUpcoming(upcoming) {
    if (!upcoming.length) return 'SUS PRÓXIMAS CITAS: ninguna.';
    return `SUS PRÓXIMAS CITAS: ${upcoming.map((x) => `[id ${x.id}] ${x.etiqueta} — ${x.servicio}${x.profesional ? ` con ${x.profesional}` : ''}`).join('; ')}`;
}

function buildUserContent({ card, T, history, text, style, memoryLine, extra }) {
    const today = T.now;
    return [
        `HOY ES: ${A.dateLabel(A.isoDate(today))} (${A.isoDate(today)}), ${A.timeLabel(`${today.getHours()}:${today.getMinutes()}`)}.`,
        `CALENDARIO: ${A.describeCalendar(card, today)}`,
        '', 'FICHA DEL NEGOCIO (la única verdad):', businessCard.describe(card),
        '', 'SERVICIOS (nombre | valor | duración | profesional | nota):', A.describeServices(card, businessCard.cop),
        card.citas && card.citas.urgencias ? `URGENCIAS (lo dice el sistema, no tú): ${card.citas.urgencias}` : '',
        card.demo && card.demo.activa ? `DEMO: ${card.demo.extras || ''}` : '',
        '', 'QUIÉN ESCRIBE:', T.state.nombre ? `NOMBRE: ${T.state.nombre}` : 'NOMBRE: todavía no lo sabemos.', describeUpcoming(T.upcoming),
        '', `HORAS LIBRES para "${T.service ? T.service.nombre : '(sin servicio)'}" (fecha: horas de inicio):`, A.describeAvailability(T.av),
        T.state.pending ? `\nCITA PENDIENTE (esperando su nombre): ${T.state.pending.servicio} ${T.state.pending.fecha} ${T.state.pending.hora}. Cuando diga su nombre, accion "agendar" con esa cita y el nombre.` : '',
        O.describe(T.state.oferta, A) ? `\nOFERTA PENDIENTE (lo último que le ofreciste${T.state.servicio ? ` para ${T.state.servicio}` : ''}; si responde "sí" o elige una, es de aquí): ${O.describe(T.state.oferta, A)}` : '',
        O.hourHint(T.state.oferta, text, A),
        '', `ESTILO DEL PACIENTE: ${conversationStyle.describe(style)}`,
        memoryLine ? `MEMORIA: ${memoryLine}` : '',
        '', 'CONVERSACIÓN RECIENTE:', describeHistory(history), '',
        `MENSAJE NUEVO: "${text}"`,
        extra ? `\n${extra}` : ''
    ].filter((l) => l !== null && l !== undefined && l !== '').join('\n');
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

const splitSentences = (t) => String(t || '').split(/(?<=[.!?¿¡…])\s+(?=[¿¡A-ZÁÉÍÓÚÑ])/).filter((x) => x.trim());

/** Deja una respuesta larga en lo esencial, sin perder la pregunta final (lo de Bri, 5 dic 2026). */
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

function cleanName(n) {
    const s = String(n || '').replace(/[^\p{L}\s'.-]/gu, ' ').replace(/\s+/g, ' ').trim();
    if (!s || s.length > 40) return '';
    return s.split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

/** Revisa la respuesta de la IA: JSON, tono, nada clínico, cifras ancladas a la ficha y la agenda, no repetirse. */
function validate(out, { sources, lastBot }) {
    if (!out) return { ok: false, reason: 'no vino en JSON' };
    const accion = ACTIONS.has(out.accion) ? out.accion : 'responder';
    const respuesta = String(out.respuesta || '').trim();
    const urgencia = ['grave', 'prioritaria'].includes(String(out.urgencia || '').trim()) ? String(out.urgencia).trim() : '';
    const siNo = ['si', 'no'].includes(out.si_no) ? out.si_no : '';
    const toolAction = ['agendar', 'reagendar', 'cancelar', 'ver_citas', 'ver_reporte', 'consultar'].includes(accion);
    const needsText = !toolAction && !urgencia && !siNo && !cleanName(out.nombre);
    if (needsText && !respuesta) return { ok: false, reason: 'respuesta vacía' };
    if (/como le dec[ií]a|como te dec[ií]a|ya le dije|ya te dije|se lo repito|te lo repito/i.test(respuesta)) return { ok: false, reason: 'tono de regaño' };
    if (CLINICAL_ADVICE_RE.test(respuesta)) return { ok: false, reason: 'consejo médico (medicamento o dosis): eso lo dice el odontólogo, no la recepción' };
    const g = G.groundAnswerClaims(respuesta, sources);
    if (g.dropped.length) return { ok: false, reason: `cifras que no están en la ficha ni en la agenda: ${g.dropped.join(' | ').slice(0, 120)}` };
    if (needsText && lastBot && respuesta === String(lastBot).trim()) return { ok: false, reason: 'repite el mensaje anterior' };
    const c = out.cita && typeof out.cita === 'object' ? { fecha: String(out.cita.fecha || '').trim(), hora: A.normHour(out.cita.hora) } : null;
    const v = {
        ok: true, accion, respuesta, urgencia, siNo,
        servicio: String(out.servicio || '').trim(),
        nombre: cleanName(out.nombre),
        cita: c && A.isIsoDate(c.fecha) && c.hora ? c : null,
        dia: c && A.isIsoDate(c.fecha) && !c.hora ? c.fecha : '', // 26 dic 2026: un día sin hora ya no se pierde
        consulta: accion === 'consultar' && out.consulta && typeof out.consulta === 'object'
            ? { herramienta: String(out.consulta.herramienta || '').trim(), fecha: String(out.consulta.fecha || '').trim(), servicio: String(out.consulta.servicio || '').trim() } : null,
        reservaId: String(out.reserva_id || '').trim(),
        menor: out.paciente_menor === true,
        acudiente: cleanName(out.acudiente),
        motivo: MOTIVOS.has(String(out.motivo || '').trim()) ? String(out.motivo).trim() : '',
        pregunta: String(out.pregunta_sin_respuesta || '').trim(),
        tipoMensaje: String(out.tipo_mensaje || '').trim()
    };
    const sentences = splitSentences(respuesta).length;
    if (respuesta.length > MAX_CHARS || sentences > MAX_SENTENCES) {
        return { ok: false, tooLong: true, short: { ...v, respuesta: shorten(respuesta) },
            reason: respuesta.length > MAX_CHARS ? `muy larga (máximo ${MAX_CHARS} letras)` : `muy larga (${sentences} frases; máximo ${MAX_SENTENCES} cortas)` };
    }
    return v;
}

// --- Avisos ----------------------------------------------------------------------------------------------------------------

function wa(jid) {
    const j = String(jid);
    if (/@lid$/.test(j)) return 'ábrelo en el WhatsApp del negocio (chat de esta persona)';
    return `https://wa.me/${j.split('@')[0]}`;
}

const isDemo = (card) => !!(card && card.demo && card.demo.activa);

/**
 * Aviso al consultorio. En la DEMO, quien prueba también ve el aviso tal cual le llegaría al dueño: así entiende que
 * nada se le escapa (y Johan, que es el "consultorio" de la demo, se entera de quién la está probando).
 */
async function avisarConsultorio(T, text) {
    try { await T.d.notifyOwner(T.sock, T.ctx, text); } catch (e) { logger.error(`[citas-agente] no se pudo avisar al consultorio: ${e.message}`); }
    if (isDemo(T.card)) {
        try { await T.d.say(T.sock, T.jid, `📲 _Así le llega este aviso al consultorio:_\n${text.replace(/\n?👉 .*$/s, '')}`, T.ctx); } catch (_) { /* best-effort */ }
    }
}

// Si no dijo su nombre en este chat pero ya tiene cita, se usa el nombre de su cita (para los avisos y el reporte).
function quien(T) { return T.state.nombre || ((T.upcoming || [])[0] || { appointment: {} }).appointment.customerName || 'Paciente sin nombre'; }

const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

function record(T, tipo, detalle) {
    const nombre = quien(T) === 'Paciente sin nombre' ? '' : quien(T);
    try { T.d.events.record(businessKey(), tipo, { jid: T.jid, nombre, detalle }, T.now); } catch (_) { /* best-effort */ }
}

async function pasarAlConsultorio(T, motivo, reasonKey, textoPaciente) {
    const { jid, userSession, d } = T;
    const why = reasonKey ? `${escalationPolicy.REASON_TEXT[reasonKey] || reasonKey}. ` : '';
    await avisarConsultorio(T, `🙋 *${quien(T)} necesita que lo atiendan*\n${why}${motivo}\n👉 ${wa(jid)}`);
    userSession.waitingForHuman = true;
    userSession.phase = PHASE.WAITING_HUMAN;
    userSession.frustrationReason = `Agente de citas: ${motivo}`;
    userSession.frustrationTimestamp = Date.now();
    T.state.missStreak = 0;
    try { d.markWaiting(jid, userSession.frustrationReason); } catch (_) { /* best-effort */ }
    record(T, 'paso_consultorio', motivo.slice(0, 80));
    await d.say(T.sock, jid, textoPaciente || 'Ya le paso su mensaje al *consultorio* para que lo atiendan personalmente; en un momento le escriben por aquí 🙏', T.ctx);
    return null;
}

// --- Herramientas ----------------------------------------------------------------------------------------------------------

function cutoffHours(card) {
    const c = A.citasOf(card) || {};
    return Number(c.horas_minimas_para_cambiar) > 0 ? Number(c.horas_minimas_para_cambiar) : DEFAULT_CUTOFF_HOURS;
}

function withinCutoff(T, when) {
    return when.getTime() - T.now.getTime() < cutoffHours(T.card) * 3600 * 1000;
}

function serviceFor(T, name) {
    return A.findService(T.card, name) || T.service || A.defaultService(T.card);
}

function confirmText(T, { nombre, servicio, fecha, hora }) {
    const hola = nombre ? `¡Listo, ${nombre.split(' ')[0]}!` : '¡Listo!';
    const con = servicio.profesional ? ` con ${servicio.profesional.replace(/\s*\(.*\)$/, '')}` : '';
    return `${hola} Quedó su cita de *${servicio.nombre}* el *${A.dateLabel(fecha)}* a las *${A.timeLabel(hora)}*${con} ✅\nUn día antes le escribo para confirmar 😊`;
}

/** La cita por la que pregunta ya es suya: se confirma (Andrea con Bri, 18 dic 2026). */
function ownAppointment(T, cita) {
    if (!cita) return null;
    const delDia = T.upcoming.filter((x) => x.fecha === cita.fecha);
    const exacta = delDia.find((x) => x.hora === cita.hora);
    if (exacta) return exacta;
    const h12 = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); return `${h % 12}:${m || 0}`; };
    const parecidas = delDia.filter((x) => h12(x.hora) === h12(cita.hora));
    return parecidas.length === 1 ? parecidas[0] : null;
}

function offerText(T, service, intro) {
    const av = A.availability({ store: T.d.store, businessKey: businessKey(), card: T.card, service, now: T.now });
    const sug = A.suggestionLines(av);
    // Lo ofrecido queda anotado (mismas horas de suggestionLines: 2 por día, 4 en total) para entender su "sí".
    let n = 0;
    O.remember(T.state, av.map((x) => ({ fecha: x.fecha, horas: x.horas.slice(0, 2).filter(() => n++ < 4) })), T.now.getTime());
    return `${intro}${sug ? `\nEstas son las horas más cercanas para *${service.nombre}*:\n${sug}\n¿Cuál le sirve?` : ' Déjeme revisar con el consultorio los próximos espacios.'}`;
}

/** La fecha ya pasó: casi siempre es una equivocación; la primera vez se le propone el próximo día con ese nombre. */
async function pastDateReply(T, service, cita) {
    const when = new Date(`${cita.fecha}T${cita.hora || '23:59'}:00`);
    if (Number.isNaN(when.getTime()) || when >= T.now) return undefined;
    if (T.state.fechaPasada) {
        T.state.fechaPasada = null;
        return pasarAlConsultorio(T, `Insiste en una cita de un día que ya pasó (${A.dateLabel(cita.fecha)} ${A.timeLabel(cita.hora)}). Ya se le ofreció el próximo día.`, null,
            'Listo, le paso su mensaje al *consultorio* para que le ayuden con esa fecha 🙏');
    }
    T.state.fechaPasada = cita.fecha;
    const dow = new Date(`${cita.fecha}T12:00:00`).getDay();
    for (let i = 0; i < 14; i++) {
        const iso = A.isoDate(new Date(T.now.getFullYear(), T.now.getMonth(), T.now.getDate() + i));
        if (new Date(`${iso}T12:00:00`).getDay() !== dow) continue;
        const horas = A.freeHours({ store: T.d.store, businessKey: businessKey(), card: T.card, service, iso, now: T.now });
        if (!horas.length) continue;
        const pasado = `El *${A.dateLabel(cita.fecha)}* ya pasó 😊 Creo que se refiere a este *${A.dateLabel(iso)}*:`;
        return horas.includes(cita.hora)
            ? `${pasado} tengo libre a las *${A.timeLabel(cita.hora)}*, ¿se la aparto?`
            : `${pasado} tengo libre a las ${horas.slice(0, 4).map((h) => `*${A.timeLabel(h)}*`).join(', ')}. ¿Cuál le sirve?`;
    }
    return offerText(T, service, `El *${A.dateLabel(cita.fecha)}* ya pasó 😊`);
}

/** Día sin atención (festivo, domingo) o fuera del horario. undefined si el día y la hora sí se atienden. */
function closedDayReply(T, service, cita) {
    const festivo = A.closedHoliday(T.card, cita.fecha);
    if (festivo) return offerText(T, service, `El *${A.dateLabel(cita.fecha)}* es festivo (${festivo}) y no hay atención 😊`);
    if (!A.dayRanges(T.card, cita.fecha).length) return offerText(T, service, `El *${A.dateLabel(cita.fecha)}* no atendemos 😊`);
    return undefined;
}

/** Revisa la cita pedida contra la agenda real. Devuelve { ok, service, startsAt } o { reply } con lo que se le dice. */
async function checkSlot(T, service, cita) {
    const past = await pastDateReply(T, service, cita);
    if (past !== undefined) return { reply: past };
    T.state.fechaPasada = null; // pidió un día que sí viene: ya no cuenta como insistir
    const closed = closedDayReply(T, service, cita);
    if (closed !== undefined) return { reply: closed };
    const horas = A.freeHours({ store: T.d.store, businessKey: businessKey(), card: T.card, service, iso: cita.fecha, now: T.now });
    if (!horas.includes(cita.hora)) {
        if (horas.length) {
            return { reply: `A las *${A.timeLabel(cita.hora)}* del *${A.dateLabel(cita.fecha)}* no tengo espacio para *${service.nombre}* 😔 Ese día tengo libre a las ${horas.slice(0, 4).map((h) => `*${A.timeLabel(h)}*`).join(', ')}. ¿Le sirve alguna?` };
        }
        return { reply: offerText(T, service, `El *${A.dateLabel(cita.fecha)}* ya no tengo espacio para *${service.nombre}* 😔`) };
    }
    return { ok: true, service, startsAt: `${cita.fecha}T${cita.hora}:00` };
}

/**
 * Eligió un día pero no la hora (26 dic 2026, lección 8c de docs/AGENTES_DE_CITAS_LECCIONES.md). La IA dice qué día
 * entendió y el programa muestra las horas libres reales de ese día (la IA nunca escribe listas: el recorte por largo
 * se las come), y las deja como oferta para entender el "sí" o la hora que venga.
 */
async function dayOffer(T, service, fecha) {
    const past = await pastDateReply(T, service, { fecha, hora: '' });
    if (past !== undefined) return past;
    const closed = closedDayReply(T, service, { fecha, hora: '' });
    if (closed !== undefined) return closed;
    const horas = A.freeHours({ store: T.d.store, businessKey: businessKey(), card: T.card, service, iso: fecha, now: T.now });
    if (!horas.length) return offerText(T, service, `El *${A.dateLabel(fecha)}* ya no tengo espacio para *${service.nombre}* 😔`);
    const lista = horas.slice(0, 12);
    const otraVez = T.state.oferta && (T.state.oferta.dias || []).some((o) => o.fecha === fecha);
    O.remember(T.state, [{ fecha, horas: lista }], T.now.getTime());
    const horasTxt = lista.map((h) => `*${A.timeLabel(h)}*`).join(', ') + (horas.length > lista.length ? ` y ${horas.length - lista.length} más` : '');
    return otraVez
        ? `¿A qué hora le aparto el *${A.dateLabel(fecha)}*? Tengo ${horasTxt}`
        : `El *${A.dateLabel(fecha)}* tengo libre para *${service.nombre}* a las ${horasTxt}. ¿Cuál le sirve?`;
}

/**
 * Herramientas de consulta del agente (26 dic 2026, regla 16c). La IA pide un dato que no tiene a la vista (las horas
 * de un día lejano para un servicio, sus citas) y el programa se lo da desde la agenda. Solo lee: nada se agenda aquí.
 * En fácil: la recepcionista mira el cuaderno antes de contestar.
 */
function runConsulta(T, c) {
    const h = c && c.herramienta;
    if (h === 'ver_horas') {
        const fecha = A.isIsoDate(c.fecha || '') ? c.fecha : '';
        if (!fecha) return 'ver_horas: falta la fecha (YYYY-MM-DD).';
        const service = serviceFor(T, c.servicio || T.state.servicio) || T.service;
        if (!service) return 'ver_horas: la ficha no tiene servicios para agendar.';
        if (new Date(`${fecha}T23:59:00`) < T.now) return `ver_horas ${fecha} (${A.dateLabel(fecha)}): ese día ya pasó.`;
        const festivo = A.closedHoliday(T.card, fecha);
        if (festivo) return `ver_horas ${fecha} (${A.dateLabel(fecha)}): festivo (${festivo}), no hay atención.`;
        if (!A.dayRanges(T.card, fecha).length) return `ver_horas ${fecha} (${A.dateLabel(fecha)}): ese día no se atiende.`;
        const horas = A.freeHours({ store: T.d.store, businessKey: businessKey(), card: T.card, service, iso: fecha, now: T.now });
        return `ver_horas ${fecha} (${A.dateLabel(fecha)}) para ${service.nombre}: ${horas.length ? horas.map((x) => `${x} (${A.timeLabel(x)})`).join(', ') : 'sin horas libres'}.`;
    }
    if (h === 'mis_citas') return `mis_citas: ${T.upcoming.length ? T.upcoming.map((x) => `[id ${x.id}] ${x.servicio} ${x.etiqueta}`).join('; ') : 'ninguna'}.`;
    return `consulta desconocida "${h}": usa ver_horas o mis_citas.`;
}

/** Agenda de verdad. Devuelve el texto para el paciente (o null si ya se manejó). */
async function toolAgendar(T, v) {
    const { d, state } = T;
    const service = serviceFor(T, v.servicio);
    if (!service) return pasarAlConsultorio(T, 'Quiere una cita, pero la ficha no tiene servicios para agendar.', null);
    T.service = service;
    state.servicio = service.nombre;
    if (!v.cita && v.dia) return dayOffer(T, service, v.dia);
    if (!v.cita) return offerText(T, service, `¡Con gusto le agendo *${service.nombre}*!`);
    const suya = ownAppointment(T, v.cita);
    if (suya) return `¡Sí! Su cita de *${suya.servicio}* del *${suya.etiqueta}* sigue en pie ✅ Lo esperamos 😊`;
    const nombre = v.nombre || state.nombre;
    const notes = v.menor ? `paciente menor${v.acudiente ? `; acudiente: ${v.acudiente}` : ''}` : (state.pending && state.pending.notes) || '';
    if (!nombre) {
        state.pending = { servicio: service.nombre, fecha: v.cita.fecha, hora: v.cita.hora, notes };
        return v.menor ? '¡Con gusto! ¿Me regala el *nombre del niño o la niña* para dejar la cita a su nombre?' : '¡Con gusto le aparto la cita! 🙌 ¿Me regala su *nombre* para dejarla a su nombre?';
    }
    state.nombre = nombre;
    const slot = await checkSlot(T, service, v.cita);
    if (!slot.ok) return slot.reply;
    // Ley 1581 de 2012: la autorización para guardar sus datos va ANTES de la primera cita (una sola vez por persona).
    if (!state.consentAt) {
        state.pending = { servicio: service.nombre, fecha: v.cita.fecha, hora: v.cita.hora, notes };
        state.esperando = 'consentimiento';
        const txt = (A.citasOf(T.card) || {}).datos_personales || 'Para agendar guardamos su nombre y su número solo para gestionar su cita.';
        return `Antes de apartarle el *${A.dateLabel(v.cita.fecha)}* a las *${A.timeLabel(v.cita.hora)}*: ${txt}\n¿Está de acuerdo? (sí/no)`;
    }
    const phone = String(T.jid).split('@')[0];
    const res = d.store.bookAppointment(businessKey(), {
        professionalId: service.profesionalId, phone, customerName: nombre, serviceName: service.nombre,
        startsAt: slot.startsAt, durationMinutes: service.duracion, consentAt: state.consentAt, notes
    });
    if (!res || !res.ok) return offerText(T, service, 'Uy, esa hora se acaba de ocupar 😔');
    state.pending = null;
    state.esperando = null;
    const cuando = `${A.dateLabel(v.cita.fecha)} ${A.timeLabel(v.cita.hora)}`;
    T.booked = true;
    record(T, 'agendo', `${service.nombre} · ${cuando}`);
    await avisarConsultorio(T, `🦷 *Nueva cita*: ${nombre}${notes ? ` (${notes})` : ''}\n${service.nombre} · ${cuando}${service.profesional ? ` · ${service.profesional}` : ''}\n👉 ${wa(T.jid)}`);
    return confirmText(T, { nombre, servicio: service, fecha: v.cita.fecha, hora: v.cita.hora });
}

function pickAppointment(T, reservaId) {
    if (reservaId) return T.upcoming.find((x) => x.id === reservaId) || null;
    return T.upcoming.length === 1 ? T.upcoming[0] : null;
}

const listUpcoming = (T) => T.upcoming.map((x) => `• *${x.etiqueta}* — ${x.servicio}`).join('\n');

async function toolCancelar(T, v) {
    const { d } = T;
    if (!T.upcoming.length) return 'No tiene citas agendadas por ahora 😊 ¿Quiere que le aparte una?';
    const a = pickAppointment(T, v.reservaId);
    if (!a) return `¿Cuál cita quiere cancelar?\n${listUpcoming(T)}`;
    if (withinCutoff(T, a.when)) {
        return pasarAlConsultorio(T, `Quiere cancelar su cita de ${a.servicio} del ${a.etiqueta}, que es en menos de ${cutoffHours(T.card)} horas.`, null,
            `Su cita es en menos de ${cutoffHours(T.card)} horas, así que le aviso al *consultorio* para que le confirmen 🙏`);
    }
    d.store.cancelAppointment(businessKey(), a.id);
    record(T, 'cancelo', `${a.servicio} · ${a.etiqueta}`);
    await avisarConsultorio(T, `❌ *Cita cancelada*: ${quien(T)}\n${a.servicio} · ${a.etiqueta} (ese espacio quedó libre)\n👉 ${wa(T.jid)}`);
    return `Listo, cancelé su cita de *${a.servicio}* del *${a.etiqueta}* ✅ ¿Quiere que le busque otro día?`;
}

async function toolReagendar(T, v) {
    const { d, state } = T;
    if (!T.upcoming.length) return toolAgendar(T, v);
    const suya = v.cita && ownAppointment(T, v.cita);
    if (suya) return `¡Sí! Su cita de *${suya.servicio}* del *${suya.etiqueta}* sigue en pie ✅`;
    const a = pickAppointment(T, v.reservaId || state.moverId);
    if (!a) return `¿Cuál cita quiere mover?\n${listUpcoming(T)}`;
    const service = A.findService(T.card, a.servicio) || serviceFor(T, v.servicio);
    T.service = service;
    if (!v.cita) {
        state.moverId = a.id;
        return offerText(T, service, `Claro, movemos su cita de *${a.servicio}* del *${a.etiqueta}*.`);
    }
    if (withinCutoff(T, a.when)) {
        return pasarAlConsultorio(T, `Quiere mover su cita de ${a.servicio} del ${a.etiqueta} (es en menos de ${cutoffHours(T.card)} horas) al ${A.dateLabel(v.cita.fecha)} ${A.timeLabel(v.cita.hora)}.`, null,
            `Su cita es en menos de ${cutoffHours(T.card)} horas, así que le aviso al *consultorio* para que le ayuden a moverla 🙏`);
    }
    const slot = await checkSlot(T, service, v.cita);
    if (!slot.ok) { state.moverId = a.id; return slot.reply; }
    const res = d.store.rescheduleAppointment(businessKey(), a.id, slot.startsAt);
    if (!res || !res.ok) return offerText(T, service, 'Uy, esa hora se acaba de ocupar 😔');
    state.moverId = null;
    T.booked = true;
    const nueva = `${A.dateLabel(v.cita.fecha)} ${A.timeLabel(v.cita.hora)}`;
    record(T, 'reagendo', `${a.servicio} · ${a.etiqueta} → ${nueva}`);
    await avisarConsultorio(T, `🔁 *Cita movida*: ${quien(T)}\n${a.servicio}: ${a.etiqueta} → ${nueva}\n👉 ${wa(T.jid)}`);
    return `¡Hecho! 🙌 Moví su cita de *${a.servicio}* al *${A.dateLabel(v.cita.fecha)}* a las *${A.timeLabel(v.cita.hora)}*. Un día antes le escribo para confirmar 😊`;
}

function toolVerCitas(T) {
    if (!T.upcoming.length) return 'Por ahora no tiene citas agendadas 😊 ¿Quiere que le aparte una?';
    return `Sus próximas citas 🦷\n${T.upcoming.map((x) => `• *${x.etiqueta}* — ${x.servicio}${x.profesional ? ` (${x.profesional})` : ''}`).join('\n')}`;
}

/** Urgencias: lo grave recibe la indicación de la ficha y pasa al consultorio; lo prioritario se avisa y se agenda pronto. */
async function handleUrgency(T, v) {
    const c = A.citasOf(T.card) || {};
    record(T, 'urgencia', v.urgencia);
    if (v.urgencia === 'grave') {
        return pasarAlConsultorio(T, '🚨 Posible URGENCIA GRAVE: escríbele o llámalo ya.', null,
            `${c.urgencias || 'Si es grave, vaya a urgencias o llame a la línea 123.'}\nYa le aviso al *consultorio* para que lo contacten de inmediato 🙏`);
    }
    const urg = A.services(T.card).find((s) => /urgenc/i.test(s.nombre)) || serviceFor(T, v.servicio);
    T.service = urg;
    T.state.servicio = urg.nombre;
    await avisarConsultorio(T, `🚨 *Urgencia (dolor o diente roto)*: ${quien(T)} necesita prioridad.\n👉 ${wa(T.jid)}`);
    const intro = 'Lamento mucho que esté con esa molestia 🙏 Ya le avisé al *consultorio* para darle prioridad.';
    const av = A.availability({ store: T.d.store, businessKey: businessKey(), card: T.card, service: urg, now: T.now, maxDays: 2 });
    const sug = A.suggestionLines(av, 3);
    return sug ? `${intro} Los primeros espacios son:\n${sug}\n¿Le aparto uno?` : `${intro} En un momento le escriben para darle la primera hora.`;
}

// --- Recordatorio del día antes: la respuesta ------------------------------------------------------------------------------

/** La cita de la que se le preguntó "¿confirma?" (recordatorio enviado, sin confirmar, sin responder aún). */
function pendingReminder(T) {
    const answered = new Set(T.state.recordatoriosRespondidos || []);
    return T.upcoming.find((x) => x.appointment.dayBeforeRemindedAt && !x.appointment.confirmedAt && !answered.has(x.id)) || null;
}

async function answerReminder(T, a, siNo) {
    T.state.recordatoriosRespondidos = [...(T.state.recordatoriosRespondidos || []), a.id].slice(-10);
    if (siNo === 'si') {
        T.d.store.markConfirmed(businessKey(), a.id);
        record(T, 'confirmo', `${a.servicio} · ${a.etiqueta}`);
        return `¡Gracias! Lo esperamos el *${a.etiqueta}* 😊`;
    }
    record(T, 'no_viene', `${a.servicio} · ${a.etiqueta}`);
    await avisarConsultorio(T, `⚠️ *No viene*: ${quien(T)} avisó que no puede ir a su cita de ${a.servicio} (${a.etiqueta}). Le ofrecí moverla.\n👉 ${wa(T.jid)}`);
    T.state.moverId = a.id;
    const service = A.findService(T.card, a.servicio) || A.defaultService(T.card);
    return offerText(T, service, 'Gracias por avisar 🙏 ¿La movemos para otro día?');
}

// --- Reporte (demo) --------------------------------------------------------------------------------------------------------

function demoReport(T) {
    const reporte = require('./citasReporte');
    const text = reporte.buildDailyReport({ store: T.d.store, businessKey: businessKey(), card: T.card, events: T.d.events, now: T.now, forceSend: true });
    return `📊 _Esto le llega al dueño cada noche (con lo que ha pasado hoy en la demo):_\n\n${text}`;
}

// --- Entrada ---------------------------------------------------------------------------------------------------------------

/**
 * @returns {Promise<boolean>} true si el agente atendió el mensaje; false si no le toca (sin ficha de citas, o la
 *   conversación la tiene el consultorio) y el mensaje sigue su camino normal.
 */
async function processMessage(sock, jid, text, userSession, ctx) {
    if (!userSession || userSession.phase === PHASE.WAITING_HUMAN || typeof text !== 'string' || !text.trim()) return false;
    const d = getDeps();
    let card;
    try { card = d.card(); } catch (e) { logger.error(`[citas-agente] ${e.message}`); return false; }
    if (!card || !A.citasOf(card)) return false;

    const state = userSession.citasAgent || (userSession.citasAgent = {});
    const now = d.now();
    O.expire(state, now.getTime());
    const phone = String(jid).split('@')[0];
    const T = { sock, jid, userSession, ctx, card, d, state, text, now, booked: false };
    T.upcoming = A.upcomingFor({ store: d.store, businessKey: businessKey(), card, phone, now });
    T.service = A.findService(card, state.servicio) || A.defaultService(card);
    T.av = A.availability({ store: d.store, businessKey: businessKey(), card, service: T.service, now });
    const history = d.history(jid) || [];
    const past = history.filter((m) => !m.fromMe).slice(-6).map((m) => m.text).reverse();
    T.customerTexts = [text, ...past];
    const lastBot = (history.filter((m) => m.fromMe).slice(-1)[0] || {}).text || '';
    const style = conversationStyle.detectStyle(T.customerTexts);
    const remember = (outcome) => { try { d.memory.recordTurn(businessKey(), jid, { style, outcome }); } catch (_) { /* best-effort */ } };
    const send = async (msg, accion) => {
        await d.say(sock, jid, msg, ctx);
        try { d.audit({ jid, phase: userSession.phase, customerText: text, replies: [{ content: msg }], path: 'agent' }); } catch (_) { /* best-effort */ }
        logger.info(`[citas-agente] ${jid} -> ${accion}`);
    };
    const finish = async (msg, accion) => {
        if (msg) await send(msg, accion);
        if (userSession.phase !== PHASE.WAITING_HUMAN) userSession.phase = PHASE.CITA_MENU;
        remember(T.booked ? 'agendo' : 'conversando');
        return true;
    };
    const plain = String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();

    // 0. DEMO: se presenta una vez y a Johan le llega quién la está probando (es un posible cliente).
    let justPresented = false;
    if (isDemo(card) && !state.presentado) {
        state.presentado = true;
        justPresented = true;
        await send(card.demo.presentacion || `¡Hola! 👋 Soy el asistente de la demo de *${card.negocio}*.`, 'demo_presentacion');
        record(T, 'demo_visita', '');
        try { await d.notifyOwner(sock, ctx, `👀 *Alguien está probando la demo de ${card.negocio}*\nPrimer mensaje: "${text.slice(0, 120)}"\n👉 ${wa(jid)}`); } catch (_) { /* best-effort */ }
    }
    if (isDemo(card) && REPORT_COMMAND.test(plain)) return finish(demoReport(T), 'ver_reporte');

    // 1. Pide una persona o está molesto: no hace falta preguntarle a la IA.
    const esc = escalationPolicy.shouldEscalate(T.customerTexts);
    if (esc.ok) { await pasarAlConsultorio(T, 'lo pidió o se nota molesto', esc.reason); return finish(null, 'escalado'); }

    // 2. Preguntas pendientes (autorización de datos, confirmación del recordatorio): las entiende la IA con el contexto
    // (26 dic 2026, regla 16c: "agentes, no flujos de palabras"). Las listas YES_RE/NO_RE quedan solo de respaldo si la
    // IA está caída. En fácil: el bot ya no busca "sí" en una lista; lee lo que la persona quiso decir.
    const reminder = pendingReminder(T);
    const obvious = YES_RE.test(text.trim()) ? 'si' : NO_RE.test(text.trim()) ? 'no' : '';

    // 3. La IA lee la ficha, la agenda y al paciente, y decide.
    let memoryLine = '';
    try { memoryLine = d.memory.describeCustomer(businessKey(), jid); } catch (_) { memoryLine = ''; }
    let learned = [];
    try { learned = d.learnedAnswers() || []; } catch (_) { learned = []; }
    const learnedText = learned.map((l) => `- "${l.pregunta}" -> ${l.respuesta}`).join('\n');
    const hints = [
        learnedText ? `LO QUE EL CONSULTORIO YA RESPONDIÓ (úsalo igual si preguntan lo mismo):\n${learnedText}` : '',
        state.esperando === 'consentimiento' && state.pending ? `PREGUNTA PENDIENTE: le pedimos autorización para guardar sus datos y agendar ${state.pending.servicio} el ${state.pending.fecha} a las ${state.pending.hora}. Si responde que sí o que no, pon "si_no".` : '',
        reminder && !state.esperando ? `PREGUNTA PENDIENTE: le recordamos su cita de ${reminder.servicio} del ${reminder.etiqueta} y le preguntamos si confirma. Si responde que sí o que no, pon "si_no".` : '',
        justPresented ? 'Acabas de enviarle la presentación de la demo: si solo saludó, no te vuelvas a presentar.' : ''
    ].filter(Boolean).join('\n\n');
    const system = buildPrompt(card);
    let content = buildUserContent({ card, T, history, text, style, memoryLine, extra: hints });
    const sources = [businessCard.describe(card), A.describeServices(card, businessCard.cop), A.describeAvailability(T.av, 99), A.describeCalendar(card, now),
        describeUpcoming(T.upcoming), text, learnedText, (A.citasOf(card) || {}).urgencias || '', card.demo ? JSON.stringify(card.demo) : '',
        T.av.map((x) => x.horas.map((h) => A.timeLabel(h)).join(' ')).join(' ')].join('\n');
    let v = null;
    let consultas = 0;
    let fuentes = sources;
    for (let attempt = 1; attempt <= 2; attempt++) {
        let raw;
        try {
            raw = await d.model(system, content);
        } catch (e) {
            logger.warn(`[citas-agente] la IA no respondió: ${e.message}`);
            // Respaldo con la IA caída: un "sí" o un "no" pelado a la pregunta pendiente se entiende igual.
            if (state.esperando === 'consentimiento' && state.pending && obvious) return finish(await answerConsent(T, obvious), 'consentimiento');
            if (!state.esperando && reminder && obvious) return finish(await answerReminder(T, reminder, obvious), 'recordatorio');
            const urg = (A.citasOf(card) || {}).urgencias;
            try { await d.notifyOwner(sock, ctx, `⚠️ El asistente no pudo responder (IA sin servicio). Atiende a esta persona: ${wa(jid)}\nDijo: "${text.slice(0, 200)}"`); } catch (_) { /* best-effort */ }
            await send(`Ya le paso su mensaje al *consultorio*, en un momento le responden 🙏${urg ? `\n${urg}` : ''}`, 'ia_caida');
            return true;
        }
        v = validate(parse(raw), { sources: fuentes, lastBot });
        if (v.ok && v.accion === 'consultar' && consultas < MAX_CONSULTAS) {
            // La IA pidió un dato: el programa se lo da desde la agenda y ella vuelve a decidir.
            consultas++;
            attempt--;
            const dato = runConsulta(T, v.consulta);
            logger.info(`[citas-agente] consulta: ${dato.slice(0, 120)}`);
            content += `\n\nRESULTADO DE TU CONSULTA (datos reales de la agenda): ${dato}\nAhora responde en el JSON pedido.`;
            fuentes += `\n${dato}`;
            continue;
        }
        if (v.ok && v.accion === 'consultar') v = { ...v, accion: v.respuesta ? 'responder' : 'no_entendi', respuesta: v.respuesta || 'Déjeme revisar bien y ya le cuento 😊' };
        if (v.ok) break;
        if (v.tooLong && attempt === 2) { v = v.short; break; }
        logger.warn(`[citas-agente] respuesta descartada (${v.reason})${attempt === 1 ? ', se pide otra' : ''}`);
        content += `\n\nOJO: tu respuesta anterior se descartó (${v.reason}). Usa SOLO datos de la ficha y de la agenda, nada de medicamentos ni diagnósticos, sé breve (2 o 3 frases cortas) y responde en el JSON pedido.`;
    }
    if (!v.ok) {
        // 26 dic 2026: antes de "no le entendí", ¿escribió una hora de lo que se le acaba de ofrecer? ("500" -> 5:00 a. m.)
        const unaHora = O.singleHour(state.oferta, text);
        v = unaHora ? { ok: true, accion: 'agendar', respuesta: '', cita: unaHora, servicio: state.servicio || '' }
            : { ok: true, accion: 'no_entendi', respuesta: 'Perdón, no le entendí bien 🙏 ¿Me lo cuenta de otra forma? Por ejemplo: qué servicio necesita o qué día quiere venir.' };
    }
    if (v.nombre) state.nombre = v.nombre;
    if (v.servicio && A.findService(card, v.servicio)) state.servicio = A.findService(card, v.servicio).nombre;

    // 4. Respuestas a una pregunta cerrada que la IA entendió (sí/no con otras palabras).
    if (v.siNo && state.esperando === 'consentimiento' && state.pending) return finish(await answerConsent(T, v.siNo), 'consentimiento');
    if (v.siNo && reminder && !state.esperando) return finish(await answerReminder(T, reminder, v.siNo), 'recordatorio');

    // 5. Urgencias primero.
    if (v.urgencia) { state.missStreak = 0; return finish(await handleUrgency(T, v), `urgencia_${v.urgencia}`); }

    // 6. Si la IA leyó una cita, el mensaje es de agenda (nunca "una pregunta para el consultorio").
    if (v.accion === 'no_sabe' && v.cita) v.accion = 'agendar';
    if (v.dia && !v.cita && ['responder', 'no_sabe', 'no_entendi'].includes(v.accion)) v.accion = 'agendar'; // leyó un día: es de agenda
    // Dijo su nombre y había una cita esperando ese dato: se agenda, aunque la IA no lo haya pedido.
    if (v.nombre && state.pending && !state.esperando && ['responder', 'no_entendi'].includes(v.accion)) {
        v.accion = 'agendar';
        v.cita = { fecha: state.pending.fecha, hora: state.pending.hora };
        v.servicio = v.servicio || state.pending.servicio;
    }
    if (v.accion === 'ver_reporte' && !isDemo(card)) v.accion = 'responder';

    // 7. Lo que mueve la agenda lo hace el programa; el texto sale de lo que de verdad quedó guardado.
    if (['agendar', 'reagendar', 'cancelar', 'ver_citas', 'ver_reporte'].includes(v.accion)) {
        state.missStreak = 0;
        let msg;
        if (v.accion === 'agendar') msg = state.moverId && T.upcoming.some((x) => x.id === state.moverId) ? await toolReagendar(T, v) : await toolAgendar(T, v);
        else if (v.accion === 'reagendar') msg = await toolReagendar(T, v);
        else if (v.accion === 'cancelar') msg = await toolCancelar(T, v);
        else if (v.accion === 'ver_reporte') msg = demoReport(T);
        else msg = toolVerCitas(T);
        if (T.booked) state.oferta = null;
        return finish(msg, v.accion);
    }

    // Derecho a que borren sus datos (Ley 1581): el asistente olvida lo suyo y el consultorio recibe la solicitud.
    if (v.accion === 'borrar_datos') {
        try { d.memory.forget(businessKey(), jid); } catch (_) { /* best-effort */ }
        userSession.citasAgent = { presentado: true };
        await avisarConsultorio(T, `🗑️ *Pide borrar sus datos*: ${quien(T)}${T.upcoming.length ? ` (tiene ${plural(T.upcoming.length, 'cita', 'citas')} agendadas)` : ''}. Bórralos de su lista y confírmale.\n👉 ${wa(jid)}`);
        return finish('Listo 🙏 Le pasé al *consultorio* su solicitud para borrar sus datos; ellos se lo confirman por aquí.', 'borrar_datos');
    }

    // DEMO: un dueño que pregunta cómo tenerlo en su consultorio es un posible cliente. Le llega a Johan, pero la demo
    // no se detiene: puede seguir probándola.
    if (v.accion === 'pasar_al_consultorio' && isDemo(card) && v.motivo === 'otro') {
        try { await d.notifyOwner(sock, ctx, `💼 *Posible cliente de la demo de ${card.negocio}*: pregunta cómo tenerlo en su negocio.\nDijo: "${text.slice(0, 160)}"\n👉 ${wa(jid)}`); } catch (_) { /* best-effort */ }
        record(T, 'paso_consultorio', 'interesado en el asistente');
        return finish(v.respuesta || 'Con gusto 🙌 Johan, quien lo implementa, le escribe por aquí para contarle cómo quedaría en su consultorio. Mientras tanto, puede seguir probándome.', 'demo_interesado');
    }

    if (v.accion === 'pasar_al_consultorio') {
        const motivos = { pedido: 'Pidió hablar con una persona.', precio: 'Pregunta por valores o formas de pago que no están en la ficha.',
            clinico: 'Tiene una pregunta clínica para el odontólogo.', urgencia: 'Posible urgencia.', agenda: 'Necesita ayuda con su cita.',
            otro: 'Necesita atención personal.' };
        await pasarAlConsultorio(T, motivos[v.motivo] || motivos.otro, null, v.respuesta || undefined);
        return finish(null, 'pasar_al_consultorio');
    }

    if (v.accion === 'no_sabe' || v.accion === 'no_entendi') {
        state.missStreak = (state.missStreak || 0) + 1;
        if (state.missStreak >= escalationPolicy.MISS_LIMIT) {
            await pasarAlConsultorio(T, v.accion === 'no_sabe' ? `Pregunta algo que no está en la ficha: "${(v.pregunta || text).slice(0, 120)}"` : 'No se le entendió dos veces seguidas.', v.accion === 'no_entendi' ? 'no_entiende' : null,
                `Le paso con alguien de *${card.negocio}* para que le ayude mejor 🙏`);
            return finish(null, 'escalado');
        }
        if (v.accion === 'no_sabe') {
            const pregunta = v.pregunta || text;
            try { d.recordUnanswered(jid, pregunta, 'no está en la ficha'); } catch (_) { /* best-effort */ }
            record(T, 'sin_respuesta', '');
            await avisarConsultorio(T, `❓ *Pregunta que no sé responder*: "${pregunta.slice(0, 160)}"\nRespóndela y la próxima vez la contesto yo.\n👉 ${wa(jid)}`);
        }
        return finish(v.respuesta, v.accion);
    }

    state.missStreak = 0;
    if (justPresented && v.tipoMensaje === 'saludo') return finish(null, 'saludo');
    return finish(v.respuesta, 'responder');
}

/** Sí o no a la autorización de datos (Ley 1581). Con sí se agenda lo pendiente; con no, no se guarda nada. */
async function answerConsent(T, siNo) {
    const { state } = T;
    const pending = state.pending;
    state.esperando = null;
    if (siNo === 'no') {
        state.pending = null;
        return pasarAlConsultorio(T, `No autorizó guardar sus datos por el chat. Quería ${pending.servicio} el ${A.dateLabel(pending.fecha)} a las ${A.timeLabel(pending.hora)}: agéndalo directamente con la persona.`, null,
            'Entendido 🙏 Sin su autorización no guardo nada por aquí. Le paso con el *consultorio* para que le agenden directamente.');
    }
    state.consentAt = T.now.toISOString();
    return toolAgendar(T, { servicio: pending.servicio, cita: { fecha: pending.fecha, hora: pending.hora }, nombre: state.nombre, menor: false });
}

module.exports = {
    processMessage, buildPrompt, buildUserContent, validate, parse, shorten, confirmText, _setDeps, MODEL, callModel,
    CLINICAL_ADVICE_RE,
    // Sin reglas fijas: el agente atiende siempre (fastpath y presentador son de los negocios con carrito).
    shouldPresentRules: () => false
};
