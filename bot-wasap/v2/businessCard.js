'use strict';

/**
 * @fileoverview La FICHA del negocio: todo lo que la Recepcionista (versión 2) necesita saber, en un archivo de datos.
 *
 * EN FÁCIL: en vez de programar un bot para cada negocio (la heladería tiene ~1.500 líneas propias), el negocio se
 * describe en una ficha: qué vende y a qué precio, horario, domicilios, pagos, preguntas frecuentes y el tono. La IA lee
 * la ficha y atiende. Negocio nuevo = ficha nueva (sale de una foto de la lista de precios), sin escribir código.
 *
 * TÉRMINOS: esto es "configuración en vez de código" y la ficha es la "base de conocimiento" (knowledge base) del
 * agente. JSON = el formato del archivo (llaves y valores, como un formulario).
 *
 * Dónde vive: config/fichas/<BUSINESS_KEY>.json (o la ruta de FICHA_PATH). Ejemplo: config/fichas/ejemplo-panaderia.json.
 */

const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'config', 'fichas');  // las fichas siguen en config/ (son datos, no código)

function cop(n) {
    const v = Math.round(Number(n));
    return Number.isFinite(v) ? `$${v.toLocaleString('es-CO').replace(/,/g, '.')}` : '';
}

/** Revisa la ficha: lo mínimo para atender sin inventar. Devuelve la lista de problemas (vacía = está bien). */
function validate(card) {
    const errors = [];
    if (!card || typeof card !== 'object') return ['la ficha está vacía o no es un objeto'];
    if (!String(card.negocio || '').trim()) errors.push('falta "negocio" (el nombre)');
    if (!Array.isArray(card.productos) || card.productos.length === 0) errors.push('falta "productos" (al menos uno, con nombre y precio)');
    (card.productos || []).forEach((p, i) => {
        if (!p || !String(p.nombre || '').trim()) errors.push(`producto ${i + 1} sin nombre`);
        if (p && p.precio !== undefined && p.precio !== null && !Number.isFinite(Number(p.precio))) errors.push(`producto "${p.nombre}" con precio que no es número`);
    });
    if (!String(card.horario || '').trim()) errors.push('falta "horario"');
    return errors;
}

const cache = new Map();

/** Lee el archivo de la ficha (con caché por fecha de modificación). null si no existe. */
function loadFile(full) {
    let stat;
    try { stat = fs.statSync(full); } catch (_) { return null; }
    const hit = cache.get(full);
    if (hit && hit.mtimeMs === stat.mtimeMs) return hit.card;
    const card = JSON.parse(fs.readFileSync(full, 'utf8'));
    cache.set(full, { mtimeMs: stat.mtimeMs, card });
    return card;
}

/**
 * Pone encima de la ficha lo que el dueño cambió en Lion Platform (services/settingsStore.js, 29 nov 2026): datos del
 * negocio, reglas y, si el catálogo es "web", los productos. Lo que no cambió en el panel queda como en el archivo.
 * Devuelve una copia: nunca modifica la ficha en caché.
 */
function withPanel(card, saved) {
    if (!saved) return card;
    const out = JSON.parse(JSON.stringify(card || {}));
    const b = saved.business || {};
    if (b.nombre) out.negocio = b.nombre;
    for (const k of ['direccion', 'barrio', 'ciudad', 'horario']) if (b[k]) out[k] = b[k];
    if (Array.isArray(b.pagos) && b.pagos.length) out.pagos = b.pagos;
    if (b.domicilio_costo !== undefined && b.domicilio_costo !== null && b.domicilio_costo !== '') {
        out.domicilios = { ...(out.domicilios || {}), hace: true, costo: Number(b.domicilio_costo) };
    }
    if (Array.isArray(b.reglas)) out.reglas = b.reglas.filter((r) => String(r || '').trim());
    if (Array.isArray(saved.products) && saved.products.length) out.productos = saved.products;
    return out;
}

