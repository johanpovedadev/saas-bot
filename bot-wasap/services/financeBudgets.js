'use strict';

/**
 * Presupuesto por categoría (idea tomada de Kebo, Johan 23 dic 2026).
 *
 * En fácil: la persona le dice a Leo "presupuesto comida 400 mil" y Leo le muestra una barrita de cuánto va gastando
 * en comida este mes. Cuando llega al 80 % y al 100 %, Leo le avisa una sola vez, sin regañar.
 *
 * Técnico: `fin.budgets` = { Comida: 400000 } (se guarda cifrado en financeStore), `fin.budgetAlerts` =
 * { '2026-12:Comida': 80 } (el último aviso dado, sin montos). El gasto del mes sale de `fin.transactions`
 * (gastos con fecha del mes en Bogotá). Kebo lo hace en apps/api/src/services/budget.service.ts; aquí no se copió
 * código, solo la idea. Funciones puras: finance.flow.js solo las llama.
 */

const categories = require('./financeCategories');
const { parseAmountText } = require('../utils/financeAmount');
const { formatMoney } = require('../utils/financeMoney');

const ALERT_STEPS = [80, 100];
const BAR_SIZE = 10;
const MAX_BUDGET = 1000000000;
const EMOJI = {
    Comida: '🍔', Transporte: '🚌', Vivienda: '🏠', Servicios: '🔧', Salud: '💊', Educacion: '📚',
    Entretenimiento: '🎬', Ropa: '👕', Ahorro: '🐷', Otros: '📦',
};

function normalize(text) {
    return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
        .replace(/[¿?¡!:;=]+/g, ' ').replace(/\s+/g, ' ').trim();
}

const LIST = /^(?:mis |ver |ver mis |como voy (?:con|en) (?:el |mi |mis )?)?presupuestos?$/;
const REMOVE = /^(?:quitar|quita|borrar|borra|eliminar|elimina|sin)\s+(?:el\s+)?presupuesto\s+(?:de\s+|para\s+)?(.+)$/;
const SET = /^(?:presupuesto|presupuestar|mi presupuesto)\s+(?:de\s+|para\s+|en\s+)?([a-z ]+?)\s+(?:de\s+|es\s+|=\s*|:\s*)?(\d.*?)(?:\s+(?:al mes|mensual(?:es)?|por mes|cada mes))?$/;

/**
 * Lo que pide el mensaje:
 *  { action: 'list' } | { action: 'set', category, amount } | { action: 'remove', category }
 *  | { action: 'unknown_category', name } | { action: 'help' } | null (no es de presupuestos).
 */
function parseCommand(text) {
    const t = normalize(text);
    if (!t || !/presupuest/.test(t)) return null;
    if (LIST.test(t)) return { action: 'list' };
    const rm = t.match(REMOVE);
    if (rm) {
        const category = categories.canonical(rm[1], 'expense');
        return category ? { action: 'remove', category } : { action: 'unknown_category', name: rm[1].trim() };
    }
    const set = t.match(SET);
    if (set) {
        const amount = parseAmountText(set[2]);
        const category = categories.canonical(set[1], 'expense');
        if (!category) return { action: 'unknown_category', name: set[1].trim() };
        if (!amount || amount <= 0 || amount > MAX_BUDGET) return { action: 'help' };
        return { action: 'set', category, amount: Math.round(amount) };
    }
    // "presupuesto" con otras palabras ("¿cómo hago un presupuesto?") no es un comando: sigue su camino.
    return /^presupuesto\s+[a-z]+$/.test(t) ? { action: 'help' } : null;
}

function monthOf(today) {
    return String(today || '').slice(0, 7);
}

/** Lo gastado en `category` en el mes de `today` (gastos con fecha YYYY-MM-DD). */
function spentInMonth(fin, category, today) {
    const month = monthOf(today);
    const target = categories.canonical(category, 'expense') || category;
    return (fin.transactions || [])
        .filter((t) => t && t.type === 'expense' && String(t.date || '').startsWith(month))
        .filter((t) => (categories.canonical(t.category, 'expense') || t.category) === target)
        .reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
}

function percent(spent, limit) {
    return limit > 0 ? Math.round((spent / limit) * 100) : 0;
}

function bar(pct) {
    const filled = Math.max(0, Math.min(BAR_SIZE, Math.round(pct / 10)));
    return '▓'.repeat(filled) + '░'.repeat(BAR_SIZE - filled);
}

