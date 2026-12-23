'use strict';

/**
 * Alertas de la ESCUCHA a Telegram (Jarvis) — dic 2026.
 *
 * En fácil: la escucha del 313 ya ve todos los chats (solo lectura). Ahora, además, le avisa a Johan por Telegram
 * cuando pasa algo que no se puede perder:
 *   1. Palabra clave: alguien escribe MAC, GUÍA… (los llamados de los videos) → aviso inmediato.
 *   2. Sin respuesta: el último mensaje es del cliente y en 15 min nadie le respondió → UN aviso, que dice si quiere cita
 *      ("¿qué día puedo ir?", "quiero agendar"…) o si es una conversación nueva (12 h sin hablar).
 * Nunca escribe en WhatsApp: solo manda el aviso a Telegram.
 *
 * 21 dic 2026 (Johan): "me dice no lo ha respondido, pero me está llegando apenas envían el mensaje ... después de 15
 * minutos ... y si son la respuesta rápida, esos no, que no me informe porque no vale la pena". Antes, "quiere cita" y
 * "conversación nueva" avisaban al instante: cuando el 313 le escribía a un negocio y el contestador del negocio
 * respondía en segundos ("¡Bienvenida! ¿deseas agendar cita?"), llegaba un aviso sin sentido. Ahora:
 *   - Esos dos avisos esperan los 15 min y salen solo si nadie ha respondido.
 *   - Antes de avisar, la IA lee la conversación y decide si lo que llegó lo escribió una persona o fue un mensaje
 *     automático (bienvenida, ausencia, respuesta rápida). Si fue automático, no avisa. Sin IA, el detector de
 *     contestadores (lion-autoreply-detector.js, que ante la duda dice "persona") decide, y el aviso lo dice.
 *   - Lo que envías tú (o tu IA de Meta, o tus respuestas rápidas) nunca avisa: cuenta como respuesta.
 *
 * Técnico: "watchdog" (perro guardián) en memoria por chat, con enfriamiento para no repetir avisos, y un clasificador con
 * IA (LLM-as-a-judge) antes de ladrar. Para recordarlo: el perro ladra una vez por visita, no cada segundo, y no le
 * ladra al contestador.
 *
 * Variables (en el servidor):
 *   ESCUCHA_ALERTAS=1                         prende las alertas (apagado por defecto)
 *   ESCUCHA_TELEGRAM_TOKEN / _CHAT            bot y chat de Telegram (si faltan: HERMES_BOT_TOKEN / HERMES_CHAT_ID)
 *   ESCUCHA_PALABRAS="mac,guia,guía"          palabras clave (sin tildes da igual)
 *   ESCUCHA_SIN_RESPUESTA_MIN=15              minutos para el aviso "sin respuesta" (0 = apagado)
 *   GEMINI_API_KEY                            la IA que distingue una persona de un contestador (si falta en el
 *                                             entorno, se toma SOLO esa línea del .env de saas-bot)
 *   ESCUCHA_NUEVA_HORAS=12                    horas de silencio para contar como conversación nueva (0 = apagado)
 *   ESCUCHA_IGNORAR="57313…,57300…"           números que nunca avisan (los propios, de prueba)
 */

const { classifyReply } = require('../lion-autoreply-detector');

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
        noReplyMin: num(env.ESCUCHA_SIN_RESPUESTA_MIN, 15),
        newConvHours: num(env.ESCUCHA_NUEVA_HORAS, 12),
        ignore: new Set(list(env.ESCUCHA_IGNORAR).map((x) => x.replace(/\D/g, ''))),
        label: env.LION_READONLY_BOT_NAME || 'WhatsApp'
    };
}

/**
 * @param {object} cfg   salida de alertsConfig
 * @param {object} deps  { send(text) => Promise<boolean>, now() => ms, juez?(prompt) => Promise<string> }
 */
function createEscuchaAlerts(cfg, deps = {}) {
    const now = deps.now || (() => Date.now());
    const send = deps.send;
    const juez = deps.juez;
    // phone -> { lastAt, lastFromMe, lastText, pendingSince, noReplySent, cooldown, lastOut, inbound: [{text, at}], reason }
    const chats = new Map();

    function state(phone) {
        if (!chats.has(phone)) chats.set(phone, { lastAt: 0, lastFromMe: true, lastText: '', pendingSince: 0, noReplySent: false, cooldown: {}, lastOut: null, inbound: [], reason: '' });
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
            st.lastOut = { text: a.text || '', at: t }; st.inbound = []; st.reason = '';
            return sent;
        }
        const quietMs = cfg.newConvHours > 0 ? cfg.newConvHours * 3600 * 1000 : Infinity;
        const isNew = !st.lastAt || t - st.lastAt >= quietMs;
        const word = findKeyword(a.text, cfg.words);
        const who = prettyPhone(a.phone);
        if (word) {
            if (await fire(st, `kw:${word}`, `🔔 ${cfg.label}: ${who} escribió ${word}\n«${short(a.text)}»\nRespóndele tú: es un llamado de los videos.`)) sent.push('palabra');
        }
        // Cita y conversación nueva ya no avisan al instante: quedan como motivo del aviso de los 15 min.
        if (wantsAppointment(a.text)) st.reason = 'quiere cita o revisión';
        else if (isNew && cfg.newConvHours > 0 && !st.reason) st.reason = 'conversación nueva';
        st.lastAt = t; st.lastFromMe = false; st.lastText = a.text || '';
        st.inbound.push({ text: a.text || '', at: t });
        if (st.inbound.length > 8) st.inbound.shift();
        if (!st.pendingSince) { st.pendingSince = t; st.noReplySent = false; }
        return sent;
    }

    /** ¿Lo que llegó lo escribió una persona? 'persona' | 'automatico', y si lo decidió la IA. */
    async function quienEscribio(st) {
        if (typeof juez === 'function') {
            try {
                const r = leerJson(await juez(promptJuez(st)));
                const tipo = r && String(r.respondio || '').toLowerCase();
                if (tipo === 'persona' || tipo === 'automatico') return { tipo, porIa: true };
            } catch (_) { /* sin IA: sigue el detector */ }
        }
        const v = classifyReply(st.inbound.map((m) => m.text).join('\n'));
        return { tipo: v.verdict === 'AUTO' ? 'automatico' : 'persona', porIa: false };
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
            const quien = await quienEscribio(st);
            if (quien.tipo === 'automatico') {
                // El contestador del otro lado: no vale la pena avisar. La conversación queda "sin pendiente", así que si
                // después escribe una persona, cuenta desde cero.
                st.pendingSince = 0; st.inbound = []; st.reason = '';
                continue;
            }
            const motivo = st.reason ? ` (${st.reason})` : '';
            const nota = quien.porIa ? '' : '\n(No pude preguntarle a la IA si es un contestador; el detector dice que no.)';
            const ok = await fire(st, 'sin-respuesta', `⏰ ${cfg.label}: ${prettyPhone(phone)} lleva ${mins} min sin respuesta${motivo}\nÚltimo mensaje: «${short(st.lastText)}»${nota}`);
            if (ok) out.push(phone);
        }
        return out;
    }

    return { onMessage, sweep, _chats: chats };
}

