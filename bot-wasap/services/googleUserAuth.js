'use strict';

/**
 * Conexión de Google "como la dueña" (OAuth de usuario), para lo que una cuenta de servicio no puede hacer: crear el
 * enlace de Meet de cada clase (Bri, 16 dic 2026: "que lo cree automático el bot").
 *
 * En fácil: la cuenta de servicio es un empleado con llave de la agenda: puede escribir citas, pero no puede abrir
 * salas de Meet. Con este permiso, la dueña le presta al bot "su firma" una sola vez y el bot crea las salas a su nombre.
 * Técnico: OAuth 2.0 (authorization code + refresh token, access_type=offline). El refresh token se guarda en
 * data/google_oauth_<negocio>.json (dentro del servidor, nunca en el repo) y el access token se renueva solo.
 * Seguridad: el enlace de autorización lleva un `state` aleatorio de un solo uso que vence en 30 min (anti-CSRF).
 *
 * Archivos y variables (todo opcional; sin ellos el bot sigue con la cuenta de servicio, como antes):
 *   GOOGLE_OAUTH_CLIENT_FILE   JSON del cliente OAuth de Google Cloud (por defecto /app/google_oauth_client.json)
 *   GOOGLE_OAUTH_REDIRECT_URI  https://<servidor>/oauth/bri/callback
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { logger } = require('../utils/logger');

const SCOPES = ['https://www.googleapis.com/auth/calendar.events'];
const STATE_TTL_MS = 30 * 60 * 1000;

function dataDir() {
    return process.env.GOOGLE_OAUTH_DATA_DIR || path.join(__dirname, '..', 'data');
}
function businessKey() {
    return String(process.env.BUSINESS_KEY || 'default').replace(/[^a-z0-9_-]/gi, '');
}
function tokenPath() {
    return path.join(dataDir(), `google_oauth_${businessKey()}.json`);
}
function statePath() {
    return path.join(dataDir(), `google_oauth_state_${businessKey()}.json`);
}

function readJson(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}
function writeSecret(file, obj) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(obj, null, 2), { mode: 0o600 });
}

/** client_id / client_secret del archivo descargado de Google Cloud ("installed" o "web"). */
function clientCreds() {
    const file = process.env.GOOGLE_OAUTH_CLIENT_FILE || '/app/google_oauth_client.json';
    const j = readJson(file);
    const c = j && (j.web || j.installed || j);
    return c && c.client_id && c.client_secret ? { clientId: c.client_id, clientSecret: c.client_secret } : null;
}

function redirectUri() {
    return process.env.GOOGLE_OAUTH_REDIRECT_URI || '';
}

/** Se puede pedir el permiso (hay cliente OAuth y dirección de regreso). */
function canAuthorize() {
    return !!(clientCreds() && redirectUri());
}

/** Ya hay permiso guardado de la dueña. */
function isConnected() {
    const t = readJson(tokenPath());
    return !!(t && t.refresh_token && clientCreds());
}

function newOAuthClient() {
    const { google } = require('googleapis');
    const c = clientCreds();
    return new google.auth.OAuth2(c.clientId, c.clientSecret, redirectUri());
}

/** Enlace para que la dueña autorice (lo abre ella, con SU cuenta de Google). Guarda el `state` de un solo uso. */
function createAuthUrl(now = Date.now()) {
    if (!canAuthorize()) throw new Error('falta el cliente OAuth (GOOGLE_OAUTH_CLIENT_FILE) o GOOGLE_OAUTH_REDIRECT_URI');
    const state = crypto.randomBytes(24).toString('hex');
    writeSecret(statePath(), { state, exp: now + STATE_TTL_MS });
    return newOAuthClient().generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: SCOPES, state });
}

/** Regreso de Google con el código: valida el `state`, cambia el código por tokens y los guarda. */
async function handleCallback({ code, state, error }, now = Date.now()) {
    if (error) return { ok: false, message: `Google respondió: ${error}` };
    const saved = readJson(statePath());
    if (!saved || !state || saved.state.length !== String(state).length ||
        !crypto.timingSafeEqual(Buffer.from(saved.state), Buffer.from(String(state)))) {
        return { ok: false, message: 'Este enlace no es válido. Pide uno nuevo.' };
    }
    if (now > saved.exp) return { ok: false, message: 'Este enlace ya venció. Pide uno nuevo.' };
    try { fs.unlinkSync(statePath()); } catch (_) { /* ya no estaba */ }
    if (!code) return { ok: false, message: 'Google no envió el código.' };
    const { tokens } = await newOAuthClient().getToken(code);
    if (!tokens.refresh_token) return { ok: false, message: 'Google no entregó el permiso permanente. Vuelve a intentarlo.' };
    writeSecret(tokenPath(), { ...tokens, connected_at: new Date(now).toISOString() });
    logger.info('googleUserAuth: la dueña conectó su Google (Calendar + Meet)');
    return { ok: true, message: '✅ Listo: tu Google Calendar quedó conectado. Desde ahora el bot crea el enlace de Meet de cada clase.' };
}

/**
 * Marca del permiso guardado (29 dic 2026): cambia cada vez que la dueña vuelve a conectar su Google. Sirve para saber si
 * el permiso que falló es el mismo de ahora o si ella ya lo renovó. '' si no hay permiso.
 * En fácil: la fecha en la que la dueña firmó el permiso. Si firma otra vez, la fecha cambia.
 */
function tokenStamp() {
    const t = readJson(tokenPath());
    if (!t || !t.refresh_token) return '';
    let mtime = '';
    try { mtime = String(fs.statSync(tokenPath()).mtimeMs); } catch (_) { /* sin archivo */ }
    return t.connected_at ? `c:${t.connected_at}` : `m:${mtime}`;
}

/** Cliente OAuth listo para usar con googleapis; guarda solo los tokens renovados. null si no hay permiso. */
function getAuthClient() {
    if (!isConnected()) return null;
    const client = newOAuthClient();
    client.setCredentials(readJson(tokenPath()));
    client.on('tokens', (t) => {
        const prev = readJson(tokenPath()) || {};
        writeSecret(tokenPath(), { ...prev, ...t, refresh_token: t.refresh_token || prev.refresh_token });
    });
    return client;
}

module.exports = { canAuthorize, isConnected, createAuthUrl, handleCallback, getAuthClient, tokenPath, tokenStamp, SCOPES };
