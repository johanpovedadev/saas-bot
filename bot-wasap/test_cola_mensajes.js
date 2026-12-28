'use strict';
/**
 * Cola de mensajes con Redis (28 dic 2026, services/colaMensajes.js + services/redisMini.js), primero en Bri Pilates.
 * Sin IA (ni real ni simulada: aquí no se llama a ningún modelo) y sin Redis instalado: se levanta un Redis de mentira
 * que habla el mismo idioma (RESP) por un socket Unix. Si en la máquina hay `redis-server`, los mismos casos se
 * repiten contra el Redis real.
 *
 * Uso: node test_cola_mensajes.js
 */
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const redisMini = require('./services/redisMini');
const colaMensajes = require('./services/colaMensajes');

let passed = 0;
let failures = 0;
function check(cond, msg) { if (cond) { passed++; console.log('✅', msg); } else { failures++; console.log('❌', msg); } }
const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const noWait = async () => {};

// ---------------------------------------------------------------- Redis de mentira (solo las órdenes que usa la cola)
function fakeRedisServer(sockPath) {
    const kv = new Map(); const hashes = new Map(); const lists = new Map();
    function run(args) {
        const [cmd, ...a] = args.map(String); const c = cmd.toUpperCase();
        if (c === 'PING') return { simple: 'PONG' };
        if (c === 'SET') { const nx = a.map((x) => x.toUpperCase()).includes('NX'); if (nx && kv.has(a[0])) return null; kv.set(a[0], a[1]); return { simple: 'OK' }; }
        if (c === 'HSET') { const h = hashes.get(a[0]) || new Map(); const nuevo = h.has(a[1]) ? 0 : 1; h.set(a[1], a[2]); hashes.set(a[0], h); return nuevo; }
        if (c === 'HDEL') { const h = hashes.get(a[0]); return h && h.delete(a[1]) ? 1 : 0; }
        if (c === 'HLEN') return (hashes.get(a[0]) || new Map()).size;
        if (c === 'HGETALL') { const out = []; for (const [k, v] of (hashes.get(a[0]) || new Map())) out.push(k, v); return out; }
        if (c === 'RPUSH') { const l = lists.get(a[0]) || []; l.push(a[1]); lists.set(a[0], l); return l.length; }
        if (c === 'LTRIM') { const l = lists.get(a[0]) || []; const n = l.length; let s = Number(a[1]); let e = Number(a[2]); if (s < 0) s = Math.max(0, n + s); if (e < 0) e = n + e; lists.set(a[0], l.slice(s, e + 1)); return { simple: 'OK' }; }
        if (c === 'LLEN') return (lists.get(a[0]) || []).length;
        if (c === 'LRANGE') return (lists.get(a[0]) || []).slice();
        if (c === 'FLUSHALL') { kv.clear(); hashes.clear(); lists.clear(); return { simple: 'OK' }; }
        return { error: `ERR unknown command '${cmd}'` };
    }
    function enc(v) {
        if (v === null) return '$-1\r\n';
        if (typeof v === 'number') return `:${v}\r\n`;
        if (Array.isArray(v)) return `*${v.length}\r\n` + v.map((x) => `$${Buffer.byteLength(x)}\r\n${x}\r\n`).join('');
        if (v.simple) return `+${v.simple}\r\n`;
        if (v.error) return `-${v.error}\r\n`;
        return '$-1\r\n';
    }
    const server = net.createServer((s) => {
        let buf = Buffer.alloc(0);
        s.on('data', (chunk) => {
            buf = Buffer.concat([buf, chunk]);
            let parsed;
            while ((parsed = redisMini.parse(buf, 0))) { buf = buf.subarray(parsed.end); s.write(enc(run(parsed.value))); }
        });
        s.on('error', () => {});
    });
    return new Promise((resolve) => server.listen(sockPath, () => resolve({ server, hashes, lists })));
}

// ---------------------------------------------------------------- piezas de prueba
function mensaje(id, from, text) { return { id: { _serialized: id }, from, body: text, fromMe: false, type: 'chat' }; }
function datos(msg) { return { from: msg.from, text: msg.body, fromMe: msg.fromMe, mediaType: null }; }

