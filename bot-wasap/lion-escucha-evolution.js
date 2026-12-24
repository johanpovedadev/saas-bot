'use strict';

/**
 * ESCUCHA por Evolution API (dic 2026): el mismo escucha de solo lectura de siempre (llena el CRM de Lion Platform con
 * los chats), pero sin Chrome ni whatsapp-web.js. Pensado para el 313 de Johan (Service Store VIP) en Oracle.
 *
 * En fácil: Evolution ya tiene el WhatsApp vinculado (instancia EVOLUTION_INSTANCE). Cada mensaje que entra o sale, él
 * le avisa a este programa (webhook) y este programa lo anota en el historial cifrado y en los leads. Lion Platform le
 * pregunta a este programa igual que antes (/status, /leads, /messages): no nota el cambio.
 *
 * No contesta chats por su cuenta (/send responde 403). Lo único que puede publicar son ESTADOS, y solo si
 * STATUS_ENABLED=1 (3 al día en franjas al azar, services/whatsappStatusPoster.js).
 *
 * Única excepción, APAGADA por defecto (20 dic 2026): el agente de prospectos (services/agenteProspectos.js), que con
 * PROSPECTOS_AGENTE=1 contesta SOLO conversaciones nuevas de gente que viene por el agente de WhatsApp (los videos de
 * Lion), ofrece la demo con Johan y hace un seguimiento a los 2 días. Con la variable en 0 o sin ella, nada cambia.
 *
 * Variables (en el servidor, nunca en el repo):
 *   LION_READONLY_STATUS_PORT / _TOKEN / _BOT_NAME / _ENCRYPTION_KEY  (igual que el escucha de siempre)
 *   LION_READONLY_WEBHOOK_TOKEN  clave del aviso de Evolution (va en la ruta: /evolution/<clave>)
 *   LION_READONLY_HOST           por defecto 127.0.0.1 (solo el mismo servidor)
 *   EVOLUTION_URL / EVOLUTION_APIKEY / EVOLUTION_INSTANCE
 *   STATUS_ENABLED=1, STATUS_KEY (carpeta data/estados/<STATUS_KEY>, por defecto service_store_vip)
 *   GRUPOS_LEER (23 dic 2026)    grupos elegidos para el resumen diario (services/gruposLector.js). Vacío = apagado.
 */

const leadsTracker = require('./lion-leads-readonly');
const chatHistory = require('./lion-chat-readonly');
const { openStore, retentionDays } = require('./lion-readonly-store');
const { readonlyConfig } = require('./lion-readonly-config');
const { startReadOnlyStatusServer, sendJson } = require('./lion-readonly-server');
const { mapEvolutionEvent } = require('./lion-readonly-evolution-map');
const { evolutionConfig, createEvolutionClient } = require('./services/evolutionClient');
const { startEscuchaAlerts } = require('./services/escuchaAlerts');
const { startGruposLector, gruposRoute } = require('./services/gruposLector');
const { startAgenteProspectos, agenteRoute } = require('./services/agenteProspectos');

const MAX_BODY = 5 * 1024 * 1024;

/** Junta varias rutas extra: la primera que responde gana. Una ruta vacía (null) se salta. */
function conRutas(rutas) {
    const lista = rutas.filter(Boolean);
    return async (req, res, url) => {
        for (const r of lista) if (await r(req, res, url)) return true;
        return false;
    };
}

/** Aplica las acciones del webhook al historial y a los leads. Separado para probarlo sin servidor. */
function applyActions(actions, deps = { leadsTracker, chatHistory }) {
    for (const a of actions) {
        if (a.kind === 'message') {
            const extra = { autor: a.fromMe ? 'propio_desconocido' : 'cliente', marcas: ['evolution'], msgId: a.id };
            if (a.fromMe) {
                deps.leadsTracker.recordOutboundMessage(a.phone, a.id || String(Date.now()));
                deps.chatHistory.recordMessage(a.phone, true, a.text, extra);
            } else {
                deps.leadsTracker.recordInboundMessage(a.phone, a.text, {});
                deps.chatHistory.recordMessage(a.phone, false, a.text, extra);
            }
        } else if (a.kind === 'ack') {
            deps.leadsTracker.recordOutboundStatusUpdate(a.phone, a.id, a.status);
        }
    }
    return actions.length;
}

/** Ruta extra del control-plane: POST /evolution/<clave> (el aviso de Evolution). */
function webhookRoute(webhookToken, onActions) {
    return (req, res, url) => {
        if (!url.pathname.startsWith('/evolution/')) return false;
        if (req.method !== 'POST' || !webhookToken || url.pathname !== `/evolution/${webhookToken}`) {
            sendJson(res, 401, { ok: false, error: 'unauthorized' });
            return true;
        }
        let size = 0;
        const chunks = [];
        req.on('data', (c) => { size += c.length; if (size <= MAX_BODY) chunks.push(c); });
        req.on('end', () => {
            if (size > MAX_BODY) return sendJson(res, 413, { ok: false, error: 'too_large' });
            let body;
            try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { return sendJson(res, 400, { ok: false, error: 'bad_json' }); }
            let n = 0;
            try { n = onActions(mapEvolutionEvent(body), body); } catch (e) { console.error('[escucha-evolution] error al anotar:', e.message); }
            sendJson(res, 200, { ok: true, recorded: n });
        });
        return true;
    };
}

