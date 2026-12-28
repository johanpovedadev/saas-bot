'use strict';

/**
 * Leo para negocios, dentro de la versión paga (agente). Johan, 28 dic 2026: "si es una persona normal, pues para que
 * lleve sus gastos. Si ya tiene negocios, entonces la idea es que pueda subir facturas... como la contabilidad". Y dijo
 * que sí a: al entrar, Leo pregunta si es para la persona o para su negocio; con negocio pide el nombre y deja subir
 * facturas; quien tenga las dos cosas cambia de modo después ("pasame a mi negocio").
 *
 * En fácil: el negocio tiene su propio cuaderno, aparte de la plata personal. Cada factura (foto) se lee con la IA
 * (proveedor, fecha, número, subtotal, IVA, total), la persona dice si fue una compra (gasto) o una venta (ingreso) y
 * queda en el cuaderno del negocio. Con eso, Leo da el resumen del mes.
 * Técnico: estado `fin.business` (cifrado en financeStore) y funciones puras; la IA solo extrae y el programa valida.
 *
 * Fuera de esta etapa (siguiente): factura electrónica DIAN, impuestos, estados financieros y PDF (Telegram manda el
 * PDF como documento, y hoy handler.js solo pasa audios e imágenes a los flujos).
 *
 * fin.business = {
 *   mode: '' | 'personal' | 'negocio',   // '' = todavía no se le preguntó o no contestó
 *   asked: boolean,                      // ya se le hizo la pregunta de entrada
 *   pending: '' | 'nombre',              // Leo le preguntó el nombre del negocio
 *   businesses: [{ id, name, createdAt }],
 *   active: id,                           // el negocio que se está llevando
 *   docs: [{ id, businessId, tipo: 'gasto'|'ingreso', proveedor, nit, numero, fecha, subtotal, iva, total, createdAt }]
 * }
 */

const MODE = Object.freeze({ UNSET: '', PERSONAL: 'personal', BUSINESS: 'negocio' });
const DOC_TYPE = Object.freeze({ EXPENSE: 'gasto', INCOME: 'ingreso' });
const BUTTON = Object.freeze({
    PERSONAL: 'leo:modo:personal',
    BUSINESS: 'leo:modo:negocio',
    INVOICE_EXPENSE: 'leo:factura:gasto',
    INVOICE_INCOME: 'leo:factura:ingreso',
    INVOICE_DISCARD: 'leo:factura:no',
});
const MARK = Object.freeze({ INVOICE_READ: 'leo:factura:leida', INVOICE_NOT_READ: 'leo:factura:no-leida' });
const MAX_NAME = 40;
const MAX_DOCS = 2000;
const PENDING_INVOICE_TTL_MS = 30 * 60 * 1000;

const MODE_QUESTION = '🦁 Una pregunta para ayudarte mejor: ¿esto es para *tus gastos personales* o para *tu negocio*?\n' +
    'Si tenés las dos cosas, después me decís "pasame a mi negocio" o "volvamos a lo personal".';
const MODE_BUTTONS = [[{ text: '🙋 Personal', data: BUTTON.PERSONAL }, { text: '🏪 Mi negocio', data: BUTTON.BUSINESS }]];
const ASK_NAME = '🏪 ¡Buenísimo! ¿Cómo se llama tu negocio?';
const PERSONAL_OK = '🙋 Listo, seguimos con tus gastos personales. Si tenés negocio, decime "pasame a mi negocio".';
const INVOICE_NOT_READ_TEXT = '🧾 No alcancé a leer bien esa factura.\nMandámela otra vez con buena luz, o escribime: _"compra a Proveedor 120 mil"_';
const INVOICE_BUTTONS = [
    [{ text: '📤 Compra (gasto)', data: BUTTON.INVOICE_EXPENSE }, { text: '📥 Venta (ingreso)', data: BUTTON.INVOICE_INCOME }],
    [{ text: '✖️ No la anotes', data: BUTTON.INVOICE_DISCARD }],
];

