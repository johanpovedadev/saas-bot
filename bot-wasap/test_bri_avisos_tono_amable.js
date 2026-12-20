'use strict';

/**
 * Avisos a Bri en tono amable (20 dic 2026). Pedido de Johan: a Bri le llegaba "no supe responder" (le sonaba
 * negativo. Johan eligió la frase: "Esta pregunta te la dejo a ti, para darle la mejor respuesta".
 * Qué se prueba (sin WhatsApp ni IA):
 *  - La pregunta pendiente llega a Bri con la frase nueva y la misma información (quién, qué escribió, enlace al chat,
 *    cómo guardar la respuesta). A Mundo Helados le sigue llegando igual que siempre.
 *  - El aviso inmediato del agente de Bri usa la misma frase.
 * Correr: node test_bri_avisos_tono_amable.js
 */

const fs = require('fs');
const path = require('path');

let passed = 0;
let failed = 0;
const check = (ok, msg) => { if (ok) { passed++; console.log(`  ✅ ${msg}`); } else { failed++; console.log(`  ❌ ${msg}`); } };

(async () => {
    const om = require('./services/ownerMessages');
    const entry = { jid: '573101000001@c.us', question: '¿tienen clases para embarazadas?', context: { name: 'Andrea', botSaid: 'Déjame confirmarlo con Bri' } };

    console.log('1) Pregunta pendiente');
    const bri = om.buildUnansweredQuestionMessage(entry, 'pilates_clientas');
    check(/^💬 \*Esta pregunta te la dejo a ti, para darle la mejor respuesta\*/.test(bri) && !/no supe/i.test(bri), `Bri: "${bri.split('\n')[0]}"`);
    check(/Andrea/.test(bri) && /embarazadas/.test(bri) && /wa\.me\/573101000001/.test(bri) && /la guardo para la próxima/.test(bri) && /\*2\*/.test(bri), 'con la misma información: quién, qué escribió, el chat y cómo guardar la respuesta');
    const hel = om.buildUnansweredQuestionMessage(entry, 'heladeria');
    check(/no supe responder/.test(hel), 'a Mundo Helados le llega igual que antes (un cambio para un negocio no toca a los demás)');

    console.log('2) Aviso del agente de Bri');
    const ag = fs.readFileSync(path.join(__dirname, 'handlers', 'flows', 'pilates.agent.js'), 'utf8');
    check(!/No supe responder esto/.test(ag) && /Esta pregunta te la dejo a ti, para darle la mejor respuesta/.test(ag), 'el aviso de una pregunta sin respuesta usa la frase nueva');

    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
