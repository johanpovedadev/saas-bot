'use strict';
/**
 * Novedades para Bri, una sola vez (Johan, 22 dic 2026). Base temporal y envío falso: nunca le escribe a nadie.
 * Revisa: el texto aprobado, que se manda una vez aunque el bot reinicie, y que en pruebas no se arranca solo.
 * Uso: node test_bri_novedades.js
 */
const fs = require('fs'); const os = require('os'); const path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bri-novedades-'));
process.env.PILATES_DB_PATH = path.join(tmp, 'pilates.db');
process.env.BUSINESS_KEY = 'pilates_clientas';
process.env.NODE_ENV = 'test';

let passed = 0, failed = 0;
const check = (ok, name) => { if (ok) { passed++; console.log(`  ✅ ${name}`); } else { failed++; console.log(`  ❌ ${name}`); } };

(async () => {
    const news = require('./services/pilatesOwnerNews');
    const t = news.NEWS[0].text;
    console.log('\n1) El texto aprobado');
    check(/^Hola Bri 😊 Te cuento lo nuevo de tu asistente:/.test(t), 'saluda a Bri');
    check(/5, 6, 7, 8 y 9 a\. m\./.test(t) && /sábados a las 7, 8 y 9 a\. m\./.test(t) && /Máximo 6 por clase/.test(t), 'trae el horario nuevo y el cupo');
    check(/"el 25 sí abro"/.test(t) && /"Pilates Martha"/.test(t) && /"pásale a Martha la clase del martes para las 8 a\. m\."/.test(t), 'trae las frases para usar');
    check(!/\*\*/.test(t), 'negrita de WhatsApp (un asterisco)');

    console.log('\n2) Una sola vez');
    const enviados = [];
    const send = async (text) => enviados.push(text);
    let r = await news.sendPendingNews(send);
    check(r.length === 1 && enviados.length === 1 && enviados[0] === t, 'la primera vez se manda');
    r = await news.sendPendingNews(send);
    check(r.length === 0 && enviados.length === 1, 'después de un reinicio no se repite');

    console.log('\n3) Si el envío falla, igual no se repite (mejor un aviso perdido que dos)');
    const falla = [{ id: 'prueba_falla', text: 'x' }];
    let intentos = 0;
    await news.sendPendingNews(async () => { intentos++; throw new Error('sin WhatsApp'); }, { news: falla });
    await news.sendPendingNews(async () => { intentos++; }, { news: falla });
    check(intentos === 1, 'un solo intento');

    console.log('\n4) En pruebas no arranca solo');
    let llamado = false;
    news.startOwnerNews(async () => { llamado = true; }, 0);
    await new Promise((res) => setTimeout(res, 50));
    check(!llamado, 'con NODE_ENV=test no le escribe a nadie');

    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
