'use strict';

// Bot de SOLO LECTURA para Service Store VIP (el propio WhatsApp de Johan).
// Usa whatsapp-web.js (misma libreria y version que este proyecto ya tiene
// probada para emparejar sesiones nuevas por QR — Baileys en Mundoherladosco
// fallaba en el registro por estar desactualizado, ver historial).
//
// Proceso, sesion de WhatsApp y perfil de Chrome totalmente separados del
// bot real de empanadas — no lo toca, no lo reinicia, corre en paralelo.
//
// Nunca envia nada: la ruta /send del control-plane esta deshabilitada a
// nivel de codigo, no solo por convencion en el frontend.

const path = require('path');
const fs = require('fs');
const { resolveWwebjs, wwebjsVersion } = require('./lion-readonly-wwebjs');
const WWEBJS = resolveWwebjs();
const { Client, LocalAuth } = require(WWEBJS.request);
const qrcode = require('qrcode');

const leadsTracker = require('./lion-leads-readonly');
const chatHistory = require('./lion-chat-readonly');
const socketRef = require('./lion-socket-ref-readonly');
const { extractText } = require('./lion-readonly-message-text');
const { detectAuthor } = require('./lion-readonly-author');
const { openStore, retentionDays } = require('./lion-readonly-store');

const { readonlyConfig, clientOptions, formatCode } = require('./lion-readonly-config');
const { startReadOnlyStatusServer } = require('./lion-readonly-server');
// Cada escucha con su nombre, puerto, sesión, QR y (opcional) código de vinculación: ver lion-readonly-config.js.
const CFG = readonlyConfig();
const STATUS_TOKEN = CFG.token;
const AUTH_DIR = CFG.authDir;
const QR_PATH = CFG.qrPath;

let connected = false;
let pairing = null; // { code: 'ABCD-1234', at: ISO } mientras se espera que la dueña lo escriba en su celular

function start() {
    console.log(`[lion-readonly-bot] usando sesion: ${AUTH_DIR}`);
    console.log(`[lion-readonly-bot] whatsapp-web.js ${wwebjsVersion(WWEBJS.request)}${WWEBJS.separate ? ' (copia aparte del escucha)' : ''}`);

    const client = new Client({
        authStrategy: new LocalAuth({ dataPath: AUTH_DIR }),
        ...clientOptions(CFG, { separate: WWEBJS.separate }),
    });

    // Vinculación con código (sin QR): lo deja en /pairing y en el log para pasárselo a la dueña.
    client.on('code', (code) => {
        pairing = { code: formatCode(code), at: new Date().toISOString() };
        console.log(`[lion-readonly-bot] código de vinculación para ${CFG.botName}: ${pairing.code} (WhatsApp → Dispositivos vinculados → Vincular con número de teléfono)`);
    });

    client.on('qr', (qr) => {
        console.log(`Escaneá este código QR con el WhatsApp de ${CFG.botName}:`);
        const qrDir = path.dirname(QR_PATH);
        if (!fs.existsSync(qrDir)) fs.mkdirSync(qrDir, { recursive: true });
        qrcode.toFile(QR_PATH, qr, { type: 'png', width: 400, margin: 2 }, (err) => {
            if (!err) console.log(`QR guardado como: ${QR_PATH} (abrilo y escaneá con WhatsApp)`);
        });
        qrcode.toString(qr, { type: 'terminal', small: true }, (err, url) => {
            if (err) return console.log(err);
            console.log(url);
        });
    });

    // Para saber dónde se queda cuando no conecta (14 nov 2026): escaneado, cargando, estado.
    client.on('authenticated', () => console.log('[lion-readonly-bot] QR escaneado: sesión autenticada, cargando chats...'));
    client.on('loading_screen', (percent, message) => console.log(`[lion-readonly-bot] cargando ${percent}% ${message || ''}`));
    client.on('change_state', (state) => console.log('[lion-readonly-bot] estado:', state));

    client.on('ready', () => {
        connected = true;
        pairing = null;
        console.log('[lion-readonly-bot] conectado como', client.info?.wid?._serialized, '— solo lectura, nunca va a enviar mensajes.');
    });

    client.on('disconnected', (reason) => {
        connected = false;
        socketRef.setActiveSocket(null);
        console.error('[lion-readonly-bot] desconectado:', reason);
    });

    client.on('auth_failure', (msg) => {
        console.error('[lion-readonly-bot] fallo de autenticación:', msg);
    });

    // Único propósito: alimentar lion-leads/lion-chat con actividad real de
    // WhatsApp. Cero lógica de negocio, cero respuestas automáticas — no hay
    // ningún handler de mensajes que conteste nada.
    client.on('message_create', (msg) => {
        const remoteJid = msg.from === 'status@broadcast' || msg.to === 'status@broadcast' ? null : (msg.fromMe ? msg.to : msg.from);
        if (!remoteJid) return;
        const text = extractText(msg);
        // #186: quién lo escribió (cliente / IA de Meta / propio sin marca). Solo
        // lee campos que ya trae el evento: no llama a WhatsApp.
        const { autor, marcas } = detectAuthor(msg);
        const extra = { autor, marcas, msgId: msg.id?._serialized };
        if (msg.fromMe) {
            leadsTracker.recordOutboundMessage(remoteJid, msg.id?._serialized || String(Date.now()));
            chatHistory.recordMessage(remoteJid, true, text, extra);
        } else {
            leadsTracker.recordInboundMessage(remoteJid, text, {});
            chatHistory.recordMessage(remoteJid, false, text, extra);
        }
    });

    client.on('message_ack', (msg, ack) => {
        const remoteJid = msg.fromMe ? msg.to : msg.from;
        if (!remoteJid || !msg.id?._serialized) return;
        const ACK_NAMES = { '-1': 'ERROR', 0: 'PENDING', 1: 'SERVER_ACK', 2: 'DELIVERY_ACK', 3: 'READ', 4: 'PLAYED' };
        leadsTracker.recordOutboundStatusUpdate(remoteJid, msg.id._serialized, ACK_NAMES[String(ack)] || String(ack));
    });

    client.initialize();
}

