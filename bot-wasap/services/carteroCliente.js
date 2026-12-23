'use strict';

/**
 * Cómo un agente le deja un aviso al cartero (21 dic 2026). Ver services/cartero.js.
 *
 * En fácil: en vez de escribirle a Johan directo, el agente le entrega la carta al cartero. Si el cartero no está
 * (apagado, sin CARTERO_URL o sin responder), el agente manda el aviso como siempre: así nunca se pierde nada.
 *
 * Técnico: cliente HTTP con respaldo (fallback) al canal directo. Apagado por defecto: sin CARTERO_URL no cambia nada.
 *
 * Variables: CARTERO_URL (en Oracle http://127.0.0.1:8105), CARTERO_TOKEN (la misma llave que el cartero, opcional).
 */

const TIMEOUT_MS = 5000;

/**
 * @param {{agente: string, prioridad?: 'critico'|'urgente'|'resumen', texto: string, clave?: string}} aviso
 * @param {{ fallback?: (texto: string) => Promise<boolean>, env?: object, fetchImpl?: Function }} [opts]
 * @returns {Promise<{ via: 'cartero'|'directo'|'nada', resultado?: string, ok: boolean }>}
 */
async function avisar(aviso, { fallback, env = process.env, fetchImpl = typeof fetch === 'function' ? fetch : null } = {}) {
    const url = String(env.CARTERO_URL || '').replace(/\/+$/, '');
    if (url && fetchImpl) {
        const ctl = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : null;
        try {
            const res = await fetchImpl(`${url}/aviso`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...(env.CARTERO_TOKEN ? { 'X-Cartero': env.CARTERO_TOKEN } : {}) },
                body: JSON.stringify(aviso),
                ...(ctl ? { signal: ctl.signal } : {})
            });
            const data = await res.json().catch(() => null);
            if (res.ok && data && data.ok) return { via: 'cartero', resultado: data.resultado, ok: true };
        } catch (_) {
            // el cartero no contestó: va directo
        } finally {
            if (timer) clearTimeout(timer);
        }
    }
    if (typeof fallback !== 'function') return { via: 'nada', ok: false };
    let ok = false;
    try { ok = !!(await fallback(aviso.texto)); } catch (_) { ok = false; }
    return { via: 'directo', ok };
}

module.exports = { avisar };
