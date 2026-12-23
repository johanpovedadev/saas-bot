'use strict';
// 14 dic 2026 (bot de Bri): avisos técnicos a la dueña, pregunta de domicilios a un negocio de servicios, pendientes
// de prueba en su resumen y el resumen técnico repetido 7 veces. Sin red ni WhatsApp.
const fs = require('fs'); const os = require('os'); const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bri-avisos-'));
process.env.WAITING_HUMAN_STORE_PATH = path.join(dir, 'waiting.json');
let passed = 0, failed = 0;
const check = (ok, name) => { if (ok) { passed++; console.log(`  ✅ ${name}`); } else { failed++; console.log(`  ❌ ${name}`); } };

console.log('Config de Bri');
process.env.LION_DATOS_PRIVADOS_DIR = process.env.LION_DATOS_PRIVADOS_DIR || path.join(__dirname, 'test_fixtures', 'datos_privados'); // números inventados de dueñas y pedidos
const cfg = require('./config/datosPrivados').leerConfigNegocio(path.join(__dirname, 'config/businesses/pilates_clientas.json'));
check(Array.isArray(cfg.system_admin_jids) && cfg.system_admin_jids.length === 0, 'lo técnico (STARTUP TIMEOUT, RESUMEN DEL DIA) ya no va al WhatsApp de Bri');
check(cfg.business_admin_jids.includes('573000001202@c.us'), 'los avisos de clientas sí siguen llegándole a Bri');

console.log('Preguntas según el tipo de negocio');
const { getFieldsForTenant } = require('./config/onboardingQuestions');
const srv = getFieldsForTenant('SERVICE');
check(!srv.some(f => /domicilio/i.test(f.question)), 'a un negocio de servicios no se le pregunta por domicilios');
check(!srv.some(f => f.key === 'devoluciones'), 'ni por devoluciones de productos');
check(srv.some(f => f.key === 'pagos' && /cancela una clase/.test(f.question)), 'la de pagos se adapta (clases canceladas)');
const prod = getFieldsForTenant('PRODUCTS');
check(prod.some(f => /domicilio/i.test(f.question)) && prod.some(f => f.key === 'devoluciones'), 'a la heladería/productos le quedan igual');

console.log('Pendientes viejos y de prueba');
const store = require('./services/waitingHumanStore');
const { limpiarPendientesViejos } = require('./services/dailySummaryScheduler');
const now = Date.now();
store.markWaiting('bri', '573000990701@c.us', 'prueba');
store.markWaiting('bri', '573001112222@c.us', 'real de hoy');
const all = JSON.parse(fs.readFileSync(process.env.WAITING_HUMAN_STORE_PATH, 'utf8'));
all.bri.push({ jid: '573003334444@c.us', reason: 'vieja', since: now - 30 * 86400e3 });
fs.writeFileSync(process.env.WAITING_HUMAN_STORE_PATH, JSON.stringify(all));
check(limpiarPendientesViejos('bri', { now }) === 2, 'quita el número de prueba y el de hace 30 días');
const left = store.listWaiting('bri').map(p => p.jid);
check(left.length === 1 && left[0] === '573001112222@c.us', 'deja la conversación real de hoy');

console.log('Resumen técnico de las 20:00');
const hm = require('./services/healthMonitor');
hm.scheduleDailySummary(); hm.scheduleDailySummary(); hm.scheduleDailySummary();
check(hm._dailyTimerActive() === true, 'aunque se reconecte 3 veces, queda UN solo temporizador');
hm.stop();
check(hm._dailyTimerActive() === false, 'stop() lo apaga');
const src = fs.readFileSync(require.resolve('./services/healthMonitor.js'), 'utf8');
check(/_dailySentDay !== day/.test(src), 'como mucho un resumen por día');

console.log('Saludo de inicio');
const idx = fs.readFileSync(require.resolve('./index.js'), 'utf8');
check(/sysAdmins\.includes\(resolved\)/.test(idx), '"el bot se ha iniciado con exito" solo va a admins de sistema, no a la dueña');

console.log(`\n${passed} pasaron, ${failed} fallaron`);
process.exit(failed ? 1 : 0);
