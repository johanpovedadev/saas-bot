'use strict';
// Resumen de Bri con mensajes respondidos ayer y en 7 días, y avisos a los dos números (16 dic 2026).
const fs = require('fs'); const os = require('os'); const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conteo-'));
process.env.BUSINESS_KEY = 'pilates_clientas';
process.env.CONVERSATION_DB_PATH = path.join(dir, 'conv.db');
process.env.SETTINGS_STORE_PATH = path.join(dir, 'settings.json');
let passed = 0, failed = 0;
const check = (ok, name) => { if (ok) { passed++; console.log(`  ✅ ${name}`); } else { failed++; console.log(`  ❌ ${name}`); } };

console.log('Config de Bri');
process.env.LION_DATOS_PRIVADOS_DIR = process.env.LION_DATOS_PRIVADOS_DIR || path.join(__dirname, 'test_fixtures', 'datos_privados'); // números inventados de dueñas y pedidos
const cfg = require('./config/datosPrivados').leerConfigNegocio(path.join(__dirname, 'config/businesses/pilates_clientas.json'));
check(cfg.business_admin_jids.includes('573000001202@c.us') && cfg.business_admin_jids.includes('573000001207@c.us'), 'avisos al número de siempre (302) y al de Bri (300 000 1207)');

console.log('Conteo de mensajes respondidos');
const { startOfBogotaDay } = require('./services/dailySummaryScheduler');
const now = new Date('2026-12-16T12:00:00Z'); // 7 a. m. en Colombia
const hoy0 = startOfBogotaDay(now);
check(new Date(hoy0).toISOString() === '2026-12-16T05:00:00.000Z', 'medianoche de Colombia bien calculada');
const store = require('./services/conversationStore').forBusiness('pilates_clientas');
const DAY = 86400000;
const put = (ts, jid, fromMe, kind = 'msg') => store.record({ ts, jid, fromMe, text: 'x', kind });
put(hoy0 - 2 * 3600e3, '111@lid', true);            // ayer 10 p. m.: respuesta a una clienta
put(hoy0 - 2 * 3600e3, '111@lid', true);
put(hoy0 - 3 * 3600e3, '573001112222@c.us', true);  // ayer: otra clienta
put(hoy0 - 3 * 3600e3, '573001112222@c.us', false); // lo que escribió ella no cuenta
put(hoy0 - 1 * 3600e3, '573000001202@c.us', true);  // aviso a la dueña: no cuenta
put(hoy0 - 3 * DAY, '222@lid', true);               // hace 3 días: solo en la semana
put(hoy0 - 9 * DAY, '333@lid', true);               // hace 9 días: fuera
put(hoy0 + 3600e3, '444@lid', true);                // hoy: no es "ayer"
const admins = ['573000001202@c.us'];
const ayer = store.replyStats(hoy0 - DAY, hoy0, admins);
const semana = store.replyStats(hoy0 - 7 * DAY, hoy0, admins);
check(ayer.messages === 3 && ayer.chats === 2, `ayer: 3 mensajes en 2 chats (salió ${ayer.messages}/${ayer.chats})`);
check(semana.messages === 4 && semana.chats === 3, `7 días: 4 mensajes en 3 chats (salió ${semana.messages}/${semana.chats})`);

console.log('Texto del resumen');
const ns = require('./services/notificationService');
let sent = [];
const sock = { sendMessage: async (to, m) => { sent.push([to, typeof m === 'string' ? m : (m && m.text)]); return {}; } };
ns.notifyDailySummary(sock, { lastSent: {} }, { respondidas: 0, pendientes: 0, conteo: { ayer, semana } }).then(() => {
    const txt = (sent[0] || [])[1] || ''; if (!/Ayer/.test(txt)) console.log('TXT:', JSON.stringify(sent).slice(0,400));
    check(/Ayer\* respondí 3 mensajes en 2 chats/.test(txt) && /Últimos 7 días\*: 4 mensajes en 3 chats/.test(txt), 'el resumen dice cuántos respondió ayer y en la semana');
    check(!/Respondí en 0/.test(txt), 'ya no dice "Respondí en 0 conversaciones" a las 7 a. m.');
    check(sent.length === 2 && sent.some(s => s[0] === '573000001207@c.us'), 'el resumen le llega a los dos números');
    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
}).catch((e) => { console.log('ERROR', e.message); process.exit(1); });
