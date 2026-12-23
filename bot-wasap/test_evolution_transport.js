'use strict';
/**
 * Bots sobre Evolution API (Johan, 20 dic 2026): pruebas sin WhatsApp, sin Evolution real y sin IA (no hay ninguna
 * llamada a Gemini: todo es simulado). Uso: node test_evolution_transport.js
 *
 *  1. Por defecto el motor es whatsapp-web.js: Bri y Mundo Helados no cambian si no ponen WA_TRANSPORT.
 *  2. index.js decide el motor ANTES de cargar whatsapp-web.js (un bot de Evolution no abre Chrome).
 *  3. El cliente HTTP llama a las rutas correctas de Evolution (texto, foto, audio, "escribiendo", descarga).
 *  4. El aviso (webhook) de un mensaje se vuelve un mensaje como los de whatsapp-web.js; los propios solo van a
 *     message_create; @lid se cambia por el número real; botones y listas llegan como texto.
 *  5. Fotos y notas de voz: tipo correcto y downloadMedia() trae el archivo.
 *  6. Avisos de OTRA instancia (otro negocio) se ignoran.
 *  7. sendMessage: texto, foto con texto, nota de voz y documento van al endpoint correcto con el número.
 *  8. getState / ready: CONNECTED solo con la instancia abierta; ready una sola vez.
 *  9. La puerta del webhook: sin clave 401, con clave 200 y el mensaje llega; JSON roto 400.
 * 10. Estados por el mismo proceso: postStatus arma la lista de invitados y publica.
 * 11. Faltan variables -> no arranca (salida 78, PM2 no reintenta).
 */
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.NODE_ENV = 'test';

const { chooseTransport } = require('./utils/waTransport');
const { createEvolutionClient } = require('./services/evolutionClient');
const { EvolutionAdapter, digitsOf } = require('./services/evolutionAdapter');
const { evolutionWebhookRoute } = require('./services/evolutionWebhook');

const quietLogger = { info() {}, warn() {}, error() {}, debug() {} };
let passed = 0;
function ok(cond, name) { assert.ok(cond, name); passed++; console.log(`  ✓ ${name}`); }

/** Cliente de Evolution falso: anota cada llamada. */
function fakeClient({ connected = true } = {}) {
    const calls = [];
    return {
        calls,
        instance: 'prueba01',
        state: { connected },
        async isConnected() { calls.push(['isConnected']); return this.state.connected; },
        async ownerJid() { return '573001112233@s.whatsapp.net'; },
        async sendText(number, text) { calls.push(['sendText', number, text]); return { key: { id: 'OUT1' } }; },
        async sendMedia(number, m) { calls.push(['sendMedia', number, m]); return { key: { id: 'OUT2' } }; },
        async sendAudio(number, a) { calls.push(['sendAudio', number, a]); return { key: { id: 'OUT3' } }; },
        async sendPresence(number, p) { calls.push(['sendPresence', number, p]); return {}; },
        async mediaBase64(id) { calls.push(['mediaBase64', id]); return { base64: 'QUJD', mimetype: 'image/jpeg' }; },
        async findContacts() { return [{ remoteJid: '573005556677@s.whatsapp.net' }, { remoteJid: '123@g.us' }]; },
        async sendStatus(args) { calls.push(['sendStatus', args]); return { key: { id: 'ST1' } }; }
    };
}

function upsert(data, instance = 'prueba01') {
    return { event: 'messages.upsert', instance, data };
}

