'use strict';
/**
 * Bri, 16 dic 2026 (captura real): una persona guardada en el celular de Bri escribió 😍, "Hola" y "Cómo estás
 * nena", y el bot le respondió 3 veces "Te agendo la cortesía y en la cortesía te cuento todo".
 *  1) Un contacto GUARDADO por Bri, o que escribe desde su número aunque el chat esté por código interno (@lid),
 *     cuenta como conocida (nada de cortesía).
 *  2) A un saludo, el bot responde con lo que entendió la IA (un saludo) y no con la frase de "pedir información".
 * Todo simulado: sin WhatsApp ni IA reales. Uso: node test_bri_conocidas_y_saludos.js
 */
let failures = 0;
let passed = 0;
function check(cond, msg) {
    if (cond) { passed++; console.log('✅', msg); } else { failures++; console.log('❌', msg); }
}

const NOW = Date.parse('2026-12-16T22:00:00Z');
// WhatsApp Web falso: chats por código interno (@lid), con teléfono y contacto.
function fakePage({ chats = [], contacts = {} }) {
    const modules = {
        WAWebCollections: {
            Chat: { get: (id) => chats.find((c) => c.id === id) || null, getModelsArray: () => chats },
            Contact: { get: (id) => contacts[id] || null }
        },
        WAWebApiContact: { getPhoneNumber: (wid) => { const c = chats.find((x) => x.id === wid); return c && c.phone ? { user: c.phone } : null; } },
        WAWebChatLoadMessages: { loadEarlierMsgs: async () => {} }
    };
    return { pupPage: { evaluate: async (fn, id) => { global.window = { require: (m) => modules[m] }; return fn(id); } } };
}
const chat = (id, phone, tsList) => ({ id, phone, msgs: { getModelsArray: () => tsList.map((t) => ({ t })) } });

(async () => {
    const kc = require('./services/knownContact');
    const fresh = () => kc._cache.clear();

    console.log('1) ¿Bri ya la conoce?');
    fresh();
    let page = fakePage({ chats: [chat('111@lid', '573000000001', [NOW / 1000 - 60])], contacts: { '573000000001@c.us': { isMyContact: true, name: 'Profe Inventada' } } });
    check(await kc.isKnownContact('573000000001@c.us', { client: page, now: NOW }) === true, 'contacto guardado por Bri (aunque el chat sea nuevo) = conocida');
    fresh();
    page = fakePage({ chats: [chat('222@lid', '573001112233', [NOW / 1000 - 90 * 86400, NOW / 1000])] });
    check(await kc.isKnownContact('573001112233@c.us', { client: page, now: NOW }) === true, 'escribe desde su número y su chat viejo está por @lid: se encuentra y es conocida');
    fresh();
    page = fakePage({ chats: [chat('333@lid', '573009998877', [NOW / 1000 - 600])] });
    check(await kc.isKnownContact('573009998877@c.us', { client: page, now: NOW }) === false, 'persona nueva de verdad (no guardada, chat de hoy): sigue siendo nueva');
    fresh();
    page = fakePage({ chats: [], contacts: { '573005556666@c.us': { isMyContact: false, name: '' } } });
    check(await kc.isKnownContact('573005556666@c.us', { client: page, now: NOW }) === false, 'contacto no guardado y sin chat: nueva');

    console.log('2) A un saludo se responde como persona');
    const C = require('./handlers/flows/pilates.closedFlows');
    const sent = [];
    const T = {
        state: { cortesia: { step: 'dia', opciones: ['2026-12-18', '2026-12-21'] } },
        profile: { tipo: 'nueva', proximas: [] },
        firstTurn: false,
        d: { now: () => new Date(NOW), offeredSlots: () => [], store: {} },
        h: { send: async (t, k) => sent.push({ t, k }), isoDate: (d) => new Date(d).toISOString().slice(0, 10), dateLabel: (iso) => ({ '2026-12-18': 'viernes 18 dic', '2026-12-21': 'lunes 21 dic' }[iso] || iso), timeLabel: (h) => h }
    };
    await C.afterAi(T, { accion: 'responder', tipoMensaje: 'saludo', respuesta: '¡Hola! Muy bien, gracias 😊' }, 'Cómo estás nena');
    check(sent.length === 1 && /Muy bien, gracias/.test(sent[0].t), 'al "¿cómo estás?" responde con el saludo de la IA');
    check(!/te cuento todo/.test(sent[0].t), 'no le contesta "te agendo la cortesía y en la cortesía te cuento todo" a un saludo');
    check(/viernes 18 dic/.test(sent[0].t), 'y retoma la pregunta del día');
    sent.length = 0;
    await C.afterAi(T, { accion: 'no_entendi', respuesta: '' }, '¿qué incluye el plan?');
    check(sent.length === 1 && /te cuento todo/.test(sent[0].t), 'si la IA no dio respuesta (p. ej. pidió información), se mantiene la frase de Bri');
    sent.length = 0;
    await C.afterAi(T, { accion: 'responder', tipoMensaje: 'pide_info', respuesta: 'Bri te cuenta en la clase' }, '¿cuánto vale?');
    check(sent.length === 1 && /te cuento todo/.test(sent[0].t), 'si pidió información, se mantiene la frase de Bri (regla 7h)');

    console.log('3) Conversación natural: sigue el hilo sin repetirse');
    sent.length = 0;
    T.lastBot = '¿Qué día te queda mejor?\n*viernes 18 dic* o *lunes 21 dic*';
    await C.afterAi(T, { accion: 'responder', tipoMensaje: 'saludo', respuesta: '¡Qué lindo saludarte! 💛' }, '😍');
    check(sent.length === 1 && sent[0].t === '¡Qué lindo saludarte! 💛', 'si la pregunta del día fue lo último que se le dijo, no se la repite');
    sent.length = 0;
    T.lastBot = '';
    await C.afterAi(T, { accion: 'responder', tipoMensaje: 'otro', respuesta: '¡Claro! Las clases son por Meet 😊 ¿Te queda mejor en la mañana o en la tarde?' }, '¿es virtual?');
    check(sent.length === 1 && !/viernes 18 dic/.test(sent[0].t) && /mañana o en la tarde\?$/.test(sent[0].t), 'si la IA ya hizo una pregunta, no se le pega otra encima');
    sent.length = 0;
    T.lastBot = 'Te agendo la cortesía y en la cortesía te cuento todo 😊\n¿Qué día te queda mejor?';
    await C.afterAi(T, { accion: 'responder', tipoMensaje: 'pide_info', respuesta: '' }, '¿y cuánto vale?');
    check(sent.length === 1 && !/te cuento todo/.test(sent[0].t), 'si ya se le dijo "en la cortesía te cuento todo", no se le repite tal cual');
    const T2 = { ...T, state: { cortesia: { step: 'quiere' }, saludoCortesia: true }, lastBot: '', firstTurn: false };
    const r = await C.handle(T2, 'Cómo estás nena');
    check(r && r.hint && /CONVERSA COMO BRI/.test(r.hint), 'lo que no es una respuesta obvia lo conversa la IA, con la instrucción de seguir el hilo');

    console.log(`\n${passed} pasaron, ${failures} fallaron`);
    process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
