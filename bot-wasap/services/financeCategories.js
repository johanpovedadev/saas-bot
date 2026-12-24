'use strict';

/**
 * Las categorías de Leo y cómo se decide la de cada movimiento (idea tomada de Kebo, Johan 23 dic 2026).
 *
 * En fácil: la IA tiene que escoger la categoría de una lista cerrada, como en un formulario con opciones. Si
 * escribe una que no está ("Alimentación", "comidas"), se traduce a la de la lista; si no se puede, Leo usa sus
 * palabras clave de siempre. Y lo que el usuario ya le enseñó a Leo ("ese comercio es Comida") gana sobre todo.
 *
 * Técnico: lista canónica + normalización (sin tildes, minúsculas) + sinónimos → `canonical()`. `resolve()` aplica
 * el orden: regla aprendida > categoría de la IA válida > palabras clave. Funciones puras, sin dependencias.
 * Kebo (kebo-ai/kebo, Apache 2.0) hace lo mismo en apps/api/src/services/categorize.service.ts: le pasa a la IA la
 * lista de categorías y valida que la respuesta sea una de ellas. Aquí no se copió código, solo la idea.
 */

const EXPENSE_CATEGORIES = ['Comida', 'Transporte', 'Vivienda', 'Servicios', 'Salud', 'Educacion', 'Entretenimiento', 'Ropa', 'Ahorro', 'Otros'];
const INCOME_CATEGORIES = ['Salario', 'Freelance', 'Ventas', 'Inversion', 'Otros'];

// Cómo la puede escribir la IA (o la persona) → la de la lista. Claves ya normalizadas (sin tildes, minúsculas).
const EXPENSE_SYNONYMS = {
    alimentacion: 'Comida', alimentos: 'Comida', comidas: 'Comida', mercado: 'Comida', restaurante: 'Comida',
    restaurantes: 'Comida', supermercado: 'Comida', domicilios: 'Comida', bebidas: 'Comida',
    movilidad: 'Transporte', transportes: 'Transporte', gasolina: 'Transporte', taxi: 'Transporte',
    hogar: 'Vivienda', casa: 'Vivienda', arriendo: 'Vivienda', 'servicios publicos': 'Vivienda', vivienda: 'Vivienda',
    reparaciones: 'Servicios', mantenimiento: 'Servicios',
    medicina: 'Salud', medicamentos: 'Salud', farmacia: 'Salud', drogueria: 'Salud',
    estudio: 'Educacion', estudios: 'Educacion', cursos: 'Educacion',
    ocio: 'Entretenimiento', diversion: 'Entretenimiento', suscripciones: 'Entretenimiento', entretencion: 'Entretenimiento',
    vestuario: 'Ropa', calzado: 'Ropa', zapatos: 'Ropa',
    ahorros: 'Ahorro', inversion: 'Ahorro', inversiones: 'Ahorro',
    otro: 'Otros', varios: 'Otros', general: 'Otros',
};
const INCOME_SYNONYMS = {
    sueldo: 'Salario', nomina: 'Salario', salarios: 'Salario', quincena: 'Salario',
    independiente: 'Freelance', honorarios: 'Freelance', trabajo: 'Freelance', contrato: 'Freelance',
    venta: 'Ventas', comisiones: 'Ventas', comision: 'Ventas', propinas: 'Ventas',
    inversiones: 'Inversion', intereses: 'Inversion', rendimientos: 'Inversion', dividendos: 'Inversion',
    otro: 'Otros', varios: 'Otros', ingreso: 'Otros', ingresos: 'Otros',
};

function normalize(text) {
    return String(text || '')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z ]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function listFor(type) {
    return type === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
}

/** "comida", "Alimentación", "EDUCACIÓN" → la categoría de la lista; algo que no se reconoce → null. */
function canonical(name, type = 'expense') {
    const n = normalize(name);
    if (!n) return null;
    const list = listFor(type);
    const exact = list.find((c) => normalize(c) === n);
    if (exact) return exact;
    const synonyms = type === 'income' ? INCOME_SYNONYMS : EXPENSE_SYNONYMS;
    if (synonyms[n]) return synonyms[n];
    // "comida rapida", "gastos de transporte": una palabra de la frase que sea categoría o sinónimo.
    // "Otros" solo si ninguna otra palabra dice algo más concreto ("gastos varios del hogar" → Vivienda).
    const hits = n.split(' ').map((word) => list.find((c) => normalize(c) === word) || synonyms[word]).filter(Boolean);
    return hits.find((c) => c !== 'Otros') || hits[0] || null;
}

/**
 * La categoría final de un movimiento, en este orden:
 *  1. lo que el usuario le enseñó a Leo para ese comercio (`learned`),
 *  2. lo que eligió la IA, si es de la lista (o se traduce a ella),
 *  3. las palabras clave de siempre (`keyword`, la calcula quien llama).
 */
function resolve({ ai, learned, keyword, type = 'expense' } = {}) {
    // Lo aprendido se respeta aunque no sea de la lista (Leo también aprende "Envíos" de las reseñas).
    const taught = String(learned || '').trim();
    if (taught) return canonical(taught, type) || taught;
    return canonical(ai, type) || canonical(keyword, type) || 'Otros';
}

module.exports = { EXPENSE_CATEGORIES, INCOME_CATEGORIES, canonical, resolve, normalize, listFor };
