'use strict';
/**
 * Cola de mensajes con Redis (Johan, 28 dic 2026: "eso que me dices es interesante de una vez meterlo al proyecto").
 * Primero en el bot de Bri Pilates. Apagada por defecto: se prende por negocio con COLA_MENSAJES=redis (regla 11).
 *
 * En fácil: antes, cuando una alumna escribía, el bot "se acordaba" del mensaje solo en su cabeza. Si el bot se
 * reiniciaba justo mientras pensaba la respuesta (pasa en cada actualización y cuando WhatsApp Web se cae), ese mensaje
 * se perdía y la alumna se quedaba sin respuesta. Ahora cada mensaje se apunta primero en una libreta aparte (Redis),
 * se atiende, y solo cuando se terminó se tacha. Si el bot se cae, al volver lee la libreta y atiende lo que quedó sin
 * tachar. Y si el mismo mensaje llega dos veces, la libreta ya lo tiene y no se contesta doble.
 *
 * Técnico:
 *   - Idempotencia: `SET lion:<negocio>:visto:<idMensaje> 1 NX EX <3 días>`. Si ya existía, es un duplicado.
 *   - Diario de pendientes (journal): HASH `lion:<negocio>:pendientes` con { id, chat, recibido, intentos, respondido }.
 *     NO guarda el texto de la alumna (regla 18: no guardar lo que escriben los clientes más de lo necesario): al
 *     recuperar, el mensaje se vuelve a pedir a WhatsApp por su id (getMessageById).
 *   - Orden por chat: los mensajes de una misma persona van uno detrás de otro; chats distintos, en paralelo
 *     (igual que la cola por chat que ya existía en handler.js).
 *   - Reintentos con espera (backoff): si atender un mensaje falla ANTES de que el bot le haya escrito algo a esa
 *     persona, se reintenta (2 s, luego 8 s; 3 intentos en total). Si ya le escribió, NO se reintenta (sería contestar
 *     doble) y se hace lo de siempre (handleProcessingError).
 *   - Mensajes que nadie pudo atender: lista `lion:<negocio>:fallidos` (últimos 200, sin texto) y aviso a la dueña.
 *   - Degradar con gracia (RNF-04): si Redis no está, el bot sigue atendiendo igual que antes (cola en memoria), avisa
 *     una vez en el log y vuelve a usar Redis cuando aparece.
 *
 * Truco para recordar los nombres: "apunto, atiendo, tacho" = encolar (enqueue), procesar (worker), confirmar (ack).
 * "Lo mismo dos veces no cuenta doble" = idempotencia.
 */

const MAX_FALLIDOS = 200;
const MEMORIA_VISTOS = 5000;

function digits(jid) { return String(jid || '').split('@')[0].replace(/\D/g, ''); }

/** ¿Es un chat directo con una persona? (grupos, estados, boletines y los propios no se apuntan en el diario) */
function esChatDirecto(data) {
    const from = data && data.from;
    if (!from || data.fromMe) return false;
    return !/@g\.us|status@broadcast|@newsletter|@broadcast/.test(from);
}

/**
 * @param {object} o
 * @param {string} o.businessKey
 * @param {object|null} o.redis           cliente de services/redisMini (o null: solo memoria)
 * @param {Function} o.procesar           async (msg, job) => atiende el mensaje (lo que antes hacía la cadena por chat)
 * @param {Function} [o.alFallar]         async (job, err) => último recurso (handleProcessingError)
 * @param {Function} [o.alPerder]         async (job, motivo) => un mensaje que ya no se puede atender solo (aviso a la dueña)
 * @param {number[]} [o.esperasMs]        espera antes de cada reintento
 * @param {number} [o.maxIntentos]
 * @param {number} [o.ttlVistoSeg]        cuánto se recuerda un id para no contestarlo doble
 * @param {number} [o.maxEdadMs]          al recuperar, un mensaje más viejo que esto ya no se contesta solo
 */
