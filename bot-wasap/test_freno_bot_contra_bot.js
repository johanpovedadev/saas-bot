'use strict';
/**
 * Freno bot contra bot (services/botLoopGuard.js). Incidente real: el bot de Bri Pilates se encontró con otro bot,
 * se respondieron sin parar y WhatsApp le bloqueó el celular. Sin WhatsApp real, reloj falso.
 * Qué se prueba:
 *  - Un chat que contesta al instante (o con textos largos imposibles de escribir tan rápido) se silencia a la 3ª vez.
 *  - El mismo mensaje repetido 3 veces se silencia. 15 mensajes en 2 min se silencia.
 * *  - Tope por chat (15 mensajes del bot en 2 min) y tope general (60 en 1 min -> pausa de 5 min).
 *  - Una persona real, aunque conteste rápido "sí" o pida un helado con varias respuestas, NO se silencia.
 *  - Los avisos a la administración siempre pasan; el aviso sale una sola vez; vence a las 12 h.
 *  - say() de verdad no envía cuando el freno está puesto.
 * Uso: node test_freno_bot_contra_bot.js
 */
process.env.BUSINESS_KEY = process.env.BUSINESS_KEY || 'pilates_clientas';
process.env.LOOP_GUARD = '1'; // en pruebas va apagado salvo que se pida
const G = require('./services/botLoopGuard');

let passed = 0;
let failed = 0;
function check(cond, label) { if (cond) { passed++; console.log(`  ✅ ${label}`); } else { failed++; console.log(`  ❌ ${label}`); } }
const S = 1000;
const persona0 = () => '573001112222@c.us';
const M = 60 * S;

