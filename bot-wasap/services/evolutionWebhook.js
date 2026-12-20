'use strict';

/**
 * Puerta del webhook de Evolution para un bot que contesta (20 dic 2026).
 *
 * En fácil: Evolution le avisa al bot cada mensaje nuevo con un POST a
 *   http://127.0.0.1:<LION_STATUS_PORT>/evolution/<EVOLUTION_WEBHOOK_TOKEN>
 * Va en el MISMO servidor de estado del bot (lion-status-server.js), así no se abre un puerto nuevo por bot.
 * Sin la clave correcta en la ruta, la puerta responde 401 y no se lee nada.
 *
 * Técnico: ruta extra del servidor HTTP (`extraRoute`): devuelve true si la atendió. Contesta 200 enseguida y el bot
 * procesa el mensaje después (Evolution no espera a que el bot piense la respuesta).
 */

const crypto = require('crypto');

const MAX_BODY = 10 * 1024 * 1024; // con base64 apagado un aviso pesa pocos KB; margen por si viene con foto

function sameToken(given, expected) {
    const a = Buffer.from(String(given || ''));
    const b = Buffer.from(String(expected || ''));
    return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

function send(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
}

/**
 * @param {string} token  EVOLUTION_WEBHOOK_TOKEN (sin clave, la puerta queda cerrada: todo 401)
 * @param {(body:object)=>number} onEvent  normalmente adapter.handleWebhook
 */
function evolutionWebhookRoute(token, onEvent) {
    const expected = String(token || '').trim();
    return (req, res, url) => {
        if (!url.pathname.startsWith('/evolution/')) return false;
        const given = url.pathname.slice('/evolution/'.length);
        if (req.method !== 'POST' || !expected || !sameToken(given, expected)) {
            send(res, 401, { ok: false, error: 'unauthorized' });
            return true;
        }
        let size = 0;
        const chunks = [];
        req.on('data', (c) => { size += c.length; if (size <= MAX_BODY) chunks.push(c); });
        req.on('end', () => {
            if (size > MAX_BODY) return send(res, 413, { ok: false, error: 'too_large' });
            let body;
            try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { return send(res, 400, { ok: false, error: 'bad_json' }); }
            let n = 0;
            try { n = onEvent(body) || 0; } catch (e) { console.error('[evolution-webhook] error:', e.message); }
            send(res, 200, { ok: true, received: n });
        });
        return true;
    };
}

module.exports = { evolutionWebhookRoute, sameToken, MAX_BODY };
