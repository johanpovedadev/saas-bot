'use strict';

/**
 * Novedades para Bri, una sola vez (Johan, 22 dic 2026: "apenas esté construido le avisas a Bri desde la gente que ya
 * está manejando"). Cuando el bot arranca, si hay una novedad que Bri todavía no recibió, se la manda por WhatsApp a sus
 * números (los mismos del informe de la noche) y deja la marca en pilates_events para no repetirla nunca.
 *
 * En fácil: es la nota en la puerta de la nevera; se pega una vez y no se vuelve a pegar.
 * Técnico: mensaje de un solo envío (idempotente por id, marca 'novedad_enviada' en la base), con espera corta tras
 * conectar para no salir en ráfaga con los demás avisos.
 */

const { logger } = require('../utils/logger');

// Texto aprobado por Johan el 22 dic 2026 (en WhatsApp la negrita va con un asterisco).
const NEWS = [{
    id: 'novedades_2026_12_22',
    text: [
        'Hola Bri 😊 Te cuento lo nuevo de tu asistente:',
        '1. *Horario:* de lunes a viernes a las 5, 6, 7, 8 y 9 a. m. y a las 5 y 6 p. m.; los sábados a las 7, 8 y 9 a. m. y a las 5 y 6 p. m. Máximo 6 por clase.',
        '2. *Si piden una hora que no está:* le muestro a la clienta los horarios que hay. Si insiste, te pregunto a ti si se la abres.',
        '3. *Festivos:* anoto a las interesadas y te digo cuántas van, por ejemplo "3 de 6". Si decides abrir, escríbeme "el 25 sí abro" y les aviso.',
        '4. *Clases que pones a mano en tu calendario:* ponle el nombre de la clienta al evento, por ejemplo "Pilates Martha", y yo le mando su confirmación y su enlace.',
        '5. *Mover una clase:* escríbeme "pásale a Martha la clase del martes para las 8 a. m." y yo me encargo.'
    ].join('\n')
}];

function alreadySent(store, id) {
    try { return (store.getEventsSince(0) || []).some((e) => e.type === 'novedad_enviada' && e.detail === id); } catch (_) { return true; }
}

/** Manda las novedades pendientes. `send(text)` le escribe a Bri. Devuelve los ids enviados. */
async function sendPendingNews(send, { store = require('./pilatesStore'), news = NEWS } = {}) {
    const sent = [];
    for (const n of news) {
        if (alreadySent(store, n.id)) continue;
        // Primero la marca: aunque algo falle a medias, Bri nunca la recibe dos veces.
        store.recordEvent('novedad_enviada', { detail: n.id });
        try {
            await send(n.text);
            sent.push(n.id);
            logger.info(`pilatesOwnerNews: novedad ${n.id} enviada a Bri`);
        } catch (e) {
            logger.error(`pilatesOwnerNews: no se pudo enviar ${n.id}: ${e.message}`);
        }
    }
    return sent;
}

function startOwnerNews(send, delayMs = 2 * 60 * 1000) {
    if (process.env.PILATES_OWNER_NEWS === '0' || process.env.NODE_ENV === 'test') return;
    setTimeout(() => sendPendingNews(send).catch((e) => logger.error(`pilatesOwnerNews: ${e.message}`)), delayMs);
}

module.exports = { sendPendingNews, startOwnerNews, NEWS };