function crearCola({
    businessKey,
    redis = null,
    procesar,
    alFallar = async () => {},
    alPerder = async () => {},
    logger = console,
    esperasMs = [2000, 8000],
    maxIntentos = 3,
    ttlVistoSeg = 3 * 24 * 3600,
    maxEdadMs = 6 * 3600 * 1000,
    now = () => Date.now(),
    sleep = (ms) => new Promise((r) => setTimeout(r, ms))
} = {}) {
    if (typeof procesar !== 'function') throw new Error('crearCola: falta procesar');
    const pfx = `lion:${businessKey || 'bot'}:`;
    const K_PEND = `${pfx}pendientes`;
    const K_FALL = `${pfx}fallidos`;
    const cadenas = new Map();     // chat -> Promise (orden por chat)
    const activos = new Map();     // id -> job que se está atendiendo ahora
    const vistosMemoria = new Map(); // respaldo sin Redis (se borran los más viejos, no todos de golpe)
    let redisCaido = false;
    let recuperando = null;

    async function r(...args) {
        if (!redis) return { ok: false };
        try {
            const value = await redis.command(...args);
            if (redisCaido) { redisCaido = false; logger.info && logger.info('[cola] Redis volvió: la cola guarda otra vez los mensajes'); }
            return { ok: true, value };
        } catch (e) {
            if (!redisCaido) {
                redisCaido = true;
                logger.warn && logger.warn(`[cola] Redis no disponible (${e.message}): sigo atendiendo en memoria, sin perder mensajes nuevos`);
            }
            return { ok: false };
        }
    }

    function recordarEnMemoria(id) {
        if (vistosMemoria.has(id)) return false;
        vistosMemoria.set(id, now());
        if (vistosMemoria.size > MEMORIA_VISTOS) vistosMemoria.delete(vistosMemoria.keys().next().value);
        return true;
    }

    /** true si el mensaje es nuevo; false si ya se había visto (duplicado). */
    async function marcarVisto(id) {
        const nuevoEnMemoria = recordarEnMemoria(id);
        if (!nuevoEnMemoria) return false;
        const res = await r('SET', `${pfx}visto:${id}`, '1', 'NX', 'EX', ttlVistoSeg);
        if (res.ok && res.value === null) return false; // otro proceso (o este antes de reiniciar) ya lo vio
        return true;
    }

    function guardar(job) {
        const { id, chat, recibido, intentos, respondido, tipo } = job;
        return r('HSET', K_PEND, id, JSON.stringify({ id, chat, recibido, intentos, respondido: Boolean(respondido), tipo: tipo || null }));
    }

    async function tachar(job) { await r('HDEL', K_PEND, job.id); }

    async function aFallidos(job, motivo) {
        await r('RPUSH', K_FALL, JSON.stringify({ id: job.id, chat: job.chat, recibido: job.recibido, intentos: job.intentos, motivo, en: now() }));
        await r('LTRIM', K_FALL, -MAX_FALLIDOS, -1);
    }

    function encadenar(chat, fn) {
        const clave = digits(chat) || chat;
        const prev = cadenas.get(clave) || Promise.resolve();
        const next = prev.then(fn, fn).catch((e) => { logger.error && logger.error(`[cola] error inesperado: ${e && e.stack || e}`); });
        cadenas.set(clave, next);
        next.then(() => { if (cadenas.get(clave) === next) cadenas.delete(clave); });
        return next;
    }

    async function ejecutar(job, msg) {
        activos.set(job.id, job);
        try {
            while (true) {
                job.intentos = (job.intentos || 0) + 1;
                await guardar(job);
                try {
                    await procesar(msg, job);
                    await tachar(job);
                    return 'atendido';
                } catch (err) {
                    const quedan = job.intentos < maxIntentos;
                    if (!job.respondido && quedan) {
                        const espera = esperasMs[Math.min(job.intentos - 1, esperasMs.length - 1)] || 0;
                        logger.warn && logger.warn(`[cola] ${job.chat}: falló el intento ${job.intentos} (${err && err.message}); reintento en ${espera} ms`);
                        await sleep(espera);
                        continue;
                    }
                    await tachar(job);
                    await aFallidos(job, job.respondido ? 'error_despues_de_responder' : 'sin_respuesta');
                    try { await alFallar(job, err); } catch (_) { /* best-effort */ }
                    return 'fallido';
                }
            }
        } finally {
            activos.delete(job.id);
        }
    }

    /**
     * Llega un mensaje nuevo de WhatsApp.
     * @returns {Promise<'duplicado'|'encolado'>} se resuelve apenas queda apuntado (no espera la respuesta)
     */
    async function recibir({ id, data, msg }) {
        const chat = data && data.from;
        if (!chat) return 'ignorado';
        if (id && !(await marcarVisto(id))) {
            logger.debug && logger.debug(`[cola] mensaje repetido ignorado: ${id}`);
            return 'duplicado';
        }
        // Grupos, estados y los propios: se atienden igual que antes, sin diario ni reintentos.
        if (!id || !esChatDirecto(data)) {
            encadenar(chat, () => procesar(msg, null).catch((e) => alFallar({ id, chat }, e)));
            return 'encolado';
        }
        const job = { id, chat, recibido: now(), intentos: 0, respondido: false, tipo: data.mediaType || 'texto' };
        await guardar(job);
        encadenar(chat, () => ejecutar(job, msg));
        return 'encolado';
    }

    /** El bot le acaba de escribir a `jid`: los mensajes de esa persona que se están atendiendo ya tienen respuesta. */
    function alEnviar(jid) {
        const d = digits(jid);
        if (!d) return;
        for (const job of activos.values()) {
            const vivo = job._destino ? digits(job._destino()) : '';
            if (!job.respondido && (digits(job.chat) === d || vivo === d)) {
                job.respondido = true;
                guardar(job);
            }
        }
    }

    /**
     * Al conectar WhatsApp: atiende lo que quedó apuntado y sin tachar (el bot se cayó a mitad de camino).
     * @param {Function} obtenerMensaje async (id) => mensaje de WhatsApp o null
     */
    function recuperar(obtenerMensaje) {
        if (recuperando) return recuperando;
        recuperando = (async () => {
            const res = await r('HGETALL', K_PEND);
            if (!res.ok || !Array.isArray(res.value)) return { recuperados: 0, perdidos: 0, yaRespondidos: 0 };
            const out = { recuperados: 0, perdidos: 0, yaRespondidos: 0 };
            for (let i = 0; i + 1 < res.value.length; i += 2) {
                let job;
                try { job = JSON.parse(res.value[i + 1]); } catch (_) { await r('HDEL', K_PEND, res.value[i]); continue; }
                if (!job || !job.id || activos.has(job.id)) continue;
                if (job.respondido) { await tachar(job); out.yaRespondidos++; continue; }
                const viejo = now() - Number(job.recibido || 0) > maxEdadMs;
                const agotado = Number(job.intentos || 0) >= maxIntentos;
                let msg = null;
                if (!viejo && !agotado) {
                    try { msg = await obtenerMensaje(job.id); } catch (_) { msg = null; }
                }
                if (!msg) {
                    const motivo = viejo ? 'muy_viejo' : (agotado ? 'sin_respuesta' : 'no_encontrado');
                    await tachar(job);
                    await aFallidos(job, motivo);
                    try { await alPerder(job, motivo); } catch (_) { /* best-effort */ }
                    out.perdidos++;
                    continue;
                }
                logger.info && logger.info(`[cola] retomo un mensaje de ${job.chat} que quedó sin respuesta`);
                encadenar(job.chat, () => ejecutar(job, msg));
                out.recuperados++;
            }
            return out;
        })().finally(() => { recuperando = null; });
        return recuperando;
    }

    /** Para pruebas y /servidor: cuántos hay apuntados ahora. */
    async function estado() {
        const p = await r('HLEN', K_PEND);
        const f = await r('LLEN', K_FALL);
        return { redis: !redisCaido && Boolean(redis), pendientes: p.ok ? p.value : null, fallidos: f.ok ? f.value : null, enCurso: activos.size };
    }

    /** Espera a que terminen todos los mensajes en curso (pruebas). */
    async function vaciar() { await Promise.all([...cadenas.values()]); }

    return { recibir, alEnviar, recuperar, estado, vaciar, _activos: activos };
}

