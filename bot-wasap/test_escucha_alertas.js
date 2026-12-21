'use strict';
/**
 * Alertas de la escucha a Telegram (dic 2026). Sin Telegram real ni IA real: un "send" falso que guarda los textos, un
 * reloj falso y un juez simulado.
 * Qué se prueba (cambio del 21 dic 2026: "déjalo después de 15 minutos... si son la respuesta rápida, esos no"):
 *  - Ningún mensaje avisa de inmediato, ni MAC/GUÍA, ni cita, ni conversación nueva.
 *  - A los 15 min sin respuesta llega UN aviso, con el motivo (palabra, cita, conversación nueva).
 *  - Si Johan (o su respuesta rápida, o la IA de Meta) contesta antes de 15 min, no llega nada.
 *  - El saludo automático de un prospecto (llega segundos después de que el 313 le escribe) no avisa: lo dice la IA.
 *  - Sin IA, o si la IA falla o contesta raro, SÍ avisa (ningún chat se pierde).
 *  - Los números ignorados (el propio 313) nunca avisan. Apagado por defecto.
 * Uso: node test_escucha_alertas.js
 */
const { createEscuchaAlerts, alertsConfig, findKeyword, wantsAppointment, isAutomaticReply, judgePrompt, geminiKey } = require('./services/escuchaAlerts');

let passed = 0;
let failed = 0;
function check(cond, label) { if (cond) { passed++; console.log(`  ✅ ${label}`); } else { failed++; console.log(`  ❌ ${label}`); } }

function setup(envExtra = {}, { judge } = {}) {
    let t = Date.UTC(2026, 11, 12, 15, 0, 0);
    const sent = [];
    const prompts = [];
    const cfg = alertsConfig({ ESCUCHA_ALERTAS: '1', ESCUCHA_TELEGRAM_TOKEN: 'x', ESCUCHA_TELEGRAM_CHAT: '1', ESCUCHA_IGNORAR: '573138777115', LION_READONLY_BOT_NAME: '313', ...envExtra });
    const j = judge ? async (p) => { prompts.push(p); return judge(p); } : undefined;
    const alerts = createEscuchaAlerts(cfg, { send: async (text) => { sent.push(text); return true; }, now: () => t, judge: j });
    return { alerts, sent, prompts, advance: (min) => { t += min * 60000; }, advanceSec: (s) => { t += s * 1000; } };
}
const msg = (phone, text, fromMe = false) => ({ kind: 'message', phone: `${phone}@c.us`, fromMe, text });
const persona = async () => '{"quien": "persona", "motivo": "pregunta por el servicio"}';
const automatico = async () => '{"quien": "automatico", "motivo": "saludo de bienvenida de WhatsApp Business"}';

