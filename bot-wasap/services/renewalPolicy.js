'use strict';

/**
 * CÓMO RENUEVA LA DUEÑA (genérico, para cualquier bot de citas con paquetes). 20 dic 2026, Johan: "que le llegue
 * mensaje a ella… enséñame cómo hacemos para el tema del cobro… para que le enseñe directamente al bot… toda esta
 * información la podemos utilizar para el siguiente bot".
 *
 * En fácil: la primera vez que a una clienta se le acaba el paquete, el bot le pregunta a la dueña cómo renueva (valor,
 * cómo pagan, si pagan antes de la próxima clase y qué le dice a la clienta). Lo que ella conteste queda guardado aquí,
 * con sus propias palabras, y desde ahí el bot se lo dice a cada clienta que renueva. El bot nunca confirma un pago:
 * la dueña revisa el comprobante y renueva desde su chat.
 * Técnico: conocimiento enseñado por la dueña (owner-taught policy), guardado por negocio.
 *
 * Archivo: data/renovacion.json -> { negocio: { texto, at, by, preguntado } }. RENEWAL_STORE_PATH lo cambia; en las
 * pruebas, sin esa variable, solo memoria (nunca el archivo del bot real).
 */

const fs = require('fs');
const path = require('path');

const memory = {};

function isTestProcess() {
    const main = (require.main && require.main.filename) || '';
    return process.env.NODE_ENV === 'test' || /(^|[\\/])(test_[^\\/]*|[^\\/]*\.test)\.js$/.test(main) || /tests_sim/.test(main);
}

function storePath() {
    if (process.env.RENEWAL_STORE_PATH) return process.env.RENEWAL_STORE_PATH;
    if (isTestProcess()) return null;
    return path.join(__dirname, '..', 'data', 'renovacion.json');
}

const biz = () => process.env.BUSINESS_KEY || 'default';

function readAll(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (_) { return {}; }
}

function get() {
    const file = storePath();
    if (!file) return memory[biz()] || {};
    return readAll(file)[biz()] || {};
}

function update(patch) {
    const file = storePath();
    const next = { ...get(), ...patch };
    if (!file) { memory[biz()] = next; return next; }
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const shared = require('../utils/sharedJsonFile');
        shared.withFileLock(file, () => {
            const all = readAll(file);
            all[biz()] = { ...(all[biz()] || {}), ...patch };
            shared.writeJsonAtomic(file, all);
        });
    } catch (_) { memory[biz()] = next; }
    return next;
}

/** Lo que la dueña enseñó (sus palabras para la clienta), o '' si todavía no lo ha enseñado. */
function text() { return String(get().texto || '').trim(); }

/** Guarda cómo renueva, con sus palabras. */
function teach(texto, by = null) {
    const t = String(texto || '').trim().slice(0, 800);
    if (!t) return false;
    update({ texto: t, at: Date.now(), by, preguntado: null });
    return true;
}

/** Se le preguntó a la dueña (para no preguntarle en cada clienta y para que su asistente entienda su respuesta). */
function markAsked(at = Date.now()) { update({ preguntado: at }); }
function wasAsked() { return !!get().preguntado; }

/** Las preguntas que se le hacen a la dueña para que enseñe la renovación. */
const TEACH_QUESTIONS = [
    '¿Cuánto vale renovar (y si hay otros planes)?',
    '¿Cómo te pagan (a dónde)?',
    '¿Se paga antes de la próxima clase?',
    '¿Qué quieres que le diga a la clienta?'
];

function teachPrompt() {
    return `Para que yo se lo diga solita a la próxima, cuéntame aquí cómo renuevas:\n${TEACH_QUESTIONS.map((q) => `• ${q}`).join('\n')}`;
}

function _reset() { for (const k of Object.keys(memory)) delete memory[k]; }

module.exports = { text, teach, markAsked, wasAsked, teachPrompt, TEACH_QUESTIONS, _reset };
