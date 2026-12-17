'use strict';

/**
 * ¿Esta persona ya conocía a Bri antes de que existiera el bot? (15 dic 2026)
 *
 * En vivo: el bot le ofreció la "clase de cortesía" a dos clientas activas de hace meses, porque no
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

/**
 * Lo que dice WhatsApp Web de esa persona: si Bri la tiene GUARDADA en sus contactos y el mensaje más viejo del chat.
 * 16 dic 2026 (en vivo): Una persona guardada en el celular de Bri escribió desde su número (…@c.us) pero su chat está guardado por código
 * interno (@lid), así que `Chat.get(número)` no lo encontraba y el bot la trató como desconocida. Ahora: 1) contacto
 * guardado = la conoce; 2) si no aparece el chat por número, se busca el chat cuyo teléfono es ese número; 3) si solo
 * hay mensajes recientes cargados, se pide una vez el historial anterior.
 */
async function lookup(client, jid) {
    if (!client || !client.pupPage || typeof client.pupPage.evaluate !== 'function') return null;
    return client.pupPage.evaluate(async (id) => {
        try {
            const C = window.require('WAWebCollections');
            const digits = String(id).split('@')[0];
            const phoneOf = (wid) => {
                try {
                    const pn = window.require('WAWebApiContact').getPhoneNumber(wid);
                    return pn ? String(pn.user || String(pn._serialized || '').split('@')[0]) : '';
                } catch (_) { return ''; }
            };
            const isSaved = (c) => !!(c && (c.isMyContact || (c.name && String(c.name).trim())));
            let chat = C.Chat && C.Chat.get(id);
            if (!chat && C.Chat && typeof C.Chat.getModelsArray === 'function') {
                chat = C.Chat.getModelsArray().find((c) => c && c.id && phoneOf(c.id) === digits) || null;
            }
            const contact = (C.Contact && C.Contact.get && C.Contact.get(id)) || (chat && (chat.contact || (C.Contact && C.Contact.get && C.Contact.get(chat.id))));
            const saved = isSaved(contact);
            const tsOf = () => (chat && chat.msgs ? chat.msgs.getModelsArray().map((m) => Number(m.t) || 0).filter(Boolean) : []);
            let ts = tsOf();
            if (!saved && chat && (!ts.length || Math.min(...ts) > Date.now() / 1000 - 3 * 86400)) {
                try {
                    const L = window.require('WAWebChatLoadMessages');
                    try { await L.loadEarlierMsgs({ chat }); } catch (_) { await L.loadEarlierMsgs(chat); }
                    ts = tsOf();
                } catch (_) { /* sin historial extra */ }
            }
            return { saved, oldest: ts.length ? Math.min(...ts) : null };
        } catch (_) { return null; }
    }, jid);
}

/** Compatibilidad: solo el mensaje más viejo. */
async function oldestMessageTs(client, jid) {
    const r = await lookup(client, jid);
    return r ? r.oldest : null;
}

/** true si Bri ya conoce a esta persona (la tiene guardada o hay chat viejo). Ante cualquier duda, false. */
async function isKnownContact(jid, { client = _client, now = Date.now(), days } = {}) {
    if (!jid) return false;
    if (_cache.has(jid)) return _cache.get(jid);
    const d = Number.isFinite(days) ? days : (parseInt(process.env.KNOWN_AFTER_DAYS, 10) || 3);
    let known = false;
    try {
        const r = await lookup(client, jid);
        known = !!(r && (r.saved || (r.oldest && r.oldest * 1000 < now - d * 86400e3)));
    } catch (_) { known = false; }
    if (known) _cache.set(jid, true);
    return known;
}

module.exports = { setClient, isKnownContact, oldestMessageTs, _cache };
