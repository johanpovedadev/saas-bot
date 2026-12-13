'use strict';

/**
 * Del blog a los estados del 313 (Johan, 13 dic 2026): "cada vez que el blog publique o actualice algo (las termales,
 * Pandi…), que salga en mi WhatsApp: 'ya están en vacaciones, puedes ir a tal lado, acá está la información'".
 *
 * En fácil: cada 3 horas este vigilante lee el blog (el "feed" de Blogger, la lista de entradas que Blogger publica
 * para que otros programas la lean). Si hay una entrada nueva o actualizada en los últimos días, baja su foto y le
 * escribe un texto corto con un gancho de temporada y el link. Lo deja en la carpeta de estados pendientes, y el
 * publicador de estados (whatsappStatusPoster) lo sube en las franjas al azar del día. Nunca escribe en chats.
 *
 * Técnico: polling de un feed JSON (Atom de Blogger con ?alt=json) + cola en disco (productor/consumidor):
 * este módulo es el productor; el publicador de estados es el consumidor. Para recordarlo: la panadería hornea
 * (productor) y deja el pan en la vitrina; el que vende (consumidor) lo entrega a su ritmo.
 *
 * Variables: BLOG_ESTADOS=1, BLOG_FEED_URL (por defecto el de Ruta de Viaje Lion), BLOG_ESTADOS_DIAS (3).
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_FEED = 'https://rutadeviajelion.blogspot.com/feeds/posts/default?alt=json&max-results=15';
const DAY = 24 * 60 * 60 * 1000;
const MAX_PER_RUN = 2;

/** Gancho según la época del año en Colombia (temporadas de viaje). */
function seasonHook(date) {
    const m = date.getMonth() + 1;
    const d = date.getDate();
    if (m === 12 || m === 1) return '🌴 ¿Ya estás de vacaciones?';
    if (m === 6 || m === 7) return '☀️ ¿Plan para estas vacaciones de mitad de año?';
    if (m === 3 || m === 4) return '🙏 ¿Plan para Semana Santa?';
    if ((m === 10 && d >= 1) || m === 11) return '🍂 ¿Ya tienes plan para el próximo puente?';
    return '🗺️ ¿Plan para este fin de semana?';
}

function cleanTitle(t) {
    return String(t || '').replace(/\s+/g, ' ').trim();
}

/** Texto del estado. Corto, con gancho, qué es y el link. Sin inventar precios ni datos. */
function buildCaption(post, kind, now) {
    const hook = seasonHook(now);
    const title = cleanTitle(post.title);
    const body = kind === 'nuevo'
        ? `Nueva guía en el blog: ${title}.`
        : `Actualicé la info de: ${title}.`;
    return `${hook}\n\n${body}\nTodo lo que necesitas saber antes de ir 👇\n${post.link}`;
}

/** Foto en buen tamaño: Blogger entrega miniaturas (s72-c) y se pide la grande (s1200). */
function bigImage(url) {
    if (!url) return null;
    return String(url).replace(/\/s\d+(-[a-z0-9-]+)?\//i, '/s1200/').replace(/=s\d+(-[a-z0-9-]+)?$/i, '=s1200');
}

/** Pasa el feed JSON de Blogger a una lista simple. */
function parseFeed(json) {
    const entries = (json && json.feed && json.feed.entry) || [];
    return entries.map((e) => {
        const alt = (e.link || []).find((l) => l.rel === 'alternate');
        const idRaw = (e.id && e.id.$t) || '';
        return {
            id: (idRaw.match(/post-(\d+)/) || [])[1] || idRaw,
            title: e.title && e.title.$t,
            link: alt && alt.href,
            published: Date.parse(e.published && e.published.$t),
            updated: Date.parse(e.updated && e.updated.$t),
            image: bigImage(e.media$thumbnail && e.media$thumbnail.url)
        };
    }).filter((p) => p.id && p.link && p.title);
}

/**
 * Decide qué entradas van a estados: nuevas (publicadas en los últimos `days`) o actualizadas (editadas en los
 * últimos `days`, publicadas antes). Cada entrada sale una vez por versión (se recuerda su fecha de actualización).
 */
function pickPosts(posts, seen, now, days = 3) {
    const since = now.getTime() - days * DAY;
    const out = [];
    for (const p of posts) {
        if (!p.image) continue;
        if (seen[p.id] && seen[p.id] >= p.updated) continue;
        if (p.published >= since) out.push({ post: p, kind: 'nuevo' });
        else if (p.updated >= since && p.updated - p.published > DAY) out.push({ post: p, kind: 'actualizado' });
    }
    return out.sort((a, b) => b.post.updated - a.post.updated);
}

function readSeen(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return {}; }
}