async function escenarios(nombre, url, flush) {
    console.log(`\n== ${nombre}`);
    const mk = (extra = {}) => colaMensajes.crearCola({ businessKey: 'pilates_clientas', redis: redisMini.createClient({ url, retryMs: 0 }), logger: quiet, sleep: noWait, ...extra });

    // 1. Mensaje normal: se atiende una vez y se tacha del diario.
    await flush();
    let atendidos = [];
    let cola = mk({ procesar: async (msg) => { atendidos.push(msg.body); } });
    const m1 = mensaje('ID1', '573001112233@c.us', '¿hay clase hoy a las 7?');
    check(await cola.recibir({ id: 'ID1', data: datos(m1), msg: m1 }) === 'encolado', `${nombre}: un mensaje nuevo queda apuntado`);
    await cola.vaciar();
    check(atendidos.length === 1, `${nombre}: el mensaje se atiende una vez`);
    check((await cola.estado()).pendientes === 0, `${nombre}: al terminar, el diario queda vacío (tachado)`);

    // 2. El mismo mensaje dos veces (WhatsApp lo reenvía, o el bot se reinició): no se contesta doble.
    check(await cola.recibir({ id: 'ID1', data: datos(m1), msg: m1 }) === 'duplicado', `${nombre}: el mismo id otra vez es duplicado`);
    const otraCola = mk({ procesar: async (msg) => { atendidos.push(msg.body); } });
    check(await otraCola.recibir({ id: 'ID1', data: datos(m1), msg: m1 }) === 'duplicado', `${nombre}: tampoco se repite después de un reinicio (lo recuerda Redis)`);
    await cola.vaciar(); await otraCola.vaciar();
    check(atendidos.length === 1, `${nombre}: sigue atendido una sola vez`);

    // 3. Orden por chat y chats distintos en paralelo.
    await flush();
    const orden = [];
    let soltar;
    const bloqueo = new Promise((r) => { soltar = r; });
    cola = mk({ procesar: async (msg) => { if (msg.body === 'a1') await bloqueo; orden.push(msg.body); } });
    const a1 = mensaje('A1', '573001110001@c.us', 'a1'); const a2 = mensaje('A2', '573001110001@c.us', 'a2'); const b1 = mensaje('B1', '573001110002@c.us', 'b1');
    await cola.recibir({ id: 'A1', data: datos(a1), msg: a1 });
    await cola.recibir({ id: 'A2', data: datos(a2), msg: a2 });
    await cola.recibir({ id: 'B1', data: datos(b1), msg: b1 });
    await new Promise((r) => setTimeout(r, 30));
    check(orden.join() === 'b1', `${nombre}: otra alumna no espera a la que va lenta`);
    soltar();
    await cola.vaciar();
    check(orden.join() === 'b1,a1,a2', `${nombre}: los mensajes de una misma alumna van en orden`);

    // 4. Falla ANTES de responder: se reintenta y la alumna recibe UNA respuesta.
    await flush();
    let intentos = 0; let respuestas = 0; let fallos = 0;
    cola = mk({
        procesar: async () => { intentos++; if (intentos === 1) throw new Error('WhatsApp Web no cargó'); respuestas++; },
        alFallar: async () => { fallos++; }
    });
    const m4 = mensaje('ID4', '573001114444@c.us', 'quiero agendar');
    await cola.recibir({ id: 'ID4', data: datos(m4), msg: m4 });
    await cola.vaciar();
    check(intentos === 2 && respuestas === 1 && fallos === 0, `${nombre}: falló antes de responder → reintento y una sola respuesta`);

    // 5. Falla DESPUÉS de responder: no se reintenta (sería contestar doble); se hace lo de siempre.
    await flush();
    intentos = 0; fallos = 0;
    const sock = { sendMessage: async () => ({ id: { _serialized: 'out' } }) };
    cola = mk({
        procesar: async (msg) => { intentos++; await sock.sendMessage(msg.from, 'Listo, te agendé'); throw new Error('falló al guardar el informe'); },
        alFallar: async () => { fallos++; }
    });
    colaMensajes.engancharEnvios(sock, cola);
    const m5 = mensaje('ID5', '573001115555@c.us', 'agéndame mañana');
    await cola.recibir({ id: 'ID5', data: datos(m5), msg: m5 });
    await cola.vaciar();
    check(intentos === 1 && fallos === 1, `${nombre}: falló después de responder → sin reintento, aviso de siempre una vez`);
    check((await cola.estado()).fallidos === 1, `${nombre}: queda en la lista de fallidos para revisar`);

    // 6. Se agotan los intentos sin responder: aviso de siempre y a fallidos.
    await flush();
    intentos = 0; fallos = 0;
    cola = mk({ procesar: async () => { intentos++; throw new Error('caído'); }, alFallar: async () => { fallos++; } });
    const m6 = mensaje('ID6', '573001116666@c.us', 'hola');
    await cola.recibir({ id: 'ID6', data: datos(m6), msg: m6 });
    await cola.vaciar();
    check(intentos === 3 && fallos === 1, `${nombre}: 3 intentos y luego el mensaje de respaldo`);

    // 7. El bot se cae a mitad de camino y vuelve: retoma lo que quedó sin tachar.
    await flush();
    const caido = mk({ procesar: () => new Promise(() => {}) }); // nunca termina = el proceso murió pensando
    const m7 = mensaje('ID7', '573001117777@c.us', '¿me cambias la clase del jueves?');
    await caido.recibir({ id: 'ID7', data: datos(m7), msg: m7 });
    await new Promise((r) => setTimeout(r, 20));
    const diario = await redisMini.createClient({ url }).command('HGETALL', 'lion:pilates_clientas:pendientes');
    check(diario.length === 2 && !diario[1].includes('jueves'), `${nombre}: el diario guarda el pendiente SIN el texto de la alumna`);
    atendidos = [];
    const vuelto = mk({ procesar: async (msg) => { atendidos.push(msg.body); } });
    const r7 = await vuelto.recuperar(async (id) => (id === 'ID7' ? m7 : null));
    await vuelto.vaciar();
    check(r7.recuperados === 1 && atendidos.join() === '¿me cambias la clase del jueves?', `${nombre}: al volver, contesta el mensaje que quedó en el aire`);
    check(await vuelto.recibir({ id: 'ID7', data: datos(m7), msg: m7 }) === 'duplicado', `${nombre}: si WhatsApp lo vuelve a entregar, no se contesta doble`);
    check((await vuelto.estado()).pendientes === 0, `${nombre}: y queda tachado`);

    // 8. Al volver: lo ya respondido se tacha sin contestar; lo muy viejo y lo que WhatsApp ya no tiene va a la dueña.
    await flush();
    let t = 1_000_000_000;
    const avisos = [];
    const respondio = mk({ now: () => t, procesar: (msg) => sock.sendMessage(msg.from, 'ok').then(() => new Promise(() => {})) });
    colaMensajes.engancharEnvios(sock, respondio); // el sock ya está enganchado: no se envuelve dos veces
    sock.__colaEnganchada = false; colaMensajes.engancharEnvios(sock, respondio);
    const m8a = mensaje('ID8A', '573001118881@c.us', 'x');
    await respondio.recibir({ id: 'ID8A', data: datos(m8a), msg: m8a });
    const viejo = mk({ now: () => t, procesar: () => new Promise(() => {}) });
    const m8b = mensaje('ID8B', '573001118882@c.us', 'y'); const m8c = mensaje('ID8C', '573001118883@c.us', 'z');
    await viejo.recibir({ id: 'ID8B', data: datos(m8b), msg: m8b });
    t += 7 * 3600 * 1000;
    await viejo.recibir({ id: 'ID8C', data: datos(m8c), msg: m8c });
    await new Promise((r) => setTimeout(r, 20));
    atendidos = [];
    const vuelve = mk({ now: () => t, procesar: async (msg) => { atendidos.push(msg.body); }, alPerder: async (job, motivo) => { avisos.push(`${job.id}:${motivo}`); } });
    const r8 = await vuelve.recuperar(async () => null);
    check(r8.yaRespondidos === 1 && atendidos.length === 0, `${nombre}: lo que ya tenía respuesta no se contesta otra vez`);
    check(avisos.includes('ID8B:muy_viejo') && avisos.includes('ID8C:no_encontrado'), `${nombre}: lo viejo (más de 6 h) o perdido le llega a la dueña para que escriba ella`);

    // 9. @lid: el bot contesta al número real; la cola lo reconoce igual.
    await flush();
    intentos = 0;
    const sock9 = { sendMessage: async () => ({}) };
    cola = mk({ procesar: async (msg, job) => { intentos++; const d = { from: msg.from }; job._destino = () => d.from; d.from = '573009990000@c.us'; await sock9.sendMessage(d.from, 'hola'); throw new Error('x'); } });
    colaMensajes.engancharEnvios(sock9, cola);
    const m9 = mensaje('ID9', '123456789012345@lid', 'hola');
    await cola.recibir({ id: 'ID9', data: datos(m9), msg: m9 });
    await cola.vaciar();
    check(intentos === 1, `${nombre}: con @lid también sabe que ya respondió (no reintenta doble)`);

    // 10. Grupos y estados: se atienden como antes, sin diario.
    await flush();
    atendidos = [];
    cola = mk({ procesar: async (msg) => { atendidos.push(msg.from); } });
    const g = mensaje('G1', '1203630@g.us', 'grupo'); const st = mensaje('S1', 'status@broadcast', 'estado');
    await cola.recibir({ id: 'G1', data: datos(g), msg: g });
    await cola.recibir({ id: 'S1', data: datos(st), msg: st });
    await cola.vaciar();
    check(atendidos.length === 2 && (await cola.estado()).pendientes === 0, `${nombre}: grupos y estados pasan igual que antes, sin apuntarse`);
}

