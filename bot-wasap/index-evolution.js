'use strict';

/**
 * Bot de WhatsApp sobre Evolution API, sin Chrome (Johan, 20 dic 2026).
 *
 * En fácil: es el mismo bot de siempre (mismo flujo del negocio, mismos avisos, mismo informe), pero en vez de abrir
 * un Chrome con WhatsApp Web (600-700 MB por bot) le habla a Evolution, que ya tiene el número vinculado. Evolution le
 * avisa cada mensaje nuevo por webhook al servidor de estado del bot (LION_STATUS_PORT) y el bot contesta por HTTP.
 *
 * Cómo se elige: WA_TRANSPORT=evolution en .env.<negocio>. index.js lo revisa al arrancar y pasa aquí; sin esa
 * variable el negocio sigue en whatsapp-web.js exactamente igual (Bri y Mundo Helados no cambian).
 *
 * Variables del negocio (en .env.<negocio> o en el servidor, nunca en el repo):
 *   WA_TRANSPORT=evolution
 *   EVOLUTION_URL (http://127.0.0.1:8090), EVOLUTION_APIKEY, EVOLUTION_INSTANCE (la instancia de ESTE número)
 *   EVOLUTION_WEBHOOK_TOKEN  clave de la puerta del webhook: /evolution/<clave>
 *   LION_STATUS_PORT / LION_STATUS_TOKEN  (el puerto propio del bot, registrado en config/ports.json)
 *   STATUS_ENABLED=1 opcional: el mismo proceso publica los estados (no hace falta otro proceso ni otra instancia)
 *
 * Paso a paso para un bot de prueba: docs/BOT_EN_EVOLUTION.md.
 */

const path = require('path');
const fs = require('fs');
const PHASE = require('./utils/phases');

const BUSINESS_KEY = String(process.env.BUSINESS_KEY || '').trim();
if (!BUSINESS_KEY || /[^a-z0-9_-]/i.test(BUSINESS_KEY)) {
    console.error('❌ BUSINESS_KEY no definido o inválido: el bot no arranca sin saber de qué negocio es.');
    process.exit(1);
}

const envConfig = require('./config/env.loader'); // carga .env.<negocio>

function missingConfig(env = process.env) {
    const need = ['EVOLUTION_APIKEY', 'EVOLUTION_INSTANCE', 'EVOLUTION_WEBHOOK_TOKEN', 'LION_STATUS_PORT'];
    return need.filter((k) => !String(env[k] || '').trim());
}

let adapter = null;
let shuttingDown = false;

function installProcessGuards(logger) {
    process.on('uncaughtException', (err) => {
        try { logger.error({ err: err && err.stack ? err.stack : String(err) }, '⚠️ Excepción no capturada'); } catch (_) { /* best effort */ }
        console.error('⚠️ Excepción no capturada:', err && err.stack ? err.stack : err);
        setTimeout(() => process.exit(1), 500);
    });
    process.on('unhandledRejection', (reason) => {
        console.error('❌ Promesa rechazada sin ser manejada:', reason && reason.stack ? reason.stack : reason);
    });
    const shutdown = async (signal) => {
        if (shuttingDown) return;
        shuttingDown = true;
        console.log(`\n🛑 Recibida señal ${signal}. Cerrando bot (Evolution)...`);
        try { if (adapter) await adapter.stop(); } catch (_) { /* nada */ }
        try { require('./services/userStore').closeDb(); } catch (_) { /* nada */ }
        try { require('./services/financeReferral').closeDb(); } catch (_) { /* nada */ }
        process.exit(0);
    };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
}

