'use strict';
/**
 * Cada bot de Evolution en su propio contenedor (Johan, 22 dic 2026: "cada uno va a ir en su docker").
 * Revisa la plantilla de Docker y el script que la prende, sin Docker ni Evolution (no se arranca nada) y sin IA.
 * Uso: node test_bot_evolution_docker.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const COMPOSE = path.join(ROOT, 'deploy', 'oracle', 'stack', 'docker-compose.bot-evolution.yml');
const SCRIPT = path.join(ROOT, 'deploy', 'oracle', 'bot_evolution.sh');

let passed = 0;
function ok(cond, name) { assert.ok(cond, name); passed++; console.log(`  ✓ ${name}`); }

try {
    const yml = fs.readFileSync(COMPOSE, 'utf8');
    const body = yml.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
    console.log('1. plantilla: un bot, un contenedor');
    ok((body.match(/^ {2}[a-z][\w-]*:\s*$/gm) || []).length === 1, 'un solo servicio por archivo (el proyecto -p separa cada bot)');
    ok(/WA_TRANSPORT:\s*evolution/.test(body), 'el contenedor corre el motor Evolution');
    ok(/network_mode:\s*host/.test(body), 'red del servidor: llega a Evolution en 127.0.0.1:8090');
    ok(/BUSINESS_KEY:\s*\$\{EVO_BOT_KEY:\?/.test(body) && /EVOLUTION_INSTANCE:\s*\$\{EVO_BOT_INSTANCE:\?/.test(body) && /LION_STATUS_PORT:\s*\$\{EVO_BOT_PORT:\?/.test(body), 'clave, instancia y puerto obligatorios (sin ellos no arranca)');
    ok(!/CHROME_PATH|chromium|shm_size|WA_PAIR_PHONE/.test(body), 'sin Chrome ni vinculación por el bot');
    ok(/mem_limit:\s*256m/.test(body), 'límite de memoria de 256 MB');
    ok(!/[A-Za-z0-9]{32,}/.test(body), 'sin claves escritas en el archivo');

    console.log('2. script');
    ok(spawnSync('bash', ['-n', SCRIPT]).status === 0, 'bash -n: sin errores de escritura');
    const sh = fs.readFileSync(SCRIPT, 'utf8');
    ok(/-p "\$PROJ"/.test(sh) && /PROJ="lion-evo-\$CLAVE"/.test(sh), 'cada bot es su propio proyecto de Docker: lion-evo-<clave>');
    ok(/check-ports\.js" --new "\$PORT"/.test(sh) && /ss -ltnp/.test(sh), 'revisa que el puerto esté registrado y libre');
    ok(!/echo .*\$(K|HOOK|EVO_BOT_TOKEN)\b/.test(sh.replace(/>> "\$ENVF"/g, '')), 'no imprime claves');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'evo-docker-'));
    fs.mkdirSync(path.join(home, 'lion-stack'));
    const run = (...args) => spawnSync('bash', [SCRIPT, ...args], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
    ok(run().status === 64, 'sin datos: muestra cómo se usa y no hace nada');
    ok(run('Mala Clave', 'x', '8104').status === 64, 'clave inválida: no sigue');
    ok(run('prueba', 'x', '80').status === 64, 'puerto inválido: no sigue');
    for (const k of ['heladeria', 'pilates_clientas', 'finance']) {
        const r = run(k, 'x', '8104');
        ok(r.status === 78 && /no lo duplico/.test(r.stdout), `${k}: se niega (ya corre en su contenedor de siempre)`);
    }
    fs.rmSync(home, { recursive: true, force: true });

    console.log(`\n✅ test_bot_evolution_docker: ${passed} comprobaciones OK`);
    process.exit(0);
} catch (e) {
    console.error('\n❌ test_bot_evolution_docker falló:', e && e.stack ? e.stack : e);
    process.exit(1);
}