/**
 * Una revisión del blog. Devuelve lo que dejó en pendientes.
 * deps: { fetchImpl, now, pendingDir, seenFile, feedUrl, days, max }
 */
async function runOnce(deps) {
    const now = deps.now ? deps.now() : new Date();
    const fetchImpl = deps.fetchImpl || fetch;
    const res = await fetchImpl(deps.feedUrl || DEFAULT_FEED);
    if (!res.ok) throw new Error(`feed del blog: HTTP ${res.status}`);
    const posts = parseFeed(await res.json());
    const seen = readSeen(deps.seenFile);
    const firstRun = Object.keys(seen).length === 0;
    const eligible = pickPosts(posts, seen, now, deps.days || 3);
    const picks = eligible.slice(0, deps.max || MAX_PER_RUN);
    const queued = [];
    fs.mkdirSync(deps.pendingDir, { recursive: true });
    for (const { post, kind } of picks) {
        const img = await fetchImpl(post.image);
        if (!img.ok) continue;
        const buf = Buffer.from(await img.arrayBuffer());
        const base = path.join(deps.pendingDir, `blog_${post.id}_${post.updated}`);
        fs.writeFileSync(`${base}.txt`, buildCaption(post, kind, now));
        fs.writeFileSync(`${base}.jpg`, buf);
        seen[post.id] = post.updated;
        queued.push({ id: post.id, kind, title: cleanTitle(post.title) });
    }
    // La primera vez se marca todo lo viejo como visto, para no subir el blog entero de golpe.
    // (Lo reciente que no alcanzó a salir por el límite queda para la próxima revisión.)
    const pending = new Set(eligible.map((e) => e.post.id));
    if (firstRun) for (const p of posts) if (!seen[p.id] && !pending.has(p.id)) seen[p.id] = p.updated;
    fs.writeFileSync(deps.seenFile, JSON.stringify(seen));
    return queued;
}

/** Arranca el vigilante (cada 3 h). No hace nada si BLOG_ESTADOS no es 1. */
function startBlogStatusFeeder({ env = process.env, statusRoot, log = console } = {}) {
    if (env.BLOG_ESTADOS !== '1') return null;
    const deps = {
        feedUrl: env.BLOG_FEED_URL || DEFAULT_FEED,
        days: Number(env.BLOG_ESTADOS_DIAS || 3),
        pendingDir: path.join(statusRoot, 'pendientes'),
        seenFile: path.join(statusRoot, 'blog_visto.json')
    };
    const run = () => runOnce(deps)
        .then((q) => { if (q.length) log.log(`[blog→estados] en cola: ${q.map((x) => `${x.kind} "${x.title}"`).join(', ')}`); })
        .catch((e) => log.warn(`[blog→estados] ${e.message}`));
    setTimeout(run, 60 * 1000).unref();
    setInterval(run, 3 * 60 * 60 * 1000).unref();
    log.log('[blog→estados] vigilando el blog cada 3 h');
    return { run };
}

module.exports = { startBlogStatusFeeder, runOnce, pickPosts, parseFeed, buildCaption, seasonHook, bigImage };
