'use strict';

/**
 * @fileoverview PEDIDOS QUE SOBREVIVEN A UN REINICIO (30 nov 2026). Prueba real de Johan: armó un pedido (Volcán de
 * Gomitas + limonada, $25.500), el bot se reinició por una actualización justo antes de que dijera "Confirmado", y el
 * pedido se borró: las conversaciones vivían solo en la memoria del proceso. El bot contestó "¿Qué te provoca hoy?" y,
 * a "¿y mi pedido?", terminó confirmando su pedido de la VEZ PASADA.
 *
 * EN FÁCIL: el bot toma una "foto" de los pedidos abiertos cada pocos segundos y al apagarse; al volver a prender, los
 * recupera y el cliente sigue donde iba, como si nada.
 * TÉRMINOS: "snapshot" (foto del estado) y "persistencia" (que algo sobreviva a un reinicio). Para recordarlo: la
 * memoria del proceso es un tablero que se borra al apagar la luz; el snapshot es la foto del tablero.
 *
 * Solo guarda sesiones con un pedido abierto (carrito, producto a medio armar o datos de entrega) y de las últimas
 * MAX_AGE horas. Archivo: data/<negocio>-sessions.json (o SESSION_SNAPSHOT_PATH). Apagado con SESSION_SNAPSHOT=0.
 */

const fs = require('fs');
const path = require('path');
const { logger } = require('../utils/logger');

const SAVE_EVERY_MS = 15 * 1000;
const MAX_AGE_MS = 3 * 60 * 60 * 1000;

function filePath() {
    if (process.env.SESSION_SNAPSHOT_PATH) return process.env.SESSION_SNAPSHOT_PATH;
    return path.join(__dirname, '..', 'data', `${process.env.BUSINESS_KEY || 'bot'}-sessions.json`);
}

const enabled = () => process.env.SESSION_SNAPSHOT !== '0';

/** ¿La sesión tiene un pedido abierto que valga la pena recuperar? */
function isOpenOrder(s) {
    if (!s || typeof s !== 'object') return false;
    const items = (Array.isArray(s.carrito) && s.carrito.length) || (s.order && Array.isArray(s.order.items) && s.order.items.length);
    return !!(items || s.heladoFlow || (Array.isArray(s.pendingVoiceGuided) && s.pendingVoiceGuided.length));
}

/** Copia JSON segura: sin funciones, temporizadores ni Sets (no se pueden guardar y no hacen falta). */
function plain(value) {
    return JSON.parse(JSON.stringify(value, (k, v) => {
        if (typeof v === 'function') return undefined;
        if (v instanceof Set || v instanceof Map) return undefined;
        if (v && typeof v === 'object' && (v.constructor && /Timeout|Immediate/.test(v.constructor.name))) return undefined;
        return v;
    }));
}

/** La foto: { jid: { at, session } } solo de los pedidos abiertos. Pura, para probarla sin archivos. */
function snapshot(sessions, now = Date.now()) {
    const out = {};
    for (const [jid, s] of Object.entries(sessions || {})) {
        if (!isOpenOrder(s)) continue;
        try { out[jid] = { at: Number(s.lastPromptAt) || now, session: plain(s) }; } catch (e) { logger.warn(`sessionSnapshot: ${jid} no se pudo copiar (${e.message})`); }
    }
    return out;
}

function save(ctx, now = Date.now()) {
    if (!enabled() || !ctx) return 0;
    try {
        const data = snapshot(ctx.sessions, now);
        const json = JSON.stringify({ savedAt: now, sessions: data });
        if (json === ctx.__lastSnapshotJson) return Object.keys(data).length;
        const f = filePath();
        fs.mkdirSync(path.dirname(f), { recursive: true });
        const tmp = `${f}.tmp`;
        fs.writeFileSync(tmp, json);
        fs.renameSync(tmp, f);
        ctx.__lastSnapshotJson = json;
        return Object.keys(data).length;
    } catch (e) {
        logger.warn(`sessionSnapshot: no se pudo guardar (${e.message})`);
        return 0;
    }
}

/** Al prender: devuelve a ctx.sessions los pedidos abiertos recientes. Nunca pisa una sesión que ya exista. */
function restore(ctx, now = Date.now()) {
    if (!enabled() || !ctx) return 0;
    try {
        const f = filePath();
        if (!fs.existsSync(f)) return 0;
        const { sessions = {} } = JSON.parse(fs.readFileSync(f, 'utf8')) || {};
        ctx.sessions = ctx.sessions || {};
        let n = 0;
        for (const [jid, entry] of Object.entries(sessions)) {
            if (!entry || !entry.session || now - (Number(entry.at) || 0) > MAX_AGE_MS || ctx.sessions[jid]) continue;
            ctx.sessions[jid] = { ...entry.session, _restoredAt: now };
            n++;
        }
        if (n) logger.info(`sessionSnapshot: ${n} pedido(s) abierto(s) recuperado(s) después del reinicio`);
        return n;
    } catch (e) {
        logger.warn(`sessionSnapshot: no se pudieron recuperar los pedidos (${e.message})`);
        return 0;
    }
}

/** Recupera, guarda cada SAVE_EVERY_MS y al apagarse. */
function start(ctx) {
    if (!enabled() || !ctx) return false;
    restore(ctx);
    const t = setInterval(() => save(ctx), SAVE_EVERY_MS);
    if (t.unref) t.unref();
    process.on('exit', () => save(ctx));
    return true;
}

module.exports = { start, save, restore, snapshot, isOpenOrder, _internal: { filePath, MAX_AGE_MS } };
