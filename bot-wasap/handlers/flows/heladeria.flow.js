'use strict';

/**
 * @fileoverview Flow HÍBRIDO para Mundo Helados (HELADERÍA).
 *
 * El flujo determinista (menú → catálogo → checkout) lo manejan los handlers
 * genéricos existentes. Este flow solo interviene cuando se selecciona un
 * producto que requiere personalización (Numero_de_Sabores / Numero_de_Toppings),
 * guiando la conversación sabores → toppings → cantidad mediante fases propias
 * (HELADO_SABORES, HELADO_TOPPINGS, HELADO_QUANTITY, y si hay varias unidades:
 * HELADO_UNITS_MODE, HELADO_PER_UNIT_SABORES, HELADO_PER_UNIT_TOPPINGS),
 * 100% aisladas del tenant.
 *
 * La lista de sabores/toppings se construye desde el cache de productos
 * filtrando por categoría (en la hoja Inventario, los sabores y toppings son
 * productos de las categorías 'Sabores_Helado' y 'Toppings').
 *
 * Interfaz copiada de pescaderia.flow.js:
 *   module.exports.config (merge en index.js) + handle() + showWelcome() +
 *   getInitialPhase() + isFlowPhase() + handleProductOptions
 *   (interceptor del TICKET 3 en products.handler.js).
 */

const PHASE = require('../../utils/phases');
const path = require('path');
const { say, sendImage } = require('../../services/bot_core');
const { logger } = require('../../utils/logger');
const envConfig = require('../../config/env.loader');
const businessHours = require('../../utils/businessHours');
const { textAfterGreeting } = require('../../utils/textAfterGreeting');
const menuHandler = require('../modules/menu.handler');
const checkoutHandler = require('../checkoutHandler');
const reservationsHandler = require('../modules/reservations.handler');
const paymentProof = require('../modules/paymentProof');
const heladeriaAi = require('../../services/heladeriaAi');
const editableConfig = require('../../services/editableConfig');
const { money } = require('../../utils/util');
const { similarityScore, resolveTextReferenceToCartItems } = require('../../utils/fuzzySearch');

const FLOW_TYPE = 'ICE_CREAM';

// Imágenes del menú (catálogo visual) — enviadas al inicio y al pedir menú.
const MENU_IMAGES = [
    { path: path.join(__dirname, '../../assets/heladeria/menu_1.jpeg'), caption: '📋 Nuestro menú 🍦' },
    { path: path.join(__dirname, '../../assets/heladeria/menu_2.jpeg'), caption: '🍨 Más de nuestras delicias 😋' }
];

// Pedido de Johan: fuera del horario de atención, lo ÚNICO que se puede
// PEDIR (no solo preguntar) son cajas de helado en todas sus versiones
// (H-CAJAS, H-CAJAHELADO-10L) y litros de helado (H-LITROS) - el resto de
// productos se pueden cotizar/preguntar, pero el pedido en sí se toma recién
// a partir de las 2:00pm. Códigos reales del Inventario (confirmados en el
// Sheet), con override opcional por env var por si cambian los códigos.
const OUT_OF_HOURS_ALLOWED_CODES = (process.env.OUT_OF_HOURS_PRODUCT_CODES || 'H-CAJAS,H-CAJAHELADO-10L,H-LITROS')
    .split(',').map(c => c.trim().toUpperCase()).filter(Boolean);

function isOutOfHoursOrderable(codigo) {
    return OUT_OF_HOURS_ALLOWED_CODES.includes(String(codigo || '').trim().toUpperCase());
}

// Fases propias del flujo guiado de helados
const HELADO_SABORES = 'HELADO_SABORES';
const HELADO_TOPPINGS = 'HELADO_TOPPINGS';
const HELADO_QUANTITY = 'HELADO_QUANTITY';
const HELADO_POST_ADD = PHASE.HELADO_POST_ADD;
// Varias unidades del mismo producto: validar si TODAS llevan la misma
// personalización (sabores/toppings) o cada una diferente.
const HELADO_UNITS_MODE = 'HELADO_UNITS_MODE';
const HELADO_PER_UNIT_SABORES = 'HELADO_PER_UNIT_SABORES';
const HELADO_PER_UNIT_TOPPINGS = 'HELADO_PER_UNIT_TOPPINGS';

// Fases que el flow considera propias del negocio (para greeting y routing)
const HELADERIA_PHASES = [
    PHASE.AWAITING_NAME,
    PHASE.SELECCION_OPCION,
    PHASE.BROWSE_IMAGES,
    PHASE.SELECCION_PRODUCTO,
    PHASE.AWAITING_CONFIRMATION,
    PHASE.SELECT_DETAILS,
    PHASE.SELECT_QUANTITY,
    PHASE.CONFIRM_ORDER,
    PHASE.CHECK_DIR,
    PHASE.CHECK_NAME,
    PHASE.CHECK_TELEFONO,
    PHASE.CHECK_PAGO,
    PHASE.CHECK_REF,
    PHASE.FINALIZE_ORDER,
    PHASE.EDIT_OPTIONS,
    PHASE.EDIT_CART_SELECTION,
    PHASE.ENCARGO,
    PHASE.WAITING_HUMAN,
    HELADO_SABORES,
    HELADO_TOPPINGS,
    HELADO_QUANTITY,
    HELADO_POST_ADD,
    HELADO_UNITS_MODE,
    HELADO_PER_UNIT_SABORES,
    HELADO_PER_UNIT_TOPPINGS
];

const CATEGORIA_SABORES = 'Sabores_Helado';
const CATEGORIA_TOPPINGS = 'Toppings';

// Intención de ver el carrito/pedido actual ("carrito", "mi pedido",
// "ver mi pedido", "resumen de mi pedido"...). Permite que un usuario que
// quedó en el menú tras "seguir comprando" vuelva a ver su pedido.
// Solo aplica si la sesión tiene ítems (ver hasCartItems).
const CART_VIEW_REGEX = /^((quiero|quisiera|necesito|puedo)\s+)?(ver|mostrar|revisar|mirar)?\s*(el\s+|mi\s+)?(carrito|pedido|orden|resumen)(\s+(del|de\s+mi)\s+(pedido|carrito|orden))?(\s+por\s+favou?r)?\s*[?.!]*$/;

function stripAccents(s) {
    return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function getProducts(ctx) {
    return ctx.productsCache || ctx.cachedInventory || [];
}

function getDbFields() {
    return envConfig.backend.fields;
}

/**
 * Construye las listas de sabores y toppings desde el cache de productos
 * filtrando por categoría. Se ordenan por CódigoProducto para códigos
 * estables (S1..Sn / T1..Tn).
 */
function buildOptionLists(ctx) {
    const items = getProducts(ctx);
    const byCategory = (cat) => items
        .filter(p => String(p.Categoria || '').toLowerCase() === cat.toLowerCase())
        .sort((a, b) => String(a.CodigoProducto || '').localeCompare(String(b.CodigoProducto || '')));
    return {
        sabores: byCategory(CATEGORIA_SABORES),
        toppings: byCategory(CATEGORIA_TOPPINGS)
    };
}

function getCounts(producto) {
    const dbFields = getDbFields();
    return {
        sabores: parseInt(producto[dbFields.opcionesExtra1] || 0, 10) || 0,
        toppings: parseInt(producto[dbFields.opcionesExtra2] || 0, 10) || 0
    };
}

/**
 * Suma el precio de los toppings elegidos - la mayoría no tienen costo
 * adicional, pero algunos sí (ej: frutos secos, extras premium). Bug real:
 * al armar el ítem del carrito solo se guardaba el NOMBRE del topping y su
 * precio se perdía por completo, así que nunca se cobraba.
 */
function sumToppingsPrice(toppings, dbFields) {
    return (toppings || []).reduce((sum, t) => {
        const raw = t && typeof t === 'object' ? t[dbFields.productPrice] : null;
        return sum + (parseFloat(String(raw || '').replace(/[^0-9]/g, '')) || 0);
    }, 0);
}

/**
 * Convierte los toppings elegidos (objetos del catálogo) a {nombre, precio}
 * para poder mostrar el precio de cada uno en los resúmenes - antes se
 * guardaba solo el nombre y el precio individual se perdía (aunque ya se
 * sumara al total, el cliente no veía CUÁL topping tenía costo adicional).
 */
function mapToppingsWithPrice(toppings, dbFields) {
    return (toppings || []).map(t => {
        if (t && typeof t === 'object') {
            return {
                nombre: t[dbFields.productName] || '',
                precio: parseFloat(String(t[dbFields.productPrice] || '').replace(/[^0-9]/g, '')) || 0
            };
        }
        return { nombre: String(t), precio: 0 };
    });
}

/**
 * Formatea una lista de toppings ya normalizados a {nombre, precio} - los que
 * tienen costo adicional muestran "(+$X)" junto al nombre.
 */
function formatToppingsList(toppings) {
    return (toppings || []).map(t => {
        const nombre = (t && typeof t === 'object') ? (t.nombre || t.NombreProducto || '') : String(t);
        const precio = (t && typeof t === 'object') ? Number(t.precio || 0) : 0;
        return precio > 0 ? `${nombre} (+${money(precio)})` : nombre;
    }).join(', ');
}

function getProductName(producto) {
    const dbFields = getDbFields();
    return producto[dbFields.productName] || producto.NombreProducto || 'producto';
}

function resetGuidedState(userSession) {
    userSession.heladoFlow = null;
    userSession.currentProduct = null;
    userSession.awaitingField = null;
}

/**
 * Carrito multitenant del flujo heladería: session.carrito es la fuente de
 * verdad para productos con sabores/toppings. Se sincroniza a order.items
 * solo al avanzar a checkout (handleCartSummary).
 */
function ensureCarrito(userSession) {
    if (!Array.isArray(userSession.carrito)) userSession.carrito = [];
    return userSession.carrito;
}

function clearCarrito(userSession) {
    userSession.carrito = [];
}

function hasCartItems(userSession) {
    if (!userSession) return false;
    if (Array.isArray(userSession.carrito) && userSession.carrito.length > 0) return true;
    if (userSession.order && Array.isArray(userSession.order.items) && userSession.order.items.length > 0) return true;
    return false;
}

/**
 * Agrega un producto resuelto (sin personalización) como ítem independiente
 * del carrito. Cada producto es un objeto propio con su subtotal.
 */
function addPlainToCarrito(userSession, r) {
    ensureCarrito(userSession).push({
        codigo: r.product[getDbFields().productCode] || r.product.CodigoProducto || `TEMP-${Date.now()}`,
        nombre: getProductName(r.product),
        precio: r.precio,
        cantidad: r.cantidad,
        observaciones: '',
        sabores: [],
        toppings: [],
        subtotal: r.precio * r.cantidad
    });
}

/**
 * Resumen corto del carrito (sin sincronizar order.items - eso solo pasa al
 * entrar a checkout, ver ensureCarrito) para mostrarlo cada vez que se
 * termina de agregar un producto, no solo cuando el cliente pide "pagar".
 */
function formatCarritoSummary(carrito) {
    if (!carrito || carrito.length === 0) return null;
    let total = 0;
    const lines = carrito.map(item => {
        const precioNum = Number(item.precio || 0) || 0;
        const cant = Number(item.cantidad || 1) || 1;
        const itemTotal = precioNum * cant;
        total += itemTotal;
        // Compacto (3 dic 2026, cliente real: "esto es mucho texto"): el producto en una línea y sus detalles en otra,
        // sin renglones vacíos entre productos.
        let text = `*${cant}x* ${item.nombre} — *${money(itemTotal)}*`;
        const saboresArr = Array.isArray(item.sabores) ? item.sabores.map(s => (s && (s.NombreProducto || s.nombre)) || s) : [];
        const det = [];
        if (saboresArr.length) det.push(saboresArr.join(', '));
        if (Array.isArray(item.toppings) && item.toppings.length) det.push(`+ ${formatToppingsList(item.toppings)}`);
        if (item.observaciones) det.push(item.observaciones);
        if (det.length) text += `\n   _${det.join(' ')}_`;
        return text;
    });
    return { text: lines.join('\n'), total };
}

/**
 * Pedido de Johan: cada vez que se termina de agregar un producto, mostrar
 * el carrito COMPLETO (todos los productos hasta ahora) - antes solo se veía
 * al escribir "pagar" explícitamente. Las opciones (seguir/pagar/menú) no
 * cambian; "menú" ya vacía el carrito (equivale a "borrar todo"), y "pagar"
 * lleva al resumen con la opción de *editar* (quitar un ítem puntual).
 */
function sendPostAddOptions(sock, jid, ctx, userSession) {
    const carrito = userSession ? ensureCarrito(userSession) : null;
    const summary = formatCarritoSummary(carrito);
    const cartBlock = summary
        ? `🛒 *Tu pedido hasta ahora:*\n${summary.text}\n💰 *Total: ${money(summary.total)}*\n\n`
        : '';
    return say(sock, jid,
        `${cartBlock}¿Qué deseas hacer ahora?\n\n` +
        `*1)* 🍦 Seguir comprando\n` +
        `*2)* 💳 Ir a pagar (confirmar o editar el pedido)\n` +
        `*3)* 📋 Ver menú principal\n\n` +
        `Escribe el número de la opción.`, ctx);
}

function formatList(items, prefix, dbFields) {
    return items.map((it, i) => `*${prefix}${i + 1}.* ${it[dbFields.productName] || it}`).join('\n');
}

/**
 * Agrupación de toppings por categoría para mostrarlos de forma escaneable.
 * Los toppings NO tienen campo de subcategoría en la hoja; se agrupan por
 * palabras clave del nombre. El cliente responde por NOMBRE, nunca por código.
 */
const TOPPING_GROUPS = [
    { label: '🍒 Perlas y frutas', match: /perla|fresa/i },
    { label: '🍪 Galletas', match: /^gallet| gallet/i },
    { label: '🍬 Gomitas', match: /gomit|gusanito|trululu/i },
    { label: '🍫 Dulces y chocolates', match: /chocolate|brownie|bolitas|chipas?|cereal flips|masmello|ojo relleno|quipito|wafer jet|barquillos|crema chantilly|queso/i },
    { label: '✨ Otros', match: /.+/i }
];

const TOPPING_STOPWORDS = new Set([
    'y', 'e', 'o', 'u', 'de', 'del', 'la', 'las', 'el', 'los', 'un', 'una', 'unos', 'unas',
    'con', 'sin', 'para', 'por', 'ponle', 'pon', 'ponme', 'agrega', 'agregale', 'agreganos',
    'añade', 'añadele', 'dale', 'me', 'te', 'le', 'que', 'se', 'a', 'en', 'al', 'es', 'porfa',
    'favor', 'tambien', 'ademas', 'quiero', 'necesito', 'mas', 'más'
]);

// Bug real (replay 29-30 sep 2026): el paso de toppings trataba CUALQUIER
// mensaje con "todo/todos/todas" como "agregar todos los toppings del
// catálogo" - "Todos de chocolate" o "Todos iguales" (el cliente quiere lo
// MISMO para todas las unidades, no los ~21 toppings que existen) terminaba
// cobrando $44.000 en vez de $13.000 y $84.000 en vez de $22.000. Solo es
// "de todo" cuando el mensaje no dice NADA más que eso ("todos", "de todo",
// "con todo", "todos los toppings"). Si "todos" viene calificado ("todos de
// chocolate", "todas con oreo"), el cuantificador se quita y lo que queda se
// procesa como nombres de topping normales. Si lo único que queda es "iguales"
// / "lo mismo", no nombró ningún topping - se pregunta cuál, nunca se adivina.
const TOPPING_ALL_WORDS = new Set(['todo', 'toda', 'todos', 'todas']);
const TOPPING_ALL_FILLERS = new Set([
    'topping', 'toppings', 'adicion', 'adiciones', 'adicional', 'adicionales',
    'pones', 'ponga', 'pongale', 'ponemos', 'ponerle', 'echale', 'echele', 'lleva', 'llevan', 'poco', 'poquito', 'x', 'xfa', 'xfavor', 'plis', 'please'
]);
const TOPPING_SAME_WORDS = new Set([
    'igual', 'iguales', 'igualitos', 'igualitas', 'mismo', 'misma', 'mismos', 'mismas', 'lo',
    'cada', 'uno', 'unidad', 'unidades', 'helado', 'helados', 'copa', 'copas', 'ellos', 'ellas'
]);
const TOPPING_DONE_REGEX = /^(eso (es|seria) todo|es todo|seria todo|eso seria todo|nada mas|asi esta bien)$/;
// Variante tolerante del cierre del paso de toppings: admite muletillas antes
// ("bueno", "ok", "si"...) y despues ("gracias", "porfa"). Replay real
// (12-oct-2026): "Bueno asi esta bien" no calzaba con la regex exacta, la IA
// llamo otra herramienta y el bot repitio la pregunta de toppings.
const TOPPING_DONE_LOOSE_REGEX = /^((bueno|ok|okey|okay|si|listo|ya|dale|pues|entonces|perfecto|vale)[\s,.!]+)*(eso (es|seria) todo|es todo|seria todo|nada mas|asi esta bien|asi esta|asi quedo|asi queda|asi nomas|asi no mas|asi|ya esta|listo|ninguno mas|nada mas gracias)([\s,.!]+(gracias|porfa|por favor|pues|entonces))*[\s,.!]*$/;
// "Los mismos del anterior" / "como el anterior" / "igual que la otra": en el
// armado por unidad, copiar los toppings de la unidad previa.
const TOPPING_SAME_AS_PREVIOUS_REGEX = /\b(los mismos|las mismas|lo mismo|igual(es)?( que)?( (el|la|los|las))? (anterior|otr[oa]s?|primer[oa]s?)|como (el|la|los|las) (a[mn]terior(es)?|otr[oa]s?|primer[oa]s?|de antes)|del a[mn]terior|de la otra|mism[oa]s? (del|de la|que (el|la)) (a[mn]terior|otr[oa]|primer[oa]))\b/;

function normToppingInput(text) {
    return stripAccents(String(text || '').toLowerCase().trim());
}
/** true si el cliente esta cerrando el paso de toppings ("bueno asi esta bien"). */
function isToppingDone(text) {
    const input = normToppingInput(text);
    return TOPPING_DONE_REGEX.test(input) || TOPPING_DONE_LOOSE_REGEX.test(input);
}
/** true si pide los mismos toppings de la unidad anterior. */
function isSameAsPreviousToppings(text) {
    return TOPPING_SAME_AS_PREVIOUS_REGEX.test(normToppingInput(text));
}

/**
 * Interpreta "todo(s)" en el paso de toppings (ver TOPPING_ALL_WORDS arriba).
 * @param {string} input - texto ya en minúsculas y sin acentos.
 * @returns {{kind: 'none'|'all'|'qualified', rest: string}}
 *   - none: el mensaje no usa "todo(s)" - flujo normal sin cambios.
 *   - all: pidió explícitamente todos los toppings del catálogo.
 *   - qualified: "todos" + algo más; `rest` es ese algo más sin el
 *     cuantificador (vacío si solo dijo "todos iguales" o pidió una
 *     exclusión como "de todo menos queso" - en ambos casos se pregunta).
 */
function interpretToppingAllKeyword(input) {
    const tokens = String(input || '').split(/[,\s]+/).map(t => t.trim()).filter(Boolean);
    if (!tokens.some(t => TOPPING_ALL_WORDS.has(t))) return { kind: 'none', rest: input };
    // "de todo menos queso" / "todos excepto maní": exclusión - no se adivina
    // cuáles quedan (ni todos, ni solo el nombrado), se pregunta.
    if (tokens.some(t => /^(menos|excepto|salvo|quitando|sin)$/.test(t))) return { kind: 'qualified', rest: '' };
    const remaining = tokens.filter(t => !TOPPING_ALL_WORDS.has(t) && !TOPPING_STOPWORDS.has(t) && !TOPPING_ALL_FILLERS.has(t));
    if (remaining.length === 0) return { kind: 'all', rest: '' };
    const rest = remaining.filter(t => !TOPPING_SAME_WORDS.has(t));
    return { kind: 'qualified', rest: rest.join(' ') };
}

const SABOR_STOPWORDS = new Set([
    'y', 'e', 'o', 'u', 'de', 'del', 'la', 'las', 'el', 'los', 'un', 'una', 'unos', 'unas',
    'con', 'sin', 'para', 'por', 'ponle', 'pon', 'ponme', 'agrega', 'agregale', 'dame',
    'añade', 'añadele', 'dale', 'me', 'te', 'le', 'que', 'se', 'a', 'en', 'al', 'es', 'porfa',
    'favor', 'tambien', 'ademas', 'quiero', 'necesito', 'mas', 'más', 'otro', 'otra', 'otros',
    'otras', 'más'
]);

/**
 * Nombre normalizado de un sabor (sin acentos, minúsculas) para matching.
 */
function normSaborName(sabor, dbFields) {
    const f = dbFields || getDbFields();
    return stripAccents(String((sabor && (sabor[f.productName] || sabor)) || '').toLowerCase());
}

/**
 * Expande cuantificadores numéricos pegados a un sabor real ("3 de fresa",
 * "2 mango") en N repeticiones de ese sabor, en vez de dejar que el número
 * se interprete como código de posición (S<n>).
 *
 * Bug real (pedido explícito de Johan, revisando chats reales): "3 sabores"
 * significa HASTA 3 - pueden ser 3 iguales (ej. "3 de fresa" = 3 bolas de
 * fresa) o 3 distintos (ej. "lulo mango fresa"). Antes, "3 de fresa" (con
 * "de" ya filtrado por SABOR_STOPWORDS, tokens=["3","fresa"]) se leía como
 * "código 3" (el sabor que esté en esa posición) + "fresa" - dos sabores
 * DISTINTOS, ninguno el que el cliente pidió, y sin ningún error visible
 * que disparara el respaldo de IA (el "3" sí resuelve, solo que a lo que NO
 * es). Un número pegado DIRECTAMENTE a un nombre de sabor real casi nunca es
 * un código (nadie dice "código 3 fresa" sin conector) - se preserva el
 * comportamiento de código de posición para números sueltos o seguidos de
 * otro código/número (ej: "3 5" para elegir los sabores S3 y S5).
 */
function expandSaborQuantifiers(tokens, saboresList, dbFields) {
    const out = [];
    for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        const next = tokens[i + 1];
        const isBareNumber = /^\d+$/.test(tok);
        if (isBareNumber && next && !/^\d+$/.test(next) && !/^s\d+$/i.test(next)) {
            const nextResolves = saboresList.some(s => normSaborName(s, dbFields).includes(next));
            if (nextResolves) {
                const n = Math.max(1, Math.min(parseInt(tok, 10), 10));
                for (let k = 0; k < n; k++) out.push(next);
                i++; // el token del sabor ya quedó consumido (repetido arriba)
                continue;
            }
        }
        out.push(tok);
    }
    return out;
}

/**
 * Lista de toppings agrupada por categoría, con código T<n> — el mismo n que
 * usa handleToppings/handlePerUnitToppings para resolver "t1"/"t2" (posición
 * en la lista PLANA, no en el grupo) — para que se pueda responder por
 * nombre O por código, igual que ya se puede con los sabores (S1, S2...).
 */
function formatToppingsGrouped(ctx) {
    const dbFields = getDbFields();
    const list = buildOptionLists(ctx).toppings;
    const codeByItem = new Map(list.map((p, i) => [p[dbFields.productCode] || p, i + 1]));
    const blocks = [];
    // Cada topping va SOLO en el primer grupo que lo reconoce. Bug real en
    // producción (encontrado al validar el agente, 3 oct 2026): "✨ Otros"
    // coincide con todo (/.+/), así que la lista que veía el cliente repetía
    // TODOS los toppings dos veces (una en su grupo y otra en "Otros").
    const placed = new Set();
    for (const g of TOPPING_GROUPS) {
        const items = list.filter(p => !placed.has(p) && g.match.test(String(p[dbFields.productName] || '')));
        items.forEach(p => placed.add(p));
        if (!items.length) continue;
        const itemLines = items.map(p => {
            const precio = parseFloat(String(p[dbFields.productPrice] || '').replace(/[^0-9]/g, '')) || 0;
            const code = codeByItem.get(p[dbFields.productCode] || p);
            return `*T${code}.* ${p[dbFields.productName]}${precio ? ` - ${money(precio)}` : ''}`;
        });
        blocks.push(`*${g.label}*\n${itemLines.join('\n')}`);
    }
    return blocks.join('\n\n');
}

