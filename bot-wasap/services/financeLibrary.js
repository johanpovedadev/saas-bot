'use strict';

/**
 * Biblioteca de Leo: fichas cortas para aprender de plata (idea tomada de Kebo, Johan 23 dic 2026).
 *
 * En fácil: Leo tiene un estante con fichas escritas a mano (fondo de emergencia, CDT, salir de deudas...). Cuando
 * alguien pregunta "¿qué es un CDT?", Leo busca la ficha que responde y la manda tal cual. La IA, si la persona la
 * tiene, solo escoge cuál ficha; nunca inventa el texto. Sin IA (plan Gratis) se busca por palabras.
 *
 * Técnico: es la primera versión de RAG (Retrieval-Augmented Generation: "buscar primero, responder con lo que se
 * encontró"). Kebo (kebo-ai/kebo, Apache 2.0, apps/api/src/services/ai.service.ts) busca con embeddings en Postgres
 * (pgvector) y deja que la IA redacte citando. Aquí la búsqueda es por palabras clave y la respuesta es la ficha
 * misma: no gasta tokens, no se inventa cifras y sirve sin IA. Si un día hay muchas fichas, se cambia `search()` por
 * embeddings sin tocar lo demás.
 *
 * Las fichas son archivos Markdown en `config/leo-biblioteca/` (ver el README de esa carpeta):
 *   # Título
 *   palabras: palabra1, palabra2, ...
 *   (línea en blanco)
 *   El texto de la ficha.
 * El nombre del archivo (sin .md) es el id. Johan agrega las suyas copiando una.
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_DIR = path.join(__dirname, '..', 'config', 'leo-biblioteca');
const MIN_SCORE = 2;
const STOP = new Set(['que', 'es', 'un', 'una', 'el', 'la', 'los', 'las', 'de', 'del', 'como', 'para', 'por', 'con', 'mi', 'mis',
    'me', 'yo', 'se', 'lo', 'al', 'en', 'y', 'o', 'a', 'sobre', 'cual', 'cuanto', 'hago', 'puedo', 'leo', 'tengo', 'hay']);

function normalize(text) {
    return String(text || '')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9 ]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function words(text) {
    return normalize(text).split(' ').filter((w) => w.length > 1 && !STOP.has(w));
}

/** Lee una ficha: título (# ...), palabras (palabras: a, b) y el cuerpo. null si no tiene título o cuerpo. */
function parseCard(id, raw) {
    const lines = String(raw || '').replace(/\r/g, '').split('\n');
    const titleLine = lines.find((l) => /^#\s+/.test(l));
    if (!titleLine) return null;
    const title = titleLine.replace(/^#\s+/, '').trim();
    const kwLine = lines.find((l) => /^palabras\s*:/i.test(l)) || '';
    const keywords = kwLine.replace(/^palabras\s*:/i, '').split(',').map((k) => normalize(k)).filter(Boolean);
    const body = lines.filter((l) => l !== titleLine && l !== kwLine).join('\n').trim();
    if (!body) return null;
    return { id, title, keywords, body };
}

let cache = null;
let cacheDir = null;

/** Todas las fichas, ordenadas por id. `dir` es para las pruebas. */
function loadCards(dir = DEFAULT_DIR) {
    if (cache && cacheDir === dir) return cache;
    let files = [];
    try {
        files = fs.readdirSync(dir).filter((f) => f.endsWith('.md') && f.toLowerCase() !== 'readme.md').sort();
    } catch (e) {
        files = [];
    }
    cache = files
        .map((f) => parseCard(f.replace(/\.md$/, ''), fs.readFileSync(path.join(dir, f), 'utf8')))
        .filter(Boolean);
    cacheDir = dir;
    return cache;
}

function _reset() {
    cache = null;
    cacheDir = null;
}

function topicIds(dir) {
    return loadCards(dir).map((c) => c.id);
}

/** "fondo-emergencia = Fondo de emergencia; cdt = Qué es un CDT; ..." para que la IA sepa qué trae cada id. */
function topicMenu(dir) {
    return loadCards(dir).map((c) => `${c.id} = ${c.title}`).join('; ');
}

function getCard(id, dir) {
    return loadCards(dir).find((c) => c.id === id) || null;
}

/**
 * La ficha que mejor responde una pregunta, o null. Cuenta: una palabra clave completa en la pregunta (3 puntos
 * si tiene varias palabras, como "fondo de emergencia"; 2 si es una), y cada palabra de la pregunta que esté en
 * el título (1). Con menos de MIN_SCORE no se responde con ficha: mejor no contestar que contestar otra cosa.
 */
function search(query, dir) {
    const q = ` ${normalize(query)} `;
    const qWords = new Set(words(query));
    if (!qWords.size) return null;
    let best = null;
    for (const card of loadCards(dir)) {
        let score = 0;
        for (const kw of card.keywords) {
            // + largo/1000: en un empate gana la palabra más específica ("apartamento" sobre "ahorro").
            if (kw && q.includes(` ${kw} `)) score += (kw.includes(' ') ? 3 : 2) + kw.length / 1000;
        }
        for (const w of words(card.title)) if (qWords.has(w)) score += 1;
        if (score >= MIN_SCORE && (!best || score > best.score)) best = { card, score };
    }
    return best ? best.card : null;
}

const LIST_COMMAND = /^(aprender|aprende|aprende con leo|biblioteca|biblioteca de leo|fichas|lecciones|clases|ensename|tips|tips de plata|consejos)$/;
// Pedido explícito de aprender: si no hay ficha, se dice y se muestran las que hay.
const TOPIC_COMMAND = /^(?:aprender|aprende|ensename|ensenar|leccion|ficha)\s+(?:sobre|de|del|a|acerca de)?\s*(.+)$/;
// "explicame el CDT": solo si hay ficha; si no, sigue su camino (puede ser "explicame el resumen").
const EXPLAIN = /^(?:explicame|explica|cuentame|hablame)\s+(?:sobre|de|del|acerca de)?\s*(.+)$/;
const QUESTION = /^(?:que es|que son|como (?:hago|puedo|empiezo|salgo|ahorro|ahorrar|invierto|armo|hacer)|cual es|para que sirve|vale la pena|es bueno|me conviene)\b/;

/**
 * Lo que pide el mensaje, sin IA:
 *  - { action: 'list' }               → "aprender", "biblioteca", "enséñame"
 *  - { action: 'card', card }         → "enséñame de deudas", "¿qué es un CDT?" (con una ficha que lo responda)
 *  - { action: 'not_found', query }   → "enséñame de bitcoin" (lo pidió explícito, pero no hay ficha)
 *  - null                             → no es para la biblioteca (una pregunta sin ficha sigue su camino normal)
 */
function parseCommand(text, dir) {
    const t = normalize(text);
    if (!t) return null;
    if (LIST_COMMAND.test(t)) return { action: 'list' };
    const topic = t.match(TOPIC_COMMAND);
    if (topic) {
        const card = getCard(topic[1].replace(/\s+/g, '-'), dir) || search(topic[1], dir);
        return card ? { action: 'card', card } : { action: 'not_found', query: topic[1] };
    }
    const explain = t.match(EXPLAIN);
    if (explain) {
        const card = search(explain[1], dir);
        return card ? { action: 'card', card } : null;
    }
    if (QUESTION.test(t)) {
        const card = search(t, dir);
        return card ? { action: 'card', card } : null;
    }
    return null;
}

function formatCard(card) {
    return `📚 *${card.title}*\n\n${card.body}\n\n_¿Otro tema? Escribí *aprender* y te muestro las fichas._`;
}

function formatList(dir) {
    const cards = loadCards(dir);
    if (!cards.length) return '📚 Todavía no tengo fichas para aprender. ¡Pronto llegan!';
    return '📚 *Aprendé con Leo*\n\nEscribí _enseñame de_ y el tema:\n' +
        cards.map((c) => `• ${c.title}`).join('\n');
}

function formatNotFound(query, dir) {
    return `🦁 Todavía no tengo una ficha sobre "${query}". Estas son las que tengo:\n\n` +
        loadCards(dir).map((c) => `• ${c.title}`).join('\n');
}

module.exports = {
    loadCards, parseCard, topicIds, topicMenu, getCard, search, parseCommand, formatCard, formatList, formatNotFound,
    normalize, _reset, DEFAULT_DIR,
};
