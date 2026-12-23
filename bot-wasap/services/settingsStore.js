'use strict';

/**
 * @fileoverview Configuración del negocio editable desde Lion Platform (29 nov 2026, pedido de Johan: "pasar lo que
 * teníamos en saas-bot al CRM, que desde ahí se puedan cambiar los números y demás; cada dueño la suya y yo como súper
 * admin todas").
 *
 * EN FÁCIL: antes, para cambiar a quién le llegan los pedidos o un precio, había que editar un archivo del código y
 * reiniciar el bot. Ahora el dueño lo cambia en Lion Platform, Lion Platform se lo pasa al bot y el bot lo anota en
 * este "cuaderno" (data/business_settings.json). El bot lee primero el cuaderno y, si algo no está anotado ahí, usa
 * lo del archivo de siempre. Así nada se rompe en un negocio que nunca tocó el panel.
 *
 * TÉRMINOS: esto es una "capa de sobrescritura" (override / overlay): un valor guardado aquí PISA al del config
 * estático (config/businesses/<negocio>.json o la ficha), sin borrarlo. Mismo patrón que services/hoursStore.js.
 *
 * Qué se guarda por negocio (todas las secciones son opcionales):
 *   numbers:  { business: [...], orders: [...], safetyNet: [...] }  números (solo dígitos) que reciben los avisos
 *   business: { nombre, direccion, barrio, ciudad, pagos: [...], domicilio_costo, reglas: [...] }  datos para la IA
 *   ai:       { enabled: true|false }   prender/apagar el agente de IA sin tocar el .env
 *   products: [{ nombre, precio, categoria, nota, disponible }]  catálogo (solo negocios con catálogo "web")
 */

const path = require('path');
const { logger } = require('../utils/logger');
const sharedJsonFile = require('../utils/sharedJsonFile');

const STORE_PATH = process.env.SETTINGS_STORE_PATH || path.join(__dirname, '..', 'data', 'business_settings.json');

function readAll() {
    const r = sharedJsonFile.readJson(STORE_PATH);
    if (!r.ok) {
        logger.error(`settingsStore: archivo corrupto (se guardó copia .corrupt-*): ${r.error && r.error.message}`);
        return {};
    }
    return r.data || {};
}

/** @returns {Object|null} lo guardado para el negocio, o null si nunca se tocó desde el panel. */
function get(businessKey = process.env.BUSINESS_KEY) {
    if (!businessKey) return null;
    return readAll()[businessKey] || null;
}

/**
 * Guarda las secciones que vengan (numbers, business, ai, products); las que no vengan quedan como estaban.
 * Cada sección se reemplaza completa (el panel siempre manda la sección entera), así borrar un número sí se borra.
 */
function update(businessKey, patch = {}, { by } = {}) {
    if (!businessKey) return null;
    const all = readAll();
    const current = all[businessKey] || {};
    for (const section of ['numbers', 'business', 'ai', 'products']) {
        if (patch[section] !== undefined) current[section] = patch[section];
    }
    current.updatedAt = new Date().toISOString();
    if (by) current.updatedBy = String(by).slice(0, 120);
    all[businessKey] = current;
    try {
        sharedJsonFile.writeJsonAtomic(STORE_PATH, all);
    } catch (e) {
        logger.error(`settingsStore: error escribiendo: ${e.message}`);
        throw e;
    }
    return current;
}

/** Números guardados para un rol ('business' | 'orders' | 'safetyNet') como JIDs, o null si no hay (usar el config). */
function numbersFor(role, businessKey = process.env.BUSINESS_KEY) {
    const s = get(businessKey);
    const list = s && s.numbers && s.numbers[role];
    if (!Array.isArray(list) || list.length === 0) return null;
    return list.map((n) => `${String(n).replace(/\D/g, '')}@c.us`).filter((j) => j.length > 7);
}

/** true/false si el panel prendió o apagó la IA; null si nunca la tocó (manda el .env). */
function aiEnabled(businessKey = process.env.BUSINESS_KEY) {
    const s = get(businessKey);
    return s && s.ai && typeof s.ai.enabled === 'boolean' ? s.ai.enabled : null;
}

// update lee-modifica-escribe: candado entre procesos (todos los bots comparten el archivo), como hoursStore.
module.exports = sharedJsonFile.lockedExports(STORE_PATH, { get, update, numbersFor, aiEnabled, STORE_PATH }, ['update']);