/**
 * INTERCEPTOR del TICKET 3 (products.handler.js). Se invoca SOLO cuando el
 * producto seleccionado tiene opciones (sabores/toppings). Inicia el flujo
 * guiado de Mundo Helados.
 */
async function handleProductOptions(sock, jid, producto, userSession, ctx) {
    const counts = getCounts(producto);
    const nombre = getProductName(producto);
    const dbFields = getDbFields();

    // Corrección 2026-09-02 (Johan): antes esto bloqueaba por completo pedir
    // cualquier producto fuera de horario salvo cajas/litros de helado - un
    // cliente real se quedó sin poder pedir la ensalada de frutas aunque
    // insistió varias veces. Ahora se toma el pedido igual que en horario;
    // afterAddToCarrito ya avisa "lo preparamos a partir de las 2:00pm" y lo
    // deja anotado para despachar apenas abra la tienda (mismo comportamiento
    // que ya tenían los pedidos por texto/voz multi-producto).

    userSession.currentProduct = producto;
    userSession.errorCount = 0;
    userSession.heladoFlow = {
        product: producto,
        counts,
        saboresSeleccionados: [],
        toppingsSeleccionados: [],
        observaciones: ''
    };

    if (counts.sabores > 0) {
        userSession.phase = HELADO_SABORES;
        userSession.awaitingField = null;
        const lista = formatList(buildOptionLists(ctx).sabores, 'S', dbFields);
        const palabra = counts.sabores > 1 ? 'sabores' : 'sabor';
        await say(sock, jid,
            `🍦 *${nombre}* seleccionado.\n\n` +
            `📍 *Paso 1:* Elige *${counts.sabores} ${palabra}*:\n\n` +
            `${lista || '_No hay sabores disponibles._'}\n\n` +
            `_Los sabores pueden repetirse o ser distintos (ej: s1 s1 s3)._\n\n` +
            `(Después podrás agregar toppings opcionales o escribir *sin*)`, ctx);
        return;
    }

    if (counts.toppings > 0) {
        userSession.phase = HELADO_TOPPINGS;
        userSession.awaitingField = null;
        await say(sock, jid,
            `🍦 *${nombre}* seleccionado.\n\n` +
            `📍 *Paso 1 (opcional):* ¿Le agregamos algún topping? Tienen costo adicional. 🍓🍫\n\n` +
            `${formatToppingsGrouped(ctx) || '_No hay toppings disponibles._'}\n\n` +
            `_Escribe el código (T1, T2...) o el nombre que quieras (ej: "oreo y arándano"), "todos" para agregar de todo, o "no" para continuar._`, ctx);
        return;
    }

    // Producto sin opciones → delegar al flujo de cantidad determinista
    userSession.phase = PHASE.SELECT_QUANTITY;
    userSession.awaitingField = 'quantity';
    await say(sock, jid,
        `✅ *${nombre}* seleccionado.\n\n¿Cuántas unidades deseas?\n\n` +
        `_Ejemplos:_\n• *1* (una unidad)\n• *2* (dos unidades)`, ctx);
}

/**
 * Punto de entrada del flow (delegado por handler.js en el case default).
 * Aquí solo caen las fases propias del flujo guiado de helados.
 */
async function handle(sock, jid, text, userSession, ctx) {
    const normalized = stripAccents(text.toLowerCase().trim());

    // REGLA DE SEGURIDAD: datos sensibles (tarjeta/cédula/clave) → humano de
    // inmediato, sin procesar como pedido ni guardar. Antes de cualquier otra
    // cosa (incluida la petición humana normal).
    if (await escalateIfSensitive(sock, jid, text, userSession, ctx)) return;

    if (await handleHumanRequest(sock, jid, text, userSession, ctx)) return;

    if (/^(menu|volver|atras|inicio|salir|cancelar|terminar|finalizar)$/.test(normalized)) {
        logger.info(`[${jid}] -> Salida del flujo de helados detectada: "${text}"`);
        clearCarrito(userSession);
        resetGuidedState(userSession);
        userSession.pendingVoiceGuided = null;
        userSession.phase = PHASE.SELECCION_OPCION;
        userSession.errorCount = 0;
        await menuHandler.sendMainMenu(sock, jid, ctx);
        return;
    }

    // HELADO_POST_ADD no requiere estado heladoFlow: el producto ya quedó en
    // session.carrito al confirmar la cantidad.
    if (userSession.phase === HELADO_POST_ADD) {
        await handlePostAdd(sock, jid, text, normalized, userSession, ctx);
        return;
    }

    if (!userSession.heladoFlow) {
        logger.warn(`[${jid}] -> Fase ${userSession.phase} sin estado heladoFlow, reiniciando a menú`);
        userSession.pendingVoiceGuided = null;
        userSession.phase = PHASE.SELECCION_OPCION;
        await menuHandler.sendMainMenu(sock, jid, ctx);
        return;
    }

    switch (userSession.phase) {
        case HELADO_SABORES:
            await handleSabores(sock, jid, text, userSession, ctx);
            break;
        case HELADO_TOPPINGS:
            await handleToppings(sock, jid, text, userSession, ctx);
            break;
        case HELADO_QUANTITY:
            await handleQuantity(sock, jid, text, userSession, ctx);
            break;
        case HELADO_UNITS_MODE:
            await handleUnitsMode(sock, jid, text, normalized, userSession, ctx);
            break;
        case HELADO_PER_UNIT_SABORES:
            await handlePerUnitSabores(sock, jid, text, userSession, ctx);
            break;
        case HELADO_PER_UNIT_TOPPINGS:
            await handlePerUnitToppings(sock, jid, text, userSession, ctx);
            break;
        default:
            await handleSabores(sock, jid, text, userSession, ctx);
            break;
    }
}

/**
 * Opciones post-compra del flujo guiado (fase HELADO_POST_ADD):
 *  - "seguir comprando" (1 / seguir / más) → vuelve al menú principal SIN
 *    vaciar el carrito y SIN avanzar a la dirección de entrega.
 *  - "pagar" (2 / pagar / carrito / checkout) → sincroniza session.carrito a
 *    order.items y muestra el resumen del pedido (handleCartSummary).
 *  - "menú principal" (3) → vacía el carrito y vuelve al menú.
 *  - Nombre de otro producto → agrega directamente otro ítem.
 */
async function handlePostAdd(sock, jid, text, normalized, userSession, ctx) {
    if (/^(1|seguir|seguir comprando|continuar|mas|más|agregar|otro|otra)$/.test(normalized)) {
        logger.info(`[${jid}] -> HELADO_POST_ADD: seguir comprando ("${text}")`);
        userSession.pendingVoiceGuided = null;
        resetGuidedState(userSession);
        userSession.errorCount = 0;
        userSession.phase = PHASE.SELECCION_OPCION;
        const cartCount = ensureCarrito(userSession).length;
        const cartHint = cartCount > 0
            ? ` Tienes *${cartCount}* ${cartCount === 1 ? 'producto' : 'productos'} en tu pedido: escribe *carrito* cuando quieras verlo.`
            : '';
        await say(sock, jid, `🍨 ¡Perfecto! Puedes agregar más productos a tu pedido.${cartHint} Elige una opción del menú:`, ctx);
        await menuHandler.sendMainMenu(sock, jid, ctx);
        return;
    }

    // Bug real (conversaciones reales, jid 573138777115@c.us y otros): la
    // intención de pagar casi nunca llega como el texto exacto "pagar" - llega
    // envuelta en frase natural ("Quiero pagar", "Ya quiero pagar") o con un
    // typo de espacio muy común en móvil ("Ir apagar" por "Ir a pagar"), y el
    // match exacto de arriba (^...$) las rechazaba todas, cayendo al fallback
    // genérico "❌ No entendí" pese a que la intención era inequívoca. Se
    // agrega un match por PALABRA (\b) para las señales fuertes e inequívocas
    // (pagar/apagar/checkout/confirmar/finalizar) que no dependen de que el
    // cliente escriba SOLO esa palabra - sin tocar la lista de confirmaciones
    // cortas (ya, dale, listo...) que sí necesitan ser exactas para no
    // disparar con cualquier mensaje que las contenga de pasada.
    const wantsToPayLoose = /\b(pagar|apagar|checkout|confirmar|finalizar)\b/i.test(normalized)
        && !/\bno\b[\s\S]{0,15}\b(pagar|apagar)\b/i.test(normalized);
    if (wantsToPayLoose || /^(2|pagar|carrito|checkout|confirmar|ir a pagar|finalizar|listo|ya|dale|eso es todo|nada mas|nada más)$/.test(normalized)) {
        logger.info(`[${jid}] -> HELADO_POST_ADD: ir a pagar ("${text}")`);
        userSession.pendingVoiceGuided = null;
        resetGuidedState(userSession);
        userSession.errorCount = 0;
        await checkoutHandler.handleCartSummary(sock, jid, userSession, ctx);
        return;
    }

    if (/^(3|menu|inicio|salir|cancelar|cancelar pedido)$/.test(normalized)) {
        logger.info(`[${jid}] -> HELADO_POST_ADD: menú principal ("${text}")`);
        clearCarrito(userSession);
        userSession.pendingVoiceGuided = null;
        resetGuidedState(userSession);
        userSession.errorCount = 0;
        userSession.phase = PHASE.SELECCION_OPCION;
        await menuHandler.sendMainMenu(sock, jid, ctx);
        return;
    }

    // Escribió el nombre de otro producto → agregarlo directo
    const resolved = resolveProducts([{ nombre: normalized }], ctx);
    if (resolved.length > 0) {
        const r = resolved[0];
        const c = getCounts(r.product);
        userSession.errorCount = 0;
        if (c.sabores > 0 || c.toppings > 0) {
            if (hasExtraOrderData(text, ctx)) {
                // Pedido completo en lenguaje natural (producto + sabores +
                // toppings + cantidad + dirección): que el clasificador híbrido
                // los aplique y avance; si la IA falla, se cae al flujo guiado.
                if (await classifyOrderInput(sock, jid, text, userSession, ctx)) return;
            }
            await handleProductOptions(sock, jid, r.product, userSession, ctx);
        } else {
            addPlainToCarrito(userSession, r);
            await say(sock, jid,
                `🍨 Agregué a tu pedido:\n• ${r.cantidad}x ${getProductName(r.product)} - *${money(r.precio * r.cantidad)}*`, ctx);
            await sendPostAddOptions(sock, jid, ctx, userSession);
        }
        return;
    }

    if (await classifyOrderInput(sock, jid, text, userSession, ctx)) return;

    await say(sock, jid,
        `❌ No entendí. Elige una opción:\n\n` +
        `*1)* 🍦 Seguir comprando\n` +
        `*2)* 💳 Ir a pagar\n` +
        `*3)* 📋 Ver menú principal\n\n` +
        `_O escribe el nombre de otro producto para agregarlo._`, ctx);
}

/**
 * Paso 1: recolección de sabores obligatorios (S1..Sn).
 */
async function handleSabores(sock, jid, text, userSession, ctx) {
    const flow = userSession.heladoFlow;
    const dbFields = getDbFields();
    const saboresList = buildOptionLists(ctx).sabores;
    const input = stripAccents(text.toLowerCase().trim());
    const noKeywordsRegex = /^(sin|no|ninguno?|ninguna?|nada|0)$/i;

    if (noKeywordsRegex.test(input)) {
        await say(sock, jid,
            `❌ Para este producto los sabores son obligatorios. Elige *${flow.counts.sabores}* ${flow.counts.sabores > 1 ? 'sabores' : 'sabor'} (pueden repetirse, ej: *s1 s1*).`, ctx);
        return;
    }

    // Regla fija: la seleccion acepta numero, codigo (S<n>) o nombre - un
    // numero "pelado" (ej. "1" en vez de "S1") es tan valido como el codigo
    // en este paso (no hay ambiguedad con cantidad aca, esa fase es distinta).
    const tokensRaw = input.split(/[,\s]+/).map(t => t.trim()).filter(Boolean)
        .filter(t => !SABOR_STOPWORDS.has(t) && (t.length >= 2 || /^\d+$/.test(t)));
    const tokens = expandSaborQuantifiers(tokensRaw, saboresList, dbFields);
    // Repetición deliberada del MISMO token ("lulo lulo" = 2 bolas de lulo) se
    // cuenta como 2 sabores. Dos tokens DISTINTOS que resuelven al mismo sabor
    // ("lulo" + "maracuya" → "Lulo Maracuya") son el mismo sabor nombrado de
    // dos formas → se cuentan UNA sola vez (no rompe el flujo ni infla).
    const pushedThisMessage = new Set();
    const tokenProduct = new Map();
    for (const tok of tokens) {
        if (flow.saboresSeleccionados.length >= flow.counts.sabores) break;
        const m = tok.match(/^s(\d+)$/i) || tok.match(/^(\d+)$/);
        let sabor = null;
        if (m) {
            const idx = parseInt(m[1], 10) - 1;
            sabor = saboresList[idx] || null;
            if (!sabor) {
                await say(sock, jid, `❌ No encontré el sabor *${tok.toUpperCase()}*. Usa un código entre S1 y S${saboresList.length}.`, ctx);
                return;
            }
        } else {
            sabor = saboresList.find(s => normSaborName(s, dbFields).includes(tok)) || null;
        }
        if (!sabor) {
            if (await classifyOrderInput(sock, jid, text, userSession, ctx)) return;
            await say(sock, jid, `❌ No reconocí "${tok}". Escribe códigos como *S1*, *S2* o el nombre del sabor.`, ctx);
            return;
        }
        const id = sabor.CodigoProducto || sabor;
        if (pushedThisMessage.has(id) && tokenProduct.get(tok) !== id) continue;
        pushedThisMessage.add(id);
        tokenProduct.set(tok, id);
        flow.saboresSeleccionados.push(sabor);
    }

    const sel = flow.saboresSeleccionados;
    const nombres = sel.map(s => s[dbFields.productName] || s).join(', ');

    if (sel.length < flow.counts.sabores) {
        const falta = flow.counts.sabores - sel.length;
        const faltan = falta > 1 ? `Te faltan *${falta}* sabores más` : `Te falta *1* sabor más`;
        await say(sock, jid,
            `✅ ${nombres ? `Sabores hasta ahora: *${nombres}*.` : ''} ${faltan}.\n\n_Los sabores pueden repetirse o ser distintos. Ejemplo: s2 s2_`, ctx);
        return;
    }

    // Sabores completos → toppings opcionales (pregunta abierta, sin lista de códigos)
    if (flow.counts.toppings > 0) {
        userSession.phase = HELADO_TOPPINGS;
        await say(sock, jid,
            `✅ Sabores: *${nombres}*.\n\n` +
            `📍 *Paso 2 (opcional):* ¿Le agregamos algún topping? Tienen costo adicional. 🍓🍫\n\n` +
            `${formatToppingsGrouped(ctx) || '_No hay toppings disponibles._'}\n\n` +
            `_Escribe el código (T1, T2...) o el nombre que quieras (ej: "oreo y arándano"), "todos", o "no" para continuar._`, ctx);
    } else {
        userSession.phase = HELADO_QUANTITY;
        await say(sock, jid, `✅ Sabores: *${nombres}*.\n\n¿Cuántas unidades deseas?`, ctx);
    }
}

/**
 * Resuelve el topping cuyo nombre mejor coincide con `target` (sin acentos):
 *  1) nombre exacto,
 *  2) el nombre MÁS CORTO que contiene a `target` ("wafer" → "galletas wafer",
 *     no "chocolatina wafer jet"),
 *  3) variante en singular ("arándanos" → "perlas e. arandano"),
 *  4) si `target` contiene el nombre completo (variante corta).
 * Para tokens muy cortos (< 3) solo se usan coincidencias exactas o
 * "target incluye el nombre", evitando falsos positivos como "y" → "chantilly".
 */
/**
 * ¿El topping encontrado explica TODAS las palabras que escribió el cliente? ("galletas oreo" explica
 * "galletas oreo"; "queso" NO explica "queso oreo": falta "oreo").
 */
function phraseCoversAllWords(topping, words, dbFields) {
    const nameWords = stripAccents(String(topping[dbFields.productName] || '').toLowerCase()).split(/[^a-z0-9]+/).filter(Boolean);
    return words.every(w => nameWords.some(nw => nw === w || nw.startsWith(w) || w.startsWith(nw) || (w.length > 3 && nw.length > 3 && nw.slice(0, 4) === w.slice(0, 4))));
}

/**
 * Unidades a buscar: si el cliente separó varios toppings con coma, "y", "con" o "+" cada pedazo es un
 * topping ("queso y oreo" -> ["queso", "oreo"]; "con queso y con galletas oreo" -> ["queso", "galletas oreo"]);
 * si no, las palabras sueltas como antes.
 */
function toppingUnits(input, meaningful) {
    const chunks = String(input || '')
        .split(/\s*(?:,|;|\+|\by\b|\be\b(?!\.)|\bcon\b|\bmas\b)\s*/)
        .map(part => part.split(/\s+/).filter(w => w && !TOPPING_STOPWORDS.has(w)).join(' ').trim())
        .filter(part => part.length >= 2);
    return chunks.length > 1 ? chunks : meaningful;
}

function findBestTopping(target, list, dbFields) {
    const norm = (p) => stripAccents(String(p[dbFields.productName] || '').toLowerCase());
    const forms = [target];
    if (target.endsWith('es') && target.length > 4) forms.push(target.slice(0, -2));
    if (target.endsWith('s') && target.length > 3 && target.slice(0, -1) !== target) forms.push(target.slice(0, -1));
    for (const form of forms) {
        const exact = list.find(p => norm(p) === form);
        if (exact) return exact;
        if (form.length < 3) continue;
        const candidates = list
            .filter(p => norm(p).includes(form))
            .sort((a, b) => norm(a).length - norm(b).length);
        if (candidates.length) return candidates[0];
    }
    return list.find(p => target.includes(norm(p))) || null;
}

// Umbral MÁS ALTO que el 0.6 que ya se usa en tryRemoveOrderAddition/
// updateProductPrice, a propósito: acá una coincidencia equivocada
// INTERRUMPE el flujo con una pregunta (costoso), no solo deja de quitar
// algo en silencio (barato). Auditoría (27 sep 2026): con 0.6, "fruta" vs
// "fresa" da exactamente 0.6 - dispararía una sugerencia para el caso que
// Johan pidió explícitamente que siguiera siendo nota ("no quiero una
// fruta"). Probado contra typos reales (birbujet/burbujet=0.875, queso/
// quezo=0.8, brownie/browny=0.714, sparkies/esparkis=0.75): 0.7 los deja
// pasar a todos y excluye limpiamente el falso positivo de "fruta".
const TOPPING_FUZZY_THRESHOLD = 0.7;

/**
 * Candidatos por similitud (no exacta, no substring - eso ya lo intenta
 * findBestTopping antes de llegar acá) para un token que no calzó con
 * ningún topping real. Hasta 3, ordenados de más a menos parecido.
 */
function findFuzzyToppingCandidates(target, list, dbFields) {
    const t = stripAccents(String(target || '').toLowerCase());
    if (t.length < 3) return [];
    return list
        .map(p => ({ product: p, score: similarityScore(t, stripAccents(String(p[dbFields.productName] || '').toLowerCase())) }))
        .filter(c => c.score >= TOPPING_FUZZY_THRESHOLD)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3)
        .map(c => c.product);
}

function buildToppingGuessQuestion(guess, dbFields) {
    const names = guess.candidates
        .map((c, i) => `*${i + 1})* ${c[dbFields.productName] || c}`)
        .join(guess.candidates.length > 1 ? '\no ' : '');
    return `🤔 No encontré *"${guess.raw}"* en el menú, ¿tal vez quisiste decir esto?\n\n${names}\n\n` +
        `Responde el número o el nombre, o *"no"* si no es ninguno.`;
}

/**
 * Cierre común del paso de toppings (producto normal o unidad de una
 * personalización "cada una diferente") - factorizado para que tanto el
 * camino feliz como la resolución de una sugerencia pendiente (ver
 * resolveToppingGuess) terminen exactamente igual.
 */
async function finishToppingsStep(sock, jid, userSession, ctx, isPerUnit) {
    if (isPerUnit) {
        await pushPerUnit(sock, jid, userSession, ctx);
        return;
    }
    const flow = userSession.heladoFlow;
    const dbFields = getDbFields();
    userSession.phase = HELADO_QUANTITY;
    const obs = flow.observaciones ? `\nObservaciones: ${flow.observaciones}` : '';
    const lines = flow.toppingsSeleccionados.length
        ? flow.toppingsSeleccionados.map(t => {
            const precio = parseFloat(String(t[dbFields.productPrice] || '').replace(/[^0-9]/g, '')) || 0;
            return `• ${t[dbFields.productName] || t}${precio ? ` - ${money(precio)}` : ''}`;
        }).join('\n')
        : 'sin toppings';
    await say(sock, jid, `✅ Toppings:\n${lines}${obs}\n\n¿Cuántas unidades deseas?`, ctx);
}

/**
 * Resuelve la sugerencia de topping pendiente (ver findFuzzyToppingCandidates):
 * el cliente responde confirmando uno de los candidatos (por número o
 * nombre) o descartándolos ("no"/"ninguno") - en ese caso, y SOLO en ese
 * caso, el texto original queda como nota, igual que antes de este arreglo.
 *
 * Bug real (27 sep 2026, reporte de Johan en vivo probando con una clienta
 * real): escribió "Birbujet" (typo de "Burbujet", topping real T4) y quedó
 * anotado como nota sin más, en vez de intentar reconocerlo. Notas debe
 * seguir siendo para lo que de verdad no es un topping (ej. "no quiero
 * fruta", "no quiero queso" en una ensalada) - no para un nombre real mal
 * escrito que el catálogo sí puede resolver con confianza.
 */
async function resolveToppingGuess(sock, jid, text, userSession, ctx) {
    const flow = userSession.heladoFlow;
    const guess = flow.pendingToppingGuess;
    flow.pendingToppingGuess = null;
    const dbFields = getDbFields();
    const input = stripAccents(text.toLowerCase().trim());

    if (/^(no|ninguno?|ninguna?|nada)$/i.test(input)) {
        // La nota queda en el ámbito correcto: si era de una unidad
        // puntual ("cada una diferente"), en las observaciones de ESA
        // unidad (customization.currentObs) - no en las del flow completo,
        // que aplicarían a todo el pedido.
        if (guess.isPerUnit) {
            flow.customization.currentObs = [flow.customization.currentObs, guess.raw].filter(Boolean).join(', ');
        } else {
            flow.observaciones = flow.observaciones ? `${flow.observaciones}, ${guess.raw}` : guess.raw;
        }
        await say(sock, jid, `👍 Anotado como nota: *${guess.raw}*.`, ctx);
        await finishToppingsStep(sock, jid, userSession, ctx, guess.isPerUnit);
        return;
    }

    const numMatch = input.match(/^(\d+)$/);
    let chosen = numMatch ? (guess.candidates[parseInt(numMatch[1], 10) - 1] || null) : null;
    if (!chosen) {
        chosen = guess.candidates.find(c => {
            const name = stripAccents(String(c[dbFields.productName] || '').toLowerCase());
            return name === input || (input.length >= 3 && (input.includes(name) || name.includes(input)));
        });
    }
    if (!chosen) {
        // Ni confirmó un candidato ni descartó con claridad - reintenta.
        flow.pendingToppingGuess = guess;
        await say(sock, jid, buildToppingGuessQuestion(guess, dbFields), ctx);
        return;
    }

    const list = guess.isPerUnit ? flow.customization.currentToppings : flow.toppingsSeleccionados;
    if (!list.find(x => (x.CodigoProducto || x) === (chosen.CodigoProducto || chosen))) {
        list.push(chosen);
    }
    const precio = parseFloat(String(chosen[dbFields.productPrice] || '').replace(/[^0-9]/g, '')) || 0;
    await say(sock, jid, `✅ Anotado: *${chosen[dbFields.productName] || chosen}*${precio ? ` (+${money(precio)})` : ''}.`, ctx);
    await finishToppingsStep(sock, jid, userSession, ctx, guess.isPerUnit);
}

