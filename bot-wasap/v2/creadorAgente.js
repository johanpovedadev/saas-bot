'use strict';

/**
 * @fileoverview CREADOR DE AGENTES EN UN MENSAJE (Lion IA, 26 dic 2026).
 *
 * Pedido de Johan (26 dic 2026), después de ver la historia de Dapta: "quiero generar esto para Lion IA, más fácil que lo
 * fácil". La idea que hizo crecer a Dapta es que crear un agente sea lo más fácil posible: "uno solo pone un prompt
 * (...) y listo, sale".
 *
 * EN FÁCIL: el dueño de un negocio de citas (barbería, consultorio, estudio, uñas...) cuenta su negocio con sus palabras,
 * en un solo mensaje: qué hace, cuánto cobra, a qué horas atiende. Lion lo lee y arma solo la FICHA del agente de citas
 * (config/fichas/<negocio>.json) y la configuración del negocio (config/businesses/<negocio>.json). También dice qué le
 * falta preguntar. No hay que llenar ningún formulario.
 *
 * La IA solo ARMA la ficha; el programa la revisa antes de guardarla (la IA propone, el programa firma):
 *   - Un precio que no está escrito en el mensaje del dueño se borra (queda "lo confirma el negocio").
 *   - Una franja de horario mal escrita (hora que no existe, cierra antes de abrir) se descarta.
 *   - La ficha pasa por la misma revisión que usa el bot al arrancar (businessCard.validate).
 *   - Nunca se escriben celulares: los números de avisos van en el .private.json del servidor.
 *
 * TÉRMINOS: "extracción de datos" (data extraction) = sacar campos ordenados de un texto libre; "salida estructurada"
 * (structured output) = pedirle a la IA JSON con un esquema fijo; "grounding" = todo dato sale del texto del dueño;
 * "onboarding" = el proceso de dar de alta a un cliente nuevo.
 */

const fs = require('fs');
const path = require('path');
const businessCard = require('./businessCard');

const MODEL = process.env.CREADOR_AGENTE_MODEL || process.env.CITAS_AGENT_MODEL || 'models/gemini-3.1-flash-lite';
const TIMEOUT_MS = 30000;
const MAX_OUTPUT_TOKENS = 2500;
const MIN_TEXT_CHARS = 20;

const DEFAULT_DURATION_MIN = 30;
const MIN_DURATION_MIN = 5;
const MAX_DURATION_MIN = 480;
const DEFAULT_STEP_MIN = 30;
const DEFAULT_DAYS_AHEAD = 14;
const DEFAULT_CUTOFF_HOURS = 4;
const DEFAULT_PROFESSIONAL_ID = 'general';
const DEFAULT_TONE = 'amable, cercano y claro; de usted si el cliente habla de usted, de tú si habla de tú';
const DEFAULT_PRIVACY = 'Para agendar guardamos su nombre y su número solo para gestionar su cita y recordársela (Ley 1581 de 2012). Puede pedir que los borremos cuando quiera.';
const THOUSAND = 1000;

const DAY_KEYS = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'];
const KEY_RE = /^[a-z0-9][a-z0-9_-]{1,40}$/;
const HOUR_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;
// Un celular colombiano (3xx xxx xxxx, con o sin 57) no debe quedar en lo que se guarda: el repo es público.
const PHONE_RE = /(?:\+?57[\s-]?)?3\d{2}[\s-]?\d{3}[\s-]?\d{4}/g;

const SYSTEM_PROMPT = `Eres el asistente que da de alta negocios de citas en Lion IA. El dueño describe su negocio en un
mensaje. Devuelve SOLO un JSON con esta forma (sin texto extra):
{
  "negocio": "nombre del negocio",
  "tipo": "qué hace, en una frase",
  "ciudad": "ciudad o null",
  "direccion": "dirección o null",
  "horario": "el horario en palabras, como lo diría el negocio",
  "horario_por_dia": { "lunes": [["08:00","12:00"],["14:00","18:00"]], "sabado": [["09:00","13:00"]] },
  "tono": "cómo habla el negocio o null",
  "profesionales": [ { "nombre": "nombre", "servicios": ["nombre del servicio"] } ],
  "servicios": [ { "nombre": "servicio", "precio": 25000, "duracion_min": 45, "categoria": "grupo o null", "nota": "aclaración o null" } ],
  "pagos": ["efectivo", "nequi"],
  "preguntas_frecuentes": [ { "pregunta": "...", "respuesta": "..." } ],
  "reglas": ["regla que el dueño pidió"]
}
Reglas:
1. Usa SOLO lo que dice el mensaje. Nunca inventes precios, horarios, direcciones ni servicios.
2. Si un servicio no tiene precio en el mensaje, "precio": null. Si no dice cuánto dura, "duracion_min": null.
3. Precios en pesos colombianos como número entero ("25 mil" o "$25.000" = 25000).
4. Horas en formato 24 horas "HH:MM". Días sin tilde: lunes, martes, miercoles, jueves, viernes, sabado, domingo. Un día
   que no atiende no va en "horario_por_dia".
5. Si no menciona profesionales, deja "profesionales": [].
6. Nunca copies números de celular ni correos.`;

