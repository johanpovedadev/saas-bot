'use strict';

/**
 * @fileoverview Reglas FIJAS del negocio que no decide la IA (versión 2, 29 nov 2026). Se aplican al texto final, justo
 * antes de enviarlo, después de la IA y del redactor: aunque la IA se equivoque, al cliente no le llega.
 *
 * EN FÁCIL: es el "último filtro" antes de que salga el mensaje. Isa (Mundo Helados) pidió que NUNCA se le diga al
 * cliente cuánto se demora el pedido; si un mensaje promete minutos u horas de entrega, esa frase se cambia por la que
 * usa ella: "En lo que demoramos en preparar 😋🥰 y el domi en llegar 🛵".
 *
 * TÉRMINOS: "salvaguarda determinista" (deterministic guardrail): una regla de código, sin IA, que siempre da el mismo
 * resultado. Va DESPUÉS de la IA porque la IA puede fallar y la regla no.
 *
 * La otra regla fija de Isa (la lista completa de toppings siempre) vive en el presentador
 * (handlers/flows/heladeria.agent.presenter.js) y el redactor no la toca (es un mensaje "estructurado").
 */

const FRASE_TIEMPO = 'En lo que demoramos en preparar 😋🥰 y el domi en llegar 🛵';

// Una cantidad de tiempo: "30 minutos", "20 a 30 min", "media hora", "una hora", "1h", "un ratico de 15 min".
const CANTIDAD_TIEMPO = /\b(\d{1,3}(\s*(a|-|y)\s*\d{1,3})?\s*(min(uto)?s?|h(ora)?s?|hrs?)\b|(una|media|dos|tres|un par de)\s+horas?\b|media\s+hora\b)/i;
// Que hable de la entrega / preparación del pedido (no del horario del local).
const DE_ENTREGA = /\b(lleg\w*|demor\w*|tard\w*|entreg\w*|domicil\w*|domi\b|despach\w*|est(a|á|ar[aá]|e)\s+listo|listo\s+en|prepar\w*|envi\w*|te\s+lo\s+(llevamos|mandamos))\b/i;

/** ¿La frase promete un tiempo de entrega? */
function prometeTiempo(frase) {
    return CANTIDAD_TIEMPO.test(frase) && DE_ENTREGA.test(frase);
}

/**
 * Quita de un texto las frases que dicen cuánto se demora el pedido y pone la frase de la dueña (una sola vez).
 * @returns {{ text: string, changed: boolean }}
 */
function sinTiempoDeEntrega(text) {
    if (typeof text !== 'string' || !CANTIDAD_TIEMPO.test(text)) return { text, changed: false };
    // Frases: hasta el punto, signo o salto de línea (los separadores se conservan).
    const partes = text.split(/(?<=[.!?¡¿\n])/);
    let changed = false;
    let puesta = false;
    const out = [];
    for (const p of partes) {
        if (prometeTiempo(p)) {
            changed = true;
            if (!puesta) {
                const inicio = (p.match(/^\s*/) || [''])[0];
                out.push(`${inicio}${FRASE_TIEMPO}.${/\n$/.test(p) ? '\n' : ''}`);
                puesta = true;
            }
            continue;
        }
        out.push(p);
    }
    return { text: changed ? out.join('').replace(/[ \t]+\n/g, '\n').trim() : text, changed };
}

// La pregunta de cantidad del formulario de pasos ("¿Cuántas unidades deseas?" y sus ejemplos).
const PREGUNTA_CANTIDAD = /\n*¿\s*Cu[aá]ntas unidades deseas\??[^\n]*(\n+_Ejemplos:_(\n•[^\n]*)*)?/gi;

/**
 * Quita "¿Cuántas unidades deseas?" cuando el sistema ya puso la cantidad (1) en ese mismo turno: el formulario de pasos
 * la escribe por dentro, pero el cliente no la tiene que contestar (29 nov 2026).
 */
function sinPreguntaDeCantidad(text) {
    if (typeof text !== 'string' || !/unidades deseas/i.test(text)) return { text, changed: false };
    const out = text.replace(PREGUNTA_CANTIDAD, '').trim();
    return { text: out, changed: out !== text };
}

/**
 * Aplica las reglas fijas del plugin a los mensajes del turno (solo textos; imágenes y botones pasan igual).
 * Un mensaje que queda vacío se quita.
 * @param {Array<{content:any, opts:any}>} messages
 * @param {{ sinTiempoDeEntrega?: boolean, sinPreguntaDeCantidad?: boolean }} reglas
 */
function aplicar(messages, reglas = {}) {
    if (!reglas || (!reglas.sinTiempoDeEntrega && !reglas.sinPreguntaDeCantidad)) return messages;
    return messages.map((m) => {
        if (!m || typeof m.content !== 'string') return m;
        let text = m.content;
        let changed = false;
        if (reglas.sinPreguntaDeCantidad) { const r = sinPreguntaDeCantidad(text); text = r.text; changed = changed || r.changed; }
        if (reglas.sinTiempoDeEntrega) { const r = sinTiempoDeEntrega(text); text = r.text; changed = changed || r.changed; }
        return changed ? { ...m, content: text } : m;
    }).filter((m) => !(m && typeof m.content === 'string' && !m.content.trim()));
}

module.exports = { aplicar, sinTiempoDeEntrega, sinPreguntaDeCantidad, prometeTiempo, FRASE_TIEMPO };
