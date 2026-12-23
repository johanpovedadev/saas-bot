'use strict';

/**
 * Adaptador de transporte Evolution API (Johan, 20 dic 2026): el bot contesta por Evolution, sin Chrome.
 *
 * En fácil: hoy cada bot abre su propio Chrome con WhatsApp Web (whatsapp-web.js) y eso pesa 600-700 MB por bot.
 * Evolution ya tiene el WhatsApp vinculado (una "instancia" por número). Este archivo se hace pasar por el cliente de
 * whatsapp-web.js: el handler del negocio le habla igual que siempre (sock.on('message'), sock.sendMessage…) y aquí se
 * traduce a llamadas HTTP de Evolution. Los mensajes que llegan, Evolution los avisa por webhook (handleWebhook).
 *
 * Emula la interfaz `sock` que usa el bot (igual que services/telegramAdapter.js):
 *   - sock.on('message', cb)            mensaje que llega de un cliente
 *   - sock.on('message_create', cb)     todo mensaje, también los que manda el propio número (la dueña escribiendo)
 *   - sock.on('message_ack', cb)        entregado / leído
 *   - sock.on('ready', cb)              la instancia está conectada
 *   - sock.sendMessage(jid, text)
 *   - sock.sendMessage(jid, media, { caption })   media tipo MessageMedia { data: base64, mimetype, filename }
 *   - sock.getChatById(jid) -> { sendStateTyping() }
 *   - sock.getState() -> 'CONNECTED' | otro
 *   - sock.getNumberId(n), sock.getContactLidAndPhone([lid]), sock.info.wid._serialized
 *   - msg.downloadMedia() -> { data: base64, mimetype }
 *   - sock.postStatus(item): estados del mismo número, sin un segundo proceso (services/whatsappStatusPoster.js lo usa
 *     cuando existe)
 *
 * Términos para recordar:
 *   - "Transporte": la capa que lleva y trae mensajes. "El motor cambia, el conductor (el flujo) es el mismo".
 *   - "Webhook": Evolution le toca la puerta al bot cuando llega algo. "Te toco la puerta, no tienes que asomarte".
 *   - "@lid": número oculto de WhatsApp; el real viene en remoteJidAlt. "lid = lado oculto, el real viene en el alt".
 *
 * Botones: Evolution (Baileys) no muestra botones de forma confiable, así que supportsButtons = false y say() los
 * convierte en opciones numeradas, igual que en whatsapp-web.js.
 */

const EventEmitter = require('events');
const { createEvolutionClient, evolutionConfig, statusAudience } = require('./evolutionClient');

const C_US = '@c.us';

function defaultLogger() {
    return require('../utils/logger').logger;
}

/** "57300…@c.us" / "57300…@s.whatsapp.net" / "+57 300…" -> "57300…" (solo dígitos). null si no parece número. */
function digitsOf(value) {
    const s = String(value || '');
    if (/@(g\.us|broadcast|newsletter|lid)$/.test(s)) return null;
    const d = s.split('@')[0].split(':')[0].replace(/\D/g, '');
    return /^\d{8,15}$/.test(d) ? d : null;
}

/** Tipo de mensaje al estilo whatsapp-web.js ('chat', 'image', 'ptt'…) y su contenido interno. */
function detectType(message = {}, messageType) {
    const m = message || {};
    const type = messageType && m[messageType] ? messageType : Object.keys(m).find((k) => k !== 'messageContextInfo' && k !== 'base64');
    const inner = (type && m[type]) || {};
    switch (type) {
    case 'conversation':
    case 'extendedTextMessage':
        return { wtype: 'chat', inner };
    case 'imageMessage': return { wtype: 'image', inner, media: true };
    case 'videoMessage': return { wtype: 'video', inner, media: true };
    case 'audioMessage': return { wtype: inner.ptt ? 'ptt' : 'audio', inner, media: true };
    case 'documentMessage':
    case 'documentWithCaptionMessage':
        return { wtype: 'document', inner: inner.message ? (inner.message.documentMessage || inner) : inner, media: true };
    case 'stickerMessage': return { wtype: 'sticker', inner, media: true };
    case 'buttonsResponseMessage':
    case 'listResponseMessage':
    case 'templateButtonReplyMessage':
        return { wtype: 'chat', inner };
    case 'reactionMessage':
    case 'protocolMessage':
    case 'senderKeyDistributionMessage':
        return { wtype: null, inner };
    default:
        return { wtype: type ? 'unknown' : null, inner };
    }
}

