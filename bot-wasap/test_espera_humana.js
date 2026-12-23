'use strict';
/**
 * Paso a una persona que no deja al cliente "sin nada" (8 dic 2026). Caso real: Johan le escribió al bot de Bri
 * "me duele la oreja", el bot lo pasó a una persona, el aviso se fue al mismo número del bot y el chat quedó mudo.
 * Revisa: la espera vence sola (solo si se configura), el cliente que sigue escribiendo recibe un recordatorio (máx. uno
 * cada 30 min), el aviso llega también por Telegram y Bri no intenta cargar el catálogo de la heladería.
 * Sin WhatsApp ni Telegram reales. Uso: node test_espera_humana.js
 */
const assert = require('assert');
process.env.BUSINESS_KEY = 'heladeria';
process.env.FINANCE_DB_PATH = require('path').join(require('os').tmpdir(), 'leo_espera_test_' + process.pid + '.db');
process.env.WAITING_HUMAN_STORE_PATH = require('path').join(require('os').tmpdir(), 'espera_test_' + process.pid + '.json');

const handler = require('./handlers/handler.js');
const flowRegistry = require('./handlers/flowRegistry');
const heladeriaFlow = require('./handlers/flows/heladeria.flow.js');
const sessionService = require('./services/sessionService');
const waitingHumanStore = require('./services/waitingHumanStore');
const notificationService = require('./services/notificationService');
const botCore = require('./services/bot_core');
const PHASE = require('./utils/phases');

flowRegistry.register('heladeria', heladeriaFlow);
flowRegistry.register('ICE_CREAM', heladeriaFlow);

let fallas = 0;
function check(ok, label) { console.log(`${ok ? '✅' : '❌'} ${label}`); if (!ok) fallas++; }
const H = 60 * 60 * 1000;
const makeCtx = () => ({ sessions: {}, mutedChats: new Set(), carts: {}, lastSent: {}, botEnabled: true, order: {}, geminiKey: null, geminiAvailable: false, productsCache: [] });
const makeSock = (b) => ({ sendMessage: async (jid, text) => { b.push({ jid, text: String(text) }); }, getChatById: async () => null });

