'use strict';

/**
 * Inventario del negocio en la versión paga de Leo (Johan, 28 dic 2026: "es una mamera ponerse uno a grabar iPhone 12,
 * iPhone 13, color azul... si podemos hacer que Leo haga esa parte de los inventarios, puede que la gente le guste").
 *
 * En fácil: el negocio tiene una lista de productos con cuántos hay. La persona escribe o manda un audio como
 * "llegaron 3 iPhone 13 azules a 1.200.000" o "vendí 1 iPhone 13 azul" y Leo suma o resta, dice qué queda y avisa
 * cuando algo se está acabando. Antes de restar revisa que sí haya (primero revisar, después actuar).
 * Técnico: funciones puras sobre `fin.business.inventory` (cifrado con el resto de `fin.business`). La IA solo extrae
 * producto, variante, cantidad y precio; el programa ancla cada dato al mensaje y hace la cuenta.
 *
 * Revisado: el módulo Django `inventario/` del repo es un esqueleto vacío (Producto sin campos), así que no sirve.
 *
 * Producto: { id, businessId, nombre, variante, cantidad, costo, precio, minimo, updatedAt }
 */

const DEFAULT_MIN = 1;                  // "se está acabando" = queda 1 o menos, si no le puso otro mínimo
const MAX_QTY = 100000;
const MAX_ITEMS = 1000;
const MAX_LIST = 15;

const WORD_NUMBERS = { un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, quince: 15, veinte: 20 };