/** Texto que escribió (o eligió) la persona. */
function textOf(message = {}, inner = {}) {
    const m = message || {};
    if (typeof m.conversation === 'string' && m.conversation) return m.conversation;
    if (m.extendedTextMessage && m.extendedTextMessage.text) return m.extendedTextMessage.text;
    if (m.buttonsResponseMessage) return m.buttonsResponseMessage.selectedButtonId || m.buttonsResponseMessage.selectedDisplayText || null;
    if (m.listResponseMessage) {
        const r = m.listResponseMessage.singleSelectReply;
        return (r && r.selectedRowId) || m.listResponseMessage.title || null;
    }
    if (m.templateButtonReplyMessage) return m.templateButtonReplyMessage.selectedId || null;
    return inner && inner.caption ? inner.caption : null;
}

class EvolutionAdapter extends EventEmitter {
    /**
     * @param {object} [options]
     *   - cfg: { url, apikey, instance } (por defecto EVOLUTION_URL / EVOLUTION_APIKEY / EVOLUTION_INSTANCE)
     *   - client: cliente ya creado (pruebas); si no, createEvolutionClient(cfg, { fetchImpl })
     *   - fetchImpl, logger, pollMs (espera de conexión, 30 s), statusExtraJids (lista o función)
     */
    constructor(options = {}) {
        super();
        this.cfg = options.cfg || evolutionConfig();
        this.evo = options.client || createEvolutionClient(this.cfg, { fetchImpl: options.fetchImpl });
        this.instance = this.evo.instance || this.cfg.instance;
        this.log = options.logger || defaultLogger();
        this.pollMs = options.pollMs || 30000;
        this.statusExtraJids = options.statusExtraJids || [];
        this.supportsButtons = false;
        this.transport = 'evolution';
        this.info = null; // como whatsapp-web.js: sin info = todavía no conectado (healthMonitor lo revisa)
        this._state = 'UNKNOWN';
        this._ready = false;
        this._lidToPn = new Map(); // "xxx@lid" -> "57300…@c.us" (lo aprendemos de cada aviso)
        this._pollTimer = null;
    }

    /** Revisa la conexión; emite 'ready' una sola vez cuando la instancia está abierta. Nunca vincula números. */
    async initialize() {
        const ok = await this._checkConnection();
        if (!ok) {
            this.log.warn(`[evolution] la instancia "${this.instance}" no está conectada: vincúlala desde Evolution (el bot espera y revisa cada ${Math.round(this.pollMs / 1000)} s).`);
            this._pollTimer = setInterval(() => { this._checkConnection().catch(() => {}); }, this.pollMs);
            if (this._pollTimer.unref) this._pollTimer.unref();
        }
        return this;
    }

    async _checkConnection() {
        let open = false;
        try { open = await this.evo.isConnected(); } catch (e) { this.log.warn(`[evolution] no responde: ${e.message}`); return false; }
        this._state = open ? 'CONNECTED' : 'DISCONNECTED';
        if (open) await this._markReady();
        return open;
    }

    async _markReady() {
        if (this._ready) return;
        this._ready = true;
        if (this._pollTimer) { clearInterval(this._pollTimer); this._pollTimer = null; }
        let owner = null;
        try { owner = typeof this.evo.ownerJid === 'function' ? await this.evo.ownerJid() : null; } catch (e) { this.log.debug(`[evolution] sin ownerJid: ${e.message}`); }
        const d = digitsOf(owner);
        this.info = { wid: { _serialized: d ? `${d}${C_US}` : `${this.instance}@evolution` }, pushname: this.instance };
        this.log.info(`✅ Evolution conectado: instancia ${this.instance} (${this.info.wid._serialized})`);
        this.emit('ready');
    }

    /** whatsapp-web.js devuelve 'CONNECTED' cuando todo va bien (services/healthMonitor.js). */
    async getState() {
        await this._checkConnection();
        return this._state;
    }