function main(env = process.env) {
    const cfg = readonlyConfig(env);
    cfg.qrPath = null; // con Evolution se vincula con código, desde Evolution
    const webhookToken = String(env.LION_READONLY_WEBHOOK_TOKEN || '').trim();
    if (!cfg.token || !webhookToken) {
        console.error('Faltan LION_READONLY_STATUS_TOKEN o LION_READONLY_WEBHOOK_TOKEN — no arranco (fail-closed).');
        process.exit(1);
    }
    const evo = createEvolutionClient(evolutionConfig(env));

    if (env.LION_LEADS_PERSIST !== '0') leadsTracker.enablePersistence(leadsTracker.defaultStorePath(env));
    let store = null;
    try { store = openStore(); } catch (err) { console.error('[escucha-evolution] no se pudo abrir el historial guardado:', err.message); }
    if (store) {
        chatHistory.enablePersistence(store);
        const purge = () => { try { store.purge(); } catch (e) { console.error('[escucha-evolution] barrido falló:', e.message); } };
        purge();
        setInterval(purge, 24 * 60 * 60 * 1000).unref();
        console.log(`[escucha-evolution] historial guardado y cifrado (retención ${retentionDays()} días)`);
    } else {
        console.warn('[escucha-evolution] sin LION_READONLY_ENCRYPTION_KEY: el historial queda solo en RAM');
    }

    const alerts = startEscuchaAlerts(env);
    // Lector de grupos (23 dic 2026): solo los grupos de GRUPOS_LEER; resumen diario por el cartero. Apagado si está vacío.
    const grupos = startGruposLector(env, { evo });

    let connected = false;
    const check = async () => {
        try { connected = await evo.isConnected(); } catch (e) { connected = false; console.error('[escucha-evolution] Evolution no responde:', e.message); }
    };
    check();
    setInterval(check, 60 * 1000).unref();

    // Agente de prospectos: siempre se carga, pero solo contesta si su interruptor está prendido.
    // Se prende y apaga desde Lion Platform (GET/POST /agente-prospectos, mismo token que /status).
    let agente = null;
    try { agente = startAgenteProspectos(env, { evo, chatHistory }); } catch (e) { console.error('[agente-prospectos] no arrancó:', e.message); }
    const rutaAgente = agente ? agenteRoute(agente, cfg.token, sendJson) : null;

    startReadOnlyStatusServer({
        cfg,
        state: () => ({ connected, pairing: null }),
        leads: () => leadsTracker.getAllLeads(),
        messages: (phone) => chatHistory.getRecentMessages(phone),
        extra: conRutas([gruposRoute(() => grupos, cfg.token), rutaAgente, webhookRoute(webhookToken, (actions, body) => {
            const n = applyActions(actions);
            if (grupos) grupos.onWebhook(body).catch((e) => console.error('[grupos] no pude anotar:', e.message));
            // Avisos a Telegram (MAC y GUÍA al instante; sin respuesta a los 15 min si escribió una persona). Solo avisan.
            if (alerts) for (const a of actions) alerts.onMessage(a).catch(() => {});
            if (agente) for (const a of actions) agente.onMessage(a).catch((e) => console.error('[agente-prospectos]', e.message));
            return n;
        })]),
    }, { host: env.LION_READONLY_HOST || '127.0.0.1' });

    if (env.STATUS_ENABLED === '1') {
        const { startStatusPoster, evolutionStatusSender } = require('./services/whatsappStatusPoster');
        startStatusPoster(evolutionStatusSender(evo), env.STATUS_KEY || 'service_store_vip');
        // Del blog a los estados (13 dic 2026): las entradas nuevas o actualizadas del blog quedan en la cola de estados.
        const { startBlogStatusFeeder } = require('./services/blogStatusFeeder');
        const { dirs } = require('./services/whatsappStatusPoster');
        startBlogStatusFeeder({ env, statusRoot: dirs(env.STATUS_KEY || 'service_store_vip').root });
    }
    console.log(`[escucha-evolution] ${cfg.botName}: escuchando la instancia ${evo.instance} — ${agente && agente.disponible && agente.estadoInterruptor().prendido ? 'solo lectura + agente de prospectos PRENDIDO' : 'solo lectura'}.`);
}

process.on('unhandledRejection', (r) => console.error('[escucha-evolution] promesa rechazada:', r && r.stack ? r.stack : r));

if (require.main === module) main();

module.exports = { applyActions, webhookRoute, conRutas, main };
