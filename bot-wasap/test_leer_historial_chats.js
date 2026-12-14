'use strict';
// Buzón para leer el historial de chats del WhatsApp conectado (14 dic 2026). Cliente de WhatsApp simulado.
const fs = require('fs'); const os = require('os'); const path = require('path');
const X = require('./services/chatHistoryExport');
let passed = 0, failed = 0;
const check = (ok, name) => { if (ok) { passed++; console.log(`  ✅ ${name}`); } else { failed++; console.log(`  ❌ ${name}`); } };
const NOW = Date.parse('2026-12-14T23:00:00Z');
const sec = (daysAgo) => Math.floor((NOW - daysAgo * 86400e3) / 1000);
let sent = 0, seen = 0;
const chat = (id, name, ts, msgs, isGroup = false) => ({ id: { _serialized: id }, name, isGroup, timestamp: ts,
    fetchMessages: async ({ limit }) => msgs.slice(-limit), sendMessage: async () => { sent++; }, sendSeen: async () => { seen++; } });
const client = { getChats: async () => [
    chat('573001112222@c.us', 'Laura', sec(1), [
        { timestamp: sec(120), fromMe: false, body: 'muy viejo', type: 'chat' },
        { timestamp: sec(8), fromMe: false, body: 'Hola Bri, ¿el lunes 6 pm?', type: 'chat' },
        { timestamp: sec(8), fromMe: true, body: 'Listo, te agendo', type: 'chat' }]),
    chat('12345@g.us', 'Grupo', sec(1), [{ timestamp: sec(1), fromMe: false, body: 'grupo', type: 'chat' }], true),
    chat('573003334444@c.us', 'Vieja', sec(200), [{ timestamp: sec(200), fromMe: false, body: 'x', type: 'chat' }]),
], sendMessage: async () => { sent++; } };

(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hist-'));
    console.log('Sin pedido no hace nada');
    check(await X.atenderPedido(client, { dataDir: dir, businessKey: 'bri', now: NOW, logger: { info() {} } }) === false, 'sin archivo de pedido, no lee nada');

    console.log('Con pedido');
    fs.mkdirSync(path.join(dir, 'pedidos'), { recursive: true });
    fs.writeFileSync(X.pedidoPath(dir, 'bri'), JSON.stringify({ dias: 90 }));
    check(await X.atenderPedido(client, { dataDir: dir, businessKey: 'bri', now: NOW, logger: { info() {} } }) === true, 'atiende el pedido');
    check(!fs.existsSync(X.pedidoPath(dir, 'bri')), 'borra el pedido (se atiende una sola vez)');
    const out = JSON.parse(fs.readFileSync(X.exportPath(dir, 'bri'), 'utf8'));
    check(out.chats.length === 1 && out.chats[0].nombre === 'Laura', 'solo chats de personas con movimiento reciente (sin grupos ni viejos)');
    check(out.chats[0].mensajes.length === 2, 'deja fuera los mensajes de hace más de 90 días');
    check(out.chats[0].mensajes[1].deBri === true && /agendo/.test(out.chats[0].mensajes[1].texto), 'marca qué escribió Bri y qué la clienta');
    check(sent === 0 && seen === 0, 'NUNCA envía mensajes ni marca como leído');

    console.log('index.js');
    const src = fs.readFileSync(require.resolve('./index.js'), 'utf8');
    check(/startChatHistoryExport\(sock/.test(src), 'el bot arranca el buzón al conectar');
    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})();
