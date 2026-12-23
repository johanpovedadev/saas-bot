'use strict';

/**
 * Apagar/prender el bot desde Lion Platform SIN matar el proceso (14 dic 2026, pedido de Johan para Bri Pilates).
 *
 * Por qué no se mata el proceso: en Oracle cada bot es un contenedor Docker; el kill switch viejo usaba PM2 en el PC
 * y aquí no sirve. Además, si se apaga el proceso, WhatsApp queda sin nadie y el "prender" no le llegaría a nadie.
 * Así que "apagado" = el bot sigue conectado (y Lion Platform sigue viendo todo), pero NO le responde ni le escribe
 * a ninguna clienta. Los avisos a la administración sí pasan.
 *
 * Se guarda en data/bot_pausa.json (sobrevive reinicios): { "<negocio>": { paused, at, by } }.
 *
 * Técnico: "soft pause" / feature flag persistente. Para recordarlo: el bot se queda en la oficina con la puerta
 * cerrada; está ahí (lo puedes llamar), pero no atiende a nadie hasta que le dices que abra.
 */

const path = require('path');
const sharedJsonFile = require('../utils/sharedJsonFile');

const STORE_PATH = process.env.BOT_PAUSE_STORE_PATH || path.join(__dirname, '..', 'data', 'bot_pausa.json');

function readAll() {
    try { return JSON.parse(require('fs').readFileSync(STORE_PATH, 'utf8')) || {}; } catch (_) { return {}; }
}
function writeAll(all) {
    const fs = require('fs');
    fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true });
    const tmp = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all, null, 2));
    fs.renameSync(tmp, STORE_PATH);
}

function isPaused(businessKey) {
    if (!businessKey) return false;
    const e = readAll()[businessKey];
    return !!(e && e.paused);
}

function setPaused(businessKey, paused, by = 'lion-platform') {
    if (!businessKey) return false;
    const all = readAll();
    all[businessKey] = { paused: !!paused, at: new Date().toISOString(), by: String(by || '') };
    writeAll(all);
    return true;
}

function getState(businessKey) {
    const e = readAll()[businessKey] || {};
    return { paused: !!e.paused, at: e.at || null, by: e.by || null };
}

module.exports = sharedJsonFile.lockedExports(STORE_PATH, { isPaused, setPaused, getState }, ['setPaused']);
module.exports.STORE_PATH = STORE_PATH;
