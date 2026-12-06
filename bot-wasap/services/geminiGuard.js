'use strict';

/**
 * Guarda de uso de Gemini (3 oct 2026): las pruebas se "tragaron" la cuota de
 * ~40.000 llamadas que Johan tenía para probar el bot de Mundo Helados.
 * Causas: la suite de tests y los scripts de prueba llamaban a Gemini DE
 * VERDAD (el .env cargaba la clave real), y cuando la cuota diaria se agota,
 * el bot seguía insistiendo en cada mensaje de cada cliente.
 *
 * Esta guarda hace tres cosas, en UN solo lugar:
 *  1) Interruptor: con LION_DISABLE_AI=1 (lo pone scripts/run-tests.js) NINGUNA
 *     llamada sale a la red - ni gasta cuota ni depende de internet.
 *  2) Cortacircuitos: si Gemini responde "cuota diaria agotada", se deja de
 *     llamar por un rato y el bot sigue con sus respuestas deterministas
 *     (carrito, precios, menú) en vez de fallar una y otra vez.
 *  3) Contador: cuántas llamadas hizo hoy este negocio (logs/ai-usage-*.json),
 *     con aviso al pasar el umbral AI_DAILY_WARN, para enterarse antes de que
 *     se acabe la cuota.
 *  4) REGLA: las pruebas simulan la IA, siempre. Todo proceso cuyo script
 *     principal sea un test (test_*.js, *.test.js) o corra con NODE_ENV=test
 *     queda bloqueado, tenga la clave que tenga. Gastar tokens reales en una
 *     prueba es una decisión de Johan: exige ALLOW_REAL_AI=1 explícito.
 *  6) Costo (dic 2026): suma los tokens de cada respuesta y su costo estimado en US$ (logs/ai-usage-*.json y el
 *     historial de 31 días), para el parte diario de Jarvis.
 *  5) Tope diario duro (AI_DAILY_MAX, 5000 por defecto): si algo entra en bucle
 *     -una prueba, un reintento infinito- se corta solo en vez de gastar el
 *     saldo entero (el 30 sept 2026 una sola corrida gastó ~7.500 llamadas).
 *
 * El freno vive en el SDK (installSdkGuard), no en cada servicio: así cubre
 * también a los negocios que llaman a Gemini sin pasar por heladeriaAi.
 */

const fs = require('fs');
const path = require('path');
const { logger } = require('../utils/logger');

const QUOTA_BLOCK_MS = 30 * 60 * 1000;   // tras "cuota diaria agotada", se vuelve a probar a los 30 min
const DAILY_WARN = parseInt(process.env.AI_DAILY_WARN || '30000', 10);

const DAILY_MAX = parseInt(process.env.AI_DAILY_MAX || '5000', 10);

let sdkGuardInstalled = false;
let blockedUntil = 0;
let blockReason = '';
let counted = { day: '', calls: 0, errors: 0, warned: false, tokensIn: 0, tokensOut: 0, costUsd: 0 };
let lastPersist = 0;
let ownerAlert = { pending: '', day: '' };

function today() {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
}

/**
 * Precio aproximado por millón de tokens (US$), de la página de precios de Gemini (dic 2026). Sirve para el parte diario
 * de Jarvis ("ayer la heladería gastó US$0,40"): es un estimado, la factura real la manda Google.
 * Modelo desconocido -> el precio más alto de la tabla, para no quedarse corto.
 */
const PRICES = [
    [/flash-lite/, { in: 0.25, out: 1.5 }],
    [/2\.5-flash/, { in: 0.30, out: 2.5 }],
    [/flash/, { in: 0.75, out: 3.75 }]
];
const PRICE_UNKNOWN = { in: 0.75, out: 3.75 };

function priceFor(model) {
    const m = String(model || '');
    const hit = PRICES.find(([re]) => re.test(m));
    return hit ? hit[1] : PRICE_UNKNOWN;
}

/** Suma los tokens de una respuesta (usageMetadata del SDK) y su costo estimado. */
function noteUsage(model, usage) {
    if (!usage) return;
    const tin = Number(usage.promptTokenCount) || 0;
    const tout = (Number(usage.candidatesTokenCount) || 0) + (Number(usage.thoughtsTokenCount) || 0);
    const p = priceFor(model);
    rollDay();
    counted.tokensIn = (counted.tokensIn || 0) + tin;
    counted.tokensOut = (counted.tokensOut || 0) + tout;
    counted.costUsd = Math.round(((counted.costUsd || 0) + (tin * p.in + tout * p.out) / 1e6) * 1e6) / 1e6;
    persist();
}

