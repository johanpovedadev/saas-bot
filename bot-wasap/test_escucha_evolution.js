'use strict';
/**
 * Escucha por Evolution API + estados por Evolution (dic 2026). Sin WhatsApp ni Evolution reales: paquetes de ejemplo
 * y un fetch falso.
 * Qué se prueba:
 *  - El traductor de avisos: texto, foto con texto, número oculto (@lid) con el real en "alt", grupos y estados fuera,
 *    reacciones fuera, entregado/leído.
 *  - El webhook: sin la clave correcta no entra; con ella anota en historial y leads.
 *  - El control-plane sigue igual: /status con token, /send siempre 403.
 *  - La lista de invitados de los estados: solo personas, sin repetidos, + extras; el estado nunca va con lista vacía
 *    ni con allContacts.
 * Uso: node test_escucha_evolution.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { mapEvolutionEvent } = require('./lion-readonly-evolution-map');
const { applyActions, webhookRoute } = require('./lion-escucha-evolution');
const { createReadOnlyHandler } = require('./lion-readonly-server');
const { statusAudience, toPersonJid, createEvolutionClient } = require('./services/evolutionClient');
const poster = require('./services/whatsappStatusPoster');

let passed = 0;
let failed = 0;
function check(cond, label) { if (cond) { passed++; console.log(`  ✅ ${label}`); } else { failed++; console.log(`  ❌ ${label}`); } }

function request(server, { method = 'GET', p, headers = {}, body }) {
    return new Promise((resolve) => {
        const { port } = server.address();
        const req = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
            let data = '';
            res.on('data', (c) => { data += c; });
            res.on('end', () => resolve({ status: res.statusCode, json: data ? JSON.parse(data) : null }));
        });
        if (body) req.write(typeof body === 'string' ? body : JSON.stringify(body));
        req.end();
    });
}

(async () => {
    console.log('\n👂 Escucha por Evolution\n');

    console.log('1) Traductor de avisos');
    const up = (key, message, messageType) => ({ event: 'messages.upsert', instance: 'johan313', data: { key, message, messageType } });
    let a = mapEvolutionEvent(up({ remoteJid: '573001112222@s.whatsapp.net', fromMe: false, id: 'A1' }, { conversation: 'Hola, ¿tienen iPhone 13?' }, 'conversation'));
    check(a.length === 1 && a[0].phone === '573001112222@c.us' && a[0].text === 'Hola, ¿tienen iPhone 13?' && !a[0].fromMe, 'texto de un cliente');
    a = mapEvolutionEvent(up({ remoteJid: '573001112222@s.whatsapp.net', fromMe: true, id: 'A2' }, { extendedTextMessage: { text: 'Sí, a 1.900.000' } }, 'extendedTextMessage'));
    check(a[0].fromMe && a[0].text === 'Sí, a 1.900.000', 'respuesta propia (texto largo)');
    a = mapEvolutionEvent(up({ remoteJid: '573001112222@s.whatsapp.net', id: 'A3' }, { imageMessage: { caption: 'este' } }, 'imageMessage'));
    check(a[0].text === '📷 Imagen: este', 'foto con texto');
    a = mapEvolutionEvent(up({ remoteJid: '123456789012345@lid', remoteJidAlt: '573004445555@s.whatsapp.net', id: 'A4' }, { conversation: 'hola' }));
    check(a.length === 1 && a[0].phone === '573004445555@c.us', 'número oculto (@lid): usa el número real del "alt"');
    check(mapEvolutionEvent(up({ remoteJid: '123456789012345@lid', id: 'A5' }, { conversation: 'hola' })).length === 0, '@lid sin número real: no se inventa');
    check(mapEvolutionEvent(up({ remoteJid: '1203630@g.us', id: 'G' }, { conversation: 'grupo' })).length === 0, 'grupos fuera');
    check(mapEvolutionEvent(up({ remoteJid: 'status@broadcast', id: 'S' }, { imageMessage: {} }, 'imageMessage')).length === 0, 'estados fuera');
    check(mapEvolutionEvent(up({ remoteJid: '573001112222@s.whatsapp.net', id: 'R' }, { reactionMessage: { text: '👍' } }, 'reactionMessage')).length === 0, 'reacciones fuera');
    a = mapEvolutionEvent({ event: 'MESSAGES_UPDATE', data: { keyId: 'A2', remoteJid: '573001112222@s.whatsapp.net', fromMe: true, status: 'READ' } });
    check(a.length === 1 && a[0].kind === 'ack' && a[0].status === 'READ', 'leído (MESSAGES_UPDATE)');
    check(mapEvolutionEvent(null).length === 0 && mapEvolutionEvent({ event: 'connection.update', data: {} }).length === 0, 'otros avisos no hacen nada');

    console.log('\n2) Webhook + control-plane');
    const rec = { msgs: [], inb: [], out: [], acks: [] };
    const deps = {
        chatHistory: { recordMessage: (...x) => rec.msgs.push(x) },
        leadsTracker: { recordInboundMessage: (...x) => rec.inb.push(x), recordOutboundMessage: (...x) => rec.out.push(x), recordOutboundStatusUpdate: (...x) => rec.acks.push(x) }
    };
    const handler = createReadOnlyHandler({
        cfg: { token: 'tok', botName: 'SSV', port: 0 },
        state: () => ({ connected: true, pairing: null }),
        leads: () => [{ phone: 'x' }],
        messages: () => [],
        extra: webhookRoute('clave123', (acts) => applyActions(acts, deps))
    });
    const server = http.createServer(handler);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const pkg = up({ remoteJid: '573001112222@s.whatsapp.net', fromMe: false, id: 'W1' }, { conversation: 'precio?' });
    let r = await request(server, { method: 'POST', p: '/evolution/otra', body: pkg });
    check(r.status === 401 && rec.msgs.length === 0, 'sin la clave correcta no anota nada');
    r = await request(server, { method: 'POST', p: '/evolution/clave123', body: pkg });
    check(r.status === 200 && r.json.recorded === 1 && rec.msgs.length === 1 && rec.inb.length === 1, 'con la clave: anota en historial y leads');
    r = await request(server, { method: 'POST', p: '/evolution/clave123', body: 'no es json' });
    check(r.status === 400, 'paquete dañado: 400, no se cae');
    r = await request(server, { p: '/status' });
    check(r.status === 401, '/status sin token: 401');
    r = await request(server, { p: '/status', headers: { authorization: 'Bearer tok' } });
    check(r.status === 200 && r.json.connected === true && r.json.readOnly === true, '/status con token: conectado y solo lectura');
    r = await request(server, { method: 'POST', p: '/send', headers: { authorization: 'Bearer tok' }, body: {} });
    check(r.status === 403, '/send siempre 403 (nunca contesta chats)');
    server.close();

    console.log('\n3) Lista de invitados de los estados');
    const contacts = [
        { remoteJid: '573001112222@s.whatsapp.net' }, { remoteJid: '573001112222@s.whatsapp.net' },
        { remoteJid: '1203630@g.us' }, { remoteJid: '99999@lid' }, { remoteJid: 'status@broadcast' }, { remoteJid: '0@s.whatsapp.net' }
    ];
    const list = statusAudience(contacts, ['313 877 7115', '573001112222']);
    check(list.length === 2 && list.includes('573138777115@s.whatsapp.net'), 'solo personas, sin repetidos, + extras (10 dígitos -> 57…)');
    check(toPersonJid('1203630@g.us') === null && toPersonJid('abc') === null, 'grupos y basura fuera');

    const calls = [];
    const fakeFetch = async (url, opts) => {
        calls.push({ url, body: opts.body ? JSON.parse(opts.body) : null, apikey: opts.headers.apikey });
        const payload = url.includes('findContacts') ? contacts : { key: { id: 'S1', remoteJid: 'status@broadcast' }, status: 'PENDING' };
        return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
    };
    const evo = createEvolutionClient({ url: 'http://127.0.0.1:8090', apikey: 'k', instance: 'johan313' }, { fetchImpl: fakeFetch });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'estados-evo-'));
    const d = poster.dirs('service_store_vip', dir);
    poster.ensureDirs(d);
    fs.writeFileSync(path.join(d.pending, '01_oferta.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    fs.writeFileSync(path.join(d.pending, '01_oferta.txt'), 'iPhone 13 en promo');
    fs.writeFileSync(d.trigger, '1');
    const res = await poster.tick(poster.evolutionStatusSender(evo, ['3138777115']), d, {}, new Date(), { config: { perDay: 0, gapMin: 5, gapMax: 10 } });
    const sent = calls.find((c) => c.url.includes('sendStatus/johan313'));
    check(res && res.ok && sent, 'publica el estado por Evolution');
    check(sent && sent.body.allContacts === false && sent.body.statusJidList.length === 2 && sent.body.caption === 'iPhone 13 en promo', 'con lista de invitados propia, nunca allContacts');
    check(sent && sent.body.content.startsWith('data:image/jpeg;base64,') && sent.apikey === 'k', 'imagen como data URI y con la clave');
    check(fs.readdirSync(d.done).some((f) => f.endsWith('01_oferta.jpg')), 'lo publicado pasa a "publicados"');
    let threw = false;
    try { await evo.sendStatus({ file: path.join(d.done, fs.readdirSync(d.done)[0]), jids: [] }); } catch (_) { threw = true; }
    check(threw, 'lista vacía: no sube el estado');
    let threw2 = false;
    try { createEvolutionClient({ url: 'x', apikey: '', instance: '' }); } catch (_) { threw2 = true; }
    check(threw2, 'sin clave ni instancia no arranca');

    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})();