/**
 * Paso 2: toppings opcionales. El cliente responde por NOMBRE (sin códigos):
 *  - "no/sin/nada" → avanza.
 *  - "lista"/"cuáles hay" → muestra la lista agrupada por categoría y se queda.
 *  - "todos" → agrega todos los toppings.
 *  - Nombres → se resuelven contra el catálogo (fuzzy) y se confirman con precio.
 *  - Palabras sin resolver → observaciones de texto libre (ej: "sin arequipe").
 */
async function handleToppings(sock, jid, text, userSession, ctx) {
    const flow = userSession.heladoFlow;
    if (flow.pendingToppingGuess) { await resolveToppingGuess(sock, jid, text, userSession, ctx); return; }
    const dbFields = getDbFields();
    const toppingsList = buildOptionLists(ctx).toppings;
    let input = stripAccents(text.toLowerCase().trim());
    const noKeywordsRegex = /^(sin|no|ninguno?|ninguna?|nada|0)$/i;

    if ((noKeywordsRegex.test(input) || isToppingDone(input)) && flow.toppingsSeleccionados.length && !/^(sin|ninguno?|ninguna?|0)$/.test(input)) {
        // "asi esta bien" / "no" con toppings ya elegidos: se conservan y se avanza.
        await finishToppingsStep(sock, jid, userSession, ctx, false);
        return;
    }
    if (noKeywordsRegex.test(input) || isToppingDone(input)) {
        userSession.phase = HELADO_QUANTITY;
        await say(sock, jid, `✅ Sin toppings.\n\n¿Cuántas unidades deseas?`, ctx);
        return;
    }

    // "¿cuáles hay?" / "lista" (en cualquier posición, ej: "léame la lista de
    // todos") → mostrar opciones agrupadas y quedarse en el paso. El input ya
    // viene sin acentos (stripAccents), por eso se usan formas planas.
    if (/lista|listame|listeme|liste|opciones|cuales|que hay|que toppings|mostrame|muestrame|dame la lista/.test(input)) {
        const lista = formatToppingsGrouped(ctx) || '_No hay toppings disponibles._';
        await say(sock, jid,
            `📍 *Toppings disponibles:*\n\n${lista}\n\n` +
            `_Escribe los nombres que quieras (ej: "oreo y arándano") o "no" para continuar._`, ctx);
        return;
    }

    // "todos" / "de todo" → agregar todos, SOLO si no dice nada más (ver
    // interpretToppingAllKeyword). Se ignora si pide la LISTA de todos.
    const allKeyword = interpretToppingAllKeyword(input);
    if (allKeyword.kind === 'qualified') {
        if (!allKeyword.rest) {
            await say(sock, jid,
                `👍 ¿Cuál topping quieres? Escribe el nombre de cada uno (ej: "oreo y queso") o *"no"* para continuar sin toppings.`, ctx);
            return;
        }
        input = allKeyword.rest;
    }
    if (allKeyword.kind === 'all') {
        for (const t of toppingsList) {
            if (!flow.toppingsSeleccionados.find(x => (x.CodigoProducto || x) === (t.CodigoProducto || t))) {
                flow.toppingsSeleccionados.push(t);
            }
        }
        userSession.phase = HELADO_QUANTITY;
        // Mismo formato que la confirmación por nombre (lista con precio) -
        // "le ponemos de todo" sin decir QUÉ es "todo" era inconsistente con
        // el resto del flujo (sabores, toppings por nombre, siempre listan).
        const allLines = toppingsList.map(t => {
            const precio = parseFloat(String(t[dbFields.productPrice] || '').replace(/[^0-9]/g, '')) || 0;
            return `• ${t[dbFields.productName] || t}${precio ? ` - ${money(precio)}` : ''}`;
        }).join('\n');
        await say(sock, jid, `✅ ¡Le ponemos de todo! 😋\n\n${allLines}\n\n¿Cuántas unidades deseas?`, ctx);
        return;
    }

    const tokens = input.split(/[,\s]+/).map(t => t.trim()).filter(Boolean);
    const meaningful = tokens.filter(t => !TOPPING_STOPWORDS.has(t) && t.length >= 2);

    if (meaningful.length === 0) {
        if (await classifyOrderInput(sock, jid, text, userSession, ctx)) return;
        await say(sock, jid, `❌ No reconocí esos toppings. Escribe *"lista"* para ver las opciones, o *"no"* para continuar.`, ctx);
        return;
    }

    const added = [];
    const observaciones = [];
    let matchedSomething = false;

    // Intento 1: la frase completa ("gomitas trululu", "galletas oreo") como un
    // único topping. Evita que "gomitas" parcial resuelva a "gomitas de osito".
    const joinedPhrase = meaningful.join(' ');
    let wholeMatch = joinedPhrase.length >= 2 ? findBestTopping(joinedPhrase, toppingsList, dbFields) : null;
    if (wholeMatch && !phraseCoversAllWords(wholeMatch, meaningful, dbFields)) wholeMatch = null;
    if (wholeMatch) {
        matchedSomething = true;
        if (!flow.toppingsSeleccionados.find(x => (x.CodigoProducto || x) === (wholeMatch.CodigoProducto || wholeMatch))) {
            flow.toppingsSeleccionados.push(wholeMatch);
            added.push(wholeMatch);
        }
    } else {
        for (const tok of toppingUnits(input, meaningful)) {
            const m = tok.match(/^t(\d+)$/i);
            let top = null;
            if (m) {
                top = toppingsList[parseInt(m[1], 10) - 1] || null;
                if (!top) {
                    await say(sock, jid, `❌ No encontré el topping *${tok.toUpperCase()}*. Escribe el nombre o *"lista"* para ver las opciones.`, ctx);
                    return;
                }
            } else {
                top = findBestTopping(stripAccents(String(tok).toLowerCase()), toppingsList, dbFields);
            }
            if (top) {
                matchedSomething = true;
                if (!flow.toppingsSeleccionados.find(x => (x.CodigoProducto || x) === (top.CodigoProducto || top))) {
                    flow.toppingsSeleccionados.push(top);
                    added.push(top);
                }
            } else if (!/^\d+$/.test(tok)) {
                // Bug real (27 sep 2026): antes de archivarlo como nota,
                // intentar reconocerlo como un nombre real mal escrito (ej.
                // "Birbujet" -> "Burbujet") - solo si de verdad no hay
                // ningún candidato parecido se guarda como nota (ese caso
                // sigue igual, ej: "no quiero fruta").
                const candidates = findFuzzyToppingCandidates(tok, toppingsList, dbFields);
                if (candidates.length > 0) {
                    flow.pendingToppingGuess = { raw: tok, candidates, isPerUnit: false };
                    await say(sock, jid, buildToppingGuessQuestion(flow.pendingToppingGuess, dbFields), ctx);
                    return;
                }
                observaciones.push(tok);
            }
        }
    }

    // No resolvió nada útil → respaldo del clasificador híbrido antes del error
    if (!matchedSomething && observaciones.length === 0 && meaningful.length > 0) {
        if (await classifyOrderInput(sock, jid, text, userSession, ctx)) return;
        await say(sock, jid, `❌ No reconocí esos toppings. Escribe *"lista"* para ver las opciones, o *"no"* para continuar.`, ctx);
        return;
    }

    if (observaciones.length) {
        flow.observaciones = flow.observaciones
            ? `${flow.observaciones}, ${observaciones.join(', ')}`
            : observaciones.join(', ');
    }
    // Cierre factorizado (finishToppingsStep) para que también lo use
    // resolveToppingGuess al terminar de resolver una sugerencia pendiente -
    // muestra siempre la lista COMPLETA acumulada, no solo lo nuevo de este
    // mensaje (bug real ya corregido antes: un topping anotado en un mensaje
    // previo no debía "desaparecer" del resumen).
    await finishToppingsStep(sock, jid, userSession, ctx, false);
}

/**
 * Detecta si el mensaje es una interacción de toppings (lista o nombres de
 * topping). Se usa en la fase de cantidad para no perder la selección de
 * toppings cuando el cliente sigue agregando (ej: "Wafer", "cereal flips",
 * "dame la lista") y el bot ya estaba preguntando cuántas unidades.
 */
function isToppingsRequest(text, ctx) {
    const input = stripAccents(String(text || '').toLowerCase());
    if (/lista|listame|listeme|opciones|cuales|topping/.test(input)) return true;
    const dbFields = getDbFields();
    const toppingsList = buildOptionLists(ctx).toppings;
    const tokens = input.split(/[,\s]+/).map(t => t.trim()).filter(Boolean)
        .filter(t => !TOPPING_STOPWORDS.has(t) && t.length >= 2 && !/^\d+$/.test(t));
    return tokens.some(tok => {
        const target = stripAccents(String(tok).toLowerCase());
        return toppingsList.some(p => {
            const name = stripAccents(String(p[dbFields.productName] || '').toLowerCase());
            return name === target || (target.length >= 3 && name.includes(target)) || target.includes(name);
        });
    });
}

/**
 * Paso 3: cantidad → agrega al carrito (con sabores/toppings/observaciones)
 * y continúa con las opciones de post-compra.
 */
async function handleQuantity(sock, jid, text, userSession, ctx, skipUnitsQuestion) {
    const flow = userSession.heladoFlow;
    const dbFields = getDbFields();
    const parts = text.trim().split(/\s+/);
    const qty = parseInt(parts[0], 10);

    if (isNaN(qty) || qty < 1 || qty > 100) {
        // Sigue agregando toppings ("wafer", "cereal flips", "lista") en vez de
        // responder cantidad → dejarlo seleccionar toppings sin perder el flujo.
        if (isToppingsRequest(text, ctx)) {
            await handleToppings(sock, jid, text, userSession, ctx);
            return;
        }
        if (await classifyOrderInput(sock, jid, text, userSession, ctx)) return;
        await say(sock, jid, '❌ Por favor ingresa una cantidad válida (entre 1 y 100).\n\n_Ejemplo: "1" o "2 sin arequipe"_', ctx);
        return;
    }

    const obs = parts.slice(1).join(' ');
    const observacionesFinal = [flow.observaciones, obs].filter(Boolean).join(', ');

    const product = flow.product;
    const nombre = getProductName(product);

    // Varias unidades de un producto personalizable (sabores/toppings):
    // siempre validar si TODAS llevan la misma personalización o cada una
    // diferente (tanto en el flujo interactivo como en la cascada de pedido
    // completo). skipUnitsQuestion solo lo usan llamadas internas puntuales.
    const hasOptions = (flow.counts.sabores > 0 || flow.counts.toppings > 0);
    if (qty > 1 && hasOptions && !skipUnitsQuestion) {
        flow.customization = {
            qty,
            mode: null,
            units: [],
            currentUnit: 0,
            currentSabores: [],
            currentToppings: [],
            currentObs: ''
        };
        userSession.phase = HELADO_UNITS_MODE;
        // Se le dice QUÉ eligió, para que la pregunta ("¿lo mismo o diferente?") sea explícita.
        const nombresDe = (l) => (l || []).map(x => getProductName(x) || (x && x.nombre) || String(x || '')).filter(Boolean);
        const saboresElegidos = nombresDe(flow.saboresSeleccionados);
        const toppingsElegidos = nombresDe(flow.toppingsSeleccionados);
        const tieneToppings = toppingsElegidos.length > 0;
        const saboresTxt = saboresElegidos.length ? `sabor${saboresElegidos.length > 1 ? 'es' : ''} *${saboresElegidos.join(', ')}*` : 'los sabores que elegiste';
        const toppingsTxt = tieneToppings ? ` y toppings *${toppingsElegidos.join(', ')}*` : ' y sin toppings';
        await say(sock, jid,
            `🔄 Vas a pedir *${qty} unidades* de *${nombre}* con ${saboresTxt}${toppingsTxt}.

` +
            `¿Las ${qty} llevan *lo mismo* (los mismos sabores${tieneToppings ? ' y los mismos toppings' : ''}), o quieres *cada una diferente*?

` +
            `*1)* Todas iguales
*2)* Cada una diferente

_Escribe el número de la opción._`, ctx);
        return;
    }

    // Precios en formato COP pueden venir como string "4.000" o número 4000.
    // Eliminar separadores de miles antes de parsear (parseFloat("4.000") === 4, bug).
    const precioBase = parseFloat(String(product[dbFields.productPrice] || '').replace(/[^0-9]/g, '')) || 0;
    const precio = precioBase + sumToppingsPrice(flow.toppingsSeleccionados, dbFields);

    const cartItem = {
        codigo: product[dbFields.productCode] || product.CodigoProducto || `TEMP-${Date.now()}`,
        nombre,
        precio,
        cantidad: qty,
        observaciones: observacionesFinal,
        sabores: flow.saboresSeleccionados.map(s => s[dbFields.productName] || s),
        toppings: mapToppingsWithPrice(flow.toppingsSeleccionados, dbFields),
        subtotal: precio * qty
    };

    ensureCarrito(userSession).push(cartItem);

    resetGuidedState(userSession);
    userSession.errorCount = 0;

    // Continuar con el siguiente producto guiado pedido por voz, si quedó en cola
    if (Array.isArray(userSession.pendingVoiceGuided) && userSession.pendingVoiceGuided.length > 0) {
        const next = userSession.pendingVoiceGuided.shift();
        await handleProductOptions(sock, jid, next.product, userSession, ctx);
        return;
    }
    userSession.pendingVoiceGuided = null;
    userSession.phase = HELADO_POST_ADD;
    userSession.awaitingField = null;

    const saboresText = cartItem.sabores.length ? ` · Sabores: ${cartItem.sabores.join(', ')}` : '';
    const toppingsText = cartItem.toppings.length ? ` · Toppings: ${formatToppingsList(cartItem.toppings)}` : '';
    const obsText = observacionesFinal ? ` · Obs: ${observacionesFinal}` : '';
    await say(sock, jid,
        `✅ ${qty}x *${nombre}*${saboresText}${toppingsText}${obsText} - *${money(precio * qty)}*`, ctx);

    // Corrección 2026-09-02 (Johan, mismo bug de la ensalada de frutas): este
    // es el camino del flujo guiado interactivo (el que realmente usó el
    // cliente real) - afterAddToCarrito ya avisaba "se prepara a partir de
    // las 2:00pm" para pedidos por texto/voz, pero este camino se lo saltaba.
    if (!businessHours.isWithinBusinessHours() && !isOutOfHoursOrderable(cartItem.codigo)) {
        await say(sock, jid, `_⏰ ${nombre} lo preparamos a partir de las 2:00pm — ya te lo dejé anotado en el pedido._`, ctx);
    }

    await sendPostAddOptions(sock, jid, ctx, userSession);
}

/**
 * Paso 3b (fase HELADO_UNITS_MODE): el cliente pidió varias unidades de un
 * producto personalizable. Preguntó el bot si TODAS llevan los mismos
 * sabores/toppings o cada una diferente.
 *  - "1" (todas iguales) → un solo ítem con cantidad = qty y la misma
 *    personalización ya elegida.
 *  - "2" (cada una diferente) → se recorre unidad por unidad (sabores →
 *    toppings) y se crea un ítem de carrito por unidad.
 */
/**
 * Modo "cada una diferente": arranca la personalización por unidad.
 *
 * Bug real (26 sep 2026): antes esto reseteaba todo a cero y le volvía a
 * pedir al cliente los sabores/toppings de la unidad 1 desde el inicio -
 * pero el cliente YA los había elegido, ANTES de que se le preguntara la
 * cantidad (ej: eligió Arequipe x3 + queso para "Volcán de Gomitas", y
 * DESPUÉS dijo que quería 2 unidades). Esa elección ya hecha es, en la
 * práctica, la personalización de la unidad 1 - pedirla otra vez es
 * redundante y confunde ("ya había pedido la del primero, solo debía pedir
 * las del segundo"). Se usa lo ya elegido como unidad 1 y se salta directo
 * a pedir la unidad 2 (o a finalizar de una si qty era 2 y ya se completó).
 */
async function startEachCustomization(sock, jid, userSession, ctx) {
    const flow = userSession.heladoFlow;
    const customization = flow.customization;
    customization.mode = 'each';
    customization.units = [{
        sabores: [...flow.saboresSeleccionados],
        toppings: [...flow.toppingsSeleccionados],
        observaciones: flow.observaciones || ''
    }];
    customization.currentUnit = 1;
    customization.currentSabores = [];
    customization.currentToppings = [];
    customization.currentObs = '';
    if (customization.currentUnit < customization.qty) {
        await askPerUnitSabores(sock, jid, userSession, ctx);
    } else {
        await finalizeEachCustomization(sock, jid, userSession, ctx);
    }
}

async function handleUnitsMode(sock, jid, text, normalized, userSession, ctx) {
    const flow = userSession.heladoFlow;
    const customization = flow.customization;
    if (/^(1|igual|iguales|igualitas|las mismas|los mismos|mismos|todas iguales|todos iguales|lo mismo|misma combinacion|igual para todos)$/.test(normalized)) {
        customization.mode = 'same';
        await finalizeSameCustomization(sock, jid, userSession, ctx);
        return;
    }
    if (/^(2|diferente|diferentes|cada una|cada unidad|cada uno|distintos|distintas|variados|variadas)$/.test(normalized)) {
        await startEachCustomization(sock, jid, userSession, ctx);
        return;
    }

    // Regla fija: si ninguna regex exacta calzó (ej. "Es 1 no dos", una
    // corrección en lenguaje natural), antes de repetir la pregunta se le
    // pregunta a la IA cuál de las 2 opciones quiso decir el cliente - caso
    // real: esto dejaba al cliente pegado repitiendo la pregunta hasta que
    // pedía hablar con un humano.
    const choice = await heladeriaAi.classifyChoice(text, [
        { id: 'same', label: 'Todas iguales (mismos sabores y toppings)' },
        { id: 'each', label: 'Cada una diferente' }
    ], `¿Quieres que las ${customization.qty} unidades lleven los mismos sabores y toppings o diferentes para cada una?`);
    if (choice === 'same') {
        customization.mode = 'same';
        await finalizeSameCustomization(sock, jid, userSession, ctx);
        return;
    }
    if (choice === 'each') {
        await startEachCustomization(sock, jid, userSession, ctx);
        return;
    }

    await say(sock, jid,
        `🔄 ¿Quieres que las *${customization.qty} unidades* lleven los *mismos sabores y toppings* o *diferentes* para cada una?\n\n` +
        `*1)* Todas iguales\n*2)* Cada una diferente\n\n_Escribe el número de la opción._`, ctx);
}

/**
 * Pide los sabores de la unidad actual (unidad N de qty). Si el producto no
 * tiene sabores obligatorios, salta directo a los toppings.
 */
async function askPerUnitSabores(sock, jid, userSession, ctx) {
    const flow = userSession.heladoFlow;
    const customization = flow.customization;
    const qty = customization.qty;
    const unitNum = customization.currentUnit + 1;
    if (flow.counts.sabores > 0) {
        userSession.phase = HELADO_PER_UNIT_SABORES;
        const lista = formatList(buildOptionLists(ctx).sabores, 'S', getDbFields());
        const palabra = flow.counts.sabores > 1 ? 'sabores' : 'sabor';
        await say(sock, jid,
            `🍦 Unidad *${unitNum}/${qty}* — elige *${flow.counts.sabores} ${palabra}*:\n\n` +
            `${lista || '_No hay sabores disponibles._'}\n\n` +
            `_Los sabores pueden repetirse o ser distintos. Ejemplo: s1 s2 s3_`, ctx);
    } else {
        await askPerUnitToppings(sock, jid, userSession, ctx);
    }
}

/**
 * Paso 1 de la personalización por unidad: recolección de sabores obligatorios
 * de la unidad actual (misma lógica que handleSabores, guardando en
 * flow.customization.currentSabores).
 */
async function handlePerUnitSabores(sock, jid, text, userSession, ctx) {
    const flow = userSession.heladoFlow;
    const customization = flow.customization;
    const dbFields = getDbFields();
    const saboresList = buildOptionLists(ctx).sabores;
    const input = stripAccents(text.toLowerCase().trim());
    const noKeywordsRegex = /^(sin|no|ninguno?|ninguna?|nada|0)$/i;

    if (noKeywordsRegex.test(input)) {
        await say(sock, jid,
            `❌ Para este producto los sabores son obligatorios. Elige *${flow.counts.sabores}* ${flow.counts.sabores > 1 ? 'sabores' : 'sabor'} (pueden repetirse, ej: *s1 s1*).`, ctx);
        return;
    }

    // Regla fija: la seleccion acepta numero, codigo (S<n>) o nombre - un
    // numero "pelado" (ej. "1" en vez de "S1") es tan valido como el codigo
    // en este paso (no hay ambiguedad con cantidad aca, esa fase es distinta).
    const tokensRaw = input.split(/[,\s]+/).map(t => t.trim()).filter(Boolean)
        .filter(t => !SABOR_STOPWORDS.has(t) && (t.length >= 2 || /^\d+$/.test(t)));
    const tokens = expandSaborQuantifiers(tokensRaw, saboresList, dbFields);
    // Misma lógica que handleSabores: repetición deliberada del mismo token se
    // cuenta; dos tokens distintos que resuelven al mismo sabor se cuentan una vez.
    const pushedThisMessage = new Set();
    const tokenProduct = new Map();
    for (const tok of tokens) {
        if (customization.currentSabores.length >= flow.counts.sabores) break;
        const m = tok.match(/^s(\d+)$/i) || tok.match(/^(\d+)$/);
        let sabor = null;
        if (m) {
            const idx = parseInt(m[1], 10) - 1;
            sabor = saboresList[idx] || null;
            if (!sabor) {
                await say(sock, jid, `❌ No encontré el sabor *${tok.toUpperCase()}*. Usa un código entre S1 y S${saboresList.length}.`, ctx);
                return;
            }
        } else {
            sabor = saboresList.find(s => normSaborName(s, dbFields).includes(tok)) || null;
        }
        if (!sabor) {
            if (await classifyOrderInput(sock, jid, text, userSession, ctx)) return;
            await say(sock, jid, `❌ No reconocí "${tok}". Escribe códigos como *S1*, *S2* o el nombre del sabor.`, ctx);
            return;
        }
        const id = sabor.CodigoProducto || sabor;
        if (pushedThisMessage.has(id) && tokenProduct.get(tok) !== id) continue;
        pushedThisMessage.add(id);
        tokenProduct.set(tok, id);
        customization.currentSabores.push(sabor);
    }

    const sel = customization.currentSabores;
    const nombres = sel.map(s => s[dbFields.productName] || s).join(', ');

    if (sel.length < flow.counts.sabores) {
        const falta = flow.counts.sabores - sel.length;
        const faltan = falta > 1 ? `Te faltan *${falta}* sabores más` : `Te falta *1* sabor más`;
        await say(sock, jid,
            `✅ ${nombres ? `Sabores hasta ahora: *${nombres}*.` : ''} ${faltan}.\n\n_Los sabores pueden repetirse o ser distintos. Ejemplo: s2 s2_`, ctx);
        return;
    }

    // Sabores de la unidad completos → toppings opcionales
    if (flow.counts.toppings > 0) {
        userSession.phase = HELADO_PER_UNIT_TOPPINGS;
        await say(sock, jid,
            `✅ Sabores unidad *${customization.currentUnit + 1}*: *${nombres}*.\n\n` +
            `📍 *Toppings (opcional):* ¿Le agregamos algún topping? Tienen costo adicional. 🍓🍫\n\n` +
            `${formatToppingsGrouped(ctx) || '_No hay toppings disponibles._'}\n\n` +
            `_Escribe el código (T1, T2...) o el nombre que quieras (ej: "oreo y arándano"), "todos", o "no" para continuar._`, ctx);
    } else {
        await pushPerUnit(sock, jid, userSession, ctx);
    }
}

