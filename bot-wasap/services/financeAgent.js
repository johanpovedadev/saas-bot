'use strict';

/**
 * Leo como agente: la versión paga (Johan, 28 dic 2026; regla 16c del ecosistema, como el bot de Bri en PR 327 y la
 * demo de odontología en PR 328).
 *
 * En fácil: la versión normal lee el mensaje y elige UNA cosa que hacer. El agente puede mirar primero los datos
 * reales del usuario (hasta 2 vueltas de consulta) y con eso responder o actuar. Ejemplo: "¿me alcanza para unos
 * tenis de 200 mil?" → mira el saldo y la meta → responde con esos números, sin inventar ninguno.
 * Técnico: bucle de function calling. Herramientas de solo lectura (ver_*) que ejecuta el programa y le devuelve a
 * la IA; al final una herramienta de acción (las mismas de financeAiTools) o `responder`.
 *
 * Reglas que se mantienen de la versión normal (financeAiTools):
 *  - Los datos sensibles (tarjetas, cédulas, claves) se tapan antes de la IA.
 *  - Todo monto que se GUARDA tiene que salir del mensaje del usuario (anclaje); lo guarda finance.flow.js con su
 *    confirmación de siempre (applyIntent), nunca la IA.
 *  - En `responder`, cada cifra tiene que existir en los datos que devolvieron las herramientas o en el mensaje;
 *    si no, la oración se quita (groundAnswerClaims).
 *  - Modo privado: las herramientas no le pasan a la IA el saldo, el ahorro ni la meta.
 * Si la IA falla o no decide nada, run() devuelve null y finance.flow.js usa la versión normal (nunca sin respuesta).
 */

const { groundAnswerClaims } = require('../handlers/agent/grounding');
const aiProvider = require('./financeAiProvider');
const aiTools = require('./financeAiTools');
const financeGoals = require('./financeGoals');
const business = require('./financeBusiness');
const inventory = require('./financeInventory');
const corrections = require('./financeCorrections');
const privacy = require('../utils/financePrivacy');
const { formatMoney } = require('../utils/financeMoney');
const { todayInBogota } = require('../utils/financeDate');
const { normalizeSpokenAmounts } = require('../utils/financeAmount');

const MAX_LOOKUP_ROUNDS = 2;           // como Bri: máximo 2 vueltas de consulta por mensaje
const MAX_READS_PER_ROUND = 3;
const MAX_TURNS_KEPT = 4;               // lo último de la conversación, para entender "y de eso, ¿cuánto fue comida?"
const TURNS_TTL_MS = 30 * 60 * 1000;
const MAX_DAYS = 90;
const MAX_MOVEMENTS = 10;
const TEMPERATURE = 0;
const TIMEOUT_MS = 15000;
const SAFE_REPLY = '🦁 Contame un gasto o preguntame por tu resumen, tu meta o tu saldo.';

// ---------------------------------------------------------------------------------------------------------------
// Herramientas de solo lectura: el programa las ejecuta con los datos reales de `fin`
// ---------------------------------------------------------------------------------------------------------------

const READ_TOOLS = [
    { name: 'ver_saldo', description: 'Saldo actual y lo gastado hoy.', parameters: { type: 'object', properties: {} } },
    {
        name: 'ver_gastos',
        description: 'Gastos e ingresos de los últimos N días, con el total por categoría. Úsala para "cuánto gasté en comida este mes", "en qué se me va la plata".',
        parameters: {
            type: 'object',
            properties: {
                dias: { type: 'number', description: 'Cuántos días hacia atrás (hoy cuenta). 7 = semana, 30 = mes. Máximo 90.' },
                categoria: { type: 'string', description: 'Opcional: solo esa categoría (Comida, Transporte, ...)' },
            },
        },
    },
    { name: 'ver_meta', description: 'Su meta de ahorro: nombre, monto, cuánto le falta y en qué mes llega.', parameters: { type: 'object', properties: {} } },
    {
        name: 'ver_movimientos',
        description: 'Los últimos movimientos, opcionalmente los que contienen una palabra ("arriendo", "Rappi").',
        parameters: {
            type: 'object',
            properties: { cuantos: { type: 'number', description: 'Máximo 10' }, buscar: { type: 'string' } },
        },
    },
    { name: 'ver_prestamos', description: 'A quién le prestó y a quién le debe.', parameters: { type: 'object', properties: {} } },
];
const READ_NAMES = new Set([...READ_TOOLS.map((t) => t.name), 'ver_negocio', 'ver_inventario']);

