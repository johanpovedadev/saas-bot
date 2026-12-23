'use strict';
/**
 * Esperar la vinculación sin bucle de reinicios (14 dic 2026, bot de Bri). Telegram y reloj simulados.
 * Qué se prueba:
 *  - El primer código va a Telegram de una, con instrucciones; los siguientes como mucho cada 15 min.
 *  - Mientras espera, isWaiting() = true (el bot no se reinicia por el READY TIMEOUT).
 *  - Al vincularse avisa "quedó vinculado" una sola vez; sin haber pedido código, no avisa nada.
 *  - QR (sin código) también cuenta como esperando.
 *  - Si Telegram falla, no revienta.
 *  - index.js usa el vigilante: no se reinicia si está esperando la vinculación.
 * Uso: node test_esperar_vinculacion.js
 */
const fs = require('fs');
const { createPairingWatch } = require('./services/pairingWatch');

let passed = 0;
let failed = 0;
function check(cond, label) { if (cond) { passed++; console.log(`  ✅ ${label}`); } else { failed++; console.log(`  ❌ ${label}`); } }

(async () => {
    let t = 0;
    const sent = [];
    const w = createPairingWatch({ send: async (x) => { sent.push(x); return true; }, now: () => t, label: 'Bri Pilates' });

    console.log('Código de vinculación');
    check(w.isWaiting() === false, 'al arrancar no está esperando');
    check(await w.onCode('32W9-9JPT') === true, 'el primer código se manda de una');
    check(/32W9-9JPT/.test(sent[0]) && /Dispositivos vinculados/.test(sent[0]) && /Bri Pilates/.test(sent[0]), 'trae el código, las instrucciones y el negocio');
    check(w.isWaiting() === true, 'queda esperando (no hay que reiniciar)');
    t += 3 * 60 * 1000;
    check(await w.onCode('AB12-CD34') === false, 'el código nuevo a los 3 min no se manda (no llenar el chat)');
    t += 13 * 60 * 1000;
    check(await w.onCode('ZZ99-YY88') === true && /ZZ99-YY88/.test(sent[1]), 'a los 16 min sí manda el código vigente');

    console.log('Vinculado');
    check(await w.onReady() === true && /quedó vinculado/.test(sent[2]), 'al conectar avisa que quedó vinculado');
    check(w.isWaiting() === false, 'deja de esperar');
    await w.onReady();
    check(sent.length === 3, 'no repite el aviso de vinculado');

    console.log('Sin vinculación pendiente');
    const sent2 = [];
    const w2 = createPairingWatch({ send: async (x) => { sent2.push(x); return true; } });
    check(await w2.onReady() === false && sent2.length === 0, 'arranque normal: no avisa nada');

    console.log('QR y fallas');
    const w3 = createPairingWatch({ send: async () => { throw new Error('sin red'); } });
    check(await w3.onCode(null) === false && w3.isWaiting() === true, 'QR cuenta como esperando; Telegram caído no revienta');

    console.log('Código fresco (14 dic: WhatsApp dejó de mandar códigos y el bot esperaba con uno vencido)');
    let t4 = 0;
    const w4 = createPairingWatch({ send: async () => false, now: () => t4, label: 'Bri Pilates' });
    check(w4.codeAgeMs() === null && w4.currentCode() === null, 'sin código todavía: edad null');
    await w4.onCode('AAAA-BBBB');
    t4 += 4 * 60 * 1000;
    check(w4.currentCode() === 'AAAA-BBBB' && w4.codeAgeMs() === 4 * 60 * 1000, 'sabe cuál es el código y qué tan viejo está');
    check(w4.stats().lastSendOk === false, 'registra que el aviso a Telegram NO salió');
    await w4.onCode(null);
    check(w4.currentCode() === 'AAAA-BBBB', 'un QR no borra el último código');

    console.log('index.js');
    const src = fs.readFileSync(require.resolve('./index.js'), 'utf8');
    check(/pairingWatch\.isWaiting\(\)/.test(src) && /no reinicio/.test(src), 'el READY TIMEOUT respeta la espera de vinculación');
    check(/requestPairingCode\(pairPhone/.test(src) && /PAIR_CODE_STALE_MS/.test(src), 'si el código está vencido, pide uno nuevo');
    check(/Código vigente:/.test(src), 'el registro (/logs) siempre muestra el código vigente');
    check(/pairRefreshFails < 3/.test(src), 'si WhatsApp no da código 3 veces, reinicia una sola vez');
    check(/sock\.on\('code'[\s\S]{0,600}pairingWatch\.onCode/.test(src), 'cada código pasa por el vigilante');

    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})();
