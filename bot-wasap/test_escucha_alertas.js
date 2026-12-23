'use strict';
/**
 * Alertas de la escucha a Telegram (dic 2026). Sin Telegram real: un "send" falso que guarda los textos y un reloj falso.
 * Qué se prueba:
 *  - MAC / GUÍA (con o sin tilde, en mayúscula o dentro de una frase) avisan de inmediato; "macarrones" no.
 *  - Pedir cita o escribir después de 12 h ya NO avisa al instante (21 dic 2026): queda como motivo del aviso de 15 min.
 *  - Sin respuesta en 15 min avisa una sola vez; si se responde antes, no avisa.
 *  - Si lo que llegó es el contestador del otro negocio (la IA simulada lo decide), no avisa. Sin IA decide el detector.
 *  - Los números ignorados (el propio 313) nunca avisan.
 *  - Apagado por defecto: sin ESCUCHA_ALERTAS=1 no manda nada.
 *  - El webhook de Evolution sigue anotando y además dispara el aviso.
 * Uso: node test_escucha_alertas.js
 */
const { createEscuchaAlerts, alertsConfig, findKeyword, wantsAppointment } = require('./services/escuchaAlerts');

let passed = 0;
let failed = 0;
function check(cond, label) { if (cond) { passed++; console.log(`  ✅ ${label}`); } else { failed++; console.log(`  ❌ ${label}`); } }

// IA simulada (nunca la real): "automatico" si ELLOS mandaron un saludo de contestador; "persona" en lo demás.
function juezSimulado(prompts = []) {
    return async (prompt) => {
        prompts.push(prompt);
        const auto = /ELLOS: (¡Bienvenida a|Gracias por comunicarte)/.test(prompt);
        return JSON.stringify({ respondio: auto ? 'automatico' : 'persona', motivo: auto ? 'saludo automático' : 'pregunta real' });
    };
}

function setup(envExtra = {}, { juez = juezSimulado() } = {}) {
    let t = Date.UTC(2026, 11, 12, 15, 0, 0);
    const sent = [];
    const cfg = alertsConfig({ ESCUCHA_ALERTAS: '1', ESCUCHA_TELEGRAM_TOKEN: 'x', ESCUCHA_TELEGRAM_CHAT: '1', ESCUCHA_IGNORAR: '573138777115', LION_READONLY_BOT_NAME: '313', ...envExtra });
    const alerts = createEscuchaAlerts(cfg, { send: async (text) => { sent.push(text); return true; }, now: () => t, juez });
    return { alerts, sent, advance: (min) => { t += min * 60000; } };
}
const msg = (phone, text, fromMe = false) => ({ kind: 'message', phone: `${phone}@c.us`, fromMe, text });