const RESPOND_TOOL = {
    name: 'responder',
    description: 'Respuesta final al usuario con lo que viste en las herramientas. Corta (máx. 3 líneas), en voseo, ' +
        'cálida, sin culpa ni miedo. Solo cifras que estén en los datos o en su mensaje. Si hace falta un dato que no ' +
        'tenés, preguntalo.',
    parameters: { type: 'object', properties: { texto: { type: 'string' } }, required: ['texto'] },
};

/** Las de acción son las mismas de la versión normal, menos `charla` (en el agente la respuesta libre es `responder`). */
const ACTION_TOOLS = aiTools.TOOL_DECLARATIONS.filter((t) => t.name !== 'charla');

function isRead(call) {
    return Boolean(call && READ_NAMES.has(call.name));
}

// Negocio (28 dic 2026): el modo y el cuaderno del negocio. Solo existen en la versión agente.
const MODE_TOOL = {
    name: 'cambiar_modo',
    description: 'Elige o cambia para qué usa Leo: "personal" (sus gastos) o "negocio" (facturas y cuentas de su negocio). ' +
        'Úsala con "pasame a mi negocio", "volvamos a lo personal", "es para mi tienda", o cuando diga el nombre del negocio.',
    parameters: {
        type: 'object',
        properties: { modo: { type: 'string', enum: ['personal', 'negocio'] }, nombre_negocio: { type: 'string', description: 'Tal cual lo dijo, si lo dijo' } },
        required: ['modo'],
    },
};
const BUSINESS_ENTRY_TOOL = {
    name: 'anotar_negocio',
    description: 'En modo negocio: una compra (gasto) o venta (ingreso) DEL NEGOCIO sin foto de factura ("compré insumos 80 mil a Distrimax").',
    parameters: {
        type: 'object',
        properties: { tipo: { type: 'string', enum: ['gasto', 'ingreso'] }, monto: MONEY_ARG(), proveedor: { type: 'string', description: 'A quién le compró o vendió, o qué fue' }, iva: MONEY_ARG() },
        required: ['tipo', 'monto'],
    },
};
const INVOICE_TOOL = {
    name: 'guardar_factura',
    description: 'La factura que Leo acaba de leer: anotarla como compra (gasto), como venta (ingreso), o no anotarla.',
    parameters: { type: 'object', properties: { tipo: { type: 'string', enum: ['gasto', 'ingreso', 'descartar'] } }, required: ['tipo'] },
};
const BUSINESS_READ_TOOL = {
    name: 'ver_negocio',
    description: 'Resumen del mes del negocio activo: ventas, compras, resultado, IVA y proveedores principales.',
    parameters: { type: 'object', properties: { mes: { type: 'string', description: 'YYYY-MM; vacío = este mes' } } },
};
const STOCK_ARGS = {
    producto: { type: 'string', description: 'Modelo o producto tal cual lo dijo ("iPhone 13")' },
    variante: { type: 'string', description: 'Color, capacidad o talla si la dijo ("azul", "128 GB"); vacío si no' },
    cantidad: { type: 'number', description: 'Cuántas unidades, tal cual lo dijo' },
};
const STOCK_IN_TOOL = {
    name: 'inventario_entrada',
    description: 'En modo negocio: llegó mercancía ("llegaron 3 iPhone 13 azules a 1.200.000").',
    parameters: { type: 'object', properties: { ...STOCK_ARGS, costo_unitario: { type: 'number', description: 'Lo que le costó cada uno, si lo dijo' } }, required: ['producto', 'cantidad'] },
};
const STOCK_OUT_TOOL = {
    name: 'inventario_venta',
    description: 'En modo negocio: vendió unidades de un producto del inventario ("vendí 1 iPhone 13 azul en 1.500.000").',
    parameters: { type: 'object', properties: { ...STOCK_ARGS, precio_unitario: { type: 'number', description: 'A cuánto vendió cada uno, si lo dijo' } }, required: ['producto', 'cantidad'] },
};
const STOCK_MIN_TOOL = {
    name: 'inventario_minimo',
    description: 'En modo negocio: desde cuántas unidades avisar que un producto se está acabando ("avisame cuando queden 2").',
    parameters: { type: 'object', properties: { producto: STOCK_ARGS.producto, variante: STOCK_ARGS.variante, minimo: { type: 'number' } }, required: ['producto', 'minimo'] },
};
const STOCK_READ_TOOL = {
    name: 'ver_inventario',
    description: 'Qué productos hay en el inventario del negocio, cuántos de cada uno y cuáles se están acabando.',
    parameters: { type: 'object', properties: { buscar: { type: 'string', description: 'Opcional: solo los que tengan esa palabra' } } },
};

