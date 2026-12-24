'use strict';

const { logger } = require('../utils/logger');
const { formatMoney } = require('../utils/financeMoney');
const aiProvider = require('./financeAiProvider');
const aiTools = require('./financeAiTools');
const corrections = require('./financeCorrections');
const { todayInBogota } = require('../utils/financeDate');
const { normalizeSpokenAmounts } = require('../utils/financeAmount');
const privacy = require('../utils/financePrivacy');
const receipts = require('./financeReceipts');
const stores = require('./financeStores');

// gemini-2.0-flash fue retirado por Google (2026): con él, Leo caía siempre al modo sin IA y las fotos de recibos no
// se leían. El modelo se puede cambiar sin tocar código con FINANCE_AI_MODEL.
/** Modelo de Gemini directo (respaldo). El de OpenRouter lo decide financeAiProvider (#143). */
function modeloFinanzas() {
    return aiProvider.geminiModel();
}

function jidOf(userSession) {
    return (userSession && userSession.jid) || (userSession && userSession.finance && userSession.finance.jid) || '';
}

const MEDIA_TIMEOUT_MS = 30000;
// Como el agente de Mundo Helados (#143, parte B): temperatura 0, 15 s y 1 reintento; si no, el parser sin IA.
const TOOLS_TEMPERATURE = 0;
const TOOLS_TIMEOUT_MS = 15000;
const TOOLS_ATTEMPTS = 2;

async function interpret(rawMessage, userSession, forceFallback) {
    // Como habla la gente (#144, bloque 4): "15 lucas", "un palo", "luca y media" pasan a cifras. Solo con el
    // nombre ya puesto: antes, el mensaje puede ser el nombre ("Luca").
    const named = Boolean(userSession && userSession.finance && userSession.finance.name);
    const message = named ? normalizeSpokenAmounts(rawMessage) : rawMessage;
    // forceFallback: usá SOLO el parser determinista (sin IA). Lo usa el plan
    // Gratis para que registre gastos/ingresos y consulte sin consumir cupo.
    if (forceFallback) {
        return fallbackInterpret(message, userSession);
    }
    if (!aiProvider.isAvailable()) {
        logger.warn('financeAi: sin proveedor de IA (OpenRouter ni Gemini), usando fallback');
        return fallbackInterpret(message, userSession);
    }

    // Todo pasa por el proveedor (#143): OpenRouter con respaldo en Gemini. La IA solo elige una herramienta;
    // los montos se anclan al texto y los datos sensibles nunca le llegan (financeAiTools).
    const fin = (userSession && userSession.finance) || {};
    const { text: safeText } = aiTools.maskSensitive(message);
    const fallback = fallbackInterpret(safeText, userSession);
    // Varias cosas en un mensaje, separadas sin IA: respaldo si la IA mezcla los montos (financeAiTools.toIntent).
    const entriesFallback = await corrections.interpretEntries(safeText, async (part) => fallbackInterpret(part, userSession)).catch(() => null);
    const messages = [
        { role: 'system', content: aiTools.buildToolsPrompt(fin, todayInBogota()) },
        { role: 'user', content: safeText },
    ];

    for (let attempt = 1; attempt <= TOOLS_ATTEMPTS; attempt++) {
        try {
            const result = await aiProvider.chat({
                messages, jid: jidOf(userSession), json: true, tools: aiTools.TOOL_DECLARATIONS,
                temperature: TOOLS_TEMPERATURE, timeoutMs: TOOLS_TIMEOUT_MS,
            });
            const intent = aiTools.toIntent(aiTools.callsFromResult(result), safeText, fin, fallback, entriesFallback);
            // "¿Cuánto tengo?" se responde con los datos, nunca con lo que redacte la IA.
            if (intent && intent.intent === 'query' && fallback.intent !== 'query') {
                intent.response = fallbackInterpret('cuanto tengo', userSession).response;
            }
            if (intent) return intent;
            logger.warn(`financeAi intento ${attempt}: la IA no eligió una herramienta`);
        } catch (e) {
            logger.warn(`financeAi intento ${attempt}: ${e.message}`);
        }
    }
    // El usuario nunca queda sin respuesta: el parser sin IA de siempre.
    return fallback;
}

