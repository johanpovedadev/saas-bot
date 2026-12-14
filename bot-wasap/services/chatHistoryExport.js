'use strict';

/**
 * Leer el historial de chats del WhatsApp conectado, SIN mandar nada (14 dic 2026, bot de Bri).
 *
 * Para qué: saber quiénes son las clientas regulares de Bri (las que escriben semana tras semana para agendar) y cómo
 * les ha respondido ella, leyendo los chats que ya están en su WhatsApp. El bot ya está vinculado a ese WhatsApp, así
 * que puede leerlos; no hace falta otro "escucha".
 *
 * Cómo se pide: dejando un archivo "pedido" en data/pedidos/<negocio>_leer_chats.json (lo hace el .bat de lectura).
 * El bot lo revisa cada 30 s; si está, lo borra (se atiende UNA vez), lee los chats y escribe
 * data/export_chats_<negocio>.json. Nunca envía mensajes ni marca chats como leídos: solo getChats y fetchMessages.
 *
 * Técnico: "buzón de pedidos" por archivo (file-based trigger) + exportación de solo lectura.
 * Para recordarlo: como dejarle una nota al portero; la lee, hace el encargo una vez y te deja la respuesta en la mesa.
 */

const fs = require('fs');
const path = require('path');

const DEFAULTS = { dias: 90, maxPorChat: 200, maxChats: 150 };

function pedidoPath(dataDir, businessKey) { return path.join(dataDir, 'pedidos', `${businessKey}_leer_chats.json`); }
function exportPath(dataDir, businessKey) { return path.join(dataDir, `export_chats_${businessKey}.json`); }

/** Convierte un mensaje de whatsapp-web.js en algo plano (sin objetos de la librería). */
function plain(m) {
    return {
        ts: new Date((Number(m.timestamp) || 0) * 1000).toISOString(),
        deBri: !!m.fromMe,
        tipo: m.type || 'chat',
        texto: String(m.body || '').slice(0, 1000)
    };
}

/** Lee los chats (no grupos) con movimiento en los últimos `dias` y devuelve el export. Solo lectura. */
async function exportChats(client, opts = {}) {
    const o = { ...DEFAULTS, ...opts };
    const desde = (opts.now || Date.now()) - o.dias * 86400e3;
    const chats = (await client.getChats())
        .filter(c => !c.isGroup && c.id && /@(c\.us|lid)$/.test(String(c.id._serialized || '')))
        .filter(c => (Number(c.timestamp) || 0) * 1000 >= desde)
        .slice(0, o.maxChats);
    const out = [];
    for (const c of chats) {
        let msgs = [];
        try { msgs = await c.fetchMessages({ limit: o.maxPorChat }); } catch (_) { msgs = []; }
        const mensajes = msgs.map(plain).filter(m => new Date(m.ts).getTime() >= desde && (m.texto || m.tipo !== 'chat'));
        if (!mensajes.length) continue;
        out.push({ chat: String(c.id._serialized), nombre: c.name || '', mensajes });
    }
    return { generado: new Date(opts.now || Date.now()).toISOString(), dias: o.dias, chats: out };
}

/** Atiende el pedido si existe. Devuelve true si exportó. */
async function atenderPedido(client, { dataDir, businessKey, logger = console, now } = {}) {
    const p = pedidoPath(dataDir, businessKey);
    if (!fs.existsSync(p)) return false;
    let opts = {};
    try { opts = JSON.parse(fs.readFileSync(p, 'utf8') || '{}'); } catch (_) { opts = {}; }
    try { fs.unlinkSync(p); } catch (_) { /* ya lo borró otro */ }
    const t0 = Date.now();
    const data = await exportChats(client, { ...opts, now });
    const tmp = exportPath(dataDir, businessKey) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
    fs.renameSync(tmp, exportPath(dataDir, businessKey));
    logger.info(`Historial de chats exportado (solo lectura): ${data.chats.length} chats en ${Math.round((Date.now() - t0) / 1000)} s`);
    return true;
}

let _timer = null;
function startChatHistoryExport(client, { dataDir, businessKey, logger = console, everyMs = 30000 } = {}) {
    if (_timer) clearInterval(_timer);
    fs.mkdirSync(path.join(dataDir, 'pedidos'), { recursive: true });
    let busy = false;
    _timer = setInterval(async () => {
        if (busy) return;
        busy = true;
        try { await atenderPedido(client, { dataDir, businessKey, logger }); }
        catch (e) { logger.warn(`No se pudo exportar el historial de chats: ${e.message}`); }
        finally { busy = false; }
    }, everyMs);
    if (_timer.unref) _timer.unref();
    return _timer;
}

module.exports = { exportChats, atenderPedido, startChatHistoryExport, pedidoPath, exportPath, plain };