// --- IA ------------------------------------------------------------------------------------------------------------------

async function callModel(systemInstruction, userContent) {
    const key = process.env.GEMINI_API_KEY;
    if (!key || key.length < 20) throw new Error('sin GEMINI_API_KEY');
    const geminiGuard = require('../services/geminiGuard');
    if (geminiGuard.isBlocked()) throw new Error('IA bloqueada por el guardián de cuota');
    const { GoogleGenerativeAI } = require('@google/generative-ai');
    const model = new GoogleGenerativeAI(key).getGenerativeModel({
        model: MODEL,
        systemInstruction,
        generationConfig: { temperature: 0, maxOutputTokens: MAX_OUTPUT_TOKENS, responseMimeType: 'application/json' }
    });
    let timer = null;
    try {
        geminiGuard.noteCall();
        const res = await Promise.race([
            model.generateContent(userContent),
            new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('Timeout')), TIMEOUT_MS); })
        ]);
        return String(res.response.text() || '');
    } catch (e) {
        geminiGuard.noteError(e);
        throw e;
    } finally {
        clearTimeout(timer);
    }
}

/** Saca el objeto JSON de la respuesta de la IA, aunque venga envuelto en ```json ... ``` o con texto alrededor. */
function parseJson(raw) {
    const text = String(raw || '');
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try { return JSON.parse(text.slice(start, end + 1)); } catch (_) { return null; }
}

// --- Revisión (el programa firma) ------------------------------------------------------------------------------------------