/** Horario en texto a partir del horario editable (hoursStore) o del config, para fichas armadas desde el panel. */
function hoursText(businessKey) {
    try {
        const stored = require('../services/hoursStore').getHours(businessKey) || {};
        const staticHours = (require('../config/env.loader').business || {}).hours || {};
        const wd = stored.weekday || staticHours.weekday;
        const we = stored.weekend || staticHours.weekend;
        const parts = [];
        if (wd && wd.open) parts.push(`Lunes a viernes de ${wd.open} a ${wd.close}`);
        if (we && we.open) parts.push(`sábados y domingos de ${we.open} a ${we.close}`);
        return parts.join('; ');
    } catch (_) {
        return '';
    }
}

/**
 * Carga la ficha del negocio con los cambios del panel encima. Un negocio nuevo puede no tener archivo: si en el panel
 * ya tiene nombre y productos, la ficha se arma solo con eso.
 */
/**
 * Datos privados del negocio que NO van al repo (es público): datos de pago, correos, enlaces internos. Viven en el
 * servidor en config/fichas/<negocio>.privado.json (ignorado por git) y se suman a la ficha: "pagos" y "enlaces" se
 * agregan; "reglas" y "extra" se suman a los de la ficha; "reporte_valor" (28 dic 2026) se mezcla con el de la ficha.
 * (2 dic 2026, datos de pago de Bri Pilates.)
 */
function withPrivate(card, full) {
    if (!card) return card;
    const priv = loadFile(full.replace(/\.json$/, '.privado.json'));
    if (!priv) return card;
    const out = { ...card };
    if (Array.isArray(priv.pagos) && priv.pagos.length) out.pagos = priv.pagos;
    if (priv.enlaces && typeof priv.enlaces === 'object') out.enlaces = { ...(card.enlaces || {}), ...priv.enlaces };
    if (Array.isArray(priv.reglas)) out.reglas = [...(card.reglas || []), ...priv.reglas];
    if (priv.extra) out.extra = [card.extra, priv.extra].filter(Boolean).join(' ');
    // 28 dic 2026: cuánto vale una cita, para la línea de plata del reporte semanal (services/valorAgente.js). Va en el
    // .privado.json cuando el negocio no quiere su precio en el repo público (Bri da sus valores en persona).
    if (priv.reporte_valor && typeof priv.reporte_valor === 'object') out.reporte_valor = { ...(card.reporte_valor || {}), ...priv.reporte_valor };
    return out;
}

function load(businessKey = process.env.BUSINESS_KEY, file = process.env.FICHA_PATH) {
    const full = file || path.join(DIR, `${businessKey}.json`);
    const fromFile = withPrivate(loadFile(full), full);
    const saved = settingsStore().get(businessKey);
    if (!fromFile && !(saved && saved.business && saved.business.nombre && Array.isArray(saved.products) && saved.products.length)) return null;
    const card = withPanel(fromFile || {}, saved);
    if (!String(card.horario || '').trim()) card.horario = hoursText(businessKey);
    const problems = validate(card);
    if (problems.length) throw new Error(`Ficha ${path.basename(full)} incompleta: ${problems.join('; ')}`);
    return card;
}

/**
 * De dónde salen los productos del negocio. "sheet": de la hoja de cálculo / backend de siempre (Mundo Helados, el
 * restaurante): en el panel se ven pero se cambian en el Sheet. "web": se editan en Lion Platform (negocios nuevos).
 * Se decide así: lo que diga "catalog_source" en config/businesses/<negocio>.json; si no dice, "web" si el negocio
 * tiene ficha y "sheet" si no (los negocios viejos sin ficha leen su catálogo del backend).
 */
function catalogSource(businessKey = process.env.BUSINESS_KEY) {
    try {
        const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'businesses', `${businessKey}.json`), 'utf8'));
        if (raw.catalog_source === 'sheet' || raw.catalog_source === 'web') return raw.catalog_source;
    } catch (_) { /* sin JSON del negocio: se decide por la ficha */ }
    return fs.existsSync(path.join(DIR, `${businessKey}.json`)) ? 'web' : 'sheet';
}

// Perezoso: businessCard se usa en pruebas con stores falsos y no debe crear el archivo del panel al cargarse.
function settingsStore() { return require('../services/settingsStore'); }