/**
 * Paso 2 de la personalización por unidad: toppings opcionales de la unidad
 * actual (misma lógica que handleToppings, guardando en
 * flow.customization.currentToppings). Al terminar pasa a la siguiente unidad
 * o finaliza el pedido.
 */
async function handlePerUnitToppings(sock, jid, text, userSession, ctx) {
    const flow = userSession.heladoFlow;
    if (flow.pendingToppingGuess) { await resolveToppingGuess(sock, jid, text, userSession, ctx); return; }
    const customization = flow.customization;
    const dbFields = getDbFields();
    const toppingsList = buildOptionLists(ctx).toppings;
    let input = stripAccents(text.toLowerCase().trim());
    const noKeywordsRegex = /^(sin|no|ninguno?|ninguna?|nada|0)$/i;

    const prevUnit = customization.units[customization.units.length - 1];
    if (prevUnit && isSameAsPreviousToppings(input)) {
        for (const t of prevUnit.toppings || []) {
            const code = t.CodigoProducto || t;
            if (!customization.currentToppings.find(x => (x.CodigoProducto || x) === code)) customization.currentToppings.push(t);
        }
        const nombres = customization.currentToppings.map(t => t[dbFields.productName] || t).join(', ');
        await say(sock, jid, nombres ? `✅ Mismos toppings de la unidad anterior: *${nombres}*.` : `✅ Igual que la anterior: sin toppings.`, ctx);
        await pushPerUnit(sock, jid, userSession, ctx);
        return;
    }
    if (noKeywordsRegex.test(input) || isToppingDone(input)) {
        await pushPerUnit(sock, jid, userSession, ctx);
        return;
    }

    if (/lista|listame|listeme|liste|opciones|cuales|que hay|que toppings|mostrame|muestrame|dame la lista/.test(input)) {
        const lista = formatToppingsGrouped(ctx) || '_No hay toppings disponibles._';
        await say(sock, jid,
            `📍 *Toppings disponibles (unidad ${customization.currentUnit + 1}):*\n\n${lista}\n\n` +
            `_Escribe los nombres que quieras (ej: "oreo y arándano") o "no" para continuar._`, ctx);
        return;
    }

    // Mismo criterio que handleToppings (interpretToppingAllKeyword): "todos
    // de chocolate" / "todos iguales" NUNCA agregan el catálogo completo.
    const allKeyword = interpretToppingAllKeyword(input);
    if (allKeyword.kind === 'qualified') {
        if (!allKeyword.rest) {
            await say(sock, jid,
                `👍 ¿Cuál topping quieres para la *unidad ${customization.currentUnit + 1}*? Escribe el nombre de cada uno (ej: "oreo y queso") o *"no"* para continuar sin toppings.`, ctx);
            return;
        }
        input = allKeyword.rest;
    }
    if (allKeyword.kind === 'all') {
        for (const t of toppingsList) {
            if (!customization.currentToppings.find(x => (x.CodigoProducto || x) === (t.CodigoProducto || t))) {
                customization.currentToppings.push(t);
            }
        }
        await pushPerUnit(sock, jid, userSession, ctx);
        return;
    }

    const tokens = input.split(/[,\s]+/).map(t => t.trim()).filter(Boolean);
    const meaningful = tokens.filter(t => !TOPPING_STOPWORDS.has(t) && t.length >= 2);

    if (meaningful.length === 0) {
        if (await classifyOrderInput(sock, jid, text, userSession, ctx)) return;
        await say(sock, jid, `❌ No reconocí esos toppings. Escribe *"lista"* para ver las opciones, o *"no"* para continuar.`, ctx);
        return;
    }

    const added = [];
    const observaciones = [];
    let matchedSomething = false;

    const joinedPhrase = meaningful.join(' ');
    let wholeMatch = joinedPhrase.length >= 2 ? findBestTopping(joinedPhrase, toppingsList, dbFields) : null;
    if (wholeMatch && !phraseCoversAllWords(wholeMatch, meaningful, dbFields)) wholeMatch = null;
    if (wholeMatch) {
        matchedSomething = true;
        if (!customization.currentToppings.find(x => (x.CodigoProducto || x) === (wholeMatch.CodigoProducto || wholeMatch))) {
            customization.currentToppings.push(wholeMatch);
            added.push(wholeMatch);
        }
    } else {
        for (const tok of toppingUnits(input, meaningful)) {
            const m = tok.match(/^t(\d+)$/i);
            let top = null;
            if (m) {
                top = toppingsList[parseInt(m[1], 10) - 1] || null;
                if (!top) {
                    await say(sock, jid, `❌ No encontré el topping *${tok.toUpperCase()}*. Escribe el nombre o *"lista"* para ver las opciones.`, ctx);
                    return;
                }
            } else {
                top = findBestTopping(stripAccents(String(tok).toLowerCase()), toppingsList, dbFields);
            }
            if (top) {
                matchedSomething = true;
                if (!customization.currentToppings.find(x => (x.CodigoProducto || x) === (top.CodigoProducto || top))) {
                    customization.currentToppings.push(top);
                    added.push(top);
                }
            } else if (!/^\d+$/.test(tok)) {
                // Mismo arreglo que handleToppings: intentar reconocer un
                // nombre real mal escrito antes de archivarlo como nota.
                const candidates = findFuzzyToppingCandidates(tok, toppingsList, dbFields);
                if (candidates.length > 0) {
                    flow.pendingToppingGuess = { raw: tok, candidates, isPerUnit: true };
                    await say(sock, jid, buildToppingGuessQuestion(flow.pendingToppingGuess, dbFields), ctx);
                    return;
                }
                observaciones.push(tok);
            }
        }
    }

    if (!matchedSomething && observaciones.length === 0 && meaningful.length > 0) {
        if (await classifyOrderInput(sock, jid, text, userSession, ctx)) return;
        await say(sock, jid, `❌ No reconocí esos toppings. Escribe *"lista"* para ver las opciones, o *"no"* para continuar.`, ctx);
        return;
    }

    customization.currentObs = [customization.currentObs, observaciones.join(', ')].filter(Boolean).join(', ');
    await pushPerUnit(sock, jid, userSession, ctx);
}

/**
 * Guarda la personalización de la unidad actual en flow.customization.units.
 * Si quedan unidades por personalizar, pide los sabores de la siguiente;
 * si no, finaliza el pedido creando un ítem de carrito por unidad.
 */
async function pushPerUnit(sock, jid, userSession, ctx) {
    const customization = userSession.heladoFlow.customization;
    customization.units.push({
        sabores: [...customization.currentSabores],
        toppings: [...customization.currentToppings],
        observaciones: customization.currentObs
    });
    customization.currentUnit += 1;
    customization.currentSabores = [];
    customization.currentToppings = [];
    customization.currentObs = '';
    if (customization.currentUnit < customization.qty) {
        await askPerUnitSabores(sock, jid, userSession, ctx);
    } else {
        await finalizeEachCustomization(sock, jid, userSession, ctx);
    }
}

/**
 * Modo "todas iguales": un solo ítem de carrito con cantidad = qty y la misma
 * personalización (sabores/toppings/observaciones) ya elegida en el flujo.
 */
async function finalizeSameCustomization(sock, jid, userSession, ctx) {
    const flow = userSession.heladoFlow;
    const customization = flow.customization;
    const qty = customization.qty;
    const product = flow.product;
    const dbFields = getDbFields();
    const nombre = getProductName(product);
    const precioBase = parseFloat(String(product[dbFields.productPrice] || '').replace(/[^0-9]/g, '')) || 0;
    const precio = precioBase + sumToppingsPrice(flow.toppingsSeleccionados, dbFields);

    const cartItem = {
        codigo: product[dbFields.productCode] || product.CodigoProducto || `TEMP-${Date.now()}`,
        nombre,
        precio,
        cantidad: qty,
        observaciones: flow.observaciones || '',
        sabores: flow.saboresSeleccionados.map(s => s[dbFields.productName] || s),
        toppings: mapToppingsWithPrice(flow.toppingsSeleccionados, dbFields),
        subtotal: precio * qty
    };
    ensureCarrito(userSession).push(cartItem);
    await afterAddToCarrito(sock, jid, userSession, ctx, [cartItem]);
}

/**
 * Modo "cada una diferente": un ítem de carrito por unidad, cada uno con sus
 * propios sabores/toppings/observaciones.
 */
async function finalizeEachCustomization(sock, jid, userSession, ctx) {
    const flow = userSession.heladoFlow;
    const customization = flow.customization;
    const product = flow.product;
    const dbFields = getDbFields();
    const nombre = getProductName(product);
    const precioBase = parseFloat(String(product[dbFields.productPrice] || '').replace(/[^0-9]/g, '')) || 0;
    const baseCodigo = product[dbFields.productCode] || product.CodigoProducto || 'TEMP';

    const cartItems = customization.units.map((unit, i) => {
        const precio = precioBase + sumToppingsPrice(unit.toppings, dbFields);
        return {
            codigo: `${baseCodigo}-${i + 1}`,
            nombre,
            precio,
            cantidad: 1,
            observaciones: unit.observaciones || '',
            sabores: (unit.sabores || []).map(s => s[dbFields.productName] || s),
            toppings: mapToppingsWithPrice(unit.toppings, dbFields),
            subtotal: precio
        };
    });
    ensureCarrito(userSession).push(...cartItems);
    await afterAddToCarrito(sock, jid, userSession, ctx, cartItems);
}

/**
 * Cierre común después de agregar ítems al carrito (producto guiado ya
 * personalizado): limpia el estado, confirma con el resumen de cada ítem y
 * muestra las opciones de post-compra.
 */
async function afterAddToCarrito(sock, jid, userSession, ctx, cartItems) {
    resetGuidedState(userSession);
    userSession.errorCount = 0;

    // Continuar con el siguiente producto guiado pedido por voz, si quedó en cola
    if (Array.isArray(userSession.pendingVoiceGuided) && userSession.pendingVoiceGuided.length > 0) {
        const next = userSession.pendingVoiceGuided.shift();
        await handleProductOptions(sock, jid, next.product, userSession, ctx);
        return;
    }
    userSession.pendingVoiceGuided = null;
    userSession.phase = HELADO_POST_ADD;
    userSession.awaitingField = null;

    const lines = cartItems.map(it => {
        const saboresText = it.sabores.length ? ` · Sabores: ${it.sabores.join(', ')}` : '';
        const toppingsText = it.toppings.length ? ` · Toppings: ${formatToppingsList(it.toppings)}` : '';
        const obsText = it.observaciones ? ` · Obs: ${it.observaciones}` : '';
        return `✅ ${it.cantidad}x *${it.nombre}*${saboresText}${toppingsText}${obsText} - *${money(it.precio * it.cantidad)}*`;
    }).join('\n');
    await say(sock, jid, lines, ctx);

    // Pedido de Johan: fuera de horario, solo las cajas de helado (5L/10L)
    // se preparan de una vez - avisar si algo del carrito no aplica.
    if (!businessHours.isWithinBusinessHours()) {
        const noAplican = cartItems.filter(it => !isOutOfHoursOrderable(it.codigo));
        if (noAplican.length > 0) {
            await say(sock, jid, `_⏰ ${noAplican.map(it => it.nombre).join(', ')} lo preparamos a partir de las 2:00pm — ya te lo dejé anotado en el pedido._`, ctx);
        }
    }
    await sendPostAddOptions(sock, jid, ctx, userSession);
}

/**
 * Resuelve productos del menú contra el cache del catálogo (patrón pescadería).
 * @param {Array} items - Items con {codigo, nombre, cantidad}
 * @param {Object} ctx - Contexto global
 * @returns {Array} Productos resueltos {product, cantidad, precio}
 */
function resolveProducts(items, ctx) {
    const cache = getProducts(ctx);
    const dbFields = getDbFields();
    const resolved = [];
    // Quita la 's' final de cada palabra para que variantes en plural ("conos
    // sencillos", "copas osito") matcheen con el nombre del catálogo.
    const depluralize = (s) => String(s || '').split(' ').map(w => w.replace(/s$/, '')).join(' ');
    for (const it of (items || [])) {
        const targetCode = stripAccents(String(it.codigo || '')).toLowerCase();
        const targetName = stripAccents(String(it.nombre || '')).toLowerCase();
        const targetNameSingular = depluralize(targetName);
        const product = cache.find(p => {
            const code = stripAccents(String(p[dbFields.productCode] || '')).toLowerCase();
            const name = stripAccents(String(p[dbFields.productName] || '')).toLowerCase();
            if (targetCode && code === targetCode) return true;
            if (targetName && (name === targetName || name.includes(targetName) || targetName.includes(name))) return true;
            if (targetNameSingular && (name === targetNameSingular || name.includes(targetNameSingular) || targetNameSingular.includes(name))) return true;
            return false;
        });
        if (product) {
            const precio = parseFloat(String(product[dbFields.productPrice] || '').replace(/[^0-9]/g, '')) || 0;
            resolved.push({
                product,
                cantidad: Math.max(1, parseInt(it.cantidad || 1, 10) || 1),
                precio
            });
        }
    }
    return resolved;
}

/**
 * Agrega productos resueltos al carrito y deja la sesión en post_add_options
 * para que el flujo determinista continúe (seguir / pagar / menú).
 */
async function addResolvedProducts(sock, jid, resolved, userSession, ctx) {
    if (resolved.length === 0) return false;

    for (const r of resolved) {
        addPlainToCarrito(userSession, r);
    }

    userSession.pendingVoiceGuided = null;
    userSession.phase = HELADO_POST_ADD;
    userSession.awaitingField = null;
    userSession.errorCount = 0;

    const lines = resolved.map(r => `• ${r.cantidad}x ${getProductName(r.product)} - *${money(r.precio * r.cantidad)}*`);
    await say(sock, jid,
        `🍦 ¡Listo! Agregué a tu pedido:\n\n${lines.join('\n')}`, ctx);
    await sendPostAddOptions(sock, jid, ctx, userSession);
    return true;
}

/**
 * Intenta resolver el texto como un pedido normal del menú (ej: "2 copa
 * gusanito") ANTES de tratarlo como un encargo real por texto libre.
 *
 * Bug real (26 sep 2026): "2 de esas y una limonada" (refiriéndose a
 * productos ya mencionados en la conversación) se clasificó como
 * custom_order porque la IA no pudo resolver "esas" contra nada concreto -
 * pasó a fase ENCARGO. Desde ahí, CUALQUIER mensaje siguiente - incluso uno
 * tan claro como "2 copa gusanito" - iba directo a
 * reservationsHandler.handleEncargo, que solo sabe parsear el formato
 * "Nombre, dirección, tipo, pago, teléfono". Al no calzar, repetía las
 * instrucciones de encargo PARA SIEMPRE, sin ninguna salida, hasta escalar
 * por "mensaje repetido" - un cliente con un pedido normal y explícito
 * quedaba atrapado sin remedio.
 *
 * Match DETERMINÍSTICO contra el catálogo real (sin IA, así que no hay
 * riesgo de reclasificar mal otra vez) - si el texto trae uno o más
 * nombres de producto reales del menú, se procesa como pedido normal
 * (inicia el flujo guiado del primero que lo necesite, o agrega directo
 * los que no) y NUNCA se le vuelve a mostrar el formato de encargo para
 * ese mensaje. Soporta varios productos en un mismo mensaje (separados por
 * coma, "y" o "+"), igual que el camino normal de pedidos - un cliente
 * atrapado en encargo puede seguir pidiendo varias cosas a la vez, no solo
 * una.
 *
 * Auditoría (26 sep 2026): si interpretar el inicio de un segmento como
 * "<cantidad> <producto>" no resuelve nada real, también se prueba el
 * segmento completo tal cual - un nombre de producto que empezara con un
 * número (ej. un futuro "3 Leches") no debe perderse solo por asumir que
 * ese número es una cantidad.
 *
 * @returns {Promise<boolean>} true si se resolvió como pedido normal.
 */
async function tryHandleAsMenuOrder(sock, jid, text, userSession, ctx) {
    const t = String(text || '').trim();
    if (!t) return false;

    const segments = t.split(/\s*(?:,|\by\b|\+)\s*/i).map(s => s.trim()).filter(Boolean);
    const withQtyPrefix = [];
    for (const seg of segments) {
        const m = seg.match(/^(\d{1,3})\s*(?:x|de)?\s*(.+)$/i);
        const cantidad = m ? parseInt(m[1], 10) : 1;
        const nombre = (m ? m[2] : seg).trim();
        if (nombre.length >= 3) withQtyPrefix.push({ nombre, cantidad });
    }
    // resolveProducts busca contra TODO productsCache, que también incluye
    // sabores y toppings (componentes, no productos que se pidan solos) -
    // sin filtrarlos, un texto que solo MENCIONE una palabra que coincide
    // con un sabor/topping (ej. "chocolate", "queso", "fresa" en una frase
    // cualquiera) se resolvía como si el cliente hubiera pedido ese sabor
    // suelto como si fuera un producto. Se descartan esas categorías - acá
    // solo interesa si el mensaje nombra un producto real del menú.
    const dropSaborOTopping = (list) => list.filter(r => {
        const cat = String(r.product.Categoria || '');
        return cat !== CATEGORIA_SABORES && cat !== CATEGORIA_TOPPINGS;
    });

    let resolved = withQtyPrefix.length > 0 ? dropSaborOTopping(resolveProducts(withQtyPrefix, ctx)) : [];
    if (resolved.length === 0) {
        const asIs = segments.filter(s => s.length >= 3).map(nombre => ({ nombre, cantidad: 1 }));
        resolved = asIs.length > 0 ? dropSaborOTopping(resolveProducts(asIs, ctx)) : [];
    }
    if (resolved.length === 0) return false;

    const guided = [];
    const plain = [];
    for (const r of resolved) {
        const c = getCounts(r.product);
        (c.sabores > 0 || c.toppings > 0) ? guided.push(r) : plain.push(r);
    }
    if (plain.length > 0) {
        if (guided.length > 0) {
            const lineas = plain.map(r => `• ${r.cantidad}x ${getProductName(r.product)} - *${money(r.precio * r.cantidad)}*`).join('\n');
            await say(sock, jid, `🍦 Ya agregué a tu pedido:\n\n${lineas}\n\nAhora personalizamos los productos que lo requieren...`, ctx);
            for (const r of plain) addPlainToCarrito(userSession, r);
        } else {
            await addResolvedProducts(sock, jid, plain, userSession, ctx);
            return true;
        }
    }
    if (guided.length > 0) {
        userSession.pendingVoiceGuided = guided;
        const first = userSession.pendingVoiceGuided.shift();
        await handleProductOptions(sock, jid, first.product, userSession, ctx);
    }
    return true;
}

/**
 * El bot mismo invita, en la opción de encargos, a "simplemente dinos qué necesitas". Una descripción con
 * sustancia (varias palabras y algún dato: cantidad, evento, fecha) es un encargo real: pasa DE INMEDIATO a una
 * persona con el detalle y el enlace al chat, en vez de repetirle un formato rígido y escalar recién al segundo
 * intento. Lo llama reservations.handler antes de mostrar las instrucciones. Devuelve true si lo atendió.
 */
async function handleEncargoFreeText(sock, jid, text, userSession, ctx) {
    const palabras = String(text || '').trim().split(/\s+/).filter(Boolean);
    const parecePedido = palabras.length >= 4 && /\d|ni[ñn]os|personas|evento|fiesta|cumplea|litro|caja|bautizo|boda|reuni[oó]n|s[aá]bado|domingo|viernes|ma[ñn]ana|semana/i.test(text);
    if (!parecePedido) return false;
    userSession.errorCount = 0;
    await say(sock, jid, '💛 ¡Anotado! Le pasé tu solicitud a una persona del equipo para que te confirme disponibilidad y precio. Te escribe en un momento.', ctx);
    await handleHumanRequest(sock, jid, text, userSession, ctx, true);
    return true;
}

/**
 * Fase ENCARGO de heladería (handler.js la delega acá vía la capacidad
 * handleEncargoPhase). Envuelve reservationsHandler.handleEncargo SIN cambiar
 * lo que hace - solo cuenta los turnos en que no entendió nada.
 *
 * Bug real (replay 29-30 sep 2026): el sub-flujo de encargo repitió el MISMO
 * mensaje de instrucciones ("Para hacer un pedido especial... envía un
 * mensaje con el siguiente formato: Nombre, dirección, tipo, pago,
 * teléfono") hasta 14 veces seguidas sin escalar a humano. handleEncargo
 * nunca subía errorCount cuando no lograba parsear el mensaje, así que el
 * chequeo global de frustración de handler.js (paso 10, umbral 2) no se
 * enteraba nunca; y el detector de loop tampoco saltaba porque el cliente
 * escribía cosas DISTINTAS cada vez (es el bot el que se repetía, no él).
 * Ahora cada turno que termina en "repetir instrucciones" cuenta como
 * error (al 2do consecutivo el chequeo global escala, como en cualquier
 * otra fase); una reserva parseada o un pedido normal resuelto lo resetean.
 * La PRIMERA vez que se muestran las instrucciones (al entrar a ENCARGO por
 * routeIntent/custom_order o por la opción 2 del menú) no pasa por acá -
 * solo cuentan los mensajes que el cliente manda ya estando en ENCARGO.
 */
async function handleEncargoPhase(sock, jid, text, userSession, ctx) {
    const outcome = await reservationsHandler.handleEncargo(sock, jid, text, userSession, ctx);
    if (outcome === 'instructions') {
        userSession.errorCount = (userSession.errorCount || 0) + 1;
    } else if (outcome) {
        userSession.errorCount = 0;
    }
}

/**
 * Enruta el resultado de intención de IA (audio) a la acción correspondiente.
 * Si el producto requiere sabores/toppings, inicia el flujo guiado en lugar
 * de agregarlo directo al carrito.
 */
