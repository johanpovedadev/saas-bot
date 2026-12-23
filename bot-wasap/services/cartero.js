'use strict';

/**
 * EL CARTERO DE AVISOS (Johan, 21 dic 2026: "Sí, arranca cartero de avisos en Telegram").
 *
 * En fácil: antes, unos 15 agentes le escribían a Johan directo por Telegram, cada uno cuando quería, y a veces el
 * mismo aviso llegaba dos veces. Ahora todos le dejan la carta al cartero, y el cartero decide:
 *   - URGENTE  (un cliente esperando, algo que pide tu sí hoy): sale ya. De noche (22:00 a 6:00) espera a la mañana.
 *   - CRÍTICO  (un bot caído, el servidor sin disco): sale ya, también de noche.
 *   - RESUMEN  (informes, planes, métricas, "todo bien"): se junta y sale en el resumen de las 6:15 a. m. o de las
 *              6:30 p. m., agrupado por agente, en UN mensaje.
 *   - REPETIDO (el mismo aviso del mismo agente en las últimas 6 h): no sale. El resumen dice cuántos se botaron.
 * Lo que queda pendiente se guarda en disco: si el cartero se reinicia, no se pierde nada.
 *
 * Técnico: pasarela de notificaciones (notification gateway) con prioridades, deduplicación por clave con ventana de
 * tiempo, horas de silencio y resúmenes agrupados (digest). Para recordarlo: "un dueño, un cartero, un tablero":
 * este es el cartero.
 *
 * Espacio para más: cualquier agente nuevo (por ejemplo el resumen diario de los grupos de tecnología del 313) solo
 * manda `{ agente: 'grupos-313', prioridad: 'resumen', texto }` y sale en su propia sección del resumen.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PRIORIDADES = ['critico', 'urgente', 'resumen'];
const VENTANA_REPETIDO_MS = 6 * 60 * 60 * 1000;
const MAX_TEXTO = 3500;
const MAX_TELEGRAM = 4000;

// Nombres que Johan entiende para los agentes que ya existen. Un agente que no está aquí sale con su propio nombre.
const NOMBRES = {
    'escucha-313': 'Escucha del 313',
    'escucha-bri': 'Escucha de Bri',
    'auto-actualizar': 'Servidor (actualizaciones)',
    vigia: 'Vigía de Jarvis',
    'vigia-servidor': 'Vigía del servidor',
    'parte-del-dia': 'Parte del día de Jarvis',
    'dos-jarvis': 'Jarvis',
    seguimientos: 'Planeador de ventas',
    'ventas-313': 'Vendedor del 313',
    'informe-ventas': 'Informe de ventas',
    'informe-marketing': 'Informe de marketing',
    analista: 'Analista semanal',
    inbox: 'Mensajes de redes',
    oficina: 'Oficina de contenido',
    salon: 'Salón de pruebas',
    referentes: 'Espía de referentes',
    'blog-reporte': 'Reportero del blog',
    'blog-agente': 'Escritor del blog',
    'grupos-313': 'Grupos de tecnología del 313',
    // Los nombres que salen de las tareas de AGentVents en PM2 (agentvents-<nombre>).
    ventas: 'Informe de ventas',
    marketing: 'Informe de marketing',
    'redes-mensajes': 'Mensajes de redes',
    'redes-metricas': 'Recolector de métricas',
    'ventas-envio': 'Vendedor del 313',
    'youtube-comentarios': 'Agente de comentarios',
    webhooks: 'Agente de comentarios',
    'analista-mensajes': 'Estadísticas de ventas',
    agentvents: 'AGentVents'
};

/** Hora y minuto en Bogotá (UTC-5, sin horario de verano) y la fecha. */
function bogota(ms) {
    const d = new Date(ms - 5 * 3600 * 1000);
    return { h: d.getUTCHours(), m: d.getUTCMinutes(), fecha: d.toISOString().slice(0, 10) };
}