(async () => {
    console.log('Palabras clave');
    check(findKeyword('Hola, MAC por favor', ['mac']) === 'MAC', 'MAC en una frase');
    check(findKeyword('quiero la guía', ['guia']) === 'GUIA', 'guía con tilde cuenta como GUIA');
    check(findKeyword('me gustan los macarrones', ['mac']) === null, '"macarrones" no es MAC');

    console.log('Aviso inmediato por palabra clave');
    {
        const { alerts, sent } = setup();
        const r = await alerts.onMessage(msg('573001112233', 'MAC'));
        check(r.includes('palabra') && sent.length === 1, 'MAC avisa de una');
        check(/\+57 300 111 2233/.test(sent[0]) && /MAC/.test(sent[0]), 'el aviso trae el número y la palabra');
        await alerts.onMessage(msg('573001112233', 'mac otra vez'));
        check(sent.length === 1, 'la misma palabra del mismo chat no se repite en 6 h');
    }

    console.log('Quiere cita');
    check(wantsAppointment('Buenas, ¿qué día puedo llevar el computador?'), '"qué día puedo llevar" es cita');
    check(wantsAppointment('necesito arreglar mi portátil'), '"arreglar" es cita');
    check(wantsAppointment('Quiero agendar una revisión'), '"agendar" es cita');
    check(!wantsAppointment('Gracias, muy amable'), '"gracias" no es cita');
    {
        const { alerts, sent, advance } = setup();
        const r = await alerts.onMessage(msg('573005556677', 'Hola, me recomendaron. ¿Qué día me pueden revisar el computador?'));
        check(r.length === 0 && sent.length === 0, 'pedir cita ya no avisa al instante');
        advance(16);
        await alerts.sweep();
        check(sent.length === 1 && /sin respuesta \(quiere cita o revisión\)/.test(sent[0]), 'a los 15 min avisa y dice que quiere cita');
    }

    console.log('Conversación nueva');
    {
        const { alerts, sent, advance } = setup();
        await alerts.onMessage(msg('573004445566', 'Buenas noches'));
        check(sent.length === 0, 'el primer mensaje ya no avisa al instante');
        advance(2);
        await alerts.onMessage(msg('573004445566', 'me pasaron su número'));
        advance(14);
        await alerts.sweep();
        check(sent.length === 1 && /\(conversación nueva\)/.test(sent[0]), 'a los 15 min: un solo aviso que dice "conversación nueva"');
    }

    console.log('Sin respuesta');
    {
        const { alerts, sent, advance } = setup({ ESCUCHA_NUEVA_HORAS: '0' });
        await alerts.onMessage(msg('573007778899', 'Hola, ¿siguen abiertos?'));
        advance(14);
        check((await alerts.sweep()).length === 0, 'a los 14 min todavía no avisa');
        advance(2);
        const r = await alerts.sweep();
        check(r.length === 1 && /sin respuesta/.test(sent[sent.length - 1]), 'a los 16 min avisa');
        advance(30);
        check((await alerts.sweep()).length === 0, 'no repite el aviso del mismo mensaje');

        await alerts.onMessage(msg('573001231234', 'Hola'));
        advance(10);
        await alerts.onMessage(msg('573001231234', 'Hola, claro que sí', true));
        advance(40);
        check((await alerts.sweep()).length === 0, 'si se respondió antes de 15 min, no avisa');
        check(alertsConfig({}).noReplyMin === 15, '15 min por defecto');
    }

    console.log('Contestador del otro lado (21 dic 2026: el caso de Matisse)');
    {
        const prompts = [];
        const { alerts, sent, advance } = setup({}, { juez: juezSimulado(prompts) });
        await alerts.onMessage(msg('573021111111', 'Hola, equipo de Matisse 👋 Soy Johan. ¿Quién les contesta cuando el salón está lleno?', true));
        advance(1);
        const r = await alerts.onMessage(msg('573021111111', '¡Bienvenida a Matisse Peluquería! 🫶 ¿Cuál es el servicio de tu interés? Ó deseas agendar cita 👍🏻'));
        check(r.length === 0 && sent.length === 0, 'el contestador no avisa al instante (aunque diga "agendar cita")');
        advance(20);
        await alerts.sweep();
        check(sent.length === 0, 'a los 15 min tampoco: la IA dice que es un mensaje automático');
        check(/NOSOTROS: Hola, equipo de Matisse/.test(prompts[0]) && /ELLOS: ¡Bienvenida a Matisse/.test(prompts[0]), 'la IA ve lo que escribimos y lo que llegó, en orden');
        advance(5);
        await alerts.onMessage(msg('573021111111', 'Hola Johan, ¿y cuánto cuesta eso?'));
        advance(16);
        await alerts.sweep();
        check(sent.length === 1 && /cuánto cuesta/.test(sent[0]), 'si después escribe una persona, sí avisa');
    }

    console.log('Sin IA: decide el detector de contestadores (ante la duda, persona)');
    {
        const { alerts, sent, advance } = setup({}, { juez: null });
        await alerts.onMessage(msg('573020000000', 'Gracias por comunicarte con Taavá Studio. Por favor, haznos saber cómo podemos ayudarte.'));
        advance(16);
        await alerts.sweep();
        check(sent.length === 0, 'un contestador claro no avisa');
        await alerts.onMessage(msg('573029999999', 'Buenas, necesito info del asistente'));
        advance(16);
        await alerts.sweep();
        check(sent.length === 1 && /No pude preguntarle a la IA/.test(sent[0]), 'una persona sí avisa, y el aviso dice que fue sin IA');
        const roto = setup({}, { juez: async () => 'no sé' });
        await roto.alerts.onMessage(msg('573028888888', 'Hola, ¿tienen cupo mañana?'));
        roto.advance(16);
        await roto.alerts.sweep();
        check(roto.sent.length === 1, 'si la IA contesta otra cosa, decide el detector');
    }

    console.log('Juez de Gemini: solo con clave');
    {
        const { juezGemini } = require('./services/escuchaAlerts');
        check(juezGemini({}, { leerEnv: () => 'OTRA=1' }) === undefined, 'sin clave en el entorno ni en el .env: sin IA');
        check(juezGemini({}, { leerEnv: () => { throw new Error('sin .env'); } }) === undefined, 'sin .env: sin IA');
    }

    console.log('Ignorados y apagado');
    {
        const { alerts, sent } = setup();
        await alerts.onMessage(msg('573138777115', 'MAC'));
        check(sent.length === 0, 'el propio 313 nunca avisa');
        const off = createEscuchaAlerts(alertsConfig({}), { send: async () => { sent.push('x'); return true; } });
        await off.onMessage(msg('573001112233', 'MAC'));
        check(sent.length === 0, 'sin ESCUCHA_ALERTAS=1 no manda nada');
    }

    console.log('Telegram falla');
    {
        const cfg = alertsConfig({ ESCUCHA_ALERTAS: '1', ESCUCHA_TELEGRAM_TOKEN: 'x', ESCUCHA_TELEGRAM_CHAT: '1' });
        const alerts = createEscuchaAlerts(cfg, { send: async () => { throw new Error('sin red'); } });
        let threw = false;
        try { await alerts.onMessage(msg('573001112233', 'GUIA')); } catch (_) { threw = true; }
        check(!threw, 'si Telegram falla, la escucha sigue (no revienta)');
    }

    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})();
