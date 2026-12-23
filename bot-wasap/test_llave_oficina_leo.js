'use strict';
/**
 * Llave de la Oficina para Leo (deploy/oracle/llave_oficina_leo.sh, Johan 21 dic 2026).
 * Prueba SIN servidor: Docker, PM2 y la API son falsos (scripts que anotan lo que se les pide) y las carpetas del
 * "servidor" están en una carpeta temporal. Revisa: crea la llave una sola vez, recrea la API solo si no la tiene,
 * le pone a Leo la misma llave sin tocar sus otras líneas, no reinicia nada en la segunda corrida y no muestra la llave.
 * Uso: node test_llave_oficina_leo.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'deploy', 'oracle', 'llave_oficina_leo.sh');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'llave-oficina-'));
let failures = 0;
function check(ok, label) { console.log(`${ok ? '✅' : '❌'} ${label}`); if (!ok) failures++; }
const w = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const r = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');

const BIN = path.join(T, 'bin');
const CALLS = path.join(T, 'calls.log');
const API_ENV = path.join(T, 'api_env');    // variables con las que "arrancó" el contenedor lion-api
const STACK = path.join(T, 'home', 'lion-stack');
const LEO_ENV = path.join(T, 'home', 'saas-bot', 'bot-wasap', '.env.finance');
// docker compose up -d lion-api "recrea" el contenedor con la llave que tenga el .env del stack en ese momento.
w(path.join(BIN, 'docker'), `#!/bin/bash
echo "docker $*" >> ${CALLS}
if [ "$1" = compose ] && [ "$2" = ps ]; then echo cid123; exit 0; fi
if [ "$1" = compose ] && [ "$2" = up ]; then grep '^LION_OFFICE_TOKEN=' ${STACK}/.env > ${API_ENV}; exit 0; fi
if [ "$1" = inspect ]; then echo PATH=/usr/bin; [ -f ${API_ENV} ] && cat ${API_ENV}; exit 0; fi
exit 0
`);
w(path.join(BIN, 'pm2'), `#!/bin/bash\necho "pm2 $*" >> ${CALLS}\nexit 0\n`);
w(path.join(BIN, 'curl'), `#!/bin/bash\necho '{"status":"UP"}'\nexit 0\n`);
for (const f of ['docker', 'pm2', 'curl']) fs.chmodSync(path.join(BIN, f), 0o755);

function correr(extra = {}) {
    fs.rmSync(CALLS, { force: true });
    const res = spawnSync('bash', [SCRIPT], {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${BIN}:${process.env.PATH}`, HOME: path.join(T, 'home'), STACK, LEO_ENV, DOCKER: 'docker', ESPERA_SALUD: '1', ...extra }
    });
    return { code: res.status, out: `${res.stdout}${res.stderr}`, calls: r(CALLS) };
}
const tokenDe = (f) => ((r(f).match(/^LION_OFFICE_TOKEN=(.*)$/m) || [])[1] || '');

// Sin stack: no toca nada.
let res = correr();
check(res.code === 1 && /FALTA el stack/.test(res.out), 'sin el stack instalado avisa y no toca nada');

w(path.join(STACK, 'docker-compose.yml'), 'services: {}\n');
w(path.join(STACK, '.env'), 'POSTGRES_PASSWORD=secreto-postgres\nPUBLIC_HOST=1-2-3-4.sslip.io\n');
w(LEO_ENV, 'BUSINESS_KEY=finance\r\nTELEGRAM_TOKEN=llave-de-leo\r\nLION_OFFICE_TOKEN=corta\r\n');

// Primera corrida: crea la llave, recrea la API y le pone la llave a Leo.
res = correr();
const token = tokenDe(path.join(STACK, '.env'));
check(res.code === 0 && /LISTO_LLAVE_OFICINA/.test(res.out), 'primera corrida termina en LISTO_LLAVE_OFICINA');
check(/^oficina-[0-9a-f]{48}$/.test(token), 'crea una llave de la oficina larga y al azar');
check(r(path.join(STACK, '.env')).includes('POSTGRES_PASSWORD=secreto-postgres'), 'no toca las otras líneas del .env del stack');
check(/compose up -d lion-api/.test(res.calls), 'recrea la API porque no tenía la llave');
check(tokenDe(API_ENV) === token, 'la API queda con la misma llave');
check(tokenDe(LEO_ENV).trim() === token, 'Leo queda con la misma llave (la corta se cambia)');
check((r(LEO_ENV).match(/^LION_OFFICE_TOKEN=/gm) || []).length === 1, 'Leo queda con una sola línea de llave');
check(r(LEO_ENV).includes('TELEGRAM_TOKEN=llave-de-leo'), 'no toca las otras líneas de Leo');
check(/pm2 restart bot-finance-telegram/.test(res.calls), 'reinicia Leo para que lea la llave');
check(!res.out.includes(token) && !res.out.includes('secreto-postgres'), 'nunca muestra la llave ni otras claves en pantalla');

// Segunda corrida: todo ya está, no reinicia nada.
res = correr();
check(res.code === 0 && /LISTO_LLAVE_OFICINA/.test(res.out), 'segunda corrida también termina bien');
check(tokenDe(path.join(STACK, '.env')) === token, 'no cambia una llave que ya sirve');
check(!/compose up/.test(res.calls), 'no recrea la API si ya tiene la llave');
check(!/pm2 restart/.test(res.calls), 'no reinicia Leo si ya tiene la llave');

// Leo no está en el servidor: no falla.
fs.rmSync(LEO_ENV);
res = correr();
check(res.code === 0 && /Leo no está en este servidor/.test(res.out), 'si Leo no está en el servidor, no lo toca y termina bien');

// La API no responde después de recrearla: falla con mensaje claro.
fs.rmSync(API_ENV);
w(path.join(BIN, 'curl'), '#!/bin/bash\nexit 7\n');
fs.chmodSync(path.join(BIN, 'curl'), 0o755);
res = correr();
check(res.code !== 0 && /la API no respondió/.test(res.out) && !/LISTO_LLAVE_OFICINA/.test(res.out), 'si la API no responde, falla y no dice LISTO');

fs.rmSync(T, { recursive: true, force: true });
console.log(failures ? `\n${failures} prueba(s) fallaron` : '\nTodas las pruebas de la llave de la oficina pasaron');
process.exit(failures ? 1 : 0);
