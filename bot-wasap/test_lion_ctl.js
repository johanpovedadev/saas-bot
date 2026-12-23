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
 ps) if [ "$2" = "-aq" ]; then echo a1; else echo lion-evolution; echo lion-bri-bri-bot-1; echo lion-stack-postgres-1; fi;;
 exec) printf 'Bri Pilates (agente)|http://localhost:8098|tok-bri\nService Store VIP|http://localhost:8099|tok-313\nPescadería Bot|http://localhost:8095|tok-pes\n';;
 inspect) echo "/lion-bri-bri-bot-1|2|running|2026-12-06T05:00:00"; echo "/lion-evolution|0|running|2026-12-05T01:00:00";;
 stats) echo "lion-bri-bri-bot-1|300MiB / 1GiB|29%|1%";;
 logs) echo "linea normal"; echo "LION_STATUS_TOKEN=secreto123"; echo "[freno-bots] chat 57300 silenciado 12 h: x"; echo "[estados] publicado 01.jpg";;
 restart) echo "$2";;
esac`);
fake('curl', `case "$*" in
 *8098/leads*) echo '{"ok":true,"leads":[{"lastActivityAt":"'$(date -u +%Y-%m-%dT%H:%M:%SZ)'","intentionLevel":"HIGH"},{"lastActivityAt":"2020-01-01T00:00:00Z"}]}';;
 *8099/leads*) echo 'no json';;
 *8095/leads*) echo '';;
 *) echo '[{"name":"johan313","connectionStatus":"open","ownerJid":"573138777115@s.whatsapp.net"}]';;
esac`);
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

const ayer = new Date(Date.now() - 864e5); const dia = `${ayer.getFullYear()}-${String(ayer.getMonth() + 1).padStart(2, '0')}-${String(ayer.getDate()).padStart(2, '0')}`;
fs.mkdirSync(path.join(home, 'lion-stack/saas-bot/bot-wasap/logs'), { recursive: true });
fs.writeFileSync(path.join(home, 'lion-stack/saas-bot/bot-wasap/logs/ai-usage-historial-heladeria.json'), JSON.stringify([{ day: dia, calls: 120, costUsd: 0.21 }]));
fs.writeFileSync(calls, '');
r = run('resumen');
let res = {};
try { res = JSON.parse(r.out.trim().split('\n').pop()); } catch (_) {}
const bri = (res.bots || []).find((b) => /Bri/.test(b.bot)) || {};
check(bri.chats_24h === 1 && bri.interes_alto === 1 && bri.total === 2, 'resumen: cuenta solo los chats de las últimas 24 h por bot');
check(((res.bots || []).find((b) => /Service/.test(b.bot)) || {}).error === 'no respondió', 'resumen: un bot que no responde no tumba el parte');
check(res.frenos_bot_contra_bot >= 1 && res.estados_publicados >= 1, 'resumen: cuenta frenos bot contra bot y estados publicados');
check(!/tok-bri|tok-313|tok-pes/.test(r.out), 'resumen: nunca imprime los tokens de los bots');
const pes = (res.bots || []).find((b) => /Pescader/.test(b.bot)) || {};
check(pes.apagado === true && !pes.error, 'resumen: un bot apagado a propósito (bots_apagados.txt) sale como apagado, no como alarma');
const hel = (res.ia || []).find((x) => x.negocio === 'heladeria') || {};
check(hel.ayer_usd === 0.21 && hel.ayer_llamadas === 120, 'resumen: costo de IA de ayer por negocio (del historial de geminiGuard)');

// Parte del día una sola vez: con dos Jarvis prendidos, solo el primero toma el turno del día.
r = run('turno-parte');
let t1 = {}; try { t1 = JSON.parse(r.out.trim()); } catch (_) {}
r = run('turno-parte');
let t2 = {}; try { t2 = JSON.parse(r.out.trim()); } catch (_) {}
check(t1.ok && t1.turno === true && t2.ok && t2.turno === false && t1.dia === t2.dia, 'turno-parte: el primero del día manda el parte, el segundo no');

// Bandeja de publicaciones de AgentVents: solo nombres simples y redes de la lista.
fs.mkdirSync(path.join(home, 'agentvents/scripts'), { recursive: true });
fs.writeFileSync(path.join(home, 'agentvents/scripts/publicar.js'), 'console.log(JSON.stringify({ ok: true, args: process.argv.slice(2) }));');
r = run('publicaciones', 'lista');
check(/"args":\["lista"\]/.test(r.out), 'publicaciones: lista la bandeja de AgentVents');
r = run('publicaciones', 'publicar', '01_caso_bri.jpg', 'instagram,linkedin');
check(/"args":\["publicar","01_caso_bri.jpg","instagram,linkedin"\]/.test(r.out), 'publicaciones: publica en las redes pedidas');
r = run('publicaciones', 'publicar', '../../.env');
check(r.code !== 0 && /nombre de archivo inválido/.test(r.out), 'publicaciones: no deja pedir archivos fuera de la bandeja (../../.env)');
r = run('publicaciones', 'publicar', 'a.jpg', 'tiktok;rm');
check(r.code !== 0 && /redes inválidas/.test(r.out), 'publicaciones: redes fuera de la lista, rechazadas');

console.log(`\n${passed} pasaron, ${failed} fallaron`);
process.exit(failed ? 1 : 0);
