'use strict';
/**
 * Escucha (bot de solo lectura) configurable por negocio (2 dic 2026): el de Service Store VIP sigue igual en el PC de
 * Johan, y el de Bri Pilates corre en Oracle con su propio puerto, sesión, base y código de vinculación (sin QR).
 * Uso: node test_escucha_config.js
 */
const path = require('path');
const { readonlyConfig, clientOptions, pairPhone, formatCode, WINDOWS_CHROME } = require('./lion-readonly-config');

let failures = 0;
function check(cond, label) { if (cond) console.log(`✅ ${label}`); else { failures++; console.log(`❌ ${label}`); } }

// 1. Sin variables: idéntico al escucha de Service Store VIP de siempre (Windows, ventana visible, puerto 8096)
const ssv = readonlyConfig({}, '/x');
check(ssv.botName === 'Service Store VIP (solo lectura)' && ssv.port === 8096, '1) por defecto: Service Store VIP en el puerto 8096');
check(ssv.authDir === path.join('/x', 'auth_readonly_ssv') && ssv.qrPath === path.resolve('/x', 'lion_readonly_qr.png'), '1) misma sesión y mismo QR de siempre');
check(ssv.chromePath === WINDOWS_CHROME && ssv.headless === false && !ssv.pairPhone, '1) Chrome de Windows, con ventana, con QR');
const o1 = clientOptions(ssv);
check(!o1.pairWithPhoneNumber && !o1.webVersionCache && o1.puppeteer.headless === false, '1) opciones de WhatsApp como antes');

// 2. Bri Pilates en Oracle (Docker)
const bri = readonlyConfig({
    LION_READONLY_BOT_NAME: 'Bri Pilates (solo lectura)', LION_READONLY_STATUS_PORT: '8097', LION_READONLY_STATUS_TOKEN: ' t0k ',
    LION_READONLY_AUTH_DIR: 'auth_readonly_bri', LION_READONLY_QR_PATH: 'data/escucha_bri_qr.png', LION_READONLY_PAIR_PHONE: '+57 300 123 4567',
    CHROME_PATH: '/usr/bin/chromium', WA_HEADLESS: '1', LION_READONLY_APP_NAME: 'lion-readonly-bri'
}, '/app/bot-wasap');
check(bri.port === 8097 && bri.token === 't0k' && bri.botName === 'Bri Pilates (solo lectura)', '2) Bri: su nombre, su puerto (8097, no choca con la heladería en 8096) y su token');
check(bri.authDir === '/app/bot-wasap/auth_readonly_bri' && bri.qrPath === '/app/bot-wasap/data/escucha_bri_qr.png', '2) Bri: su propia sesión y su propio QR');
const o2 = clientOptions(bri, { separate: true });
check(o2.pairWithPhoneNumber && o2.pairWithPhoneNumber.phoneNumber === '573001234567' && o2.pairWithPhoneNumber.showNotification === true, '2) se vincula con CÓDIGO al número de Bri (sin QR)');
check(o2.puppeteer.executablePath === '/usr/bin/chromium' && o2.puppeteer.headless === true && o2.puppeteer.args.includes('--app-name=lion-readonly-bri'), '2) Chromium del servidor, sin ventana');
check(o2.webVersionCache && o2.webVersionCache.type === 'none', '2) con la librería aparte no usa la página guardada');

// 3. Números y códigos
check(pairPhone({ LION_READONLY_PAIR_PHONE: '3001234567' }) === '573001234567', '3) 10 dígitos con 3 -> se agrega el 57');
check(pairPhone({ LION_READONLY_PAIR_PHONE: '12345' }) === null && pairPhone({}) === null, '3) número incompleto o vacío -> sin código (usa QR)');
check(formatCode('abcd1234') === 'ABCD-1234' && formatCode('X') === 'X', '3) el código se muestra como en WhatsApp: ABCD-1234');

// 4. El escucha nunca envía: /send sigue bloqueado en el código
// (dic 2026: el control-plane se sacó a lion-readonly-server.js y hay un segundo motor, lion-escucha-evolution.js)
const read = (f) => require('fs').readFileSync(path.join(__dirname, f), 'utf8');
const server = read('lion-readonly-server.js');
const motores = ['lion-readonly-bot.js', 'lion-escucha-evolution.js'].map(read);
check(/read_only_bot_cannot_send/.test(server) && motores.every((s) => !/sendMessage|sendText|\/message\/send(?!Status)/.test(s)), '4) el escucha no tiene cómo enviar mensajes');

console.log(failures ? `\n❌ ${failures} falla(s)` : '\n✅ Escucha configurable por negocio (Bri Pilates en Oracle): OK');
process.exit(failures ? 1 : 0);