(async () => {
    console.log('Palabras clave y citas (solo ponen la etiqueta del aviso)');
    check(findKeyword('Hola, MAC por favor', ['mac']) === 'MAC', 'MAC en una frase');
    check(findKeyword('quiero la guía', ['guia']) === 'GUIA', 'guía con tilde cuenta como GUIA');
    check(findKeyword('me gustan los macarrones', ['mac']) === null, '"macarrones" no es MAC');
    check(wantsAppointment('Buenas, ¿qué día puedo llevar el computador?'), '"qué día puedo llevar" es cita');
    check(!wantsAppointment('Gracias, muy amable'), '"gracias" no es cita');

    console.log('Por defecto espera 15 min (antes eran 30 y había avisos inmediatos)');
    check(alertsConfig({}).noReplyMin === 15, 'ESCUCHA_SIN_RESPUESTA_MIN por defecto es 15');

    console.log('Nada avisa de inmediato');
    {
        const { alerts, sent } = setup({}, { judge: persona });
        await alerts.onMessage(msg('573001112233', 'MAC'));
        await alerts.onMessage(msg('573005556677', 'Hola, ¿qué día me pueden revisar el computador?'));
        await alerts.onMessage(msg('573004445566', 'Buenas noches'));
        check(sent.length === 0, 'MAC, cita y conversación nueva esperan: 0 avisos al llegar');
    }

    console.log('A los 15 min sin respuesta: UN aviso con el motivo');
    {
        const { alerts, sent, advance } = setup({}, { judge: persona });
        await alerts.onMessage(msg('573001112233', 'quiero la GUÍA'));
        advance(14);
        check((await alerts.sweep()).length === 0, 'a los 14 min todavía no avisa');
        advance(2);
        const r = await alerts.sweep();
        check(r.length === 1 && sent.length === 1, 'a los 16 min avisa una vez');
        check(/\+57 300 111 2233/.test(sent[0]) && /nadie le ha respondido/.test(sent[0]), 'el aviso dice el número y que nadie le respondió');
        check(/GUIA/.test(sent[0]) && /videos/.test(sent[0]), 'trae el motivo: escribió GUIA de los videos');
        advance(30);
        check((await alerts.sweep()).length === 0, 'no repite el aviso del mismo mensaje');
    }
    {
        const { alerts, sent, advance } = setup({}, { judge: persona });
        await alerts.onMessage(msg('573005556677', 'Hola, me recomendaron'));
        advance(1);
        await alerts.onMessage(msg('573005556677', '¿qué día me pueden revisar el computador?'));
        advance(15);
        await alerts.sweep();
        check(sent.length === 1 && /quiere cita/i.test(sent[0]), 'varios mensajes seguidos = un aviso, con el motivo más importante (cita)');
    }
    {
        const { alerts, sent, advance } = setup({}, { judge: persona });
        await alerts.onMessage(msg('573004445566', 'Buenas noches'));
        advance(16);
        await alerts.sweep();
        check(sent.length === 1 && /conversación nueva/.test(sent[0]), 'conversación nueva sin responder avisa a los 15 min');
    }

    console.log('Si alguien contesta antes, no llega nada');
    {
        const { alerts, sent, advance } = setup({}, { judge: persona });
        await alerts.onMessage(msg('573001231234', 'MAC'));
        advance(3);
        await alerts.onMessage(msg('573001231234', '¡Hola! Gracias por escribir a Service Store VIP 🦁', true)); // respuesta rápida
        advance(40);
        check((await alerts.sweep()).length === 0 && sent.length === 0, 'la respuesta rápida del 313 cuenta como respondido');
        check(alerts.stats.respondidos === 1, 'se cuenta como respondido a tiempo');
    }

    console.log('El saludo automático de un prospecto no avisa (lo decide la IA)');
    {
        const { alerts, sent, prompts, advance, advanceSec } = setup({}, { judge: automatico });
        await alerts.onMessage(msg('573209998877', 'Hola, equipo de Taavá Studio. ¿Las citas les llegan por WhatsApp a deshoras?', true));
        advanceSec(4);
        await alerts.onMessage(msg('573209998877', '¡Gracias por comunicarte con Taavá Studio! Agenda tu cita aquí 👉'));
        advance(16);
        const r = await alerts.sweep();
        check(r.length === 0 && sent.length === 0, 'el automático no avisa aunque diga "agenda tu cita"');
        check(alerts.stats.automaticos === 1, 'queda contado como automático');
        check(prompts.length === 1 && /JOHAN \(313\)/.test(prompts[0]) && /EL OTRO/.test(prompts[0]), 'la IA ve quién escribió qué');
        check(/\d\d:\d\d:\d\d/.test(prompts[0]), 'la IA ve la hora con segundos (un automático llega en segundos)');
    }

    console.log('Sin IA o con la IA fallando: avisa igual (ningún chat se pierde)');
    {
        const { alerts, sent, advance } = setup();
        await alerts.onMessage(msg('573007778899', 'Hola, ¿siguen abiertos?'));
        advance(16);
        await alerts.sweep();
        check(sent.length === 1, 'sin IA avisa');
    }
    {
        const { alerts, sent, advance } = setup({}, { judge: async () => { throw new Error('cuota'); } });
        await alerts.onMessage(msg('573007778899', 'Hola, ¿siguen abiertos?'));
        advance(16);
        await alerts.sweep();
        check(sent.length === 1, 'si la IA falla, avisa');
    }
    {
        const { alerts, sent, advance } = setup({}, { judge: async () => 'no sé' });
        await alerts.onMessage(msg('573007778899', 'Hola'));
        advance(16);
        await alerts.sweep();
        check(sent.length === 1, 'si la IA contesta raro, avisa');
    }
    {
        const { alerts, sent, advance } = setup({ ESCUCHA_JUEZ_IA: '0' }, { judge: automatico });
        await alerts.onMessage(msg('573007778899', 'Hola'));
        advance(16);
        await alerts.sweep();
        check(sent.length === 1, 'con ESCUCHA_JUEZ_IA=0 no consulta la IA y avisa');
    }
    check((await isAutomaticReply([{ fromMe: false, text: 'hola', at: 0 }], null)).auto === null, 'isAutomaticReply sin juez: no se sabe');
    check(/"persona"/.test(judgePrompt([])), 'el prompt pide JSON con "persona" o "automatico"');

    console.log('Ignorados y apagado');
    {
        const { alerts, sent, advance } = setup({}, { judge: persona });
        await alerts.onMessage(msg('573138777115', 'MAC'));
        advance(20);
        await alerts.sweep();
        check(sent.length === 0, 'el propio 313 nunca avisa');
        const off = createEscuchaAlerts(alertsConfig({}), { send: async () => { sent.push('x'); return true; } });
        await off.onMessage(msg('573001112233', 'MAC'));
        check(sent.length === 0, 'sin ESCUCHA_ALERTAS=1 no manda nada');
    }

    console.log('Telegram falla');
    {
        const cfg = alertsConfig({ ESCUCHA_ALERTAS: '1', ESCUCHA_TELEGRAM_TOKEN: 'x', ESCUCHA_TELEGRAM_CHAT: '1', ESCUCHA_SIN_RESPUESTA_MIN: '1' });
        let t = 0;
        const alerts = createEscuchaAlerts(cfg, { send: async () => { throw new Error('sin red'); }, now: () => t });
        let threw = false;
        try { await alerts.onMessage(msg('573001112233', 'GUIA')); t += 120000; await alerts.sweep(); } catch (_) { threw = true; }
        check(!threw, 'si Telegram falla, la escucha sigue (no revienta)');
    }

    console.log('Llave de la IA');
    check(geminiKey({ GEMINI_API_KEY: 'abc' }) === 'abc', 'usa GEMINI_API_KEY del entorno');
    check(geminiKey({}, '/no/existe/.env') === '', 'sin llave ni archivo: vacío (no revienta)');

    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})();