/**
 * Engancha la cola al cliente de WhatsApp: cada envío exitoso marca "ya le respondí" a esa persona.
 * Se envuelve sendMessage una sola vez; si falla el envío no se marca nada (y el reintento sí puede volver a intentar).
 */
function engancharEnvios(sock, cola) {
    if (!sock || typeof sock.sendMessage !== 'function' || sock.__colaEnganchada) return;
    const original = sock.sendMessage.bind(sock);
    sock.sendMessage = async (jid, ...rest) => {
        const res = await original(jid, ...rest);
        try { cola.alEnviar(jid); } catch (_) { /* nunca rompe un envío */ }
        return res;
    };
    sock.__colaEnganchada = true;
}

/** Cola desde las variables del negocio. null si COLA_MENSAJES no es "redis" (todo sigue como antes). */
function crearDesdeEntorno({ env = process.env, logger = console, ...resto } = {}) {
    if (String(env.COLA_MENSAJES || '').toLowerCase() !== 'redis') return null;
    const url = env.REDIS_URL || 'redis://127.0.0.1:6379';
    const redis = require('./redisMini').createClient({ url, logger });
    logger.info && logger.info(`[cola] cola de mensajes con Redis prendida (${url.startsWith('unix://') ? 'socket Unix' : 'TCP'})`);
    return crearCola({ businessKey: env.BUSINESS_KEY, redis, logger, ...resto });
}

module.exports = { crearCola, crearDesdeEntorno, engancharEnvios, esChatDirecto, digits };
