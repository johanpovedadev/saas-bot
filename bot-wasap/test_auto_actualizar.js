'use strict';
/**
 * Actualización automática del servidor (deploy/oracle/auto_actualizar.sh, Johan 27 nov 2026).
 * Prueba de punta a punta SIN internet ni servidor: un GitHub falso (servidor HTTP local que da la "huella" y el
 * tarball), Docker y PM2 falsos (scripts que anotan lo que se les pide) y carpetas falsas de la heladería, Leo y
 * AGentVents. Revisa: aplica lo nuevo sin tocar .env ni datos, no repite, no sube código con errores ni cambios de
 * dependencias, y vuelve atrás si el bot no arranca.
 * Uso: node test_auto_actualizar.js
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'deploy', 'oracle', 'auto_actualizar.sh');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-act-'));
let failures = 0;
function check(ok, label) { console.log(`${ok ? '✅' : '❌'} ${label}`); if (!ok) failures++; }
const w = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const r = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);

// --- "GitHub" falso: versiones de saas-bot por huella ---------------------------------------------------------------
const repo = { sha: 'a'.repeat(40), tarballs: {} };
function makeVersion(sha, files) {
    const dir = path.join(T, 'src', sha, 'saas-bot-x');
    for (const [f, s] of Object.entries(files)) w(path.join(dir, f), s);
    const tgz = path.join(T, 'src', `${sha}.tgz`);
    execFileSync('tar', ['-czf', tgz, '-C', path.join(T, 'src', sha), 'saas-bot-x']);
    repo.tarballs[sha] = tgz;
}
// El cartero de avisos y Telegram, falsos (21 dic 2026): anotan lo que les llega.
const recibidos = { cartero: [], telegram: [] };
const server = http.createServer((req, res) => {
    if (req.method === 'POST' && (req.url === '/aviso' || /^\/bot[^/]+\/sendMessage$/.test(req.url))) {
        let b = '';
        req.on('data', (c) => { b += c; });
        req.on('end', () => {
            if (req.url === '/aviso') { recibidos.cartero.push({ body: JSON.parse(b), llave: req.headers['x-cartero'] }); return res.end('{"ok":true,"resultado":"en-cola"}'); }
            recibidos.telegram.push(decodeURIComponent(b.replace(/\+/g, ' ')));
            return res.end('{"ok":true}');
        });
        return;
    }
    if (req.url.startsWith('/repos/johanpovedadev/saas-bot/commits/develop')) return res.end(repo.sha);
    if (req.url.startsWith('/repos/johanpovedadev/saas-bot/commits/')) return res.end(JSON.stringify({ commit: {}, message: 'x' }) + '\n  "message": "Merge #999: arreglo de prueba",');
    const m = req.url.match(/^\/johanpovedadev\/saas-bot\/tar\.gz\/(\w+)$/);
    if (m && repo.tarballs[m[1]]) return fs.createReadStream(repo.tarballs[m[1]]).pipe(res);
    res.statusCode = 404; res.end('no');
});

// --- Docker, PM2 y sudo falsos ----------------------------------------------------------------------------------------
const BIN = path.join(T, 'bin');
const CALLS = path.join(T, 'calls.log');
const HEALTH = path.join(T, 'heladeria_viva');
const NAMES = path.join(T, 'contenedores');   // los demás bots que comparten el código (Bri, escuchas)
const DEAD = path.join(T, 'muerto');          // nombre de un contenedor que no arranca
w(path.join(BIN, 'docker'), `#!/bin/bash\necho "docker $*" >> ${CALLS}
if [[ "$*" == *"ps --status running"* ]]; then [ -f ${HEALTH} ] && echo abc123; exit 0; fi
if [ "$1" = ps ] && [[ "$*" == *"--format"* ]]; then [ -f ${NAMES} ] && cat ${NAMES}; exit 0; fi
if [ "$1" = inspect ]; then if [ -f ${DEAD} ] && grep -qx "\${@: -1}" ${DEAD}; then echo false; else echo true; fi; exit 0; fi
exit 0\n`);
w(path.join(BIN, 'pm2'), `#!/bin/bash\necho "pm2 $*" >> ${CALLS}\nif [ "$1" = jlist ]; then echo '[{"name":"bot-finance-telegram","pm2_env":{"status":"online"}}]'; fi\nexit 0\n`);
fs.chmodSync(path.join(BIN, 'docker'), 0o755); fs.chmodSync(path.join(BIN, 'pm2'), 0o755);

// --- Carpetas del "servidor" ------------------------------------------------------------------------------------------
const PKG = JSON.stringify({ name: 'bot', dependencies: { axios: '^1.7.0', 'whatsapp-web.js': '^1.26.0' } });
const PKG_NUEVA_DEP = JSON.stringify({ name: 'bot', dependencies: { axios: '^1.7.0', 'whatsapp-web.js': '^1.26.0', sharp: '^0.33.0' } });
const HOME = path.join(T, 'home');
const STACK = path.join(HOME, 'lion-stack');
const HEL = path.join(STACK, 'saas-bot');
const LEO = path.join(HOME, 'saas-bot');
for (const tree of [HEL, LEO]) {
    w(path.join(tree, 'bot-wasap/index.js'), 'console.log("v0");\n');
    w(path.join(tree, 'bot-wasap/package-lock.json'), '{"v":1}');
    w(path.join(tree, 'bot-wasap/package.json'), PKG);
    w(path.join(tree, 'bot-wasap/.env'), 'GEMINI_API_KEY=secreta');
    w(path.join(tree, 'bot-wasap/data/sesion.db'), 'DATOS-REALES');
    w(path.join(tree, 'bot-wasap/node_modules/x/index.js'), 'module.exports=1;');
}
w(path.join(STACK, 'docker-compose.yml'), 'services: {}\n');

// El script corre aparte (async): si se corriera con spawnSync, el GitHub falso de este mismo proceso no podría responder.
function run(extra = {}) {
    fs.rmSync(CALLS, { force: true });
    return new Promise((resolve) => {
        const child = spawn('bash', [SCRIPT], {
        env: {
            PATH: `${BIN}:${process.env.PATH}`, HOME,
            AUTO_GITHUB_API: `http://127.0.0.1:${server.address().port}`,
            AUTO_CODELOAD: `http://127.0.0.1:${server.address().port}`,
            AUTO_WAIT_HEALTH: '0', AUTO_SUDO: '', AUTO_AGENTVENTS: path.join(HOME, 'no-existe'),
            AUTO_TELEGRAM_API: `http://127.0.0.1:${server.address().port}`,
            ...extra
        }
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (d) => { stdout += d; });
        child.stderr.on('data', (d) => { stderr += d; });
        child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
}

server.listen(0, '127.0.0.1', async () => {
    try {
        // 1. Versión nueva normal: se aplica en heladería y Leo, sin tocar .env, datos ni node_modules.
        fs.writeFileSync(HEALTH, '1');
        fs.writeFileSync(NAMES, 'lion-bri-bri-bot-1\nlion-escucha313-escucha-313-1\nlion-stack-postgres-1\n');
        makeVersion(repo.sha, {
            'bot-wasap/index.js': 'console.log("v1");\n', 'bot-wasap/package-lock.json': '{"v":1}', 'bot-wasap/package.json': PKG,
            'bot-wasap/services/nuevo.js': 'module.exports = 2;\n', 'run_wsgi.py': 'print(1)\n'
        });
        let out = await run(); if (process.env.KEEP) console.log(out.stdout, out.stderr);
        check(out.status === 0, `1) el script termina bien${out.status ? `: ${out.stderr}` : ''}`);
        check(r(path.join(HEL, 'bot-wasap/index.js')).includes('v1') && r(path.join(LEO, 'bot-wasap/index.js')).includes('v1'), '1) el código nuevo quedó en la heladería y en Leo');
        check(r(path.join(HEL, 'bot-wasap/services/nuevo.js')) !== null, '1) los archivos nuevos también llegan');
        check(r(path.join(HEL, 'bot-wasap/.env')) === 'GEMINI_API_KEY=secreta' && r(path.join(HEL, 'bot-wasap/data/sesion.db')) === 'DATOS-REALES', '1) nunca toca el .env ni los datos (sesión de WhatsApp)');
        check(r(path.join(HEL, 'bot-wasap/node_modules/x/index.js')) !== null, '1) node_modules sigue ahí');
        let calls = r(CALLS) || '';
        check(/docker compose .* restart heladeria-bot/.test(calls) && /pm2 restart bot-finance-telegram/.test(calls), '1) reinicia el bot de la heladería y Leo');
        check(/restart heladeria-django/.test(calls), '1) si cambió Python, también reinicia Django');
        check(/docker restart lion-bri-bri-bot-1/.test(calls) && /docker restart lion-escucha313-escucha-313-1/.test(calls) && !/restart lion-stack-postgres/.test(calls), '1) también reinicia Bri y el escucha del 313 (mismo código), y nada más');
        check(r(path.join(STACK, 'auto/estado/saas-bot')).trim() === repo.sha, '1) guarda la huella de la versión aplicada');

        // 2. Sin cambios en GitHub: no hace nada.
        out = await run(); if (process.env.KEEP) console.log(out.stdout, out.stderr);
        check(!/restart/.test(r(CALLS) || ''), '2) si no hay nada nuevo, no reinicia nada');

        // 3. Código con error de escritura: no se sube.
        repo.sha = 'b'.repeat(40);
        makeVersion(repo.sha, { 'bot-wasap/index.js': 'console.log("v2"\n', 'bot-wasap/package-lock.json': '{"v":1}', 'bot-wasap/package.json': PKG });
        out = await run(); if (process.env.KEEP) console.log(out.stdout, out.stderr);
        check(r(path.join(HEL, 'bot-wasap/index.js')).includes('v1') && !/restart/.test(r(CALLS) || ''), '3) con errores de escritura no se sube nada y el bot sigue igual');

        // 4. Cambio de dependencias: no se sube solo.
        repo.sha = 'c'.repeat(40);
        makeVersion(repo.sha, { 'bot-wasap/index.js': 'console.log("v3");\n', 'bot-wasap/package-lock.json': '{"v":2}', 'bot-wasap/package.json': PKG_NUEVA_DEP, 'deploy/oracle/auto_actualizar.sh': '# actualizador v3\ntrue\n' });
        out = await run(); if (process.env.KEEP) console.log(out.stdout, out.stderr);
        check(r(path.join(HEL, 'bot-wasap/index.js')).includes('v1'), '4) si cambian las dependencias (package.json), no se aplica solo');
        check((r(path.join(STACK, 'auto/auto_actualizar.sh')) || '').includes('actualizador v3'), '4) pero el actualizador SÍ se actualiza (un arreglo del actualizador siempre llega)');
        check(/cambia dependencias/.test(r(path.join(STACK, 'auto/estado/ultimo_aviso.txt')) || ''), '4) y el aviso queda en ultimo_aviso.txt aunque Telegram falle');

        // 4b. Solo el package-lock.json es distinto (mismas dependencias): SÍ se aplica (29 nov 2026: el lock del servidor
        // venía del PC y ninguna actualización se aplicaba desde el 27 nov).
        repo.sha = 'e'.repeat(40);
        makeVersion(repo.sha, { 'bot-wasap/index.js': 'console.log("v3b");\n', 'bot-wasap/package-lock.json': '{"v":"otro-lock"}', 'bot-wasap/package.json': PKG });
        out = await run(); if (process.env.KEEP) console.log(out.stdout, out.stderr);
        check(r(path.join(HEL, 'bot-wasap/index.js')).includes('v3b') && /restart heladeria-bot/.test(r(CALLS) || ''), '4b) lock distinto con las mismas dependencias: se aplica y reinicia');
        check(r(path.join(HEL, 'bot-wasap/node_modules/x/index.js')) !== null, '4b) node_modules sigue ahí');

        // 4c. Un cliente está armando su pedido (foto de pedidos abiertos con actividad reciente): NO se reinicia; se
        // espera. Si ya esperó el máximo, se aplica igual (prueba real 30 nov 2026: el reinicio le borró el pedido a Johan).
        repo.sha = 'f'.repeat(40);
        makeVersion(repo.sha, { 'bot-wasap/index.js': 'console.log("v3c");\n', 'bot-wasap/package-lock.json': '{"v":1}', 'bot-wasap/package.json': PKG });
        const SNAP = path.join(HEL, 'bot-wasap/data/heladeria-sessions.json');
        w(SNAP, JSON.stringify({ savedAt: Date.now(), sessions: { '573001112233@c.us': { at: Date.now() - 60 * 1000, session: { carrito: [{ nombre: 'Copa' }] } } } }));
        out = await run(); if (process.env.KEEP) console.log(out.stdout, out.stderr);
        check(r(path.join(HEL, 'bot-wasap/index.js')).includes('v3b') && !/restart/.test(r(CALLS) || ''), '4c) con un cliente a mitad de pedido NO reinicia: espera');
        check(r(path.join(STACK, 'auto/estado/saas-bot')).trim() !== repo.sha, '4c) ...y deja la versión pendiente para la siguiente vuelta');
        w(path.join(STACK, 'auto/estado/saas-bot.esperando'), String(Math.floor(Date.now() / 1000) - 3 * 3600));
        out = await run(); if (process.env.KEEP) console.log(out.stdout, out.stderr);
        check(r(path.join(HEL, 'bot-wasap/index.js')).includes('v3c'), '4c) si ya esperó más de 2 horas, se aplica igual (el pedido queda guardado)');
        w(SNAP, JSON.stringify({ savedAt: Date.now(), sessions: { '573001112233@c.us': { at: Date.now() - 30 * 60 * 1000, session: { carrito: [{ nombre: 'Copa' }] } } } }));

        // 5. La versión nueva no arranca: vuelve sola a la anterior.
        repo.sha = 'd'.repeat(40);
        makeVersion(repo.sha, { 'bot-wasap/index.js': 'console.log("v4");\n', 'bot-wasap/package-lock.json': '{"v":1}', 'bot-wasap/package.json': PKG });
        fs.rmSync(HEALTH);
        out = await run(); if (process.env.KEEP) console.log(out.stdout, out.stderr);
        check(r(path.join(HEL, 'bot-wasap/index.js')).includes('v3c'), '5) si el bot no arranca, vuelve solo a la versión anterior (y un pedido de hace 30 min ya no frena la actualización)');
        check((r(CALLS) || '').match(/restart heladeria-bot/g).length === 2, '5) y lo reinicia otra vez con la versión buena');
        check(r(path.join(LEO, 'bot-wasap/index.js')).includes('v4'), '5) Leo (que sí arrancó) se queda con la nueva');

        // 6. La heladería arranca, pero Bri no: el código es compartido, así que vuelve atrás para todos.
        fs.writeFileSync(HEALTH, '1');
        fs.writeFileSync(DEAD, 'lion-bri-bri-bot-1\n');
        repo.sha = '9'.repeat(40);
        makeVersion(repo.sha, { 'bot-wasap/index.js': 'console.log("v5");\n', 'bot-wasap/package-lock.json': '{"v":1}', 'bot-wasap/package.json': PKG });
        out = await run(); if (process.env.KEEP) console.log(out.stdout, out.stderr);
        check(r(path.join(HEL, 'bot-wasap/index.js')).includes('v3c'), '6) si Bri no arranca con la nueva, vuelve a la anterior para todos (código compartido)');
        check(/no arrancó bien en lion-bri-bri-bot-1/.test(r(path.join(STACK, 'auto/estado/ultimo_aviso.txt')) || ''), '6) y el aviso dice cuál falló');

        // 7. Cartero de avisos (21 dic 2026): con CARTERO_URL en el .env de AGentVents, el aviso va al cartero; un ✅
        // va al resumen. Si el cartero no contesta, sale directo a Telegram como antes.
        fs.rmSync(DEAD);
        const AV = path.join(HOME, 'agentvents');
        const port = server.address().port;
        w(path.join(AV, '.env'), `HERMES_BOT_TOKEN=tok\nHERMES_CHAT_ID=99\nCARTERO_URL=http://127.0.0.1:${port}/\nCARTERO_TOKEN=llave\n`);
        repo.sha = '8'.repeat(40);
        makeVersion(repo.sha, { 'bot-wasap/index.js': 'console.log("v6");\n', 'bot-wasap/package-lock.json': '{"v":1}', 'bot-wasap/package.json': PKG });
        out = await run({ AUTO_AGENTVENTS: AV }); if (process.env.KEEP) console.log(out.stdout, out.stderr);
        const c7 = recibidos.cartero[recibidos.cartero.length - 1];
        check(c7 && c7.body.agente === 'auto-actualizar' && c7.body.prioridad === 'resumen' && /Bots actualizados solos/.test(c7.body.texto), '7) el ✅ va al cartero, para el resumen');
        check(c7 && c7.llave === 'llave', '7) con la llave del cartero');
        check(recibidos.telegram.length === 0, '7) y no sale directo a Telegram');
        // 7b. Cartero caído: va directo.
        w(path.join(AV, '.env'), 'HERMES_BOT_TOKEN=tok\nHERMES_CHAT_ID=99\nCARTERO_URL=http://127.0.0.1:1\n');
        repo.sha = '7'.repeat(40);
        makeVersion(repo.sha, { 'bot-wasap/index.js': 'console.log("v7"\n', 'bot-wasap/package-lock.json': '{"v":1}', 'bot-wasap/package.json': PKG });
        out = await run({ AUTO_AGENTVENTS: AV }); if (process.env.KEEP) console.log(out.stdout, out.stderr);
        check(recibidos.telegram.some((t) => /chat_id=99/.test(t) && /NO se subió/.test(t)), '7b) si el cartero no contesta, el aviso sale directo a Telegram');
        // 7c. Sin CARTERO_URL: directo, como siempre.
        w(path.join(AV, '.env'), 'HERMES_BOT_TOKEN=tok\nHERMES_CHAT_ID=99\n');
        const antes = recibidos.cartero.length;
        repo.sha = '6'.repeat(40);
        makeVersion(repo.sha, { 'bot-wasap/index.js': 'console.log("v8");\n', 'bot-wasap/package-lock.json': '{"v":1}', 'bot-wasap/package.json': PKG });
        out = await run({ AUTO_AGENTVENTS: AV }); if (process.env.KEEP) console.log(out.stdout, out.stderr);
        check(recibidos.cartero.length === antes && recibidos.telegram.some((t) => /Bots actualizados solos/.test(t)), '7c) sin CARTERO_URL sale directo, como antes');

        // 8. Vigilante del receptor (ADR-069 de AGentVents): se corre en cada vuelta, aunque no haya versión nueva, y sus
        // líneas AVISO/RESUMEN llegan al cartero con su prioridad. Sin el script (AGentVents viejo), no pasa nada.
        w(path.join(AV, '.env'), `CARTERO_URL=http://127.0.0.1:${port}/\n`);
        const VUELTAS = path.join(T, 'vigilante_vueltas');
        w(path.join(AV, 'deploy/oracle/vigilar_receptor.sh'), `echo x >> ${VUELTAS}\necho "detalle que no se avisa"\necho "AVISO: el WhatsApp del 313 volvió a la ruta directa."\necho "RESUMEN: receptor instalado."\n`);
        const nCartero = recibidos.cartero.length;
        out = await run({ AUTO_AGENTVENTS: AV }); if (process.env.KEEP) console.log(out.stdout, out.stderr);
        out = await run({ AUTO_AGENTVENTS: AV }); if (process.env.KEEP) console.log(out.stdout, out.stderr);
        check((r(VUELTAS) || '').split('\n').filter(Boolean).length === 2, '8) el vigilante corre en cada vuelta, aunque no haya nada nuevo');
        const nuevos = recibidos.cartero.slice(nCartero).map((c) => c.body);
        check(nuevos.filter((b) => b.prioridad === 'urgente' && /^⚠️ Receptor: el WhatsApp del 313 volvió/.test(b.texto)).length === 2, '8) un AVISO sale ya (urgente)');
        check(nuevos.filter((b) => b.prioridad === 'resumen' && /^✅ Receptor: receptor instalado/.test(b.texto)).length === 2, '8) un RESUMEN va al resumen del día');
        check(!nuevos.some((b) => /detalle que no se avisa/.test(b.texto)), '8) lo demás no se avisa');
        check(/detalle que no se avisa/.test(r(path.join(STACK, 'auto/estado/receptor_ultima.log')) || ''), '8) pero queda en receptor_ultima.log');
    } catch (e) {
        failures++;
        console.error('Error en la prueba:', e.stack || e.message);
    } finally {
        server.close();
        if (!process.env.KEEP) fs.rmSync(T, { recursive: true, force: true }); else console.log(T);
        console.log(failures ? `\n❌ ${failures} prueba(s) fallaron` : '\n✅ Actualización automática: todo bien');
        process.exitCode = failures ? 1 : 0;
    }
});
