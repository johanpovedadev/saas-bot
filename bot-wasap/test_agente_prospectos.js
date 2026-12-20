'use strict';

/**
 * Pruebas del AGENTE DE PROSPECTOS del 313 (20 dic 2026). IA SIMULADA siempre: ningún token real, nada sale a la red.
 *
 * Qué se prueba:
 *  1. Apagado por defecto: sin PROSPECTOS_AGENTE=1 no arranca y no hace nada.
 *  2. Un prospecto nuevo del video: espera como una persona, contesta UNA vez (junta los mensajes seguidos), sin precio.
 *  3. Un amigo o un cliente de la tienda (la IA dice "no"): no le contesta nada.
 *  4. "no_se" (solo "hola"): no contesta y le avisa a Johan.
 *  5. Chat viejo (ya había mensajes): no lo toca.
 *  6. Johan escribe en el chat: el agente se calla ahí; el eco de lo que mandó el agente NO cuenta como Johan.
 *  7. Demo acordada: confirma, avisa a Johan con el día y deja el chat a Johan.
 *  8. La IA trae precio o enlace: no se manda y se avisa.
 *  9. La IA no responde: no se manda nada y se avisa (nunca se pierde el chat).
 * 10. Seguimiento: no antes de 48 h, sí después (en horario, nunca domingo), una sola vez; luego "frío" y aviso.
 * 11. Mensaje de noche: contesta a las 7 a. m.
 * 12. Freno bot contra bot: otro bot que contesta al instante queda frenado y avisado.
 * 13. "Pasar a Johan" (pide hablar con él o se molesta): manda la frase corta, avisa y se calla.
 * 14. Números ignorados (el propio 313) y la instrucción a la IA (sin precios, honesta si preguntan si es bot).
 * 15. Evolution: sendText manda al endpoint correcto y la escucha arranca sin el agente por defecto.
 */

process.env.NODE_ENV = 'test';
const assert = require('assert');
const A = require('./services/agenteProspectos');

let fallas = 0;
let total = 0;
function check(cond, msg) {
    total++;
    if (cond) console.log(`  ✅ ${msg}`);
    else { fallas++; console.log(`  ❌ ${msg}`); }
}

// Domingo 20 dic 2026 a las 10:00 a. m. de Bogotá (15:00 UTC). El lunes 21 es día hábil.
const DOM_10AM = Date.UTC(2026, 11, 20, 15, 0, 0);
const LUN_10AM = DOM_10AM + 24 * 3600 * 1000;
const PHONE = '573001112233@c.us';

/** Arma un agente de prueba con IA simulada, WhatsApp falso, historial real en memoria y reloj manejable. */
function montar({ respuestas = [], env = {}, inicio = LUN_10AM } = {}) {
    let t = inicio;
    const enviados = [];
    const avisos = [];
    const prompts = [];
    const hist = new Map();
    let n = 0;
    const cola = [...respuestas];
    const cfg = A.agenteConfig({ PROSPECTOS_AGENTE: '1', ...env });
    const agente = A.createAgenteProspectos(cfg, {
        ai: async (prompt) => { prompts.push(prompt); const r = cola.shift(); return typeof r === 'function' ? r(prompt) : r; },
        send: async (phone, text) => {
            enviados.push({ phone, text, at: t });
            const id = `AGENTE${++n}`;
            (hist.get(phone) || hist.set(phone, []).get(phone)).push({ fromMe: true, text, timestamp: new Date(t).toISOString() });
            return { key: { id } };
        },
        history: (phone) => hist.get(phone) || [],
        alert: async (text) => { avisos.push(text); return true; },
        store: A.memoryStore(),
        now: () => t,
        random: () => 0.5
    });
    /** Llega un mensaje (como lo hace la escucha: primero queda en el historial, luego el agente lo ve). */
    async function llega(text, { phone = PHONE, fromMe = false, id } = {}) {
        (hist.get(phone) || hist.set(phone, []).get(phone)).push({ fromMe, text, timestamp: new Date(t).toISOString() });
        return agente.onMessage({ kind: 'message', phone, fromMe, text, id });
    }
    return {
        agente, enviados, avisos, prompts, hist, llega,
        avanzar: (ms) => { t += ms; },
        ahora: () => t,
        tick: () => agente.tick()
    };
}

const MIN = 60 * 1000;
const HORA = 60 * MIN;