    /** JID del bot -> lo que Evolution entiende como destino ("57300…", o el JID tal cual para grupos/@lid sin número). */
    _target(jid) {
        const s = String(jid || '');
        if (s.endsWith('@lid')) {
            const pn = this._lidToPn.get(s);
            return pn ? digitsOf(pn) : s;
        }
        return digitsOf(s) || s;
    }

    /** Recibe el paquete del webhook de Evolution. Devuelve cuántos mensajes emitió. Nunca lanza. */
    handleWebhook(body) {
        if (!body || typeof body !== 'object') return 0;
        // Aislamiento: un aviso de OTRA instancia (otro negocio) no se procesa aquí.
        if (body.instance && this.instance && String(body.instance) !== String(this.instance)) {
            this.log.warn(`[evolution] aviso de la instancia "${body.instance}" ignorado (este bot es "${this.instance}")`);
            return 0;
        }
        const event = String(body.event || '').toLowerCase().replace(/_/g, '.');
        const items = Array.isArray(body.data) ? body.data : [body.data];
        let n = 0;
        for (const d of items) {
            if (!d) continue;
            try {
                if (event === 'messages.upsert') n += this._onUpsert(d);
                else if (event === 'messages.update') this._onUpdate(d);
                else if (event === 'connection.update') this._onConnection(d);
            } catch (e) {
                this.log.error(`[evolution] aviso ${event} no se pudo leer: ${e.message}`);
            }
        }
        return n;
    }

    _onConnection(d) {
        const state = String(d.state || '').toLowerCase();
        if (state === 'open') { this._state = 'CONNECTED'; this._markReady().catch(() => {}); }
        else if (state) { this._state = state === 'close' ? 'DISCONNECTED' : state.toUpperCase(); this.log.warn(`[evolution] instancia ${this.instance}: ${state}`); }
    }

    _onUpdate(d) {
        const ACK = { ERROR: -1, PENDING: 0, SERVER_ACK: 1, DELIVERY_ACK: 2, READ: 3, PLAYED: 4 };
        const ack = ACK[String(d.status || '').toUpperCase()];
        const id = d.keyId || (d.key && d.key.id);
        const to = this._chatJid({ remoteJid: d.remoteJid, remoteJidAlt: d.remoteJidAlt });
        if (ack === undefined || !id || !to || d.fromMe === false) return;
        this.emit('message_ack', { id: { _serialized: id, id }, fromMe: true, to }, ack);
    }

    /** JID del chat en formato del bot ("57300…@c.us", "…@g.us", "…@lid" si no hay número real). */
    _chatJid(key = {}) {
        const remote = String(key.remoteJid || '');
        if (!remote) return null;
        if (/@(g\.us|broadcast|newsletter)$/.test(remote)) return remote;
        const alt = [key.remoteJidAlt, key.senderPn].map(digitsOf).find(Boolean);
        if (remote.endsWith('@lid')) {
            if (alt) { const pn = `${alt}${C_US}`; this._lidToPn.set(remote, pn); return pn; }
            return this._lidToPn.get(remote) || remote;
        }
        const d = digitsOf(remote);
        return d ? `${d}${C_US}` : remote;
    }

