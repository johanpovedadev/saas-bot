'use strict';

/**
 * Las dos versiones de Leo (Johan, 28 dic 2026: "vamos a manejar dos versiones, la de normal que manejamos ahorita
 * y la de agente. La de agente va a ser paga").
 *
 *  - normal: Leo tal como está hoy. Plan Gratis = menús y parser sin IA; con los 15 días de IA gratis la IA elige
 *    UNA herramienta por mensaje (financeAi.interpret). Nada de esto cambia.
 *  - agente: la versión paga. La IA conversa en lenguaje natural, primero CONSULTA los datos reales del usuario
 *    (saldo, gastos, meta, movimientos, préstamos) y después actúa o responde (services/financeAgent.js).
 *
 * Quién es pago: el plan que asigna el administrador con /set_tier (basic o master con vigencia). Es la misma
 * fuente de verdad que ya decide el cupo de IA (financeAdmin.isPremium). Los 15 días de IA gratis NO son plan pago:
 * siguen en la versión normal (decisión por defecto, Johan puede cambiarla).
 *
 * Interruptor LEO_AGENTE_PAGO en .env.finance (por defecto APAGADO, nadie cambia de versión):
 *   (vacío) / 0 / off  → todos en la versión normal, como hoy.
 *   admin              → solo el administrador (Johan) usa el agente, para probarlo en la vida real.
 *   1 / on / pago      → el administrador y los usuarios con plan pago usan el agente.
 */

const EDITION = Object.freeze({ NORMAL: 'normal', AGENT: 'agente' });
const MODE = Object.freeze({ OFF: 'off', ADMIN: 'admin', PAID: 'pago' });

const PAID_VALUES = new Set(['1', 'on', 'si', 'sí', 'true', 'pago']);

/** El interruptor leído del entorno: 'off', 'admin' o 'pago'. Cualquier otra cosa es 'off'. */
function agentMode(env = process.env) {
    const v = String((env && env.LEO_AGENTE_PAGO) || '').trim().toLowerCase();
    if (v === MODE.ADMIN) return MODE.ADMIN;
    if (PAID_VALUES.has(v)) return MODE.PAID;
    return MODE.OFF;
}

/**
 * La versión de Leo para un usuario. Función pura: recibe lo que ya se sabe del usuario.
 * @param {{ isAdmin: boolean, isPaid: boolean }} user  isPaid = plan basic/master vigente (no la prueba de 15 días)
 * @returns {'normal'|'agente'}
 */
function editionFor(user, env = process.env) {
    const { isAdmin = false, isPaid = false } = user || {};
    const mode = agentMode(env);
    if (mode === MODE.ADMIN) return isAdmin ? EDITION.AGENT : EDITION.NORMAL;
    if (mode === MODE.PAID) return (isAdmin || isPaid) ? EDITION.AGENT : EDITION.NORMAL;
    return EDITION.NORMAL;
}

/** Una línea para el administrador: qué versión tiene un usuario y por qué. */
function describe(user, env = process.env) {
    const edition = editionFor(user, env);
    const mode = agentMode(env);
    const who = user && user.isAdmin ? 'administrador' : (user && user.isPaid ? 'plan pago' : 'sin plan pago');
    return `Versión de Leo: ${edition} (${who}; LEO_AGENTE_PAGO=${mode})`;
}

module.exports = { EDITION, MODE, agentMode, editionFor, describe };
