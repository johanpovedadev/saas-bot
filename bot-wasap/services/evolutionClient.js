'use strict';

/**
 * Cliente pequeño de Evolution API (dic 2026): el "segundo motor" de WhatsApp que corre en Oracle (contenedor
 * lion-evolution, puerto 8090, solo para el mismo servidor). Lo usan el escucha, los estados y, desde el 20 dic 2026,
 * los bots que contestan sobre Evolution (services/evolutionAdapter.js, WA_TRANSPORT=evolution).
 *
 * En fácil: Evolution es un programa que mantiene vinculados varios WhatsApp (uno por "instancia": bri302, johan313…)
 * y los deja usar con llamadas HTTP. Aquí solo hay lo que usamos: ver si está conectado, leer sus contactos y subir un
 * estado con su "lista de invitados".
 *
 * Técnico (API v2): REST + header `apikey`. El estado va a `POST /message/sendStatus/{instancia}` con `statusJidList` armado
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
         * Número dueño de la instancia ("57302…@s.whatsapp.net") o null. Evolution v2 lo da en fetchInstances
         * (ownerJid; en versiones viejas venía en instance.owner).
         */
        async ownerJid() {
            const d = await call('GET', `/instance/fetchInstances?instanceName=${inst}`);
            const list = Array.isArray(d) ? d : [d];
            for (const it of list) {
                const x = (it && it.instance) || it || {};
                const jid = x.ownerJid || x.owner || null;
                if (jid) return String(jid);
            }
            return null;
        },
        // --- Lo que necesita un bot que CONTESTA (dic 2026, services/evolutionAdapter.js) ---
        /** Texto a un número ("57300…") o a un JID. */
        async sendText(number, text) {
            return call('POST', `/message/sendText/${inst}`, { number, text });
        },
        /** Foto, video o documento. `media` en base64 (sin "data:…") o URL. */
        async sendMedia(number, { mediatype, mimetype, media, caption = '', fileName }) {
            return call('POST', `/message/sendMedia/${inst}`, { number, mediatype, mimetype, media, caption, fileName }, 120000);
        },
        /** Nota de voz (sale como audio grabado, no como archivo). */
        async sendAudio(number, audio) {
            return call('POST', `/message/sendWhatsAppAudio/${inst}`, { number, audio }, 120000);
        },
        /** "escribiendo…" durante `delayMs`. */
        async sendPresence(number, presence = 'composing', delayMs = 1200) {
            return call('POST', `/chat/sendPresence/${inst}`, { number, presence, delay: delayMs });
        },
        /** Grupos del número: [{ id: "…@g.us", subject: "Nombre" }]. Sin participantes (no hacen falta ni se guardan). */
        async fetchGroups() {
            const d = await call('GET', `/group/fetchAllGroups/${inst}?getParticipants=false`, null, 60000);
            const list = Array.isArray(d) ? d : (d && Array.isArray(d.groups) ? d.groups : []);
            return list.filter((g) => g && g.id).map((g) => ({ id: String(g.id), subject: String(g.subject || '') }));
        },
        /**
         * Prende (false) o apaga (true) que la instancia ignore los grupos. Lee los ajustes actuales y cambia SOLO
         * groupsIgnore (Evolution v2 pide todos los ajustes juntos en /settings/set).
         */
        async setGroupsIgnore(ignore) {
            const actual = (await call('GET', `/settings/find/${inst}`)) || {};
            const keys = ['rejectCall', 'msgCall', 'alwaysOnline', 'readMessages', 'readStatus', 'syncFullHistory'];
            const body = { rejectCall: false, alwaysOnline: false, readMessages: false, readStatus: false, syncFullHistory: false };
            for (const k of keys) if (actual[k] !== undefined && actual[k] !== null) body[k] = actual[k];
            body.groupsIgnore = !!ignore;
            return call('POST', `/settings/set/${inst}`, body);
        },
        /** Descarga la foto/audio de un mensaje recibido: { base64, mimetype }. */
        async mediaBase64(messageId) {
            const d = await call('POST', `/chat/getBase64FromMediaMessage/${inst}`, { message: { key: { id: messageId } }, convertToMp4: false }, 120000);
            return d && typeof d === 'object' ? { base64: d.base64 || null, mimetype: d.mimetype || null } : { base64: null, mimetype: null };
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
