'use strict';

/**
 * Control-plane del ESCUCHA (bot de solo lectura): lo que Lion Platform le pregunta (¿conectado?, leads, mensajes).
 * Antes vivía dentro de lion-readonly-bot.js; se sacó aquí (dic 2026) para que lo usen igual los dos motores:
 * whatsapp-web.js (lion-readonly-bot.js) y Evolution API (lion-escucha-evolution.js). Lion Platform no nota el cambio.
 *
 * Nunca envía nada: /send responde 403 en el código, no solo por convención en el frontend.
 * `extra(req, res, url)` deja agregar rutas (el webhook de Evolution); si devuelve true, ya respondió.
 */

const http = require('http');
const fs = require('fs');

function sendJson(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
}

function bearerOk(req, token) {
    if (!token) return false;
    const match = /^Bearer\s+(.+)$/i.exec(req.headers['authorization'] || '');
    return !!match && match[1].trim() === token;
}

function createReadOnlyHandler({ cfg, state, leads, messages, extra }) {
    return async (req, res) => {
        const url = new URL(req.url, 'http://localhost');
        if (url.pathname === '/health') return sendJson(res, 200, { ok: true });
        if (extra && await extra(req, res, url)) return;
        if (!bearerOk(req, cfg.token)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
        const { connected, pairing } = state();
        if (url.pathname === '/status') {
            return sendJson(res, 200, { ok: true, botName: cfg.botName, connected, readOnly: true, pairingPending: !connected && !!pairing });
        }
        // Código de vinculación para la dueña (WhatsApp → Dispositivos vinculados → Vincular con número de teléfono).
        if (url.pathname === '/pairing' && req.method === 'GET') {
            return sendJson(res, 200, { ok: true, connected, code: connected ? null : (pairing && pairing.code) || null, at: pairing && pairing.at });
        }
        if (url.pathname === '/qr' && req.method === 'GET') {
            if (connected || !cfg.qrPath || !fs.existsSync(cfg.qrPath)) return sendJson(res, 404, { ok: false, error: connected ? 'already_connected' : 'no_qr' });
            res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
            fs.createReadStream(cfg.qrPath).pipe(res);
            return;
        }
        if (url.pathname === '/leads') return sendJson(res, 200, { ok: true, leads: leads() });
        if (url.pathname === '/messages' && req.method === 'GET') {
            const phone = url.searchParams.get('phone');
            if (!phone) return sendJson(res, 400, { ok: false, error: 'missing_phone' });
            return sendJson(res, 200, { ok: true, messages: messages(phone) });
        }
        if (url.pathname === '/send') return sendJson(res, 403, { ok: false, error: 'read_only_bot_cannot_send' });
        return sendJson(res, 404, { ok: false, error: 'not_found' });
    };
}

function startReadOnlyStatusServer(opts, { host } = {}) {
    const server = http.createServer(createReadOnlyHandler(opts));
    server.on('error', (err) => console.error(`[escucha] no se pudo levantar el puerto ${opts.cfg.port}: ${err.message}`));
    server.listen(opts.cfg.port, host, () => console.log(`[escucha] control-plane de solo lectura en http://${host || 'localhost'}:${opts.cfg.port}`));
    return server;
}

module.exports = { startReadOnlyStatusServer, createReadOnlyHandler, sendJson, bearerOk };
