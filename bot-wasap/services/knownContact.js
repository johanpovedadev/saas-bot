'use strict';

/**
 * ¿Esta persona ya conocía a Bri antes de que existiera el bot? (15 dic 2026)
 *
 * En vivo: el bot le ofreció la "clase de cortesía" a Andrea y a Yenifer, clientas activas de hace meses, porque no
 * estaban en su lista. Regla: si el chat tiene mensajes de hace más de KNOWN_AFTER_DAYS días (3 por defecto), la
 * persona NO es nueva: no se le ofrece cortesía y lo que pida de clases lo ve Bri. Se mira la propia conversación de
 * WhatsApp Web (solo lectura) y se guarda la respuesta en memoria por jid.
 *
 * Técnico: detección por historial ("prior relationship"). Para recordarlo: si ya tienes su número guardado y chats
 * viejos con ella, no la saludas como a una desconocida.
 */

let _client = null;
const _cache = new Map();

function setClient(client) { _client = client; }

async function oldestMessageTs(client, jid) {
    if (!client || !client.pupPage || typeof client.pupPage.evaluate !== 'function') return null;
    return client.pupPage.evaluate((id) => {
        try {
            const C = window.require('WAWebCollections');
            const chat = C.Chat.get(id);
            if (!chat || !chat.msgs) return null;
            const ts = chat.msgs.getModelsArray().map((m) => Number(m.t) || 0).filter(Boolean);
            return ts.length ? Math.min(...ts) : null;
        } catch (_) { return null; }
    }, jid);
}

/** true si el chat tiene historia vieja con Bri. Ante cualquier duda (sin página, error), false: se porta como antes. */
async function isKnownContact(jid, { client = _client, now = Date.now(), days } = {}) {
    if (!jid) return false;
    if (_cache.has(jid)) return _cache.get(jid);
    const d = Number.isFinite(days) ? days : (parseInt(process.env.KNOWN_AFTER_DAYS, 10) || 3);
    let known = false;
    try {
        const oldest = await oldestMessageTs(client, jid);
        known = !!(oldest && oldest * 1000 < now - d * 86400e3);
    } catch (_) { known = false; }
    if (known) _cache.set(jid, true);
    return known;
}

module.exports = { setClient, isKnownContact, _cache };
