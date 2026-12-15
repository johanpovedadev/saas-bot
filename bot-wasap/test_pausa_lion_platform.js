'use strict';
// Apagar/prender el bot desde Lion Platform sin matar el proceso (14 dic 2026). Sin WhatsApp ni red externa.
const fs = require('fs'); const os = require('os'); const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pausa-'));
process.env.BOT_PAUSE_STORE_PATH = path.join(dir, 'bot_pausa.json');
process.env.BUSINESS_KEY = process.env.BUSINESS_KEY || 'pilates_clientas';
let passed = 0, failed = 0;
const check = (ok, name) => { if (ok) { passed++; console.log(`  ✅ ${name}`); } else { failed++; console.log(`  ❌ ${name}`); } };

const bp = require('./services/botPause');
console.log('Interruptor');
check(bp.isPaused('bri') === false, 'por defecto el bot está prendido');
bp.setPaused('bri', true, 'johan');
check(bp.isPaused('bri') === true && bp.getState('bri').by === 'johan', 'se apaga y queda quién lo apagó');
check(bp.isPaused('heladeria') === false, 'apagar a Bri NO apaga la heladería');
check(JSON.parse(fs.readFileSync(process.env.BOT_PAUSE_STORE_PATH, 'utf8')).bri.paused === true, 'queda guardado en disco (sobrevive reinicios)');
bp.setPaused('bri', false);
check(bp.isPaused('bri') === false, 'se vuelve a prender');

console.log('Código');
const src = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
check(/\/bot\/pause' && req\.method === 'POST'/.test(src('lion-status-server.js')) && /paused_must_be_boolean/.test(src('lion-status-server.js')), 'Lion Platform lo apaga/prende por POST /bot/pause (con token)');
check(/paused: botPause\.isPaused\(businessSlug\)/.test(src('lion-status-server.js')), '/status dice si está apagado');
check(/botPause'\)\.isPaused\(process\.env\.BUSINESS_KEY\)/.test(src('handlers/handler.js')) && /logIncomingMessage\(jid, text, null\)/.test(src('handlers/handler.js')), 'apagado no responde, pero el mensaje se registra para verlo en Lion Platform');
check(/!isAdminJid\(jid\) && require\('\.\/botPause'\)\.isPaused/.test(src('services/bot_core.js')), 'apagado no le escribe a clientas (campañas y recordatorios incluidos); a admins sí');

(async () => {
    console.log('say() con el bot apagado');
    const core = require('./services/bot_core');
    bp.setPaused(process.env.BUSINESS_KEY, true);
    let sent = 0;
    const sock = { sendMessage: async () => { sent++; return {}; }, sendStateTyping: async () => {}, sendPresenceAvailable: async () => {} };
    const r = await core.say(sock, '573001112222@c.us', 'hola', { lastSent: {} });
    check(r === null && sent === 0, 'a una clienta: no sale nada');
    bp.setPaused(process.env.BUSINESS_KEY, false);
    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})();
