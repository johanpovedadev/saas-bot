'use strict';

/**
 * Traductor de los avisos (webhooks) de Evolution API al idioma del escucha (dic 2026).
 *
 * En fácil: cada vez que entra o sale un mensaje del WhatsApp vinculado, Evolution le "toca la puerta" al escucha con
 * un paquete JSON. Aquí se saca de ese paquete lo mismo que antes daba whatsapp-web.js: de qué número, si lo mandé
 * yo, qué decía y su id. Los estados, los grupos y los canales se ignoran (el CRM es de chats de personas).
 *
 * Técnico: eventos `messages.upsert` (mensaje nuevo) y `messages.update` (entregado / leído). Cuando WhatsApp esconde
 * el número detrás de un identificador oculto (`@lid`), Evolution trae el número real en `remoteJidAlt` / `senderPn`.
 * Para recordarlo: "lid" = "lado oculto"; el número de verdad viene en el "alt".
 */

const MEDIA_LABELS = {
    imageMessage: '📷 Imagen',
    videoMessage: '🎥 Video',
    audioMessage: '🎤 Nota de voz',
    stickerMessage: '😀 Sticker',
    documentMessage: '📄 Documento',
    documentWithCaptionMessage: '📄 Documento',
    locationMessage: '📍 Ubicación',
    liveLocationMessage: '📍 Ubicación en vivo',
    contactMessage: '👤 Contacto compartido',
    contactsArrayMessage: '👤 Contactos compartidos',
    reactionMessage: null, // una reacción no es un mensaje del chat
    protocolMessage: null // borrados, ediciones, etc.
};

const ACK = { ERROR: 'ERROR', PENDING: 'PENDING', SERVER_ACK: 'SERVER_ACK', DELIVERY_ACK: 'DELIVERY_ACK', READ: 'READ', PLAYED: 'PLAYED' };

/** Número de la persona en el formato que ya usa el CRM ("57313…@c.us"). null si no es un chat de persona. */
function personPhone(key = {}) {
    const candidates = [key.remoteJid, key.remoteJidAlt, key.senderPn];
    if (/@(g\.us|broadcast|newsletter)$/.test(String(key.remoteJid || ''))) return null;
    for (const c of candidates) {
        const s = String(c || '');
        if (/@s\.whatsapp\.net$|@c\.us$/.test(s)) {
            const d = s.split('@')[0].split(':')[0].replace(/\D/g, '');
            if (/^\d{10,15}$/.test(d)) return `${d}@c.us`;
        }
    }
    return null;
}

/** Texto del mensaje (o etiqueta si es foto, audio…). null = no va al historial. */
function messageText(message = {}, messageType) {
    const m = message || {};
    if (m.conversation) return m.conversation;
    if (m.extendedTextMessage && m.extendedTextMessage.text) return m.extendedTextMessage.text;
    const type = messageType || Object.keys(m).find((k) => k !== 'messageContextInfo');
    if (!type) return null;
    const inner = m[type] || {};
    const label = Object.prototype.hasOwnProperty.call(MEDIA_LABELS, type) ? MEDIA_LABELS[type] : `[mensaje sin texto: ${type}]`;
    if (label === null) return null;
    return inner.caption ? `${label}: ${inner.caption}` : label;
}

/**
 * Paquete de Evolution -> lista de acciones para el escucha:
 *   { kind: 'message', phone, fromMe, text, id }   |   { kind: 'ack', phone, id, status }
 */
function mapEvolutionEvent(body) {
    if (!body || typeof body !== 'object') return [];
    const event = String(body.event || '').toLowerCase().replace(/_/g, '.');
    const items = Array.isArray(body.data) ? body.data : [body.data];
    const out = [];
    for (const d of items) {
        if (!d) continue;
        if (event === 'messages.upsert') {
            const phone = personPhone(d.key);
            if (!phone) continue;
            const text = messageText(d.message, d.messageType);
            if (!text) continue;
            out.push({ kind: 'message', phone, fromMe: !!(d.key && d.key.fromMe), text, id: d.key && d.key.id });
        } else if (event === 'messages.update') {
            const phone = personPhone({ remoteJid: d.remoteJid, remoteJidAlt: d.remoteJidAlt });
            const status = ACK[String(d.status || '').toUpperCase()];
            const id = d.keyId || (d.key && d.key.id);
            if (phone && status && id && d.fromMe !== false) out.push({ kind: 'ack', phone, id, status });
        }
    }
    return out;
}

module.exports = { mapEvolutionEvent, personPhone, messageText };