// El audio se vuelve texto y sigue el mismo camino que un mensaje escrito (#144, bloque 5). Los montos en cifras:
// el anclaje de montos (financeAiTools.groundAmount) compara contra el texto, y "quince mil" en letras no cuadraba.
const AUDIO_PROMPT = 'Eres un asistente de transcripción. Transcribe lo que dice el usuario en este mensaje de voz, '
    + 'sin agregar ni interpretar nada. Escribe los montos en cifras ("15 mil", "2 millones", "1500"), y si cuenta '
    + 'varios gastos o ingresos, sepáralos con comas. Deja tal cual el día y el medio de pago que diga ("ayer", '
    + '"con Nequi"). Ejemplos:\n- "Almuerzo 15 mil"\n- "Ayer almuerzo 14 mil, arepas 4 mil, pan 2 mil"\n'
    + '- "Mercado 30 mil con Nequi"\n- "Hola Leo, ¿cómo estás?"';

async function interpretAudio(audioBase64, userSession, mimeType = 'audio/ogg; codecs=opus') {
    if (!aiProvider.isAvailable()) {
        logger.warn('financeAi: sin proveedor de IA para audio');
        return null;
    }

    const prompt = AUDIO_PROMPT;

    try {
        // OpenRouter si el modelo acepta audio (input_audio); si falla, Gemini directo (financeAiProvider).
        const result = await aiProvider.chat({
            messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'audio', mimeType, data: audioBase64 }] }],
            jid: jidOf(userSession),
            timeoutMs: MEDIA_TIMEOUT_MS,
        });
        const text = result.text.trim();
        if (!text) return null;
        logger.info(`financeAi interpretAudio transcripción: "${text.substring(0, 80)}"`);
        return text;
    } catch (e) {
        logger.error(`financeAi interpretAudio: ${e.message}`);
        return null;
    }
}

// Lo que la foto o el audio dejan para el flujo cuando no hay un texto que registrar (#144, 5 nov). finance.flow.js
// responde corto y dice qué hacer, en vez del "No pude entender el contenido" genérico de handler.js.
const MEDIA = Object.freeze({
    PHOTO_NO_AMOUNT: 'leo:foto:sin-monto',
    PHOTO_NOT_READ: 'leo:foto:no-leida',
    AUDIO_NOT_READ: 'leo:audio:no-leido',
});
const PENDING_PHOTO_TTL_MS = 15 * 60 * 1000;

async function interpretImage(imageBase64, userSession, mimeType = 'image/jpeg') {
    if (!aiProvider.isAvailable()) {
        logger.warn('financeAi: sin proveedor de IA para imagen');
        return null;
    }

    try {
        // Foto del recibo como image_url (OpenRouter) o inlineData (Gemini directo), ver financeAiProvider.
        const result = await aiProvider.chat({
            messages: [{ role: 'user', content: [{ type: 'text', text: receipts.RECEIPT_PROMPT }, { type: 'image', mimeType, data: imageBase64 }] }],
            jid: jidOf(userSession),
            json: true,
            timeoutMs: MEDIA_TIMEOUT_MS,
        });
        const text = result.text.trim();
        if (!text) return null;
        // Una sola llamada: total para registrar el gasto + productos para comparar precios entre tiendas.
        const receipt = receipts.parseReceiptJson(text);
        const ticket = receipt ? null : receipts.parseTicketWithoutTotal(text);
        if (ticket) {
            logger.info(`financeAi interpretImage: ${ticket.tienda} sin total, se pregunta el monto`);
            if (userSession) {
                userSession.pendingPhotoEntry = {
                    tienda: ticket.tienda, description: ticket.description,
                    category: ticket.category || categorizeExpense(ticket.description), at: Date.now(),
                };
            }
            return MEDIA.PHOTO_NO_AMOUNT;
        }
        if (!receipt) {
            logger.info(`financeAi interpretImage: no es un recibo legible ("${text.substring(0, 80)}")`);
            return text;
        }
        // Nombre comercial aunque el papel solo traiga la razón social (#179, parte B).
        const store = stores.resolveStore(receipt, userSession && userSession.finance);
        receipt.tienda = store.tienda;
        if (store.razonSocial) receipt.razonSocial = store.razonSocial;
        if (store.ask) receipt.askStore = true;
        if (userSession) userSession.lastReceipt = { ...receipt, at: Date.now() };
        logger.info(`financeAi interpretImage: ${receipt.tienda} $${receipt.total}, ${receipt.items.length} productos`);
        return receipts.purchaseLine(receipt);
    } catch (e) {
        logger.error(`financeAi interpretImage: ${e.message}`);
        return null;
    }
}

