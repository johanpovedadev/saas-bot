'use strict';

/**
 * Estados de WhatsApp automáticos (Bri, 5 dic 2026): 3 al día, sin que se note que es un bot.
 *
 * En fácil: el negocio deja fotos o videos en una carpeta (data/estados/<negocio>/pendientes). Cada foto puede
 * llevar su texto en un .txt con el mismo nombre (foto1.jpg + foto1.txt). Cada día el bot sortea a qué hora sube
 * cada estado (una en la mañana, una al mediodía y una en la tarde, con minutos y segundos al azar, distintos cada
 * día) y los publica en orden. Lo publicado pasa a la carpeta "publicados".
 *
 * Para subir varios seguidos ahora mismo (pruebas): crear el archivo data/estados/<negocio>/publicar_ahora con el
 * número de estados (ej. "3"). Salen separados entre 5 y 10 minutos, con segundos al azar.
 *
 * Técnico: whatsapp-web.js publica un estado enviando el mensaje a 'status@broadcast' (la "dirección" de los
 * estados). No es una función oficial de WhatsApp: por eso pocos al día, horas al azar y nunca dos en el mismo minuto.
 *
 * Motor: whatsapp-web.js (el del bot) o Evolution API (evolutionStatusSender, dic 2026), que es el que sí publica.
 *
 * Encendido por negocio: STATUS_ENABLED=1 en .env.<negocio>. STATUS_PER_DAY (3), STATUS_BURST_GAP_MIN/MAX (5/10 min).
 */

const fs = require('fs');
const path = require('path');
const { logger } = require('../utils/logger');

const STATUS_CHAT = 'status@broadcast';
const MEDIA_EXT = /\.(jpe?g|png|webp|mp4)$/i;
const CHECK_EVERY_MS = 30 * 1000;
const MINUTE = 60 * 1000;
// Franjas del día [desde, hasta] en minutos desde la medianoche. Cada día se sortea un momento dentro de cada una.
// Johan, 5 dic 2026: uno a las 6 de la mañana, uno a mediodía (la gente sale a almorzar) y uno a las 6 de la tarde,
// siempre con minutos y segundos al azar.
const WINDOWS = [[6 * 60, 6 * 60 + 30], [12 * 60, 13 * 60], [18 * 60, 18 * 60 + 30]];

function cfg() {
    return {
        enabled: process.env.STATUS_ENABLED === '1',
        perDay: Math.max(0, Math.min(WINDOWS.length, Number(process.env.STATUS_PER_DAY || 3))),
        gapMin: Number(process.env.STATUS_BURST_GAP_MIN || 5),
        gapMax: Number(process.env.STATUS_BURST_GAP_MAX || 10)
    };
}

function dirs(businessKey, baseDir) {
    const root = path.join(baseDir || process.env.STATUS_DIR || path.join(__dirname, '..', 'data', 'estados'), businessKey);
    return { root, pending: path.join(root, 'pendientes'), done: path.join(root, 'publicados'), trigger: path.join(root, 'publicar_ahora'), log: path.join(root, 'registro.json') };
}

function ensureDirs(d) {
    for (const p of [d.pending, d.done]) fs.mkdirSync(p, { recursive: true });
}

