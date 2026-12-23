'use strict';
/**
 * Aprender de la dueña (Johan, 3 dic 2026): lo que el bot no sabe se le pasa a la dueña con la conversación, y lo que
 * ella le responde al cliente en ese chat queda aprendido para la próxima. Sin IA, sin red, archivo temporal.
 * Correr: node test_aprender_de_la_duena.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aprender-'));
process.env.UNANSWERED_QUESTIONS_STORE_PATH = path.join(tmp, 'unanswered.json');
process.env.BUSINESS_KEY = 'heladeria';
process.env.NODE_ENV = 'test';
const store = require('./services/unansweredQuestionsStore');
const editable = require('./services/editableConfig');
let ok = 0; let bad = 0;
const check = (c, m) => { if (c) { ok++; console.log(`  ✅ ${m}`); } else { bad++; console.log(`  ❌ ${m}`); } };

const A = '573001110001@c.us';
const B = '573001110002@c.us';
store.recordUnanswered('heladeria', A, '¿Tienen helado sin azúcar para diabéticos?', 'No está en la ficha');
check(store.learnedAnswers('heladeria').length === 0, 'al principio no hay nada aprendido');
check(store.answerFromOwnerChat('heladeria', A, 'Hola, ya te atiendo') === null, 'un saludo de la dueña no se toma como respuesta');
check(store.answerFromOwnerChat('heladeria', B, 'Sí, tenemos de fresa y de vainilla sin azúcar, a $9.000') === null, 'la respuesta en OTRO chat no cuenta');
const e = store.answerFromOwnerChat('heladeria', A, 'Sí, tenemos de fresa y de vainilla sin azúcar, a $9.000 la copa');
check(e && e.status === 'respondida' && e.answeredBy === 'chat', 'la respuesta de la dueña en ESE chat queda aprendida');
const l = store.learnedAnswers('heladeria');
check(l.length === 1 && /sin azúcar/.test(l[0].pregunta) && /\$9\.000/.test(l[0].respuesta), 'learnedAnswers devuelve la pregunta y la respuesta');
check(store.answerFromOwnerChat('heladeria', A, 'Otra cosa larga que la dueña escribe después en el chat') === null, 'solo la primera respuesta se toma (no hay más preguntas pendientes)');
const faqs = editable.getEditableFaqs({ editableFaqs: [{ Pregunta: '¿Tienen domicilio?', Respuesta: 'Sí, en Riohacha' }] });
check(faqs.length === 2 && faqs.some((f) => f.origen === 'dueña' && /\$9\.000/.test(f.Respuesta)), 'lo aprendido se suma a las preguntas frecuentes del agente');
const faqs2 = editable.getEditableFaqs({ editableFaqs: [{ Pregunta: '¿Tienen helado sin azúcar para diabéticos?', Respuesta: 'Del panel' }] });
check(faqs2.length === 1 && faqs2[0].Respuesta === 'Del panel', 'si la misma pregunta ya está en el panel, gana la del panel');
store.recordUnanswered('heladeria', B, '¿Abren el 24 de diciembre en la noche?', 'No está en la ficha', null);
const vieja = store.answerFromOwnerChat('heladeria', B, 'Sí, abrimos hasta las 10 de la noche ese día', Date.now() + 25 * 3600e3);
check(vieja === null, 'una respuesta de más de 24 h después ya no se empareja');
console.log(`\nResultado: ${ok} pasaron, ${bad} fallaron`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