const R = {
    preguntaNegocio: { es_prospecto: 'si', accion: 'responder', respuesta: '¡Hola! Qué bueno que escribiste 🦁 ¿Qué negocio tienes?', negocio: '', demo: { acordada: false, cuando: '' }, motivo: 'vino por el video' },
    preguntaDolor: { es_prospecto: 'si', accion: 'responder', respuesta: 'Una barbería, qué bien. ¿Quién te contesta hoy el WhatsApp mientras atiendes?', negocio: 'barbería', demo: { acordada: false, cuando: '' }, motivo: 'ya sé el negocio' },
    ofreceDemo: { es_prospecto: 'si', accion: 'responder', respuesta: 'Te entiendo. ¿Te muestro en 15 minutos cómo respondería con tu barbería? ¿Martes 7 p. m. o miércoles 7:30 p. m.?', negocio: 'barbería', demo: { acordada: false, cuando: '' }, motivo: 'ofrezco demo' },
    demoOk: { es_prospecto: 'si', accion: 'responder', respuesta: 'Listo, martes 7 p. m. Johan te escribe para confirmar 🙌', negocio: 'barbería', demo: { acordada: true, cuando: 'martes 22 dic, 7 p. m.' }, motivo: 'eligió' },
    amigo: { es_prospecto: 'no', accion: 'callar', respuesta: '', negocio: '', demo: { acordada: false }, motivo: 'es un amigo' },
    noSe: { es_prospecto: 'no_se', accion: 'callar', respuesta: '', negocio: '', demo: { acordada: false }, motivo: 'solo saludó' },
    conPrecio: { es_prospecto: 'si', accion: 'responder', respuesta: 'Vale $30.000 al mes, ¿te animas?', negocio: '', demo: { acordada: false }, motivo: '' },
    conEnlace: { es_prospecto: 'si', accion: 'responder', respuesta: 'Mira aquí: https://ejemplo.com', negocio: '', demo: { acordada: false }, motivo: '' },
    seguimiento: { es_prospecto: 'si', accion: 'responder', respuesta: 'Te cuento algo: a las 9 de la noche el agente le contestaría a tu cliente y le dejaría la cita. ¿Martes o miércoles para mostrártelo?', negocio: 'barbería', demo: { acordada: false }, motivo: 'seguimiento con valor' },
    pasar: { es_prospecto: 'si', accion: 'pasar_a_johan', respuesta: 'Claro, Johan te escribe hoy mismo 🙌', negocio: '', demo: { acordada: false }, motivo: 'pidió hablar con Johan' }
};

