'use strict';
/**
 * El cartero de avisos (21 dic 2026). Sin Telegram real: un "send" falso que guarda los textos y un reloj falso.
 * Qué se prueba:
 *  - Urgente sale ya; de noche (22 a 6) espera al resumen de la mañana; crítico sale siempre.
 *  - Resumen: se junta y sale a las 6:15 a. m. y 6:30 p. m. en UN mensaje agrupado por agente.
 *  - Repetidos (mismo agente y mismo aviso, aunque cambien los números) se botan por 6 h y el resumen lo cuenta.
 *  - Si Telegram falla, nada se pierde: queda en la cola y sale en el próximo resumen.
 *  - La cola sobrevive un reinicio (archivo). Al arrancar no manda un resumen viejo.
 *  - El cliente: con CARTERO_URL va al cartero; sin él, o si el cartero no contesta, va directo.
 *  - El servidor HTTP: llave, rutas, JSON roto, aviso inválido.
 * Uso: node test_cartero.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Readable } = require('stream');
const C = require('./services/cartero');
const { avisar } = require('./services/carteroCliente');
const { crearManejador } = require('./cartero');

let passed = 0;
let failed = 0;
function check(cond, label) { if (cond) { passed++; console.log(`  ✅ ${label}`); } else { failed++; console.log(`  ❌ ${label}`); } }

// Hora de Bogotá → ms (UTC-5).
const bog = (fecha, hh, mm = 0) => Date.parse(`${fecha}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00-05:00`);

function setup({ inicio = bog('2026-12-22', 10), envCfg = {}, store, falla = false } = {}) {
    let t = inicio;
    const sent = [];
    let fallar = falla;
    const cartero = C.createCartero({
        send: async (txt) => { if (fallar) return false; sent.push(txt); return true; },
        now: () => t,
        cfg: C.configCartero(envCfg),
        store: store || C.memoryStore()
    });
    return { cartero, sent, set: (ms) => { t = ms; }, fallar: (v) => { fallar = v; } };
}

(async () => {
    console.log('Configuración');
    check(JSON.stringify(C.leerHoras('18:30, 06:15, 25:00, x')) === JSON.stringify([{ h: 6, m: 15 }, { h: 18, m: 30 }]), 'horas de resumen ordenadas, lo raro se ignora');
    check(JSON.stringify(C.configCartero({}).resumenes) === JSON.stringify([{ h: 6, m: 15 }, { h: 18, m: 30 }]), 'por defecto 6:15 a. m. y 6:30 p. m.');
    check(C.configCartero({ CARTERO_RESUMENES: 'nada' }).resumenes.length === 2, 'horas inválidas: las de siempre');
    check(C.leerSilencio('22-6').desde === 22 && C.leerSilencio('') === null && C.leerSilencio('5-5') === null, 'silencio 22-6; vacío = sin silencio');
    check(C.configCartero({ CARTERO_SILENCIO: '' }).silencio === null, 'CARTERO_SILENCIO vacío apaga el silencio');
    check(C.configCartero({ CARTERO_REPETIDO_HORAS: '2' }).ventanaRepetidoMs === 2 * 3600 * 1000, 'ventana de repetidos configurable');
    check(C.enSilencio(bog('2026-12-22', 23), C.leerSilencio('22-6')) && C.enSilencio(bog('2026-12-22', 3), C.leerSilencio('22-6')) && !C.enSilencio(bog('2026-12-22', 7), C.leerSilencio('22-6')), 'silencio que cruza la medianoche');
    check(C.enSilencio(bog('2026-12-22', 14), C.leerSilencio('13-15')) && !C.enSilencio(bog('2026-12-22', 16), C.leerSilencio('13-15')), 'silencio dentro del mismo día');

    console.log('Validar');
    check(C.validar({ agente: 'Escucha 313', texto: 'x' }).aviso.agente === 'escucha-313', 'el agente se normaliza');
    check(C.validar({ agente: 'a', texto: 'x' }).aviso.prioridad === 'resumen', 'sin prioridad = resumen');
    check(!C.validar({ texto: 'x' }).ok && !C.validar({ agente: 'a' }).ok && !C.validar(null).ok, 'sin agente o sin texto: error');
    check(/prioridad/.test(C.validar({ agente: 'a', texto: 'x', prioridad: 'ya' }).error), 'prioridad inventada: error');

    console.log('Urgente y crítico');
    {
        const { cartero, sent, set } = setup();
        const r = await cartero.recibir({ agente: 'escucha-313', prioridad: 'urgente', texto: '⏰ +57 300 lleva 15 min sin respuesta' });
        check(r.resultado === 'enviado' && sent.length === 1, 'urgente de día sale ya');
        set(bog('2026-12-22', 23));
        const n = await cartero.recibir({ agente: 'escucha-313', prioridad: 'urgente', texto: '⏰ +57 311 lleva 15 min sin respuesta', clave: '311' });
        check(n.resultado === 'en-cola' && sent.length === 1, 'urgente de noche espera');
        const c = await cartero.recibir({ agente: 'auto-actualizar', prioridad: 'critico', texto: 'El bot de Bri no arranca' });
        check(c.resultado === 'enviado' && /^🚨 Servidor \(actualizaciones\)/.test(sent[1]), 'crítico sale de noche, con el nombre del agente');
        set(bog('2026-12-23', 6, 15));
        check(await cartero.tick(), 'a las 6:15 sale el resumen');
        check(/\(llegó de noche\) ⏰ \+57 311/.test(sent[2]), 'el urgente de la noche sale en el resumen marcado');
    }

    console.log('Resumen agrupado');
    {
        const { cartero, sent, set } = setup({ inicio: bog('2026-12-22', 7) });
        await cartero.recibir({ agente: 'informe-ventas', texto: 'Ventas de la semana: 3 respondieron' });
        await cartero.recibir({ agente: 'analista', texto: 'El video del martes trajo 2 GUÍA' });
        await cartero.recibir({ agente: 'informe-ventas', texto: 'Marketing: 120 vistas' , clave: 'mk' });
        await cartero.recibir({ agente: 'grupos-313', texto: 'Hoy en los grupos: 4 preguntas de computadores' });
        check(sent.length === 0, 'los resúmenes no salen al llegar');
        set(bog('2026-12-22', 18, 29));
        check(!(await cartero.tick()), 'a las 6:29 p. m. todavía no');
        set(bog('2026-12-22', 18, 30));
        check(await cartero.tick() && sent.length === 1, 'a las 6:30 p. m. sale UN mensaje');
        check(/^📬 Resumen de las 6:30 p\. m\.: 4 avisos de 3 agentes/.test(sent[0]), 'encabezado con la hora y cuántos');
        check(/— Informe de ventas —\nVentas de la semana: 3 respondieron\nMarketing: 120 vistas/.test(sent[0]), 'agrupado por agente, en orden');
        check(/— Grupos de tecnología del 313 —/.test(sent[0]), 'hay espacio para agentes nuevos (grupos del 313)');
        set(bog('2026-12-22', 18, 31));
        check(!(await cartero.tick()) && sent.length === 1, 'no repite el mismo resumen');
        set(bog('2026-12-23', 6, 15));
        check(!(await cartero.tick()) && sent.length === 1, 'sin nada en cola, no manda un resumen vacío');
        check(cartero.estado().ultimoResumen === '2026-12-23 06:15', 'pero lo marca como hecho');
    }

    console.log('Repetidos');
    {
        const { cartero, sent, set } = setup();
        await cartero.recibir({ agente: 'escucha-313', prioridad: 'urgente', texto: '⏰ +57 300 111 2233 lleva 15 min sin respuesta' });
        const r = await cartero.recibir({ agente: 'escucha-313', prioridad: 'urgente', texto: '⏰ +57 300 111 2233 lleva 16 min sin respuesta' });
        check(r.resultado === 'repetido' && sent.length === 1, 'el mismo aviso con otro número de minutos es repetido');
        const otro = await cartero.recibir({ agente: 'vigia', prioridad: 'urgente', texto: '⏰ +57 300 111 2233 lleva 15 min sin respuesta' });
        check(otro.resultado === 'enviado', 'el mismo texto de otro agente sí sale');
        set(bog('2026-12-22', 16, 1));
        const luego = await cartero.recibir({ agente: 'escucha-313', prioridad: 'urgente', texto: '⏰ +57 300 111 2233 lleva 15 min sin respuesta' });
        check(luego.resultado === 'enviado', 'pasadas 6 h vuelve a salir');
        await cartero.recibir({ agente: 'blog-agente', texto: 'Sin permiso de Google: no hice nada' });
        await cartero.recibir({ agente: 'blog-agente', texto: 'Sin permiso de Google: no hice nada' });
        set(bog('2026-12-22', 18, 30));
        await cartero.tick();
        check(/🔁 Boté 2 avisos repetidos\./.test(sent[sent.length - 1]) && (sent[sent.length - 1].match(/Sin permiso de Google/g) || []).length === 1, 'el resumen cuenta los repetidos y no duplica');
        check(cartero.estado().repetidos === 0, 'el contador vuelve a cero');
    }

    console.log('Telegram falla: nada se pierde');
    {
        const { cartero, sent, set, fallar } = setup({ falla: true });
        const r = await cartero.recibir({ agente: 'escucha-313', prioridad: 'urgente', texto: 'Cliente esperando' });
        check(r.resultado === 'en-cola' && cartero.estado().fallidos === 1, 'urgente que no salió queda en cola');
        set(bog('2026-12-22', 18, 30));
        check(!(await cartero.tick()) && cartero.estado().pendientes === 1, 'si el resumen falla, se reintenta');
        fallar(false);
        set(bog('2026-12-22', 18, 31));
        check(await cartero.tick() && /\(no salió a tiempo\) Cliente esperando/.test(sent[0]), 'en el siguiente intento sale, marcado');
    }

    console.log('Mensajes largos');
    {
        const largo = Array.from({ length: 60 }, (_, i) => `Línea ${i} ${'x'.repeat(100)}`).join('\n');
        check(C.partir(largo).length >= 2 && C.partir(largo).every((p) => p.length <= 4000), 'se parte en mensajes de Telegram');
        check(C.partir('corto').length === 1, 'lo corto va en uno');
        check(C.partir(`${'a'.repeat(3000)}\n\n${'b'.repeat(3000)}`).length === 2, 'corta por bloques');
        const { cartero, sent, set } = setup({ inicio: bog('2026-12-22', 7) });
        for (let i = 0; i < 3; i++) await cartero.recibir({ agente: 'seguimientos', texto: `${'abc'[i]} ${'y'.repeat(3000)}` });
        set(bog('2026-12-22', 18, 30));
        await cartero.tick();
        check(sent.length >= 2 && sent.every((p) => p.length <= 4000), 'un resumen largo sale en varios mensajes');
    }

    console.log('Reinicio');
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cartero-'));
        const file = path.join(dir, 'sub', 'cola.json');
        const a = setup({ inicio: bog('2026-12-22', 7), store: C.fileStore(file) });
        await a.cartero.recibir({ agente: 'analista', texto: 'Informe del lunes' });
        const b = setup({ inicio: bog('2026-12-22', 18, 30), store: C.fileStore(file) });
        check(b.cartero.estado().pendientes === 1, 'la cola sigue después de reiniciar');
        check(await b.cartero.tick() && /Informe del lunes/.test(b.sent[0]), 'y sale en el resumen');
        check(C.fileStore(path.join(dir, 'no', 'existe.json')).load() === null, 'sin archivo: cola vacía');
        const c = setup({ inicio: bog('2026-12-24', 20) });
        await c.cartero.recibir({ agente: 'analista', texto: 'x' });
        check(!(await c.cartero.tick()), 'al arrancar después de las 6:30 p. m. no manda el resumen que ya pasó');
    }

    console.log('Cliente');
    {
        const llamadas = [];
        const fetchOk = async (url, o) => { llamadas.push({ url, o }); return { ok: true, json: async () => ({ ok: true, resultado: 'enviado' }) }; };
        const directos = [];
        const fb = async (t) => { directos.push(t); return true; };
        const r = await avisar({ agente: 'escucha-313', prioridad: 'urgente', texto: 'hola' }, { fallback: fb, env: { CARTERO_URL: 'http://127.0.0.1:8105/', CARTERO_TOKEN: 'k' }, fetchImpl: fetchOk });
        check(r.via === 'cartero' && r.ok && directos.length === 0, 'con CARTERO_URL va al cartero');
        check(llamadas[0].url === 'http://127.0.0.1:8105/aviso' && llamadas[0].o.headers['X-Cartero'] === 'k', 'a /aviso y con la llave');
        const sin = await avisar({ agente: 'a', texto: 'hola' }, { fallback: fb, env: {}, fetchImpl: fetchOk });
        check(sin.via === 'directo' && directos.length === 1, 'sin CARTERO_URL va directo, como antes');
        const caido = await avisar({ agente: 'a', texto: 'hola' }, { fallback: fb, env: { CARTERO_URL: 'http://x' }, fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
        check(caido.via === 'directo' && caido.ok, 'cartero caído: va directo (nada se pierde)');
        const rechazo = await avisar({ agente: 'a', texto: 'hola' }, { fallback: fb, env: { CARTERO_URL: 'http://x' }, fetchImpl: async () => ({ ok: false, json: async () => ({ ok: false }) }) });
        check(rechazo.via === 'directo', 'cartero que rechaza: va directo');
        check((await avisar({ agente: 'a', texto: 'x' }, { env: {} })).via === 'nada', 'sin cartero ni respaldo: no hace nada');
        check(!(await avisar({ agente: 'a', texto: 'x' }, { env: {}, fallback: async () => { throw new Error('x'); } })).ok, 'respaldo que falla: ok=false sin reventar');
    }

    console.log('Servidor HTTP');
    {
        const { cartero } = setup();
        const llamar = (h, { method = 'POST', url = '/aviso', headers = {}, body = '' } = {}) => new Promise((resolve) => {
            const req = Readable.from(body ? [Buffer.from(body)] : []);
            Object.assign(req, { method, url, headers });
            req.destroy = () => {};
            const res = { writableEnded: false, writeHead(c) { this.code = c; }, end(d) { this.writableEnded = true; resolve({ code: this.code, data: JSON.parse(d) }); } };
            h(req, res);
        });
        const h = crearManejador(cartero, { token: 'k' });
        check((await llamar(h, { headers: {} })).code === 401, 'sin llave: 401');
        const ok = await llamar(h, { headers: { 'x-cartero': 'k' }, body: JSON.stringify({ agente: 'a', prioridad: 'urgente', texto: 'hola' }) });
        check(ok.code === 200 && ok.data.resultado === 'enviado', 'POST /aviso con llave: enviado');
        check((await llamar(h, { headers: { 'x-cartero': 'k' }, body: '{roto' })).code === 400, 'JSON roto: 400');
        check((await llamar(h, { headers: { 'x-cartero': 'k' }, body: JSON.stringify({ agente: 'a' }) })).code === 400, 'aviso sin texto: 400');
        const est = await llamar(h, { method: 'GET', url: '/estado', headers: { 'x-cartero': 'k' } });
        check(est.code === 200 && est.data.enviados === 1 && est.data.resumenes.length === 2, 'GET /estado');
        check((await llamar(crearManejador(cartero), { method: 'GET', url: '/otra' })).code === 404, 'ruta desconocida: 404');
    }

    console.log('La escucha del 313 entrega al cartero (y si no está, va directo)');
    {
        const { startEscuchaAlerts } = require('./services/escuchaAlerts');
        const directos = [];
        const alerts = startEscuchaAlerts(
            { ESCUCHA_ALERTAS: '1', ESCUCHA_TELEGRAM_TOKEN: 'x', ESCUCHA_TELEGRAM_CHAT: '1', ESCUCHA_JUEZ_IA: '0', CARTERO_URL: 'http://127.0.0.1:1' },
            { sendTelegram: async (t) => { directos.push(t); return true; } }
        );
        await alerts.onMessage({ kind: 'message', phone: '573001112233@c.us', fromMe: false, text: 'MAC' });
        check(directos.length === 1 && /MAC/.test(directos[0]), 'cartero apagado o caído: el aviso sale directo igual');
    }

    console.log('Telegram');
    {
        check(C.telegramSender({}) === null, 'sin llave: no hay envío');
        let body = null;
        const s = C.telegramSender({ HERMES_BOT_TOKEN: 't', HERMES_CHAT_ID: '1' }, async (u, o) => { body = JSON.parse(o.body); return { json: async () => ({ ok: true }) }; });
        check(await s('hola') && body.chat_id === '1' && body.text === 'hola', 'manda al chat de Jarvis');
        const malo = C.telegramSender({ HERMES_BOT_TOKEN: 't', HERMES_CHAT_ID: '1' }, async () => ({ json: async () => { throw new Error('x'); } }));
        check(!(await malo('hola')), 'respuesta rara de Telegram: false');
    }

    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})();
