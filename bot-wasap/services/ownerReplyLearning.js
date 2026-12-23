'use strict';

/**
 * QUÉ SE APRENDE DE LO QUE LA DUEÑA ESCRIBE EN UN CHAT (22 dic 2026). Genérico, para todos los bots.
 *
 * Caso real: en el chat de Martha, Bri escribió a mano "Hola Martha 😃 ya reorganice y ya te agende martes 8am ✅". Si
 * en ese chat había una pregunta que el bot le había pasado a Bri, el bot guardaba ese texto como la respuesta de esa
 * pregunta y podía repetírselo a otras personas que preguntaran lo mismo.
 *
 * En fácil: antes de copiar la respuesta de la dueña en su cuaderno, el bot se pregunta "¿esto le sirve a cualquiera
 * que pregunte lo mismo, o era solo para esta persona?". Solo copia lo que le sirve a cualquiera (horarios, precios,
 * cómo funciona). Lo de una sola persona (su cita, su pago, su caso) queda como respondido, pero no se aprende.
 * Técnico: clasificación de la respuesta con IA (general vs. personal) antes de agregarla a la base de conocimiento.
 * Si la IA no responde, no se aprende nada (lo seguro); la dueña puede enseñarlo por el aviso de siempre.
 * Pruebas: test_duena_respuesta_personal.js (IA simulada).
 */

const { logger } = require('../utils/logger');

const MODEL = process.env.OWNER_LEARN_MODEL || process.env.PILATES_AGENT_MODEL || process.env.CART_AGENT_MODEL || 'models/gemini-3.1-flash-lite';
const TIMEOUT_MS = 10000;

const SYSTEM = [
    'La dueña de un negocio le respondió a UNA persona en su chat de WhatsApp, a una pregunta que el bot no supo responder.',
    'Decide si esa respuesta sirve igual para cualquier otra persona que haga la misma pregunta, o si era solo para esa persona.',
    '- "general": información del negocio que vale para todos (horarios, precios, ubicación, cómo funciona, políticas, qué se ofrece).',
    '- "personal": algo de esa persona (su cita o clase, su pago, su pedido, su caso), le confirma o le cambia algo a ella, o la llama por su nombre para algo suyo.',
    'Si dudas, "personal".',
    'Responde SOLO este JSON: {"tipo": "general|personal"}'
].join('\n');

/** IA real (Gemini). En pruebas el guardián de cuota la bloquea: siempre se usa una simulada. */
async function classifyWithAi(question, answer) {
    const key = process.env.GEMINI_API_KEY;
    if (!key || key.length < 20) throw new Error('sin GEMINI_API_KEY');
    const geminiGuard = require('./geminiGuard');
    if (geminiGuard.isBlocked()) throw new Error('IA bloqueada por el guardián de cuota');
    const { GoogleGenerativeAI } = require('@google/generative-ai');
    const model = new GoogleGenerativeAI(key).getGenerativeModel({
        model: MODEL, systemInstruction: SYSTEM,
        generationConfig: { temperature: 0, maxOutputTokens: 60, responseMimeType: 'application/json' }
    });
    let timer = null;
    try {
        geminiGuard.noteCall();
        const res = await Promise.race([
            model.generateContent(`PREGUNTA DE LA PERSONA: "${String(question).slice(0, 300)}"\nRESPUESTA DE LA DUEÑA: "${String(answer).slice(0, 600)}"`),
            new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('Timeout')), TIMEOUT_MS); })
        ]);
        return parseTipo(res.response.text());
    } catch (e) {
        geminiGuard.noteError(e);
        throw e;
    } finally {
        clearTimeout(timer);
    }
}

function parseTipo(raw) {
    const m = String(raw || '').match(/"tipo"\s*:\s*"(general|personal)"/i);
    if (!m) throw new Error('respuesta de la IA sin tipo');
    return m[1].toLowerCase();
}

/**
 * La dueña escribió `text` en el chat `jid`. Si responde a una pregunta pendiente de ese chat, se guarda; se aprende
 * para los demás solo si la IA dice que es general. Devuelve la entrada guardada o null.
 */
async function learnFromOwnerReply(businessKey, jid, text, { classify = classifyWithAi, now = Date.now() } = {}) {
    const store = require('./unansweredQuestionsStore');
    const entry = store.pendingForChat(businessKey, jid, text, now);
    if (!entry) return null;
    let tipo;
    try {
        tipo = await classify(entry.question, String(text).trim());
    } catch (e) {
        logger.warn(`[aprendizaje] ${businessKey}: no se pudo revisar si la respuesta de la dueña es general (${e.message}); no se aprende`);
        return null;
    }
    return store.answerFromOwnerChat(businessKey, jid, text, now, { personal: tipo !== 'general' });
}

module.exports = { learnFromOwnerReply, classifyWithAi, parseTipo, SYSTEM };