async function routeIntent(sock, jid, result, text, userSession, ctx) {
    const intent = result?.intent || 'not_understood';
    logger.info(`[${jid}] -> Flow heladería (IA): intent=${intent}`);

    // REGLA DE SEGURIDAD: datos sensibles (tarjeta/cédula/clave) → humano de
    // inmediato, sin procesar como pedido ni guardar. Cubre la ruta de AUDIO
    // libre (la transcripción puede contenerlos aunque la IA los haya
    // clasificado como pedido).
    if (await escalateIfSensitive(sock, jid, text, userSession, ctx)) return;

    switch (intent) {
        case 'order': {
            const resolved = resolveProducts(result.products, ctx);
            if (resolved.length === 0) {
                await say(sock, jid, result.response || '😅 No encontré ese producto en el menú. Escribe *menú* para ver nuestras opciones 🍦', ctx);
                return;
            }
            const guided = [];
            const plain = [];
            for (const r of resolved) {
                const c = getCounts(r.product);
                (c.sabores > 0 || c.toppings > 0) ? guided.push(r) : plain.push(r);
            }
            if (plain.length > 0) {
                if (guided.length > 0) {
                    const lineas = plain.map(r => `• ${r.cantidad}x ${getProductName(r.product)} - *${money(r.precio * r.cantidad)}*`).join('\n');
                    await say(sock, jid, `🍦 Ya agregué a tu pedido:\n\n${lineas}\n\nAhora personalizamos los productos que lo requieren...`, ctx);
                    for (const r of plain) {
                        addPlainToCarrito(userSession, r);
                    }
                } else {
                    const added = await addResolvedProducts(sock, jid, plain, userSession, ctx);
                    if (added) return;
                }
            }
            if (guided.length > 0) {
                userSession.pendingVoiceGuided = guided;
                const first = userSession.pendingVoiceGuided.shift();
                await handleProductOptions(sock, jid, first.product, userSession, ctx);
                return;
            }
            await say(sock, jid, result.response || '😅 No encontré ese producto en el menú. Escribe *menú* para ver nuestras opciones 🍦', ctx);
            return;
        }
        case 'repeat_order':
            await say(sock, jid, '😊 Aún no tengo pedidos anteriores tuyos. ¿Qué deseas ordenar hoy?', ctx);
            return;
        case 'custom_order':
            userSession.phase = PHASE.ENCARGO;
            userSession.errorCount = 0;
            await reservationsHandler.handleEncargo(sock, jid, text, userSession, ctx);
            return;
        case 'query_menu':
            // Menú visual SOLO con las imágenes del catálogo (sin la lista de
            // texto de productos y precios, que ya vienen en los posters).
            userSession.phase = PHASE.SELECCION_OPCION;
            userSession.errorCount = 0;
            await sendMenuImages(sock, jid, ctx);
            await say(sock, jid, '📋 ¡Aquí está nuestro menú! 🍦\n_Escribe el nombre del producto que quieras (ej: "copa osito") y te ayudo a armarlo._', ctx);
            return;
        case 'query_product': {
            const resolved = resolveProducts(result.products, ctx);
            if (resolved.length > 0) {
                const p = resolved[0].product;
                const desc = p.Descripcion || p.descripcion || '';
                const nombre = getProductName(p);
                userSession.lastMatches = [p];
                userSession.phase = PHASE.SELECCION_PRODUCTO;
                userSession.errorCount = 0;
                if (desc) {
                    await say(sock, jid, `🍨 *${nombre}* — ${desc}\n\n¿Deseas pedirlo? Escribe *1* para agregarlo 😊`, ctx);
                    return;
                }
                await say(sock, jid, `🍨 *${nombre}* — ${money(resolved[0].precio)}. No tengo ingredientes detallados de este producto. ¿Deseas pedirlo? Escribe *1* para agregarlo 😊`, ctx);
                return;
            }
            await say(sock, jid, result.response || '😅 No encontré ese producto. Escribe *menú* para ver nuestras opciones 🍦', ctx);
            return;
        }
        case 'location':
            await menuHandler.handleDireccionOption(sock, jid, userSession, ctx);
            return;
        case 'hours': {
            const hours = envConfig.business.hours?.weekday
                ? `Lunes a Viernes: ${envConfig.business.hours.weekday.open} - ${envConfig.business.hours.weekday.close}\nSábado y Domingo: ${envConfig.business.hours.weekend?.open} - ${envConfig.business.hours.weekend?.close}`
                : (process.env.BUSINESS_HOURS || '');
            await say(sock, jid, `🕐 *Nuestros horarios:*\n\n${hours}\n\n¿Deseas hacer un pedido? Escribe *menú* 😊`, ctx);
            return;
        }
        case 'help':
            await menuHandler.sendMainMenu(sock, jid, ctx);
            return;
        case 'human':
            // La IA ya clasificó la intención como humana → NO re-validar con el
            // regex determinista (isHumanRequest): frases como "lo necesito rápido,
            // muy rápido" no lo cumplen y dejaban el audio sin respuesta.
            await handleHumanRequest(sock, jid, text, userSession, ctx, true);
            return;
        case 'off_topic':
            // Mensaje sin nada que ver con la heladería -> se corta de una,
            // reusando el mismo mecanismo de escalada que "human".
            await handleHumanRequest(sock, jid, text, userSession, ctx, true);
            return;
        case 'chat':
            await say(sock, jid, result.response || '😊 ¿En qué más puedo ayudarte?', ctx);
            return;
        case 'checkout':
            await checkoutHandler.handleCartSummary(sock, jid, userSession, ctx);
            return;
        default:
        case 'not_understood':
            userSession.errorCount = (userSession.errorCount || 0) + 1;
            if ((userSession.errorCount || 0) === 1) {
                await sendMenuImages(sock, jid, ctx);
            }
            await say(sock, jid, result.response || '😅 No entendí bien lo que necesitas. Escribe *menú* para ver nuestras opciones.', ctx);
            return;
    }
}

/**
 * Cuántas palabras "gasta" el saludo detectado al inicio del mensaje (ej.
 * "hola" = 1, "buenos dias" = 2) - para saber si sobra texto después del
 * saludo (un pedido real venía pegado al saludo).
 */
/**
 * Bienvenida con PERSONA (heladería 🍦). NO pide el nombre en el saludo:
 * el nombre solo se solicita en el envío (checkout). Texto estático
 * (0 calls de IA).
 */
async function showWelcome(sock, jid, ctx, text) {
    const userSession = ctx.sessions && ctx.sessions[jid];

    if (userSession) {
        resetGuidedState(userSession);
        userSession.pendingVoiceGuided = null;
        userSession.errorCount = 0;
    }

    const fallbackGreeting = `Holiii ☺️

*1)* 🛍️ Ver nuestro menú y hacer un pedido
*2)* 📦 Pedidos por encargo (litros, eventos y grandes cantidades)
*3)* 📍 Dirección y horarios

_Escribe el número de la opción (1, 2 o 3)._`;
    const greeting = editableConfig.getEditableConfig(ctx, 'Saludo de bienvenida', fallbackGreeting);
    await say(sock, jid, greeting, ctx);

    // Corrección 2026-09-03 (Johan): antes se avisaba "estamos cerrados" al
    // inicio del saludo, fuera de horario. Johan pidió quitarlo — ya no se
    // notifica nada al saludar, se toma el pedido normal. El aviso puntual
    // de "esto se prepara a partir de las 2:00pm" sigue existiendo (y es
    // donde de verdad importa) en afterAddToCarrito/handleQuantity, al
    // agregar al carrito un producto que no se puede armar sin personal.

    await sendMenuImages(sock, jid, ctx);
    if (userSession) userSession._menuImagesAt = Date.now(); // el agente no las repite en este turno (sendMenuPhotosIfNeeded)

    // Bug real reportado por Johan: "Hola quiero un car con un jugo" solo
    // mostraba el menú y descartaba el pedido pegado al saludo - el cliente
    // tenía que repetirlo, y esa repetición terminaba disparando el
    // detector de loop. Si sobra texto real después del saludo, se procesa
    // como un pedido de una vez (mismo clasificador que ya usa el resto del
    // flujo para pedidos completos en lenguaje natural).
    if (userSession) {
        const resto = textAfterGreeting(text);
        if (resto.length >= 3) {
            await classifyOrderInput(sock, jid, text, userSession, ctx);
        }
    }
}

/**
 * Envía las imágenes del catálogo (menú visual). Se usan:
 * - Al inicio de la conversación (para que el cliente vea el menú sin pedirlo).
 * - Cuando el cliente no sabe qué quiere o pregunta por el menú.
 */
async function sendMenuImages(sock, jid, ctx) {
    for (const img of MENU_IMAGES) {
        try {
            await sendImage(sock, jid, img.path, img.caption, ctx);
        } catch (e) {
            logger.warn(`heladeria.flow sendMenuImages: ${e.message}`);
        }
    }
}

/**
 * true cuando el mensaje del cliente pide ver el menú/catálogo o expresa que
 * no sabe qué quiere (palabras clave). Se usa para acompañar con las imágenes.
 */
function shouldSendMenuImages(text) {
    const t = stripAccents(String(text || '').toLowerCase());
    return /(^|\s)(menu|menú|menu del dia|cat[aá]logo|opciones|que hay|que tienen|que venden|que tiene|que vendes|precios|listado|lista de productos|productos|recomend[ae]|sugerencia|no (se|sé) que quiero|no (se|sé) que pedir|muestrame|muéstrame|mostrame|mostr[aá]me|ver productos|foto)/.test(t);
}

/**
 * ====================================================================
 * CLASIFICADOR HÍBRIDO (flujo determinista + IA de respaldo)
 *
 * El flujo determinista (códigos S1/T1, números, sí/no) sigue siendo la ruta
 * primaria y GRATIS. Cuando el cliente escribe lenguaje natural o un pedido
 * completo de una vez ("quiero una copa osito con lulo y arequipe, sin
 * toppings, 1 unidad, para la Cra 23"), el clasificador llama a Gemini y
 * avanza el flujo sin perder los pasos ya resueltos.
 *
 * Se invoca desde:
 *  - Los handlers genéricos (menu/products/selection/parser/handler.js) vía
 *    getTenantFlowWithCapability('handleNotUnderstood'), JUSTO ANTES del
 *    mensaje de "no entendí".
 *  - Las fases guiadas propias (handleSabores/handleQuantity/handlePostAdd)
 *    en sus ramas de error.
 * ====================================================================
 */

const CHECKOUT_PHASES = [
    PHASE.CONFIRM_ORDER, PHASE.CHECK_DIR, PHASE.CHECK_NAME,
    PHASE.CHECK_TELEFONO, PHASE.CHECK_PAGO, PHASE.FINALIZE_ORDER,
    PHASE.EDIT_OPTIONS, PHASE.EDIT_CART_SELECTION
];

/**
 * Mapea nombres de sabores/toppings a códigos S<n>/T<n> usando el índice en la
 * lista ordenada (misma alineación que el prompt S1..Sn / T1..Tn). Evita que
 * nombres con espacios ("Fresa con trocitos") rompan el tokenizador.
 */
function mapNamesToCodes(names, list, prefix) {
    const dbFields = getDbFields();
    const codes = [];
    for (const n of (names || [])) {
        const target = stripAccents(String(n || '')).toLowerCase();
        const idx = list.findIndex(s => stripAccents(String(s[dbFields.productName] || '')).toLowerCase() === target);
        if (idx >= 0) codes.push(`${prefix}${idx + 1}`);
    }
    return codes;
}

/**
 * Contexto que recibe la IA: paso actual + opciones válidas del paso
 * (menú de productos, sabores, toppings) para acotar el clasificador.
 */
function buildClassifierContext(userSession, ctx) {
    const dbFields = getDbFields();
    const lists = buildOptionLists(ctx);
    const products = getProducts(ctx);
    const phase = userSession.phase;
    const flow = userSession.heladoFlow;
    const mapList = (arr) => arr.map(p => {
        const codigo = p[dbFields.productCode] || '';
        const nombre = p[dbFields.productName] || '';
        return codigo ? `${codigo} | ${nombre}` : nombre;
    });
    // Bug real (chat real de una clienta): "una de 18 y una de 16" (refiriéndose
    // al PRECIO, $18.000 y $16.000, no al nombre) no se podía resolver porque
    // esta lista nunca incluía el precio - la IA no tenía con qué comparar y
    // terminaba inventando una respuesta sin relación. Se agrega el precio
    // para que el clasificador también pueda resolver por precio, no solo
    // por nombre/código.
    const mapProducts = (arr) => arr.map(p => {
        const codigo = p[dbFields.productCode] || '';
        const nombre = p[dbFields.productName] || '';
        const precio = parseFloat(String(p[dbFields.productPrice] || '').replace(/[^0-9]/g, '')) || 0;
        const desc = p.Descripcion || p.descripcion || '';
        return `${codigo} | ${nombre} | $${precio}${desc ? ` | ${desc}` : ''}`;
    });

    let step = 'esperando_producto';
    let stepDesc = 'El cliente puede escribir un producto del menú, pagar, ver el menú o hacer una pregunta.';
    let saboresElegidos = [];

    if (flow) {
        const counts = flow.counts || {};
        saboresElegidos = (flow.saboresSeleccionados || []).map(s => s[dbFields.productName] || s);
        if (phase === HELADO_SABORES) {
            step = 'esperando_sabores';
            stepDesc = `El cliente debe elegir ${counts.sabores} sabores obligatorios (ya eligió: ${saboresElegidos.length ? saboresElegidos.join(', ') : 'ninguno'}).`;
        } else if (phase === HELADO_TOPPINGS) {
            step = 'esperando_toppings';
            stepDesc = 'El cliente puede elegir toppings opcionales por nombre (ej: "oreo y arándano"), escribir "todos", "no", o "lista" para ver los disponibles.';
        } else if (phase === HELADO_QUANTITY) {
            step = 'esperando_cantidad';
            stepDesc = 'El cliente debe indicar cuántas unidades quiere de este producto.';
        } else if (phase === HELADO_UNITS_MODE) {
            step = 'esperando_personalizacion';
            stepDesc = `El cliente pidió ${flow.customization.qty} unidades del mismo producto y debe elegir entre "todas iguales" (1) o "cada una diferente" (2).`;
        } else if (phase === HELADO_PER_UNIT_SABORES) {
            step = 'esperando_sabores_por_unidad';
            stepDesc = `Sabores de la unidad ${flow.customization.currentUnit + 1}/${flow.customization.qty} (obligatorios, ${flow.counts.sabores}).`;
        } else if (phase === HELADO_PER_UNIT_TOPPINGS) {
            step = 'esperando_toppings_por_unidad';
            stepDesc = `Toppings (opcional) de la unidad ${flow.customization.currentUnit + 1}/${flow.customization.qty}.`;
        }
    } else if (phase === HELADO_POST_ADD) {
        step = 'post_add';
        stepDesc = 'El cliente acaba de agregar un producto. Puede pedir OTRO producto, pagar, ver el menú o hacer una pregunta.';
    }

    return {
        step,
        stepDesc,
        products: mapProducts(products),
        sabores: mapList(lists.sabores),
        toppings: mapList(lists.toppings),
        saboresElegidos,
        lastMentioned: userSession.lastMentionedProducts || [],
        lastBotReply: userSession.lastBotReply || '',
        tone: editableConfig.getEditableConfig(ctx, 'Tono del bot', ''),
        noFiar: editableConfig.getEditableConfig(ctx, 'Regla — no fiamos', ''),
        faqs: editableConfig.getEditableFaqs(ctx)
    };
}

function extractMentionedProducts(text, ctx) {
    const dbFields = getDbFields();
    const t = stripAccents(String(text || '').toLowerCase());
    const found = [];
    for (const p of getProducts(ctx)) {
        const name = stripAccents(String(p[dbFields.productName] || '').toLowerCase());
        if (name.length >= 4 && t.includes(name)) {
            if (!found.includes(name)) found.push(name);
        }
    }
    return found.slice(0, 6);
}

/**
 * Busca productos BASE (no sabores/toppings del catálogo de personalización)
 * cuya descripción de ingredientes (columna "Descripcion" del Sheet)
 * menciona el término dado. Requisito real de Johan (24/9): si un cliente
 * pregunta "con gomas" / "qué tiene gomitas trululu", el bot debe validar
 * contra los ingredientes reales del Sheet y decir QUÉ PRODUCTOS ya la
 * traen (ej: "Copa Gusanito" y "Volcán de Gomitas" sí la mencionan en su
 * descripción) en vez de solo remitir a "eso es una adición" - una
 * respuesta genérica cuando en realidad SÍ hay un producto que ya la trae.
 */
function findProductsByIngredient(term, ctx) {
    const target = stripAccents(String(term || '').toLowerCase()).trim();
    if (target.length < 3) return [];
    const excluidas = new Set([CATEGORIA_SABORES, CATEGORIA_TOPPINGS]);
    return getProducts(ctx).filter(p => {
        if (excluidas.has(p.Categoria)) return false;
        const desc = stripAccents(String(p.Descripcion || p.descripcion || '').toLowerCase());
        return desc.includes(target);
    });
}

/**
 * Extrae precios en pesos colombianos mencionados en un mensaje ("$18.000",
 * "18000", "de 16 mil", "una de 18"). Se usa como red de seguridad para
 * validar que un producto resuelto por la IA por precio de verdad cuesta lo
 * que el cliente dijo (ver bloque "2" de classifyOrderInput).
 */
function extractMentionedPrices(text) {
    const t = String(text || '').toLowerCase();
    const prices = new Set();
    const fullRe = /\$?\s*(\d{1,3}(?:\.\d{3})+|\d{4,6})\b/g;
    let m;
    while ((m = fullRe.exec(t))) {
        const n = parseInt(m[1].replace(/\./g, ''), 10);
        if (n >= 1000) prices.add(n);
    }
    const shortRe = /\bde\s+(\d{1,3})(?:\s*mil)?\b|\b(\d{1,3})\s*mil\b/g;
    while ((m = shortRe.exec(t))) {
        const n = parseInt(m[1] || m[2], 10);
        if (n >= 3 && n <= 200) prices.add(n * 1000);
    }
    return Array.from(prices);
}

/**
 * Re-muestra el prompt del paso actual SIN perder el progreso ya guardado
 * (usado cuando el clasificador respondió una duda).
 */
async function reshowCurrentStep(sock, jid, userSession, ctx) {
    const dbFields = getDbFields();
    const flow = userSession.heladoFlow;
    switch (userSession.phase) {
        case HELADO_SABORES: {
            const counts = flow.counts;
            const nombre = getProductName(flow.product);
            const lista = formatList(buildOptionLists(ctx).sabores, 'S', dbFields);
            const palabra = counts.sabores > 1 ? 'sabores' : 'sabor';
            await say(sock, jid,
                `🍦 *${nombre}* — elige *${counts.sabores} ${palabra}*:\n\n` +
                `${lista || '_No hay sabores disponibles._'}\n\n` +
                `_Los sabores pueden repetirse o ser distintos (ej: s1 s1 s3)._`, ctx);
            return;
        }
        case HELADO_TOPPINGS: {
            await say(sock, jid,
                `📍 *Toppings (opcional):* ¿Le agregamos algún topping? Tienen costo adicional. 🍓🍫\n\n` +
                `${formatToppingsGrouped(ctx) || '_No hay toppings disponibles._'}\n\n` +
                `_Escribe el código (T1, T2...) o el nombre que quieras (ej: "oreo y arándano"), "todos", o "no" para continuar._`, ctx);
            return;
        }
        case HELADO_QUANTITY:
            await say(sock, jid, `¿Cuántas unidades deseas?\n\n_Ejemplo: "1" o "2"_`, ctx);
            return;
        case HELADO_UNITS_MODE:
            await say(sock, jid,
                `🔄 ¿Quieres que las *${flow.customization.qty} unidades* lleven los *mismos sabores y toppings* o *diferentes* para cada una?\n\n` +
                `*1)* Todas iguales\n*2)* Cada una diferente\n\n_Escribe el número de la opción._`, ctx);
            return;
        case HELADO_PER_UNIT_SABORES:
            await askPerUnitSabores(sock, jid, userSession, ctx);
            return;
        case HELADO_PER_UNIT_TOPPINGS: {
            const lista = formatToppingsGrouped(ctx) || '_No hay toppings disponibles._';
            await say(sock, jid,
                `📍 *Toppings (opcional) unidad ${flow.customization.currentUnit + 1}:*\n\n${lista}\n\n` +
                `_Escribe los nombres que quieras (ej: "oreo y arándano"), "todos", "lista" para ver las opciones, o "no" para continuar._`, ctx);
            return;
        }
        case HELADO_POST_ADD:
            await sendPostAddOptions(sock, jid, ctx, userSession);
            return;
        default:
            return;
    }
}

/**
 * Detección determinista de bebidas mencionadas por su nombre completo en el
 * texto (complemento del campo "bebidas" del clasificador, por si Gemini las
 * omite). Filtra por categoría Bebidas del catálogo.
 */
function detectBebidaNamesInText(text, ctx) {
    const dbFields = getDbFields();
    const t = stripAccents(String(text || '').toLowerCase());
    const out = [];
    for (const p of getProducts(ctx)) {
        if (String(p.Categoria || '').toLowerCase() !== 'bebidas') continue;
        const name = stripAccents(String(p[dbFields.productName] || '').toLowerCase());
        if (name.length >= 3 && t.includes(name) && !out.includes(name)) out.push(name);
    }
    return out;
}

/**
 * Núcleo del clasificador: aplica el JSON estructurado devuelto por la IA
 * avanzando el flujo paso a paso (sabores → toppings → cantidad → checkout).
 * Retorna true si envió una respuesta útil; false si no hay nada aplicable
 * (en ese caso el mensaje de error original del paso se muestra intacto).
 */
const DOMICILIO_QUESTION_RE = /\b(domicilio|env[ií]o|delivery)\b/i;
const DOMICILIO_PRICE_RE = /\b(cu[aá]nto|valor|precio|cuesta|cobran)\b/i;

/**
 * Avisa al equipo (mismo canal que las demas alertas de este flow) que un
 * cliente pregunto el valor del domicilio para una direccion concreta - el
 * bot no puede calcularlo solo (varia por zona), asi que alguien del equipo
 * lo revisa y le responde aparte. A diferencia de handleHumanRequest, esto
 * NO pone la fase en WAITING_HUMAN: el pedido sigue su curso normal.
 */
async function notifyDomicilioQuery(sock, jid, direccion, ctx) {
    const notificationService = require('../../services/notificationService');
    try {
        await notificationService.notifyHumanNeeded(sock, ctx, { jid, kind: 'domicilio', address: direccion });
    } catch (e) { /* ignore */ }
}

/**
 * Categoría "Fresas_Con_Crema" (Pedido de Isa/Johan): varios productos
 * parecidos (Fresas con Crema, Fresas con Crema y Helado, Fresas Magicas,
 * Burbucream, Fresas XL) - si el cliente pregunta genéricamente por "fresas
 * con crema" sin especificar cuál, se muestran TODAS las opciones de la
 * categoría en vez de adivinar una sola (antes resolveProducts() se quedaba
 * con la PRIMERA que encontrara, silenciosamente).
 */
const CATEGORIA_FRESAS_CREMA = 'Fresas_Con_Crema';
// Bug real (log de producción): "fresas con crema" YA disparaba la lista,
// pero una pregunta más suelta ("¿tienes fresas?", "hola tienes fresas")
// no - caía en la IA, que improvisaba una respuesta incompleta (solo
// mencionaba 3 de los 5 productos). Se amplía a cualquier mención de
// "fresas" con intención de pregunta/pedido (tienes/hay/manejan/venden/
// dame/quiero...) o un mensaje corto que sea prácticamente solo "fresas".
const FRESAS_CREMA_GENERIC_RE = /\bfresas?\s+con\s+crema\b|\b(tienes?|tienen|tenes|hay|manejan|venden|dame|quiero|regalame)\s+\w*\s*fresas?\b|^fresas?[.!?]*$/i;
// Si el cliente ya especifica cuál quiere, no es ambiguo - se deja resolver normal.
const FRESAS_CREMA_ESPECIFICO_RE = /\b(helado|magicas?|burbucream|burbucrem|xl|clasicas?|sencillas?|sin helado)\b/i;

function getFresasConCremaCategoria(ctx) {
    return getProducts(ctx).filter(p => (p.Categoria || '') === CATEGORIA_FRESAS_CREMA);
}

/**
 * Muestra las opciones de la categoría e invita a elegir por NOMBRE (no por
 * número): un número aquí podría chocar con el menú numerado de la fase en
 * la que esté el cliente (ej: "1" ya significa "ver menú" en el saludo
 * inicial, o "confirmar" en post-venta) - el nombre en cambio ya lo resuelve
 * normal el clasificador de producto de siempre (mismo camino que cualquier
 * otro pedido en lenguaje natural).
 */
async function showFresasConCremaOptions(sock, jid, userSession, ctx) {
    const dbFields = getDbFields();
    const productos = getFresasConCremaCategoria(ctx);
    if (productos.length === 0) return false;
    const lista = productos.map(p => {
        const precio = parseFloat(String(p[dbFields.productPrice] || '').replace(/[^0-9]/g, '')) || 0;
        const desc = p.Descripcion || p.descripcion || '';
        return `🍓 *${getProductName(p)}* — ${money(precio)}\n_${desc}_`;
    }).join('\n\n');
    userSession.lastMentionedProducts = productos;
    await say(sock, jid,
        `¡Tenemos varias opciones de fresas con crema!\n\n${lista}\n\n¿Cuál te provoca? Escribe el nombre 😊`, ctx);
    return true;
}