process.on('uncaughtException', (err) => {
    console.error('[lion-readonly-bot] excepción no capturada:', err?.stack || err);
});
process.on('unhandledRejection', (reason) => {
    console.error('[lion-readonly-bot] promesa rechazada sin manejar:', reason?.stack || reason);
});

if (!STATUS_TOKEN) {
    console.error('LION_READONLY_STATUS_TOKEN no configurado — abortando (fail-closed, no arranca sin token).');
    process.exit(1);
}

// #186: historial guardado y cifrado. Sin LION_READONLY_ENCRYPTION_KEY no se
// guarda nada en disco (el escucha sigue igual, solo en RAM).
// Lista de chats (/leads) guardada en disco: sobrevive a los reinicios (parte del día de Jarvis, 20 dic 2026).
if (process.env.LION_LEADS_PERSIST !== '0') leadsTracker.enablePersistence();
let store = null;
try {
    store = openStore();
} catch (err) {
    console.error('[lion-readonly-bot] no se pudo abrir el historial guardado:', err.message);
}
if (store) {
    chatHistory.enablePersistence(store);
    const purge = () => {
        try {
            const n = store.purge();
            if (n) console.log(`[lion-readonly-bot] historial: ${n} mensajes vencidos borrados (retención ${retentionDays()} días)`);
        } catch (err) { console.error('[lion-readonly-bot] barrido del historial falló:', err.message); }
    };
    purge();
    setInterval(purge, 24 * 60 * 60 * 1000).unref();
    console.log(`[lion-readonly-bot] historial guardado y cifrado (retención ${retentionDays()} días)`);
} else {
    console.warn('[lion-readonly-bot] LION_READONLY_ENCRYPTION_KEY ausente: el historial queda solo en RAM');
}

startReadOnlyStatusServer({
    cfg: CFG,
    state: () => ({ connected, pairing }),
    leads: () => leadsTracker.getAllLeads(),
    messages: (phone) => chatHistory.getRecentMessages(phone),
});
start();