async function main() {
    // ---- protocolo
    const enc = redisMini.encode(['SET', 'k', 'ñ']).toString();
    check(enc === '*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$2\r\nñ\r\n', 'RESP: la orden se escribe con el largo en bytes (ñ = 2)');
    check(redisMini.parse(Buffer.from('$5\r\nhol')) === null, 'RESP: una respuesta a medias espera el resto');
    const arr = redisMini.parse(Buffer.from('*3\r\n$1\r\na\r\n:7\r\n$-1\r\n'));
    check(JSON.stringify(arr.value) === '["a",7,null]', 'RESP: lista con texto, número y vacío');
    check(redisMini.parse(Buffer.from('-ERR x\r\n')).value instanceof redisMini.RedisError, 'RESP: los errores de Redis se reconocen');
    check(JSON.stringify(redisMini.parseUrl('unix:///redis/redis.sock')) === '{"path":"/redis/redis.sock"}', 'dirección unix:// = socket sin puerto');
    const tcp = redisMini.parseUrl('redis://:cl%40ve@127.0.0.1:6380/2');
    check(tcp.host === '127.0.0.1' && tcp.port === 6380 && tcp.password === 'cl@ve' && tcp.db === 2, 'dirección redis:// con clave y base');

    // ---- apagada por defecto
    check(colaMensajes.crearDesdeEntorno({ env: {}, logger: quiet, procesar: async () => {} }) === null, 'sin COLA_MENSAJES=redis no hay cola (todo sigue igual que antes)');

    // ---- Redis caído: el bot sigue atendiendo, en orden y sin duplicados (en memoria)
    const sinRedis = colaMensajes.crearCola({ businessKey: 'x', redis: redisMini.createClient({ url: 'unix:///no/existe.sock', retryMs: 0, timeoutMs: 200 }), logger: quiet, sleep: noWait, procesar: async (msg) => { vistos.push(msg.body); } });
    const vistos = [];
    const c1 = mensaje('Z1', '573000000001@c.us', 'uno'); const c2 = mensaje('Z2', '573000000001@c.us', 'dos');
    await sinRedis.recibir({ id: 'Z1', data: datos(c1), msg: c1 });
    await sinRedis.recibir({ id: 'Z2', data: datos(c2), msg: c2 });
    check(await sinRedis.recibir({ id: 'Z1', data: datos(c1), msg: c1 }) === 'duplicado', 'Redis caído: el duplicado se reconoce en memoria');
    await sinRedis.vaciar();
    check(vistos.join() === 'uno,dos', 'Redis caído: las alumnas reciben respuesta igual, en orden');

    // ---- Redis de mentira por socket Unix
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cola-redis-'));
    const fakeSock = path.join(dir, 'fake.sock');
    const fake = await fakeRedisServer(fakeSock);
    const flushFake = async () => { await redisMini.createClient({ url: `unix://${fakeSock}` }).command('FLUSHALL'); };
    await escenarios('Redis de prueba', `unix://${fakeSock}`, flushFake);
    fake.server.close();

    // ---- Redis real, si está instalado (en Oracle corre redis:7-alpine con estas mismas opciones)
    const hay = spawnSync('redis-server', ['--version'], { encoding: 'utf8' });
    if (hay.status === 0) {
        const realSock = path.join(dir, 'real.sock');
        const proc = spawn('redis-server', ['--port', '0', '--unixsocket', realSock, '--unixsocketperm', '770', '--save', '', '--appendonly', 'no', '--maxmemory', '32mb', '--maxmemory-policy', 'noeviction'], { stdio: 'ignore' });
        for (let i = 0; i < 50 && !fs.existsSync(realSock); i++) await new Promise((r) => setTimeout(r, 100));
        const url = `unix://${realSock}`;
        await escenarios('Redis real', url, async () => { await redisMini.createClient({ url }).command('FLUSHALL'); });
        proc.kill();
    } else {
        console.log('\n(sin redis-server en esta máquina: los casos corrieron solo contra el Redis de prueba)');
    }

    // ---- despliegue de Bri: Redis en su contenedor, sin red ni puerto
    const compose = fs.readFileSync(path.join(__dirname, '..', 'deploy', 'oracle', 'stack', 'docker-compose.bri.yml'), 'utf8');
    const bloqueRedis = compose.slice(compose.indexOf('  bri-redis:'), compose.indexOf('  bri-bot:'));
    check(/network_mode: none/.test(bloqueRedis) && /--port\s*\n\s*- "0"/.test(bloqueRedis), 'Bri: Redis sin red y sin puerto (no choca con ningún puerto del servidor)');
    check(/mem_limit: 64m/.test(bloqueRedis) && /noeviction/.test(bloqueRedis), 'Bri: Redis topado en 64 MB y nunca bota pendientes para hacer espacio');
    check(/COLA_MENSAJES: redis/.test(compose) && /REDIS_URL: unix:\/\/\/redis\/redis\.sock/.test(compose), 'Bri: el bot tiene la cola prendida por el socket compartido');

    fs.rmSync(dir, { recursive: true, force: true });
    console.log(`\n${passed} bien, ${failures} mal`);
    process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
