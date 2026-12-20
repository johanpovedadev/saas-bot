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
// Vencimientos de los silencios con tiempo (20 dic 2026), en un archivo aparte con la misma forma por negocio
// ({ negocio: { jid: epochMs } }): así muted_chats.json sigue teniendo solo llaves de negocio con su arreglo de jids,
// como lo leen el panel, Lion Platform y la prueba de aislamiento. Se escribe solo dentro del candado de STORE_PATH.
const UNTIL_PATH = process.env.MUTED_UNTIL_STORE_PATH || STORE_PATH.replace(/\.json$/, '') + '_hasta.json';

function readUntil() {
    if (!fs.existsSync(UNTIL_PATH)) return {};
    const r = sharedJsonFile.readJson(UNTIL_PATH);
    return r.ok && r.data && typeof r.data === 'object' ? r.data : {};
}

function writeUntil(data) {
    try { sharedJsonFile.writeJsonAtomic(UNTIL_PATH, data); } catch (e) { logger.error(`mutedStore: error escribiendo vencimientos: ${e.message}`); }
}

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
 * desilencie, como siempre. Los vencimientos van en un archivo aparte (UNTIL_PATH).
 */
function muteChat(businessKey, jid, untilMs) {
    if (!businessKey || !jid) return;
    const all = readAll();
    if (!Array.isArray(all[businessKey])) all[businessKey] = [];
    if (!all[businessKey].includes(jid)) {
        all[businessKey].push(jid);
        writeAll(all);
    }
    const hasta = readUntil();
    const biz = hasta[businessKey] || {};
    if (Number.isFinite(untilMs) && untilMs > 0) {
        if (biz[jid] !== untilMs) { biz[jid] = untilMs; hasta[businessKey] = biz; writeUntil(hasta); }
    } else if (biz[jid] !== undefined) {
        delete biz[jid]; hasta[businessKey] = biz; writeUntil(hasta); // silenciar sin tiempo quita un vencimiento anterior
    }
}

/**
 * Desilencia un chat. Devuelve true si estaba silenciado (y se quitó),
 * false si no estaba.
 */
function unmuteChat(businessKey, jid) {
    if (!businessKey || !jid) return false;
    const all = readAll();
    const list = all[businessKey];
    const hasta = readUntil();
    if (hasta[businessKey] && hasta[businessKey][jid] !== undefined) { delete hasta[businessKey][jid]; writeUntil(hasta); }
    if (!Array.isArray(list) || !list.includes(jid)) return false;
    all[businessKey] = list.filter(x => x !== jid);
    writeAll(all);
    return true;
}

/** Vencimiento (epoch ms) de un silencio con tiempo, o null si no tiene. */
function mutedUntil(businessKey, jid, hasta = readUntil()) {
    const v = hasta[businessKey] && hasta[businessKey][jid];
    return Number.isFinite(v) ? v : null;
}

function isMuted(businessKey, jid, now = Date.now()) {
    if (!businessKey || !jid) return false;
    const all = readAll();
    if (!(Array.isArray(all[businessKey]) && all[businessKey].includes(jid))) return false;
    const until = mutedUntil(businessKey, jid);
    return until === null || until > now; // vencido = el bot vuelve a atender solo
}

function listMuted(businessKey, now = Date.now()) {
    const all = readAll();
    if (!Array.isArray(all[businessKey])) return [];
    const hasta = readUntil();
    return all[businessKey].filter((jid) => { const u = mutedUntil(businessKey, jid, hasta); return u === null || u > now; });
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