function MONEY_ARG() {
    return { type: 'number', description: 'Monto en pesos, tal cual lo dijo el usuario (15 mil = 15000)' };
}

/** Las herramientas de este turno, según el modo y lo que Leo tiene pendiente. */
function toolsFor(fin, userSession, canLook) {
    const b = business.stateOf(fin);
    const bizMode = b.mode === business.MODE.BUSINESS;
    const reads = canLook ? [...READ_TOOLS, ...(bizMode || b.businesses.length ? [BUSINESS_READ_TOOL, STOCK_READ_TOOL] : [])] : [];
    const extra = [MODE_TOOL, ...(bizMode ? [BUSINESS_ENTRY_TOOL, STOCK_IN_TOOL, STOCK_OUT_TOOL, STOCK_MIN_TOOL] : []), ...(business.pendingInvoice(userSession) ? [INVOICE_TOOL] : [])];
    return [...reads, ...ACTION_TOOLS, ...extra, RESPOND_TOOL];
}


function clampInt(value, min, max, fallback) {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

function shiftIso(iso, days) {
    const d = new Date(`${iso}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

function plain(text) {
    return String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** Lo que una herramienta de lectura le devuelve a la IA. Puro: `fin` y `today` entran, un objeto sale. */
function runReadTool(call, fin, today) {
    const args = (call && call.args) || {};
    const hideBalance = privacy.hides(fin, privacy.KINDS.BALANCE);
    const hideGoal = privacy.hides(fin, privacy.KINDS.GOAL);
    const txs = Array.isArray(fin.transactions) ? fin.transactions : [];
    switch (call.name) {
        case 'ver_saldo':
            return hideBalance
                ? { saldo: 'oculto (modo privado: no lo digas)', gastado_hoy: fin.todaySpending || 0 }
                : { saldo: fin.balance || 0, gastado_hoy: fin.todaySpending || 0 };
        case 'ver_gastos': {
            const days = clampInt(args.dias, 1, MAX_DAYS, 30);
            const from = shiftIso(today, -(days - 1));
            const wanted = args.categoria ? plain(args.categoria) : '';
            const inRange = txs.filter((t) => t.date >= from && t.date <= today);
            const byCategory = {};
            let gastos = 0;
            let ingresos = 0;
            for (const t of inRange) {
                const amount = Number(t.amount) || 0;
                if (t.type === 'income') { ingresos += amount; continue; }
                const cat = t.category || 'Otros';
                if (wanted && plain(cat) !== wanted) continue;
                gastos += amount;
                byCategory[cat] = (byCategory[cat] || 0) + amount;
            }
            return { desde: from, hasta: today, dias: days, categoria: args.categoria || 'todas', total_gastos: gastos, total_ingresos: ingresos, por_categoria: byCategory };
        }
        case 'ver_meta': {
            if (!fin.goalName) return { meta: 'sin meta' };
            const p = financeGoals.projectGoal(fin, today);
            if (hideGoal) return { meta: fin.goalName, montos: 'ocultos (modo privado: no los digas)', estado: p.status, llega: p.date || '' };
            return { meta: fin.goalName, monto_meta: fin.goalTarget || 0, falta: p.remaining || 0, ahorro_al_mes: p.monthly || 0, estado: p.status, llega: p.date || '' };
        }
        case 'ver_movimientos': {
            const n = clampInt(args.cuantos, 1, MAX_MOVEMENTS, 5);
            const q = args.buscar ? plain(args.buscar) : '';
            const list = (q ? txs.filter((t) => plain(`${t.description} ${t.category}`).includes(q)) : txs).slice(-n);
            return { movimientos: list.map((t) => ({ tipo: t.type === 'income' ? 'ingreso' : 'gasto', monto: t.amount, descripcion: t.description, categoria: t.category, fecha: t.date })) };
        }
        case 'ver_prestamos': {
            const loans = (Array.isArray(fin.loans) ? fin.loans : []).filter((l) => l.status !== 'pagado');
            return { prestamos: loans.map((l) => ({ persona: l.counterparty, monto: l.amount, quien_debe: l.direction === 'debo' ? 'el usuario debe' : 'le deben al usuario', fecha: l.date })) };
        }
        case 'ver_negocio': {
            const month = /^\d{4}-\d{2}$/.test(String(args.mes || '')) ? args.mes : today.slice(0, 7);
            return business.monthSummary(fin, month);
        }
        case 'ver_inventario': {
            const biz = business.activeBusiness(fin);
            return biz ? inventory.snapshot(fin, biz.id, args.buscar) : { productos: [], nota: 'sin negocio activo' };
        }
        default:
            return { error: 'herramienta desconocida' };
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Prompt y memoria corta de la conversación
// ---------------------------------------------------------------------------------------------------------------

function businessContext(fin, userSession) {
    const b = business.stateOf(fin);
    const biz = business.activeBusiness(fin);
    let out = `\nModo: ${b.mode || 'sin elegir'}${biz ? ` · negocio activo: ${biz.name}` : ''}\n`;
    if (b.mode === business.MODE.BUSINESS) {
        out += 'En modo negocio, las compras y ventas del negocio van con anotar_negocio (no con registrar_gasto, que es lo personal). ' +
            'Para "el resumen del mes" usá ver_negocio.\n';
    }
    if (b.pending === 'nombre') out += 'Leo le acaba de preguntar CÓMO SE LLAMA SU NEGOCIO: si lo dice, usá cambiar_modo(negocio, nombre_negocio).\n';
    const inv = business.pendingInvoice(userSession);
    if (inv) out += `Leo acaba de leer una factura de ${inv.invoice.proveedor} y le preguntó si es compra o venta: si contesta eso, usá guardar_factura.\n`;
    return out;
}

function buildAgentPrompt(fin, today, userSession) {
    return 'Sos Leo 🦁, el asistente de finanzas personales del usuario, por chat. Hablás en voseo, cálido y corto, ' +
        'nunca con culpa ni miedo. No sos asesor financiero: das opciones, no órdenes.\n\n' +
        'Sos un AGENTE: entendés cómo habla la gente ("15 lucas", "un palo", "lo de ayer", "y de eso cuánto fue ' +
        'comida") con el contexto de la conversación, y usás herramientas.\n' +
        'Reglas:\n' +
        '1. Primero revisar, después actuar: si la respuesta depende de sus datos (saldo, gastos, meta, movimientos, ' +
        'préstamos), llamá las herramientas ver_* ANTES de responder. Nunca adivines un dato.\n' +
        '2. Si cuenta un gasto, un ingreso, un préstamo o una corrección, usá esa herramienta con los montos TAL CUAL ' +
        'están en su mensaje. Si no hay un monto claro, no registres: preguntalo con responder.\n' +
        '3. En responder, solo cifras que te devolvieron las herramientas o que están en su mensaje.\n' +
        '4. Nunca hables de precios ni planes de Leo.\n' +
        (fin.privateMode || fin.privateModeAll ? '5. MODO PRIVADO: no digas su saldo, lo ahorrado ni montos de la meta.\n' : '') +
        businessContext(fin, userSession) +
        `\nFecha de hoy: ${today}\nNombre: ${fin.name || ''}\nMeta: ${fin.goalName || 'sin meta'}\n` +
        '\nSi no podés usar herramientas, respondé SOLO un JSON: {"calls":[{"tool":"<nombre>","args":{...}}]}.';
}

function recentTurns(userSession, now) {
    const mem = userSession && userSession.leoAgent;
    if (!mem || !Array.isArray(mem.turns)) return [];
    return mem.turns.filter((t) => now - (t.at || 0) < TURNS_TTL_MS).slice(-MAX_TURNS_KEPT);
}

function rememberTurn(userSession, user, assistant, now) {
    if (!userSession) return;
    const turns = recentTurns(userSession, now);
    turns.push({ u: String(user || '').slice(0, 300), a: String(assistant || '').slice(0, 300), at: now });
    userSession.leoAgent = { turns: turns.slice(-MAX_TURNS_KEPT) };
}

/** Las cifras de verdad para `responder`: lo que devolvieron las herramientas, sus datos y su mensaje. */
function groundingSources(fin, observations, userText) {
    const nums = [];
    const walk = (v) => {
        if (typeof v === 'number' && Number.isFinite(v) && v !== 0) nums.push(`${formatMoney(v, {})} ${v}`);
        else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    observations.forEach((o) => walk(o.resultado));
    walk({ b: fin.balance, h: fin.todaySpending, g: fin.goalTarget, m: fin.goalMonthly });
    // "200 mil" en el mensaje vale como $200.000 en la respuesta.
    for (const v of aiTools.amountCandidates(userText || '')) walk(v);
    return `${nums.join(' ')} ${JSON.stringify(observations)} ${userText || ''}`;
}

function respondIntent(texto, fin, observations, userText) {
    const { text } = groundAnswerClaims(texto || '', groundingSources(fin, observations, userText));
    return { intent: 'chat', amount: 0, needs_confirmation: false, response: text || SAFE_REPLY, fromAi: true, fromAgent: true };
}

// ---------------------------------------------------------------------------------------------------------------
// El bucle del agente
// ---------------------------------------------------------------------------------------------------------------

const BUSINESS_ACTIONS = new Set(['cambiar_modo', 'anotar_negocio', 'guardar_factura', 'inventario_entrada', 'inventario_venta', 'inventario_minimo']);

/** Las herramientas de negocio → intenciones que ejecuta finance.flow.js. Montos y nombres anclados al mensaje. */
function businessIntent(call, text, fin) {
    const args = call.args || {};
    const base = { amount: 0, needs_confirmation: false, response: '', fromAi: true };
    switch (call.name) {
        case 'cambiar_modo': {
            // El nombre tiene que salir de sus palabras (como las descripciones de los gastos).
            const name = args.nombre_negocio ? (aiTools.groundDescription(text, args.nombre_negocio) || '') : '';
            return { ...base, intent: 'business_mode', modo: args.modo === 'negocio' ? 'negocio' : 'personal', businessName: name };
        }
        case 'anotar_negocio': {
            if (!aiTools.groundAmount(text, args.monto)) return { ...base, intent: 'ask_amount', response: aiTools.NOT_GROUNDED_REPLY };
            const iva = args.iva && aiTools.groundAmount(text, args.iva) ? Math.round(Number(args.iva)) : 0;
            return {
                ...base, intent: 'business_entry', tipo: args.tipo === 'ingreso' ? 'ingreso' : 'gasto', amount: Math.round(Number(args.monto)),
                proveedor: aiTools.groundDescription(text, args.proveedor) || '', iva,
            };
        }
        case 'inventario_entrada':
        case 'inventario_venta': {
            // Producto, color y cantidad salen de sus palabras; el precio, de un monto que escribió.
            const priceArg = call.name === 'inventario_entrada' ? args.costo_unitario : args.precio_unitario;
            const price = priceArg && aiTools.groundAmount(text, priceArg) ? Math.round(Number(priceArg)) : 0;
            return {
                ...base, intent: call.name === 'inventario_entrada' ? 'business_stock_in' : 'business_stock_out',
                nombre: inventory.groundedLabel(text, args.producto), variante: inventory.groundedLabel(text, args.variante),
                cantidad: inventory.groundedQty(text, args.cantidad), price,
            };
        }
        case 'inventario_minimo':
            return {
                ...base, intent: 'business_stock_min', nombre: inventory.groundedLabel(text, args.producto),
                variante: inventory.groundedLabel(text, args.variante), minimo: inventory.groundedQty(text, args.minimo) || 0,
            };
        case 'guardar_factura':
            return { ...base, intent: 'business_invoice', tipo: ['gasto', 'ingreso'].includes(args.tipo) ? args.tipo : 'descartar' };
        default:
            return null;
    }
}

/**
 * Un mensaje del usuario → la intención que entiende finance.flow.js (applyIntent), o null si la IA no decidió
 * (el flujo usa entonces la versión normal). `deps` solo para pruebas.
 */
async function run(rawMessage, userSession, deps = {}) {
    const chat = deps.chat || aiProvider.chat;
    const fallbackInterpret = deps.fallbackInterpret;
    const today = deps.today || todayInBogota();
    const now = deps.now || Date.now();
    const fin = (userSession && userSession.finance) || {};
    const jid = (userSession && userSession.jid) || '';

    const { text: safeText } = aiTools.maskSensitive(normalizeSpokenAmounts(rawMessage));
    const fallback = fallbackInterpret ? fallbackInterpret(safeText, userSession) : {};
    const entriesFallback = fallbackInterpret
        ? await corrections.interpretEntries(safeText, async (part) => fallbackInterpret(part, userSession)).catch(() => null)
        : null;

    const messages = [{ role: 'system', content: buildAgentPrompt(fin, today, userSession) }];
    for (const turn of recentTurns(userSession, now)) {
        messages.push({ role: 'user', content: turn.u });
        messages.push({ role: 'assistant', content: turn.a });
    }
    messages.push({ role: 'user', content: safeText });

    const observations = [];
    for (let round = 0; round <= MAX_LOOKUP_ROUNDS; round++) {
        const canLook = round < MAX_LOOKUP_ROUNDS;
        const tools = toolsFor(fin, userSession, canLook);
        const result = await chat({ messages, jid, json: true, tools, temperature: TEMPERATURE, timeoutMs: TIMEOUT_MS });
        const calls = aiTools.callsFromResult(result);
        if (calls.length === 0) return null;

        const finalCall = calls.find((c) => !isRead(c));
        if (!finalCall) {
            if (!canLook) return null;
            const reads = calls.slice(0, MAX_READS_PER_ROUND);
            const results = reads.map((c) => ({ herramienta: c.name, args: c.args || {}, resultado: runReadTool(c, fin, today) }));
            observations.push(...results);
            messages.push({ role: 'assistant', content: JSON.stringify({ calls: reads.map((c) => ({ tool: c.name, args: c.args || {} })) }) });
            messages.push({ role: 'user', content: `Resultado de las herramientas (datos reales de Leo, no del usuario): ${JSON.stringify(results)}\nAhora respondé o actuá.` });
            continue;
        }

        let intent;
        if (BUSINESS_ACTIONS.has(finalCall.name)) {
            intent = businessIntent(finalCall, safeText, fin);
        } else if (finalCall.name === 'responder') {
            intent = respondIntent(finalCall.args && finalCall.args.texto, fin, observations, safeText);
        } else {
            intent = aiTools.toIntent([finalCall], safeText, fin, fallback, entriesFallback);
            // "¿Cuánto tengo?" se responde con los datos, nunca con lo que redacte la IA (igual que la versión normal).
            if (intent && intent.intent === 'query' && fallbackInterpret) {
                intent.response = fallbackInterpret('cuanto tengo', userSession).response;
            }
        }
        if (!intent) return null;
        intent.fromAgent = true;
        intent.agentLookups = observations.map((o) => o.herramienta);
        rememberTurn(userSession, safeText, intent.response || `[${finalCall.name}]`, now);
        return intent;
    }
    return null;
}

module.exports = {
    READ_TOOLS, RESPOND_TOOL, ACTION_TOOLS, MAX_LOOKUP_ROUNDS, runReadTool, buildAgentPrompt, groundingSources, run, toolsFor, businessIntent,
    _internal: { recentTurns, rememberTurn, isRead },
};
