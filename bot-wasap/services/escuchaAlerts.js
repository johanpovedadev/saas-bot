'use strict';

/**
 * Alertas de la ESCUCHA a Telegram (Jarvis) — dic 2026.
 *
 * En fácil: la escucha del 313 ya ve todos los chats (solo lectura). Ahora, además, le avisa a Johan por Telegram
 * cuando pasa algo que no se puede perder:
 *   1. Palabra clave: alguien escribe MAC, GUÍA… (los llamados de los videos) → aviso inmediato.
 *   1b. Quiere cita: "¿qué día puedo ir?", "quiero agendar", "¿tienen disponibilidad?", "arreglar mi computador"…
 *       → aviso inmediato, porque la IA de Meta no debe prometer citas ni precios por su cuenta.
 *   2. Conversación nueva: alguien escribe después de 12 h sin hablar → aviso (así no se pierde un cliente nuevo
 *      aunque la IA de Meta le conteste y no avise, como pasó con el cliente del computador).
 *   3. Sin respuesta: el último mensaje es del cliente y en 30 min nadie le respondió → aviso.
 * Nunca escribe en WhatsApp: solo manda el aviso a Telegram.
 *
 * Técnico: "watchdog" (perro guardián) en memoria por chat, con enfriamiento para no repetir avisos.
 * Para recordarlo: el perro ladra una vez por visita, no cada segundo.
 *
 * Variables (en el servidor):
 *   ESCUCHA_ALERTAS=1                         prende las alertas (apagado por defecto)
 *   ESCUCHA_TELEGRAM_TOKEN / _CHAT            bot y chat de Telegram (si faltan: HERMES_BOT_TOKEN / HERMES_CHAT_ID)
 *   ESCUCHA_PALABRAS="mac,guia,guía"          palabras clave (sin tildes da igual)
 *   ESCUCHA_SIN_RESPUESTA_MIN=30              minutos para el aviso "sin respuesta" (0 = apagado)
 *   ESCUCHA_NUEVA_HORAS=12                    horas de silencio para contar como conversación nueva (0 = apagado)
 *   ESCUCHA_IGNORAR="57313…,57300…"           números que nunca avisan (los propios, de prueba)
 */

const DEFAULT_WORDS = ['mac', 'guia', 'macbook', 'imac', 'fundador'];
const COOLDOWN_MS = 6 * 60 * 60 * 1000;

// Frases de alguien que quiere una cita, una revisión o un arreglo (sin tildes; se comparan normalizadas).
const CITA_PATTERNS = [
    /\bcitas?\b/, /\bagend(a|ar|o|amos|arme|arle)\b/, /\bturnos?\b/, /\breserv(a|ar|o)\b/,
    /que dia\b/, /a que hora/, /\bdisponibilidad\b/, /\b(puedo|podria|podemos) (ir|pasar|llevar)/,
    /\bme (atienden|reciben)\b/, /\b(arregl|repar)(ar|en|an|o|e|ame|arme)\b/, /\brevision\b/, /\bcotiza/,
    /\bdomicilio\b/, /\bcuando (pueden|puede|podrian)\b/
];

/** true si el texto suena a pedir cita, revisión o arreglo. */
function wantsAppointment(text) {
    const t = normalize(text);
    return CITA_PATTERNS.some((re) => re.test(t));
}

function normalize(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** Palabra clave encontrada (como palabra completa), o null. */
function findKeyword(text, words) {
    const t = normalize(text);
    for (const w of words) {
        const n = normalize(w).trim();
        if (!n) continue;
        const re = new RegExp(`(^|[^a-z0-9])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`);
        if (re.test(t)) return w.trim().toUpperCase();
    }
    return null;
}

function prettyPhone(jid) {
    const d = String(jid || '').split('@')[0];
    return d.startsWith('57') && d.length === 12 ? `+57 ${d.slice(2, 5)} ${d.slice(5, 8)} ${d.slice(8)}` : `+${d}`;
}

function short(text, n = 160) {
    const s = String(text || '').replace(/\s+/g, ' ').trim();
    return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function alertsConfig(env = process.env) {
    const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
    const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));
    return {
        enabled: env.ESCUCHA_ALERTAS === '1',
        token: env.ESCUCHA_TELEGRAM_TOKEN || env.HERMES_BOT_TOKEN || '',
        chatId: env.ESCUCHA_TELEGRAM_CHAT || env.HERMES_CHAT_ID || '',
        words: env.ESCUCHA_PALABRAS ? list(env.ESCUCHA_PALABRAS) : DEFAULT_WORDS,
        noReplyMin: num(env.ESCUCHA_SIN_RESPUESTA_MIN, 30),
        newConvHours: num(env.ESCUCHA_NUEVA_HORAS, 12),
        ignore: new Set(list(env.ESCUCHA_IGNORAR).map((x) => x.replace(/\D/g, ''))),
        label: env.LION_READONLY_BOT_NAME || 'WhatsApp'
    };
}