/** Igual que en index.js: el flujo del negocio (handlers/flows/<negocio>.flow.js) y su config. */
function registerFlow(logger) {
    const flowRegistry = require('./handlers/flowRegistry');
    const candidates = [path.join(__dirname, 'handlers', 'flows', `${BUSINESS_KEY}.flow.js`)];
    if (envConfig.bot && envConfig.bot.flowModule) candidates.push(path.join(__dirname, 'handlers', 'flows', envConfig.bot.flowModule));
    const flowPath = candidates.find((p) => fs.existsSync(p));
    if (!flowPath) {
        logger.warn(`No se encontró el flow de ${BUSINESS_KEY}`);
        return;
    }
    const flowModule = require(flowPath);
    if (flowModule.config) {
        const flowCfg = flowModule.config;
        Object.assign(envConfig.business, flowCfg.business, { id: (flowCfg.business && flowCfg.business.id) || envConfig.business.id });
        Object.assign(envConfig.contact, flowCfg.contact);
        Object.assign(envConfig.bot, flowCfg.bot);
        Object.assign(envConfig.admin, flowCfg.admin, { jids: envConfig.admin.jids });
        if (flowCfg.backend) Object.assign(envConfig.backend, flowCfg.backend);
        if (flowCfg.features) Object.assign(envConfig.features, flowCfg.features);
    }
    flowRegistry.register((envConfig.business && envConfig.business.type) || BUSINESS_KEY, flowModule);
    console.log(`✅ Flow registrado: ${path.basename(flowPath)}`);
}

function flowModule() {
    const flowReg = require('./handlers/flowRegistry');
    return flowReg.getFlow(envConfig.business && envConfig.business.type) || flowReg.getFlow(BUSINESS_KEY);
}

/** Lo mismo que index.js hace al conectar ('ready'), menos lo que solo existe con Chrome. */
async function onReady(sock, ctx, logger) {
    const notificationService = require('./services/notificationService');
    const botJid = sock.info.wid._serialized;
    console.log(`✅ Conectado por Evolution como ${botJid} (instancia ${sock.instance})`);
    try { require('./services/botRegistry').registerOwner(BUSINESS_KEY, botJid); } catch (e) { logger.warn(`No se pudo registrar el dueño del bot: ${e.message}`); }
    try { await notificationService.notifyBotReconnected(sock, ctx); } catch (e) { logger.warn(`No se pudo notificar reconexión: ${e.message}`); }
    require('./services/healthMonitor').init(sock, ctx);
    const flow = flowModule();
    try { if (flow && typeof flow.startNightReporter === 'function') flow.startNightReporter(sock, ctx); } catch (e) { console.warn('Night reporter no disponible:', e.message); }
    try { if (flow && typeof flow.startScheduledJobs === 'function') { flow.startScheduledJobs(sock, ctx); console.log('✅ Jobs programados iniciados'); } } catch (e) { console.warn('Jobs programados no disponibles:', e.message); }
    // Estados por el MISMO proceso y la MISMA instancia (sock.postStatus): no hace falta un segundo Evolution.
    try { require('./services/whatsappStatusPoster').startStatusPoster(sock, BUSINESS_KEY); } catch (e) { console.warn('Estados automáticos no disponibles:', e.message); }
    try {
        require('./services/dailySummaryScheduler').startDailySummaryJob(sock, ctx);
        require('./services/onboardingScheduler').startOnboardingScheduler(sock, ctx);
        if (require('./services/safetyNet').start(sock, ctx)) console.log('✅ Red de seguridad activa');
        if (require('./services/dailyReview').start()) console.log('✅ Revisión diaria a Telegram activa');
    } catch (e) {
        console.warn('Resumen diario/preguntas graduales no disponibles:', e.message);
    }
}

/** Respuestas que la dueña escribe a mano desde el celular: igual que index.js (memoria de tono, aprender de ella). */
function learnFromOwner(sock, ctx, logger) {
    sock.on('message_create', (msg) => {
        try {
            if (!msg || !msg.fromMe || typeof msg.body !== 'string' || !msg.body.trim()) return;
            const jid = msg.to;
            if (!jid || /@g\.us$|status@broadcast/.test(jid)) return;
            const session = ctx.sessions && ctx.sessions[jid];
            const humanOwned = (session && session.phase === PHASE.WAITING_HUMAN) || (ctx.mutedChats && ctx.mutedChats.has(jid));
            const body = msg.body;
            setTimeout(() => {
                try {
                    const sentByBot = require('./lion-chat-readonly').getRecentMessages(jid).some((m) => m.fromMe && String(m.text || '').trim() === body.trim());
                    if (sentByBot) return;
                    if (humanOwned) require('./services/customerMemory').recordOwnerReply(BUSINESS_KEY, body);
                    // 22 dic 2026: solo se aprende si la IA dice que la respuesta sirve para todos (no la cita de una persona).
                    require('./services/ownerReplyLearning').learnFromOwnerReply(BUSINESS_KEY, jid, body).catch(() => {});
                } catch (e) { logger.debug(`Memoria: ${e.message}`); }
            }, 4000);
        } catch (e) { logger.debug(`Memoria: message_create: ${e.message}`); }
    });
    sock.on('message_ack', (msg, ack) => {
        try {
            const ACK_NAMES = { '-1': 'ERROR', 0: 'PENDING', 1: 'SERVER_ACK', 2: 'DELIVERY_ACK', 3: 'READ', 4: 'PLAYED' };
            require('./lion-leads-readonly').recordOutboundStatusUpdate(msg.to, msg.id._serialized, ACK_NAMES[String(ack)] || String(ack));
        } catch (e) { logger.debug(`Lion Platform: message_ack: ${e.message}`); }
    });
}