function plain(text) {
    return String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function words(text) {
    return plain(text).match(/[a-z0-9ñ]+/g) || [];
}

/** "azules" → "azul", "negros" → "negro": para comparar sin plurales. */
function stem(word) {
    if (word.length > 4 && word.endsWith('es')) return word.slice(0, -2);
    if (word.length > 3 && word.endsWith('s')) return word.slice(0, -1);
    return word;
}

function newId(now) {
    return `${now}_${Math.random().toString(36).slice(2, 7)}`;
}

function cleanLabel(text) {
    return String(text || '').replace(/[*_`~\n\r]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
}

/** ¿Cada palabra de la IA salió del mensaje (sin importar plurales)? Así no inventa un producto ni un color. */
function groundedLabel(text, label) {
    const source = new Set(words(text).map(stem));
    const ws = words(label).map(stem);
    if (ws.length === 0) return '';
    return ws.every((w) => source.has(w)) ? cleanLabel(label) : '';
}

/** ¿La cantidad está en el mensaje, en cifras ("3") o en letras ("tres")? */
function groundedQty(text, qty) {
    const n = Math.round(Number(qty));
    if (!Number.isFinite(n) || n <= 0 || n > MAX_QTY) return 0;
    const ws = words(text);
    if (ws.includes(String(n))) return n;
    if (ws.some((w) => WORD_NUMBERS[w] === n)) return n;
    return 0;
}

function list(fin) {
    const b = fin.business || (fin.business = {});
    if (!Array.isArray(b.inventory)) b.inventory = [];
    return b.inventory;
}

function itemsOf(fin, businessId) {
    return list(fin).filter((i) => i.businessId === businessId);
}

function keyOf(nombre, variante) {
    return [...words(nombre), ...words(variante)].map(stem).join(' ');
}

/** Productos que coinciden con lo que dijo: todas sus palabras están en el producto (nombre + variante). */
function findItems(fin, businessId, nombre, variante) {
    const wanted = [...words(nombre), ...words(variante)].map(stem);
    if (wanted.length === 0) return [];
    const items = itemsOf(fin, businessId);
    const exact = items.filter((i) => keyOf(i.nombre, i.variante) === wanted.join(' '));
    if (exact.length) return exact;
    return items.filter((i) => {
        const have = new Set(keyOf(i.nombre, i.variante).split(' '));
        return wanted.every((w) => have.has(w));
    });
}

function label(item) {
    return item.variante ? `${item.nombre} ${item.variante}` : item.nombre;
}

function isLow(item) {
    return item.cantidad <= (Number.isFinite(item.minimo) ? item.minimo : DEFAULT_MIN);
}

function lowLine(item) {
    if (item.cantidad <= 0) return `⚠️ Se acabó *${label(item)}*.`;
    return isLow(item) ? `⚠️ Te ${item.cantidad === 1 ? 'queda 1' : `quedan ${item.cantidad}`} de *${label(item)}*: se está acabando.` : '';
}

/**
 * Entrada de mercancía. Suma a un producto que ya existe (mismo nombre y variante) o lo crea.
 * Devuelve { ok, item, text } o { ok: false, text } si falta un dato.
 */
function addStock(fin, businessId, { nombre, variante, cantidad, costo }, money, now = Date.now()) {
    if (!nombre) return { ok: false, text: '📦 ¿Qué producto llegó? Decime algo como _"llegaron 3 iPhone 13 azules"_.' };
    if (!cantidad) return { ok: false, text: `📦 ¿Cuántos llegaron de *${cleanLabel(`${nombre} ${variante || ''}`)}*?` };
    const key = keyOf(nombre, variante);
    let item = itemsOf(fin, businessId).find((i) => keyOf(i.nombre, i.variante) === key);
    if (!item) {
        if (itemsOf(fin, businessId).length >= MAX_ITEMS) return { ok: false, text: '📦 Tu inventario ya tiene muchos productos. Escribime a soporte para ampliarlo.' };
        item = { id: newId(now), businessId, nombre: cleanLabel(nombre), variante: cleanLabel(variante), cantidad: 0, costo: 0, precio: 0, minimo: DEFAULT_MIN, updatedAt: now };
        list(fin).push(item);
    }
    item.cantidad += cantidad;
    if (costo) item.costo = costo;
    item.updatedAt = now;
    return {
        ok: true, item,
        text: `📦 Anotado: +${cantidad} *${label(item)}*${costo ? ` a ${money(costo)} c/u` : ''}.\nAhora tenés ${item.cantidad}.`,
    };
}

/**
 * Salida (venta). Revisa ANTES que el producto exista, que no haya dos parecidos y que alcance.
 * Devuelve { ok, item, text, lowText } o { ok: false, text } con lo que hay que decirle.
 */
function removeStock(fin, businessId, { nombre, variante, cantidad, precio }, money, now = Date.now()) {
    if (!cantidad) return { ok: false, text: '📦 ¿Cuántos vendiste?' };
    const found = findItems(fin, businessId, nombre, variante);
    if (found.length === 0) return { ok: false, text: `📦 No tengo *${cleanLabel(`${nombre || ''} ${variante || ''}`)}* en tu inventario. Si te llegó, decime _"llegaron 2 ..."_.` };
    if (found.length > 1) {
        return { ok: false, text: `📦 Tengo varios parecidos: ${found.slice(0, 5).map((i) => `*${label(i)}* (${i.cantidad})`).join(', ')}. ¿Cuál vendiste?` };
    }
    const item = found[0];
    if (item.cantidad < cantidad) {
        return { ok: false, text: `📦 De *${label(item)}* solo ${item.cantidad === 1 ? 'tengo 1' : `tengo ${item.cantidad}`} anotado${item.cantidad === 1 ? '' : 's'}. ¿Vendiste ${item.cantidad === 0 ? 'uno que no estaba anotado' : `${item.cantidad}`}? Decime y lo ajusto.` };
    }
    item.cantidad -= cantidad;
    if (precio) item.precio = precio;
    item.updatedAt = now;
    return {
        ok: true, item,
        text: `📦 Vendido: −${cantidad} *${label(item)}*${precio ? ` a ${money(precio)} c/u` : ''}.\nTe ${item.cantidad === 1 ? 'queda 1' : `quedan ${item.cantidad}`}.`,
        lowText: lowLine(item),
    };
}

/** Cambia el mínimo con el que avisa ("avisame cuando queden 2 iPhone 13"). */
function setMinimum(fin, businessId, { nombre, variante, minimo }) {
    const found = findItems(fin, businessId, nombre, variante);
    if (found.length !== 1) return { ok: false, text: found.length ? '📦 ¿De cuál producto? Tengo varios parecidos.' : '📦 No tengo ese producto en tu inventario.' };
    found[0].minimo = Math.max(0, Math.round(Number(minimo) || 0));
    return { ok: true, text: `🔔 Listo: te aviso cuando queden ${found[0].minimo} o menos de *${label(found[0])}*.` };
}

/** Lo que ve la IA (y el resumen): productos con cantidad, y cuáles se están acabando. */
function snapshot(fin, businessId, buscar) {
    const q = words(buscar).map(stem);
    let items = itemsOf(fin, businessId);
    if (q.length) items = items.filter((i) => { const have = new Set(keyOf(i.nombre, i.variante).split(' ')); return q.every((w) => have.has(w)); });
    return {
        productos: items.slice(0, MAX_LIST * 2).map((i) => ({ producto: label(i), cantidad: i.cantidad, costo: i.costo || 0, precio: i.precio || 0, se_acaba: isLow(i) })),
        total_unidades: items.reduce((a, i) => a + i.cantidad, 0),
        se_estan_acabando: items.filter(isLow).map(label),
    };
}

function formatSnapshot(fin, businessId, businessName) {
    const items = itemsOf(fin, businessId).slice().sort((a, b) => a.nombre.localeCompare(b.nombre));
    if (items.length === 0) return `📦 *${businessName}* todavía no tiene inventario. Decime _"llegaron 3 iPhone 13 azules a 1.200.000"_ y lo arranco.`;
    const lines = [`📦 *Inventario de ${businessName}*`];
    for (const i of items.slice(0, MAX_LIST)) lines.push(`${isLow(i) ? '⚠️' : '•'} ${label(i)}: ${i.cantidad}`);
    if (items.length > MAX_LIST) lines.push(`… y ${items.length - MAX_LIST} productos más.`);
    return lines.join('\n');
}

module.exports = {
    DEFAULT_MIN, groundedLabel, groundedQty, findItems, addStock, removeStock, setMinimum, snapshot, formatSnapshot, isLow, label,
};