function historyFile() {
    return path.join(__dirname, '..', 'logs', `ai-usage-historial-${process.env.BUSINESS_KEY || 'default'}.json`);
}

/** Al cambiar de día, el día que terminó pasa al historial (últimos 31 días) para el parte de la mañana. */
function rollDay() {
    const d = today();
    if (counted.day === d) return;
    if (counted.day && !isTestProcess() && !isDisabledByEnv()) {
        try {
            let hist = [];
            try { hist = JSON.parse(fs.readFileSync(historyFile(), 'utf8')); } catch (_) { hist = []; }
            hist = hist.filter((x) => x.day !== counted.day).concat([{ day: counted.day, calls: counted.calls, errors: counted.errors, tokensIn: counted.tokensIn || 0, tokensOut: counted.tokensOut || 0, costUsd: counted.costUsd || 0 }]).slice(-31);
            fs.writeFileSync(historyFile(), JSON.stringify(hist));
        } catch (_) { /* best-effort */ }
    }
    counted = { day: d, calls: 0, errors: 0, warned: false, tokensIn: 0, tokensOut: 0, costUsd: 0 };
}

function usageFile() {
    return path.join(__dirname, '..', 'logs', `ai-usage-${process.env.BUSINESS_KEY || 'default'}.json`);
}

function isDisabledByEnv() {
    return process.env.LION_DISABLE_AI === '1';
}

/** ¿Este proceso es una prueba? Por el script principal o por NODE_ENV, no por una bandera que se pueda olvidar. */
function isTestProcess() {
    const main = (require.main && require.main.filename) || '';
    return process.env.NODE_ENV === 'test' || /(^|[\\/])test_[^\\/]*\.js$|\.test\.js$|[\\/]tests_sim[\\/]/.test(main);
}

function realAiAllowedInTests() {
    return process.env.ALLOW_REAL_AI === '1';
}

/**
 * LION_AI_STUBBED=1: la prueba sustituye la IA por simulacros y necesita que los servicios la traten como disponible
 * (para ejercitar la ruta "con IA"). NO levanta el freno del SDK: si un simulacro se queda corto y algo llega a Gemini,
 * la llamada sigue bloqueada.
 */
function aiStubbedInTest() {
    return process.env.LION_AI_STUBBED === '1';
}

/**
 * Motivo por el que NO se debe llamar a Gemini ahora, o '' si se puede.
 * @param {boolean} [atSdk] true en la puerta del SDK, la única que sale a la red.
 */
function blockReasonNow(atSdk = false) {
    if (isDisabledByEnv()) return 'IA desactivada por LION_DISABLE_AI';
    if (isTestProcess() && !realAiAllowedInTests() && (atSdk || !aiStubbedInTest())) return 'las pruebas simulan la IA (ALLOW_REAL_AI=1 la habilita a propósito)';
    if (Date.now() < blockedUntil) return blockReason;
    if (counted.day === today() && counted.calls >= DAILY_MAX) return `tope diario de ${DAILY_MAX} llamadas (AI_DAILY_MAX)`;
    return '';
}

/** true si NO se debe llamar a Gemini ahora (pruebas, cuota agotada o tope diario). */
function isBlocked() {
    return blockReasonNow() !== '';
}

function status() {
    return { disabledByEnv: isDisabledByEnv(), blockedUntil, blockReason, dailyMax: DAILY_MAX, ...counted };
}

function persist() {
    if (isDisabledByEnv() || isTestProcess()) return; // las pruebas no ensucian el conteo real
    const now = Date.now();
    if (now - lastPersist < 30000) return; // como mucho cada 30 s
    lastPersist = now;
    try { fs.writeFileSync(usageFile(), JSON.stringify(counted)); } catch (_) { /* best-effort */ }
}

/** Se llama justo antes de cada llamada a la red. */
function noteCall() {
    if (sdkGuardInstalled) return; // el SDK ya cuenta cada llamada (installSdkGuard)
    countCall();
}

function countCall() {
    rollDay();
    counted.calls++;
    if (!counted.warned && counted.calls >= DAILY_WARN) {
        counted.warned = true;
        logger.warn(`geminiGuard: ${counted.calls} llamadas a Gemini hoy en "${process.env.BUSINESS_KEY || 'default'}" (umbral ${DAILY_WARN}). Revisa el consumo antes de que se agote la cuota.`);
    }
    persist();
}

function isDailyQuotaError(e) {
    const m = String((e && e.message) || '');
    return /GenerateRequestsPerDay|DailyPerProjectPerModel|quotaId.*Daily|exceeded your current quota|RESOURCE_EXHAUSTED/i.test(m);
}