function hhmmTexto(h, m) {
    const ampm = h < 12 ? 'a. m.' : 'p. m.';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
}

/** "06:15,18:30" → [{h:6,m:15},{h:18,m:30}] (ordenados; lo que no se entiende se ignora). */
function leerHoras(texto) {
    return String(texto || '')
        .split(',')
        .map((x) => x.trim().match(/^(\d{1,2}):(\d{2})$/))
        .filter(Boolean)
        .map((m) => ({ h: Number(m[1]), m: Number(m[2]) }))
        .filter((x) => x.h < 24 && x.m < 60)
        .sort((a, b) => a.h * 60 + a.m - (b.h * 60 + b.m));
}

/** "22-6" → { desde: 22, hasta: 6 }. Vacío o "0" = sin silencio. */
function leerSilencio(texto) {
    const m = String(texto || '').trim().match(/^(\d{1,2})-(\d{1,2})$/);
    if (!m) return null;
    const desde = Number(m[1]);
    const hasta = Number(m[2]);
    if (desde > 23 || hasta > 23 || desde === hasta) return null;
    return { desde, hasta };
}

function enSilencio(ms, silencio) {
    if (!silencio) return false;
    const { h } = bogota(ms);
    return silencio.desde > silencio.hasta ? h >= silencio.desde || h < silencio.hasta : h >= silencio.desde && h < silencio.hasta;
}

function configCartero(env = process.env) {
    const horas = leerHoras(env.CARTERO_RESUMENES || '06:15,18:30');
    return {
        resumenes: horas.length ? horas : leerHoras('06:15,18:30'),
        silencio: env.CARTERO_SILENCIO === undefined ? leerSilencio('22-6') : leerSilencio(env.CARTERO_SILENCIO),
        ventanaRepetidoMs: Number(env.CARTERO_REPETIDO_HORAS) > 0 ? Number(env.CARTERO_REPETIDO_HORAS) * 3600 * 1000 : VENTANA_REPETIDO_MS
    };
}

function normalizar(texto) {
    // Los números cambian entre avisos iguales ("lleva 15 min", "hace 16 min"): no cuentan para decidir si es repetido.
    return String(texto || '').toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
}

function claveDe(aviso) {
    if (aviso.clave) return `${aviso.agente}:${aviso.clave}`;
    return `${aviso.agente}:${crypto.createHash('sha1').update(normalizar(aviso.texto)).digest('hex').slice(0, 16)}`;
}

/**
 * Revisa un aviso que llega. Devuelve el aviso limpio o un error en palabras (no revienta con datos raros).
 * @returns {{ ok: true, aviso: object } | { ok: false, error: string }}
 */
function validar(entrada) {
    const a = entrada && typeof entrada === 'object' ? entrada : {};
    const agente = String(a.agente || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 40);
    const texto = String(a.texto || '').trim();
    const prioridad = String(a.prioridad || 'resumen').trim().toLowerCase();
    if (!agente) return { ok: false, error: 'falta agente' };
    if (!texto) return { ok: false, error: 'falta texto' };
    if (!PRIORIDADES.includes(prioridad)) return { ok: false, error: `prioridad debe ser ${PRIORIDADES.join(', ')}` };
    const clave = a.clave ? String(a.clave).trim().slice(0, 120) : '';
    return { ok: true, aviso: { agente, prioridad, texto: texto.slice(0, MAX_TEXTO), clave } };
}

/** Parte un texto largo en trozos que caben en un mensaje de Telegram, cortando por líneas en blanco o por líneas. */
function partir(texto, max = MAX_TELEGRAM) {
    const t = String(texto || '');
    if (t.length <= max) return [t];
    const partes = [];
    let cur = '';
    const meter = (pieza, sep) => {
        if (!cur) { cur = pieza; return; }
        if (cur.length + sep.length + pieza.length <= max) { cur += sep + pieza; return; }
        partes.push(cur);
        cur = pieza;
    };
    for (const bloque of t.split('\n\n')) {
        if (bloque.length <= max) { meter(bloque, '\n\n'); continue; }
        for (const linea of bloque.split('\n')) meter(linea.slice(0, max), '\n');
    }
    if (cur) partes.push(cur);
    return partes;
}

