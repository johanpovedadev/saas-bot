'use strict';

/**
 * @fileoverview Lo que Lion Platform ve y cambia de la configuración del bot (29 nov 2026). Lo usa lion-status-server.js
 * en /settings/business y /settings/catalog.
 *
 * EN FÁCIL: es la "ventanilla" entre el panel y el cuaderno de configuración (settingsStore.js). Al LEER arma la foto
 * completa de cómo está el bot AHORA (lo del panel si existe y, si no, lo del archivo de siempre). Al GUARDAR revisa
 * que lo que llega tenga sentido (números de teléfono de verdad, precios que sean números, textos no gigantes) antes
 * de anotarlo; si algo está mal, no se guarda nada y se dice qué.
 *
 * TÉRMINOS: "validación de entrada" (input validation) = nunca confiar en lo que llega por la red; "fachada" (facade)
 * = una puerta sencilla delante de varias piezas (settingsStore, ficha, avisos, registro de agentes).
 */

const envConfig = require('../config/env.loader');
const settingsStore = require('./settingsStore');
const notificationService = require('./notificationService');
const card = require('../v2/businessCard');
const agentRegistry = require('../handlers/agent/agentRegistry');

const ROLES = ['business', 'orders', 'safetyNet'];
const MAX_PER_ROLE = 5;
const MAX_PRODUCTS = 300;

const digitsOf = (jid) => String(jid || '').split('@')[0].replace(/\D/g, '');
const text = (v, max) => String(v === undefined || v === null ? '' : v).trim().slice(0, max);

/** La ficha con lo del panel, o null si el negocio no tiene (o si está incompleta: no tumbar la lectura). */
function safeCard(businessKey) {
    try { return card.load(businessKey); } catch (_) { return null; }
}

/** Foto completa de la configuración actual del negocio, lista para mostrar en el panel. */
function read(businessKey = process.env.BUSINESS_KEY) {
    const saved = settingsStore.get(businessKey) || {};
    const c = safeCard(businessKey);
    const source = card.catalogSource(businessKey);
    const biz = envConfig.business || {};
    const fromPanelAi = settingsStore.aiEnabled(businessKey);
    const agent = agentRegistry.AGENTS[businessKey] ? 'propio' : 'recepcionista';
    return {
        businessKey,
        numbers: {
            business: notificationService.getBusinessAdminJids().map(digitsOf),
            orders: notificationService.getOrdersAdminJids().map(digitsOf),
            safetyNet: notificationService.getSafetyNetAdminJids().map(digitsOf)
        },
        numbersFromPanel: !!saved.numbers,
        business: {
            nombre: (c && c.negocio) || biz.name || '',
            direccion: (c && c.direccion) || '',
            barrio: (c && c.barrio) || '',
            ciudad: (c && c.ciudad) || biz.city || '',
            horario: (c && c.horario) || '',
            pagos: (c && c.pagos) || [],
            domicilio_costo: c && c.domicilios && c.domicilios.costo !== undefined ? c.domicilios.costo : null,
            reglas: (c && c.reglas) || []
        },
        hasCard: !!c,
        ai: { enabled: agentRegistry.active() !== null, fromPanel: fromPanelAi !== null, agent },
        catalog: {
            source,
            editable: source === 'web',
            products: source === 'web' ? ((c && c.productos) || saved.products || []) : []
        },
        updatedAt: saved.updatedAt || null,
        updatedBy: saved.updatedBy || null
    };
}

/** Revisa los números de un rol: solo dígitos, de 10 a 15 (con indicativo de país), máximo 5. */
function cleanNumbers(raw) {
    if (!raw || typeof raw !== 'object') return { error: 'numbers_must_be_object' };
    const out = {};
    for (const role of ROLES) {
        if (raw[role] === undefined) continue;
        if (!Array.isArray(raw[role])) return { error: `numbers_${role}_must_be_list` };
        if (raw[role].length > MAX_PER_ROLE) return { error: `numbers_${role}_too_many` };
        const list = [];
        for (const n of raw[role]) {
            let d = String(n || '').replace(/\D/g, '');
            if (d.length === 10 && d.startsWith('3')) d = `57${d}`;  // celular colombiano sin indicativo: se le pone el 57
            if (d.length < 10 || d.length > 15) return { error: 'invalid_phone', detail: String(n).slice(0, 30) };
            if (!list.includes(d)) list.push(d);
        }
        out[role] = list;
    }
    return { value: out };
}

function cleanBusiness(raw) {
    if (!raw || typeof raw !== 'object') return { error: 'business_must_be_object' };
    const out = {
        nombre: text(raw.nombre, 80),
        direccion: text(raw.direccion, 120),
        barrio: text(raw.barrio, 60),
        ciudad: text(raw.ciudad, 60),
        horario: text(raw.horario, 200)
    };
    if (raw.pagos !== undefined) {
        if (!Array.isArray(raw.pagos) || raw.pagos.length > 10) return { error: 'invalid_pagos' };
        out.pagos = raw.pagos.map((p) => text(p, 40)).filter(Boolean);
    }
    if (raw.domicilio_costo !== undefined && raw.domicilio_costo !== null && raw.domicilio_costo !== '') {
        const v = Number(raw.domicilio_costo);
        if (!Number.isFinite(v) || v < 0 || v > 1e6) return { error: 'invalid_domicilio_costo' };
        out.domicilio_costo = Math.round(v);
    } else {
        out.domicilio_costo = null;
    }
    if (raw.reglas !== undefined) {
        if (!Array.isArray(raw.reglas) || raw.reglas.length > 20) return { error: 'invalid_reglas' };
        out.reglas = raw.reglas.map((r) => text(r, 200)).filter(Boolean);
    }
    return { value: out };
}

/** Revisa y prepara lo que llega a POST /settings/business. Devuelve { patch } o { error }. */
function validateBusiness(body = {}) {
    const patch = {};
    if (body.numbers !== undefined) {
        const r = cleanNumbers(body.numbers);
        if (r.error) return r;
        patch.numbers = r.value;
    }
    if (body.business !== undefined) {
        const r = cleanBusiness(body.business);
        if (r.error) return r;
        patch.business = r.value;
    }
    if (body.ai !== undefined) {
        if (!body.ai || typeof body.ai.enabled !== 'boolean') return { error: 'invalid_ai' };
        patch.ai = { enabled: body.ai.enabled };
    }
    if (!Object.keys(patch).length) return { error: 'nothing_to_update' };
    return { patch };
}

/** Revisa la lista de productos que llega a POST /settings/catalog. Devuelve { products } o { error }. */
function validateCatalog(body = {}) {
    const list = body.products;
    if (!Array.isArray(list)) return { error: 'products_must_be_list' };
    if (list.length > MAX_PRODUCTS) return { error: 'too_many_products' };
    const products = [];
    for (const p of list) {
        const nombre = text(p && p.nombre, 80);
        if (!nombre) return { error: 'product_without_name' };
        let precio = null;
        if (p.precio !== undefined && p.precio !== null && p.precio !== '') {
            precio = Number(p.precio);
            if (!Number.isFinite(precio) || precio < 0 || precio > 1e8) return { error: 'invalid_price', detail: nombre };
            precio = Math.round(precio);
        }
        const item = { nombre, precio };
        const categoria = text(p.categoria, 40);
        const nota = text(p.nota, 120);
        if (categoria) item.categoria = categoria;
        if (nota) item.nota = nota;
        if (p.disponible === false) item.disponible = false;
        products.push(item);
    }
    return { products };
}

module.exports = { read, validateBusiness, validateCatalog, MAX_PER_ROLE, MAX_PRODUCTS };