function localDay(now) {
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** Entero al azar entre a y b (incluidos). `rnd` se puede inyectar en las pruebas. */
function between(a, b, rnd = Math.random) {
    return a + Math.floor(rnd() * (b - a + 1));
}

/** Horas del día (timestamps) para `n` estados: uno por franja, minuto y segundo al azar; cambia cada día. */
function planDay(now, n, rnd = Math.random) {
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    // Con menos de 3 estados se eligen franjas al azar, para que no salga siempre en la misma.
    const idx = WINDOWS.map((_, i) => i).sort(() => rnd() - 0.5).slice(0, n).sort((a, b) => a - b);
    return idx.map((i) => {
        const [from, to] = WINDOWS[i];
        return midnight + between(from, to, rnd) * MINUTE + between(0, 59, rnd) * 1000;
    });
}

/** Separaciones de una ráfaga: entre gapMin y gapMax minutos, con segundos al azar. */
function burstGaps(count, gapMin, gapMax, rnd = Math.random) {
    return Array.from({ length: Math.max(0, count - 1) }, () => between(gapMin * 60, gapMax * 60, rnd) * 1000);
}

/** Lo siguiente por publicar, en orden de nombre (el negocio decide el orden: 01_..., 02_...). */
function nextItem(d) {
    const files = fs.existsSync(d.pending) ? fs.readdirSync(d.pending).filter((f) => MEDIA_EXT.test(f)).sort() : [];
    if (!files.length) return null;
    const file = files[0];
    const txt = path.join(d.pending, file.replace(MEDIA_EXT, '.txt'));
    const caption = fs.existsSync(txt) ? fs.readFileSync(txt, 'utf8').trim() : '';
    return { file, full: path.join(d.pending, file), txt: fs.existsSync(txt) ? txt : null, caption };
}

function moveToDone(d, item, now) {
    const stamp = localDay(now);
    fs.renameSync(item.full, path.join(d.done, `${stamp}_${item.file}`));
    if (item.txt) fs.renameSync(item.txt, path.join(d.done, `${stamp}_${path.basename(item.txt)}`));
}

function readLog(d) {
    try { return JSON.parse(fs.readFileSync(d.log, 'utf8')); } catch (_) { return { posts: [] }; }
}

function writeLog(d, log) {
    log.posts = (log.posts || []).slice(-200);
    fs.writeFileSync(d.log, JSON.stringify(log, null, 2));
}

/**
 * whatsapp-web.js (1.34.7 y 1.34.8) llama WAWebStatusGatingUtils.canCheckStatusRankingPosterGating(), que la versión
 * actual de WhatsApp Web ya no tiene: el estado falla con "is not a function" (5 dic 2026, primera prueba real). Se
 * le pone una versión que responde "no" (el estado no entra al ranking de estados), solo si falta.
 */
async function ensureStatusShim(client) {
    if (!client || !client.pupPage || typeof client.pupPage.evaluate !== 'function') return 'sin_pagina';
    return client.pupPage.evaluate(() => {
        try {
            const m = window.require('WAWebStatusGatingUtils');
            if (!m) return 'sin_modulo';
            if (typeof m.canCheckStatusRankingPosterGating === 'function') return 'ya_existe';
            m.canCheckStatusRankingPosterGating = () => false;
            return typeof m.canCheckStatusRankingPosterGating === 'function' ? 'agregado' : 'no_se_pudo';
        } catch (e) { return `error: ${e.message}`; }
    });
}

/** Publica el siguiente estado. Devuelve { ok, file?, reason? }. Nunca lanza. */
async function postNext(client, d, now, deps = {}) {
    const item = nextItem(d);
    if (!item) return { ok: false, reason: 'sin_contenido' };
    try {
        if (client && typeof client.postStatus === 'function') {
            // Evolution API (dic 2026): whatsapp-web.js ya no logra publicar estados ("reading 'id'").
            await client.postStatus(item);
        } else {
            const { MessageMedia } = deps.wweb || require('whatsapp-web.js');
            const media = MessageMedia.fromFilePath(item.full);
            const shim = await ensureStatusShim(client);
            if (shim !== 'ya_existe' && shim !== 'sin_pagina') logger.info(`[estados] ajuste de WhatsApp Web: ${shim}`);
            await client.sendMessage(STATUS_CHAT, media, item.caption ? { caption: item.caption } : {});
        }
        moveToDone(d, item, now);
        const log = readLog(d);
        log.posts.push({ at: now.toISOString(), file: item.file });
        writeLog(d, log);
        logger.info(`[estados] publicado ${item.file}`);
        return { ok: true, file: item.file };
    } catch (e) {
        logger.error(`[estados] no se pudo publicar ${item.file}: ${e.message}`);
        return { ok: false, reason: e.message };
    }
}

/**
 * Un "tick" del programador (cada 30 s). Separado del setInterval para poder probarlo con reloj falso.
 * state: { day, plan: [ts], done: n, burst: [ts] }
 */
async function tick(client, d, state, now, opts = {}) {
    const c = opts.config || cfg();
    const rnd = opts.rnd || Math.random;
    const t = now.getTime();
    // Ráfaga pedida a mano: "publicar_ahora" con el número de estados.
    if (fs.existsSync(d.trigger)) {
        const n = Math.max(1, Math.min(5, Number(fs.readFileSync(d.trigger, 'utf8').trim()) || c.perDay || 3));
        fs.unlinkSync(d.trigger);
        let at = t;
        state.burst = [at, ...burstGaps(n, c.gapMin, c.gapMax, rnd).map((g) => (at += g))];
        logger.info(`[estados] ráfaga de ${n}: ${state.burst.map((x) => new Date(x).toTimeString().slice(0, 8)).join(', ')}`);
    }
    if (state.burst && state.burst.length && state.burst[0] <= t) {
        state.burst.shift();
        return postNext(client, d, now, opts.deps);
    }
    // Plan diario: se sortea al empezar el día; las horas que ya pasaron cuando arranca el bot no se recuperan.
    const day = localDay(now);
    if (state.day !== day) {
        state.day = day;
        state.plan = planDay(now, c.perDay, rnd).filter((x) => x > t);
        logger.info(`[estados] plan de hoy: ${state.plan.map((x) => new Date(x).toTimeString().slice(0, 5)).join(', ') || 'nada'}`);
    }
    if (state.plan && state.plan.length && state.plan[0] <= t) {
        state.plan.shift();
        return postNext(client, d, now, opts.deps);
    }
    return null;
}

/**
 * "Publicador" por Evolution API: arma la lista de invitados (contactos de WhatsApp que son personas + `extraJids`,
 * por ejemplo las clientas del negocio) y sube el estado con ella. Se usa como `client` de startStatusPoster.
 * `extraJids` puede ser una función (se vuelve a leer en cada estado, así entran las clientas nuevas).
 */
function evolutionStatusSender(evo, extraJids = []) {
    const { statusAudience } = require('./evolutionClient');
    return {
        async postStatus(item) {
            const extra = typeof extraJids === 'function' ? await extraJids() : extraJids;
            const jids = statusAudience(await evo.findContacts(), extra || []);
            const t0 = Date.now();
            await evo.sendStatus({ file: item.full, caption: item.caption, jids });
            logger.info(`[estados] ${item.file} a ${jids.length} contactos en ${Math.round((Date.now() - t0) / 1000)} s (Evolution ${evo.instance})`);
        }
    };
}

function startStatusPoster(client, businessKey) {
    const c = cfg();
    if (!c.enabled) return null;
    const d = dirs(businessKey);
    ensureDirs(d);
    const state = {};
    let busy = false;
    const timer = setInterval(async () => {
        if (busy) return;
        busy = true;
        try { await tick(client, d, state, new Date(), { config: c }); } catch (e) { logger.error(`[estados] ${e.message}`); }
        busy = false;
    }, CHECK_EVERY_MS);
    logger.info(`[estados] encendido para ${businessKey}: ${c.perDay} al día, carpeta ${d.pending}`);
    return timer;
}

module.exports = { startStatusPoster, evolutionStatusSender, ensureStatusShim, tick, planDay, burstGaps, nextItem, dirs, ensureDirs, WINDOWS, STATUS_CHAT };
