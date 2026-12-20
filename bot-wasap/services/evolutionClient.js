'use strict';

/**
 * Cliente pequeño de Evolution API (dic 2026): el "segundo motor" de WhatsApp que corre en Oracle (contenedor
 * lion-evolution, puerto 8090, solo para el mismo servidor).
 *
 * En fácil: Evolution es un programa que mantiene vinculados varios WhatsApp (uno por "instancia": bri302, johan313…)
 * y los deja usar con llamadas HTTP. Aquí solo hay lo que usamos: ver si está conectado, leer sus contactos y subir un
 * estado con su "lista de invitados".
 *
 * Técnico: REST + header `apikey`. El estado va a `POST /message/sendStatus/{instancia}` con `statusJidList` armado
 * por nosotros: `allContacts:true` se cuelga con miles de contactos (prueba del 5 dic 2026: 2.739 contactos, respuesta
 * vacía y nadie vio el estado). Para recordarlo: "la lista de invitados la escribe el bot, no Evolution".
 *
 * Config: EVOLUTION_URL (http://127.0.0.1:8090), EVOLUTION_APIKEY, EVOLUTION_INSTANCE. Nada de esto va en el repo.
 */

const fs = require('fs');
const path = require('path');

const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.mp4': 'video/mp4' };

function evolutionConfig(env = process.env) {
    return {
        url: String(env.EVOLUTION_URL || 'http://127.0.0.1:8090').replace(/\/+$/, ''),
        apikey: String(env.EVOLUTION_APIKEY || '').trim(),
        instance: String(env.EVOLUTION_INSTANCE || '').trim()
    };
}

/** "57313…@s.whatsapp.net" o "+57 313…" -> "57313…@s.whatsapp.net". null si no es un número de persona. */
function toPersonJid(value) {
    const s = String(value || '').trim();
    if (/@(g\.us|broadcast|newsletter|lid)$/.test(s)) return null;
    const d = s.split('@')[0].replace(/\D/g, '');
    const digits = d.length === 10 && d.startsWith('3') ? `57${d}` : d;
    return /^\d{10,15}$/.test(digits) ? `${digits}@s.whatsapp.net` : null;
}

/** Contactos de Evolution -> lista de invitados: solo personas, sin repetidos, más los extra (clientas, el dueño). */
function statusAudience(contacts, extra = []) {
    const set = new Set();
    for (const c of contacts || []) {
        const jid = toPersonJid(c && (c.remoteJid || c.id));
        if (jid) set.add(jid);
    }
    for (const e of extra) {
        const jid = toPersonJid(e);
        if (jid) set.add(jid);
    }
    return [...set].sort();
}

function createEvolutionClient(cfg = evolutionConfig(), { fetchImpl = globalThis.fetch } = {}) {
    if (!cfg.apikey || !cfg.instance) throw new Error('Evolution: faltan EVOLUTION_APIKEY o EVOLUTION_INSTANCE');
    async function call(method, route, body, timeoutMs = 30000) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
            const res = await fetchImpl(`${cfg.url}${route}`, {
                method,
                headers: { apikey: cfg.apikey, 'Content-Type': 'application/json' },
                body: body ? JSON.stringify(body) : undefined,
                signal: ctrl.signal
            });
            const text = await res.text();
            let data = null;
            try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }
            if (!res.ok) throw new Error(`Evolution ${route} respondió ${res.status}`);
            return data;
        } finally {
            clearTimeout(timer);
        }
    }
    const inst = encodeURIComponent(cfg.instance);
    return {
        instance: cfg.instance,
        async isConnected() {
            const d = await call('GET', `/instance/connectionState/${inst}`);
            return !!(d && d.instance && d.instance.state === 'open');
        },
        async findContacts() {
            const d = await call('POST', `/chat/findContacts/${inst}`, {}, 60000);
            return Array.isArray(d) ? d : [];
        },
        /**
         * Manda UN mensaje de texto a un chat (lo usa solo el agente de prospectos del 313, apagado por defecto).
         * `number` en dígitos con indicativo (57313…). Devuelve lo que responde Evolution (trae key.id).
         */
        async sendText(number, text) {
            const d = await call('POST', `/message/sendText/${inst}`, { number: String(number).replace(/\D/g, ''), text: String(text) });
            if (!d || !d.key) throw new Error('Evolution: el mensaje no devolvió confirmación');
            return d;
        },
        /** Sube un estado (foto o video) a la lista de invitados. Con miles de invitados tarda: margen de 10 min. */
        async sendStatus({ file, caption = '', jids }) {
            if (!jids || !jids.length) throw new Error('Evolution: lista de invitados vacía, no subo el estado');
            const ext = path.extname(file).toLowerCase();
            const mime = MIME[ext] || 'image/jpeg';
            const content = `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
            const d = await call('POST', `/message/sendStatus/${inst}`, {
                type: mime.startsWith('video') ? 'video' : 'image', content, caption, allContacts: false, statusJidList: jids
            }, 10 * 60 * 1000);
            if (!d || !d.key) throw new Error('Evolution: el estado no devolvió confirmación');
            return d;
        }
    };
}

module.exports = { evolutionConfig, createEvolutionClient, statusAudience, toPersonJid };
