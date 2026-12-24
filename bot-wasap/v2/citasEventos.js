'use strict';

/**
 * @fileoverview Lo que pasó en el día con las citas (demo odontología, 20 dic 2026): con esto se arma el reporte diario
 * del dueño ("hoy el asistente agendó 4 citas, movió 1, canceló 1, hubo 1 urgencia").
 *
 * EN FÁCIL: es la libreta donde la recepción apunta cada cosa que hizo. Solo apunta QUÉ pasó (agendó, canceló…), con
 * el nombre, el servicio y la hora. NUNCA lo que escribió el paciente: datos de salud no se guardan (Ley 1581 de 2012 y
 * ADR-014 del repo: los registros guardan tipos de evento, no textos).
 *
 * Técnico: registro de eventos (event log) por negocio en un JSON compartido entre procesos (utils/sharedJsonFile) con
 * candado. Se guardan los últimos 45 días. En pruebas, sin CITAS_EVENTS_STORE_PATH, vive solo en memoria.
 */

const path = require('path');
const sharedJsonFile = require('../utils/sharedJsonFile');

const KEEP_DAYS = 45;
const TIPOS = new Set(['agendo', 'reagendo', 'cancelo', 'confirmo', 'no_viene', 'urgencia', 'paso_consultorio', 'sin_respuesta', 'demo_visita', 'recordatorio']);

let memory = {};

function isTestProcess() {
    const main = (require.main && require.main.filename) || '';
    return process.env.NODE_ENV === 'test' || /(^|[\\/])(test_[^\\/]*|[^\\/]*\.test)\.js$/.test(main);
}

function storePath() {
    if (process.env.CITAS_EVENTS_STORE_PATH) return process.env.CITAS_EVENTS_STORE_PATH;
    if (isTestProcess()) return null;
    return path.join(__dirname, '..', 'data', 'citas_eventos.json');
}

function readAll(file) {
    if (!file) return memory;
    const r = sharedJsonFile.readJson(file);
    return r.ok && r.data ? r.data : {};
}

function writeAll(file, data) {
    if (!file) { memory = data; return; }
    sharedJsonFile.writeJsonAtomic(file, data);
}

/**
 * Apunta un evento. `detalle` es corto y lo arma el programa (servicio y hora), nunca el texto del paciente.
 * @param {string} businessKey
 * @param {string} tipo
 * @param {{jid?:string, nombre?:string, detalle?:string}} data
 */
function record(businessKey, tipo, { jid = '', nombre = '', detalle = '' } = {}, now = new Date()) {
    if (!businessKey || !TIPOS.has(tipo)) return;
    const file = storePath();
    const run = () => {
        const all = readAll(file);
        const list = Array.isArray(all[businessKey]) ? all[businessKey] : [];
        const limit = now.getTime() - KEEP_DAYS * 24 * 3600 * 1000;
        const kept = list.filter((e) => new Date(e.at).getTime() >= limit);
        kept.push({ tipo, at: now.toISOString(), jid: String(jid || ''), nombre: String(nombre || '').slice(0, 60), detalle: String(detalle || '').slice(0, 120) });
        writeAll(file, { ...all, [businessKey]: kept });
    };
    try {
        if (file) sharedJsonFile.withFileLock(file, run); else run();
    } catch (_) { /* nunca rompe la conversación por no poder apuntar */ }
}

/** Eventos de un negocio desde `since` (Date). */
function since(businessKey, sinceDate) {
    const list = readAll(storePath())[businessKey] || [];
    return list.filter((e) => new Date(e.at) >= sinceDate);
}

/** Solo pruebas. */
function _reset() { memory = {}; }

module.exports = { record, since, TIPOS, _reset };