async function startEvolutionBot() {
    const missing = missingConfig();
    if (missing.length) {
        console.error(`❌ Bot ${BUSINESS_KEY} en Evolution: faltan ${missing.join(', ')} en .env.${BUSINESS_KEY}. No arranco (salida 78, PM2 no reintenta).`);
        process.exit(78);
    }
    const { logger } = require('./utils/logger');
    installProcessGuards(logger);

    const { EvolutionAdapter } = require('./services/evolutionAdapter');
    const { evolutionWebhookRoute } = require('./services/evolutionWebhook');
    const { setupSocketHandlers } = require('./handlers/handler');
    const { loadAllProductsCache, startProductsCacheRefresher } = require('./services/bot_core');

    adapter = new EvolutionAdapter({ logger });

    // Igual que index.js (20 dic 2026): la lista de chats (/leads) se guarda en disco para no perderla al reiniciar.
    if (process.env.LION_LEADS_PERSIST !== '0') {
        try { require('./lion-leads-readonly').enablePersistence(); } catch (e) { console.error('[leads] no se pudo abrir el guardado:', e.message); }
    }

    // Servidor de estado del bot (Lion Platform) + la puerta del webhook en el mismo puerto.
    const server = require('./lion-status-server').startStatusServer({
        botName: envConfig.business.name,
        businessSlug: BUSINESS_KEY,
        extraRoute: evolutionWebhookRoute(process.env.EVOLUTION_WEBHOOK_TOKEN, (body) => adapter.handleWebhook(body))
    });
    if (server) {
        server.on('error', (err) => {
            if (err && err.code === 'EADDRINUSE') {
                console.error(`❌ El puerto ${process.env.LION_STATUS_PORT} está ocupado: sin él no llegan los mensajes de Evolution. No arranco (salida 78).`);
                process.exit(78);
            }
        });
    }

    console.log(`🔌 ${envConfig.business.name || BUSINESS_KEY}: motor Evolution (instancia ${adapter.instance}), sin Chrome.`);
    registerFlow(logger);

    const ctx = {
        sessions: {},
        mutedChats: new Set(),
        carts: {},
        lastSent: {},
        botEnabled: true,
        order: {},
        geminiKey: process.env.GEMINI_API_KEY || envConfig.GEMINI_API_KEY || null,
        geminiAvailable: !!(process.env.GEMINI_API_KEY || envConfig.GEMINI_API_KEY)
    };
    try { require('./services/sessionSnapshot').start(ctx); } catch (e) { console.warn('Pedidos abiertos: sin recuperación:', e.message); }
    try { await loadAllProductsCache(ctx); ctx.cachedInventory = ctx.productsCache; } catch (e) { console.warn('Sin caché de productos:', e && e.message); }
    startProductsCacheRefresher(ctx);
    require('./services/editableConfig').startEditableConfigRefresher(ctx);

    learnFromOwner(adapter, ctx, logger);
    adapter.on('ready', () => { onReady(adapter, ctx, logger).catch((e) => logger.error(`onReady: ${e.message}`)); });
    setupSocketHandlers(adapter, ctx);
    require('./lion-socket-ref-readonly').setActiveSocket(adapter);

    await adapter.initialize();
}

if (require.main === module) {
    startEvolutionBot().catch((err) => {
        console.error('Fallo al iniciar el bot (Evolution):', err && err.stack ? err.stack : err);
        process.exit(1);
    });
}

module.exports = { startEvolutionBot, missingConfig };
