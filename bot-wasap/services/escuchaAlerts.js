'use strict';

/**
 * Alertas de la ESCUCHA a Telegram (Jarvis) — dic 2026.
 *
 * En fácil: la escucha del 313 ve todos los chats (solo lectura) y le avisa a Johan por Telegram cuando alguien le
 * escribió y nadie le contestó.
 *
 * Cambio del 21 dic 2026 (Johan: "me está llegando apenas envían el mensaje... déjalo después de 15 minutos. Si ya
 * después de 15 minutos no le respondió, que me confirme. Si son la respuesta rápida, esos no"):
 *   - Ya NO hay avisos inmediatos. Cada mensaje que entra espera 15 min. Si en ese rato Johan (o su respuesta rápida,
 *     o la IA de Meta del 313) contestó, no llega nada.
 *   - Si a los 15 min nadie contestó, llega UN aviso, con el motivo que antes llegaba suelto: escribió una palabra de
 *     los videos (MAC, GUÍA…), quiere cita o revisión, o es una conversación nueva.
 *   - Si lo que llegó es el mensaje automático de otro negocio (el saludo de bienvenida que sale solo cuando el 313 le
 *     escribe a un prospecto), no avisa: eso no es una persona esperando respuesta. Lo decide la IA leyendo la
 *     conversación (regla "no parches": no hay lista de frases). Si la IA no está o falla, SÍ avisa: es peor perder a
 *     un cliente que recibir un aviso de más (regla 13, "ningún chat se pierde").
 * Nunca escribe en WhatsApp: solo manda el aviso a Telegram.
 *
 * Técnico: "watchdog" (perro guardián) en memoria por chat con aviso diferido (debounce) y un clasificador con LLM
 * (LLM-as-a-judge) que filtra las respuestas automáticas. Para recordarlo: "el perro espera 15 minutos en la puerta
 * antes de ladrar, y no le ladra al contestador".
 *
 * Variables (en el servidor):
 *   ESCUCHA_ALERTAS=1                         prende las alertas (apagado por defecto)
 *   ESCUCHA_TELEGRAM_TOKEN / _CHAT            bot y chat de Telegram (si faltan: HERMES_BOT_TOKEN / HERMES_CHAT_ID)
 *   ESCUCHA_PALABRAS="mac,guia,guía"          palabras clave (sin tildes da igual)
 *   ESCUCHA_SIN_RESPUESTA_MIN=15              minutos de espera antes del aviso (0 = apagado). Antes 30.
 *   ESCUCHA_NUEVA_HORAS=12                    horas de silencio para contar como conversación nueva
 *   ESCUCHA_IGNORAR="57313…,57300…"           números que nunca avisan (los propios, de prueba)
 *   ESCUCHA_JUEZ_IA=1                         usa la IA para no avisar por mensajes automáticos (por defecto 1)
 *   GEMINI_API_KEY                            la llave de la IA (si no está en el entorno, se lee SOLO esa línea de
 *                                             bot-wasap/.env, la misma de la heladería)
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_WORDS = ['mac', 'guia', 'macbook', 'imac', 'fundador'];
const COOLDOWN_MS = 6 * 60 * 60 * 1000;
const MAX_LOG = 8;
const JUEZ_TIMEOUT_MS = 15000;

// Frases de alguien que quiere una cita, una revisión o un arreglo (sin tildes; se comparan normalizadas).
// Solo ponen la ETIQUETA del aviso ("quiere cita"); si avisa o no lo deciden la espera de 15 min y la IA.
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
        label: env.LION_READONLY_BOT_NAME || 'WhatsApp',
        judgeEnabled: env.ESCUCHA_JUEZ_IA !== '0'
    };
}

// --- La IA que distingue a una persona de un mensaje automático ------------------------------------------------------

function hhmm(ms) {
    return new Date(ms).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'America/Bogota' });
}

/** La conversación reciente en texto para la IA: quién, a qué hora (con segundos) y qué dijo. */
function conversationForAi(log) {
    return log.map((m) => `[${hhmm(m.at)}] ${m.fromMe ? 'JOHAN (313)' : 'EL OTRO'}: ${short(m.text, 400)}`).join('\n');
}

function judgePrompt(log) {
    return [
        'Lees chats del WhatsApp de Johan (el 313). Johan quiere enterarse solo cuando una PERSONA le escribió y espera respuesta.',
        'Decide si los últimos mensajes de EL OTRO los escribió una persona, o si son mensajes AUTOMÁTICOS de WhatsApp Business (saludo de bienvenida, "gracias por comunicarte", mensaje de ausencia, horario de atención, menú de opciones, link para agendar) que salen solos.',
        'Fíjate en el sentido y en el tiempo: un automático suele llegar segundos después de que Johan escribe, sirve para cualquier cliente y no contesta lo que Johan dijo. Una persona pregunta algo, contesta a Johan o cuenta lo que necesita.',
        'Si hay duda, elige "persona": es peor que Johan no se entere de un cliente que recibir un aviso de más.',
        'Responde SOLO un JSON, sin texto alrededor: {"quien": "persona" o "automatico", "motivo": "una frase corta en español"}',
        '',
        conversationForAi(log)
    ].join('\n');
}