function hora(ms) {
    return new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

/** La conversación para la IA: lo último que escribimos y lo que llegó después, con la hora de cada uno. */
function promptJuez(st) {
    const lineas = [];
    if (st.lastOut && st.lastOut.text) lineas.push(`[${hora(st.lastOut.at)}] NOSOTROS: ${short(st.lastOut.text, 600)}`);
    for (const m of st.inbound) lineas.push(`[${hora(m.at)}] ELLOS: ${short(m.text, 600)}`);
    return [
        'Lee esta conversación de WhatsApp de un negocio (NOSOTROS) con un contacto (ELLOS).',
        'Decide si lo que escribió ELLOS lo escribió una PERSONA (pregunta, pide algo, contesta lo que le dijimos, saluda para iniciar una consulta) o si fue un mensaje AUTOMÁTICO de WhatsApp Business del otro lado (bienvenida, mensaje de ausencia, horario, menú de opciones, respuesta rápida que sirve para cualquier cliente).',
        'Fíjate en el sentido y en el tiempo: un automático suele llegar segundos después de que NOSOTROS escribimos y no contesta lo que dijimos.',
        'Si no está claro, elige "persona": es peor perder un cliente que recibir un aviso de más.',
        'Responde SOLO un JSON: {"respondio": "persona" o "automatico", "motivo": "una frase corta"}',
        '',
        lineas.join('\n')
    ].join('\n');
}

function leerJson(texto) {
    const s = String(texto || '');
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try { return JSON.parse(s.slice(a, b + 1)); } catch (_) { return null; }
}

/**
 * Juez con Gemini. La clave sale del entorno o, si la escucha no la tiene, SOLO esa línea del .env de saas-bot (no se
 * carga el resto del .env, para no cambiar nada más de la escucha). Sin clave: sin juez (decide el detector).
 */
function juezGemini(env = process.env, { leerEnv = () => require('fs').readFileSync(require('path').join(__dirname, '..', '..', '.env'), 'utf8') } = {}) {
    let key = env.GEMINI_API_KEY || '';
    if (!key) {
        try { key = require('dotenv').parse(leerEnv()).GEMINI_API_KEY || ''; } catch (_) { key = ''; }
    }
    if (!key) return undefined;
    const { GoogleGenerativeAI } = require('@google/generative-ai');
    const model = new GoogleGenerativeAI(key).getGenerativeModel({
        model: env.ESCUCHA_IA_MODELO || 'gemini-3.1-flash-lite',
        generationConfig: { temperature: 0, responseMimeType: 'application/json' }
    });
    return async (prompt) => (await model.generateContent(prompt)).response.text();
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
    const juez = juezGemini(env);
    // Cartero de avisos (21 dic 2026): con CARTERO_URL el aviso pasa por el cartero (un solo canal, sin repetidos);
    // si el cartero no está, sale directo como siempre. Es urgente: alguien lleva 15 min esperando.
    const { avisar } = require('./carteroCliente');
    const directo = (text) => tg(text, { token: cfg.token, chatId: cfg.chatId });
    const agente = env.CARTERO_AGENTE || 'escucha-313';
    const send = async (text) => (await avisar({ agente, prioridad: 'urgente', texto: text }, { fallback: directo, env })).ok;
    const alerts = createEscuchaAlerts(cfg, { send, juez });
    setInterval(() => { alerts.sweep().catch(() => {}); }, 60 * 1000).unref();
    console.log(`[escucha-alertas] avisos a Telegram prendidos (palabras: ${cfg.words.join(', ')}; sin respuesta: ${cfg.noReplyMin} min; contestadores: ${juez ? 'los decide la IA' : 'sin IA, los decide el detector'})`);
    return alerts;
}

module.exports = { createEscuchaAlerts, startEscuchaAlerts, alertsConfig, findKeyword, wantsAppointment, prettyPhone, promptJuez, juezGemini };