function newId(now) {
    return `${now}_${Math.random().toString(36).slice(2, 7)}`;
}

/** El estado de negocio de la cuenta, creado si no existe. Muta `fin` a propósito (como el resto de Leo). */
function stateOf(fin) {
    if (!fin.business || typeof fin.business !== 'object') fin.business = {};
    const b = fin.business;
    if (typeof b.mode !== 'string') b.mode = MODE.UNSET;
    if (!Array.isArray(b.businesses)) b.businesses = [];
    if (!Array.isArray(b.docs)) b.docs = [];
    if (typeof b.pending !== 'string') b.pending = '';
    return b;
}

function activeBusiness(fin) {
    const b = stateOf(fin);
    return b.businesses.find((x) => x.id === b.active) || null;
}

function isBusinessMode(fin) {
    return stateOf(fin).mode === MODE.BUSINESS;
}

/** ¿Hay que hacerle la pregunta de entrada? Una sola vez, a quien no ha elegido. */
function needsModeQuestion(fin) {
    const b = stateOf(fin);
    return b.mode === MODE.UNSET && !b.asked;
}

function cleanName(name) {
    return String(name || '').replace(/[*_`~\n\r]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
}

/**
 * Cambia de modo. Con 'negocio': usa el negocio que nombró (lo crea si es nuevo), el activo, o pide el nombre.
 * Devuelve { text, askName } con lo que Leo le dice.
 */
function setMode(fin, mode, businessName, now = Date.now()) {
    const b = stateOf(fin);
    b.asked = true;
    if (mode !== MODE.BUSINESS) {
        b.mode = MODE.PERSONAL;
        b.pending = '';
        return { text: PERSONAL_OK, askName: false };
    }
    b.mode = MODE.BUSINESS;
    const name = cleanName(businessName);
    if (name) return { text: useBusiness(fin, name, now), askName: false };
    if (activeBusiness(fin)) {
        b.pending = '';
        return { text: `🏪 Listo, seguimos con *${activeBusiness(fin).name}*. Mandame la foto de una factura y la anoto.`, askName: false };
    }
    b.pending = 'nombre';
    return { text: ASK_NAME, askName: true };
}

/** Usa el negocio con ese nombre (sin importar mayúsculas) o lo crea. Devuelve el texto de confirmación. */
function useBusiness(fin, rawName, now = Date.now()) {
    const b = stateOf(fin);
    const name = cleanName(rawName);
    if (!name) return ASK_NAME;
    const key = name.toLowerCase();
    let biz = b.businesses.find((x) => x.name.toLowerCase() === key);
    const isNew = !biz;
    if (!biz) {
        biz = { id: newId(now), name, createdAt: now };
        b.businesses.push(biz);
    }
    b.active = biz.id;
    b.mode = MODE.BUSINESS;
    b.pending = '';
    b.asked = true;
    return isNew
        ? `🏪 ¡Listo! Abrí el cuaderno de *${name}*.\nMandame la foto de una factura (compra o venta) y la anoto. Cuando quieras, pedime "el resumen del mes".`
        : `🏪 Listo, seguimos con *${name}*.`;
}

// ---------------------------------------------------------------------------------------------------------------
// Facturas
// ---------------------------------------------------------------------------------------------------------------

const INVOICE_PROMPT = 'Eres un lector de facturas colombianas. Lee la factura de la imagen y responde SOLO un JSON con: ' +
    '{"es_factura": true|false, "proveedor": "nombre de quien emite la factura", "nit": "NIT del emisor o vacío", ' +
    '"numero": "número de la factura o vacío", "fecha": "YYYY-MM-DD o vacío", "subtotal": número sin puntos, ' +
    '"iva": número sin puntos (0 si no tiene), "total": número sin puntos, "cliente": "a nombre de quién va o vacío"}. ' +
    'No inventes datos: si un dato no se ve, déjalo vacío o en 0. Los montos en pesos, como números (1250000).';

function toAmount(value) {
    if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
    const digits = String(value || '').replace(/[^\d]/g, '');
    return digits ? parseInt(digits, 10) : 0;
}

function toIsoDate(value, today) {
    const s = String(value || '').trim();
    const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (iso) return s;
    const dmy = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    return today;
}

/**
 * El JSON de la IA → factura validada, o null si no se puede anotar. El programa revisa la verdad: sin total no hay
 * factura; si subtotal + IVA no cuadra con el total, se queda el total y el IVA (lo que se cobró de verdad).
 */
function parseInvoiceJson(text, today) {
    let data;
    try {
        data = JSON.parse(String(text || '').replace(/^```(?:json)?|```$/g, '').trim());
    } catch (e) {
        return null;
    }
    if (!data || data.es_factura === false) return null;
    const total = toAmount(data.total);
    if (!total) return null;
    let iva = toAmount(data.iva);
    if (iva >= total) iva = 0;
    let subtotal = toAmount(data.subtotal);
    if (!subtotal || subtotal + iva !== total) subtotal = total - iva;
    return {
        proveedor: cleanName(data.proveedor) || 'Sin nombre',
        nit: String(data.nit || '').replace(/[^\d-]/g, '').slice(0, 20),
        numero: cleanName(data.numero).slice(0, 30),
        cliente: cleanName(data.cliente),
        fecha: toIsoDate(data.fecha, today),
        subtotal,
        iva,
        total,
    };
}

function pendingInvoice(userSession, now = Date.now()) {
    const p = userSession && userSession.pendingInvoice;
    if (!p || now - (p.at || 0) > PENDING_INVOICE_TTL_MS) return null;
    return p;
}

/** Guarda la factura en el cuaderno del negocio activo. Devuelve el documento o null si no hay negocio. */
function saveInvoice(fin, invoice, tipo, now = Date.now()) {
    const b = stateOf(fin);
    const biz = activeBusiness(fin);
    if (!biz || !invoice) return null;
    const doc = {
        id: newId(now),
        businessId: biz.id,
        tipo: tipo === DOC_TYPE.INCOME ? DOC_TYPE.INCOME : DOC_TYPE.EXPENSE,
        proveedor: invoice.proveedor,
        nit: invoice.nit || '',
        numero: invoice.numero || '',
        fecha: invoice.fecha,
        subtotal: invoice.subtotal,
        iva: invoice.iva,
        total: invoice.total,
        createdAt: now,
    };
    b.docs.push(doc);
    if (b.docs.length > MAX_DOCS) b.docs = b.docs.slice(-MAX_DOCS);
    return doc;
}

/** ¿Ya está anotada? Mismo negocio, mismo proveedor, mismo número (o misma fecha y total sin número). */
function isDuplicate(fin, invoice) {
    const biz = activeBusiness(fin);
    if (!biz || !invoice) return false;
    return stateOf(fin).docs.some((d) => d.businessId === biz.id && d.proveedor.toLowerCase() === invoice.proveedor.toLowerCase()
        && (invoice.numero ? d.numero === invoice.numero : (d.fecha === invoice.fecha && d.total === invoice.total)));
}

/** Lo que se le muestra al leer la foto: los datos, en una tarjeta corta, y la pregunta compra / venta. */
function invoicePreview(invoice, fin, money) {
    const biz = activeBusiness(fin);
    const lines = [
        `🧾 *${invoice.proveedor}*${invoice.numero ? ` · N.º ${invoice.numero}` : ''} · ${invoice.fecha}`,
        `Total ${money(invoice.total)}${invoice.iva ? ` (IVA ${money(invoice.iva)})` : ' (sin IVA)'}`,
        `¿La anoto en *${biz ? biz.name : 'tu negocio'}* como compra o como venta?`,
    ];
    if (isDuplicate(fin, invoice)) lines.splice(2, 0, '⚠️ Parece que esta ya la anotaste.');
    return lines.join('\n');
}

function savedText(doc, fin, money) {
    const biz = activeBusiness(fin);
    const kind = doc.tipo === DOC_TYPE.INCOME ? 'venta (ingreso)' : 'compra (gasto)';
    return `✅ Anotada como *${kind}* en *${biz ? biz.name : 'tu negocio'}*: ${doc.proveedor}, ${money(doc.total)}` +
        `${doc.iva ? `, IVA ${money(doc.iva)}` : ''}.`;
}

// ---------------------------------------------------------------------------------------------------------------
// Resumen del mes
// ---------------------------------------------------------------------------------------------------------------

/** Totales del mes ('YYYY-MM') del negocio activo. Puro. */
function monthSummary(fin, month) {
    const biz = activeBusiness(fin);
    const docs = biz ? stateOf(fin).docs.filter((d) => d.businessId === biz.id && String(d.fecha).startsWith(month)) : [];
    const sum = (list, key) => list.reduce((acc, d) => acc + (Number(d[key]) || 0), 0);
    const ventas = docs.filter((d) => d.tipo === DOC_TYPE.INCOME);
    const compras = docs.filter((d) => d.tipo === DOC_TYPE.EXPENSE);
    const porProveedor = {};
    for (const d of compras) porProveedor[d.proveedor] = (porProveedor[d.proveedor] || 0) + d.total;
    const topProveedores = Object.entries(porProveedor).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([nombre, total]) => ({ nombre, total }));
    const ingresos = sum(ventas, 'total');
    const gastos = sum(compras, 'total');
    return {
        negocio: biz ? biz.name : '', mes: month, facturas: docs.length,
        ingresos, gastos, resultado: ingresos - gastos,
        iva_ventas: sum(ventas, 'iva'), iva_compras: sum(compras, 'iva'), top_proveedores: topProveedores,
    };
}

const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

function formatMonthSummary(s, money) {
    const [y, m] = String(s.mes).split('-');
    const label = `${MONTHS[parseInt(m, 10) - 1] || s.mes} ${y || ''}`.trim();
    if (!s.negocio) return '🏪 Todavía no tenés un negocio en Leo. Decime "pasame a mi negocio" y lo abrimos.';
    if (s.facturas === 0) return `🏪 *${s.negocio}* · ${label}\nTodavía no hay facturas este mes. Mandame la foto de una y la anoto.`;
    const lines = [
        `🏪 *${s.negocio}* · ${label} · ${s.facturas} factura${s.facturas === 1 ? '' : 's'}`,
        `📥 Ventas: ${money(s.ingresos)} · 📤 Compras: ${money(s.gastos)}`,
        `${s.resultado >= 0 ? '🟢' : '🟠'} Resultado: ${money(s.resultado)}`,
        `🧾 IVA en ventas ${money(s.iva_ventas)} · IVA en compras ${money(s.iva_compras)}`,
    ];
    if (s.top_proveedores.length) lines.push(`Donde más compraste: ${s.top_proveedores.map((p) => `${p.nombre} (${money(p.total)})`).join(', ')}`);
    lines.push('_Es un resumen de tus facturas, no una declaración de impuestos._');
    return lines.join('\n');
}

module.exports = {
    MODE, DOC_TYPE, BUTTON, MARK, MODE_QUESTION, MODE_BUTTONS, ASK_NAME, INVOICE_BUTTONS, INVOICE_NOT_READ_TEXT, INVOICE_PROMPT,
    PENDING_INVOICE_TTL_MS, stateOf, activeBusiness, isBusinessMode, needsModeQuestion, setMode, useBusiness, cleanName,
    parseInvoiceJson, pendingInvoice, saveInvoice, isDuplicate, invoicePreview, savedText, monthSummary, formatMonthSummary,
};