/** El resumen: un encabezado y una sección por agente, en el orden en que llegaron. */
function armarResumen(pendientes, { ahoraMs, repetidos = 0 } = {}) {
    const { h, m } = bogota(ahoraMs);
    const porAgente = new Map();
    for (const p of pendientes) {
        if (!porAgente.has(p.agente)) porAgente.set(p.agente, []);
        porAgente.get(p.agente).push(p);
    }
    const lineas = [`📬 Resumen de las ${hhmmTexto(h, m)}: ${pendientes.length} ${pendientes.length === 1 ? 'aviso' : 'avisos'} de ${porAgente.size} ${porAgente.size === 1 ? 'agente' : 'agentes'}`];
    if (repetidos) lineas.push(`🔁 Boté ${repetidos} ${repetidos === 1 ? 'aviso repetido' : 'avisos repetidos'}.`);
    for (const [agente, lista] of porAgente) {
        lineas.push('');
        lineas.push(`— ${NOMBRES[agente] || agente} —`);
        for (const p of lista) {
            const quedo = p.motivo === 'silencio' ? '(llegó de noche) ' : p.motivo === 'fallo' ? '(no salió a tiempo) ' : '';
            lineas.push(`${quedo}${p.texto}`);
        }
    }
    return lineas.join('\n');
}