    _onUpsert(d) {
        const key = d.key || {};
        const remote = String(key.remoteJid || '');
        // Estados y canales no son chats: whatsapp-web.js tampoco los pasa al flujo (el handler los ignora igual).
        if (!remote || /status@broadcast|@newsletter$/.test(remote)) return 0;
        const { wtype, inner, media } = detectType(d.message, d.messageType);
        if (!wtype) return 0; // reacciones, borrados, ediciones
        const chat = this._chatJid(key);
        const fromMe = !!key.fromMe;
        const text = textOf(d.message, inner);
        const id = String(key.id || '');
        const me = this.info ? this.info.wid._serialized : null;
        const msg = {
            id: { _serialized: id, id, fromMe, remote: chat },
            key: { remoteJid: chat, id, fromMe },
            from: fromMe ? me : chat,
            to: fromMe ? chat : me,
            fromMe,
            body: text || '',
            text: wtype === 'chat' ? (text || null) : null,
            caption: media && inner.caption ? inner.caption : null,
            type: wtype,
            hasMedia: !!media,
            isStatus: false,
            timestamp: Number(d.messageTimestamp) || Math.floor(Date.now() / 1000),
            notifyName: d.pushName || null,
            _evo: d
        };
        if (media) {
            const inline = d.message && d.message.base64;
            msg.downloadMedia = async () => {
                const mimetype = inner.mimetype || null;
                if (inline) return { data: inline, mimetype, filename: inner.fileName || null };
                try {
                    const r = await this.evo.mediaBase64(id);
                    return { data: r.base64, mimetype: r.mimetype || mimetype, filename: inner.fileName || null };
                } catch (e) {
                    this.log.error(`[evolution] no se pudo descargar el archivo ${id}: ${e.message}`);
                    return { data: null, mimetype };
                }
            };
        }
        // whatsapp-web.js: 'message_create' es para todos; 'message' solo para lo que llega de otros.
        this.emit('message_create', msg);
        if (!fromMe) this.emit('message', msg);
        return 1;
    }

    /** Igual que whatsapp-web.js: texto, o media { data, mimetype, filename } con { caption }. */
    async sendMessage(jid, content, options = {}) {
        const number = this._target(jid);
        if (!number) throw new Error(`Evolution: destino inválido ${jid}`);
        let r;
        if (typeof content === 'string') {
            r = await this.evo.sendText(number, content);
            return this._sentResult(r, jid, content);
        }
        const media = content || {};
        const mimetype = String(media.mimetype || 'application/octet-stream').toLowerCase();
        let data = media.data;
        if (Buffer.isBuffer(data)) data = data.toString('base64');
        if (!data) throw new Error(`Evolution: archivo sin datos para ${jid}`);
        const caption = options.caption || media.caption || '';
        if (mimetype.startsWith('audio/')) {
            r = await this.evo.sendAudio(number, data);
        } else {
            const mediatype = mimetype.startsWith('image/') ? 'image' : mimetype.startsWith('video/') ? 'video' : 'document';
            const fileName = media.filename || `archivo.${(mimetype.split('/')[1] || 'bin').split(';')[0]}`;
            r = await this.evo.sendMedia(number, { mediatype, mimetype, media: data, caption, fileName });
        }
        return this._sentResult(r, jid, caption);
    }

    _sentResult(r, jid, body) {
        const id = (r && r.key && r.key.id) || null;
        return { id: { _serialized: id, id }, fromMe: true, to: jid, body };
    }

    async getChatById(jid) {
        const number = this._target(jid);
        return {
            id: { _serialized: jid },
            // Sin esperar: say() ya hace su propia pausa de "escribiendo…".
            sendStateTyping: async () => {
                if (!number) return;
                Promise.resolve(this.evo.sendPresence(number, 'composing', 1500)).catch((e) => this.log.debug(`[evolution] presencia: ${e.message}`));
            }
        };
    }

    /** whatsapp-web.js devuelve { _serialized } o null. Aquí basta con normalizar el número. */
    async getNumberId(value) {
        const d = digitsOf(value);
        return d ? { _serialized: `${d}${C_US}`, user: d, server: 'c.us' } : null;
    }

    /** [{ lid, pn }] con lo aprendido de los avisos (el número real que trae Evolution en remoteJidAlt). */
    async getContactLidAndPhone(lids = []) {
        return (lids || []).map((lid) => ({ lid, pn: this._lidToPn.get(String(lid)) || null }));
    }

    /** Estado (foto o video) del mismo número, con la lista de invitados que arma el bot (ver evolutionClient.js). */
    async postStatus(item) {
        const extra = typeof this.statusExtraJids === 'function' ? await this.statusExtraJids() : this.statusExtraJids;
        const jids = statusAudience(await this.evo.findContacts(), extra || []);
        await this.evo.sendStatus({ file: item.full, caption: item.caption, jids });
        this.log.info(`[estados] ${item.file} a ${jids.length} contactos (Evolution ${this.instance})`);
    }

    async stop() {
        if (this._pollTimer) { clearInterval(this._pollTimer); this._pollTimer = null; }
    }
}

module.exports = { EvolutionAdapter, digitsOf, detectType, textOf };
