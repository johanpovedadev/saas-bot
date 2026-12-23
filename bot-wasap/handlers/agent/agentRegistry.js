'use strict';

/**
 * @fileoverview Qué agente de IA (si alguno) atiende al negocio de ESTE proceso.
 *
 * Cada negocio tiene su propio plugin del núcleo genérico (handlers/agent/cartAgent.core.js) y su propio interruptor
 * en el .env del negocio. Con el interruptor apagado no se hace ni el `require` del módulo: el flujo es el de reglas de
 * siempre. Para sumar un negocio: una línea en AGENTS (negocio -> variable de entorno -> módulo).
 *
 * RECEPCIONISTA v2 (27 nov 2026): sirve para CUALQUIER negocio, sin línea nueva aquí: basta RECEPCIONISTA_AI_AGENT=1 en
 * el .env del negocio y su ficha en config/fichas/<negocio>.json. Los negocios con agente propio (heladería,
 * pescadería) tienen prioridad.
 *
 * CITAS 1:1 (demo odontología, 20 dic 2026): igual de genérico. CITAS_AI_AGENT=1 y la ficha con su sección "citas"
 * (servicios con duración y profesional, horario por día). Va antes que la Recepcionista: un negocio de citas agenda de
 * verdad, la Recepcionista solo anota encargos.
 */

const settingsStore = require('../../services/settingsStore');

const AGENTS = {
    heladeria: { flagEnv: 'HELADERIA_AI_AGENT', module: '../flows/heladeria.agent' },
    pescaderia: { flagEnv: 'PESCADERIA_AI_AGENT', module: '../flows/pescaderia.agent' },
    // Bri Pilates (1 dic 2026): un solo agente para nuevas y clientas, en el número de Bri.
    pilates_clientas: { flagEnv: 'PILATES_AI_AGENT', module: '../flows/pilates.agent' }
};

/** @returns {Object|null} el módulo del agente si el negocio de este proceso lo tiene encendido; si no, null. */
const RECEPCIONISTA = { flagEnv: 'RECEPCIONISTA_AI_AGENT', module: '../../v2/recepcionista.agent' };
const CITAS = { flagEnv: 'CITAS_AI_AGENT', module: '../../v2/citas.agent' };

function active() {
    const entry = AGENTS[process.env.BUSINESS_KEY];
    // Interruptor de Lion Platform (29 nov 2026): si el dueño prendió o apagó la IA en el panel, eso manda sobre el
    // .env. Prendida sin agente propio = la Recepcionista v2 (necesita ficha). Nunca tocada = lo del .env, como siempre.
    const fromPanel = settingsStore.aiEnabled();
    if (fromPanel === false) return null;
    // Prendida desde el panel en un negocio de citas: la recepción de citas (no la Recepcionista de encargos).
    if (fromPanel === true) return require(entry ? entry.module : process.env[CITAS.flagEnv] === '1' ? CITAS.module : RECEPCIONISTA.module);
    if (entry && process.env[entry.flagEnv] === '1') return require(entry.module);
    if (process.env[CITAS.flagEnv] === '1') return require(CITAS.module);
    if (process.env[RECEPCIONISTA.flagEnv] === '1') return require(RECEPCIONISTA.module);
    return null;
}

module.exports = { active, AGENTS, RECEPCIONISTA, CITAS };
