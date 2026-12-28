'use strict';
/**
 * Categorías de una lista cerrada (idea de Kebo, Johan 23 dic 2026).
 *  - "Alimentación", "comidas", "EDUCACIÓN" pasan a la categoría de la lista; algo raro no inventa categoría.
 *  - Orden: lo que el usuario le enseñó a Leo > la categoría de la IA si es de la lista > palabras clave.
 *  - Con la IA simulada: una categoría inventada por la IA cae a las palabras clave, y una corrección queda con el
 *    nombre de la lista. IA simulada: nunca sale a la red. Uso: node test_finance_categorias.js
 */
const assert = require('assert');

process.env.NODE_ENV = 'test';
process.env.BUSINESS_KEY = 'finance';
const categories = require('./services/financeCategories');

// --- 1. canonical(): sin dependencias ---
assert.strictEqual(categories.canonical('Comida'), 'Comida');
assert.strictEqual(categories.canonical('alimentación'), 'Comida');
assert.strictEqual(categories.canonical('EDUCACIÓN'), 'Educacion');
assert.strictEqual(categories.canonical('comida rápida'), 'Comida');
assert.strictEqual(categories.canonical('gastos de transporte'), 'Transporte');
assert.strictEqual(categories.canonical('Mercado'), 'Comida');
assert.strictEqual(categories.canonical('servicios públicos'), 'Vivienda', 'los servicios públicos van con la vivienda, como las palabras clave');
assert.strictEqual(categories.canonical('Servicios'), 'Servicios');
assert.strictEqual(categories.canonical('criptomonedas'), null, 'no inventa');
assert.strictEqual(categories.canonical(''), null);
assert.strictEqual(categories.canonical('sueldo', 'income'), 'Salario');
assert.strictEqual(categories.canonical('Comida', 'income'), null, 'comida no es una categoría de ingreso');
console.log('OK: canonical() lleva cada nombre a la lista y no inventa categorías');

// --- 2. resolve(): el orden ---
assert.strictEqual(categories.resolve({ ai: 'Transporte', keyword: 'Comida' }), 'Transporte', 'la IA válida gana sobre las palabras clave');
assert.strictEqual(categories.resolve({ ai: 'Gastos varios del hogar', keyword: 'Vivienda' }), 'Vivienda', 'hogar → Vivienda');
assert.strictEqual(categories.resolve({ ai: 'Cripto', keyword: 'Comida' }), 'Comida', 'IA inventada → palabras clave');
assert.strictEqual(categories.resolve({ ai: '', keyword: '' }), 'Otros');
assert.strictEqual(categories.resolve({ ai: 'Transporte', learned: 'Comida', keyword: 'Otros' }), 'Comida', 'lo que el usuario enseñó gana');
assert.strictEqual(categories.resolve({ ai: 'Otros', learned: 'Envíos' }), 'Envíos', 'lo aprendido se respeta aunque no sea de la lista');
console.log('OK: resolve() = lo aprendido > la IA si es de la lista > palabras clave');

// --- 3. Con las herramientas de la IA (simulada) ---
const tools = require('./services/financeAiTools');
const fin = { transactions: [], learnedRules: {} };
const gasto = (args, text) => tools.toIntent([{ name: 'registrar_gasto', args }], text, fin, {});

let r = gasto({ monto: 15000, descripcion: 'almuerzo', categoria: 'Alimentación' }, 'almuerzo 15000');
assert.strictEqual(r.category, 'Comida');
r = gasto({ monto: 15000, descripcion: 'almuerzo', categoria: 'Cosas ricas' }, 'almuerzo 15000');
assert.strictEqual(r.category, 'Comida', 'categoría inventada → palabras clave (almuerzo = Comida)');
r = gasto({ monto: 8000, descripcion: 'taxi' }, 'taxi 8000');
assert.strictEqual(r.category, 'Transporte', 'sin categoría → palabras clave');
fin.learnedRules['comercio:dollarcity'] = { description: 'Dollarcity', category: 'Comida', updatedAt: 1 };
r = gasto({ monto: 12000, descripcion: 'Dollarcity', categoria: 'Otros' }, 'Dollarcity 12000');
assert.strictEqual(r.category, 'Comida', 'lo que el usuario enseñó para ese comercio gana sobre la IA');
const varios = tools.toIntent([{ name: 'varios_gastos', args: { movimientos: [
    { tipo: 'gasto', monto: 14000, descripcion: 'almuerzo', categoria: 'comidas' },
    { tipo: 'ingreso', monto: 50000, descripcion: 'me pagaron', categoria: 'nómina' },
] } }], 'almuerzo 14000, me pagaron 50000', fin, {});
assert.strictEqual(varios.category, 'Comida');
assert.strictEqual(varios.additional_transactions[0].category, 'Salario');
const corr = tools.toIntent([{ name: 'corregir_ultimo', args: { campo: 'categoria', valor: 'alimentación' } }], 'eso fue alimentación', fin, {});
assert.strictEqual(corr.value, 'Comida', 'la corrección queda con el nombre de la lista');
const decl = tools.TOOL_DECLARATIONS.find((d) => d.name === 'registrar_gasto');
assert.deepStrictEqual(decl.parameters.properties.categoria.enum, categories.EXPENSE_CATEGORIES, 'la IA escoge de la lista');
console.log('OK: con la IA simulada, la categoría siempre sale de la lista (o de lo aprendido)');
