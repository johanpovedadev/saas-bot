'use strict';
/**
 * lion-ctl.sh (las "manos" de Jarvis en Oracle, dic 2026): solo hace lo de su lista y nunca deja pasar órdenes raras.
 * Corre el script real con docker/pm2/curl/sudo FALSOS (no toca ningún servidor).
 * Uso: node test_lion_ctl.js
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

let passed = 0;
let failed = 0;
function check(cond, label) { if (cond) { passed++; console.log(`  ✅ ${label}`); } else { failed++; console.log(`  ❌ ${label}`); } }

const CTL = path.join(__dirname, '..', 'deploy', 'oracle', 'lion-ctl.sh');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lionctl-'));
const bin = path.join(tmp, 'bin');
const home = path.join(tmp, 'home');
const calls = path.join(tmp, 'calls.log');
fs.mkdirSync(bin);
fs.mkdirSync(path.join(home, 'lion-stack'), { recursive: true });
fs.writeFileSync(path.join(home, 'lion-stack', '.env.evolution'), 'AUTHENTICATION_API_KEY=x\n');
const fake = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/bash\necho "${name} $*" >> ${calls}\n${body}\n`, { mode: 0o755 });
fake('sudo', 'if [ "$1" = grep ]; then shift; exec grep "$@"; fi\n"$@"');
fake('docker', `case "$1" in
 ps) if [ "$2" = "-aq" ]; then echo a1; else echo lion-evolution; echo lion-bri-bri-bot-1; fi;;
 inspect) echo "/lion-bri-bri-bot-1|2|running|2026-12-06T05:00:00"; echo "/lion-evolution|0|running|2026-12-05T01:00:00";;
 stats) echo "lion-bri-bri-bot-1|300MiB / 1GiB|29%|1%";;
 logs) echo "linea normal"; echo "LION_STATUS_TOKEN=secreto123"; echo "otra linea";;
 restart) echo "$2";;
esac`);
fake('curl', 'echo \'[{"name":"johan313","connectionStatus":"open","ownerJid":"573138777115@s.whatsapp.net"}]\'');
fake('pm2', 'echo \'[{"name":"bot-finance-telegram","pm2_env":{"status":"online","restart_time":3}},{"name":"agentvents-ventas","pm2_env":{"status":"stopped","cron_restart":"10 8 * * 1","exit_code":0}}]\'');

function run(...args) {
    try {
        return { code: 0, out: execFileSync('bash', [CTL, ...args], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: home }, encoding: 'utf8' }) };
    } catch (e) { return { code: e.status, out: String(e.stdout || '') }; }
}

console.log('\n🕹️ lion-ctl (manos de Jarvis)\n');
let r = run('estado');
let d = {};
try { d = JSON.parse(r.out.trim().split('\n').pop()); } catch (_) {}
check(d.ok && d.contenedores.length === 2 && d.whatsapp[0].instancia === 'johan313' && d.whatsapp[0].numero === '7115', 'estado: contenedores y WhatsApp en JSON (número recortado a 4 cifras)');
check(d.pm2 && d.pm2[0].nombre === 'bot-finance-telegram', 'estado: Leo (PM2) incluido');
check(d.pm2 && d.pm2[1].horario === '10 8 * * 1' && d.pm2[1].salida === 0, 'estado: tareas con horario (AgentVents) traen su horario y cómo terminaron');
check(!/apikey|x\b/.test(JSON.stringify(d.whatsapp)), 'estado: no expone la clave de Evolution');
r = run('rm', '-rf', '/');
check(r.code !== 0 && /orden no permitida/.test(r.out), 'orden fuera de la lista: rechazada');
r = run('reiniciar', 'ssh');
check(r.code !== 0 && /servicio no permitido/.test(r.out), 'reiniciar un servicio que no está en la lista: rechazado');
fs.writeFileSync(calls, '');
r = run('reiniciar', 'bri');
check(r.code === 0 && /"ok":true/.test(r.out) && /docker restart lion-bri-bri-bot-1/.test(fs.readFileSync(calls, 'utf8')), 'reiniciar bri: reinicia SOLO su contenedor');
r = run('logs', 'bri', '9999');
check(/linea normal/.test(r.out) && !/secreto123/.test(r.out), 'logs: muestra el registro sin secretos');
r = run('vincular', 'a;b', 'qr');
check(r.code !== 0 && /instancia inválida/.test(r.out), 'vincular: nombre de instancia raro rechazado');

console.log(`\n${passed} pasaron, ${failed} fallaron`);
process.exit(failed ? 1 : 0);
