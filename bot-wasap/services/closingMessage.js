'use strict';

/**
 * ¿El mensaje solo cierra la conversación? ("Gracias", "Gracias Bri", "ok listo", "👍", "mil gracias 🙏").
 *
 * 22 dic 2026 (Bri Pilates): mientras un chat espera a una persona, cada mensaje del cliente le mandaba a la dueña
 * "Un cliente quiere hablar con una persona… Dijo: 'Gracias'. Sigue esperando a que lo atiendan". Un "gracias" no pide
 * nada: no se avisa ni se le contesta.
 *
 * En fácil: el "chao, gracias" de la puerta no es volver a tocar el timbre.
 * Técnico: clasificador por palabras (sin IA): todo el mensaje debe ser de cortesía y llevar al menos una palabra de
 * cierre (o ser solo emojis). Si trae cualquier otra cosa ("gracias, ¿y a qué hora?"), no es cierre.
 */

const CIERRE = new Set(['gracias', 'ok', 'okay', 'oki', 'listo', 'perfecto', 'dale', 'vale', 'genial', 'entendido', 'excelente',
    'chevere', 'super', 'acuerdo', 'buenisimo', 'bendiciones', 'graciaaas', 'grax', 'thanks']);
const RELLENO = new Set(['muchas', 'mil', 'muchisimas', 'muy', 'amable', 'bueno', 'de', 'a', 'ti', 'igualmente', 'por', 'todo',
    'claro', 'senora', 'senor', 'bri', 'brigitte', 'y', 'tambien', 'que', 'pena', 'verdad', 'te', 'lo', 'agradezco', 'mucho']);

function normalize(text) {
    return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function isClosingMessage(text) {
    const raw = String(text || '').trim();
    if (!raw || raw.length > 80) return false;
    if (/[?¿]/.test(raw)) return false;
    const words = normalize(raw).replace(/[^a-z0-9ñ\s]/g, ' ').split(/\s+/).filter(Boolean);
    if (!words.length) return /\p{Extended_Pictographic}/u.test(raw); // solo emojis (👍🙏❤️)
    if (!words.some((w) => CIERRE.has(w) || /^gra+cias+$/.test(w))) return false;
    return words.every((w) => CIERRE.has(w) || RELLENO.has(w) || /^gra+cias+$/.test(w));
}

module.exports = { isClosingMessage };
