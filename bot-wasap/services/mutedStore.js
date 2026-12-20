'use strict';

/**
 * Registro compartido (entre TODOS los procesos: bots + el panel web) de qué
 * chats están silenciados por negocio. El silenciado en memoria
 * (ctx.mutedChats, per-proceso) sigue siendo la ruta rápida para el bot que
 * ya está corriendo; este archivo es lo que permite que OTRO proceso (el
 * panel web) también pueda silenciar/desilenciar y que el bot en vivo lo
 * respete — mismo patrón que botRegistry.js para bot_owners.json.
 */

const path = require('path');
const fs = require('fs');
const { logger } = require('../utils/logger');
const sharedJsonFile = require('../utils/sharedJsonFile');

const STORE_PATH = process.env.MUTED_STORE_PATH || path.join(__dirname, '..', 'data', 'muted_chats.json');

function readAll() {
    const r = sharedJsonFile.readJson(STORE_PATH);
    if (!r.ok) {
        logger.error(`mutedStore: archivo corrupto (se guardó copia .corrupt-*): ${r.error && r.error.message}`);
        return {};
    }
    return r.data;
}

function writeAll(data) {
    try {
        sharedJsonFile.writeJsonAtomic(STORE_PATH, data);
    } catch (e) {
        logger.error(`mutedStore: error escribiendo registro: ${e.message}`);
    }
}

/**
 * Silencia un chat para un negocio. Idempotente (repetir no hace nada raro).
 * untilMs (opcional, 20 dic 2026, asistente de Bri): hasta cuándo (epoch ms). Sin él, silenciado hasta que se
 * desilencie, como siempre. Los vencimientos van aparte (all._hasta[negocio][jid]) para que la lista de cada negocio
 * siga siendo un arreglo de jids, como la leen el panel y Lion Platform.
 */
function muteChat(businessKey, jid, untilMs) {
    if (!businessKey || !jid) return;
    const all = readAll();
    if (!Array.isArray(all[businessKey])) all[businessKey] = [];
    let changed = false;
    if (!all[businessKey].includes(jid)) { all[businessKey].push(jid); changed = true; }
    const hasta = (all._hasta && typeof all._hasta === 'object') ? all._hasta : {};
    const biz = hasta[businessKey] || {};
    if (Number.isFinite(untilMs) && untilMs > 0) {
        if (biz[jid] !== untilMs) { biz[jid] = untilMs; changed = true; }
    } else if (biz[jid] !== undefined) {
        delete biz[jid]; changed = true; // silenciar sin tiempo quita un vencimiento anterior
    }
    hasta[businessKey] = biz;
    all._hasta = hasta;
    if (changed) writeAll(all);
}

/**
 * Desilencia un chat. Devuelve true si estaba silenciado (y se quitó),
 * false si no estaba.
 */
function unmuteChat(businessKey, jid) {
    if (!businessKey || !jid) return false;
    const all = readAll();
    const list = all[businessKey];
    if (all._hasta && all._hasta[businessKey]) delete all._hasta[businessKey][jid];
    if (!Array.isArray(list) || !list.includes(jid)) return false;
    all[businessKey] = list.filter(x => x !== jid);
    writeAll(all);
    return true;
}

/** Vencimiento (epoch ms) de un silencio con tiempo, o null si no tiene. */
function mutedUntil(businessKey, jid, all = readAll()) {
    const v = all._hasta && all._hasta[businessKey] && all._hasta[businessKey][jid];
    return Number.isFinite(v) ? v : null;
}

function isMuted(businessKey, jid, now = Date.now()) {
    if (!businessKey || !jid) return false;
    const all = readAll();
    if (!(Array.isArray(all[businessKey]) && all[businessKey].includes(jid))) return false;
    const until = mutedUntil(businessKey, jid, all);
    return until === null || until > now; // vencido = el bot vuelve a atender solo
}

function listMuted(businessKey, now = Date.now()) {
    const all = readAll();
    if (!Array.isArray(all[businessKey])) return [];
    return all[businessKey].filter((jid) => { const u = mutedUntil(businessKey, jid, all); return u === null || u > now; });
}

// Las operaciones que leen-modifican-escriben van con candado entre procesos
// (varios bots comparten este archivo) - ver utils/sharedJsonFile.js.
module.exports = sharedJsonFile.lockedExports(STORE_PATH, {
    muteChat,
    unmuteChat,
    isMuted,
    listMuted,
    mutedUntil
}, ['muteChat', 'unmuteChat']);
