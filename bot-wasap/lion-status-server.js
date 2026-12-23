'use strict';

// Servidor de estado mínimo para que Lion Platform pueda ver si este bot está
// vivo y conectado. Este bot YA tiene su propio monitor (services/healthMonitor.js,
// con heartbeat a un backend Django propio) — este módulo no lo duplica, solo
// expone su getStatus() existente por HTTP. No toca ninguna lógica del bot.
//
// Protegido con Bearer token (LION_STATUS_TOKEN) igual que el patrón de
// control-plane de Forja: sin token configurado, todo responde 401 (fail-closed).

const http = require('http');
const crypto = require('crypto');
const net = require('net');
const healthMonitor = require('./services/healthMonitor');
const mutedStore = require('./services/mutedStore');
const waitingHumanStore = require('./services/waitingHumanStore');
const hoursStore = require('./services/hoursStore');
const bookingStore = require('./services/bookingStore');
const businessHours = require('./utils/businessHours');
const envConfig = require('./config/env.loader');
const leadsTracker = require('./lion-leads-readonly');
const chatHistory = require('./lion-chat-readonly');
const socketRef = require('./lion-socket-ref-readonly');
const { say } = require('./services/bot_core');
const pm2Control = require('./services/pm2Control');
const botPause = require('./services/botPause');
const settingsStore = require('./services/settingsStore');
const settingsPanel = require('./services/settingsPanel');
const businessCard = require('./v2/businessCard');

const PHONE_RE = /\d{7,15}/;
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isAuthorized(req) {
    const expected = String(process.env.LION_STATUS_TOKEN || '').trim();
    if (!expected) return false;
    const header = req.headers['authorization'] || '';
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match) return false;
    return tokensMatch(match[1].trim(), expected);
}

/** Comparación en tiempo constante: no deja adivinar el token por cuánto tarda en responder. */
function tokensMatch(given, expected) {
    const a = crypto.createHash('sha256').update(String(given)).digest();
    const b = crypto.createHash('sha256').update(String(expected)).digest();
    return crypto.timingSafeEqual(a, b);
}

function normalizePhoneToJid(rawNumber) {
    const digits = String(rawNumber || '').replace(/[^0-9]/g, '');
    if (!PHONE_RE.test(digits)) return null;
    return `${digits}@c.us`;
}

function sendJson(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
}

function readJsonBody(req) {
    return new Promise((resolve) => {
        let raw = '';
        req.on('data', (chunk) => { raw += chunk; if (raw.length > 1e6) req.destroy(); });
        req.on('end', () => {
            try {
                resolve(raw ? JSON.parse(raw) : {});
            } catch (e) {
                resolve({});
            }
        });
        req.on('error', () => resolve({}));
    });
}

