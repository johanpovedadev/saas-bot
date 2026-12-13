'use strict';
/**
 * Del blog a los estados del 313 (13 dic 2026). Sin internet: feed y fotos simulados, reloj fijo.
 * Qué se prueba:
 *  - Lee el feed de Blogger (título, link, fechas, foto grande s1200).
 *  - Entrada nueva → "Nueva guía…"; actualizada → "Actualicé la info…"; con gancho de temporada y link.
 *  - La primera vez no sube el blog entero: solo lo de los últimos días; lo viejo queda como visto.
 *  - Cada versión sale una sola vez; si se vuelve a actualizar, sale otra vez.
 *  - Máximo 2 por revisión. Sin foto no sale. Si el feed falla, lanza error claro.
 *  - Apagado sin BLOG_ESTADOS=1.
 * Uso: node test_blog_estados.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runOnce, pickPosts, parseFeed, buildCaption, seasonHook, bigImage, startBlogStatusFeeder } = require('./services/blogStatusFeeder');

let passed = 0;
let failed = 0;
function check(cond, label) { if (cond) { passed++; console.log(`  ✅ ${label}`); } else { failed++; console.log(`  ❌ ${label}`); } }

const NOW = new Date('2026-12-13T15:00:00-05:00');
const iso = (daysAgo) => new Date(NOW.getTime() - daysAgo * 86400000).toISOString();
const entry = (id, title, pubAgo, updAgo, thumb = `https://blogger.googleusercontent.com/img/b/x/s72-c/${id}.jpg`) => ({
    id: { $t: `tag:blogger.com,1999:blog-1.post-${id}` },
    title: { $t: title },
    published: { $t: iso(pubAgo) },
    updated: { $t: iso(updAgo) },
    link: [{ rel: 'replies', href: 'x' }, { rel: 'alternate', href: `https://rutadeviajelion.blogspot.com/${id}.html` }],
    ...(thumb ? { media$thumbnail: { url: thumb } } : {})
});
const FEED = { feed: { entry: [
    entry('111', 'Termales de Pandi: cómo llegar desde Bogotá', 40, 1),
    entry('222', 'WhatsApp Business en el PC', 2, 2),
    entry('333', 'Salto de los Micos', 90, 60),
    entry('444', 'Sin foto', 1, 1, null),
    entry('555', 'Guasca', 1, 0.5)
] } };

function fakeFetch(feed, { feedOk = true } = {}) {
    const calls = [];
    const impl = async (url) => {
        calls.push(url);
        if (url.includes('/feeds/')) return { ok: feedOk, status: feedOk ? 200 : 500, json: async () => feed };
        return { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
    };
    impl.calls = calls;
    return impl;
}

(async () => {
    console.log('Lectura del feed');
    const posts = parseFeed(FEED);
    check(posts.length === 5 && posts[0].id === '111', 'saca id, título y link de cada entrada');
    check(posts[0].image.endsWith('/s1200/111.jpg'), 'pide la foto grande (s1200), no la miniatura');
    check(bigImage('https://x/img=s72-c') === 'https://x/img=s1200', 'también el formato =s72-c');
    check(parseFeed({}).length === 0, 'feed vacío no revienta');

    console.log('Qué sale a estados');
    const picks = pickPosts(posts, {}, NOW, 3);
    const kinds = Object.fromEntries(picks.map((p) => [p.post.id, p.kind]));
    check(kinds['111'] === 'actualizado', 'Pandi: vieja pero actualizada ayer → actualizado');
    check(kinds['222'] === 'nuevo' && kinds['555'] === 'nuevo', 'publicadas hace poco → nuevo');
    check(!kinds['333'], 'lo viejo sin cambios no sale');
    check(!kinds['444'], 'sin foto no sale');
    check(picks[0].post.id === '555', 'primero lo más reciente');
    check(pickPosts(posts, { 111: posts[0].updated }, NOW, 3).every((p) => p.post.id !== '111'), 'la misma versión no sale dos veces');

    console.log('Texto del estado');
    const cap = buildCaption(posts[0], 'actualizado', NOW);
    check(/vacaciones/.test(cap), 'en diciembre el gancho habla de vacaciones');
    check(/Actualicé la info de: Termales de Pandi/.test(cap), 'dice qué se actualizó');
    check(cap.includes('https://rutadeviajelion.blogspot.com/111.html'), 'lleva el link');
    check(!/\$|precio de/i.test(cap), 'no inventa precios');
    check(/Nueva guía/.test(buildCaption(posts[1], 'nuevo', NOW)), 'entrada nueva: "Nueva guía…"');
    check(/Semana Santa/.test(seasonHook(new Date('2026-04-01T12:00:00'))), 'en abril: Semana Santa');
    check(/fin de semana/.test(seasonHook(new Date('2026-09-10T12:00:00'))), 'resto del año: fin de semana');

    console.log('Revisión completa');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-'));
    const deps = { fetchImpl: fakeFetch(FEED), now: () => NOW, pendingDir: path.join(dir, 'pendientes'), seenFile: path.join(dir, 'blog_visto.json') };
    const q1 = await runOnce(deps);
    check(q1.length === 2, 'máximo 2 por revisión');
    const files = fs.readdirSync(deps.pendingDir);
    check(files.filter((f) => f.endsWith('.jpg')).length === 2 && files.filter((f) => f.endsWith('.txt')).length === 2, 'deja foto + texto por cada estado');
    const seen = JSON.parse(fs.readFileSync(deps.seenFile, 'utf8'));
    check(seen['333'] !== undefined, 'la primera vez marca lo viejo como visto');
    const q2 = await runOnce(deps);
    check(q2.length === 1 && q2[0].id === '222', 'la siguiente revisión saca lo que faltaba');
    const q3 = await runOnce(deps);
    check(q3.length === 0, 'después no repite nada');

    let threw = false;
    try { await runOnce({ ...deps, fetchImpl: fakeFetch(FEED, { feedOk: false }) }); } catch (e) { threw = /HTTP 500/.test(e.message); }
    check(threw, 'si el blog no responde, error claro');

    console.log('Encendido');
    check(startBlogStatusFeeder({ env: {}, statusRoot: dir }) === null, 'apagado sin BLOG_ESTADOS=1');

    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})();