async function classifyOrderInput(sock, jid, text, userSession, ctx) {
    // Pregunta genérica por "fresas con crema" sin especificar cuál - mostrar
    // TODAS las opciones de la categoría en vez de adivinar una sola.
    {
        const t = stripAccents(String(text || '').toLowerCase());
        if (FRESAS_CREMA_GENERIC_RE.test(t) && !FRESAS_CREMA_ESPECIFICO_RE.test(t)) {
            if (await showFresasConCremaOptions(sock, jid, userSession, ctx)) return true;
        }
    }

    // Si ya le preguntamos la dirección para cotizar el domicilio, ESTE
    // mensaje es esa dirección - se toma tal cual, sin gastar una llamada a
    // la IA para "interpretar" algo que ya sabemos qué es.
    if (userSession.pendingDomicilioQuery) {
        const direccion = text.trim();
        userSession.pendingDomicilioQuery = false;
        userSession.order = userSession.order || {};
        userSession.order.address = direccion;
        await notifyDomicilioQuery(sock, jid, direccion, ctx);
        await say(sock, jid,
            `📍 ¡Gracias! Ya estoy validando el valor del domicilio para *${direccion}* con mi equipo, en un momento te confirmamos. Mientras tanto, ¡sigamos con tu pedido! 😊`, ctx);
        await reshowCurrentStep(sock, jid, userSession, ctx);
        return true;
    }

    // Bug real de producción (Johan probando en vivo, 24/9): "paso a
    // recogerlo" mencionado a mitad del flujo guiado (ej: "Todos de fresa,
    // paso a recogerlo cuanto se demora?") o en HELADO_POST_ADD ("Que lo
    // mando a recoger") nunca se entendía - la detección de recogida SOLO
    // vivía dentro de checkoutHandler.js#handleEnterAddress (fase CHECK_DIR),
    // pero en la vida real los clientes avisan que van a recoger MUCHO antes
    // de llegar ahí. Se detecta acá, de forma determinista (sin depender de
    // la IA) y sin importar la fase, para que nunca se pierda sin importar
    // en qué parte del pedido lo mencionen.
    let pickupJustDetected = false;
    if (checkoutHandler.looksLikePickup(text) && !(userSession.order && userSession.order.pickup)) {
        userSession.order = userSession.order || {};
        userSession.order.pickup = true;
        userSession.order.address = 'Recoge en el local';
        userSession.order.deliveryCost = 0;
        pickupJustDetected = true;
        logger.info(`[${jid}] -> Recogida en tienda detectada anticipadamente (fase ${userSession.phase}): "${text}"`);
        await say(sock, jid, '👍 Anotado — cuando termines tu pedido lo recoges en el local, sin domicilio.', ctx);
    }

    const contextInfo = buildClassifierContext(userSession, ctx);
    const result = await heladeriaAi.interpretOrderText(text, contextInfo);
    // Si la recogida YA se detectó y confirmó arriba (mensaje que habla SOLO
    // de recogida/pago, sin nada más que la IA pueda clasificar como pedido),
    // la falta de respuesta de la IA no puede deshacer ese "handled": el
    // caller (ej. handlePostAdd) trataría este mensaje como no entendido y
    // mandaría "❌ No entendí..." justo después del "👍 Anotado..." que ya se
    // envió, contradiciéndolo. pickupJustDetected ya cuenta como "el mensaje
    // sí se manejó".
    // "una copa osito de fresa y chocolate": "fresa" es el SABOR, pero también existe un topping llamado
    // "fresa" ($2.500). Si el clasificador devuelve el mismo nombre como sabor y como topping, el cliente hablaba
    // del sabor: no se le cobra un topping que no pidió.
    if (result && Array.isArray(result.sabores) && result.sabores.length && Array.isArray(result.toppings) && result.toppings.length) {
        const key = (v) => stripAccents(String(v || '')).toLowerCase().trim();
        const saborKeys = new Set(result.sabores.map(key));
        result.toppings = result.toppings.filter(t => !saborKeys.has(key(t)));
    }
    if (!result) return pickupJustDetected;

    // Bug real (auditoría 23/9, foto real de una clienta): cuando el cliente
    // manda una FOTO de un producto sin nombrarlo, la descripción que genera
    // la IA de la imagen suele terminar con una invitación tipo pregunta
    // ("¿se te antoja una hoy?") - el clasificador de texto entonces detecta
    // ESO como "duda" (además de identificar bien el producto). Como el
    // bloque de duda respondía y retornaba de una, el producto YA
    // identificado se perdía en silencio - el cliente decía "3 de esta" a
    // continuación y la IA, sin ningún producto registrado como
    // "mencionado", terminaba INVENTANDO uno que nadie pidió. Si el
    // "producto" SÍ resuelve contra el catálogo real, no se trata como una
    // pregunta bloqueante - se deja caer al bloque 2 de abajo para que se
    // aplique de verdad (empieza su flujo / se guarda como mencionado).
    const dudaEsRealmenteProducto = !!(result.duda && result.producto && resolveProducts([{ nombre: result.producto }], ctx).length > 0);

    // 1) Duda → responder (FAQ editable o Gemini) y re-mostrar el paso SIN
    //    perder progreso. Si la IA NO supo responder ("no tengo el dato" o
    //    falló), escalar al admin para que continúe la conversación.
    if (result.duda && !dudaEsRealmenteProducto) {
        // Caso especial: preguntar el valor del domicilio NUNCA lo sabe la
        // IA/FAQ (varía por dirección/zona) - en vez de escalar a
        // WAITING_HUMAN (lo que frena todo el pedido), se pide la dirección,
        // se avisa al equipo, y el pedido sigue andando en paralelo.
        if (DOMICILIO_QUESTION_RE.test(result.duda) && DOMICILIO_PRICE_RE.test(result.duda)) {
            const direccionYaDada = result.direccion || (userSession.order && userSession.order.address);
            if (direccionYaDada) {
                userSession.order = userSession.order || {};
                userSession.order.address = direccionYaDada;
                await notifyDomicilioQuery(sock, jid, direccionYaDada, ctx);
                await say(sock, jid,
                    `📍 ¡Ya estoy validando el valor del domicilio para *${direccionYaDada}* con mi equipo, en un momento te confirmamos. Mientras tanto, sigamos con tu pedido! 😊`, ctx);
                await reshowCurrentStep(sock, jid, userSession, ctx);
            } else {
                userSession.pendingDomicilioQuery = true;
                await say(sock, jid, `📍 Para saber el valor del domicilio necesito tu dirección — ¿cuál es?`, ctx);
            }
            return true;
        }

        const answer = await heladeriaAi.answerDoubt(result.duda, contextInfo);
        if (!answer || heladeriaAi.isUnknownAnswer(answer)) {
            logger.info(`[${jid}] -> El bot no supo responder "${result.duda}", escalando al admin`);
            userSession.lastBotReply = '';
            await handleHumanRequest(sock, jid, result.duda, userSession, ctx, true);
            return true;
        }
        const reply = answer;
        userSession.lastMentionedProducts = extractMentionedProducts(reply, ctx);
        userSession.lastBotReply = reply.slice(0, 300);
        await say(sock, jid, `😊 ${reply}`, ctx);

        // Bug real de producción (24/9): "Todos de fresa, paso a recogerlo
        // ¿cuánto se demora?" - la duda ("cuánto se demora") se respondía
        // bien, pero los sabores YA extraídos en el MISMO mensaje ("Todos de
        // fresa") se perdían porque acá se retornaba de una con
        // reshowCurrentStep (que vuelve a mostrar el paso desde cero, sin
        // aplicar nada). Si el mismo mensaje trae sabores/toppings que sí se
        // pueden aplicar, NO se reshowea el paso - se deja caer a los
        // bloques de abajo para que los apliquen de verdad; esos bloques ya
        // mandan su propio mensaje de confirmación, así que no hace falta
        // el reshow genérico.
        const hayOtroDatoAplicable = !!((result.sabores && result.sabores.length > 0) || (result.toppings && result.toppings.length > 0));
        if (!hayOtroDatoAplicable) {
            await reshowCurrentStep(sock, jid, userSession, ctx);
            return true;
        }
    }

    const dbFields = getDbFields();
    const lists = buildOptionLists(ctx);
    const saboresList = lists.sabores;
    const toppingsList = lists.toppings;
    const currentFlowProduct = userSession.heladoFlow ? userSession.heladoFlow.product : null;

    let acted = pickupJustDetected;

    // 2) ¿Producto pedido distinto al actual (o no hay flujo)? Iniciar su flujo
    let targetProduct = null;
    if (result.producto) {
        const resolved = resolveProducts([{ nombre: result.producto }], ctx);
        if (resolved.length > 0) targetProduct = resolved[0].product;
    }

    // Red de seguridad (auditoría 24/9, pedido explícito de Johan): la IA
    // resolviendo por PRECIO a veces "alucina" el producto equivocado (ej:
    // dijo que "Copa Gusanito" costaba $16.000 cuando en realidad cuesta
    // $14.000, para un cliente que pidió "la de 16 mil"). Si el cliente
    // mencionó un precio concreto y ni el nombre del producto resuelto
    // aparece en su mensaje (descarta que vino de un match por NOMBRE, que
    // sí es confiable) ni el precio real del producto coincide con lo que
    // dijo, no se confía en la IA: se busca el producto real a ese precio
    // deterministicamente en el catálogo (100% exacto, sin adivinar) en vez
    // de agregar algo que el cliente no pidió.
    if (targetProduct) {
        const preciosMencionados = extractMentionedPrices(text);
        if (preciosMencionados.length > 0) {
            const precioReal = parseFloat(String(targetProduct[dbFields.productPrice] || '').replace(/[^0-9]/g, '')) || 0;
            const textoNorm = stripAccents(String(text || '')).toLowerCase();
            const nombreVieneDelTexto = stripAccents(String(targetProduct[dbFields.productName] || '')).toLowerCase()
                .split(/\s+/).some(palabra => palabra.length >= 4 && textoNorm.includes(palabra));
            if (!preciosMencionados.includes(precioReal) && !nombreVieneDelTexto) {
                const candidatos = getProducts(ctx).filter(p => {
                    const precio = parseFloat(String(p[dbFields.productPrice] || '').replace(/[^0-9]/g, '')) || 0;
                    return preciosMencionados.includes(precio);
                });
                targetProduct = candidatos.length === 1 ? candidatos[0] : null;
            }
        }
    }

    const targetIsCurrent = targetProduct && currentFlowProduct &&
        (targetProduct[dbFields.productCode] || '') === (currentFlowProduct[dbFields.productCode] || '');
    if (targetProduct && !targetIsCurrent) {
        await handleProductOptions(sock, jid, targetProduct, userSession, ctx);
        acted = true;
    }

    // 2a) Productos ADICIONALES y DISTINTOS pedidos en el MISMO mensaje (ej:
    //     "una copa osito y un banana split") - se resuelven contra el
    //     catálogo y se agregan a la misma cola que ya usa el pedido por voz
    //     (pendingVoiceGuided, ver routeIntent/afterAddToCarrito): los
    //     productos sin sabores/toppings se agregan directo al carrito, los
    //     que sí requieren personalización quedan en cola y se van pidiendo
    //     uno por uno automáticamente apenas termine el producto actual (o de
    //     una, si no había ningún producto principal en curso).
    if (Array.isArray(result.productos_adicionales) && result.productos_adicionales.length > 0) {
        const targetCodeForExtra = targetProduct ? (targetProduct[dbFields.productCode] || '') : (currentFlowProduct ? (currentFlowProduct[dbFields.productCode] || '') : '');
        const resolvedExtra = resolveProducts(result.productos_adicionales, ctx)
            .filter(r => !targetCodeForExtra || (r.product[dbFields.productCode] || '') !== targetCodeForExtra);
        if (resolvedExtra.length > 0) {
            const guidedExtra = [];
            const plainExtra = [];
            for (const r of resolvedExtra) {
                const c = getCounts(r.product);
                (c.sabores > 0 || c.toppings > 0) ? guidedExtra.push(r) : plainExtra.push(r);
            }
            for (const r of plainExtra) addPlainToCarrito(userSession, r);
            if (plainExtra.length > 0) {
                const lineas = plainExtra.map(r => `• ${r.cantidad}x ${getProductName(r.product)} - *${money(r.precio * r.cantidad)}*`).join('\n');
                await say(sock, jid, `📝 También anoté:\n\n${lineas}`, ctx);
            }
            if (guidedExtra.length > 0) {
                userSession.pendingVoiceGuided = (Array.isArray(userSession.pendingVoiceGuided) ? userSession.pendingVoiceGuided : []).concat(guidedExtra);
                // Si no había ningún producto principal en curso (ni recién
                // iniciado arriba ni ya en marcha), nada más está por arrancar
                // el flujo guiado -> arrancar el primero de la cola de una.
                if (!targetProduct && !userSession.heladoFlow) {
                    const first = userSession.pendingVoiceGuided.shift();
                    await handleProductOptions(sock, jid, first.product, userSession, ctx);
                }
            }
            acted = true;
        }
    }

    // 2b) Bebidas mencionadas junto al pedido (ej: "con limonada", "y un jugo")
    //     → ítem independiente del carrito, sin bloquear el flujo del producto.
    const bebidaNames = [];
    for (const n of (Array.isArray(result.bebidas) ? result.bebidas : [])) {
        const norm = stripAccents(String(n || '').toLowerCase());
        if (norm && !bebidaNames.includes(norm)) bebidaNames.push(norm);
    }
    for (const n of detectBebidaNamesInText(text, ctx)) {
        if (!bebidaNames.includes(n)) bebidaNames.push(n);
    }
    if (bebidaNames.length > 0) {
        const targetCode = targetProduct ? (targetProduct[dbFields.productCode] || '') : '';
        const bebidas = resolveProducts(bebidaNames.map(nombre => ({ nombre })), ctx)
            .filter(b => !targetCode || (b.product[dbFields.productCode] || '') !== targetCode);
        if (bebidas.length > 0) {
            for (const b of bebidas) addPlainToCarrito(userSession, b);
            const lineas = bebidas.map(b => `• ${b.cantidad}x ${getProductName(b.product)} - *${money(b.precio * b.cantidad)}*`).join('\n');
            await say(sock, jid, `🍋 ¡Claro! Agregué a tu pedido:\n\n${lineas}`, ctx);
            acted = true;
            if (!userSession.heladoFlow && !targetProduct) {
                userSession.pendingVoiceGuided = null;
                userSession.phase = HELADO_POST_ADD;
                userSession.awaitingField = null;
                userSession.errorCount = 0;
                await sendPostAddOptions(sock, jid, ctx, userSession);
            }
        }
    }

    // 3) Aplicar sabores si es el turno (re-jugada con códigos S<n> seguros)
    if (userSession.heladoFlow && (userSession.phase === HELADO_SABORES || userSession.phase === HELADO_PER_UNIT_SABORES) && result.sabores && result.sabores.length > 0) {
        const codes = mapNamesToCodes(result.sabores, saboresList, 'S');
        if (codes.length > 0) {
            if (userSession.phase === HELADO_PER_UNIT_SABORES) {
                await handlePerUnitSabores(sock, jid, codes.join(' '), userSession, ctx);
            } else {
                await handleSabores(sock, jid, codes.join(' '), userSession, ctx);
            }
            acted = true;
        }
    }

    // 3b) Bug real: cliente mencionó un topping/adición ("Y adición de
    //    queso") ANTES de terminar de elegir los sabores obligatorios - el
    //    dato se perdía en silencio porque el paso "4" de abajo solo mira
    //    las fases de TOPPINGS/QUANTITY, nunca SABORES. Se guarda de una vez
    //    (sin avanzar de fase, los sabores siguen pendientes) para no
    //    perderlo ni obligar al cliente a repetirlo después.
    //
    // NOTA (auditoría 23/9): a propósito NO se condiciona a "!acted" - si el
    // bloque 3 de arriba ya aplicó un sabor PARCIAL en este mismo mensaje
    // (ej. "fresa, con adición de queso" cuando faltan 2 sabores), la fase
    // sigue siendo HELADO_SABORES/HELADO_PER_UNIT_SABORES (no se completó
    // aún) y el topping mencionado en el MISMO mensaje se perdía en silencio
    // porque este bloque nunca llegaba a evaluarse. Si el bloque 3 SÍ
    // completó los sabores (la fase ya cambió a TOPPINGS), esta condición de
    // fase falla sola y el topping lo recoge el bloque "4" de abajo, sin
    // duplicar.
    if (userSession.heladoFlow && (userSession.phase === HELADO_SABORES || userSession.phase === HELADO_PER_UNIT_SABORES) && result.toppings && result.toppings.length > 0) {
        const flow = userSession.heladoFlow;
        const isPerUnit = userSession.phase === HELADO_PER_UNIT_SABORES;
        const targetList = isPerUnit ? flow.customization.currentToppings : flow.toppingsSeleccionados;
        const added = [];
        let mentionedSomethingReal = false;
        for (const name of result.toppings) {
            const target = stripAccents(String(name || '')).toLowerCase();
            const top = toppingsList.find(s => stripAccents(String(s[dbFields.productName] || '')).toLowerCase() === target
                || (target.length >= 3 && stripAccents(String(s[dbFields.productName] || '')).toLowerCase().includes(target)));
            if (top) {
                mentionedSomethingReal = true;
                if (!targetList.find(x => (x.CodigoProducto || x) === (top.CodigoProducto || top))) {
                    targetList.push(top);
                    added.push(top);
                }
            }
        }
        const seleccionados = isPerUnit ? flow.customization.currentSabores : flow.saboresSeleccionados;
        const faltan = flow.counts.sabores - seleccionados.length;
        if (added.length > 0) {
            // Pedido real de Johan (25/9): que al anotar una adición se vea
            // de una que tiene costo, no solo enterarse hasta el resumen
            // final - mismo formato "(+$X)" que ya usa el resumen del carrito.
            const nombresAgregados = added.map(t => {
                const precio = parseFloat(String(t[dbFields.productPrice] || '').replace(/[^0-9]/g, '')) || 0;
                const nombre = t[dbFields.productName] || t;
                return precio > 0 ? `${nombre} (+${money(precio)})` : nombre;
            }).join(', ');
            await say(sock, jid,
                `✅ Anotado: *${nombresAgregados}* como adición.\n\n` +
                `Todavía necesito que elijas *${faltan}* ${faltan > 1 ? 'sabores' : 'sabor'} (código o nombre) para continuar.`, ctx);
            acted = true;
        } else if (mentionedSomethingReal) {
            // Bug real (encontrado con la suite de demo contra la IA real):
            // el cliente repite una adición YA anotada antes (ej. vuelve a
            // decir "con adición de queso") - sin este "else if", esto no
            // hacia nada (nada NUEVO que agregar) y el token sin resolver
            // ("adicion") de handleSabores caía en "No reconocí", como si de
            // verdad no se hubiera entendido nada.
            await say(sock, jid,
                `👌 Ya tenía anotado eso.\n\nTodavía necesito que elijas *${faltan}* ${faltan > 1 ? 'sabores' : 'sabor'} (código o nombre) para continuar.`, ctx);
            acted = true;
        }
    }

    // 4) Aplicar toppings si es el turno (o si el cliente sigue agregando
    //    toppings estando en la fase de cantidad). Si el cliente dijo "sin
    //    toppings" explícitamente (en un pedido completo), avanzar con "sin"
    //    para no bloquear la cascada sabores → toppings → cantidad → dirección.
    const sinToppings = /sin\s+(toppings?|acompa[ñn]a?mientos?|nada|ningun)/i.test(String(text || ''));
    // NOTA: la detección de "quitar una adición ya puesta" YA NO vive acá -
    // se movió a tryRemoveOrderAddition() (más abajo en este archivo),
    // llamada desde handler.js ANTES de cualquier despacho por fase. Ver el
    // comentario en esa función para la historia completa de por qué.
    if (userSession.heladoFlow && (userSession.phase === HELADO_TOPPINGS || userSession.phase === HELADO_QUANTITY || userSession.phase === HELADO_PER_UNIT_TOPPINGS)) {
        if (result.toppings && result.toppings.length > 0) {
            const codes = mapNamesToCodes(result.toppings, toppingsList, 'T');
            if (codes.length > 0) {
                if (userSession.phase === HELADO_PER_UNIT_TOPPINGS) {
                    await handlePerUnitToppings(sock, jid, codes.join(' '), userSession, ctx);
                } else {
                    await handleToppings(sock, jid, codes.join(' '), userSession, ctx);
                }
                acted = true;
            }
        } else if (sinToppings && (userSession.phase === HELADO_TOPPINGS || userSession.phase === HELADO_PER_UNIT_TOPPINGS)) {
            if (userSession.phase === HELADO_PER_UNIT_TOPPINGS) {
                await handlePerUnitToppings(sock, jid, 'sin', userSession, ctx);
            } else {
                await handleToppings(sock, jid, 'sin', userSession, ctx);
            }
            acted = true;
        }
    }

    // 4b) Pedido completo detectado (producto + cantidad, sin toppings): la
    //     cascada quedó en la pregunta de toppings OPCIONALES. Avanzar en
    //     silencio a la fase de cantidad para no bloquear ni perder la
    //     cantidad del pedido.
    const cant = Number(result.cantidad);
    if (userSession.heladoFlow && userSession.phase === HELADO_TOPPINGS && targetProduct && cant >= 1 && cant <= 100 &&
        (!result.toppings || result.toppings.length === 0)) {
        userSession.phase = HELADO_QUANTITY;
        acted = true;
    }

    // 4c) Bug real de producción (Johan probando en vivo, 24/9): preguntó
    //    "Y con gomas" / "Gomas trululu" navegando el menú, SIN haber elegido
    //    todavía ningún producto (sin heladoFlow activo). El clasificador SÍ
    //    reconocía "gomitas trululu" como topping (toppings=1), pero como
    //    los bloques 3b/4 de arriba solo aplican DENTRO de un flujo guiado ya
    //    en curso, esto no hacía nada - "No entendí" dos veces seguidas y
    //    escalada a humano por un simple mensaje de exploración del menú.
    //
    //    Requisito real de Johan (mismo día): antes de remitir genéricamente
    //    a "eso es una adición", validar contra la columna de ingredientes
    //    del Sheet (Descripcion) si algún producto YA la trae de por sí (ej:
    //    "Copa Gusanito" y "Volcán de Gomitas" mencionan "gomitas trululu"
    //    en su descripción) - si hay coincidencia, ofrecerla directo (más
    //    cerca de cerrar la venta); si no, sí es solo una adición.
    if (!acted && !userSession.heladoFlow && !targetProduct && result.toppings && result.toppings.length > 0) {
        const nombresToppings = result.toppings.join(', ');
        const productosConIngrediente = result.toppings.flatMap(t => findProductsByIngredient(t, ctx));
        const unicos = [...new Map(productosConIngrediente.map(p => [p[dbFields.productCode] || p.NombreProducto, p])).values()];
        if (unicos.length > 0) {
            const lista = unicos.map(p => `*${getProductName(p)}*`).join(' y ');
            await say(sock, jid,
                `😋 ¡Sí! ${lista} ya ${unicos.length > 1 ? 'vienen' : 'viene'} con *${nombresToppings}* 🍬 ¿te provoca? También te la puedo agregar como adición a cualquier otra copa.`, ctx);
        } else {
            await say(sock, jid,
                `😋 *${nombresToppings}* es una adición — se agrega después de elegir tu helado o copa base. ¿Cuál te gustaría pedir? Escribe *menú* para ver las opciones 🍦`, ctx);
        }
        acted = true;
    }

    // 5) Aplicar cantidad si es el turno (flujo guiado). Si hay más de una
    //    unidad con opciones de personalización, se pregunta 1) iguales /
    //    2) cada una diferente (no se asume la misma personalización).
    if (userSession.heladoFlow && userSession.phase === HELADO_QUANTITY && cant >= 1 && cant <= 100) {
        await handleQuantity(sock, jid, String(Math.trunc(cant)), userSession, ctx);
        acted = true;
    }

    // 5b) Cantidad en el paso determinista (producto simple sin opciones)
    if (!userSession.heladoFlow && userSession.phase === PHASE.SELECT_QUANTITY && cant >= 1 && cant <= 100) {
        const selectionHandler = require('../modules/selection.handler');
        await selectionHandler.handleSelectQuantity(sock, jid, String(Math.trunc(cant)), userSession, ctx);
        acted = true;
    }

    // 6) Dirección detectada → se guarda en CUALQUIER fase (RF-01/RF-02: el
    //    pedido es un conjunto de campos independientes, no un paso fijo).
    //    Antes solo se aplicaba en HELADO_POST_ADD y se perdía en silencio si
    //    el cliente la mencionaba a mitad del flujo guiado (ej: "2 de fresa,
    //    para la cra 23" durante la elección de sabores). Ahora se guarda
    //    apenas el cliente la dice; el checkout la usará cuando llegue.
    if (result.direccion) {
        if (!userSession.order) userSession.order = {};
        userSession.order.address = result.direccion;
        logger.info(`[${jid}] -> Dirección guardada anticipadamente (fase ${userSession.phase}): "${result.direccion}"`);
        if (userSession.phase === HELADO_POST_ADD) {
            await checkoutHandler.handleCartSummary(sock, jid, userSession, ctx);
            acted = true;
        } else if (!acted) {
            // Solo venía la dirección en el mensaje: confirmar y re-mostrar el
            // paso actual SIN perder el progreso ya armado.
            await say(sock, jid, `📍 Anoté tu dirección: *${result.direccion}*. Seguimos con tu pedido 😊`, ctx);
            await reshowCurrentStep(sock, jid, userSession, ctx);
            acted = true;
        }
    }

    // 7) Parte del pedido que la IA NO pudo emparejar contra el catálogo (ej:
    //    pidió "copa car y jugo de guanábana" pero guanábana no es un sabor
    //    disponible). Antes esto se perdía en silencio: se agregaba lo que sí
    //    coincidía y el cliente terminaba pensando que pidió las dos cosas.
    //    Solo avisa si YA se hizo algo más (si no, el mensaje de "no entendí"
    //    del flujo ya cubre el caso de "no encontré nada").
    //
    // Bug real (jid 573138777115@c.us, "Que lo mando a recoger"): cuando lo
    // único que trae el mensaje es el aviso de recogida (pickupJustDetected),
    // la IA de todos modos intenta emparejar ESA MISMA frase como si fuera un
    // producto/topping y, al no encontrar nada (no hay ningún producto en
    // "que lo mando a recoger"), devuelve no_reconocido con el texto
    // completo. El resultado era un combo contradictorio: "👍 Anotado, recoges
    // en el local" seguido de "😅 no encontré 'Que lo mando a recoger' en el
    // menú" - confunde más de lo que ayuda. Si la recogida fue lo ÚNICO que
    // se detectó de verdad (nada más aplicable en el resultado), se omite
    // este segundo aviso.
    const soloEraAvisoDeRecogida = pickupJustDetected && !targetProduct
        && !(result.sabores && result.sabores.length > 0)
        && !(result.toppings && result.toppings.length > 0)
        && !result.cantidad
        && !(Array.isArray(result.bebidas) && result.bebidas.length > 0)
        && !result.direccion;
    if (result.no_reconocido && acted && !soloEraAvisoDeRecogida) {
        await say(sock, jid, `😅 Ojo: no encontré *"${result.no_reconocido}"* en el menú, así que no lo agregué. ¿Quieres que te muestre el menú para revisar el nombre exacto?`, ctx);
    }

    return acted;
}