(async () => {
    try {
        console.log('1. motor por defecto');
        ok(chooseTransport({}) === 'wwebjs', 'sin WA_TRANSPORT -> whatsapp-web.js');
        ok(chooseTransport({ WA_TRANSPORT: '' }) === 'wwebjs', 'vacío -> whatsapp-web.js');
        ok(chooseTransport({ WA_TRANSPORT: 'chrome' }) === 'wwebjs', 'cualquier otra cosa -> whatsapp-web.js');
        ok(chooseTransport({ WA_TRANSPORT: ' Evolution ' }) === 'evolution', 'WA_TRANSPORT=evolution -> Evolution');

        console.log('2. index.js decide antes de cargar Chrome');
        const src = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
        const iChoose = src.indexOf("require('./utils/waTransport').chooseTransport()");
        const iWweb = src.indexOf("require('whatsapp-web.js')");
        const iLock = src.indexOf('acquireInstanceLock');
        ok(iChoose > 0 && iWweb > iChoose, 'la elección va antes de require(whatsapp-web.js)');
        ok(iLock > 0 && iLock < iChoose, 'el candado de un solo proceso por negocio sigue antes (también para Evolution)');

        console.log('3. cliente HTTP de Evolution');
        const reqs = [];
        const fetchImpl = async (url, opts) => {
            reqs.push({ url, opts, body: opts.body ? JSON.parse(opts.body) : null });
            return { ok: true, status: 200, text: async () => JSON.stringify(url.includes('fetchInstances') ? [{ name: 'prueba01', ownerJid: '573001112233@s.whatsapp.net' }] : { key: { id: 'X' }, base64: 'Zg==', mimetype: 'audio/ogg' }) };
        };
        const cli = createEvolutionClient({ url: 'http://127.0.0.1:8090', apikey: 'k', instance: 'prueba01' }, { fetchImpl });
        await cli.sendText('573005556677', 'hola');
        await cli.sendMedia('573005556677', { mediatype: 'image', mimetype: 'image/png', media: 'QQ==', caption: 'menú', fileName: 'm.png' });
        await cli.sendAudio('573005556677', 'QQ==');
        await cli.sendPresence('573005556677', 'composing', 900);
        const mb = await cli.mediaBase64('MID1');
        const owner = await cli.ownerJid();
        ok(reqs[0].url === 'http://127.0.0.1:8090/message/sendText/prueba01' && reqs[0].body.number === '573005556677' && reqs[0].body.text === 'hola', 'texto -> /message/sendText');
        ok(reqs[1].url.endsWith('/message/sendMedia/prueba01') && reqs[1].body.mediatype === 'image' && reqs[1].body.caption === 'menú', 'foto -> /message/sendMedia con su texto');
        ok(reqs[2].url.endsWith('/message/sendWhatsAppAudio/prueba01'), 'nota de voz -> /message/sendWhatsAppAudio');
        ok(reqs[3].url.endsWith('/chat/sendPresence/prueba01') && reqs[3].body.presence === 'composing', '"escribiendo" -> /chat/sendPresence');
        ok(reqs[4].url.endsWith('/chat/getBase64FromMediaMessage/prueba01') && reqs[4].body.message.key.id === 'MID1' && mb.base64 === 'Zg==', 'descarga -> /chat/getBase64FromMediaMessage');
        ok(owner === '573001112233@s.whatsapp.net', 'número dueño de la instancia (ownerJid)');
        ok(reqs.every((r) => r.opts.headers.apikey === 'k'), 'todas llevan la clave apikey');

        console.log('4. avisos de mensajes');
        const evo = fakeClient();
        const a = new EvolutionAdapter({ client: evo, logger: quietLogger, cfg: { instance: 'prueba01' } });
        await a.initialize();
        const got = [];
        const created = [];
        a.on('message', (m) => got.push(m));
        a.on('message_create', (m) => created.push(m));
        a.handleWebhook(upsert({ key: { remoteJid: '573005556677@s.whatsapp.net', fromMe: false, id: 'IN1' }, pushName: 'Ana', message: { conversation: 'Hola, quiero una cita' }, messageType: 'conversation', messageTimestamp: 1766200000 }));
        ok(got.length === 1 && got[0].from === '573005556677@c.us' && got[0].body === 'Hola, quiero una cita' && got[0].type === 'chat', 'texto entrante -> message con from @c.us');
        ok(got[0].id._serialized === 'IN1' && got[0].to === '573001112233@c.us', 'id y destino como whatsapp-web.js');
        a.handleWebhook(upsert({ key: { remoteJid: '573005556677@s.whatsapp.net', fromMe: true, id: 'OWN1' }, message: { conversation: 'Ya te agendé' } }));
        ok(got.length === 1 && created.length === 2 && created[1].fromMe && created[1].to === '573005556677@c.us', 'lo que escribe la dueña -> solo message_create');
        a.handleWebhook(upsert({ key: { remoteJid: '99887766@lid', remoteJidAlt: '573009998877@s.whatsapp.net', fromMe: false, id: 'IN2' }, message: { extendedTextMessage: { text: 'precio?' } } }));
        ok(got[1].from === '573009998877@c.us', '@lid -> número real (remoteJidAlt)');
        const [lp] = await a.getContactLidAndPhone(['99887766@lid']);
        ok(lp.pn === '573009998877@c.us', 'getContactLidAndPhone recuerda el número del @lid');
        a.handleWebhook(upsert({ key: { remoteJid: '573005556677@s.whatsapp.net', id: 'IN3' }, message: { listResponseMessage: { singleSelectReply: { selectedRowId: '2' } } } }));
        a.handleWebhook(upsert({ key: { remoteJid: '573005556677@s.whatsapp.net', id: 'IN4' }, message: { buttonsResponseMessage: { selectedButtonId: 'si' } } }));
        ok(got[2].body === '2' && got[3].body === 'si', 'lista y botón elegidos llegan como texto');
        const before = got.length;
        a.handleWebhook(upsert({ key: { remoteJid: 'status@broadcast', id: 'S1' }, message: { conversation: 'estado' } }));
        a.handleWebhook(upsert({ key: { remoteJid: '573005556677@s.whatsapp.net', id: 'R1' }, message: { reactionMessage: { text: '👍' } } }));
        ok(got.length === before, 'estados y reacciones no llegan al flujo');

        console.log('5. fotos y notas de voz');
        a.handleWebhook(upsert({ key: { remoteJid: '573005556677@s.whatsapp.net', id: 'IMG1' }, message: { imageMessage: { mimetype: 'image/jpeg', caption: 'comprobante' } }, messageType: 'imageMessage' }));
        const img = got[got.length - 1];
        ok(img.type === 'image' && img.hasMedia && img.body === 'comprobante' && img.caption === 'comprobante', 'foto con texto');
        const file = await img.downloadMedia();
        ok(file.data === 'QUJD' && file.mimetype === 'image/jpeg' && evo.calls.some((c) => c[0] === 'mediaBase64' && c[1] === 'IMG1'), 'downloadMedia() pide el archivo a Evolution');
        a.handleWebhook(upsert({ key: { remoteJid: '573005556677@s.whatsapp.net', id: 'PTT1' }, message: { audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true }, base64: 'T0dH' } }));
        const ptt = got[got.length - 1];
        ok(ptt.type === 'ptt' && (await ptt.downloadMedia()).data === 'T0dH', 'nota de voz (ptt) con el archivo ya incluido en el aviso');

        console.log('6. aislamiento por instancia');
        const n = got.length;
        ok(a.handleWebhook(upsert({ key: { remoteJid: '573005556677@s.whatsapp.net', id: 'X1' }, message: { conversation: 'hola' } }, 'otro_negocio')) === 0 && got.length === n, 'aviso de otra instancia ignorado');

        console.log('7. enviar');
        await a.sendMessage('573005556677@c.us', 'Claro, ¿qué día te sirve?');
        await a.sendMessage('573005556677@c.us', { data: 'QQ==', mimetype: 'image/png', filename: 'menu.png' }, { caption: 'Menú' });
        await a.sendMessage('573005556677@c.us', { data: Buffer.from('ogg'), mimetype: 'audio/ogg' });
        await a.sendMessage('99887766@lid', { data: 'UEQ=', mimetype: 'application/pdf', filename: 'f.pdf' });
        const sends = evo.calls.filter((c) => /^send(Text|Media|Audio)$/.test(c[0]));
        ok(sends[0][0] === 'sendText' && sends[0][1] === '573005556677', 'texto al número sin @');
        ok(sends[1][0] === 'sendMedia' && sends[1][2].mediatype === 'image' && sends[1][2].caption === 'Menú', 'foto con su texto');
        ok(sends[2][0] === 'sendAudio' && sends[2][2] === Buffer.from('ogg').toString('base64'), 'audio en base64');
        ok(sends[3][1] === '573009998877' && sends[3][2].mediatype === 'document', '@lid se manda al número real; PDF como documento');
        const sent = await a.sendMessage('573005556677@c.us', 'ok');
        ok(sent.id._serialized === 'OUT1' && sent.fromMe, 'devuelve el id como whatsapp-web.js (para el CRM)');
        const chat = await a.getChatById('573005556677@c.us');
        await chat.sendStateTyping();
        await new Promise((r) => setImmediate(r));
        ok(evo.calls.some((c) => c[0] === 'sendPresence' && c[1] === '573005556677'), '"escribiendo…" por Evolution');
        ok(a.supportsButtons === false, 'sin botones: say() los vuelve opciones numeradas');
        ok((await a.getNumberId('+57 300 555 6677'))._serialized === '573005556677@c.us', 'getNumberId normaliza');
        let threw = false;
        try { await a.sendMessage('', 'x'); } catch (_) { threw = true; }
        ok(threw, 'destino vacío -> error claro (no manda a nadie)');

        console.log('8. conexión');
        ok((await a.getState()) === 'CONNECTED' && a.info.wid._serialized === '573001112233@c.us', 'conectado: CONNECTED e info del número');
        const evo2 = fakeClient({ connected: false });
        const b = new EvolutionAdapter({ client: evo2, logger: quietLogger, cfg: { instance: 'prueba01' }, pollMs: 60000 });
        let readyCount = 0;
        b.on('ready', () => readyCount++);
        await b.initialize();
        ok(readyCount === 0 && b.info === null && (await b.getState()) === 'DISCONNECTED', 'sin vincular: no está listo y no inventa conexión');
        b.handleWebhook({ event: 'connection.update', instance: 'prueba01', data: { state: 'open' } });
        await new Promise((r) => setTimeout(r, 10));
        b.handleWebhook({ event: 'CONNECTION_UPDATE', instance: 'prueba01', data: { state: 'open' } });
        await new Promise((r) => setTimeout(r, 10));
        ok(readyCount === 1 && b.info && b.info.wid._serialized === '573001112233@c.us', 'al abrirse: ready una sola vez');
        await b.stop();

        console.log('9. puerta del webhook');
        const route = evolutionWebhookRoute('clave-de-prueba', (body) => a.handleWebhook(body));
        const server = http.createServer((req, res) => { const url = new URL(req.url, 'http://x'); if (!route(req, res, url)) { res.writeHead(404); res.end(); } });
        await new Promise((r) => server.listen(0, '127.0.0.1', r));
        const port = server.address().port;
        const post = (p, body) => fetch(`http://127.0.0.1:${port}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
        const msgBody = JSON.stringify(upsert({ key: { remoteJid: '573004445566@s.whatsapp.net', id: 'W1' }, message: { conversation: 'por la puerta' } }));
        ok((await post('/evolution/otra', msgBody)).status === 401, 'clave equivocada -> 401');
        ok((await fetch(`http://127.0.0.1:${port}/evolution/clave-de-prueba`)).status === 401, 'GET -> 401');
        const r200 = await post('/evolution/clave-de-prueba', msgBody);
        ok(r200.status === 200 && (await r200.json()).received === 1 && got[got.length - 1].body === 'por la puerta', 'clave correcta -> 200 y el mensaje llega al bot');
        ok((await post('/evolution/clave-de-prueba', '{roto')).status === 400, 'JSON roto -> 400');
        ok((await fetch(`http://127.0.0.1:${port}/status`)).status === 404, 'otras rutas siguen en el servidor de siempre');
        const closed = evolutionWebhookRoute('', () => 1);
        const s2 = http.createServer((req, res) => { if (!closed(req, res, new URL(req.url, 'http://x'))) { res.writeHead(404); res.end(); } });
        await new Promise((r) => s2.listen(0, '127.0.0.1', r));
        ok((await fetch(`http://127.0.0.1:${s2.address().port}/evolution/`, { method: 'POST', body: msgBody })).status === 401, 'sin EVOLUTION_WEBHOOK_TOKEN la puerta queda cerrada');
        server.close(); s2.close();

        console.log('10. estados por el mismo proceso');
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'evo-estado-'));
        const foto = path.join(tmp, '01.jpg');
        fs.writeFileSync(foto, 'x');
        a.statusExtraJids = () => ['3001234567'];
        await a.postStatus({ full: foto, file: '01.jpg', caption: 'Hoy hay cupos' });
        const st = evo.calls.find((c) => c[0] === 'sendStatus')[1];
        ok(st.jids.includes('573005556677@s.whatsapp.net') && st.jids.includes('573001234567@s.whatsapp.net') && !st.jids.some((j) => j.includes('g.us')), 'lista de invitados: contactos + extra, sin grupos');
        ok(st.caption === 'Hoy hay cupos' && st.file === foto, 'publica el archivo con su texto');
        fs.rmSync(tmp, { recursive: true, force: true });

        console.log('11. configuración');
        const src2 = fs.readFileSync(path.join(__dirname, 'index-evolution.js'), 'utf8');
        ok(['EVOLUTION_APIKEY', 'EVOLUTION_INSTANCE', 'EVOLUTION_WEBHOOK_TOKEN', 'LION_STATUS_PORT'].every((k) => src2.includes(`'${k}'`)) && src2.includes('process.exit(78)'), 'index-evolution exige las 4 variables y sale con 78 si faltan');
        ok(digitsOf('120363@g.us') === null && digitsOf('573005556677:12@s.whatsapp.net') === '573005556677', 'números: grupos fuera, sufijo de dispositivo quitado');

        console.log(`\n✅ test_evolution_transport: ${passed} comprobaciones OK`);
        process.exit(0);
    } catch (e) {
        console.error('\n❌ test_evolution_transport falló:', e && e.stack ? e.stack : e);
        process.exit(1);
    }
})();