/**
 * "Sin saldo" (29 nov 2026): Gemini responde 402 Payment Required cuando la cuenta de pago se queda sin crédito. Antes
 * esto no se reconocía: el bot llamaba en cada mensaje, fallaba callado y atendía con el formulario viejo (el que
 * pregunta "¿cuántas unidades?" y vuelve a saludar) sin que nadie se enterara.
 */
function isBillingError(e) {
    const m = String((e && e.message) || '');
    return /\b402\b|Payment Required|billing|prepay|insufficient (funds|balance|credit)|credits? (are )?(exhausted|depleted)|out of credits/i.test(m);
}

const OWNER_ALERT_TEXT = {
    saldo: '⚠️ La IA del bot se quedó sin saldo (Gemini respondió "pago requerido"). Mientras se recarga, el bot atiende con el menú antiguo por pasos y puede preguntar cosas de más. Recarga el saldo de Gemini para que vuelva el agente.',
    cuota: '⚠️ La IA del bot llegó a su límite diario de Gemini. Mientras tanto el bot atiende con el menú antiguo por pasos; vuelve a probar con la IA en 30 minutos.'
};

/** Deja listo UN aviso al dueño por día (lo entrega quien tenga el WhatsApp a mano: takeOwnerAlert). */
function queueOwnerAlert(kind) {
    const d = today();
    if (ownerAlert.day === d) return;
    ownerAlert = { pending: OWNER_ALERT_TEXT[kind], day: d };
}

/** El aviso pendiente para el dueño, o '' si no hay. Lo entrega una sola vez. */
function takeOwnerAlert() {
    const t = ownerAlert.pending;
    ownerAlert.pending = '';
    return t;
}

/** Se llama cuando una llamada a Gemini falló. Abre el cortacircuitos si la cuota diaria se agotó o no hay saldo. */
function noteError(e) {
    counted.errors++;
    const billing = isBillingError(e);
    if (!billing && !isDailyQuotaError(e)) return;
    if (Date.now() >= blockedUntil) {
        blockedUntil = Date.now() + QUOTA_BLOCK_MS;
        blockReason = billing ? 'sin saldo en Gemini (402)' : 'cuota diaria agotada';
        logger.error(`geminiGuard: ${blockReason} - se pausan las llamadas ${QUOTA_BLOCK_MS / 60000} min; el bot sigue con respuestas deterministas.`);
    }
    queueOwnerAlert(billing ? 'saldo' : 'cuota');
}

/**
 * Envuelve GenerativeModel.generateContent{,Stream} del SDK: es el ÚNICO camino a Gemini, así que si está bloqueado
 * no sale ninguna petición (ni gasta, ni depende de internet) y si no, la llamada queda contada. Idempotente.
 */
function installSdkGuard() {
    if (sdkGuardInstalled) return;
    let GenerativeModel;
    try { ({ GenerativeModel } = require('@google/generative-ai')); } catch (_) { return; }
    for (const method of ['generateContent', 'generateContentStream']) {
        const original = GenerativeModel.prototype[method];
        if (typeof original !== 'function') continue;
        GenerativeModel.prototype[method] = function guarded(...args) {
            const why = blockReasonNow(true);
            if (why) return Promise.reject(new Error(`GEMINI_BLOQUEADO: ${why}`));
            countCall();
            const result = original.apply(this, args);
            const model = this.model;
            if (method === 'generateContent' && result && typeof result.then === 'function') {
                result.then((r) => { try { noteUsage(model, r && r.response && r.response.usageMetadata); } catch (_) { /* nunca rompe la respuesta */ } }, () => {});
            }
            return result;
        };
    }
    sdkGuardInstalled = true;
}

/** Retoma el contador del día tras un reinicio (PM2 reinicia seguido): el tope diario no se "reinicia" con el proceso. */
function loadTodayCount() {
    if (isTestProcess()) return;
    try {
        const saved = JSON.parse(fs.readFileSync(usageFile(), 'utf8'));
        if (saved && saved.day === today()) counted = { ...counted, ...saved };
    } catch (_) { /* primer arranque del día */ }
}

/** Solo para pruebas. */
function _reset() { blockedUntil = 0; blockReason = ''; counted = { day: '', calls: 0, errors: 0, warned: false, tokensIn: 0, tokensOut: 0, costUsd: 0 }; ownerAlert = { pending: '', day: '' }; }

loadTodayCount();
installSdkGuard();

module.exports = { noteUsage, priceFor, isBlocked, blockReasonNow, isTestProcess, noteCall, noteError, status, isDailyQuotaError, isBillingError, takeOwnerAlert, installSdkGuard, _reset };