function readJson(text) {
    const s = String(text || '');
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try { return JSON.parse(s.slice(a, b + 1)); } catch (_) { return null; }
}

/**
 * ¿Lo que llegó es solo un mensaje automático?
 * @returns {Promise<{auto: boolean|null, motivo: string}>}  auto=null si no se pudo saber (sin IA o respuesta rara).
 */
async function isAutomaticReply(log, judge) {
    if (typeof judge !== 'function') return { auto: null, motivo: 'sin IA' };
    let r = null;
    let timer = null;
    try {
        r = readJson(await Promise.race([
            judge(judgePrompt(log)),
            new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('la IA tardó demasiado')), JUEZ_TIMEOUT_MS); })
        ]));
    } catch (_) {
        r = null;
    } finally {
        if (timer) clearTimeout(timer);
    }
    const who = r && String(r.quien || '').toLowerCase();
    if (who !== 'persona' && who !== 'automatico') return { auto: null, motivo: 'la IA no dio una respuesta clara' };
    return { auto: who === 'automatico', motivo: String(r.motivo || '').trim().slice(0, 160) };
}

// --- El perro guardián --------------------------------------------------------------------------------------------

const REASON_ORDER = { palabra: 0, cita: 1, nueva: 2, mensaje: 3 };

function reasonLine(st) {
    if (st.reason === 'palabra') return `🔔 Escribió ${st.keyword}: es un llamado de los videos.`;
    if (st.reason === 'cita') return '📅 Quiere cita o revisión: respóndele tú con el día y la hora (que la IA no prometa nada).';
    if (st.reason === 'nueva') return '💬 Es una conversación nueva: revisa que la IA de Meta no se invente nada.';
    return '';
}

/**
 * @param {object} cfg   salida de alertsConfig
 * @param {object} deps  { send(text) => Promise<boolean>, now() => ms, judge?(prompt) => Promise<string> }
 */
function createEscuchaAlerts(cfg, deps = {}) {
    const now = deps.now || (() => Date.now());
    const send = deps.send;
    const judge = cfg.judgeEnabled === false ? null : deps.judge;
    const chats = new Map(); // phone -> { lastAt, lastFromMe, lastText, pendingSince, noReplySent, reason, keyword, log, cooldown }
    const stats = { avisos: 0, automaticos: 0, respondidos: 0 };

    function state(phone) {
        if (!chats.has(phone)) {
            chats.set(phone, { lastAt: 0, lastFromMe: true, lastText: '', pendingSince: 0, noReplySent: false, reason: '', keyword: '', log: [], cooldown: {} });
        }
        return chats.get(phone);
    }

    function remember(st, fromMe, text, at) {
        st.log.push({ fromMe, text: String(text || ''), at });
        if (st.log.length > MAX_LOG) st.log.splice(0, st.log.length - MAX_LOG);
    }

    async function fire(st, key, text) {
        const t = now();
        if (st.cooldown[key] && t - st.cooldown[key] < COOLDOWN_MS) return false;
        st.cooldown[key] = t;
        try { return !!(await send(text)); } catch (_) { return false; }
    }

    /**
     * Recibe una acción del escucha ({kind:'message', phone, fromMe, text}). Ya no avisa de inmediato: anota el
     * mensaje, el motivo (palabra, cita, conversación nueva) y deja el chat esperando respuesta. Devuelve [].
     */
    async function onMessage(a) {
        if (!cfg.enabled || !send || !a || a.kind !== 'message' || !a.phone) return [];
        const digits = String(a.phone).split('@')[0];
        if (cfg.ignore.has(digits)) return [];
        const st = state(a.phone);
        const t = now();
        remember(st, !!a.fromMe, a.text, t);
        if (a.fromMe) {
            if (st.pendingSince && !st.noReplySent) stats.respondidos++;
            st.lastAt = t; st.lastFromMe = true; st.pendingSince = 0; st.noReplySent = false; st.reason = ''; st.keyword = '';
            return [];
        }
        const quietMs = cfg.newConvHours > 0 ? cfg.newConvHours * 3600 * 1000 : Infinity;
        const isNew = !st.lastAt || t - st.lastAt >= quietMs;
        const word = findKeyword(a.text, cfg.words);
        let reason = 'mensaje';
        if (word) reason = 'palabra';
        else if (wantsAppointment(a.text)) reason = 'cita';
        else if (isNew && cfg.newConvHours > 0) reason = 'nueva';
        if (!st.pendingSince || st.noReplySent) {
            st.pendingSince = t; st.noReplySent = false; st.reason = reason; st.keyword = word || '';
        } else if (REASON_ORDER[reason] < REASON_ORDER[st.reason || 'mensaje']) {
            st.reason = reason; st.keyword = word || st.keyword;
        }
        st.lastAt = t; st.lastFromMe = false; st.lastText = a.text || '';
        return [];
    }

    /** Revisa los chats que esperan respuesta. Se llama cada minuto. Devuelve los teléfonos a los que avisó. */
    async function sweep() {
        if (!cfg.enabled || !send || !(cfg.noReplyMin > 0)) return [];
        const t = now();
        const out = [];
        for (const [phone, st] of chats) {
            if (st.lastFromMe || !st.pendingSince || st.noReplySent) continue;
            const mins = Math.floor((t - st.pendingSince) / 60000);
            if (mins < cfg.noReplyMin) continue;
            st.noReplySent = true;
            const veredicto = await isAutomaticReply(st.log, judge);
            if (veredicto.auto === true) {
                stats.automaticos++;
                console.log(`[escucha-alertas] ${prettyPhone(phone)}: sin aviso, era un mensaje automático (${veredicto.motivo})`);
                continue;
            }
            const lines = [`⏰ ${cfg.label}: ${prettyPhone(phone)} te escribió hace ${mins} min y nadie le ha respondido`];
            const why = reasonLine(st);
            if (why) lines.push(why);
            lines.push(`Último mensaje: «${short(st.lastText)}»`);
            const ok = await fire(st, 'sin-respuesta', lines.join('\n'));
            if (ok) { stats.avisos++; out.push(phone); }
        }
        return out;
    }

    return { onMessage, sweep, stats, _chats: chats };
}