/**
 * Detecta y ejecuta "quitar una adición/topping ya agregado al pedido en
 * curso" (ej. "quítale las gomitas", "no pedí esa adición, sácamela",
 * "elimina el queso"), SIN IMPORTAR EN QUÉ FASE esté el cliente dentro del
 * flujo guiado de personalización (sabores, toppings, cantidad, por
 * unidad...).
 *
 * Historia real (25-26 sep 2026, Johan probando en vivo): esto empezó
 * viviendo DENTRO de classifyOrderInput(), condicionado a una lista
 * explícita de fases (HELADO_TOPPINGS, HELADO_QUANTITY...). Cada vez que
 * Johan encontraba el mismo bug en una fase nueva (primero HELADO_QUANTITY,
 * después HELADO_SABORES) había que agregar esa fase a la lista a mano -
 * un parche por fase, sin fin a la vista. La causa real nunca fue la fase:
 * es que classifyOrderInput() solo se llama como RESPALDO desde dentro de
 * cada handler determinístico (handleSabores, handleToppings...), cada uno
 * con su propio criterio de cuándo rendirse y probar el respaldo - así que
 * cualquier fase nueva necesitaba su propio cableado.
 *
 * La solución fue sacar esto de adentro del despacho por fase por completo:
 * ahora es una capability que handler.js llama SIEMPRE, para TODO mensaje
 * del cliente, ANTES de decidir a qué handler de fase despachar - mismo
 * patrón que ya usa captureSideChannelFields en checkoutHandler.js. Así
 * cubre cualquier fase, incluidas las que no existen todavía.
 *
 * @returns {Promise<boolean>} true si se quitó algo (el caller no debe
 *   seguir procesando este mensaje con el flujo normal).
 */
/**
 * "Quítale el queso" cuando el producto YA está en el carrito (el cliente está revisando el pedido). Antes
 * solo se podía quitar mientras el producto se armaba; después, el bot interpretaba "queso" como un producto
 * nuevo y lo AGREGABA como una línea aparte (y cobraba de más). Quita el topping del producto del carrito que
 * lo lleva (el último, si varios) y descuenta su precio. Solo con verbos de quitar ("sin" no: "una copa sin
 * queso" es un pedido nuevo, no una corrección).
 */
async function tryRemoveToppingFromCart(sock, jid, text, userSession, ctx) {
    const textNoAccents = stripAccents(String(text || '')).toLowerCase();
    if (!/\b(quita|saca|elimina|borra)/i.test(textNoAccents)) return false;
    if (![PHASE.HELADO_POST_ADD, PHASE.CONFIRM_ORDER].includes(userSession.phase)) return false;
    const carrito = Array.isArray(userSession.carrito) ? userSession.carrito : [];
    const flat = [];
    for (let i = carrito.length - 1; i >= 0; i--) {
        for (const top of (carrito[i].toppings || [])) flat.push({ nombre: top && (top.nombre || top.NombreProducto || top), precio: Number(top && top.precio) || 0, item: carrito[i], ref: top });
    }
    if (flat.length === 0) return false;
    const matched = resolveTextReferenceToCartItems(flat, text, 'nombre', /\badici[oó]n(es)?\b/i);
    if (matched.length === 0) return false;
    // Si el mismo topping está en varios productos, se quita del último (el primero de la lista, que va de atrás hacia adelante).
    const yaQuitados = new Set();
    const quitados = [];
    for (const m of matched) {
        const clave = String(m.nombre).toLowerCase();
        if (yaQuitados.has(clave)) continue;
        yaQuitados.add(clave);
        const idx = m.item.toppings.indexOf(m.ref);
        if (idx === -1) continue;
        m.item.toppings.splice(idx, 1);
        m.item.precio = Math.max(0, (Number(m.item.precio) || 0) - m.precio);
        m.item.subtotal = m.item.precio * (Number(m.item.cantidad) || 1);
        quitados.push({ nombre: m.nombre, producto: m.item.nombre });
    }
    if (quitados.length === 0) return false;
    userSession.errorCount = 0;
    await say(sock, jid, `✅ Listo, quité ${quitados.map(q => `*${q.nombre}* de tu ${q.producto}`).join(' y ')}.`, ctx);
    if (userSession.phase === PHASE.CONFIRM_ORDER) await checkoutHandler.handleCartSummary(sock, jid, userSession, ctx);
    else await sendPostAddOptions(sock, jid, ctx, userSession);
    return true;
}

async function tryRemoveOrderAddition(sock, jid, text, userSession, ctx) {
    if (!userSession.heladoFlow) return tryRemoveToppingFromCart(sock, jid, text, userSession, ctx); // sin producto en construcción: se mira el carrito

    // "quítamela"/"sácamela" (verbo + pronombre pegado) no calzan con un
    // \b...\b de palabra completa - se compara la raíz como prefijo sobre
    // el texto sin acentos, cubre cualquier conjugación.
    const textNoAccents = stripAccents(String(text || '')).toLowerCase();
    const wantsToRemove = /\b(quita|saca|elimina|borra)/i.test(textNoAccents) || /\bsin\b/i.test(textNoAccents);
    if (!wantsToRemove) return false;

    const flow = userSession.heladoFlow;
    const isPerUnit = userSession.phase === HELADO_PER_UNIT_TOPPINGS || userSession.phase === HELADO_PER_UNIT_SABORES;
    const targetList = isPerUnit ? (flow.customization && flow.customization.currentToppings) : flow.toppingsSeleccionados;
    if (!targetList || targetList.length === 0) return false; // no hay toppings puestos, nada que hacer

    const dbFields = getDbFields();
    // El matching (nombre exacto, difuso, o referencia genérica del tipo
    // "sin adición" cuando hay un solo ítem puesto) vive en
    // resolveTextReferenceToCartItems (utils/fuzzySearch.js) - genérico,
    // reusable por cualquier negocio con carrito, no solo heladería. Ver el
    // docblock de esa función para la historia completa (incluido el bug
    // real del 29/9 que la motivó: "Sin adición" sin nombrar el topping).
    const removed = resolveTextReferenceToCartItems(targetList, text, dbFields.productName, /\badici[oó]n(es)?\b/i);
    if (removed.length === 0) return false;
    for (const item of removed) {
        const idx = targetList.indexOf(item);
        if (idx !== -1) targetList.splice(idx, 1);
    }

    const nombresQuitados = removed.map(t => t[dbFields.productName] || t).join(', ');
    const restantes = targetList.length
        ? targetList.map(t => {
            const precio = parseFloat(String(t[dbFields.productPrice] || '').replace(/[^0-9]/g, '')) || 0;
            return `• ${t[dbFields.productName] || t}${precio ? ` (+${money(precio)})` : ''}`;
        }).join('\n')
        : '_(ninguno)_';
    // Si el cliente quita un topping ANTES de terminar de elegir sabores,
    // no se debe forzar a la fase de cantidad (se saltaría los sabores que
    // aún faltan) - solo avanza a cantidad si YA estaba en toppings/
    // cantidad; en sabores, se queda ahí y recuerda cuántos faltan.
    const stillChoosingSabores = userSession.phase === HELADO_SABORES || userSession.phase === HELADO_PER_UNIT_SABORES;
    let nextStepText = '';
    if (isPerUnit || stillChoosingSabores) {
        if (stillChoosingSabores) {
            const seleccionados = isPerUnit ? flow.customization.currentSabores : flow.saboresSeleccionados;
            const faltan = flow.counts.sabores - (seleccionados ? seleccionados.length : 0);
            if (faltan > 0) nextStepText = `\n\nTodavía necesito que elijas *${faltan}* ${faltan > 1 ? 'sabores' : 'sabor'} (código o nombre) para continuar.`;
        }
    } else {
        nextStepText = '\n\n¿Cuántas unidades deseas?';
    }
    await say(sock, jid, `✅ Quitado: *${nombresQuitados}*.\n\nToppings actuales:\n${restantes}${nextStepText}`, ctx);
    if (!isPerUnit && !stillChoosingSabores) userSession.phase = HELADO_QUANTITY;
    return true;
}

/**
 * Error contextual de las fases del flujo (solo se muestra si la IA tampoco
 * entendió). Evita que handleNotUnderstood deje al usuario sin respuesta.
 */
function genericGuidedError(sock, jid, userSession, ctx) {
    switch (userSession.phase) {
        case HELADO_SABORES: {
            const flow = userSession.heladoFlow;
            const n = flow ? flow.counts.sabores : 1;
            return say(sock, jid, `❌ No entendí eso. Elige *${n}* ${n > 1 ? 'sabores' : 'sabor'} con códigos como *S1*, *S2* o el nombre del sabor.`, ctx);
        }
        case HELADO_TOPPINGS:
            return say(sock, jid, `❌ No entendí. Escribe los nombres de los toppings (ej: *oreo y arándano*), *"lista"* para ver las opciones o *"no"* para continuar.`, ctx);
        case HELADO_QUANTITY:
            return say(sock, jid, `❌ Ingresa una cantidad válida (entre 1 y 100).`, ctx);
        case HELADO_UNITS_MODE:
            return say(sock, jid,
                `❌ Elige *1)* Todas iguales o *2)* Cada una diferente.`, ctx);
        case HELADO_PER_UNIT_SABORES: {
            const flow = userSession.heladoFlow;
            const n = flow ? flow.counts.sabores : 1;
            return say(sock, jid, `❌ No entendí eso. Elige *${n}* ${n > 1 ? 'sabores' : 'sabor'} para esta unidad con códigos como *S1*, *S2* o el nombre del sabor.`, ctx);
        }
        case HELADO_PER_UNIT_TOPPINGS:
            return say(sock, jid, `❌ No entendí. Escribe los nombres de los toppings para esta unidad (ej: *oreo y arándano*), *"lista"* para ver las opciones o *"no"* para continuar.`, ctx);
        case HELADO_POST_ADD:
            return sendPostAddOptions(sock, jid, ctx, userSession);
        default:
            return say(sock, jid, `😅 No entendí bien lo que necesitas. Escribe *menú* para ver nuestras opciones. 🍦`, ctx);
    }
}

/**
 * Detecta si un mensaje con nombre de producto trae ADEMÁS datos de pedido
 * (sabores/toppings/cantidad/dirección/"sin") que el flujo directo perdería.
 * Si es así, el clasificador híbrido debe procesar el mensaje completo.
 */
function hasExtraOrderData(text, ctx) {
    const t = stripAccents(String(text || '').toLowerCase());
    if (/\b(sin|ningun|ninguna|nada)\b/i.test(t)) return true;
    if (/(\d+\s*unidades?|una\s+unidad|dos\s+unidades?|tres\s+unidades?)/i.test(t)) return true;
    if (/\b(cra|cll|calle|carrera|diagonal|avenida|av\.?|transv|trav|para la)\b/i.test(t)) return true;
    const dbFields = getDbFields();
    const opts = buildOptionLists(ctx);
    const names = [...opts.sabores, ...opts.toppings]
        .map(s => stripAccents(String(s[dbFields.productName] || '')).toLowerCase())
        .filter(Boolean);
    return names.some(n => n.length >= 3 && t.includes(n));
}

/**
 * Resumen compacto del pedido (local, para el resumen FINALIZE de respaldo en
 * checkout). No toca la lógica compartida de checkoutHandler.js.
 */
function buildLocalSummary(order) {
    if (!order || !Array.isArray(order.items)) return { text: '', total: 0 };
    let total = 0;
    const lines = order.items.map(i => {
        const precio = Number(i.precio || 0) || 0;
        const cantidad = Number(i.cantidad) || 1;
        total += precio * cantidad;
        let t = `*${cantidad}x* ${i.nombre || 'Producto'} — *${money(precio * cantidad)}*`;
        const det = [];
        if (i.sabores && i.sabores.length) det.push(i.sabores.map(s => (s && (s.NombreProducto || s.nombre)) ? (s.NombreProducto || s.nombre) : s).join(', '));
        if (i.toppings && i.toppings.length) det.push(`+ ${formatToppingsList(i.toppings)}`);
        if (i.observaciones) det.push(i.observaciones);
        if (det.length) t += `\n   _${det.join(' ')}_`;
        return t;
    });
    return { text: lines.join('\n'), total };
}

async function sendLocalFinalSummary(sock, jid, userSession, ctx) {
    const summary = buildLocalSummary(userSession.order);
    const orderTotal = summary.total + (userSession.order.deliveryCost || 0);
    const deliveryText = userSession.order.pickup
        ? 'Recoge en el local (sin domicilio)'
        : (userSession.order.deliveryCost && userSession.order.deliveryCost > 0)
            ? money(userSession.order.deliveryCost)
            : 'Por confirmar';
    // Corto (3 dic 2026): productos juntos, total en una línea y los datos de entrega sin rótulos.
    const o = userSession.order;
    const summaryText = `📝 *Resumen de tu pedido*\n${summary.text}\n` +
        `🛵 Domicilio: ${deliveryText}\n💰 *Total: ${money(orderTotal)}*\n\n` +
        `👤 ${o.name}\n🏠 ${o.address}\n${o.telefono ? `📞 ${o.telefono}\n` : ''}💳 ${o.paymentMethod}\n\n` +
        `¿Está todo correcto?\nEscribe *1* para confirmar o *2* para editar.`;
    await say(sock, jid, summaryText, ctx);
    userSession.phase = PHASE.FINALIZE_ORDER;
    await checkoutHandler.sendTransferInfoIfPending(sock, jid, userSession, ctx);
}

const CHECKOUT_CONFIRM_WORDS = ['si', 'sí', 'sip', 'yes', 'ok', 'okay', 'dale', 'listo', 'confirmo', 'confirmar', 'correcto'];
const CHECKOUT_EDIT_WORDS = ['editar', 'edita', 'corregir', 'cambiar', 'cambio', '2'];

function hasWord(input, words) {
    const raw = String(input || '').trim();
    // Las opciones numéricas solo cuentan si el mensaje ES ese número (con o sin punto/paréntesis): una dirección
    // como "Cra 5 #3-2" tiene dígitos sueltos y antes se tomaba como la opción 2 ("seguir comprando").
    if (words.some(w => /^\d+$/.test(w) && new RegExp('^\\s*' + w + '\\s*[.)]?\\s*' + '$').test(raw))) return true;
    const palabras = words.filter(w => !/^\d+$/.test(w));
    const tokens = raw.toLowerCase().replace(/[^a-z0-9áéíóúüñ\s]/gi, ' ').trim().split(/\s+/);
    return tokens.some(w => palabras.includes(w));
}

/**
 * Cancela el pedido vaciando productos Y datos de entrega (auditoría 23/9:
 * antes solo se vaciaban los productos - la dirección/nombre/teléfono/pago
 * del pedido cancelado quedaban guardados, y como askNextMissingCheckoutField
 * solo pregunta por lo que falta, el SIGUIENTE pedido los reusaba en
 * silencio sin volver a confirmarlos, riesgoso si es para otra dirección).
 */
function cancelOrderAndClearDelivery(userSession) {
    if (userSession.order) {
        userSession.order.items = [];
        delete userSession.order.address;
        delete userSession.order.name;
        delete userSession.order.telefono;
        delete userSession.order.paymentMethod;
        delete userSession.order.deliveryCost;
        delete userSession.order.pickup;
    }
    if (Array.isArray(userSession.carrito)) userSession.carrito = [];
    userSession.phase = PHASE.MENU_PRINCIPAL;
}

/**
 * Respaldo DETERMINISTA para las fases de checkout (CONFIRM_ORDER, CHECK_PAGO,
 * FINALIZE_ORDER): cubre sinónimos de confirmar/editar y métodos de pago que el
 * validador genérico no acepta (nequi, daviplata, tarjeta). Retorna true si
 * respondió; false si debe mostrarse el prompt de la fase.
 */
/**
 * Bug real de producción: un cliente preguntó "¿Qué diferencia tienen las
 * cajas de helado?" en CONFIRM_ORDER (ni domicilio, ni 1/2/3/cancelar) y
 * cayó directo en "❌ Opción no válida" - la pregunta se ignoró por
 * completo, generando frustración y escalando a atención humana en 2
 * mensajes. Se intenta responder la pregunta de verdad (mismo mecanismo de
 * FAQ/IA que ya usa classifyOrderInput en las fases guiadas) ANTES de
 * rendirse con el mensaje genérico. Retorna true si respondió.
 */
async function tryAnswerCheckoutQuestion(sock, jid, text, userSession, ctx, reshow) {
    const contextInfo = buildClassifierContext(userSession, ctx);
    const result = await heladeriaAi.interpretOrderText(text, contextInfo);
    if (!result) return false;

    // Bug real: en CONFIRM_ORDER (pregunta "1/2/3"), un cliente adelantó su
    // dirección directamente ("Ala dirección calle 51...") en vez de
    // responder con un número - antes eso caía en "Opción no válida" porque
    // ni matchea 1/2/3 ni es una pregunta (duda). Si la IA reconoce una
    // dirección acá, se interpreta como "confirmar el pedido y ya tengo la
    // dirección" - mismo camino que responder "1", pero sin volver a
    // pedirla.
    if (result.direccion && userSession.phase === PHASE.CONFIRM_ORDER) {
        userSession.errorCount = 0;
        // Se pasa el TEXTO ORIGINAL completo (no solo result.direccion) porque
        // handleEnterAddress ya sabe parsear un solo mensaje con los 4 datos
        // juntos separados por comas (dirección, nombre, teléfono, pago) - si
        // se pasa solo la dirección extraída, el resto del mensaje (nombre,
        // teléfono, pago que el cliente ya dio) se descarta y el cliente
        // termina teniendo que repetir uno por uno lo que ya había mandado.
        await checkoutHandler.handleEnterAddress(sock, jid, text, userSession, ctx, false);
        return true;
    }

    if (!result.duda) return false;
    const answer = await heladeriaAi.answerDoubt(result.duda, contextInfo);
    if (!answer || heladeriaAi.isUnknownAnswer(answer)) return false;
    userSession.errorCount = 0;
    await say(sock, jid, `😊 ${answer}`, ctx);
    await reshow(sock, jid, userSession, ctx);
    return true;
}