// extraRoute (opcional, 20 dic 2026): (req, res, url) => true si atendió la petición. Lo usa el bot sobre Evolution
// para recibir su webhook en este mismo puerto (services/evolutionWebhook.js). Sin extraRoute, todo queda igual.
function startStatusServer({ botName, businessSlug, port, extraRoute } = {}) {
    // Sin puerto propio NO se levanta (auditoría 1 oct 2026): antes caía por
    // defecto en 8096, que es el puerto de heladería - un bot sin
    // LION_STATUS_PORT (ej. bot-dev) que arrancara primero se quedaba con el
    // puerto de heladería y respondía /send, /leads, /messages, /pause en su
    // nombre. Cada bot debe tener su propio LION_STATUS_PORT en PM2.
    const resolvedPort = Number(port || process.env.LION_STATUS_PORT);
    if (!resolvedPort) {
        console.warn(`[lion-status-server] ${businessSlug || ''}: sin LION_STATUS_PORT propio, no se levanta el servidor de estado (nunca se usa el puerto de otro negocio).`);
        return null;
    }

    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, 'http://localhost');

        if (typeof extraRoute === 'function') {
            try {
                if (extraRoute(req, res, url)) return;
            } catch (e) {
                console.error(`[lion-status-server] ruta extra: ${e.message}`);
                return sendJson(res, 500, { ok: false, error: 'internal' });
            }
        }

        // Regreso de Google cuando la dueña autoriza su calendario (16 dic 2026). Es pública a propósito (Google llega
        // aquí desde el navegador de ella, vía Caddy /oauth/bri/*); la protege el `state` de un solo uso.
        if (/^\/oauth\/[a-z0-9_-]+\/callback$/.test(url.pathname) && req.method === 'GET') {
            let r;
            try {
                r = await require('./services/googleUserAuth').handleCallback({
                    code: url.searchParams.get('code'), state: url.searchParams.get('state'), error: url.searchParams.get('error')
                });
            } catch (e) {
                r = { ok: false, message: 'No se pudo conectar. Intenta otra vez.' };
                console.error(`[lion-status-server] oauth callback: ${e.message}`);
            }
            const esc = (t) => String(t).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
            res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Calendario</title><body style="font-family:system-ui;padding:32px;font-size:20px;line-height:1.5"><p>${esc(r.message)}</p></body>`);
            return;
        }

        if (url.pathname === '/health') {
            sendJson(res, 200, { ok: true });
            return;
        }

        if (url.pathname === '/status') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            const detail = healthMonitor.getStatus();
            const connected = detail.whatsapp?.status === 'OK';
            sendJson(res, 200, { ok: true, botName, businessSlug, connected, paused: botPause.isPaused(businessSlug), detail });
            return;
        }

        // 14 dic 2026: apagar/prender ESTE bot desde Lion Platform sin matar el proceso (services/botPause.js).
        // Apagado = sigue conectado y visible, pero no le responde ni le escribe a ninguna clienta.
        if (url.pathname === '/bot/pause' && req.method === 'GET') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            return sendJson(res, 200, { ok: true, ...botPause.getState(businessSlug) });
        }

        if (url.pathname === '/bot/pause' && req.method === 'POST') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            const body = await readJsonBody(req);
            if (typeof body.paused !== 'boolean') return sendJson(res, 400, { ok: false, error: 'paused_must_be_boolean' });
            botPause.setPaused(businessSlug, body.paused, body.by || 'lion-platform');
            console.log(`[lion-status-server] ${businessSlug}: bot ${body.paused ? 'APAGADO' : 'PRENDIDO'} desde Lion Platform`);
            return sendJson(res, 200, { ok: true, ...botPause.getState(businessSlug) });
        }

        // Kill switch real desde Lion Platform (issue #17) — mismo pm2Control.js
        // y misma lista blanca PM2_APP_MAP que ya usan los comandos de WhatsApp
        // /apagar y /prender (admin.handler.js). businessKey va en el body, NO
        // se asume "este bot": así cualquier bot vivo (el "relevo") puede
        // pausar/reanudar CUALQUIER otro, igual que ya pasa por WhatsApp — esto
        // es necesario porque al pausar un bot, su propio proceso (y por lo
        // tanto su propio lion-status-server) muere con él, así que /resume
        // nunca podría llegarle a sí mismo.
        if (url.pathname === '/pause' && req.method === 'POST') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            const body = await readJsonBody(req);
            const result = await pm2Control.pm2Action('stop', body.businessKey);
            return sendJson(res, result.ok ? 200 : 400, result);
        }

        if (url.pathname === '/resume' && req.method === 'POST') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            const body = await readJsonBody(req);
            const result = await pm2Control.pm2Action('start', body.businessKey);
            return sendJson(res, result.ok ? 200 : 400, result);
        }

        // Leads/mensajes (issue #7, FR1/FR2) — alimentados por say() (bot_core.js)
        // y logIncomingMessage (message.handler.js), mismo contrato JSON que ya
        // consume BotLeadsClient.java (RemoteLead/RemoteChatMessage).
        if (url.pathname === '/leads' && req.method === 'GET') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            return sendJson(res, 200, { ok: true, leads: leadsTracker.getAllLeads() });
        }

        if (url.pathname === '/messages' && req.method === 'GET') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            const phone = url.searchParams.get('phone');
            if (!phone) return sendJson(res, 400, { ok: false, error: 'missing_phone' });
            return sendJson(res, 200, { ok: true, messages: chatHistory.getRecentMessages(phone) });
        }

        // Enviar un mensaje real desde Lion Platform (issue #7, FR1/FR2 —
        // confirmado explícitamente por Johan, ver comentario del issue).
        // Reusa say() tal cual (mismo simulador de "escribiendo...", misma
        // resolución de @lid, mismo tracking) — no reimplementa el envío.
        if (url.pathname === '/send' && req.method === 'POST') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            const body = await readJsonBody(req);
            if (!body.phone || !body.text) return sendJson(res, 400, { ok: false, error: 'missing_phone_or_text' });
            const sock = socketRef.getActiveSocket();
            if (!sock) return sendJson(res, 503, { ok: false, error: 'bot_not_connected' });
            try {
                await say(sock, body.phone, body.text, {});
                return sendJson(res, 200, { ok: true });
            } catch (e) {
                return sendJson(res, 502, { ok: false, error: 'send_failed' });
            }
        }

        // Control de chats — misma fachada que ya usa el panel local
        // (admin-panel/services/botControl.js) sobre mutedStore/waitingHumanStore.
        // No se reimplementa nada, solo se expone por HTTP con el mismo Bearer
        // token que /status, para que Lion Platform pueda ofrecerlo por tenant.
        if (url.pathname === '/chats/muted' && req.method === 'GET') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            return sendJson(res, 200, { ok: true, muted: mutedStore.listMuted(businessSlug) });
        }

        if (url.pathname === '/chats/mute' && req.method === 'POST') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            const body = await readJsonBody(req);
            const jid = normalizePhoneToJid(body.phone);
            if (!jid) return sendJson(res, 400, { ok: false, error: 'invalid_phone' });
            mutedStore.muteChat(businessSlug, jid);
            return sendJson(res, 200, { ok: true });
        }

        if (url.pathname === '/chats/unmute' && req.method === 'POST') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            const body = await readJsonBody(req);
            const jid = normalizePhoneToJid(body.phone);
            if (!jid) return sendJson(res, 400, { ok: false, error: 'invalid_phone' });
            mutedStore.unmuteChat(businessSlug, jid);
            return sendJson(res, 200, { ok: true });
        }

        if (url.pathname === '/chats/waiting-human' && req.method === 'GET') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            return sendJson(res, 200, { ok: true, waiting: waitingHumanStore.listWaiting(businessSlug) });
        }

        if (url.pathname === '/chats/reactivate' && req.method === 'POST') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            const body = await readJsonBody(req);
            const jid = normalizePhoneToJid(body.phone);
            if (!jid) return sendJson(res, 400, { ok: false, error: 'invalid_phone' });
            waitingHumanStore.clearWaiting(businessSlug, jid);
            return sendJson(res, 200, { ok: true });
        }

        // Horarios editables (issue #7 FR5/FR6) — hoursStore.js sobre
        // businessHours.js, mismo patrón de fachada delgada que chats/*.
        if (url.pathname === '/settings/hours' && req.method === 'GET') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            const stored = hoursStore.getHours(businessSlug);
            const staticHours = envConfig.business.hours || null;
            return sendJson(res, 200, {
                ok: true,
                hours: {
                    weekday: (stored && stored.weekday) || (staticHours && staticHours.weekday) || null,
                    weekend: (stored && stored.weekend) || (staticHours && staticHours.weekend) || null
                },
                closedDates: (stored && stored.closedDates) || [],
                hasOverride: !!stored
            });
        }

        if (url.pathname === '/settings/hours' && req.method === 'POST') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            const body = await readJsonBody(req);
            const invalidRange = (r) => r && (!HHMM_RE.test(r.open || '') || !HHMM_RE.test(r.close || ''));
            if (invalidRange(body.weekday) || invalidRange(body.weekend)) {
                return sendJson(res, 400, { ok: false, error: 'invalid_hours_format' });
            }
            hoursStore.setHours(businessSlug, { weekday: body.weekday, weekend: body.weekend });
            return sendJson(res, 200, { ok: true });
        }

        if (url.pathname === '/settings/closed-dates' && req.method === 'POST') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            const body = await readJsonBody(req);
            if (!DATE_RE.test(body.date || '')) return sendJson(res, 400, { ok: false, error: 'invalid_date' });
            hoursStore.setClosedDate(businessSlug, body.date, body.closed !== false);
            return sendJson(res, 200, { ok: true });
        }

        // Configuración del negocio editable desde Lion Platform (29 nov 2026): números de aviso, datos del negocio,
        // reglas, prender/apagar la IA y, si el catálogo es "web", los productos. services/settingsPanel.js revisa
        // lo que llega; services/settingsStore.js lo guarda. Lion Platform ya revisó que quien edita sea el dueño de
        // este negocio o el súper admin; aquí solo entra quien tenga el token (fail-closed, como todo lo demás).
        if (url.pathname === '/settings/business' && req.method === 'GET') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            return sendJson(res, 200, { ok: true, settings: settingsPanel.read(businessSlug) });
        }

        if (url.pathname === '/settings/business' && req.method === 'POST') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            const body = await readJsonBody(req);
            const checked = settingsPanel.validateBusiness(body);
            if (checked.error) return sendJson(res, 400, { ok: false, error: checked.error, detail: checked.detail });
            settingsStore.update(businessSlug, checked.patch, { by: req.headers['x-lion-user'] });
            return sendJson(res, 200, { ok: true, settings: settingsPanel.read(businessSlug) });
        }

        if (url.pathname === '/settings/catalog' && req.method === 'POST') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            // Mundo Helados y el restaurante siguen con su Sheet (pedido de Johan): aquí no se pisa ese catálogo.
            if (businessCard.catalogSource(businessSlug) !== 'web') return sendJson(res, 409, { ok: false, error: 'catalog_from_sheet' });
            const body = await readJsonBody(req);
            const checked = settingsPanel.validateCatalog(body);
            if (checked.error) return sendJson(res, 400, { ok: false, error: checked.error, detail: checked.detail });
            settingsStore.update(businessSlug, { products: checked.products }, { by: req.headers['x-lion-user'] });
            return sendJson(res, 200, { ok: true, settings: settingsPanel.read(businessSlug) });
        }

        // Agendamiento de citas (issue #8) — generalización nueva sobre
        // bookingStore.js, para negocios de cita 1:1 (clínica, veterinaria,
        // peluquería), separada del sistema de clases grupales de pilates.
        if (url.pathname === '/professionals' && req.method === 'GET') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            return sendJson(res, 200, { ok: true, professionals: bookingStore.listProfessionals(businessSlug) });
        }

        if (url.pathname === '/professionals' && req.method === 'POST') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            const body = await readJsonBody(req);
            if (!body.name) return sendJson(res, 400, { ok: false, error: 'missing_name' });
            const professional = bookingStore.addProfessional(businessSlug, body.name);
            return sendJson(res, 200, { ok: true, professional });
        }

        if (url.pathname === '/availability' && req.method === 'GET') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            const date = url.searchParams.get('date');
            if (!DATE_RE.test(date || '')) return sendJson(res, 400, { ok: false, error: 'invalid_date' });
            const professionalId = url.searchParams.get('professionalId') || null;
            const durationMinutes = Number(url.searchParams.get('durationMinutes') || 30);
            const slotMinutes = Number(url.searchParams.get('slotMinutes') || 30);
            const hoursRange = businessHours.getEffectiveHoursForDate(date);
            const slots = bookingStore.getAvailableSlots(businessSlug, professionalId, date, hoursRange, slotMinutes, durationMinutes);
            return sendJson(res, 200, { ok: true, date, slots, closed: !hoursRange });
        }

        if (url.pathname === '/appointments' && req.method === 'GET') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            const filters = {
                date: url.searchParams.get('date') || undefined,
                professionalId: url.searchParams.get('professionalId') || undefined,
                phone: url.searchParams.get('phone') || undefined
            };
            return sendJson(res, 200, { ok: true, appointments: bookingStore.listAppointments(businessSlug, filters) });
        }

        if (url.pathname === '/appointments' && req.method === 'POST') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            const body = await readJsonBody(req);
            const result = bookingStore.bookAppointment(businessSlug, body);
            return sendJson(res, result.ok ? 200 : 409, result);
        }

        const rescheduleMatch = /^\/appointments\/([^/]+)\/reschedule$/.exec(url.pathname);
        if (rescheduleMatch && req.method === 'POST') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            const body = await readJsonBody(req);
            if (!body.startsAt) return sendJson(res, 400, { ok: false, error: 'missing_starts_at' });
            const result = bookingStore.rescheduleAppointment(businessSlug, rescheduleMatch[1], body.startsAt);
            return sendJson(res, result.ok ? 200 : 409, result);
        }

        const cancelMatch = /^\/appointments\/([^/]+)\/cancel$/.exec(url.pathname);
        if (cancelMatch && req.method === 'POST') {
            if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'unauthorized' });
            const cancelled = bookingStore.cancelAppointment(businessSlug, cancelMatch[1]);
            return sendJson(res, cancelled ? 200 : 404, { ok: cancelled, error: cancelled ? undefined : 'not_found' });
        }

        sendJson(res, 404, { ok: false, error: 'not_found' });
    });

    // No dejar que un puerto ocupado (varias instancias de negocio corren desde
    // este mismo código vía BUSINESS_KEY) tumbe el bot completo.
    server.on('error', (err) => {
        console.error(`[lion-status-server] no se pudo levantar en el puerto ${resolvedPort}: ${err.message}`);
    });

    // Solo esta máquina: el backend de Lion Platform y el relevo del kill switch viven aquí. Con el token por defecto
    // de ecosystem.config.js escuchando en todas las interfaces, cualquiera en la red podía usar /send del negocio.
    const host = process.env.LION_STATUS_HOST || '127.0.0.1';
    server.listen(resolvedPort, host, () => {
        console.log(`[lion-status-server] escuchando en http://${host}:${resolvedPort} (health pública, el resto requiere Bearer token)`);
    });

    // "localhost" puede resolver a ::1 (Node 18 y varios clientes lo prueban primero): sin este segundo oyente esos
    // clientes recibirían ECONNREFUSED. Solo se abre si el servidor está en el loopback por defecto, y si esta máquina
    // no tiene IPv6 se ignora el error: el 127.0.0.1 sigue funcionando.
    if (host === '127.0.0.1') {
        const loopback6 = net.createServer((socket) => server.emit('connection', socket));
        loopback6.on('error', () => { /* sin IPv6 en loopback: nada que hacer */ });
        loopback6.listen(resolvedPort, '::1');
        server.on('close', () => { try { loopback6.close(); } catch (_) { /* ya cerrado */ } });
    }

    return server;
}

module.exports = { startStatusServer };