/** Lee GEMINI_API_KEY del entorno o, si no está, solo esa línea de bot-wasap/.env (no carga el resto del archivo). */
function geminiKey(env = process.env, envFile = path.join(__dirname, '..', '.env')) {
    if (env.GEMINI_API_KEY) return env.GEMINI_API_KEY;
    try {
        const line = fs.readFileSync(envFile, 'utf8').split(/\r?\n/).find((l) => /^\s*GEMINI_API_KEY\s*=/.test(l));
        return line ? line.split('=').slice(1).join('=').trim().replace(/^["']|["']$/g, '') : '';
    } catch (_) {
        return '';
    }
}

/** El juez con Gemini (solo se llama una vez por chat que lleva 15 min sin respuesta). Sin llave: null. */
function geminiJudge(env = process.env) {
    const key = geminiKey(env);
    if (!key || key.length < 20) return null;
    const { GoogleGenerativeAI } = require('@google/generative-ai');
    require('./geminiGuard').installSdkGuard();
    const model = new GoogleGenerativeAI(key).getGenerativeModel({
        model: env.ESCUCHA_JUEZ_MODEL || env.CART_AGENT_MODEL || 'models/gemini-3.1-flash-lite',
        generationConfig: { temperature: 0, maxOutputTokens: 120 }
    });
    return async (prompt) => (await model.generateContent(prompt)).response.text();
}

/** Arranca las alertas con Telegram real. Devuelve null si están apagadas o falta la llave. */
function startEscuchaAlerts(env = process.env, { sendTelegram, judge } = {}) {
    const cfg = alertsConfig(env);
    if (!cfg.enabled) return null;
    if (!cfg.token || !cfg.chatId) {
        console.warn('[escucha-alertas] ESCUCHA_ALERTAS=1 pero falta el token o el chat de Telegram: alertas apagadas');
        return null;
    }
    const tg = sendTelegram || require('./dailyReview').sendTelegram;
    let juez = judge || null;
    if (!juez && cfg.judgeEnabled) {
        try { juez = geminiJudge(env); } catch (e) { console.warn('[escucha-alertas] la IA no arrancó:', e.message); }
    }
    const alerts = createEscuchaAlerts(cfg, { send: (text) => tg(text, { token: cfg.token, chatId: cfg.chatId }), judge: juez });
    setInterval(() => { alerts.sweep().catch(() => {}); }, 60 * 1000).unref();
    console.log(`[escucha-alertas] avisos a Telegram prendidos (espera ${cfg.noReplyMin} min; mensajes automáticos: ${juez ? 'la IA los filtra' : 'sin IA, avisa todo'})`);
    return alerts;
}

module.exports = { createEscuchaAlerts, startEscuchaAlerts, alertsConfig, findKeyword, wantsAppointment, prettyPhone, isAutomaticReply, judgePrompt, geminiKey };