async function handleCheckoutFallback(sock, jid, text, userSession, ctx) {
    const phase = userSession.phase;
    const t = String(text || '').toLowerCase().trim();

    if (phase === PHASE.CONFIRM_ORDER) {
        // NOTA: la pregunta por el valor del domicilio ya se maneja de forma
        // genérica y compartida en handlers/checkoutHandler.js#handleConfirmOrderChoice
        // (se prueba ANTES de llegar aquí, así que si el mensaje llegó hasta
        // este fallback, ya sabemos que no era una pregunta de domicilio).
        if (hasWord(t, ['1', ...CHECKOUT_CONFIRM_WORDS])) {
            userSession.errorCount = 0;
            await checkoutHandler.handleEnterAddress(sock, jid, '', userSession, ctx, true);
            return true;
        }
        if (hasWord(t, ['2', 'seguir', 'comprando', 'mas', 'más', 'agregar'])) {
            userSession.errorCount = 0;
            userSession.phase = PHASE.SELECCION_OPCION;
            await say(sock, jid, '🍨 ¡Perfecto! ¿Qué más deseas agregar al pedido? Escribe el nombre del producto.', ctx);
            return true;
        }
        if (hasWord(t, ['3', 'editar', 'editar pedido', 'corregir', 'cambiar', 'cambio'])) {
            userSession.errorCount = 0;
            await checkoutHandler.startEditCart(sock, jid, userSession, ctx);
            return true;
        }
        if (hasWord(t, ['cancelar', 'cancelar pedido', 'vaciar', 'borrar'])) {
            userSession.errorCount = 0;
            cancelOrderAndClearDelivery(userSession);
            await say(sock, jid, '❌ Pedido cancelado. Tu carrito ha sido vaciado.\n\nEscribe *menú* para ver las opciones.', ctx);
            return true;
        }
        if (await tryAnswerCheckoutQuestion(sock, jid, text, userSession, ctx, checkoutHandler.handleCartSummary)) return true;

        // Último respaldo (regla fija: "en toda parte del flujo, si no
        // entiende debe llegar a la IA"): ni las palabras clave ni la
        // pregunta/dirección calzaron - antes de "Opción no válida", que la
        // IA decida cuál de las 4 opciones quiso decir el cliente.
        {
            const choice = await heladeriaAi.classifyChoice(text, [
                { id: 'confirmar', label: 'Confirmar el pedido' },
                { id: 'seguir', label: 'Seguir comprando / agregar más productos' },
                { id: 'editar', label: 'Editar el pedido' },
                { id: 'cancelar', label: 'Cancelar el pedido' }
            ], '¿Qué deseas hacer? 1) Confirmar 2) Seguir comprando 3) Editar el pedido');
            if (choice === 'confirmar') {
                userSession.errorCount = 0;
                await checkoutHandler.handleEnterAddress(sock, jid, '', userSession, ctx, true);
                return true;
            }
            if (choice === 'seguir') {
                userSession.errorCount = 0;
                userSession.phase = PHASE.SELECCION_OPCION;
                await say(sock, jid, '🍨 ¡Perfecto! ¿Qué más deseas agregar al pedido? Escribe el nombre del producto.', ctx);
                return true;
            }
            if (choice === 'editar') {
                userSession.errorCount = 0;
                await checkoutHandler.startEditCart(sock, jid, userSession, ctx);
                return true;
            }
            if (choice === 'cancelar') {
                userSession.errorCount = 0;
                cancelOrderAndClearDelivery(userSession);
                await say(sock, jid, '❌ Pedido cancelado. Tu carrito ha sido vaciado.\n\nEscribe *menú* para ver las opciones.', ctx);
                return true;
            }
        }
        return false;
    }

    // CHECK_DIR / CHECK_NAME / CHECK_TELEFONO (auditoría 23/9): antes NO
    // tenían ningún caso acá, así que delegateToAI (llamado desde
    // checkoutHandler.js#handleEnterAddress/handleEnterName/handleEnterTelefono)
    // caía derecho en checkoutFallbackPrompt sin intentar responder ninguna
    // duda real del cliente - el respaldo de IA que se agregó en
    // checkoutHandler.js nunca llegaba a ejecutarse de verdad. Solo se
    // intenta resolver una PREGUNTA (result.duda); el guardado del dato en sí
    // sigue siendo responsabilidad exclusiva de checkoutHandler.js.
    if (phase === PHASE.CHECK_DIR || phase === PHASE.CHECK_NAME || phase === PHASE.CHECK_TELEFONO) {
        const reask = (s, j, u, c) => checkoutHandler.askNextMissingCheckoutField(s, j, u, c);
        if (await tryAnswerCheckoutQuestion(sock, jid, text, userSession, ctx, reask)) return true;
        return false;
    }

    if (phase === PHASE.CHECK_PAGO) {
        const pay = /transferencia|transfiere/i.test(t) ? 'transferencia'
            : /efectivo|efecty/i.test(t) ? 'efectivo'
            : (/nequi|daviplata|tarjeta|pse/i.exec(t) || [null])[0];
        if (pay) {
            if (!userSession.order) userSession.order = {};
            userSession.order.paymentMethod = pay;
            userSession.errorCount = 0;
            await sendLocalFinalSummary(sock, jid, userSession, ctx);
            return true;
        }
        const reaskPago = (s, j, u, c) => say(s, j, '💳 ¿Cómo vas a pagar? Escribe *Transferencia* o *Efectivo*.', c);
        if (await tryAnswerCheckoutQuestion(sock, jid, text, userSession, ctx, reaskPago)) return true;

        const payChoice = await heladeriaAi.classifyChoice(text, [
            { id: 'transferencia', label: 'Transferencia (Nequi, Daviplata, Bancolombia, etc.)' },
            { id: 'efectivo', label: 'Efectivo, pago contra entrega' }
        ], '¿Cómo vas a pagar? Transferencia o Efectivo');
        if (payChoice) {
            if (!userSession.order) userSession.order = {};
            userSession.order.paymentMethod = payChoice;
            userSession.errorCount = 0;
            await sendLocalFinalSummary(sock, jid, userSession, ctx);
            return true;
        }
        return false;
    }

    if (phase === PHASE.FINALIZE_ORDER) {
        if (hasWord(t, ['1', ...CHECKOUT_CONFIRM_WORDS])) {
            userSession.errorCount = 0;
            await checkoutHandler.handleFinalizeOrder(sock, jid, '1', userSession, ctx);
            return true;
        }
        if (hasWord(t, CHECKOUT_EDIT_WORDS)) {
            userSession.errorCount = 0;
            await checkoutHandler.handleFinalizeOrder(sock, jid, '2', userSession, ctx);
            return true;
        }
        // NOTA: la corrección de datos en lenguaje natural ya se maneja de
        // forma genérica y compartida en
        // handlers/checkoutHandler.js#handleFinalizeOrder (se prueba ANTES de
        // llegar aquí).
        if (await tryAnswerCheckoutQuestion(sock, jid, text, userSession, ctx, sendLocalFinalSummary)) return true;

        const finalChoice = await heladeriaAi.classifyChoice(text, [
            { id: '1', label: 'Confirmar el pedido final' },
            { id: '2', label: 'Editar el pedido' }
        ], '¿Confirmas el pedido final? 1) Confirmar 2) Editar');
        if (finalChoice) {
            userSession.errorCount = 0;
            await checkoutHandler.handleFinalizeOrder(sock, jid, finalChoice, userSession, ctx);
            return true;
        }
        return false;
    }

    return false;
}

async function checkoutFallbackPrompt(sock, jid, userSession, ctx) {
    // Solo se llega acá cuando handleCheckoutFallback NO logró resolver el
    // mensaje en ninguna fase de checkout - cuenta como "no entendí" para el
    // chequeo global de frustración (handlers/handler.js paso 10). Antes esto
    // nunca subía errorCount, así que un cliente podía quedar dando vueltas en
    // checkout indefinidamente sin escalar (caso real: 32 min, 6 mensajes).
    userSession.errorCount = (userSession.errorCount || 0) + 1;
    switch (userSession.phase) {
        case PHASE.CONFIRM_ORDER:
            await say(sock, jid, '❌ Opción no válida. Escribe *1* para confirmar, *2* para seguir comprando o *3* para editar el pedido.', ctx);
            return;
        case PHASE.EDIT_CART_SELECTION:
        case PHASE.EDIT_OPTIONS:
            await checkoutHandler.startEditCart(sock, jid, userSession, ctx);
            return;
        case PHASE.CHECK_DIR:
            await say(sock, jid, '❌ Por favor, escribe tu *dirección de entrega* (mínimo 8 caracteres).', ctx);
            return;
        case PHASE.CHECK_NAME:
            await say(sock, jid, '❌ Por favor, escribe tu *nombre* (mínimo 3 caracteres).', ctx);
            return;
        case PHASE.CHECK_TELEFONO:
            await say(sock, jid, '❌ Por favor, escribe tu *número de teléfono* (mínimo 7 dígitos).', ctx);
            return;
        case PHASE.CHECK_PAGO:
            await say(sock, jid, '❌ ¿Cómo vas a pagar? Escribe *Transferencia* o *Efectivo*.', ctx);
            return;
        case PHASE.FINALIZE_ORDER:
            await say(sock, jid, '❌ Opción no válida. Escribe *1* para confirmar o *2* para editar.', ctx);
            return;
        default:
            await say(sock, jid, '😅 No entendí. Escribe *menú* para ver nuestras opciones. 🍦', ctx);
            return;
    }
}

/**
 * Detecta una petición EXPLÍCITA de atención humana en el mensaje del cliente
 * ("páseme una persona", "con un asesor", "un humano", "hablar con alguien").
 * Requiere palabras de escalamiento (asesor/humano/agente) o un verbo de
 * transferencia + persona, para no escalar por preguntas casuales
 * (ej: "¿cuánto cuesta para una persona?").
 */
function isHumanRequest(text) {
    const t = stripAccents(String(text || '').toLowerCase());
    if (/^\s*(hablar|hablar con alguien|atencion|persona)\s*[.!]*\s*$/.test(t)) return true; // lo que el menú dice que se escriba
    if (/\b(asesores?|humano|agente|representante)\b/.test(t)) return true;
    return /\b(pas(e|a)me\b|me pas\w* con\b|conect\w* me\b|me conect\w*|hablar con (un|una|alguien)|alguien (real|del equipo)|atencion humana|que me atienda\w*)\b/.test(t);
}

/**
 * Escala el chat a atención humana (fase WAITING_HUMAN) y notifica al equipo.
 * Retorna true si el mensaje era una petición humana y ya se respondió.
 * Reutilizado por routeIntent (audio), handle (flujo guiado) y
 * handleNotUnderstood (texto en cualquier fase, incluido checkout).
 *
 * @param {boolean} [sensitive=false] - true cuando el motivo es DATOS
 *   SENSIBLES detectados (tarjeta/cédula/clave): el contenido del mensaje NO
 *   se muestra en el log ni en la notificación al equipo, y la respuesta al
 *   cliente es de seguridad. Regla: nunca procesar ni guardar esos datos.
 */
async function handleHumanRequest(sock, jid, text, userSession, ctx, force = false, sensitive = false) {
    if (!force && !isHumanRequest(text)) return false;
    if (sensitive) {
        logger.warn(`[${jid}] -> DATOS SENSIBLES detectados — escalando a humano (contenido NO se muestra ni se guarda)`);
    } else {
        logger.info(`[${jid}] -> Cliente pide atención humana: "${text}"`);
    }
    userSession.phase = PHASE.WAITING_HUMAN;
    const notificationService = require('../../services/notificationService');
    try {
        // Mensaje para la dueña en lenguaje de negocio (nombre, número, qué dijo, link al chat): ver ownerMessages.
        await notificationService.notifyHumanNeeded(sock, ctx, sensitive
            ? { jid, kind: 'sensible' }
            : { jid, kind: 'persona', said: text, reason: 'Pidió hablar con una persona' });
    } catch (e) { /* ignore */ }
    await say(sock, jid, sensitive
        ? '🔒 Por tu seguridad, no compartas datos sensibles (números de tarjeta, claves, documentos) por este chat. Ya avisé a un asesor para que te atienda con seguridad. 🍦'
        : '👨‍🍳 Claro, te conecto con un asesor humano. Ya le avisé al equipo, en un momento te atienden. 🍦', ctx);
    return true;
}

/**
 * REGLA DE SEGURIDAD (pedido de Johan): si el mensaje del cliente contiene
 * datos sensibles (número de tarjeta, cédula, clave/contraseña), se escala a
 * un humano de inmediato vía handleHumanRequest(sensitive=true) — SIN
 * intentar procesarlo como pedido ni guardarlo en ningún lado. Se llama en
 * TODOS los puntos de entrada de texto/audio del flow (handle,
 * handleNotUnderstood, routeIntent) ANTES de que el clasificador o el flujo
 * guiado puedan tocar el mensaje.
 *
 * @returns {Promise<boolean>} true si se detectaron datos sensibles y ya se
 *   escaló (el caller debe retornar sin procesar el mensaje).
 */
async function escalateIfSensitive(sock, jid, text, userSession, ctx) {
    if (!heladeriaAi.detectSensitiveData(text)) return false;
    await handleHumanRequest(sock, jid, text, userSession, ctx, true, true);
    return true;
}

/**
 * ROUTER DE RESPALDO (Clasificador híbrido): se invoca desde los handlers
 * genéricos (menu/products/selection/parser/checkout/handler.js) JUSTO ANTES
 * de mostrar el mensaje de "no entendí". Interpreta el mensaje con Gemini y
 * avanza el flujo (producto/sabores/toppings/cantidad/dirección) o responde
 * una duda sin perder progreso. SIEMPRE envía una respuesta.
 */
/**
 * @returns {Promise<boolean>} true si el mensaje quedó realmente resuelto
 *   (no hace falta que el caller muestre su propio mensaje de "inválido"/
 *   "no entendí"), false si se llegó al respaldo genérico y NO se entendió
 *   nada. Bug real (25 sep 2026): delegateToAI() en checkoutHandler.js
 *   asumía que CUALQUIER llamada a esta función significaba "la IA se hizo
 *   cargo" (siempre devolvía true), así que un dato de checkout inválido que
 *   ni siquiera era una pregunta (ej. "no" como dirección) terminaba en el
 *   respaldo genérico de acá SIN que errorCount subiera nunca en
 *   handleEnterAddress/Name/Telefono/PaymentMethod - se perdía el conteo de
 *   errores real en todo el checkout. Ver test_cart_checkout_shared_escalation.js.
 */
async function handleNotUnderstood(sock, jid, text, userSession, ctx) {
    userSession.productsCache = getProducts(ctx);

    // REGLA DE SEGURIDAD: datos sensibles (tarjeta/cédula/clave) → humano de
    // inmediato, sin procesar como pedido ni guardar. Se evalúa ANTES del
    // clasificador híbrido para que el contenido nunca llegue a la IA ni al
    // estado del pedido.
    if (await escalateIfSensitive(sock, jid, text, userSession, ctx)) return true;

    // Caso real: un mensaje masivo/publicitario de un tercero (ej. promo de
    // un evento) le llegó al bot y este le respondió como si fuera un
    // cliente real. Antes de cualquier otra cosa, si el mensaje es largo y
    // la IA confirma que es un broadcast/spam no relacionado con el
    // negocio, no se responde nada - ni "no entendí", ni se escala.
    if (await heladeriaAi.isAutomatedBroadcast(text)) {
        logger.info(`[${jid}] -> Mensaje automático/publicitario detectado, no se responde: "${String(text).slice(0, 80)}..."`);
        return true;
    }

    if (await handleHumanRequest(sock, jid, text, userSession, ctx)) return true;

    // Usuario con ítems en el pedido puede volver a verlo desde cualquier fase
    // (incluido el menú tras "seguir comprando") escribiendo "carrito"/"mi pedido".
    const cartIntent = stripAccents(String(text || '').toLowerCase().trim());
    if (hasCartItems(userSession) && CART_VIEW_REGEX.test(cartIntent)) {
        logger.info(`[${jid}] -> Ver carrito/pedido ("${text}")`);
        await checkoutHandler.handleCartSummary(sock, jid, userSession, ctx);
        return true;
    }

    if (CHECKOUT_PHASES.includes(userSession.phase)) {
        if (await handleCheckoutFallback(sock, jid, text, userSession, ctx)) return true;
        // Solo cuenta como "resuelto" si el mensaje de verdad parecía una
        // pregunta - si no, es un dato inválido de checkout y el caller
        // (handleEnterAddress/Name/Telefono/PaymentMethod) debe seguir su
        // propio conteo de errores normal, no el genérico de acá.
        const wasQuestion = checkoutHandler.looksLikeQuestion(text);
        await checkoutFallbackPrompt(sock, jid, userSession, ctx);
        return wasQuestion;
    }

    if (shouldSendMenuImages(text)) {
        await sendMenuImages(sock, jid, ctx);
    }

    // Bug real: esta funcion es el punto de entrada de TODO mensaje libre no
    // reconocido por el flujo determinista (menu principal, busqueda de
    // producto, seleccion de sabores/toppings, post_add_options - se llama
    // desde 5 sitios distintos), y nunca tocaba userSession.errorCount en
    // absoluto. Un cliente podia mandar mensajes que la IA jamas lograra
    // entender (classifyOrderInput siempre devuelve false) indefinidamente
    // sin que el chequeo global de handler.js se enterara nunca - la IA
    // respondia algo cada vez, pero nunca escalaba a un humano. Mismo
    // patron ya corregido en pescaderia.flow.js#routeIntent: sube el
    // contador solo si de verdad no se entendio nada, lo resetea si si.
    const handled = await classifyOrderInput(sock, jid, text, userSession, ctx);
    if (handled) {
        userSession.errorCount = 0;
        return true;
    }
    // Respaldo SIN IA: el menú principal dice "también puedes escribir el nombre de un producto". Si la IA no
    // está disponible (cuota agotada, caída) o no lo entendió, un nombre del menú ("Cono Sencillo", "2 copa
    // gusanito") se resuelve igual contra el catálogo real, en vez de "No entendí" y, al segundo intento, una persona.
    if (!userSession.heladoFlow && [PHASE.SELECCION_OPCION, PHASE.MENU_PRINCIPAL, PHASE.HELADO_POST_ADD].includes(userSession.phase)
        && await tryHandleAsMenuOrder(sock, jid, text, userSession, ctx)) {
        userSession.errorCount = 0;
        return true;
    }
    userSession.errorCount = (userSession.errorCount || 0) + 1;
    await genericGuidedError(sock, jid, userSession, ctx);
    return false;
}

/** Productos que se muestran en el menú de texto: todo menos sabores y toppings (no se venden sueltos). */
function getMenuProducts(ctx) {
    const cat = (p) => String(p.Categoria || '').toLowerCase();
    return getProducts(ctx).filter(p => cat(p) !== CATEGORIA_SABORES.toLowerCase() && cat(p) !== CATEGORIA_TOPPINGS.toLowerCase());
}

/**
 * Dirección y horario REALES del negocio, tomados de las preguntas frecuentes que edita la dueña.
 * Devuelve null si no están (entonces se usa la configuración técnica, sin valores de relleno).
 */
function getLocationInfo(ctx) {
    const faqs = editableConfig.getEditableFaqs(ctx) || [];
    const norm = (s) => stripAccents(String(s || '')).toLowerCase();
    const find = (re) => faqs.find(f => re.test(norm(f.Pregunta || f.pregunta)) && String(f.Respuesta || f.respuesta || '').trim());
    const ubic = find(/ubicad|direccion|donde estan/);
    const hora = find(/horario/);
    if (!ubic && !hora) return null;
    let text = '🍦 *Nuestra Ubicación* 🍦';
    if (ubic) text += `\n\n🏠 *Dirección:*\n${String(ubic.Respuesta || ubic.respuesta).trim()}`;
    if (hora) text += `\n\n🕐 *Horarios:*\n${String(hora.Respuesta || hora.respuesta).trim()}`;
    return text;
}

/**
 * Datos para pagar por transferencia, de la configuración que edita la dueña (Cuenta Nequi/Daviplata, Titular,
 * Cuenta Bancolombia...). Devuelve null si no hay ninguno configurado: nunca se inventa una cuenta.
 */
function getPaymentInstructions(ctx) {
    const cfg = (ctx && ctx.editableConfig) || {};
    const get = (k) => (typeof cfg[k] === 'string' && cfg[k].trim()) ? cfg[k].trim() : '';
    const nequi = get('Cuenta Nequi/Daviplata');
    const nequiTitular = get('Titular Nequi');
    const banco = get('Cuenta Bancolombia');
    const bancoTitular = get('Titular Bancolombia');
    if (!nequi && !banco) return null;
    const lineas = ['💳 *Datos para tu transferencia:*'];
    if (nequi) lineas.push(`• Nequi / Daviplata: *${nequi}*${nequiTitular ? ` (${nequiTitular})` : ''}`);
    if (banco) lineas.push(`• Bancolombia: *${banco}*${bancoTitular ? ` (${bancoTitular})` : ''}`);
    lineas.push('Cuando pagues, envíanos el comprobante por aquí 📝');
    return lineas.join('\n');
}

/**
 * Capacidad opcional para handlers/modules/cartInfoQuestions.js: datos reales
 * del catálogo para responder preguntas informativas (qué cuesta, qué trae,
 * qué opciones hay) sin inventar nada. Los sabores no tienen precio propio, así
 * que no entran a la búsqueda de precios; solo se listan cuando se pregunta.
 */
function getInfoCatalog(ctx) {
    const items = getProducts(ctx);
    const opts = buildOptionLists(ctx);
    const isOption = (p) => {
        const c = String(p.Categoria || '').toLowerCase();
        return c === CATEGORIA_SABORES.toLowerCase();
    };
    const toppingCat = CATEGORIA_TOPPINGS.toLowerCase();
    const products = items.filter(p => !isOption(p));
    const mainProducts = products.filter(p => String(p.Categoria || '').toLowerCase() !== toppingCat);
    const nameField = getDbFields().productName;
    return {
        fields: getDbFields(),
        products,
        mainProducts,
        faqs: editableConfig.getEditableFaqs(ctx),
        fiadoReply: (() => {
            const regla = String((ctx && ctx.editableConfig && ctx.editableConfig['Regla — no fiamos']) || 'sí').trim().toLowerCase();
            return /^no\b/.test(regla) ? undefined : 'No fiamos 🙏 Pero con gusto te tomo el pedido ahora mismo.';
        })(),
        optionLists: {
            sabores: opts.sabores.map(s => s[nameField]).filter(Boolean),
            toppings: opts.toppings.map(s => s[nameField]).filter(Boolean)
        }
    };
}

module.exports = {
    config: {
        business: {
            id: 'ICE_CREAM',
            name: 'Mundo Helados',
            shortName: 'Mundo Helados',
            type: FLOW_TYPE,
            industry: 'food',
            timezone: 'America/Bogota',
            currency: 'COP'
        },
        bot: {
            ai: { enabled: true, model: 'gemini-3.1-flash-lite' },
            phases: { enableAIAssistant: false }
        }
    },
    handleProductOptions,
    handle,
    routeIntent,
    handleMedia: paymentProof.handleMedia,
    showWelcome,
    handleNotUnderstood,
    escalateIfSensitive,
    tryRemoveOrderAddition,
    getInfoCatalog,
    handleEncargoFreeText,
    getMenuProducts,
    getLocationInfo,
    getPaymentInstructions,
    tryHandleAsMenuOrder,
    handleEncargoPhase,
    getInitialPhase: () => PHASE.SELECCION_OPCION,
    isFlowPhase: (phase) => HELADERIA_PHASES.includes(phase),
    getPhases: () => HELADERIA_PHASES,
    /**
     * Reglas de checkout del tenant (consumidas por checkoutHandler):
     *  - numericConfirm: confirmar/editar con números (1/2), sin la palabra "confirmar".
     * El nombre solo se pide en el envío (checkout); el saludo NO lo pide.
     */
    getCheckoutConfig: () => ({
        numericConfirm: true
    }),
    isWithinBusinessHours: businessHours.isWithinBusinessHours,
    // Acceso directo a funciones internas, sin pasar por todo el flujo guiado
    // de sabores/toppings. Lo usan los tests y el agente IA paralelo
    // (heladeria.agent.js, apagado por defecto): el agente decide QUÉ llamar,
    // pero el trabajo real (precios, armado del ítem, carrito, mensajes) lo
    // siguen haciendo estas mismas funciones - por eso se exponen en vez de
    // reimplementarlas. Solo se agregan referencias; ningún comportamiento
    // de este flow cambia.
    _internal: {
        interpretToppingAllKeyword,
        isToppingDone,
        isSameAsPreviousToppings,
        afterAddToCarrito,
        isOutOfHoursOrderable,
        resolveProducts,
        addPlainToCarrito,
        addResolvedProducts,
        sendPostAddOptions,
        formatCarritoSummary,
        handlePostAdd,
        handleSabores,
        handleToppings,
        handleQuantity,
        handleUnitsMode,
        handlePerUnitSabores,
        handlePerUnitToppings,
        finishToppingsStep,
        reshowCurrentStep,
        buildOptionLists,
        buildClassifierContext,
        extractMentionedProducts,
        findProductsByIngredient,
        formatToppingsGrouped,
        getCounts,
        getProductName,
        sendMenuImages,
        notifyDomicilioQuery,
        cancelOrderAndClearDelivery,
        resetGuidedState,
        ensureCarrito,
        hasCartItems,
        CATEGORIA_SABORES,
        CATEGORIA_TOPPINGS,
        CATEGORIA_FRESAS_CREMA,
        FRESAS_CREMA_GENERIC_RE,
        FRESAS_CREMA_ESPECIFICO_RE,
        getFresasConCremaCategoria,
        PHASES: {
            HELADO_SABORES, HELADO_TOPPINGS, HELADO_QUANTITY, HELADO_POST_ADD,
            HELADO_UNITS_MODE, HELADO_PER_UNIT_SABORES, HELADO_PER_UNIT_TOPPINGS
        }
    }
};