function stripAccents(s) {
    return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function cleanDescription(rawDesc, amount) {
    let d = rawDesc.trim();
    // Remove the parsed amount as raw number string
    const amountStr = String(amount);
    if (d.includes(amountStr)) {
        d = d.replace(amountStr, '');
    }
    // Remove raw number patterns like "18 mil", "2 millones", "50k" (order: longest first)
    d = d.replace(/\d[\d.]*\s*(?:millones|millon|mil|k)/gi, '');
    // Remove standalone "mil", "millon", "millones" (left after removing digits)
    d = d.replace(/\b(millones|millon|mil|k)\b/gi, '');
    // Remove common filler/verb words
    d = d.replace(/\b(compre|compro|compra|gaste|pague|pagar|costo|valio|recibi|gane|ingreso|ingrese|pago|pagaron|de|en|por|un|una|el|la|los|las|del|que|con|para|mi|se)\b/gi, ' ');
    // Remove any remaining digits
    d = d.replace(/\d[\d.]*/g, '');
    // Remove extra whitespace
    d = d.replace(/\s+/g, ' ').trim();
    // Capitalize first letter
    if (d.length > 0) {
        d = d[0].toUpperCase() + d.slice(1);
    }
    // Fallback: if nothing remains, use raw desc truncated
    if (!d) {
        d = rawDesc.replace(/\d[\d.]*\s*(?:millones|millon|mil|k)?/gi, '').replace(/\s+/g, ' ').trim();
        if (d.length > 0) d = d[0].toUpperCase() + d.slice(1);
        return d.substring(0, 50);
    }
    return d.substring(0, 50);
}

const CATEGORY_KEYWORDS = {
    'Transporte': ['didi', 'uber', 'transporte', 'gasolina', 'bus', 'taxi', 'mototaxi', 'colectivo', 'combustible', 'pasaje', 'peaje', 'parqueadero', 'estacionamiento'],
    'Comida': ['almuerzo', 'pizza', 'cafe', 'capuchino', 'tinto', 'comida', 'desayuno', 'cena', 'mercado', 'restaurante', 'hamburguesa', 'perro', 'salchipapa', 'gaseosa', 'bebida', 'helado', 'mecato', 'lonche', 'pan', 'arepa', 'empanada', 'sandwich'],
    'Servicios': ['arreglo', 'reparacion', 'celular', 'mantenimiento', 'taller', 'mecanico', 'tecnico', 'instalacion', 'service'],
    'Salud': ['medico', 'medicina', 'farmacia', 'drogueria', 'hospital', 'clinica', 'cita', 'odontologo', 'examen', 'cirugia'],
    'Educacion': ['curso', 'clase', 'universidad', 'colegio', 'estudio', 'libro', 'mensualidad', 'matricula'],
    'Vivienda': ['arriendo', 'renta', 'agua', 'luz', 'energia', 'gas', 'internet', 'servicios'],
    'Ropa': ['ropa', 'zapatos', 'vestido', 'camisa', 'pantalon', 'tenis', 'accesorio'],
    'Entretenimiento': ['cine', 'teatro', 'concierto', 'fiesta', 'juego', 'suscripcion', 'netflix', 'spotify', 'streaming'],
    'Ahorro': ['ahorro', 'ahorros', 'alcancia', 'inversion']
};

const INCOME_CATEGORY_KEYWORDS = {
    'Salario': ['sueldo', 'salario', 'nomina', 'pago mensual'],
    'Freelance': ['freelance', 'trabajo', 'contrato', 'proyecto'],
    'Ventas': ['venta', 'ventas', 'domicilio', 'servicio prestado', 'comision', 'propina'],
    'Inversion': ['inversion', 'interes', 'dividendo', 'ganancia'],
    'Otros': []
};

function categorizeExpense(desc) {
    const t = desc.toLowerCase();
    for (const [cat, keywords] of Object.entries(CATEGORY_KEYWORDS)) {
        for (const kw of keywords) {
            if (t.includes(kw)) return cat;
        }
    }
    return 'Otros';
}

function categorizeIncome(desc) {
    const t = desc.toLowerCase();
    for (const [cat, keywords] of Object.entries(INCOME_CATEGORY_KEYWORDS)) {
        for (const kw of keywords) {
            if (t.includes(kw)) return cat;
        }
    }
    return 'Otros';
}

function parseAmount(text) {
    // "18 mil" -> 18000, "18k" -> 18000, "18.000" -> 18000
    // "2 millones" -> 2000000, "1.5 millones" -> 1500000
    const normalized = text.toLowerCase().replace(/[,$\s]/g, '');
    // millones ("2 millones" -> 2000000, "1.5 millones" -> 1500000)
    const millMatch = normalized.match(/(\d[\d.]*)\s*(?:millon|millones)/);
    if (millMatch) {
        return Math.round(parseFloat(millMatch[1]) * 1000000);
    }
    // mil / k ("18 mil" -> 18000, "25k" -> 25000)
    const milMatch = normalized.match(/(\d[\d.]*)\s*(?:mil|k)/);
    if (milMatch) {
        return Math.round(parseFloat(milMatch[1]) * 1000);
    }
    // simple number ("50000", "18.000" -> 18000)
    const simpleMatch = normalized.match(/(\d[\d.]*)/);
    if (simpleMatch) {
        // Try as decimal first ("1.5" -> 1.5, "18.000" -> 18000)
        const val = parseFloat(simpleMatch[1]);
        // If it has a decimal point and the part after is short (< 3 digits), keep as decimal
        if (simpleMatch[1].includes('.') && simpleMatch[1].split('.')[1].length < 3) {
            return Math.round(val);
        }
        // Otherwise treat as integer (remove dots: "18.000" -> "18000")
        return parseInt(simpleMatch[1].replace(/\./g, '')) || 0;
    }
    return 0;
}

function goalProgressBar(current, target, fin) {
    if (!target || target <= 0) return '';
    const pct = Math.min(100, Math.round((current / target) * 100));
    const filled = Math.round(pct / 10);
    const empty = 10 - filled;
    const bar = `[${'█'.repeat(filled)}${'░'.repeat(empty)}] ${pct}%`;
    // Modo privado (#139): la meta se cuenta en %, sin plata.
    if (privacy.hides(fin, privacy.KINDS.GOAL)) return bar;
    return `${bar} — llevás ${formatMoney(current, fin)} de ${formatMoney(target, fin)}`;
}

function fallbackInterpret(message, userSession) {
    const t = stripAccents(message.toLowerCase().trim());
    const raw = message.trim(); // original for descriptions
    const fin = userSession.finance || {};
    const name = fin.name;

    if (!name) {
        return {
            intent: 'onboarding_name',
            amount: 0,
            category: '',
            description: '',
            response: `🦁 ¡Rrrraaawr! Soy Leo. ¿Cómo te llamo?`,
            needs_confirmation: false
        };
    }

    // Línea que arma la lectura de un recibo: "Compré D1 La Victoria por 18500 pesos". El monto es el que va después
    // de "por" (el nombre de la tienda puede traer números, como "D1", y no es el monto).
    const receiptLine = raw.match(/^compr[eé]\s+(.+?)\s+por\s+\$?\s*([\d.,]+)\s*(?:pesos)?\s*$/i);
    if (receiptLine) {
        const amount = parseInt(receiptLine[2].replace(/[^\d]/g, ''), 10);
        const desc = receiptLine[1].trim();
        if (amount > 0 && desc) {
            return {
                intent: 'register_expense',
                amount,
                category: categorizeExpense(desc),
                description: desc,
                needs_confirmation: true,
                response: `📝 *Gasto:* ${formatMoney(amount, fin)} en ${desc}\n\n¿Es correcto? (sí/no)`
            };
        }
    }

    // Expense patterns: "gaste 18 mil en almuerzo", "pague 50k de mercado", etc.
    const gastoPat = /(?:compre|compro|compra|gaste|pague|costo|valio)\s+(?:un[oa]|el|la|los|las)?\s*(.+)/i;
    const gastoMatch = t.match(gastoPat);
    if (gastoMatch) {
        const rawDesc = gastoMatch[1].trim();
        const amount = parseAmount(raw);
        if (amount > 0) {
            const desc = cleanDescription(rawDesc, amount);
            return {
                intent: 'register_expense',
                amount,
                category: categorizeExpense(desc),
                description: desc,
                needs_confirmation: true,
                response: `📝 *Gasto:* ${formatMoney(amount, fin)} en ${desc}\n\n¿Es correcto? (sí/no)`
            };
        }
    }

    // Income patterns: "recibi 2 millones de sueldo", "me pagaron 500k", etc.
    // Sin "pago" suelto: "pago arepa 8000" es un gasto (yo pago). Sí cuenta "pago de nómina/sueldo".
    const ingresoPat = /(?:recibi|gane|ingreso|ingrese|me\s+pagaron|pagaron|me\s+consignaron|pago\s+de\s+(?:nomina|sueldo|salario|quincena))\s+(?:de|en|por)?\s*(.+)/i;
    const ingresoMatch = t.match(ingresoPat);
    if (ingresoMatch) {
        const rawDesc = ingresoMatch[1].trim();
        const amount = parseAmount(raw);
        if (amount > 0) {
            const desc = cleanDescription(rawDesc, amount);
            return {
                intent: 'register_income',
                amount,
                category: categorizeIncome(desc),
                description: desc,
                needs_confirmation: true,
                response: `💰 *Ingreso* (te entró plata): ${formatMoney(amount, fin)} - ${desc}\n\n¿Es correcto? (sí/no)`
            };
        }
    }

    // Prestamos: "le preste a Juan 50 mil" / "le preste 50 mil a Juan" -> me deben.
    // "Maria me debe 100 mil" -> me deben. "le debo a Pedro 30 mil" -> debo.
    // "Juan me presto 20 mil" -> debo (me lo prestaron a mi).
    const prestoAPat = /\b(?:le\s+)?prest[eé]\s+(?:a\s+)?([a-záéíóúñ]+)/i;
    const meDebePat = /\b([a-záéíóúñ]+)\s+me\s+debe\b/i;
    const leDeboPat = /\ble\s+debo\s+a\s+([a-záéíóúñ]+)/i;
    const mePrestoPat = /\b([a-záéíóúñ]+)\s+me\s+presto\b/i;

    let loanMatch = null;
    let loanDirection = null;
    let m;
    if ((m = t.match(prestoAPat))) { loanMatch = m; loanDirection = 'me_deben'; }
    else if ((m = t.match(meDebePat))) { loanMatch = m; loanDirection = 'me_deben'; }
    else if ((m = t.match(leDeboPat))) { loanMatch = m; loanDirection = 'debo'; }
    else if ((m = t.match(mePrestoPat))) { loanMatch = m; loanDirection = 'debo'; }

    if (loanMatch) {
        const amount = parseAmount(raw);
        if (amount > 0) {
            const counterparty = loanMatch[1].charAt(0).toUpperCase() + loanMatch[1].slice(1);
            const verb = loanDirection === 'me_deben' ? 'Te debe' : 'Le debés a';
            return {
                intent: 'register_loan',
                amount,
                category: 'Prestamo',
                description: counterparty,
                loan_counterparty: counterparty,
                loan_direction: loanDirection,
                needs_confirmation: true,
                response: `🤝 *Registrado:* ${verb} *${counterparty}* ${formatMoney(amount, fin)}\n\n¿Es correcto? (sí/no)`
            };
        }
    }

    // Consulta de prestamos: "prestamos", "quien me debe", "que debo", etc.
    if (/\b(prestamos?|deudas\s+entre\s+amigos|quien\s+me\s+debe|a\s+quien\s+le\s+debo|que\s+debo)\b/i.test(t)) {
        return {
            intent: 'query_loans',
            amount: 0, category: '', description: '',
            needs_confirmation: false,
            response: 'query_loans'
        };
    }

    // Referral code pattern: LEO + 4-6 digits
    if (/^leo\d{4,6}$/i.test(t)) {
        const code = raw.match(/LEO\d{4,6}/i)?.[0] || '';
        return {
            intent: 'referral_use',
            amount: 0, category: '', description: code,
            needs_confirmation: true,
            response: `🦁 ¿Te invitó alguien con el código *${code.toUpperCase()}*?\n\nResponde *sí* para aceptar o *no* para cancelar.`
        };
    }

    // Apoyar/donar: quiere invitar algo a Leo o apoyar el proyecto
    if (/\b(apoyar|apoyanos|donar|donaci[oó]n|invitar(?:me|te)?\s+un\s+cafe|ayudar\s+al\s+proyecto)\b/i.test(t)) {
        return {
            intent: 'apoyar',
            amount: 0, category: '', description: '',
            needs_confirmation: false,
            response: 'apoyar'
        };
    }

    // Configuracion: cambiar moneda, ajustes, feedback/sugerencias
    if (/\b(configuraci[oó]n|ajustes|cambiar\s+moneda|mi\s+moneda|dar\s+feedback|enviar\s+feedback|una\s+sugerencia|dejar\s+una\s+sugerencia)\b/i.test(t)) {
        return {
            intent: 'configuracion',
            amount: 0, category: '', description: '',
            needs_confirmation: false,
            response: 'configuracion'
        };
    }

    // Referral info: user asking about their own code
    if (/\b(referido|invitar|invitaci[oó]n|c[oó]digo\s+de\s+invitaci[oó]n|recomendar|compartir\s+c[oó]digo|c[oó]mo\s+invito|amigue|invita)\b/i.test(t)) {
        return {
            intent: 'referral_info',
            amount: 0, category: '', description: '',
            needs_confirmation: false,
            response: 'referral_info'
        };
    }

    // Generic bidirectional: any number + remaining text -> expense
    // Covers: "20000 arreglo celular", "arreglo celular 20000", "8000 de pizza"
    const anyAmount = parseAmount(raw);
    if (anyAmount > 0) {
        // Determine intent: income if income-related keywords present
        // "Pago arepa 8000" es YO pago (un gasto). Ingreso es "me pagaron", "recibí", "sueldo"... (27 oct 2026: Leo
        // guardó "Pago arepa rellena comida 8000" y "Pago parqueadero 4000" como ingresos).
        const isIncome = /\b(recibi|gane|ingresos?|pagaron|consignaron|me (entro|llego)|sueldo|salario|nomina|vendi)\b/i.test(t);
        const rawDesc = isIncome
            ? raw.replace(/recib[ií]|gan[eé]|ingresos?|me\s+pagaron|pagaron|consignaron|me\s+(entr[oó]|lleg[oó])|vend[ií]/gi, '').trim()
            : raw.replace(/\b(compr[eéo]|compra|gast[eé]|pagu[eé]|pago|cost[oó]|vali[oó])\b/gi, '').trim();
        const desc = cleanDescription(rawDesc, anyAmount);
        if (desc.length > 0) {
            return {
                intent: isIncome ? 'register_income' : 'register_expense',
                amount: anyAmount,
                category: isIncome ? categorizeIncome(desc) : categorizeExpense(desc),
                description: desc,
                needs_confirmation: true,
                response: isIncome
                    ? `💰 *Ingreso* (te entró plata): ${formatMoney(anyAmount, fin)} - ${desc}\n\n¿Es correcto? (sí/no)`
                    : `📝 *Gasto:* ${formatMoney(anyAmount, fin)} en ${desc}\n\n¿Es correcto? (sí/no)`
            };
        }
    }

    // Goal query: "mi meta", "como voy con mi meta", "cuanto me falta"
    if (/mi meta|como voy con mi meta|cuanto (me falta|falta|voy)|progreso/i.test(t)) {
        if (fin.goalName) {
            if (fin.goalTarget > 0) {
                const bar = goalProgressBar(fin.balance || 0, fin.goalTarget, fin);
                return { intent: 'goal_query', amount: 0, category: '', description: '', needs_confirmation: false,
                    response: `🎯 *Meta: ${fin.goalName}*\n${bar}\n\nVas bien, seguí así 🦁` };
            }
            return { intent: 'goal_query', amount: 0, category: '', description: '', needs_confirmation: false,
                response: `🦁 Aún no le pusiste un número a tu meta de "${fin.goalName}". ¿Cuánto te gustaría juntar? Así te muestro cuánto te falta.` };
        }
        return { intent: 'goal_query', amount: 0, category: '', description: '', needs_confirmation: false,
            response: `🦁 Todavía no tenés una meta. Decime "metas" y la creamos juntos.` };
    }

    // Meta detection (separate from query)
    if (/\bmeta(s| financiera)?\b/i.test(t)) {
        return {
            intent: 'goals',
            amount: 0, category: '', description: '',
            needs_confirmation: false,
            response: `🎯 ¡Excelente que pienses en metas, ${name}! Decime: ¿para qué querés ahorrar? (ej: "un viaje", "un carro", "emergencias")`
        };
    }

    // Health score: "/salud", "salud financiera", "¿cómo van mis finanzas?",
    // "¿qué tal mi score?" (va ANTES de los patrones de query para no ser capturado)
    if (/^\/?salud/i.test(t) || /(salud financiera|score|mis finanzas|como van mis finanzas|como voy con mis finanzas|como va mi plata|como voy de plata|como estoy de plata|como estoy (economica|financieramente|de salud)|que tal (esta|mi) (salud|score)|estado de (mi|la)?\s*salud|health)/i.test(t)) {
        return {
            intent: 'health_score',
            amount: 0, category: '', description: '',
            needs_confirmation: false,
            response: 'health_score'
        };
    }

    // Query patterns: "cuanto tengo", "saldo", "resumen diario", "como voy", etc.
    if (/cuanto\s+(tengo|compre|compres|dinero|plata|saldo|hay)/i.test(t) || /\bsaldo\b/i.test(t) ||
        /^(resumen|resumen diario|como voy|cuanto llevo|estado|status|reporte)/i.test(t)) {
        const balance = fin.balance || 0;
        const today = fin.todaySpending || 0;
        const goalLine = fin.goalName
            ? (fin.goalTarget > 0
                ? `🎯 Meta: ${fin.goalName}\n${goalProgressBar(balance, fin.goalTarget, fin)}\n`
                : `🎯 Meta: ${fin.goalName} (sin monto aún — decime "mi meta" para ponérselo)\n`)
            : `💡 ¿Ya tenés una meta de ahorro? Decime "metas" y la creamos juntos 🦁\n`;
        return {
            intent: 'query',
            amount: 0,
            category: '',
            description: '',
            needs_confirmation: false,
            response: `📊 *Tu estado financiero ${name}:*\n\n💵 Saldo disponible: ${privacy.money(balance, fin, { kind: privacy.KINDS.BALANCE })}\n💸 Comprado hoy: ${privacy.money(today, fin)}\n📈 Transacciones: ${(fin.transactions || []).length}\n${goalLine}\n¿Necesitas algo más?`
        };
    }

    // Ayuda
    if (/^(ayuda|help|que puedes hacer|comandos|menu)/i.test(t)) {
        return {
            intent: 'help',
            amount: 0, category: '', description: '',
            needs_confirmation: false,
            response: `😊 *${name}*, puedes decirme cosas como:\n\n` +
                `💸 *"Compré 18 mil en almuerzo"*\n` +
                `💰 *"Recibí 2 millones de sueldo"*\n` +
                `📊 *"¿Cuánto tengo?"*\n` +
                `📷 *[foto de factura]*\n\n¿Qué quieres hacer?`
        };
    }

    // Fuera de tema: nada que ver con plata ni con Leo. Heurística conservadora
    // (solo temas claramente ajenos) para no confundir charla real con el bot.
    if (/\b(chiste|adivinanza|horóscopo|horoscopo|clima|pronostico del tiempo|partido de futbol|resultado del partido|quien gano el partido|hora es|que hora|noticias|pelicula|película|serie de netflix|receta de cocina|tarea de (matematicas|matemáticas|ingles|inglés)|capital de\b)/i.test(t)) {
        return {
            intent: 'off_topic',
            amount: 0, category: '', description: raw,
            needs_confirmation: false,
            response: 'off_topic'
        };
    }

    return {
        intent: 'chat',
        amount: 0,
        category: '',
        description: '',
        needs_confirmation: false,
        response: `😊 Hola ${name}. Puedes decirme cosas como:\n\n• "Compré 18 mil en almuerzo"\n• "Recibí 2 millones de sueldo"\n• "¿Cuánto tengo?"\n\n¿Qué quieres hacer?`
    };
}

module.exports = {
    AUDIO_PROMPT, MEDIA, PENDING_PHOTO_TTL_MS, interpret, interpretAudio, interpretImage, categorizeExpense, categorizeIncome, fallbackInterpret, modeloFinanzas };