const clean = (s) => String(s === undefined || s === null ? '' : s).replace(PHONE_RE, '').replace(/\s+/g, ' ').trim();
const norm = (s) => clean(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function slug(s) {
    return norm(s).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
}

/**
 * Todas las cifras de dinero que el dueño escribió: "$25.000", "25000", "25 mil", "25k", "1.200.000". Se usan para
 * comprobar que un precio de la ficha salió del mensaje y no de la imaginación de la IA.
 */
function amountsIn(text) {
    const found = new Set();
    const t = String(text || '').toLowerCase();
    for (const m of t.matchAll(/(\d{1,3}(?:[.,\s]\d{3})+|\d+)(?:\s*(mil|k)\b)?/g)) {
        const digits = Number(m[1].replace(/[.,\s]/g, ''));
        if (!Number.isFinite(digits)) continue;
        found.add(m[2] ? digits * THOUSAND : digits);
    }
    return found;
}

function groundedPrice(price, amounts) {
    if (price === null || price === undefined || price === '') return { precio: null, inventado: false };
    const n = Math.round(Number(String(price).replace(/[^\d.-]/g, '')));
    if (!Number.isFinite(n) || n < 0) return { precio: null, inventado: false };
    return amounts.has(n) ? { precio: n, inventado: false } : { precio: null, inventado: true };
}

function normHour(h) {
    const m = HOUR_RE.exec(String(h || '').trim());
    return m ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
}

/** Deja solo días válidos y franjas reales: "HH:MM" que existen y que abren antes de cerrar. */
function cleanWeek(raw) {
    const week = {};
    let dropped = 0;
    const src = raw && typeof raw === 'object' ? raw : {};
    for (const [day, ranges] of Object.entries(src)) {
        const key = norm(day);
        if (!DAY_KEYS.includes(key) || !Array.isArray(ranges)) { dropped++; continue; }
        const ok = [];
        for (const r of ranges) {
            const open = normHour(Array.isArray(r) ? r[0] : r && r.open);
            const close = normHour(Array.isArray(r) ? r[1] : r && r.close);
            if (open && close && open < close) ok.push([open, close]); else dropped++;
        }
        if (ok.length) week[key] = ok;
    }
    return { week, dropped };
}

function cleanDuration(value) {
    const n = Math.round(Number(value));
    return (Number.isFinite(n) && n >= MIN_DURATION_MIN && n <= MAX_DURATION_MIN) ? n : null;
}

function cleanList(list) {
    return (Array.isArray(list) ? list : []).map(clean).filter(Boolean);
}

/** Profesionales con id único y la lista de servicios de cada uno (normalizada para buscar). */
function cleanProfessionals(list) {
    const used = new Set();
    return (Array.isArray(list) ? list : [])
        .map((p) => ({ nombre: clean(p && p.nombre), servicios: cleanList(p && p.servicios).map(norm) }))
        .filter((p) => p.nombre)
        .map((p) => {
            const base = slug(p.nombre) || DEFAULT_PROFESSIONAL_ID;
            let id = base;
            for (let i = 2; used.has(id); i++) id = `${base}-${i}`;
            used.add(id);
            return { id, nombre: p.nombre, servicios: p.servicios };
        });
}

function professionalFor(serviceName, professionals) {
    const name = norm(serviceName);
    const match = professionals.find((p) => p.servicios.some((s) => s && (s === name || name.includes(s) || s.includes(name))));
    return (match || professionals[0]).id;
}

/**
 * Convierte lo que propuso la IA en una ficha de citas revisada.
 * @returns {{ ficha: object, avisos: string[] }}
 */
function buildCard(proposal, sourceText) {
    const p = proposal || {};
    const avisos = [];
    const amounts = amountsIn(sourceText);

    let professionals = cleanProfessionals(p.profesionales);
    const negocio = clean(p.negocio);
    if (!professionals.length) professionals = [{ id: DEFAULT_PROFESSIONAL_ID, nombre: negocio || 'el negocio', servicios: [] }];

    const productos = [];
    for (const s of (Array.isArray(p.servicios) ? p.servicios : [])) {
        const nombre = clean(s && s.nombre);
        if (!nombre) continue;
        const { precio, inventado } = groundedPrice(s.precio, amounts);
        if (inventado) avisos.push(`Quité el precio de "${nombre}": no estaba en el mensaje del negocio.`);
        const duracion = cleanDuration(s.duracion_min);
        if (!duracion) avisos.push(`"${nombre}" quedó de ${DEFAULT_DURATION_MIN} minutos porque el mensaje no dice cuánto dura.`);
        const nota = clean(s.nota) || (precio === null ? 'el valor lo confirma el negocio' : '');
        productos.push({
            nombre,
            precio,
            categoria: clean(s.categoria) || 'Servicios',
            duracion_min: duracion || DEFAULT_DURATION_MIN,
            profesional: professionalFor(nombre, professionals),
            ...(nota ? { nota } : {})
        });
    }

    const { week, dropped } = cleanWeek(p.horario_por_dia);
    if (dropped) avisos.push(`Descarté ${dropped} franja(s) de horario que no se entendían bien.`);

    const ficha = {
        _nota: `Ficha creada con el creador de agentes en un mensaje (${new Date().toISOString().slice(0, 10)}). Revísala antes de prender el bot.`,
        negocio,
        tipo: clean(p.tipo),
        ...(clean(p.ciudad) ? { ciudad: clean(p.ciudad) } : {}),
        ...(clean(p.direccion) ? { direccion: clean(p.direccion) } : {}),
        horario: clean(p.horario),
        tono: clean(p.tono) || DEFAULT_TONE,
        domicilios: { aplica: false },
        encargos: { aplica: false },
        titulo_productos: 'SERVICIOS',
        productos,
        citas: {
            profesionales: professionals.map(({ id, nombre }) => ({ id, nombre })),
            ...(productos[0] ? { servicio_por_defecto: productos[0].nombre } : {}),
            horario_por_dia: week,
            intervalo_min: DEFAULT_STEP_MIN,
            dias_adelante: DEFAULT_DAYS_AHEAD,
            atiende_festivos: false,
            horas_minimas_para_cambiar: DEFAULT_CUTOFF_HOURS,
            datos_personales: DEFAULT_PRIVACY
        },
        preguntas_frecuentes: (Array.isArray(p.preguntas_frecuentes) ? p.preguntas_frecuentes : [])
            .map((q) => ({ pregunta: clean(q && q.pregunta), respuesta: clean(q && q.respuesta) }))
            .filter((q) => q.pregunta && q.respuesta),
        pagos: cleanList(p.pagos),
        reglas: cleanList(p.reglas)
    };
    return { ficha, avisos };
}

/** Lo que el negocio todavía tiene que contar para que el agente atienda completo. */
function missingInfo(ficha) {
    const faltan = [];
    if (!ficha.negocio) faltan.push('El nombre del negocio.');
    if (!ficha.productos.length) faltan.push('Qué servicios hace (al menos uno).');
    const sinPrecio = ficha.productos.filter((s) => s.precio === null).map((s) => s.nombre);
    if (sinPrecio.length) faltan.push(`El precio de: ${sinPrecio.join(', ')} (o confirmar que lo da en persona).`);
    if (!Object.keys(ficha.citas.horario_por_dia).length) faltan.push('Qué días y a qué horas atiende.');
    if (!ficha.direccion) faltan.push('La dirección y cómo llegar.');
    if (!ficha.pagos.length) faltan.push('Los medios de pago.');
    faltan.push('El WhatsApp que recibe los avisos de citas (va en el archivo privado del servidor, nunca en el repo).');
    return faltan;
}

/** Configuración del negocio para config/businesses/<clave>.json, sin celulares (van en el .private.json). */
function buildBusinessConfig(ficha, key) {
    return {
        _nota: `Agente de citas creado con el creador en un mensaje. Ficha: config/fichas/${key}.json. Los números de la dueña y de avisos van en config/businesses/${key}.private.json, solo en el servidor. .env.${key}: BUSINESS_KEY=${key}, CITAS_AI_AGENT=1.`,
        business_name: ficha.negocio,
        business_type: 'CITAS',
        flow_module: 'citas.flow.js',
        catalog_source: 'web',
        business_admin_jids: [],
        system_admin_jids: [],
        orders_admin_jids: [],
        city: ficha.ciudad || 'Bogota',
        timezone: 'America/Bogota',
        currency: 'COP'
    };
}

// --- Puerta de entrada ---------------------------------------------------------------------------------------------------

/**
 * Del mensaje del dueño a la ficha lista.
 * @param {{ texto: string, clave: string, model?: (system: string, content: string) => Promise<string> }} opts
 *   model se cambia en las pruebas por una IA simulada (nunca gastan tokens).
 * @returns {Promise<{ ok: boolean, error?: string, ficha?: object, negocio?: object, faltan?: string[], avisos?: string[] }>}
 */
async function crearDesdeMensaje({ texto, clave, model = callModel }) {
    const key = String(clave || '').trim();
    if (!KEY_RE.test(key)) return { ok: false, error: 'La clave del negocio va en minúsculas, sin espacios ni tildes (ej. barberia-juan).' };
    if (clean(texto).length < MIN_TEXT_CHARS) return { ok: false, error: 'Cuéntame un poco más del negocio: qué hace, cuánto cobra y a qué horas atiende.' };

    let raw;
    try {
        raw = await model(SYSTEM_PROMPT, `Mensaje del dueño:\n"""${String(texto)}"""`);
    } catch (e) {
        return { ok: false, error: `No pude leer el mensaje con la IA (${e.message}). No se guardó nada.` };
    }
    const proposal = parseJson(raw);
    if (!proposal) return { ok: false, error: 'La IA no devolvió una ficha que se pueda leer. No se guardó nada; prueba otra vez.' };

    const { ficha, avisos } = buildCard(proposal, texto);
    const problems = businessCard.validate(ficha);
    const faltan = missingInfo(ficha);
    if (problems.length) return { ok: false, error: `A la ficha le falta lo mínimo: ${problems.join('; ')}.`, ficha, faltan, avisos };
    return { ok: true, ficha, negocio: buildBusinessConfig(ficha, key), faltan, avisos };
}

/**
 * Guarda la ficha y la configuración. No pisa un negocio que ya existe, salvo con reemplazar=true.
 * @returns {{ ok: boolean, error?: string, archivos?: string[] }}
 */
function guardar({ clave, ficha, negocio, configDir = path.join(__dirname, '..', 'config'), reemplazar = false }) {
    const fichaPath = path.join(configDir, 'fichas', `${clave}.json`);
    const negocioPath = path.join(configDir, 'businesses', `${clave}.json`);
    const existing = [fichaPath, negocioPath].filter((f) => fs.existsSync(f));
    if (existing.length && !reemplazar) {
        return { ok: false, error: `Ya existe un negocio con la clave "${clave}". Usa otra clave o --reemplazar.` };
    }
    for (const [file, data] of [[fichaPath, ficha], [negocioPath, negocio]]) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
    }
    return { ok: true, archivos: [fichaPath, negocioPath] };
}

module.exports = { crearDesdeMensaje, guardar, buildCard, missingInfo, amountsIn, parseJson, cleanWeek, SYSTEM_PROMPT };