(async () => {
    console.log('\n1) Apagado por defecto');
    {
        check(A.agenteConfig({}).enabled === false, 'sin PROSPECTOS_AGENTE no está prendido');
        check(A.startAgenteProspectos({}, {}) === null, 'startAgenteProspectos devuelve null si está apagado');
        const cfg = A.agenteConfig({});
        let llamadas = 0;
        const ag = A.createAgenteProspectos(cfg, { ai: async () => { llamadas++; return R.preguntaNegocio; }, send: async () => { llamadas++; }, store: A.memoryStore() });
        await ag.onMessage({ kind: 'message', phone: PHONE, fromMe: false, text: 'Hola, vi el video del león' });
        await ag.tick();
        check(llamadas === 0, 'apagado: ni llama a la IA ni manda nada');
        check(A.startAgenteProspectos({ PROSPECTOS_AGENTE: '1' }, { evo: { sendText() {} }, chatHistory: { getRecentMessages: () => [] }, ai: async () => null }) === null,
            'prendido pero sin Telegram para avisar: no arranca (falla cerrado)');
    }

    console.log('\n2) Prospecto nuevo del video: espera, junta los mensajes y contesta una vez');
    {
        const m = montar({ respuestas: [R.preguntaNegocio] });
        await m.llega('Hola');
        m.avanzar(10 * 1000);
        await m.llega('vi el video de Lion del agente de citas');
        await m.tick();
        check(m.enviados.length === 0, 'no contesta en el segundo 0 (espera como persona)');
        m.avanzar(2 * MIN);
        await m.tick();
        check(m.enviados.length === 1, 'contesta UNA sola vez a los dos mensajes juntos');
        check(/qué negocio/i.test(m.enviados[0].text), 'pregunta qué negocio tiene');
        check(m.prompts.length === 1 && /vi el video de Lion/.test(m.prompts[0]) && /Persona: Hola/.test(m.prompts[0]), 'la IA ve toda la conversación');
        check(m.agente.estado(PHONE).estado === 'conversando', 'queda en "conversando"');
        await m.tick();
        check(m.enviados.length === 1, 'no repite la respuesta en el siguiente tick');
    }

    console.log('\n3) Amigo o cliente de la tienda: no le contesta');
    {
        const m = montar({ respuestas: [R.amigo] });
        await m.llega('Quiubo parce, ¿qué más? ¿vamos el sábado?');
        m.avanzar(3 * MIN);
        await m.tick();
        check(m.enviados.length === 0, 'no le escribe nada');
        check(m.agente.estado(PHONE).estado === 'no_es', 'el chat queda marcado como "no es prospecto"');
        await m.llega('¿sí o qué?');
        m.avanzar(3 * MIN);
        await m.tick();
        check(m.enviados.length === 0 && m.prompts.length === 1, 'tampoco después: ni vuelve a gastar IA');
        check(m.avisos.length === 0, 'no molesta a Johan con un amigo');
    }

    console.log('\n4) No se sabe (solo "hola"): no contesta y avisa');
    {
        const m = montar({ respuestas: [R.noSe] });
        await m.llega('hola');
        m.avanzar(3 * MIN);
        await m.tick();
        check(m.enviados.length === 0, 'no le contesta');
        check(m.avisos.length === 1 && /no supe si viene por el agente/.test(m.avisos[0]), 'le avisa a Johan para que lo revise');
    }

    console.log('\n5) Chat viejo: no lo toca');
    {
        const m = montar({ respuestas: [R.preguntaNegocio] });
        m.hist.set(PHONE, [{ fromMe: false, text: 'Hola Johan, ¿tienes el cargador?', timestamp: '2026-12-10T10:00:00Z' }, { fromMe: true, text: 'Sí señor', timestamp: '2026-12-10T10:05:00Z' }]);
        const r = await m.llega('¿Y el bot de citas cómo es?');
        m.avanzar(3 * MIN);
        await m.tick();
        check(r === 'viejo' && m.enviados.length === 0 && m.prompts.length === 0, 'chat con historial anterior: ni IA ni respuesta');
    }

    console.log('\n6) Johan escribe en el chat: el chat es suyo (el eco del agente no cuenta)');
    {
        const m = montar({ respuestas: [R.preguntaNegocio, R.preguntaDolor] });
        await m.llega('Hola, quiero el agente para mi barbería');
        m.avanzar(2 * MIN);
        await m.tick();
        const eco = await m.agente.onMessage({ kind: 'message', phone: PHONE, fromMe: true, text: m.enviados[0].text, id: 'AGENTE1' });
        check(eco === 'eco' && m.agente.estado(PHONE).estado === 'conversando', 'el eco de Evolution de lo que mandó el agente no lo confunde con Johan');
        await m.llega('Hola, soy Johan, te llamo ahorita', { fromMe: true, id: 'JOHAN1' });
        check(m.agente.estado(PHONE).estado === 'johan', 'cuando Johan escribe, el chat queda de Johan');
        await m.llega('dale, gracias');
        m.avanzar(3 * MIN);
        await m.tick();
        check(m.enviados.length === 1, 'el agente no vuelve a escribir en ese chat');
        // Johan escribe primero (por ejemplo, su prospección): el agente nunca se mete.
        const m2 = montar({ respuestas: [R.preguntaNegocio] });
        await m2.llega('Hola, te escribe Johan', { fromMe: true, id: 'J0' });
        await m2.llega('hola, ¿qué es?');
        m2.avanzar(3 * MIN);
        await m2.tick();
        check(m2.enviados.length === 0, 'si Johan escribió primero, el agente no contesta');
    }

    console.log('\n7) Conversación completa hasta la demo');
    {
        const m = montar({ respuestas: [R.preguntaNegocio, R.preguntaDolor, R.ofreceDemo, R.demoOk] });
        await m.llega('Hola! vi el video del león, me interesa el agente');
        m.avanzar(2 * MIN); await m.tick();
        await m.llega('tengo una barbería');
        m.avanzar(2 * MIN); await m.tick();
        await m.llega('yo mismo, y se me quedan mensajes cuando estoy cortando');
        m.avanzar(2 * MIN); await m.tick();
        check(/martes|miércoles/i.test(m.enviados[2].text), 'ofrece la demo con dos opciones');
        await m.llega('el martes a las 7 me sirve');
        m.avanzar(2 * MIN); await m.tick();
        check(m.enviados.length === 4 && /Johan te escribe/.test(m.enviados[3].text), 'confirma corto que Johan le escribe');
        const st = m.agente.estado(PHONE);
        check(st.estado === 'demo' && /martes/.test(st.demo), 'queda en "demo" con el día');
        check(m.avisos.some((x) => /quiere la demo: martes 22 dic, 7 p\. m\./.test(x) && /barbería/.test(x)), 'avisa a Johan con el negocio y el día');
        await m.llega('¿y qué necesito?');
        m.avanzar(3 * MIN); await m.tick();
        check(m.enviados.length === 4, 'después de la demo el chat es de Johan: el agente no sigue');
    }

    console.log('\n8) La IA trae precio o enlace: no se manda');
    {
        for (const [nombre, r, motivo] of [['precio', R.conPrecio, /precio/], ['enlace', R.conEnlace, /enlace/]]) {
            const m = montar({ respuestas: [r] });
            await m.llega('Hola, ¿cuánto vale el agente de citas?');
            m.avanzar(2 * MIN); await m.tick();
            check(m.enviados.length === 0 && m.avisos.length === 1 && motivo.test(m.avisos[0]), `con ${nombre}: no sale y Johan recibe el aviso`);
        }
        check(A.motivoParaNoMandar('Hola, ¿qué negocio tienes?') === null, 'un mensaje normal pasa la revisión');
        check(A.motivoParaNoMandar('Te sale en 50 mil') === 'trae un precio', '"50 mil" cuenta como precio');
        check(A.motivoParaNoMandar('Soy tu asistente virtual') !== null, 'no se presenta como asistente virtual');
        check(A.motivoParaNoMandar('Escríbeme al 300 123 4567') !== null, 'no pasa números de teléfono');
    }

    console.log('\n9) La IA no responde: nada sale y Johan se entera');
    {
        const m = montar({ respuestas: [null] });
        await m.llega('Hola, me interesa el bot de citas');
        m.avanzar(2 * MIN); await m.tick();
        check(m.enviados.length === 0 && m.avisos.length === 1 && /Respóndele tú/.test(m.avisos[0]), 'sin IA: aviso con el último mensaje');
        const m2 = montar({ respuestas: ['esto no es json'] });
        await m2.llega('Hola, me interesa el bot de citas');
        m2.avanzar(2 * MIN); await m2.tick();
        check(m2.enviados.length === 0 && m2.avisos.length === 1, 'respuesta rota de la IA: igual, aviso y nada sale');
        const m3 = montar({ respuestas: [() => { throw new Error('cuota'); }] });
        await m3.llega('Hola, me interesa el bot de citas');
        m3.avanzar(2 * MIN); await m3.tick();
        check(m3.enviados.length === 0 && m3.avisos.length === 1, 'la IA falla con error: aviso y nada sale');
    }

    console.log('\n10) Seguimiento a los 2 días, una vez, en horario');
    {
        const m = montar({ respuestas: [R.preguntaNegocio, R.seguimiento] });
        await m.llega('Hola, vi el video del agente');
        m.avanzar(2 * MIN); await m.tick();
        m.avanzar(24 * HORA); await m.tick();
        check(m.enviados.length === 1, 'a las 24 h todavía no escribe');
        m.avanzar(26 * HORA); await m.tick();
        check(m.enviados.length === 2 && /9 de la noche/.test(m.enviados[1].text), 'pasadas 48 h manda UN seguimiento con algo de valor');
        check(/SEGUIMIENTO/.test(m.prompts[1]), 'la IA sabe que es un seguimiento');
        const b = A.bogota(m.enviados[1].at);
        check(b.dia !== 0 && b.minutos >= 9 * 60 && b.minutos < 18 * 60 + 30, 'el seguimiento sale en horario (lun–sáb, 9 a. m. a 6:30 p. m.)');
        m.avanzar(3 * 24 * HORA); await m.tick();
        check(m.enviados.length === 2, 'no manda un segundo seguimiento');
        check(m.agente.estado(PHONE).estado === 'frio' && m.avisos.some((x) => /no contestó ni el seguimiento/.test(x)), 'queda "frío" y le avisa a Johan');
        // Si contesta después, se retoma.
        const m2 = montar({ respuestas: [R.preguntaNegocio, R.preguntaDolor] });
        await m2.llega('Hola, vi el video del agente');
        m2.avanzar(2 * MIN); await m2.tick();
        m2.avanzar(8 * HORA);
        await m2.llega('perdón, tengo una barbería');
        m2.avanzar(2 * MIN); await m2.tick();
        check(m2.enviados.length === 2 && /barbería/.test(m2.enviados[1].text), 'si contesta antes del seguimiento, sigue la conversación normal');
        // Un sábado a las 8 p. m.: el seguimiento espera al lunes 9 a. m. (nunca domingo).
        const sab = A.siguienteVentana(Date.UTC(2026, 11, 27, 1, 0), 9 * 60, 18 * 60 + 30, (d) => d !== 0);
        const bs = A.bogota(sab);
        check(bs.dia === 1 && bs.minutos === 9 * 60, 'sábado de noche → lunes 9:00 (salta el domingo)');
    }

    console.log('\n11) Mensaje de noche: contesta a las 7 a. m.');
    {
        const noche = Date.UTC(2026, 11, 22, 4, 30); // lunes 21 dic, 11:30 p. m. de Bogotá
        const m = montar({ respuestas: [R.preguntaNegocio], inicio: noche });
        await m.llega('Hola, vi el video, me interesa para mi spa');
        m.avanzar(10 * MIN); await m.tick();
        check(m.enviados.length === 0, 'no contesta a medianoche');
        m.avanzar(8 * HORA); await m.tick();
        const b = A.bogota(m.enviados[0] && m.enviados[0].at);
        check(m.enviados.length === 1 && b.minutos >= 7 * 60 && b.minutos < 8 * 60, 'contesta a las 7 de la mañana');
    }

    console.log('\n12) Freno bot contra bot');
    {
        process.env.LOOP_GUARD = '1';
        const siempre = () => ({ ...R.preguntaDolor });
        const m = montar({ respuestas: Array(20).fill(siempre), env: { PROSPECTOS_ESPERA_MIN_SEG: '0', PROSPECTOS_ESPERA_MAX_SEG: '1' } });
        await m.llega('Hola, quiero info del agente de citas');
        m.avanzar(1000); await m.tick();
        for (let i = 0; i < 6; i++) {
            m.avanzar(500);
            await m.llega(`Gracias por escribir a Empresa XYZ. Un asesor te atenderá pronto. Opción ${i}`);
            m.avanzar(1000); await m.tick();
        }
        delete process.env.LOOP_GUARD;
        check(m.agente.estado(PHONE).estado === 'pasado', 'el chat queda frenado y pasado a Johan');
        check(m.avisos.some((x) => /dejé de contestarle|no le mandé nada/.test(x)), 'le avisa a Johan una vez');
        check(m.enviados.length <= 4, `no se queda contestando sin parar (mandó ${m.enviados.length})`);
    }

    console.log('\n13) Pide hablar con Johan');
    {
        const m = montar({ respuestas: [R.pasar] });
        await m.llega('Hola, vi el video del agente, ¿puedo hablar con Johan directamente?');
        m.avanzar(2 * MIN); await m.tick();
        check(m.enviados.length === 1 && /Johan te escribe/.test(m.enviados[0].text), 'manda la frase corta');
        check(m.agente.estado(PHONE).estado === 'pasado' && m.avisos.some((x) => /necesita que le escribas tú/.test(x)), 'avisa y deja el chat a Johan');
    }

    console.log('\n14) Ignorados e instrucción a la IA');
    {
        const m = montar({ respuestas: [R.preguntaNegocio] });
        const r = await m.agente.onMessage({ kind: 'message', phone: '573138777115@c.us', fromMe: false, text: 'prueba del agente' });
        check(r === null, 'el propio 313 se ignora');
        const p = A.armarPrompt({ historial: [{ fromMe: false, text: 'hola' }], estado: null, modo: 'responder', cfg: A.agenteConfig({ PROSPECTOS_AGENTE: '1' }), ahora: LUN_10AM });
        check(/NUNCA des precios/.test(p) && /NUNCA mandes enlaces/.test(p), 'la IA tiene prohibido dar precios y enlaces');
        check(/si te preguntan si eres un bot o una persona, di la verdad/.test(p), 'si le preguntan si es un bot, dice la verdad');
        check(/ES UN CHAT NUEVO/.test(p) && /"no_se"/.test(p), 'en un chat nuevo primero decide si es prospecto');
        check(/lunes 2026-12-21/.test(p), 'la IA sabe qué día es (para no inventar fechas)');
        const d = A.normalizarDecision('```json\n{"es_prospecto":"si","accion":"responder","respuesta":"Hola","demo":{"acordada":true,"cuando":"martes"}}\n```');
        check(d && d.demoAcordada === true && d.demoCuando === 'martes', 'lee el JSON aunque venga con ``` alrededor');
    }

    console.log('\n15) Evolution y la escucha');
    {
        const { createEvolutionClient } = require('./services/evolutionClient');
        const calls = [];
        const fakeFetch = async (url, opts) => { calls.push({ url, body: JSON.parse(opts.body) }); return { ok: true, text: async () => JSON.stringify({ key: { id: 'X1' } }) }; };
        const evo = createEvolutionClient({ url: 'http://127.0.0.1:8090', apikey: 'k', instance: 'johan313' }, { fetchImpl: fakeFetch });
        const r = await evo.sendText('573001112233', 'hola');
        check(calls[0].url.endsWith('/message/sendText/johan313') && calls[0].body.number === '573001112233' && r.key.id === 'X1', 'sendText usa /message/sendText de la instancia');
        const fs = require('fs');
        const src = fs.readFileSync(require.resolve('./lion-escucha-evolution.js'), 'utf8');
        check(/startAgenteProspectos\(env/.test(src) && /if \(agente\)/.test(src), 'la escucha solo llama al agente si arrancó');
        const os = require('os');
        const path = require('path');
        const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agente-')), 'p.json');
        const st = A.fileStore(file);
        st.save({ chats: { a: { estado: 'demo' } } });
        check(JSON.parse(fs.readFileSync(file, 'utf8')).chats.a.estado === 'demo', 'el estado de cada chat queda guardado en disco (sobrevive reinicios)');
    }

    console.log('\n16) Cambios mientras la IA piensa');
    {
        // Johan escribe mientras la IA está pensando: no se manda nada.
        let m;
        m = montar({ respuestas: [async () => { await m.llega('Hola, ya te atiendo yo', { fromMe: true, id: 'J9' }); return R.preguntaNegocio; }] });
        await m.llega('Hola, vi el video del agente');
        m.avanzar(2 * MIN); await m.tick();
        check(m.enviados.length === 0 && m.agente.estado(PHONE).estado === 'johan', 'si Johan escribe mientras la IA piensa, no sale nada');
        // La persona manda otro mensaje mientras la IA piensa: se vuelve a pensar con los dos.
        let m2;
        m2 = montar({ respuestas: [async () => { await m2.llega('tengo una peluquería'); return R.preguntaNegocio; }, R.preguntaDolor] });
        await m2.llega('Hola, vi el video del agente');
        m2.avanzar(2 * MIN); await m2.tick();
        check(m2.enviados.length === 0, 'llegó otro mensaje mientras pensaba: no manda la respuesta vieja');
        m2.avanzar(2 * MIN); await m2.tick();
        check(m2.enviados.length === 1 && /tengo una peluquería/.test(m2.prompts[1]), 'contesta una vez, ya con el mensaje nuevo');
        // La IA decide no insistir en el seguimiento: queda frío y no vuelve a llamar a la IA cada 15 s.
        const m3 = montar({ respuestas: [R.preguntaNegocio, { es_prospecto: 'si', accion: 'callar', respuesta: '' }] });
        await m3.llega('Hola, vi el video del agente');
        m3.avanzar(2 * MIN); await m3.tick();
        m3.avanzar(51 * HORA); await m3.tick(); await m3.tick(); await m3.tick();
        check(m3.prompts.length === 2 && m3.agente.estado(PHONE).estado === 'frio' && m3.enviados.length === 1, 'seguimiento que la IA calla: queda frío, sin repetir');
    }

    console.log(`\n${total - fallas}/${total} pruebas pasaron`);
    assert.strictEqual(fallas, 0, `${fallas} prueba(s) fallaron`);
})().catch((e) => { console.error(e); process.exit(1); });
