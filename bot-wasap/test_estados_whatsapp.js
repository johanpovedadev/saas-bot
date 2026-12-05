'use strict';
/**
 * Estados de WhatsApp automáticos (services/whatsappStatusPoster.js). Sin WhatsApp real: cliente falso y reloj falso.
 * Qué se prueba:
 *  - 3 al día, uno por franja (mañana, mediodía, tarde), y a horas distintas cada día (que no se note el bot).
 *  - Ráfaga a mano ("publicar_ahora"): separados entre 5 y 10 minutos, con segundos al azar.
 *  - Publica en orden, con el texto del .txt, a 'status@broadcast', y mueve lo publicado a "publicados".
 *  - Sin contenido no se cae; si WhatsApp falla, el archivo se queda para el siguiente intento.
 * Uso: node test_estados_whatsapp.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const S = require('./services/whatsappStatusPoster');

let passed = 0;
let failed = 0;
function check(cond, label) { if (cond) { passed++; console.log(`  ✅ ${label}`); } else { failed++; console.log(`  ❌ ${label}`); } }

const fakeWweb = { MessageMedia: { fromFilePath: (p) => ({ path: p }) } };
function fakeClient(fail = false) {
    const sent = [];
    return { sent, sendMessage: async (to, media, opts) => { if (fail) throw new Error('sin conexión'); sent.push({ to, file: path.basename(media.path), caption: opts.caption || '' }); } };
}
const config = { perDay: 3, gapMin: 5, gapMax: 10 };
// En la prueba de ráfaga el plan diario va apagado: si no, a veces le tocaba una hora del mediodía y se cruzaba.
const burstOnly = { ...config, perDay: 0 };
const minutesOf = (ts) => { const d = new Date(ts); return d.getHours() * 60 + d.getMinutes(); };

(async () => {
    console.log('\n📸 Estados de WhatsApp automáticos\n');
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'estados-'));
    const d = S.dirs('pilates_clientas', base);
    S.ensureDirs(d);
    for (const [f, t] of [['01_respira.jpg', 'Respira profundo 🌿'], ['02_postura.jpg', ''], ['03_cortesia.jpg', 'Tu clase de cortesía 🎁'], ['04_extra.jpg', 'Extra']]) {
        fs.writeFileSync(path.join(d.pending, f), 'x');
        if (t) fs.writeFileSync(path.join(d.pending, f.replace('.jpg', '.txt')), t);
    }

    console.log('1) Plan del día');
    const day1 = S.planDay(new Date(2026, 11, 7, 0, 5), 3);
    const day2 = S.planDay(new Date(2026, 11, 8, 0, 5), 3);
    check(day1.length === 3 && day1.every((ts, i) => minutesOf(ts) >= S.WINDOWS[i][0] && minutesOf(ts) <= S.WINDOWS[i][1]), `uno en la mañana, uno al mediodía y uno en la tarde (${day1.map((x) => new Date(x).toTimeString().slice(0, 5)).join(', ')})`);
    const many = Array.from({ length: 20 }, (_, i) => S.planDay(new Date(2026, 11, 10 + i, 0, 5), 3)[0] % 86400000);
    check(new Set(many).size >= 18, 'la hora cambia cada día (no siempre a la misma hora)');
    check(day1.some((ts) => new Date(ts).getSeconds() !== 0) || day2.some((ts) => new Date(ts).getSeconds() !== 0), 'con segundos al azar, no en el minuto exacto');
    const two = S.planDay(new Date(2026, 11, 7), 2);
    check(two.length === 2 && two[0] < two[1], 'con 2 al día, en orden y en franjas distintas');

    console.log('\n2) Ráfaga a mano: 3 seguidos, cada 5 a 10 minutos');
    const gaps = Array.from({ length: 50 }, () => S.burstGaps(3, 5, 10)).flat();
    check(gaps.every((g) => g >= 5 * 60000 && g <= 10 * 60000), 'cada separación entre 5 y 10 minutos');
    check(new Set(gaps).size > 40, 'separaciones distintas cada vez');

    const client = fakeClient();
    const state = {};
    fs.writeFileSync(d.trigger, '3');
    let now = new Date(2026, 11, 5, 12, 0, 0);
    await S.tick(client, d, state, now, { config: burstOnly, deps: { wweb: fakeWweb } });
    check(client.sent.length === 1 && client.sent[0].to === 'status@broadcast', 'el primero sale de una, como estado');
    check(client.sent[0].file === '01_respira.jpg' && client.sent[0].caption === 'Respira profundo 🌿', 'en orden y con su texto del .txt');
    check(!fs.existsSync(d.trigger), 'la orden "publicar_ahora" se usa una sola vez');
    check(fs.readdirSync(d.done).some((f) => f.endsWith('01_respira.jpg')) && fs.readdirSync(d.done).some((f) => f.endsWith('01_respira.txt')), 'lo publicado pasa a "publicados" con su texto');
    now = new Date(now.getTime() + 4 * 60000);
    await S.tick(client, d, state, now, { config: burstOnly, deps: { wweb: fakeWweb } });
    check(client.sent.length === 1, 'a los 4 minutos todavía no sale el segundo');
    for (let m = 5; m <= 25; m++) await S.tick(client, d, state, new Date(new Date(2026, 11, 5, 12, 0, 0).getTime() + m * 60000), { config: burstOnly, deps: { wweb: fakeWweb } });
    check(client.sent.length === 3 && client.sent[1].caption === '' && client.sent[2].file === '03_cortesia.jpg', 'salen los 3 de la ráfaga, en orden');

    console.log('\n3) Plan diario en marcha');
    const st2 = {};
    const c2 = fakeClient();
    for (let m = 0; m < 24 * 60; m += 1) await S.tick(c2, d, st2, new Date(2026, 11, 6, 0, m, 30), { config, deps: { wweb: fakeWweb } });
    check(c2.sent.length === 1 && c2.sent[0].file === '04_extra.jpg', 'publica lo que queda en su hora');
    check(fs.readdirSync(d.pending).filter((f) => /\.jpg$/.test(f)).length === 0, 'sin contenido: no se cae, solo espera fotos nuevas');

    console.log('\n4) Si WhatsApp falla');
    fs.writeFileSync(path.join(d.pending, '05_falla.jpg'), 'x');
    fs.writeFileSync(d.trigger, '1');
    const r = await S.tick(fakeClient(true), d, {}, new Date(2026, 11, 7, 9), { config, deps: { wweb: fakeWweb } });
    check(r && r.ok === false && fs.existsSync(path.join(d.pending, '05_falla.jpg')), 'no se pierde el archivo: queda para el siguiente intento');

    console.log('\n4b) Ajuste para WhatsApp Web actual');
    const mod = {};
    const page = { evaluate: async (fn) => { const w = global.window; global.window = { require: () => mod }; try { return fn(); } finally { global.window = w; } } };
    check(await S.ensureStatusShim({ pupPage: page }) === 'agregado' && mod.canCheckStatusRankingPosterGating() === false, 'si falta la función de WhatsApp Web, se agrega y responde "no"');
    check(await S.ensureStatusShim({ pupPage: page }) === 'ya_existe', 'si ya existe, no se toca');
    check(await S.ensureStatusShim({}) === 'sin_pagina', 'sin navegador (pruebas) no hace nada');

    console.log('\n4c) La librería falla después de publicar');
    const mk = (posted) => {
        let n = 2;
        const page = { evaluate: async (fn) => { const w = global.window; global.window = { require: (m) => (m === 'WAWebCollections' ? { Status: { getMyStatus: () => ({ msgs: { length: n } }) } } : { canCheckStatusRankingPosterGating: () => false }) }; try { return fn(); } finally { global.window = w; } } };
        return { pupPage: page, sendMessage: async () => { if (posted) n++; throw new Error("Cannot read properties of undefined (reading 'id')"); } };
    };
    fs.writeFileSync(path.join(d.pending, '06_ok.jpg'), 'x');
    let r2 = await S.tick(mk(true), d, { burst: [0] }, new Date(2026, 11, 7, 9), { config, deps: { wweb: fakeWweb, verifyDelayMs: 0 } });
    check(r2 && r2.ok === true && !fs.existsSync(path.join(d.pending, '05_falla.jpg')), 'si el estado sí quedó, cuenta como publicado (no se repite)');
    r2 = await S.tick(mk(false), d, { burst: [0] }, new Date(2026, 11, 7, 9), { config, deps: { wweb: fakeWweb, verifyDelayMs: 0 } });
    check(r2 && r2.ok === false && fs.existsSync(path.join(d.pending, '06_ok.jpg')), 'si no quedó, se reporta el error y la foto espera');

    console.log('\n5) Apagado por defecto');
    delete process.env.STATUS_ENABLED;
    check(S.startStatusPoster(fakeClient(), 'x') === null, 'sin STATUS_ENABLED=1 no publica nada');

    fs.rmSync(base, { recursive: true, force: true });
    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})();
