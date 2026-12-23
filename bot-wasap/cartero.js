'use strict';

/**
 * EL CARTERO DE AVISOS: el único que le escribe a Johan por Telegram (Jarvis). 21 dic 2026.
 * Ver services/cartero.js (qué hace) y docs/CARTERO.md (cómo se prende).
 *
 * Escucha SOLO en 127.0.0.1 (el mismo servidor): POST /aviso {agente, prioridad, texto, clave} y GET /estado.
 * Si CARTERO_TOKEN está puesto, cada llamada debe traer el encabezado X-Cartero con esa llave.
 *
 * Variables: CARTERO_PORT (8105, registrado en config/ports.json), CARTERO_TOKEN, CARTERO_RESUMENES ("06:15,18:30"),
 *            CARTERO_SILENCIO ("22-6"; vacío = sin silencio), CARTERO_REPETIDO_HORAS (6), CARTERO_COLA (archivo),
 *            HERMES_BOT_TOKEN / HERMES_CHAT_ID (o CARTERO_TELEGRAM_TOKEN / _CHAT).
 * Puerto ocupado o sin llave de Telegram: sale con código 78 (PM2 no lo reinicia en bucle).
 */

const http = require('http');
const path = require('path');
const { createCartero, configCartero, fileStore, telegramSender } = require('./services/cartero');

const MAX_BODY = 64 * 1024;

function responder(res, code, data) {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
}

/** El manejador HTTP, separado para probarlo sin abrir un puerto. */
function crearManejador(cartero, { token = '' } = {}) {
    return (req, res) => {
        if (token && req.headers['x-cartero'] !== token) return responder(res, 401, { ok: false, error: 'sin llave' });
        if (req.method === 'GET' && req.url === '/estado') return responder(res, 200, { ok: true, ...cartero.estado() });
        if (req.method !== 'POST' || req.url !== '/aviso') return responder(res, 404, { ok: false, error: 'no existe' });
        let size = 0;
        const chunks = [];
        req.on('data', (c) => {
            size += c.length;
            if (size > MAX_BODY) { responder(res, 413, { ok: false, error: 'muy largo' }); req.destroy(); return; }
            chunks.push(c);
        });
        req.on('end', async () => {
            if (res.writableEnded) return;
            let body = null;
            try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { return responder(res, 400, { ok: false, error: 'JSON inválido' }); }
            const r = await cartero.recibir(body);
            if (r.resultado === 'error') return responder(res, 400, { ok: false, error: r.error });
            return responder(res, 200, { ok: true, resultado: r.resultado });
        });
        return undefined;
    };
}

function main(env = process.env) {
    // La llave de Jarvis vive en bot-wasap/.env (la misma de los otros avisos). Lo que ya está en el entorno gana.
    try { require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true }); } catch (_) { /* sin dotenv: solo el entorno */ }
    const send = telegramSender(env);
    if (!send) {
        console.error('[cartero] falta HERMES_BOT_TOKEN o HERMES_CHAT_ID: no arranco');
        process.exit(78);
    }
    const port = Number(env.CARTERO_PORT) || 8105;
    const cola = env.CARTERO_COLA || path.join(__dirname, 'data', 'cartero_cola.json');
    const cartero = createCartero({ send, cfg: configCartero(env), store: fileStore(cola) });
    const server = http.createServer(crearManejador(cartero, { token: env.CARTERO_TOKEN || '' }));
    server.on('error', (e) => {
        if (e.code === 'EADDRINUSE') {
            console.error(`[cartero] el puerto ${port} está ocupado (node scripts/check-ports.js --app cartero): no arranco`);
            process.exit(78);
        }
        console.error('[cartero] error del servidor:', e.message);
        process.exit(1);
    });
    server.listen(port, '127.0.0.1', () => {
        const e = cartero.estado();
        console.log(`[cartero] listo en 127.0.0.1:${port}. Resúmenes: ${e.resumenes.join(' y ')}. Silencio: ${e.silencio || 'no'}. En cola: ${e.pendientes}.`);
    });
    setInterval(() => { cartero.tick().catch((err) => console.error('[cartero] resumen falló:', err.message)); }, 30 * 1000).unref();
    return server;
}

if (require.main === module) main();

module.exports = { crearManejador, main };