(async () => {
    const env = { ...process.env };
    const originalNotify = notificationService.notifyAdminsAboutCustomerIssue;
    const originalNeeded = notificationService.notifyHumanNeeded;
    notificationService.notifyAdminsAboutCustomerIssue = async () => {};
    notificationService.notifyHumanNeeded = async () => true;
    try {
        // 1. Cuándo vence la espera
        delete process.env.WAITING_HUMAN_MAX_MS;
        const now = Date.now();
        check(!handler.waitingHumanExpired({ frustrationTimestamp: now - 10 * H }, now), '1) sin configurar, la espera nunca vence (la heladería sigue igual)');
        process.env.WAITING_HUMAN_MAX_MS = String(2 * H);
        check(handler.waitingHumanExpired({ frustrationTimestamp: now - 3 * H }, now), '1) configurada a 2 h: a las 3 h sin movimiento vence');
        check(!handler.waitingHumanExpired({ frustrationTimestamp: now - 3 * H, waitingLastMsgAt: now - 10 * 60 * 1000 }, now),
            '1) si el cliente escribió hace 10 min (la dueña puede estar hablando con él), no vence');
        check(!handler.waitingHumanExpired({}, now), '1) sin fecha de paso a persona, no vence');

        // 2. Recordatorio al cliente mientras espera
        const sent = []; const sock = makeSock(sent); const ctx = makeCtx(); const jid = '573000006001@c.us';
        delete process.env.WAITING_HUMAN_ACK;
        check(!(await handler.maybeAckWaiting(sock, jid, {}, ctx)) && sent.length === 0, '2) sin WAITING_HUMAN_ACK no se le escribe nada');
        process.env.WAITING_HUMAN_ACK = '1'; process.env.OWNER_DISPLAY_NAME = 'Bri';
        const s = {};
        await handler.maybeAckWaiting(sock, jid, s, ctx, now);
        await handler.maybeAckWaiting(sock, jid, s, ctx, now + 5 * 60 * 1000);
        check(sent.length === 1 && /Bri/.test(sent[0].text), '2) con WAITING_HUMAN_ACK le dice que Bri ya está avisada, una sola vez');
        await handler.maybeAckWaiting(sock, jid, s, ctx, now + 31 * 60 * 1000);
        check(sent.length === 2, '2) pasados 30 min se le puede recordar otra vez');

        // 3. De punta a punta: escala, sigue esperando (con recordatorio) y a las 2 h el bot retoma
        {
            const ctx2 = makeCtx(); const jid2 = '573000006002@c.us'; const out = []; const sk = makeSock(out);
            sessionService.resetChat(jid2, ctx2);
            await handler.processIncomingMessage(sk, { from: jid2, text: 'mensaje repetido espera' }, ctx2);
            await handler.processIncomingMessage(sk, { from: jid2, text: 'mensaje repetido espera' }, ctx2);
            check(ctx2.sessions[jid2].phase === PHASE.WAITING_HUMAN, '3) el chat pasa a esperar a una persona');
            const antes = out.length;
            await handler.processIncomingMessage(sk, { from: jid2, text: 'hola? alguien?' }, ctx2);
            check(ctx2.sessions[jid2].phase === PHASE.WAITING_HUMAN && out.length > antes, '3) si sigue escribiendo, sigue esperando pero recibe respuesta');
            ctx2.sessions[jid2].frustrationTimestamp = Date.now() - 3 * H;
            ctx2.sessions[jid2].waitingLastMsgAt = Date.now() - 3 * H;
            await handler.processIncomingMessage(sk, { from: jid2, text: 'hola de nuevo' }, ctx2);
            check(ctx2.sessions[jid2].phase !== PHASE.WAITING_HUMAN, '3) a las 3 h sin movimiento el bot retoma la conversación');
            check(!waitingHumanStore.isWaiting('heladeria', jid2), '3) y sale de la lista de espera del panel');
        }

        // 3b. 22 dic 2026 (Bri Pilates): un "Gracias" mientras espera no es volver a pedir una persona
        {
            const avisos = [];
            notificationService.notifyHumanNeeded = async (sk, c, info) => { avisos.push(info); return true; };
            const ctx3 = makeCtx(); const jid3 = '573000006003@c.us'; const out = []; const sk = makeSock(out);
            sessionService.resetChat(jid3, ctx3);
            ctx3.sessions[jid3].phase = PHASE.WAITING_HUMAN;
            ctx3.sessions[jid3].frustrationTimestamp = Date.now();
            waitingHumanStore.markWaiting('heladeria', jid3, 'prueba');
            for (const t of ['Gracias', 'Gracias Bri', 'ok listo 👍', '🙏']) await handler.processIncomingMessage(sk, { from: jid3, text: t }, ctx3);
            check(avisos.length === 0 && out.length === 0, '3b) "Gracias", "ok listo", "🙏": ni aviso a la dueña ni respuesta al cliente');
            check(ctx3.sessions[jid3].phase === PHASE.WAITING_HUMAN && !ctx3.sessions[jid3].waitingLastMsgAt, '3b) sigue esperando, sin alargar la espera');
            await handler.processIncomingMessage(sk, { from: jid3, text: 'Gracias, pero no me llega el enlace' }, ctx3);
            check(avisos.length === 1 && /enlace/.test(avisos[0].said), '3b) si además pide algo, sí se le avisa a la dueña');
            notificationService.notifyHumanNeeded = async () => true;
        }

        // 4. Copia por Telegram
        const llamadas = [];
        const fakeFetch = async (url, opts) => { llamadas.push({ url, body: JSON.parse(opts.body) }); return { json: async () => ({ ok: true }) }; };
        delete process.env.HANDOFF_TELEGRAM;
        check(!(await notificationService.copyToTelegram('x', { fetchImpl: fakeFetch })) && llamadas.length === 0, '4) sin HANDOFF_TELEGRAM no se manda nada');
        Object.assign(process.env, { HANDOFF_TELEGRAM: '1', HANDOFF_TELEGRAM_TOKEN: 'tok-prueba', HANDOFF_TELEGRAM_CHAT: '42', OWNER_TELEGRAM_LABEL: 'Bri Pilates' });
        const ok = await notificationService.copyToTelegram('🙋 *Juana necesita que la atiendas*', { fetchImpl: fakeFetch });
        check(ok && llamadas.length === 1 && llamadas[0].url.includes('bottok-prueba') && llamadas[0].body.chat_id === '42',
            '4) con HANDOFF_TELEGRAM llega a Johan con la llave y el chat configurados');
        check(/Bri Pilates/.test(llamadas[0].body.text) && !/\*/.test(llamadas[0].body.text), '4) dice de qué negocio es y sin asteriscos');

        // 5. Bri no carga el catálogo de la heladería
        process.env.PRODUCTS_CACHE = '0';
        const ctx5 = { productsCache: undefined };
        await botCore.loadAllProductsCache(ctx5);
        check(Array.isArray(ctx5.productsCache) && ctx5.productsCache.length === 0, '5) con PRODUCTS_CACHE=0 no intenta el inventario (sin ECONNREFUSED en los logs)');
    } finally {
        notificationService.notifyAdminsAboutCustomerIssue = originalNotify;
        notificationService.notifyHumanNeeded = originalNeeded;
        for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
        Object.assign(process.env, env);
    }
    if (fallas) { console.log(`\n❌ ${fallas} prueba(s) fallaron`); process.exit(1); }
    console.log('\n✅ Espera de una persona: todo bien');
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
