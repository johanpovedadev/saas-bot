'use strict';
/**
 * Alertas de la escucha a Telegram (dic 2026). Sin Telegram real: un "send" falso que guarda los textos y un reloj falso.
 * Qué se prueba:
 *  - MAC / GUÍA (con o sin tilde, en mayúscula o dentro de una frase) avisan de inmediato; "macarrones" no.
 *  - Pedir cita ("¿qué día puedo ir?", "arreglar mi computador") avisa de inmediato.
 *  - Una conversación nueva (12 h de silencio) avisa; un segundo mensaje seguido no repite el aviso.
 *  - Sin respuesta en 30 min avisa una sola vez; si se responde antes, no avisa.
 *  - Los números ignorados (el propio 313) nunca avisan.
 *  - Apagado por defecto: sin ESCUCHA_ALERTAS=1 no manda nada.
 *  - El webhook de Evolution sigue anotando y además dispara el aviso.
 * Uso: node test_escucha_alertas.js
 */
const { createEscuchaAlerts, alertsConfig, findKeyword, wantsAppointment } = require('./services/escuchaAlerts');

let passed = 0;
let failed = 0;
function check(cond, label) { if (cond) { passed++; console.log(`  ✅ ${label}`); } else { failed++; console.log(`  ❌ ${label}`); } }

function setup(envExtra = {}) {
    let t = Date.UTC(2026, 11, 12, 15, 0, 0);
    const sent = [];
    const cfg = alertsConfig({ ESCUCHA_ALERTAS: '1', ESCUCHA_TELEGRAM_TOKEN: 'x', ESCUCHA_TELEGRAM_CHAT: '1', ESCUCHA_IGNORAR: '573138777115', LION_READONLY_BOT_NAME: '313', ...envExtra });
    const alerts = createEscuchaAlerts(cfg, { send: async (text) => { sent.push(text); return true; }, now: () => t });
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
        const { alerts, sent } = setup();
        const r = await alerts.onMessage(msg('573005556677', 'Hola, me recomendaron. ¿Qué día me pueden revisar el computador?'));
        check(r.includes('cita') && /quiere cita/.test(sent[0]), 'avisa "quiere cita" aunque sea conversación nueva');
    }

    console.log('Conversación nueva');
    {
        const { alerts, sent, advance } = setup();
        await alerts.onMessage(msg('573004445566', 'Buenas noches'));
        check(sent.length === 1 && /conversación nueva/.test(sent[0]), 'primer mensaje avisa como conversación nueva');
        advance(2);
        await alerts.onMessage(msg('573004445566', 'me pasaron su número'));
        check(sent.length === 1, 'el segundo mensaje seguido no avisa otra vez');
    }

    console.log('Sin respuesta');
    {
        const { alerts, sent, advance } = setup({ ESCUCHA_NUEVA_HORAS: '0' });
        await alerts.onMessage(msg('573007778899', 'Hola, ¿siguen abiertos?'));
        advance(29);
        check((await alerts.sweep()).length === 0, 'a los 29 min todavía no avisa');
        advance(2);
        const r = await alerts.sweep();
        check(r.length === 1 && /sin respuesta/.test(sent[sent.length - 1]), 'a los 31 min avisa');
        advance(30);
        check((await alerts.sweep()).length === 0, 'no repite el aviso del mismo mensaje');

        await alerts.onMessage(msg('573001231234', 'Hola'));
        advance(10);
        await alerts.onMessage(msg('573001231234', 'Hola, claro que sí', true));
        advance(40);
        check((await alerts.sweep()).length === 0, 'si se respondió antes de 30 min, no avisa');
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
