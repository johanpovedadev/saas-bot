'use strict';

/**
 * Pruebas: lo que la dueña le escribe a UNA persona no se aprende como respuesta para todos (22 dic 2026).
 * IA SIMULADA (nunca gasta tokens), archivo temporal, nombres de mentira. Correr: node test_duena_respuesta_personal.js
 *
 * Caso real: en el chat de una clienta, Bri escribió a mano "ya reorganicé y ya te agendé martes 8am ✅". Si en ese chat
 * había una pregunta pendiente para Bri, el bot guardaba ese texto como respuesta aprendida y podía repetírselo a otras.
 * Ahora la IA decide si la respuesta es general (sirve para todos) o personal (solo para esa persona):
 *  - personal: queda respondida, pero no entra a lo aprendido;
 *  - general: se aprende como siempre;
 *  - si la IA no responde: no se aprende nada y la pregunta sigue pendiente.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'duena-personal-'));
process.env.UNANSWERED_QUESTIONS_STORE_PATH = path.join(tmp, 'unanswered.json');
process.env.NODE_ENV = 'test';

const store = require('./services/unansweredQuestionsStore');
const learning = require('./services/ownerReplyLearning');

let passed = 0;
let failed = 0;
const check = (ok, msg) => { if (ok) { passed++; console.log(`  ✅ ${msg}`); } else { failed++; console.log(`  ❌ ${msg}`); } };

const BIZ = 'pilates_prueba';
const UNA = '573009990601@c.us';
const DOS = '573009990602@c.us';
const TRES = '573009990603@c.us';

(async () => {
    console.log('\n📒 Lo que la dueña escribe a una sola persona no se aprende para todas (IA simulada)\n');
    const vistas = [];
    const ia = (tipo) => async (pregunta, respuesta) => { vistas.push({ pregunta, respuesta }); return tipo; };

    console.log('1) Respuesta personal (su cita)');
    store.recordUnanswered(BIZ, UNA, '¿Me puedes agendar el martes a las 8?', 'No está en la ficha');
    const PERSONAL = 'Hola Clienta Uno 😃 ya reorganicé y ya te agendé martes 8am ✅';
    let e = await learning.learnFromOwnerReply(BIZ, UNA, PERSONAL, { classify: ia('personal') });
    check(vistas.length === 1 && /martes a las 8/.test(vistas[0].pregunta) && vistas[0].respuesta === PERSONAL, 'la IA ve la pregunta y la respuesta de la dueña');
    check(e && e.status === 'respondida' && e.personal === true, 'queda respondida y marcada como de esa persona');
    check(store.learnedAnswers(BIZ).length === 0, 'no entra a lo aprendido (nadie más la va a recibir)');
    check(store.pendingForChat(BIZ, UNA, 'Otra cosa que escribe después en el chat', Date.now()) === null, 'ya no queda pendiente');

    console.log('\n2) Respuesta general (del negocio)');
    store.recordUnanswered(BIZ, DOS, '¿Tienen parqueadero?', 'No está en la ficha');
    e = await learning.learnFromOwnerReply(BIZ, DOS, 'Sí, hay parqueadero gratis en la esquina del estudio', { classify: ia('general') });
    const l = store.learnedAnswers(BIZ);
    check(e && !e.personal && l.length === 1 && /parqueadero/.test(l[0].pregunta), 'se aprende como siempre');

    console.log('\n3) La IA no responde');
    store.recordUnanswered(BIZ, TRES, '¿Hacen clases para niños?', 'No está en la ficha');
    e = await learning.learnFromOwnerReply(BIZ, TRES, 'Por ahora solo para adultos, desde los 16 años', { classify: async () => { throw new Error('IA caída (simulada)'); } });
    check(e === null && store.learnedAnswers(BIZ).length === 1, 'no se aprende nada (lo seguro)');
    check(!!store.pendingForChat(BIZ, TRES, 'Por ahora solo para adultos, desde los 16 años', Date.now()), 'la pregunta sigue pendiente para que la dueña la enseñe por el aviso');

    console.log('\n4) Lo de siempre');
    check(await learning.learnFromOwnerReply(BIZ, UNA, 'Hola, ya te atiendo', { classify: ia('general') }) === null, 'un saludo de la dueña no se toma como respuesta (ni se le pregunta a la IA)');
    check(learning.parseTipo('{"tipo":"general"}') === 'general' && learning.parseTipo('{"tipo": "Personal"}') === 'personal', 'lee la respuesta de la IA');
    let malo = false;
    try { learning.parseTipo('{"x":1}'); } catch (_) { malo = true; }
    check(malo, 'si la IA responde otra cosa, cuenta como que no respondió');
    check(/Si dudas, "personal"/.test(learning.SYSTEM), 'si la IA duda, se queda en personal');
    const idx = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
    const evo = fs.readFileSync(path.join(__dirname, 'index-evolution.js'), 'utf8');
    check(/ownerReplyLearning'\)\.learnFromOwnerReply/.test(idx) && /ownerReplyLearning'\)\.learnFromOwnerReply/.test(evo), 'los dos arranques del bot usan la revisión');

    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* limpieza */ }
    console.log(`\n${failed ? '❌' : '✅'} ${passed} pasaron, ${failed} fallaron\n`);
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