/**
 * @param {object} cfg   salida de alertsConfig
 * @param {object} deps  { send(text) => Promise<boolean>, now() => ms }
 */
function createEscuchaAlerts(cfg, deps = {}) {
    const now = deps.now || (() => Date.now());
    const send = deps.send;
    const chats = new Map(); // phone -> { lastAt, lastFromMe, lastText, pendingSince, noReplySent, cooldown: {key: ms} }

    function state(phone) {
        if (!chats.has(phone)) chats.set(phone, { lastAt: 0, lastFromMe: true, lastText: '', pendingSince: 0, noReplySent: false, cooldown: {} });
        return chats.get(phone);
    }

    async function fire(st, key, text) {
        const t = now();
        if (st.cooldown[key] && t - st.cooldown[key] < COOLDOWN_MS) return false;
        st.cooldown[key] = t;
        try { return !!(await send(text)); } catch (_) { return false; }
    }

    /** Recibe una acción del escucha ({kind:'message', phone, fromMe, text}). Devuelve los avisos que mandó. */
    async function onMessage(a) {
        if (!cfg.enabled || !send || !a || a.kind !== 'message' || !a.phone) return [];
        const digits = String(a.phone).split('@')[0];
        if (cfg.ignore.has(digits)) return [];
        const st = state(a.phone);
        const t = now();
        const sent = [];
        if (a.fromMe) {
            st.lastAt = t; st.lastFromMe = true; st.pendingSince = 0; st.noReplySent = false;
            return sent;
        }
        const quietMs = cfg.newConvHours > 0 ? cfg.newConvHours * 3600 * 1000 : Infinity;
        const isNew = !st.lastAt || t - st.lastAt >= quietMs;
        const word = findKeyword(a.text, cfg.words);
        const who = prettyPhone(a.phone);
        if (word) {
            if (await fire(st, `kw:${word}`, `🔔 ${cfg.label}: ${who} escribió ${word}\n«${short(a.text)}»\nRespóndele tú: es un llamado de los videos.`)) sent.push('palabra');
        } else if (wantsAppointment(a.text)) {
            if (await fire(st, 'cita', `📅 ${cfg.label}: ${who} quiere cita o revisión\n«${short(a.text)}»\nRespóndele tú con el día y la hora (que la IA no prometa nada).`)) sent.push('cita');
        } else if (isNew && cfg.newConvHours > 0) {
            if (await fire(st, 'nueva', `💬 ${cfg.label}: conversación nueva de ${who}\n«${short(a.text)}»\nRevisa que la IA de Meta no se invente nada.`)) sent.push('nueva');
        }
        st.lastAt = t; st.lastFromMe = false; st.lastText = a.text || '';
        if (!st.pendingSince) { st.pendingSince = t; st.noReplySent = false; }
        return sent;
    }

    /** Revisa los chats que esperan respuesta. Se llama cada minuto. */
    async function sweep() {
        if (!cfg.enabled || !send || !(cfg.noReplyMin > 0)) return [];
        const t = now();
        const out = [];
        for (const [phone, st] of chats) {
            if (st.lastFromMe || !st.pendingSince || st.noReplySent) continue;
            const mins = Math.floor((t - st.pendingSince) / 60000);
            if (mins < cfg.noReplyMin) continue;
            st.noReplySent = true;
            const ok = await fire(st, 'sin-respuesta', `⏰ ${cfg.label}: ${prettyPhone(phone)} lleva ${mins} min sin respuesta\nÚltimo mensaje: «${short(st.lastText)}»`);
            if (ok) out.push(phone);
        }
        return out;
    }

    return { onMessage, sweep, _chats: chats };
}

/** Arranca las alertas con Telegram real. Devuelve null si están apagadas o falta la llave. */
function startEscuchaAlerts(env = process.env, { sendTelegram } = {}) {
    const cfg = alertsConfig(env);
    if (!cfg.enabled) return null;
    if (!cfg.token || !cfg.chatId) {
        console.warn('[escucha-alertas] ESCUCHA_ALERTAS=1 pero falta el token o el chat de Telegram: alertas apagadas');
        return null;
    }
    const tg = sendTelegram || require('./dailyReview').sendTelegram;
    const alerts = createEscuchaAlerts(cfg, { send: (text) => tg(text, { token: cfg.token, chatId: cfg.chatId }) });
    setInterval(() => { alerts.sweep().catch(() => {}); }, 60 * 1000).unref();
    console.log(`[escucha-alertas] avisos a Telegram prendidos (palabras: ${cfg.words.join(', ')}; sin respuesta: ${cfg.noReplyMin} min)`);
    return alerts;
}

module.exports = { createEscuchaAlerts, startEscuchaAlerts, alertsConfig, findKeyword, wantsAppointment, prettyPhone };
