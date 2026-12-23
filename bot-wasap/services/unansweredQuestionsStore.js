'use strict';

/**
 * Cola por negocio de preguntas reales de clientes que el bot NO supo
 * responder (se escaló a humano) - mismo patrón que waitingHumanStore.js.
 * Es el reemplazo liviano de la tabla "Candidatos_Aprendizaje" que el issue
 * original pedía reusar y que no existe en el repo: acá los "candidatos" no
 * los inventa una IA, salen de conversaciones reales que ya se atascaron.
 *
 * Se llena desde frustrationService#handleFrustration (el punto donde
 * cualquier tenant deriva un chat a atención humana) y se drena de a una
 * pregunta por día desde onboardingScheduler.js, que se la pasa al dueño por
 * WhatsApp para que la responda; la respuesta se guarda como FAQ nueva
 * (services/sheetsWriter.js#appendFaqRow).
 */

const path = require('path');
const fs = require('fs');
const { logger } = require('../utils/logger');
const sharedJsonFile = require('../utils/sharedJsonFile');

const STORE_PATH = process.env.UNANSWERED_QUESTIONS_STORE_PATH || path.join(__dirname, '..', 'data', 'unanswered_questions.json');

function readAll() {
    const r = sharedJsonFile.readJson(STORE_PATH);
    if (!r.ok) {
        logger.error(`unansweredQuestionsStore: archivo corrupto (se guardó copia .corrupt-*): ${r.error && r.error.message}`);
        return {};
    }
    return r.data;
}

function writeAll(data) {
    try {
        sharedJsonFile.writeJsonAtomic(STORE_PATH, data);
    } catch (e) {
        logger.error(`unansweredQuestionsStore: error escribiendo registro: ${e.message}`);
    }
}

/**
 * Encola una pregunta sin responder. Evita duplicar la misma pregunta
 * (normalizada) si ya está pendiente en la cola de ese negocio.
 */
function recordUnanswered(businessKey, jid, question, reason, context) {
    if (!businessKey || !question || typeof question !== 'string') return;
    const normalized = question.trim();
    if (!normalized) return;
    // "mejor no", "sí", "a", "2" son respuestas a algo que el bot preguntó: un fallo de comprensión, no una pregunta
    // frecuente que la dueña pueda contestar (11 oct 2026: a Isa le llegó "un cliente preguntó 'mejor no'").
    if (!isFaqCandidate(normalized)) return;
    const all = readAll();
    if (!Array.isArray(all[businessKey])) all[businessKey] = [];
    const list = all[businessKey];
    const dupe = list.some(e => e.status === 'pendiente' && e.question.toLowerCase() === normalized.toLowerCase());
    if (dupe) return;
    list.push({
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        jid,
        question: normalized,
        reason: reason || null,
        // Para que la dueña entienda de qué chat y de qué momento viene: qué le había dicho el bot, cómo se llama y qué llevaba.
        context: context && typeof context === 'object' ? {
            botSaid: context.botSaid ? String(context.botSaid).slice(0, 300) : null,
            name: context.name ? String(context.name).slice(0, 60) : null,
            cart: context.cart ? String(context.cart).slice(0, 200) : null
        } : null,
        status: 'pendiente',
        createdAt: Date.now()
    });
    writeAll(all);
}

const REPLY_ONLY_WORDS = new Set(['si', 'sii', 'no', 'nop', 'ok', 'okay', 'dale', 'listo', 'mejor', 'nada', 'asi', 'eso', 'esa', 'ese', 'bueno',
    'gracias', 'hola', 'buenas', 'claro', 'vale', 'porfa', 'favor', 'por', 'tengo', 'se', 'sé', 'a', 'y', 'el', 'la', 'de']);

/**
 * ¿Vale la pena preguntarle esto a la dueña como pregunta frecuente? Una pregunta lleva signo de interrogación o es una
 * frase de varias palabras con contenido propio. Respuestas sueltas, números y relleno ("mejor no", "no se", "1") no.
 */
function isFaqCandidate(text) {
    const t = String(text || '').trim();
    if (t.includes('?') || t.includes('¿')) return true;
    const words = t.toLowerCase().split(' ').filter(Boolean);
    if (words.length === 0) return false;
    if (words.every((w) => REPLY_ONLY_WORDS.has(w) || !Number.isNaN(Number(w)))) return false;
    return words.length >= 3;
}

/** Primera pregunta pendiente en la cola (FIFO), o null si no hay ninguna. */
function getNextPending(businessKey) {
    const all = readAll();
    const list = Array.isArray(all[businessKey]) ? all[businessKey] : [];
    return list.find(e => e.status === 'pendiente') || null;
}

/** Marca una pregunta como resuelta y guarda la respuesta que dio el dueño. */
function markAnswered(businessKey, id, answer) {
    const all = readAll();
    const list = all[businessKey];
    if (!Array.isArray(list)) return false;
    const entry = list.find(e => e.id === id);
    if (!entry) return false;
    entry.status = 'respondida';
    entry.answer = answer;
    entry.answeredAt = Date.now();
    writeAll(all);
    return true;
}

