'use strict';

/**
 * ¿Por dónde habla este bot con WhatsApp? (Johan, 20 dic 2026)
 *
 * En fácil: cada negocio dice en su .env.<negocio> qué "motor" usa.
 *   - Sin decir nada (o cualquier otra cosa): whatsapp-web.js con Chrome, como siempre. Así quedan Bri y Mundo Helados.
 *   - WA_TRANSPORT=evolution: Evolution API, sin Chrome (unos 600-700 MB menos por bot).
 *
 * Técnico: "transport" = la capa que lleva y trae los mensajes; el flujo del negocio (handler.js) no cambia, solo
 * cambia el objeto `sock` que recibe. Para recordarlo: "el motor cambia, el conductor es el mismo".
 */

const TRANSPORTS = Object.freeze({ WWEBJS: 'wwebjs', EVOLUTION: 'evolution' });

function chooseTransport(env = process.env) {
    const raw = String(env.WA_TRANSPORT || '').trim().toLowerCase();
    return raw === TRANSPORTS.EVOLUTION ? TRANSPORTS.EVOLUTION : TRANSPORTS.WWEBJS;
}

module.exports = { chooseTransport, TRANSPORTS };
