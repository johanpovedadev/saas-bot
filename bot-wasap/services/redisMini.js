'use strict';
/**
 * Cliente pequeño de Redis (protocolo RESP2) sin dependencias (28 dic 2026, cola de mensajes del bot de Bri).
 *
 * En fácil: Redis es una libreta muy rápida que vive aparte del bot. Este archivo es el "teléfono" para hablarle:
 * manda una orden ("guarda esto", "dame aquello") y espera la respuesta.
 *
 * Técnico: cliente RESP2 sobre `net` (TCP o socket Unix), con cola FIFO de respuestas, tiempo máximo por orden y
 * reconexión con espera. Se escribió aquí y no con el paquete `redis` de npm porque el servidor de Oracle actualiza el
 * código solo (auto_actualizar.sh) pero NO reinstala node_modules: con un paquete nuevo la cola se quedaría apagada
 * hasta una instalación a mano. Solo se usan órdenes simples (SET, HSET, HGETALL, RPUSH...).
 *
 * Direcciones que entiende:
 *   unix:///ruta/redis.sock          (socket Unix: sin puerto, no choca con nadie; así corre en Oracle)
 *   redis://127.0.0.1:6379/0         (TCP, base 0)
 *   redis://:clave@127.0.0.1:6379    (con clave)
 */
const net = require('net');

/** Convierte una orden (lista de palabras) al formato RESP: *<n>\r\n$<largo>\r\n<palabra>\r\n... */
function encode(args) {
    const parts = [Buffer.from(`*${args.length}\r\n`)];
    for (const a of args) {
        const b = Buffer.isBuffer(a) ? a : Buffer.from(String(a));
        parts.push(Buffer.from(`$${b.length}\r\n`), b, Buffer.from('\r\n'));
    }
    return Buffer.concat(parts);
}

class RedisError extends Error {}

/**
 * Lee UNA respuesta desde `buf` a partir de `start`. Devuelve { value, end } o null si falta llegar más.
 * Tipos: + texto simple, - error, : número, $ texto con largo, * lista.
 */
function parse(buf, start = 0) {
    if (start >= buf.length) return null;
    const lineEnd = buf.indexOf('\r\n', start);
    if (lineEnd < 0) return null;
    const type = String.fromCharCode(buf[start]);
    const line = buf.toString('utf8', start + 1, lineEnd);
    const next = lineEnd + 2;
    if (type === '+') return { value: line, end: next };
    if (type === '-') return { value: new RedisError(line), end: next };
    if (type === ':') return { value: Number(line), end: next };
    if (type === '$') {
        const len = Number(line);
        if (len < 0) return { value: null, end: next };
        if (buf.length < next + len + 2) return null;
        return { value: buf.toString('utf8', next, next + len), end: next + len + 2 };
    }
    if (type === '*') {
        const count = Number(line);
        if (count < 0) return { value: null, end: next };
        const items = [];
        let pos = next;
        for (let i = 0; i < count; i++) {
            const item = parse(buf, pos);
            if (!item) return null;
            items.push(item.value);
            pos = item.end;
        }
        return { value: items, end: pos };
    }
    throw new RedisError(`respuesta de Redis desconocida: ${type}`);
}

function parseUrl(url) {
    const u = String(url || '').trim();
    if (!u) return null;
    if (u.startsWith('unix://')) return { path: u.slice('unix://'.length) };
    const m = u.match(/^rediss?:\/\/(?:([^:@/]*)(?::([^@/]*))?@)?([^:/]+)(?::(\d+))?(?:\/(\d+))?\/?$/);
    if (!m) return null;
    return {
        host: m[3],
        port: Number(m[4] || 6379),
        password: m[2] ? decodeURIComponent(m[2]) : null,
        db: m[5] ? Number(m[5]) : 0
    };
}

/**
 * @param {object} opts
 * @param {string} opts.url            dirección (ver arriba)
 * @param {number} [opts.timeoutMs]    tiempo máximo por orden (2 s): si Redis se cuelga, el bot no se queda esperando
 * @param {number} [opts.retryMs]      espera entre intentos de reconexión (5 s)
 */
function createClient({ url, timeoutMs = 2000, retryMs = 5000, logger = console } = {}) {
    const target = parseUrl(url);
    let socket = null;
    let connecting = null;
    let buffer = Buffer.alloc(0);
    let pending = [];
    let lastFailAt = 0;
    let closed = false;

    function failAll(err) {
        const list = pending;
        pending = [];
        for (const p of list) { clearTimeout(p.timer); p.reject(err); }
    }

    function onData(chunk) {
        buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
        let pos = 0;
        while (pending.length) {
            let parsed;
            try { parsed = parse(buffer, pos); } catch (e) { failAll(e); socket && socket.destroy(); return; }
            if (!parsed) break;
            pos = parsed.end;
            const p = pending.shift();
            clearTimeout(p.timer);
            if (parsed.value instanceof RedisError) p.reject(parsed.value); else p.resolve(parsed.value);
        }
        buffer = pos >= buffer.length ? Buffer.alloc(0) : buffer.subarray(pos);
    }

    function rawSend(args) {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                // Una orden sin respuesta deja la conexión desordenada: se cierra y se empieza de nuevo.
                reject(new RedisError('Redis no respondió a tiempo'));
                if (socket) socket.destroy();
            }, timeoutMs);
            pending.push({ resolve, reject, timer });
            socket.write(encode(args));
        });
    }

    function connect() {
        if (socket && !socket.destroyed && !connecting) return Promise.resolve();
        if (connecting) return connecting;
        if (!target) return Promise.reject(new RedisError('REDIS_URL no válida'));
        if (Date.now() - lastFailAt < retryMs) return Promise.reject(new RedisError('Redis no disponible (esperando para reintentar)'));
        connecting = new Promise((resolve, reject) => {
            const s = target.path ? net.createConnection({ path: target.path }) : net.createConnection({ host: target.host, port: target.port });
            const t = setTimeout(() => s.destroy(new RedisError('Redis no contestó al conectar')), timeoutMs);
            s.once('connect', async () => {
                clearTimeout(t);
                socket = s;
                buffer = Buffer.alloc(0);
                try {
                    if (target.password) await rawSend(['AUTH', target.password]);
                    if (target.db) await rawSend(['SELECT', target.db]);
                    connecting = null;
                    resolve();
                } catch (e) {
                    connecting = null;
                    lastFailAt = Date.now();
                    s.destroy();
                    reject(e);
                }
            });
            s.on('data', onData);
            s.on('error', (e) => { logger && logger.debug && logger.debug(`[redis] ${e.message}`); });
            s.on('close', () => {
                clearTimeout(t);
                if (socket === s) socket = null;
                failAll(new RedisError('se cerró la conexión con Redis'));
                if (connecting) {
                    connecting = null;
                    lastFailAt = Date.now();
                    reject(new RedisError('no se pudo conectar a Redis'));
                }
            });
        });
        return connecting;
    }

    async function command(...args) {
        if (closed) throw new RedisError('cliente cerrado');
        const flat = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
        await connect();
        try {
            return await rawSend(flat);
        } catch (e) {
            if (!socket) lastFailAt = Date.now();
            throw e;
        }
    }

    return {
        command,
        isConnected: () => Boolean(socket && !socket.destroyed),
        close: () => { closed = true; if (socket) socket.end(); failAll(new RedisError('cliente cerrado')); }
    };
}

module.exports = { createClient, encode, parse, parseUrl, RedisError };
