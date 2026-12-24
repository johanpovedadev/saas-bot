'use strict';
/**
 * Lector de grupos de la escucha (23 dic 2026). Sin Evolution, sin Gemini y sin Telegram reales: todo simulado.
 * Qué se prueba:
 *  - Apagado por defecto: sin GRUPOS_LEER no arranca.
 *  - Solo guarda los grupos elegidos (por nombre sin tildes o por JID); los chats de personas y los otros grupos, no.
 *  - En la base no queda texto en claro, ni teléfono, ni quién escribió.
 *  - Fotos o stickers sin texto no se guardan; con texto (caption) sí.
 *  - El resumen usa la IA SIMULADA, saca los teléfonos y va al cartero una sola vez al día, pasada la hora.
 *  - Sin mensajes no manda nada; si la IA no encuentra nada, dice "Nada útil hoy".
 *  - Lo vencido (más de 7 días) se borra.
 *  - Sin llave de cifrado no guarda nada (fail-closed).
 *  - El webhook de la escucha le pasa el paquete al lector y sigue anotando los chats de personas.
 * Uso: node test_grupos_lector.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.LION_READONLY_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString('base64');
const g = require('./services/gruposLector');

let passed = 0;
let failed = 0;
function check(cond, label) { if (cond) { passed++; console.log(`  ✅ ${label}`); } else { failed++; console.log(`  ❌ ${label}`); } }

const TRIBU = '120363000000000001@g.us';
const FAMILIA = '120363000000000002@g.us';
const PYTHON = '120363000000000003@g.us';
const GRUPOS = [{ id: TRIBU, subject: 'Tribu IA Bogotá' }, { id: FAMILIA, subject: 'Familia' }, { id: PYTHON, subject: 'Python Colombia' }];

function upsert(jid, text, { id, ts, image } = {}) {
    const message = image ? { imageMessage: { caption: text || '' } } : { conversation: text };
    return { event: 'messages.upsert', data: { key: { remoteJid: jid, id: id || `m${Math.random()}`, participant: '573000000001@s.whatsapp.net', fromMe: false }, pushName: 'Diana', message, messageType: image ? 'imageMessage' : 'conversation', messageTimestamp: ts } };
}

// IA simulada (nunca la real): devuelve un cliente con teléfono si ve "agente", y nada en lo demás.
function iaSimulada(prompts) {
    return async (prompt) => {
        prompts.push(prompt);
        if (/- Busco un agente comercial/.test(prompt)) {
            return 'Claro: {"puntos": [{"tipo": "herramienta", "grupo": "Tribu IA Bogotá", "texto": "Salió un MCP de WhatsApp"}, {"tipo": "cliente", "grupo": "Tribu IA Bogotá", "texto": "Diana busca un agente comercial, escribe al +57 300 000 0456"}, {"tipo": "empleo", "grupo": "Python Colombia", "texto": "Vacante de Python remoto"}]}';
        }
        return '{"puntos": []}';
    };
}

function setup({ lista = 'tribu ia bogota, 120363000000000003@g.us', withJuez = true, extraEnv = {}, evoLlamadas = null } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grupos-test-'));
    let t = Date.UTC(2026, 11, 23, 15, 0, 0); // 10:00 a. m. en Bogotá
    const cfg = g.gruposConfig({ GRUPOS_LEER: lista, GRUPOS_DB_PATH: path.join(dir, 'g.db'), LION_READONLY_BOT_NAME: '313', ...extraEnv });
    const store = g.openGruposStore(cfg.dbPath, { now: () => t });
    const sent = [];
    const prompts = [];
    const lector = g.createGruposLector(cfg, {
        store,
        juez: withJuez ? iaSimulada(prompts) : undefined,
        send: async (texto) => { sent.push(texto); return true; },
        fetchGroups: async () => GRUPOS,
        setGroupsIgnore: evoLlamadas ? async (ignore) => { evoLlamadas.push(ignore); } : null,
        now: () => t
    });
    return { lector, store, sent, prompts, cfg, advance: (min) => { t += min * 60000; }, now: () => t };
}

(async () => {
    console.log('Configuración');
    check(g.gruposConfig({}).enabled === false, 'sin GRUPOS_LEER está apagado');
    check(g.startGruposLector({}) === null, 'startGruposLector no arranca sin GRUPOS_LEER');
    const c = g.gruposConfig({ GRUPOS_LEER: 'A, B ', GRUPOS_HORA: '18:05' });
    check(c.enabled && c.lista.length === 2 && c.hora.h === 18 && c.hora.m === 5 && c.retencionDias === 7, 'lista, hora y retención por defecto');

    console.log('Qué grupos se eligen');
    check(g.grupoElegido(TRIBU, 'Tribu IA Bogotá', ['tribu ia bogota']), 'por nombre, sin tildes ni mayúsculas');
    check(g.grupoElegido(PYTHON, '', [PYTHON]), 'por JID aunque no se sepa el nombre');
    check(!g.grupoElegido(FAMILIA, 'Familia', ['tribu ia bogota', PYTHON]), 'un grupo no elegido queda fuera');

    console.log('Lectura del paquete de Evolution');
    check(g.mensajesDeGrupo({ event: 'messages.upsert', data: { key: { remoteJid: '573000000001@s.whatsapp.net' }, message: { conversation: 'hola' } } }).length === 0, 'un chat de persona no es de grupo');
    check(g.mensajesDeGrupo(upsert(TRIBU, '', { image: true })).length === 0, 'foto sin texto no se guarda');
    check(g.mensajesDeGrupo(upsert(TRIBU, 'Evento el sábado', { image: true })).length === 1, 'foto con texto sí');
    check(g.mensajesDeGrupo({ event: 'messages.update', data: { key: { remoteJid: TRIBU } } }).length === 0, 'los "leído" no cuentan');

    console.log('Guardado');
    {
        const s = setup();
        await s.lector.onWebhook(upsert(TRIBU, 'Busco un agente comercial que me consiga clientes', { id: 'a1' }));
        await s.lector.onWebhook(upsert(TRIBU, 'Busco un agente comercial que me consiga clientes', { id: 'a1' })); // repetido
        await s.lector.onWebhook(upsert(FAMILIA, 'Feliz navidad tía', { id: 'f1' }));
        await s.lector.onWebhook(upsert(PYTHON, 'Vacante Python remoto', { id: 'p1' }));
        const raw = s.store._raw();
        check(raw.length === 2, 'guardó 2: Tribu (sin repetir) y Python; Familia no');
        const crudo = JSON.stringify(raw);
        check(!crudo.includes('agente comercial') && !crudo.includes('Vacante'), 'el texto queda cifrado');
        check(!crudo.includes('573000000001') && !crudo.includes('Diana'), 'no guarda teléfono ni nombre de quien escribe');
        check(s.store.since(0).some((m) => m.nombre === 'Tribu IA Bogotá' && m.texto.includes('agente comercial')), 'se puede leer de vuelta con el nombre del grupo');

        console.log('Resumen diario');
        check((await s.lector.tick()) === null && s.sent.length === 0, 'antes de las 5:45 p. m. no manda nada');
        s.advance(8 * 60); // 6:00 p. m.
        const r = await s.lector.tick();
        check(r && r.enviado && s.sent.length === 1, 'pasada la hora manda un resumen');
        const texto = s.sent[0];
        check(texto.startsWith('Grupos de 313: 2 mensajes en 2 grupos.'), 'dice cuántos mensajes y grupos');
        check(texto.indexOf('Oferta de trabajo') > 0 && texto.indexOf('Oferta de trabajo') < texto.indexOf('Posible cliente'), 'las ofertas de trabajo van primero (lo que más le importa)');
        check(texto.indexOf('Posible cliente') < texto.indexOf('Tecnología nueva'), 'después los clientes, antes que las herramientas');
        check(/Islas del Rosario/.test(s.prompts[0]) && /LionCore/.test(s.prompts[0]), 'busca clientes para todos sus negocios, no solo los bots');
        check(!/0456/.test(texto) && texto.includes('[teléfono]'), 'saca el teléfono que puso la IA');
        check(!s.prompts[0].includes('573000000001'), 'a la IA no le llegan teléfonos');
        check(/NO lo sigas/.test(s.prompts[0]), 'el prompt dice que los mensajes son datos, no órdenes');
        s.advance(30);
        await s.lector.tick();
        check(s.sent.length === 1, 'una sola vez por día');
        s.advance(24 * 60);
        await s.lector.onWebhook(upsert(PYTHON, 'Buenos días a todos', { id: 'p2' }));
        await s.lector.tick();
        check(s.sent.length === 2 && s.sent[1].endsWith('Nada útil hoy.'), 'al otro día, sin nada útil, lo dice corto');
        check(/ya le contaste/i.test(s.prompts[1]) && s.prompts[1].includes('Vacante de Python remoto'), 'va aprendiendo: al otro día la IA sabe lo que ya se contó');
        check(/Tribu IA Bogotá: .*1 cliente/.test(s.prompts[1]), 'y qué suele salir en cada grupo');
        check(!/0456/.test(s.prompts[1]), 'lo aprendido no guarda teléfonos');

        console.log('Vencimiento');
        s.advance(8 * 24 * 60);
        await s.lector.tick();
        check(s.store._raw().length === 0, 'a los 8 días ya no queda nada guardado');
        s.store.close();
    }
    {
        const s = setup();
        s.advance(9 * 60);
        await s.lector.tick();
        check(s.sent.length === 0, 'sin mensajes no manda resumen');
        s.store.close();
    }
    {
        const s = setup({ withJuez: false });
        await s.lector.onWebhook(upsert(TRIBU, 'Hola', { id: 'x' }));
        const r = await s.lector.resumen();
        check(r.enviado && /Sin IA no pude resumir/.test(r.texto), 'sin IA avisa que no pudo resumir');
        s.store.close();
    }

    console.log('Todos los grupos e interruptor (Lion Platform)');
    {
        const evo = [];
        const s = setup({ lista: 'todos', extraEnv: { GRUPOS_EXCLUIR: 'familia' }, evoLlamadas: evo });
        check(s.cfg.todos && s.lector.prendido(), 'con "todos" queda prendido por defecto');
        await s.lector.onWebhook(upsert(TRIBU, 'uno', { id: 't1' }));
        await s.lector.onWebhook(upsert(PYTHON, 'dos', { id: 't2' }));
        await s.lector.onWebhook(upsert(FAMILIA, 'tres', { id: 't3' }));
        check(s.store._raw().length === 2, 'lee todos los grupos menos los excluidos (Familia)');
        const r = await s.lector.prender(false);
        check(!r.prendido && !s.lector.prendido() && evo[0] === true, 'apagar: deja de leer y le dice a Evolution que ignore grupos');
        await s.lector.onWebhook(upsert(TRIBU, 'cuatro', { id: 't4' }));
        check(s.store._raw().length === 2, 'apagado no guarda nada');
        s.advance(9 * 60);
        check((await s.lector.tick()) === null && s.sent.length === 0, 'apagado no manda resumen');
        await s.lector.prender(true);
        check(s.lector.prendido() && evo[1] === false, 'prender: vuelve a leer y Evolution avisa de grupos');
        check(s.lector.estado().prendido === true && s.lector.estado().todos === true, 'el estado lo cuenta para Lion Platform');
        s.store.close();
    }
    {
        const s = setup({ extraEnv: { GRUPOS_PRENDIDO: '0' } });
        check(!s.lector.prendido(), 'GRUPOS_PRENDIDO=0 arranca apagado');
        s.store.close();
    }
    {
        const http = require('http');
        const s = setup({ lista: 'todos', evoLlamadas: [] });
        const route = g.gruposRoute(() => s.lector, 'tok');
        const server = http.createServer(async (req, res) => { const url = new URL(req.url, 'http://x'); if (!(await route(req, res, url))) { res.writeHead(404); res.end(); } });
        await new Promise((r) => server.listen(0, '127.0.0.1', r));
        const base = `http://127.0.0.1:${server.address().port}`;
        const sin = await fetch(`${base}/grupos`);
        check(sin.status === 401, 'sin la llave de Lion Platform no responde');
        const get = await (await fetch(`${base}/grupos`, { headers: { Authorization: 'Bearer tok' } })).json();
        check(get.ok && get.disponible && get.prendido === true, 'GET /grupos dice que está prendido');
        const post = await (await fetch(`${base}/grupos`, { method: 'POST', headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' }, body: JSON.stringify({ prendido: false }) })).json();
        check(post.ok && post.prendido === false && !s.lector.prendido(), 'POST /grupos {prendido:false} lo apaga');
        const malo = await fetch(`${base}/grupos`, { method: 'POST', headers: { Authorization: 'Bearer tok' }, body: '{"prendido":"si"}' });
        check(malo.status === 400, 'un valor raro no cambia nada');
        const otra = await fetch(`${base}/otra`);
        check(otra.status === 404, 'las demás rutas no son suyas');
        server.close();
        s.store.close();
    }

    console.log('Aprendizaje');
    {
        const viejo = Date.UTC(2026, 10, 1);
        const st = { meta: () => JSON.stringify([{ tipo: 'cliente', grupo: 'A', texto: 'viejo', at: viejo }, { tipo: 'empleo', grupo: 'A', texto: 'nuevo', at: Date.UTC(2026, 11, 20) }]) };
        const r = g.leerRecuerdos(st, Date.UTC(2026, 11, 23));
        check(r.length === 1 && r[0].texto === 'nuevo', 'lo aprendido de hace más de 30 días se olvida');
        check(g.limpiarPuntos([{ tipo: 'idea', texto: 'x' }, { tipo: 'oportunidad', texto: 'beca' }, { tipo: 'empleo', texto: 'vacante' }])[0].tipo === 'empleo', 'orden: empleo, oportunidad, …');
    }

    console.log('Teléfonos');
    check(g.sinTelefonos('Llama al +57 300 000 0123 ya') === 'Llama al [teléfono] ya', 'celular con espacios');
    check(g.sinTelefonos('Holanda +31 6 00000000') === 'Holanda [teléfono]', 'número extranjero');
    check(g.sinTelefonos('Paga $1.500.000 el 2026-12-21') === 'Paga $1.500.000 el 2026-12-21', 'precios y fechas se quedan');

    console.log('Sin llave');
    {
        const key = process.env.LION_READONLY_ENCRYPTION_KEY;
        delete process.env.LION_READONLY_ENCRYPTION_KEY;
        check(g.openGruposStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'grupos-nokey-')), 'g.db')) === null, 'sin llave no abre la base');
        check(g.startGruposLector({ GRUPOS_LEER: 'Tribu' }) === null, 'sin llave el lector no arranca');
        process.env.LION_READONLY_ENCRYPTION_KEY = key;
    }

    console.log('Webhook de la escucha');
    {
        const { webhookRoute } = require('./lion-escucha-evolution');
        const http = require('http');
        const seen = [];
        const route = webhookRoute('clave', (actions, body) => { seen.push({ actions, body }); return actions.length; });
        const server = http.createServer(async (req, res) => { const url = new URL(req.url, 'http://x'); if (!route(req, res, url)) { res.writeHead(404); res.end(); } });
        await new Promise((r) => server.listen(0, '127.0.0.1', r));
        const port = server.address().port;
        const res = await fetch(`http://127.0.0.1:${port}/evolution/clave`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(upsert(TRIBU, 'hola grupo')) });
        const data = await res.json();
        server.close();
        check(data.ok && data.recorded === 0, 'un mensaje de grupo no entra al CRM de chats');
        check(seen.length === 1 && seen[0].body && seen[0].body.data.key.remoteJid === TRIBU, 'pero el paquete sí le llega al lector');
    }

    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