/** Guarda la cola en un archivo JSON (escribe a un temporal y lo renombra, para no dejarlo a medias). */
function fileStore(file) {
    return {
        load() {
            try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
        },
        save(data) {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            const tmp = `${file}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(data));
            fs.renameSync(tmp, file);
        }
    };
}

function memoryStore() {
    let data = null;
    return { load: () => (data ? JSON.parse(JSON.stringify(data)) : null), save: (d) => { data = JSON.parse(JSON.stringify(d)); } };
}

/**
 * @param {object} deps { send(text) => Promise<boolean>, now() => ms, store, cfg }
 */
function createCartero(deps) {
    const now = deps.now || (() => Date.now());
    const send = deps.send;
    const cfg = deps.cfg || configCartero({});
    const store = deps.store || memoryStore();
    const estado = Object.assign({ pendientes: [], vistos: {}, repetidos: 0, ultimoResumen: '', enviados: 0, fallidos: 0 }, store.load() || {});

    function guardar() {
        try { store.save(estado); } catch (e) { console.error('[cartero] no pude guardar la cola:', e.message); }
    }

    function limpiarVistos(t) {
        for (const [k, v] of Object.entries(estado.vistos)) if (t - v >= cfg.ventanaRepetidoMs) delete estado.vistos[k];
    }

    async function mandar(texto) {
        let ok = true;
        for (const parte of partir(texto)) {
            let r = false;
            try { r = !!(await send(parte)); } catch (_) { r = false; }
            ok = ok && r;
        }
        if (ok) estado.enviados++; else estado.fallidos++;
        return ok;
    }

    /**
     * Recibe un aviso. Devuelve qué hizo con él: 'enviado', 'en-cola' (resumen o silencio), 'repetido' o 'error'.
     * Si Telegram falla con un urgente, queda en la cola para el próximo resumen (nunca se pierde).
     */
    async function recibir(entrada) {
        const v = validar(entrada);
        if (!v.ok) return { resultado: 'error', error: v.error };
        const aviso = v.aviso;
        const t = now();
        limpiarVistos(t);
        const clave = claveDe(aviso);
        if (estado.vistos[clave] && t - estado.vistos[clave] < cfg.ventanaRepetidoMs) {
            estado.repetidos++;
            guardar();
            return { resultado: 'repetido' };
        }
        estado.vistos[clave] = t;
        const ahora = aviso.prioridad === 'critico' || (aviso.prioridad === 'urgente' && !enSilencio(t, cfg.silencio));
        let motivo = aviso.prioridad === 'resumen' ? '' : 'silencio';
        if (ahora) {
            const etiqueta = NOMBRES[aviso.agente] || aviso.agente;
            const ok = await mandar(aviso.prioridad === 'critico' ? `🚨 ${etiqueta}\n${aviso.texto}` : aviso.texto);
            if (ok) { guardar(); return { resultado: 'enviado' }; }
            motivo = 'fallo';
        }
        estado.pendientes.push({ ...aviso, llego: t, motivo });
        guardar();
        return { resultado: 'en-cola' };
    }

    /** El resumen que toca a esta hora (clave "fecha hh:mm"), o null. Solo cuenta si ya pasó la hora y no salió hoy. */
    function resumenQueToca(t) {
        const { h, m, fecha } = bogota(t);
        const min = h * 60 + m;
        let toca = null;
        for (const r of cfg.resumenes) if (r.h * 60 + r.m <= min) toca = `${fecha} ${String(r.h).padStart(2, '0')}:${String(r.m).padStart(2, '0')}`;
        return toca && toca !== estado.ultimoResumen ? toca : null;
    }

    /** Se llama cada 30 s. Si toca un resumen y hay algo en la cola, lo manda. Devuelve true si mandó. */
    async function tick() {
        const t = now();
        const toca = resumenQueToca(t);
        if (!toca) return false;
        if (!estado.pendientes.length) {
            estado.ultimoResumen = toca;
            guardar();
            return false;
        }
        const lista = estado.pendientes.slice();
        const ok = await mandar(armarResumen(lista, { ahoraMs: t, repetidos: estado.repetidos }));
        if (!ok) return false; // se reintenta en el próximo tick
        estado.pendientes = estado.pendientes.slice(lista.length);
        estado.repetidos = 0;
        estado.ultimoResumen = toca;
        guardar();
        return true;
    }

    function resumenEstado() {
        return {
            pendientes: estado.pendientes.length,
            porAgente: estado.pendientes.reduce((acc, p) => { acc[p.agente] = (acc[p.agente] || 0) + 1; return acc; }, {}),
            repetidos: estado.repetidos,
            enviados: estado.enviados,
            fallidos: estado.fallidos,
            ultimoResumen: estado.ultimoResumen || null,
            resumenes: cfg.resumenes.map((r) => hhmmTexto(r.h, r.m)),
            silencio: cfg.silencio ? `${cfg.silencio.desde}-${cfg.silencio.hasta}` : null
        };
    }

    // Al arrancar se marca como hecho el último resumen que ya pasó hoy, para no mandar uno apenas se reinicia.
    if (!estado.ultimoResumen) {
        const primero = resumenQueToca(now());
        if (primero) { estado.ultimoResumen = primero; guardar(); }
    }

    return { recibir, tick, estado: resumenEstado, _estado: estado };
}

/** Manda un texto a Telegram (Jarvis) con fetch. Sin llave: false. */
function telegramSender(env = process.env, fetchImpl = typeof fetch === 'function' ? fetch : null) {
    const token = env.CARTERO_TELEGRAM_TOKEN || env.HERMES_BOT_TOKEN;
    const chatId = env.CARTERO_TELEGRAM_CHAT || env.HERMES_CHAT_ID;
    if (!token || !chatId || !fetchImpl) return null;
    return async (text) => {
        const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: String(chatId), text: String(text).slice(0, MAX_TELEGRAM), disable_web_page_preview: true })
        });
        const data = await res.json().catch(() => null);
        return !!(data && data.ok);
    };
}

module.exports = {
    createCartero, configCartero, validar, claveDe, armarResumen, partir, leerHoras, leerSilencio, enSilencio, bogota,
    fileStore, memoryStore, telegramSender, PRIORIDADES, NOMBRES
};