/** Una línea por producto: "Pan rollo | $1.000 | Panes | nota". También es la fuente de verdad para validar precios. */
function productLines(card) {
    return (card.productos || []).map((p) => [
        p.nombre,
        p.precio !== undefined && p.precio !== null ? cop(p.precio) : 'precio: consultar',
        p.categoria || '',
        p.disponible === false ? 'AGOTADO' : '',
        p.nota || ''
    ].filter(Boolean).join(' | '));
}

/** La ficha como texto para la IA. Todo lo que no esté aquí, el bot NO lo sabe. */
function describe(card) {
    const lines = [];
    lines.push(`NEGOCIO: ${card.negocio}${card.tipo ? ` (${card.tipo})` : ''}`);
    if (card.ciudad || card.direccion) lines.push(`UBICACIÓN: ${[card.direccion, card.barrio, card.ciudad].filter(Boolean).join(', ')}`);
    lines.push(`HORARIO: ${card.horario}`);
    const d = card.domicilios || {};
    // "aplica": false = negocio de servicios (p. ej. un estudio de pilates): ni domicilios ni encargos en la ficha.
    if (d.aplica === false) { /* no aplica */ } else if (d.hace === false) lines.push('DOMICILIOS: no hace domicilios (solo para recoger en el local).');
    else if (d.hace) lines.push(`DOMICILIOS: sí${d.zonas ? `; zonas: ${d.zonas}` : ''}${d.costo !== undefined ? `; costo: ${typeof d.costo === 'number' ? cop(d.costo) : d.costo}` : ''}${d.minimo ? `; pedido mínimo: ${typeof d.minimo === 'number' ? cop(d.minimo) : d.minimo}` : ''}${d.tiempo ? `; tiempo: ${d.tiempo}` : ''}`);
    else lines.push('DOMICILIOS: (sin dato: no lo afirmes, dile que le confirmas)');
    if (Array.isArray(card.pagos) && card.pagos.length) lines.push(`PAGOS: ${card.pagos.join(', ')}`);
    const e = card.encargos || {};
    if (e.aplica === false) { /* no aplica */ } else if (e.acepta === false) lines.push('ENCARGOS: no recibe encargos por WhatsApp.');
    else lines.push(`ENCARGOS: sí${e.anticipacion ? `; con anticipación: ${e.anticipacion}` : ''}${e.nota ? `; ${e.nota}` : ''}`);
    if (card.enlaces && typeof card.enlaces === 'object') {
        const en = Object.entries(card.enlaces).filter(([, v]) => String(v || '').trim());
        if (en.length) lines.push(`ENLACES: ${en.map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join(' | ')}`);
    }
    lines.push(card.titulo_productos ? `${card.titulo_productos} (nombre | precio | categoría | nota):` : 'PRODUCTOS (nombre | precio | categoría | nota):');
    for (const l of productLines(card)) lines.push(`- ${l}`);
    if (Array.isArray(card.preguntas_frecuentes) && card.preguntas_frecuentes.length) {
        lines.push('PREGUNTAS FRECUENTES:');
        for (const f of card.preguntas_frecuentes) lines.push(`- ${f.pregunta} → ${f.respuesta}`);
    }
    if (card.extra) lines.push(`OTROS DATOS: ${card.extra}`);
    if (Array.isArray(card.reglas) && card.reglas.length) {
        lines.push('REGLAS DEL NEGOCIO (las puso el dueño: cúmplelas siempre):');
        for (const r of card.reglas) lines.push(`- ${r}`);
    }
    return lines.join('\n');
}

/** Busca productos de la ficha por nombre (sin tildes ni mayúsculas) para calcular el valor de un encargo. */
function findProduct(card, name) {
    const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    const q = norm(name);
    if (!q) return null;
    const list = card.productos || [];
    return list.find((p) => norm(p.nombre) === q)
        || list.find((p) => norm(p.nombre).includes(q) || q.includes(norm(p.nombre)))
        || null;
}

module.exports = { load, validate, describe, productLines, findProduct, cop, catalogSource, withPanel, DIR };