function setBudget(fin, category, amount) {
    if (!fin.budgets || typeof fin.budgets !== 'object') fin.budgets = {};
    fin.budgets[category] = amount;
}

function removeBudget(fin, category) {
    if (!fin.budgets || !(category in fin.budgets)) return false;
    delete fin.budgets[category];
    return true;
}

function budgetEntries(fin) {
    return Object.entries(fin.budgets || {}).filter(([, v]) => Number(v) > 0);
}

/** `money(n)` muestra plata respetando el modo privado (lo pasa finance.flow.js). Sin él, formatMoney. */
function lineFor(fin, category, limit, today, money) {
    const spent = spentInMonth(fin, category, today);
    const pct = percent(spent, limit);
    const show = money || ((n) => formatMoney(n, fin));
    const amounts = fin.privateMode ? '' : ` · ${show(spent)} de ${show(limit)}`;
    return `${EMOJI[category] || '•'} *${category}:* ${bar(pct)} ${pct} %${amounts}`;
}

function formatList(fin, today, money) {
    const entries = budgetEntries(fin);
    if (!entries.length) {
        return '🦁 Todavía no tenés presupuestos. Ponele uno a lo que más se te va, por ejemplo:\n' +
            '_presupuesto comida 400 mil_';
    }
    return '📊 *Tus presupuestos de este mes*\n\n' +
        entries.map(([cat, limit]) => lineFor(fin, cat, Number(limit), today, money)).join('\n') +
        '\n\n_Para cambiar uno: presupuesto comida 500 mil. Para quitarlo: quitar presupuesto comida._';
}

function setReply(fin, category, amount, today, money) {
    return `✅ Listo: presupuesto de *${category}* para cada mes.\n` + lineFor(fin, category, amount, today, money);
}

function helpReply() {
    return '🦁 Decime la categoría y cuánto querés gastar al mes, así: _presupuesto comida 400 mil_\n' +
        `Categorías: ${categories.EXPENSE_CATEGORIES.join(', ')}.`;
}

function unknownCategoryReply(name) {
    return `🦁 No tengo la categoría "${name}". Usá una de estas: ${categories.EXPENSE_CATEGORIES.join(', ')}.\n` +
        'Por ejemplo: _presupuesto comida 400 mil_';
}

/**
 * Después de anotar un gasto: si con él la categoría pasó el 80 % o el 100 % de su presupuesto por primera vez en
 * el mes, devuelve el aviso (y lo marca para no repetirlo). Si no, ''. Sin culpa: dice dónde va y qué puede hacer.
 */
function alertAfterExpense(fin, tx, today, money) {
    if (!tx || tx.type !== 'expense' || !String(tx.date || '').startsWith(monthOf(today))) return '';
    const category = categories.canonical(tx.category, 'expense') || tx.category;
    const limit = Number((fin.budgets || {})[category]) || 0;
    if (!limit) return '';
    const pct = percent(spentInMonth(fin, category, today), limit);
    const step = [...ALERT_STEPS].reverse().find((s) => pct >= s);
    if (!step) return '';
    if (!fin.budgetAlerts || typeof fin.budgetAlerts !== 'object') fin.budgetAlerts = {};
    const key = `${monthOf(today)}:${category}`;
    if ((fin.budgetAlerts[key] || 0) >= step) return '';
    fin.budgetAlerts[key] = step;
    // Solo quedan los avisos de este mes: los viejos ya no sirven y así no crece para siempre.
    for (const k of Object.keys(fin.budgetAlerts)) if (k.slice(0, 7) !== monthOf(today)) delete fin.budgetAlerts[k];
    const show = money || ((n) => formatMoney(n, fin));
    const left = Math.max(0, limit - spentInMonth(fin, category, today));
    const line = lineFor(fin, category, limit, today, money);
    if (step >= 100) {
        return `🦁 Ya usaste tu presupuesto de *${category}* de este mes.\n${line}\n` +
            'No pasa nada: podés ajustarlo (_presupuesto ' + category.toLowerCase() + ' …_) o ver en qué se fue con _resumen_.';
    }
    return `🦁 Vas en el ${pct} % de tu presupuesto de *${category}* este mes.\n${line}` +
        (fin.privateMode ? '' : `\nTe quedan ${show(left)} para lo que falta del mes.`);
}

module.exports = {
    parseCommand, spentInMonth, percent, bar, setBudget, removeBudget, budgetEntries, lineFor, formatList,
    setReply, helpReply, unknownCategoryReply, alertAfterExpense, ALERT_STEPS,
};