(async () => {
    console.log('\n🛑 Freno bot contra bot\n');

    console.log('1) Otro bot que contesta al instante');
    let ctx = {};
    let t = 1e12;
    const otro = '573009990001@c.us';
    let v;
    for (let i = 0; i < 3; i++) {
        G.beforeSend(ctx, otro, t);
        t += 1200;
        v = G.onIncoming(ctx, otro, `Hola! Gracias por escribir a Tienda XYZ, mensaje ${i}`, t);
        t += 1500;
    }
    check(v.block && v.justMuted, 'a la 3ª respuesta instantánea se silencia');
    check(G.beforeSend(ctx, otro, t).allow === false, 'ya no se le envía nada');
    check(G.onIncoming(ctx, otro, 'otro', t + 5 * S).block === true, 'y lo que escriba se ignora');
    check(G.isMuted(ctx, otro, t + 11 * 60 * M) && !G.isMuted(ctx, otro, t + 12 * 60 * M + S), 'el silencio dura 12 horas');

    console.log('\n2) Bot "lento" pero con textos largos');
    ctx = {}; t = 1e12;
    const largo = 'Gracias por comunicarte con nosotros. En este momento no podemos atenderte, te responderemos lo antes posible 🙏';
    for (let i = 0; i < 3; i++) { G.beforeSend(ctx, otro, t); t += 6 * S; v = G.onIncoming(ctx, otro, `${largo} ${i}`, t); t += 2 * S; }
    check(v.block, '80+ letras en 6 s, 3 veces: se silencia');

    console.log('\n3) Repite el mismo mensaje / escribe demasiado');
    ctx = {}; t = 1e12;
    for (let i = 0; i < 3; i++) { G.beforeSend(ctx, otro, t + i * 30 * S); v = G.onIncoming(ctx, otro, ['MENU', 'menú', 'Menu '][i], t + i * 30 * S + 5 * S); }
    check(v.block, 'el mismo mensaje 3 veces, cada vez justo después del bot: se silencia');
    ctx = {}; t = 1e12;
    G.beforeSend(ctx, persona0(), t);
    const h = [G.onIncoming(ctx, persona0(), 'hola', t + 40 * S), G.onIncoming(ctx, persona0(), 'hola', t + 70 * S), G.onIncoming(ctx, persona0(), 'hola', t + 100 * S)];
    check(h.every((x) => !x.block), 'una persona que escribe "hola" 3 veces porque el bot se demora: NO se silencia');
    check(!G.onIncoming({}, otro, 'x', t, { isAdmin: true }).block, 'los números de la administración nunca se frenan');
    ctx = {}; t = 1e12;
    for (let i = 0; i < 15; i++) v = G.onIncoming(ctx, otro, `msg ${i}`, t + i * 7 * S);
    check(v.block, '15 mensajes en 2 minutos: se silencia');

    console.log('\n4) Una persona real NO se silencia');
    ctx = {}; t = 1e12;
    const persona = '573001234567@c.us';
    const respuestas = ['si', 'el lunes', 'en la mañana', 'a las 7', 'Laura'];
    let algunBloqueo = false;
    for (const r of respuestas) {
        G.beforeSend(ctx, persona, t);
        t += 4 * S; // lee y contesta en 4 segundos
        if (G.onIncoming(ctx, persona, r, t).block) algunBloqueo = true;
        t += 2 * S;
    }
    check(!algunBloqueo, 'preguntas cerradas contestadas rápido: sigue normal');
    ctx = {}; t = 1e12;
    let enviosOk = 0;
    for (let turno = 0; turno < 5; turno++) {
        G.onIncoming(ctx, persona, `quiero ${turno} helados de fresa`, t);
        for (let k = 0; k < 3; k++) { if (G.beforeSend(ctx, persona, t + k * S).allow) enviosOk++; }
        t += 20 * S;
    }
    check(enviosOk === 15, 'pedido rápido de helado (3 mensajes por turno, 5 turnos en 2 min): todo se envía');
    ctx = {}; t = 1e12;
    G.beforeSend(ctx, persona, t);
    check(!G.onIncoming(ctx, persona, 'ok', t + 1500).block && !G.onIncoming(ctx, persona, 'gracias', t + 9000).block, 'un "ok" rápido suelto no basta para silenciar');

    console.log('\n5) Topes del bot');
    ctx = {}; t = 1e12;
    let r;
    for (let i = 0; i < 16; i++) r = G.beforeSend(ctx, persona, t + i * 5 * S);
    check(r.allow === false && r.justMuted, 'más de 15 mensajes a un chat en 2 min: se frena');
    ctx = {}; t = 1e12;
    for (let i = 0; i < 61; i++) r = G.beforeSend(ctx, `57300000${String(i).padStart(4, '0')}@c.us`, t + i * 500);
    check(r.allow === false && r.justPaused, '60 mensajes en 1 min entre todos: pausa general');
    check(G.beforeSend(ctx, '573005550000@c.us', t + 4 * M).allow === false && G.beforeSend(ctx, '573005550000@c.us', t + 6 * M).allow === true, 'la pausa dura 5 min y vuelve sola');
    check(G.beforeSend(ctx, '573005550001@c.us', t + 31 * S, { isAdmin: true }).allow === true, 'los avisos a la administración siempre pasan');
    check(G.shouldAlertOnce(ctx, 'k') === true && G.shouldAlertOnce(ctx, 'k') === false, 'cada aviso sale una sola vez');
    check(/Freno de seguridad/.test(G.alertText(otro, 'x')) && /wa\.me\/573009990001/.test(G.alertText(otro, 'x')), 'el aviso trae el enlace al chat');

    console.log('\n6) say() de verdad respeta el freno');
    const { say } = require('./services/bot_core');
    const sent = [];
    const sock = { sendMessage: async (jid, text) => { sent.push({ jid, text }); return { id: { _serialized: `m${sent.length}` } }; }, sendPresenceAvailable: async () => {}, getChatById: async () => ({ sendStateTyping: async () => {} }) };
    process.env.TIME_WRITING_SIMULATION_MS = '1';
    const ctxS = {};
    for (let i = 0; i < 3; i++) { G.beforeSend(ctxS, otro, Date.now()); G.onIncoming(ctxS, otro, `respuesta automática ${i}`, Date.now()); }
    const res = await say(sock, otro, 'Hola 😊', ctxS);
    check(res === null && !sent.some((m) => m.jid === otro), 'a un chat silenciado say() no le envía');
    await say(sock, persona, 'Hola 😊', ctxS);
    check(sent.some((m) => m.jid === persona), 'a los demás sí');

    console.log('\n7) Se puede apagar');
    process.env.LOOP_GUARD = '0';
    ctx = {};
    for (let i = 0; i < 20; i++) r = G.beforeSend(ctx, persona, 1e12 + i);
    check(r.allow === true, 'LOOP_GUARD=0 lo apaga');
    delete process.env.LOOP_GUARD;
    ctx = {};
    for (let i = 0; i < 20; i++) r = G.beforeSend(ctx, persona, 1e12 + i);
    check(r.allow === true, 'en las demás pruebas automáticas va apagado (no les cambia nada)');

    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})();