/**
 * Descarta una pregunta sin guardar respuesta — pedido de Johan (2026-09-03):
 * a veces la pregunta escalada no vale la pena responderla (ej: quedó
 * capturada por error, o ya no aplica), y antes no había forma de saltarla
 * sin inventar una respuesta real. `reason` es opcional (ej: "omitida por
 * el dueño" vs "expiró sin respuesta").
 */
function skip(businessKey, id, reason) {
    const all = readAll();
    const list = all[businessKey];
    if (!Array.isArray(list)) return false;
    const entry = list.find(e => e.id === id);
    if (!entry) return false;
    entry.status = 'omitida';
    entry.skippedAt = Date.now();
    if (reason) entry.skipReason = reason;
    writeAll(all);
    return true;
}

/**
 * APRENDER DE LA DUEÑA (Johan, 3 dic 2026: "lo que no sepa, de una vez lo valide con el dueño … y lo dejamos en
 * seguimiento para que empiece a aprender de cómo se contesta"). Cuando la dueña le responde A MANO a un cliente cuyo
 * chat el bot le pasó por no saber algo, esa respuesta queda como la respuesta de esa pregunta. La próxima vez el
 * agente ya la sabe (learnedAnswers -> FAQs del agente).
 *
 * EN FÁCIL: el bot anota la pregunta que no supo; cuando la dueña contesta en ese chat, el bot copia la respuesta en
 * su cuaderno. TÉRMINO: "human-in-the-loop" (una persona dentro del ciclo que enseña al sistema).
 * Solo se toma una respuesta con contenido (no "hola", "ya te atiendo", "un momento") y del mismo chat, en 24 h.
 */
const OWNER_FILLER = /^(hola|holi|buen[oa]s|ya te|un moment|dame un|claro|listo|ok|okay|dale|gracias|con gusto|ya (va|voy)|enseguida|si señor|sí señor|perfecto)\b/i;
const isContentAnswer = (answer) => answer.length >= 15 && !(OWNER_FILLER.test(answer) && answer.length < 40);
const findPending = (list, jid, now) => [...list].reverse().find((e) => e.status === 'pendiente' && e.jid === jid && now - (e.createdAt || 0) < 24 * 3600e3);

/** Solo mira (no cambia nada): la pregunta pendiente de ese chat a la que este texto de la dueña podría responder. */
function pendingForChat(businessKey, jid, text, now = Date.now()) {
    const answer = String(text || '').trim();
    if (!businessKey || !jid || !isContentAnswer(answer)) return null;
    const list = Array.isArray(readAll()[businessKey]) ? readAll()[businessKey] : [];
    return findPending(list, jid, now) || null;
}

/**
 * Guarda la respuesta de la dueña. `opts.personal` (22 dic 2026): la respuesta era solo para esa persona (su cita, su
 * pago, su caso). Queda como respondida, pero NO se aprende para otros: Bri le escribió a Martha "ya te agendé martes
 * 8am" en su chat, y eso no debe repetírsele a nadie más. Lo decide la IA en services/ownerReplyLearning.js.
 */
function answerFromOwnerChat(businessKey, jid, text, now = Date.now(), opts = {}) {
    const answer = String(text || '').trim();
    if (!businessKey || !jid || !isContentAnswer(answer)) return null;
    const all = readAll();
    const list = Array.isArray(all[businessKey]) ? all[businessKey] : [];
    const entry = findPending(list, jid, now);
    if (!entry) return null;
    entry.status = 'respondida';
    entry.answer = answer.slice(0, 600);
    entry.answeredAt = now;
    entry.answeredBy = 'chat';
    if (opts.personal) entry.personal = true;
    writeAll(all);
    logger.info(`[aprendizaje] ${businessKey}: la dueña respondió "${entry.question.slice(0, 60)}" en el chat; ${opts.personal ? 'era solo para esa persona, no se aprende' : 'queda aprendido'}`);
    return entry;
}

/** Lo aprendido de la dueña: [{ pregunta, respuesta }] de las preguntas que ella ya respondió (las más recientes). */
function learnedAnswers(businessKey, n = 20) {
    const list = Array.isArray(readAll()[businessKey]) ? readAll()[businessKey] : [];
    return list.filter((e) => e.status === 'respondida' && !e.personal && e.answer && String(e.answer).trim())
        .sort((a, b) => (b.answeredAt || 0) - (a.answeredAt || 0)).slice(0, n)
        .map((e) => ({ pregunta: e.question, respuesta: String(e.answer).trim() }));
}

// Las operaciones que leen-modifican-escriben van con candado entre procesos
// (varios bots comparten este archivo) - ver utils/sharedJsonFile.js.
module.exports = sharedJsonFile.lockedExports(STORE_PATH, {
    recordUnanswered,
    getNextPending,
    markAnswered,
    skip,
    isFaqCandidate,
    answerFromOwnerChat,
    pendingForChat,
    learnedAnswers
}, ['recordUnanswered', 'markAnswered', 'skip', 'answerFromOwnerChat']);
