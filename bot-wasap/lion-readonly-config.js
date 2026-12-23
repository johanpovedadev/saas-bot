'use strict';

/**
 * Configuración del ESCUCHA (bot de solo lectura) por variables de entorno (2 dic 2026), para correr varios a la vez y
 * en la nube: el de Service Store VIP (Johan, en su PC con Windows) y el de Bri Pilates (en Oracle, en Docker).
 *
 * En fácil: el mismo programa sirve para escuchar varios WhatsApp; cada uno con su nombre, su sesión, su puerto, su
 * base de datos y su forma de vincularse. Con LION_READONLY_PAIR_PHONE se vincula con un CÓDIGO de 8 letras (WhatsApp →
 * Dispositivos vinculados → Vincular con número de teléfono) en vez de escanear un QR: sirve cuando la dueña no está
 * frente a la pantalla del servidor.
 * Término: "pairing code" (código de vinculación). Para recordarlo: es como el código que te manda el banco, pero al revés:
 * lo genera el bot y lo escribes en tu celular.
 */

const path = require('path');

const WINDOWS_CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

/** Solo dígitos con indicativo (57...): lo que pide WhatsApp para el código. */
function pairPhone(env = process.env) {
    const d = String(env.LION_READONLY_PAIR_PHONE || '').replace(/\D/g, '');
    if (!d) return null;
    if (d.length === 10 && d.startsWith('3')) return `57${d}`;
    return d.length >= 11 ? d : null;
}

function readonlyConfig(env = process.env, baseDir = __dirname) {
    const port = Number(env.LION_READONLY_STATUS_PORT || 8096);
    return {
        botName: String(env.LION_READONLY_BOT_NAME || 'Service Store VIP (solo lectura)'),
        port,
        token: String(env.LION_READONLY_STATUS_TOKEN || '').trim(),
        authDir: path.join(baseDir, env.LION_READONLY_AUTH_DIR || 'auth_readonly_ssv'),
        qrPath: path.resolve(baseDir, env.LION_READONLY_QR_PATH || 'lion_readonly_qr.png'),
        pairPhone: pairPhone(env),
        chromePath: env.CHROME_PATH || WINDOWS_CHROME,
        headless: env.WA_HEADLESS === '1',
        appName: String(env.LION_READONLY_APP_NAME || 'lion-readonly-ssv')
    };
}

/** Opciones de whatsapp-web.js (sin la estrategia de sesión, que se arma con la librería elegida). */
function clientOptions(cfg, { separate = false } = {}) {
    return {
        authTimeoutMs: 600000,
        ...(separate ? { webVersionCache: { type: 'none' } } : {}),
        ...(cfg.pairPhone ? { pairWithPhoneNumber: { phoneNumber: cfg.pairPhone, showNotification: true, intervalMs: 180000 } } : {}),
        puppeteer: {
            executablePath: cfg.chromePath,
            headless: cfg.headless,
            args: [
                '--no-sandbox', '--disable-setuid-sandbox',
                '--disable-gpu', '--disable-dev-shm-usage',
                '--disable-web-security',
                '--no-first-run', '--no-zygote',
                '--disable-features=IsolateOrigins,site-per-process',
                `--app-name=${cfg.appName}`
            ]
        }
    };
}

/** "ABCD1234" -> "ABCD-1234" (como lo muestra WhatsApp). */
function formatCode(code) {
    const c = String(code || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
    return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
}

module.exports = { readonlyConfig, clientOptions, pairPhone, formatCode, WINDOWS_CHROME };
