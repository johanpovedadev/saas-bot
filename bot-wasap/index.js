'use strict';

const PHASE = require('./utils/phases');
const path = require('path');
const fs = require('fs');

// AISLAMIENTO MULTITENANT (auditoría 1 oct 2026) - ANTES de cargar nada más:
// 1) Sin BUSINESS_KEY explícito el bot NO arranca. Antes caía por defecto en
//    'mascotas' y abría la sesión de WhatsApp de mascotas (auth/mascotas): con
//    bot-mascotas ya corriendo, dos procesos contestaban el mismo número.
// 2) Un solo proceso por negocio: si otro proceso vivo ya tiene la sesión de
//    este negocio, este se detiene en vez de abrirla por segunda vez.
const RAW_BUSINESS_KEY = String(process.env.BUSINESS_KEY || '').trim();
if (!RAW_BUSINESS_KEY || /[^a-z0-9_-]/i.test(RAW_BUSINESS_KEY)) {
    console.error(`❌ BUSINESS_KEY ${RAW_BUSINESS_KEY ? `inválido ("${RAW_BUSINESS_KEY}")` : 'no definido'}: el bot no arranca sin saber de qué negocio es (cada negocio tiene su propia sesión de WhatsApp en auth/<BUSINESS_KEY>).`);
    process.exit(1);
}
// Todos los módulos leen process.env.BUSINESS_KEY: se deja ya limpio. En
// Windows, `set BUSINESS_KEY=x && node index.js` (launch-tenants.js viejo)
// guardaba "x " con espacio final -> no se encontraba config/businesses/x.json
// ni .env.x y el bot arrancaba con la configuración por defecto.
process.env.BUSINESS_KEY = RAW_BUSINESS_KEY;
{
    const instanceLock = require('./utils/tenantInstanceLock').acquireInstanceLock(path.join(__dirname, 'auth', RAW_BUSINESS_KEY));
    if (!instanceLock.ok) {
        console.error(`❌ Ya hay un bot de "${RAW_BUSINESS_KEY}" corriendo (PID ${instanceLock.holder.pid}, desde ${new Date(instanceLock.holder.startedAt).toLocaleString('es-CO')}). No se abre la misma sesión de WhatsApp dos veces. Detén el otro proceso primero (pm2 stop bot-${RAW_BUSINESS_KEY}).`);
        process.exit(1);
    }
}

// Motor de WhatsApp por negocio (20 dic 2026, utils/waTransport.js): con WA_TRANSPORT=evolution en .env.<negocio> el
// bot corre sobre Evolution API, sin Chrome (index-evolution.js). Sin esa variable, todo sigue aquí igual que siempre.
// Se decide ANTES de cargar whatsapp-web.js para no abrir Chrome ni cargar puppeteer en un bot de Evolution.
require('./config/env.loader');
if (require('./utils/waTransport').chooseTransport() === 'evolution') {
    require('./index-evolution').startEvolutionBot().catch((err) => {
        console.error('Fallo al iniciar el bot (Evolution):', err && err.stack ? err.stack : err);
        process.exit(1);
    });
    return; // eslint-disable-line no-unreachable -- CommonJS: el resto de este archivo es el motor whatsapp-web.js
}

const { Client, LocalAuth, Message } = require('whatsapp-web.js');

// PATCH: WhatsApp Web renombró el getter id._serialized → id.$1 (2026).
// Sin esto, downloadMedia() pasa undefined como msgId a la página y falla con
// el error opaco "r: r", rompiendo la descarga de audio/imagen. Backfill seguro:
const __wwebMsgPatch = (function () {
    const proto = Message && Message.prototype;
    if (!proto || typeof proto._patch !== 'function') return false;
    const orig = proto._patch;
    proto._patch = function (data) {
        if (data && data.id && data.id._serialized == null && data.id.$1 != null) {
            data = Object.assign({}, data, {
                id: Object.assign({}, data.id, { _serialized: data.id.$1 })
            });
        }
        return orig.call(this, data);
    };
    return true;
})();
if (__wwebMsgPatch) console.log('🩹 Patch whatsapp-web.js aplicado: id._serialized ← id.$1');
// 14 dic 2026: vincular con código usando la pieza nueva de WhatsApp Web (la de whatsapp-web.js 1.34.8).
if (require('./utils/wwebjsPairingPatch').applyPairingPatch(Client)) console.log('🩹 Patch whatsapp-web.js aplicado: código de vinculación (WAWebAltDeviceLinkingApi)');
const { GoogleGenerativeAI } = require("@google/generative-ai");
const { say, loadAllProductsCache, startProductsCacheRefresher } = require('./services/bot_core');
const { setupSocketHandlers } = require('./handlers/handler');
const notificationService = require('./services/notificationService');
const editableConfig = require('./services/editableConfig');

const { logger } = require('./utils/logger');
const { execSync } = require('child_process');

// ISSUE 45: Business key from env
const BUSINESS_KEY = RAW_BUSINESS_KEY;
const AUTH_DIR = path.join(__dirname, 'auth', BUSINESS_KEY);
const QR_PATH = path.join(__dirname, 'assets', BUSINESS_KEY, 'qr_code.png');

// Lion Platform: expone el healthMonitor existente por HTTP (aditivo, no
// duplica su lógica). Requiere LION_STATUS_TOKEN en .env para /status.
// botName/businessSlug reales del negocio (antes hardcodeados a "Empanadas
// Bot (dev)" para TODOS los negocios — hacía imposible distinguirlos desde
// Lion Platform, que los identifica por este nombre).
// Parte del día de Jarvis (20 dic 2026): la lista de chats (/leads) se guarda en disco para no perderla en cada
// reinicio de auto_actualizar.sh. LION_LEADS_PERSIST=0 lo apaga. Solo fechas y nivel de interés, nunca el texto.
if (process.env.LION_LEADS_PERSIST !== '0') {
    try { require('./lion-leads-readonly').enablePersistence(); } catch (e) { console.error('[leads] no se pudo abrir el guardado:', e.message); }
}
const lionEnvConfig = require('./config/env.loader');
require('./lion-status-server').startStatusServer({
    botName: lionEnvConfig.business.name,
    businessSlug: BUSINESS_KEY
});

// ISSUE 58+59: Module-level references for graceful shutdown
// ISSUE 60: Guard para evitar multiples inicializaciones concurrentes
let currentSock = null;
let shuttingDown = false;
let isStarting = false;

// ISSUE 58+59: Graceful shutdown — cierra Chrome limpia mente en SIGTERM/SIGINT
async function gracefulShutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n🛑 Recibida senal ${signal}. Cerrando sesion...`);
    logger.info({ signal }, 'Graceful shutdown iniciado');
    if (currentSock) {
        try {
            if (currentSock.pupBrowser) {
                await currentSock.pupBrowser.close();
                console.log('✅ Browser Chrome cerrado.');
            }
        } catch (e) {
            logger.warn(`Error cerrando browser: ${e.message}`);
        }
    }
    try {
        require('./services/userStore').closeDb();
    } catch (_) {}
    try {
        require('./services/financeReferral').closeDb();
    } catch (_) {}
    console.log('✅ Shutdown completo.');
    process.exit(0);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Install console filter to suppress noisy outputs coming directly from WhatsApp libraries
function installConsoleFilter() {
    // Allow developers to disable the noisy filter temporarily by setting LOG_FILTER_VERBOSE=1
    if (String(process.env.LOG_FILTER_VERBOSE || '').trim() === '1') {
        console.log('Console filter bypassed because LOG_FILTER_VERBOSE=1');
        return; // do not install filter
    }

    const NOISY = [
        /remoteIdentityKey/i,
        /ephemeralKeyPair/i,
        /currentRatchet/i,
        /lastRemoteEphemeralKey/i,
        /Closing session/i,
        /resyncing/i,
        /restored state of/i,
        /failed to sync state/i,
        /app state sync/i,
        /Decrypted message with closed session/i,
        /tried remove, but no previous op/i,
        /<Buffer\s*[0-9a-fA-F,\s]*>/i,
        /\bawaitinginitialsync\b/i
    ];

    function isNoisyArg(a) {
        try {
            if (typeof Buffer !== 'undefined' && Buffer.isBuffer && Buffer.isBuffer(a)) return true;
            if (typeof a === 'string') {
                for (const rx of NOISY) if (rx.test(a)) return true;
                return false;
            }
            // Objects: stringify safely and test
            if (typeof a === 'object' && a !== null) {
                // Some objects are huge; only check keys and small JSON
                const keys = Object.keys(a).slice(0, 20).join(' ');
                for (const rx of NOISY) if (rx.test(keys)) return true;
                try {
                    const s = JSON.stringify(a);
                    for (const rx of NOISY) if (rx.test(s)) return true;
                } catch (e) { /* ignore stringify errors */ }
            }
        } catch (e) { /* ignore */ }
        return false;
    }

    const orig = { log: console.log.bind(console), warn: console.warn.bind(console), error: console.error.bind(console), info: console.info.bind(console) };

    console.log = (...args) => {
        try {
            if (args.some(isNoisyArg)) return;
        } catch (e) { /* ignore */ }
        orig.log(...args);
    };
    console.warn = (...args) => {
        try {
            if (args.some(isNoisyArg)) return;
        } catch (e) { /* ignore */ }
        orig.warn(...args);
    };
    console.error = (...args) => {
        try {
            if (args.some(isNoisyArg)) return;
        } catch (e) { /* ignore */ }
        orig.error(...args);
    };
    console.info = (...args) => {
        try {
            if (args.some(isNoisyArg)) return;
        } catch (e) { /* ignore */ }
        orig.info(...args);
    };
}

const qrcode = require('qrcode');

const envConfig = require('./config/env.loader');

installConsoleFilter();

// Manejadores globales para errores no controlados.
// Esto evita que el proceso se apague de forma inesperada.
process.on('uncaughtException', (err) => {
    try {
        console.error('⚠️ Excepción no capturada:', err && err.stack ? err.stack : err);
    } catch (e) {
        console.error('⚠️ Excepción no capturada (falló el formateo):', String(err));
    }
    try {
        logger.error({ err: err && err.stack ? err.stack : String(err) }, '⚠️ Se ha producido una excepción no capturada');
    } catch (e) { /* best effort */ }
    // Exit cleanly so PM2 restarts the process instead of leaving it in zombie state
    setTimeout(() => process.exit(1), 500);
});

process.on('unhandledRejection', (reason, promise) => {
    // Some libraries surface opaque reasons; try to produce a useful string/stack for diagnostics
    try {
        if (reason && reason.stack) {
            // Error object: print full stack
            console.error('❌ Promesa rechazada sin ser manejada. Stack:\n', reason.stack);
            logger.error({ reason: String(reason && reason.message ? reason.message : reason.stack) }, '❌ Promesa rechazada sin ser manejada');
        } else {
            // Non-error rejection: stringify with non-enumerable props to reveal hidden info
            let serialized = null;
            try {
                serialized = JSON.stringify(reason, Object.getOwnPropertyNames(reason));
            } catch (e) {
                try { serialized = String(reason); } catch (ee) { serialized = '<unserializable reason>'; }
            }
            console.error('❌ Promesa rechazada sin ser manejada. Reason:', serialized);
            logger.error({ reason: serialized }, '❌ Promesa rechazada sin ser manejada');
        }

        // Also print the promise placeholder to help correlate
        try { console.error('Promise object (preview):', promise); } catch (e) { /* ignore */ }
    } catch (e) {
        // Last resort: bare log
        console.error('❌ Promesa rechazada sin ser manejada. (No se pudo formatear reason)', reason, promise);
    }
});

// logger is imported from utils/logger and includes redaction for sensitive buffers

async function maybeCleanAppStateOnStartup() {
    try {
        const shouldClean = String(process.env.CLEAN_APPSTATE_ON_STARTUP || '').trim() === '1';
        if (!shouldClean) return;

        const perform = String(process.env.CLEAN_APPSTATE_PERFORM || '').trim() === '1';
        const scriptPath = path.join(__dirname, '..', 'scripts', 'clean_appstate.ps1');
        console.log(`CLEAN_APPSTATE_ON_STARTUP=1 detected. Running cleanup script in ${perform ? 'PERFORM' : 'WhatIf (preview)'} mode: ${scriptPath}`);

        const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath];
        if (!perform) args.push('-WhatIf'); else args.push('-Perform');

        const res = spawnSync('powershell.exe', args, { encoding: 'utf8', windowsHide: true, timeout: 60000 });
        if (res.error) {
            console.error('Error ejecutando clean_appstate.ps1:', res.error.message || res.error);
            return;
        }
        if (res.stdout && res.stdout.trim()) console.log('clean_appstate stdout:', res.stdout.trim());
        if (res.stderr && res.stderr.trim()) console.warn('clean_appstate stderr:', res.stderr.trim());

        console.log('Clean appstate script finished.');
    } catch (e) {
        console.error('maybeCleanAppStateOnStartup error (non-fatal):', e && e.stack ? e.stack : e);
    }
}

// ============================================================
// ISSUE 66: Startup Verification
// ============================================================
function getChromeProcessesForDir(dir) {
    try {
        const cp = require('child_process');
        const out = cp.execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
            `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -match [regex]::Escape('${dir}') } | Select-Object ProcessId,ParentProcessId,CreationDate | ConvertTo-Json`
        ], { timeout: 8000, encoding: 'utf8', stdio: 'pipe' });
        if (!out || !out.trim()) return [];
        const parsed = JSON.parse(out);
        if (!parsed) return [];
        return Array.isArray(parsed) ? parsed : [parsed];
    } catch (_) { return []; }
}

function findOrphanChromes(sessionDir) {
    const chomes = getChromeProcessesForDir(sessionDir);
    const orphans = [];
    for (const c of chomes) {
        try {
            const ppid = c.ParentProcessId;
            if (!ppid) continue;
            // Check parent is alive
            process.kill(ppid, 0);
        } catch (_) {
            // Parent does not exist -> orphan
            orphans.push(c);
        }
    }
    return orphans;
}

function killAllChromesForDir(sessionDir) {
    const chomes = getChromeProcessesForDir(sessionDir);
    if (!chomes.length) return;
    console.log(`   Cerrando ${chomes.length} proceso(s) de Chrome para esta sesion...`);
    for (const c of chomes) {
        try {
            const cp = require('child_process');
            cp.execFileSync('taskkill', ['/PID', String(c.ProcessId), '/F', '/T'], { timeout: 3000, stdio: 'pipe' });
            console.log(`   -> Chrome PID ${c.ProcessId} terminado`);
        } catch (_) {}
    }
}

async function performPreStartVerification(sessionDir, authDir) {
    const issues = [];
    // 1. Check session dir
    const hasSessionDir = fs.existsSync(sessionDir);
    const hasSession = hasSessionDir && fs.existsSync(path.join(sessionDir, 'Default'));
    if (hasSessionDir) {
        // 2. Check write permissions (try to write a temp file)
        try {
            const testFile = path.join(sessionDir, `.startup_verification_${Date.now()}`);
            fs.writeFileSync(testFile, 'test');
            fs.unlinkSync(testFile);
        } catch (_) {
            issues.push({ type: 'LOCK', detail: 'Sin permisos de escritura en sesion' });
        }
        // 3. Check lock files
        for (const f of ['lockfile', 'SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
            const fp = path.join(sessionDir, f);
            if (fs.existsSync(fp)) {
                try {
                    const fd = fs.openSync(fp, 'wx');
                    fs.closeSync(fd);
                } catch (_) {
                    issues.push({ type: 'LOCK', detail: `Archivo bloqueado: ${f}` });
                }
            }
        }
    }
    // 4. Detect orphan Chrome processes
    const orphans = findOrphanChromes(sessionDir);
    for (const o of orphans) {
        issues.push({ type: 'ORPHAN_CHROME', detail: `Chrome huerfano PID ${o.ProcessId} con userDataDir de esta instancia` });
        // Kill orphan
        try { process.kill(o.ProcessId, 'SIGKILL'); } catch (_) {}
        try {
            const cp = require('child_process');
            cp.execFileSync('taskkill', ['/PID', String(o.ProcessId), '/F', '/T'], { timeout: 3000, stdio: 'pipe' });
        } catch (_) {}
    }
    // 5. Clean stale lock files (even if not locked, leftovers from crashes)
    try {
        for (const f of ['lockfile', 'SingletonLock', 'SingletonSocket', 'SingletonCookie', 'DevToolsActivePort']) {
            const fp = path.join(sessionDir, f);
            if (fs.existsSync(fp)) { try { fs.unlinkSync(fp); } catch (_) {} }
        }
        for (const f of ['SingletonLock', 'SingletonSocket']) {
            const fp = path.join(authDir, f);
            if (fs.existsSync(fp)) { try { fs.unlinkSync(fp); } catch (_) {} }
        }
    } catch (_) {}
    return { issues, hasSession, hasSessionDir };
}

function printStartupReport(businessKey, bizName, startTime, sock, readyOk) {
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    const nodePid = process.pid;
    let chromePid = 'N/A';
    try { if (sock && sock.pupBrowser) chromePid = String(sock.pupBrowser.process().pid); } catch (_) {}
    console.log('');
    console.log('='.repeat(60));
    console.log(`  [${businessKey.toUpperCase()}] Startup Verification`);
    console.log('='.repeat(60));
    console.log(`  Business:    ${bizName} (${businessKey})`);
    console.log(`  Node PID:    ${nodePid}`);
    console.log(`  Chromium PID: ${chromePid}`);
    console.log(`  Ready:       ${readyOk ? 'YES' : 'NO'}`);
    console.log(`  Startup:     ${elapsed}s`);
    console.log(`  Estado:      ${readyOk ? 'OPERATIVO' : 'FALLO'}`);
    console.log('='.repeat(60));
    console.log('');
    logger.info({ businessKey, nodePid, chromePid, readyOk, startupTime: elapsed }, 'Startup Verification');
}

const startBot = async () => {
    // ISSUE 60: Evitar que startBot se ejecute en paralelo
    if (isStarting) {
        console.log('startBot ya esta en ejecucion, ignorando llamada duplicada.');
        return;
    }
    isStarting = true;
    const startupStartTime = Date.now();
    console.log('Inicializando servicios...');

    // ISSUE 56: Diagnostic banner at startup
    const bizName = envConfig.business.name || 'N/A';
    const bizType = envConfig.business.type || 'N/A';
    const sheetId = envConfig.googleSheets.sheetId || 'N/A';
    const sheetTab = (envConfig.backend.sheets && envConfig.backend.sheets.orders) || 'N/A';
    const bizAdmins = (envConfig.admin.business_admin_jids || []).join(', ') || 'N/A';
    const sysAdmins = (envConfig.admin.system_admin_jids || []).join(', ') || 'N/A';
    const apiBase = envConfig.backend.apiBase || 'N/A';
    const logFile = `logs/${BUSINESS_KEY}.log`;
    const hasSession = fs.existsSync(path.join(AUTH_DIR, 'session', 'Default'));
    console.log('');
    console.log('='.repeat(60));
    console.log(`  [${BUSINESS_KEY.toUpperCase()}] ${bizName}`);
    console.log('='.repeat(60));
    console.log(`  Negocio:     ${bizName} (${bizType})`);
    console.log(`  Auth:        ${AUTH_DIR}`);
    console.log(`  Sesion:      ${hasSession ? 'EXISTE (reconexion rapida)' : 'NUEVA (requiere QR)'}`);
    console.log(`  Sheet ID:    ${sheetId}`);
    console.log(`  Sheet Tab:   ${sheetTab}`);
    console.log(`  API Base:    ${apiBase}`);
    console.log(`  Admins:      ${bizAdmins}`);
    console.log(`  Sys Admins:  ${sysAdmins}`);
    console.log(`  Log:         ${logFile}`);
    console.log(`  Estado:      INICIANDO...`);
    console.log('='.repeat(60));
    console.log('');

    // ISSUE 61: Auto-descubrir y registrar flow module
    (function registerFlow() {
        const flowRegistry = require('./handlers/flowRegistry');
        const candidates = [path.join(__dirname, 'handlers', 'flows', `${BUSINESS_KEY}.flow.js`)];
        if (envConfig.bot?.flowModule) {
            candidates.push(path.join(__dirname, 'handlers', 'flows', envConfig.bot.flowModule));
        }
        const flowPath = candidates.find(p => fs.existsSync(p) || fs.existsSync(p.replace(/\.js$/, '') + '.js'));
        if (flowPath) {
            try {
                const finalPath = fs.existsSync(flowPath) ? flowPath : flowPath.replace(/\.js$/, '');
                const flowModule = require(finalPath);
                // ISSUE 65: Mergear config del flow ANTES de registrar (para que el type sea correcto)
                if (flowModule.config) {
                    const flowCfg = flowModule.config;
                    Object.assign(envConfig.business, flowCfg.business, { id: flowCfg.business?.id || envConfig.business.id });
                    Object.assign(envConfig.contact, flowCfg.contact);
                    Object.assign(envConfig.bot, flowCfg.bot);
                    Object.assign(envConfig.admin, flowCfg.admin, { jids: envConfig.admin.jids });
                    if (flowCfg.backend) Object.assign(envConfig.backend, flowCfg.backend);
                    if (flowCfg.features) Object.assign(envConfig.features, flowCfg.features);
                    console.log(`✅ Config mergeada desde flow: ${flowCfg.business?.name || path.basename(finalPath)}`);
                }
                flowRegistry.register(envConfig.business?.type || BUSINESS_KEY, flowModule);
                console.log(`✅ Flow registrado: ${path.basename(finalPath)}`);
                logger.info({ businessKey: BUSINESS_KEY, flow: path.basename(finalPath), type: envConfig.business?.type }, 'Flow registrado');
            } catch (e) {
                logger.warn(`Error cargando flow: ${e.message}`);
            }
        }
    })();

    await maybeCleanAppStateOnStartup();

    const ctx = {
        sessions: {},
        mutedChats: new Set(),
        carts: {},
        lastSent: {},
        botEnabled: true,
        order: {},
        geminiKey: process.env.GEMINI_API_KEY || envConfig.GEMINI_API_KEY || null,
        geminiAvailable: false
    };

    // Pedidos abiertos que sobreviven a un reinicio (services/sessionSnapshot.js, 30 nov 2026): se recuperan ANTES de
    // atender el primer mensaje y se guardan cada pocos segundos y al apagarse.
    try { require('./services/sessionSnapshot').start(ctx); } catch (e) { console.warn('Pedidos abiertos: no se pudo activar la recuperación:', e.message); }

    try {
        await loadAllProductsCache(ctx);
        ctx.cachedInventory = ctx.productsCache;
        console.log('✅ Cache de productos cargada.');
    } catch (e) {
        console.warn('Warning: no se pudieron cargar productos en cache, continuando de todos modos:', e && e.message ? e.message : e);
    }

    // Pedido de Johan: antes el catálogo (productos, sabores, toppings) solo
    // se cargaba UNA vez al iniciar - un sabor/producto nuevo agregado al
    // Sheet nunca aparecía hasta reiniciar el proceso a mano. Se refresca
    // cada 5 min igual que la config editable de abajo.
    startProductsCacheRefresher(ctx);

    // Config editable del negocio (pestañas "Configuración" y
    // "Preguntas_Frecuentes" del Sheet). No-op para tenants sin esas hojas.
    editableConfig.startEditableConfigRefresher(ctx);

    if (ctx.geminiKey) {
        try {
            const maybe = new GoogleGenerativeAI(ctx.geminiKey);
            ctx.geminiAvailable = true;
            console.log('Servicio de Google Generative AI (Gemini) disponible.');
        } catch (e) {
            ctx.geminiAvailable = false;
            console.warn('Gemini key presente pero no se pudo inicializar localmente. askGemini manejará reintentos en cada llamada. Error:', e && e.message ? e.message : e);
        }
    } else {
        console.warn('Gemini API key no configurada. El bot usará el parser determinista y respuestas simples en su lugar.');
    }

    // ISSUE 44: Session per business key
    const sessionDir = path.join(AUTH_DIR, 'session');
    // Ensure auth dir exists
    if (!fs.existsSync(AUTH_DIR)) fs.mkdirSync(AUTH_DIR, { recursive: true });

    // Kill ALL Chrome processes for this session before starting (prevents orphan accumulation on restart)
    killAllChromesForDir(sessionDir);

    // ISSUE 66: Pre-start verification — detect orphan Chrome, stale locks, session status
    const verif = await performPreStartVerification(sessionDir, AUTH_DIR);
    for (const iss of verif.issues) {
        console.warn(`  ⚠️  ${iss.type}: ${iss.detail}`);
        logger.warn({ type: iss.type, detail: iss.detail }, 'Startup Verification Issue');
    }
    if (verif.hasSessionDir) {
        console.log(`  📁 Sesion existente: ${verif.hasSession ? 'SI' : 'NO (nuevo QR requerido)'}`);
    }

    // ISSUE 58+59: Si hay un client previo, cerrar su browser antes de crear uno nuevo
    if (currentSock) {
        try {
            console.log('Cerrando cliente anterior...');
            if (currentSock.pupBrowser) {
                await currentSock.pupBrowser.close().catch(() => {});
            }
        } catch (_) {}
        currentSock = null;
        require('./lion-socket-ref-readonly').setActiveSocket(null);
    }

    console.log(`🔐 Usando sesion: ${AUTH_DIR}`);

    // Vincular con CÓDIGO de 8 letras en vez de QR (1 dic 2026, bot de Bri Pilates en Oracle): si WA_PAIR_PHONE trae el
    // número, WhatsApp da un código que se escribe en el celular (⋮ → Dispositivos vinculados → Vincular con número de
    // teléfono). Sin la variable, todo igual que siempre (QR).
    const pairPhone = String(process.env.WA_PAIR_PHONE || '').replace(/\D/g, '');
    const sock = new Client({
        authStrategy: new LocalAuth({
            dataPath: AUTH_DIR
        }),
        ...(pairPhone.length >= 11 ? { pairWithPhoneNumber: { phoneNumber: pairPhone, showNotification: true, intervalMs: 180000 } } : {}),
        authTimeoutMs: 600000,
        puppeteer: {
            // En el servidor (Docker/Linux) el Chrome es otro y no hay pantalla: CHROME_PATH y WA_HEADLESS=1. Sin esas
            // variables queda exactamente lo de siempre (Chrome de Windows con ventana).
            executablePath: process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
            headless: process.env.WA_HEADLESS === '1' || process.env.WA_HEADLESS === 'true',
            args: [
                '--no-sandbox', '--disable-setuid-sandbox',
                '--disable-gpu', '--disable-dev-shm-usage',
                '--disable-web-security',
                '--no-first-run', '--no-zygote',
                '--disable-features=IsolateOrigins,site-per-process',
                `--app-name=bot-${BUSINESS_KEY}`
            ]
        }
    });

    currentSock = sock;
    require('./lion-socket-ref-readonly').setActiveSocket(sock);

    // Lion Platform (issue #7, FR1/FR2): estado de entrega/lectura de lo ya
    // enviado (say() en bot_core.js ya registra el mensaje al enviarlo).
    sock.on('message_ack', (msg, ack) => {
        try {
            const remoteJid = msg.fromMe ? msg.to : msg.from;
            if (!remoteJid || !msg.id?._serialized) return;
            const ACK_NAMES = { '-1': 'ERROR', 0: 'PENDING', 1: 'SERVER_ACK', 2: 'DELIVERY_ACK', 3: 'READ', 4: 'PLAYED' };
            require('./lion-leads-readonly').recordOutboundStatusUpdate(remoteJid, msg.id._serialized, ACK_NAMES[String(ack)] || String(ack));
        } catch (e) {
            logger.debug(`Lion Platform: no se pudo registrar message_ack: ${e.message}`);
        }
    });

    // Memoria del bot (services/customerMemory): las respuestas que la DUEÑA escribe a mano cuando toma una conversación
    // (chat escalado o silenciado) quedan como ejemplos de su tono. Se espera unos segundos y se descarta si el texto lo
    // envió el propio bot (queda en su historial al enviar).
    sock.on('message_create', (msg) => {
        try {
            if (!msg || !msg.fromMe || msg.isStatus || typeof msg.body !== 'string' || !msg.body.trim()) return;
            const jid = msg.to;
            if (!jid || /@g\.us$|status@broadcast/.test(jid)) return;
            const session = ctx.sessions && ctx.sessions[jid];
            const humanOwned = (session && session.phase === PHASE.WAITING_HUMAN) || (ctx.mutedChats && ctx.mutedChats.has(jid));
            const body = msg.body;
            setTimeout(() => {
                try {
                    const sentByBot = require('./lion-chat-readonly').getRecentMessages(jid)
                        .some((m) => m.fromMe && String(m.text || '').trim() === body.trim());
                    if (sentByBot) return;
                    if (humanOwned && require('./services/customerMemory').recordOwnerReply(BUSINESS_KEY, body)) logger.info('Memoria: guardé una respuesta de la dueña como ejemplo de tono');
                    // Aprender de la dueña (3 dic 2026): si este chat se le pasó por una pregunta que el bot no supo, su
                    // respuesta queda como la respuesta de esa pregunta (services/ownerReplyLearning.js).
                    // 22 dic 2026: solo se aprende si la IA dice que la respuesta sirve para todos (no la cita de una persona).
                    require('./services/ownerReplyLearning').learnFromOwnerReply(BUSINESS_KEY, jid, body).catch(() => {});
                } catch (e) { logger.debug(`Memoria: no se pudo guardar la respuesta de la dueña: ${e.message}`); }
            }, 4000);
        } catch (e) {
            logger.debug(`Memoria: message_create: ${e.message}`);
        }
    });

    // Código de vinculación (ver WA_PAIR_PHONE arriba): queda en assets/<negocio>/pairing_code.txt para que el script de
    // despliegue lo muestre; se borra al conectar.
    const PAIR_FILE = path.join(path.dirname(QR_PATH), 'pairing_code.txt');
    // 14 dic 2026: mientras espera que lo vinculen, el bot no se reinicia en bucle y manda el código a Telegram.
    const pairingWatch = require('./services/pairingWatch').createPairingWatch({
        label: process.env.OWNER_TELEGRAM_LABEL || envConfig.bot.business_name || BUSINESS_KEY,
        send: (text) => require('./services/notificationService').copyToTelegram(text)
    });
    sock.on('code', (code) => {
        const pretty = String(code || '').replace(/^(.{4})(.{4})$/, '$1-$2');
        console.log(`🔑 Código para vincular este WhatsApp: ${pretty}`);
        try { fs.mkdirSync(path.dirname(PAIR_FILE), { recursive: true }); fs.writeFileSync(PAIR_FILE, `${pretty}\n${new Date().toISOString()}\n`); } catch (_) { /* best-effort */ }
        pairingWatch.onCode(pretty).catch(() => {});
    });
    sock.on('qr', () => { pairingWatch.onCode(null).catch(() => {}); });
    sock.on('ready', () => {
        try { fs.unlinkSync(PAIR_FILE); } catch (_) { /* no había */ }
        pairingWatch.onReady().catch(() => {});
    });

    sock.on('qr', (qr) => {
        console.log('Escanea este código QR para conectar el bot:');
        // Guardar QR como imagen PNG
        const qrDir = path.dirname(QR_PATH);
        if (!fs.existsSync(qrDir)) fs.mkdirSync(qrDir, { recursive: true });
        qrcode.toFile(QR_PATH, qr, { type: 'png', width: 400, margin: 2 }, (err) => {
            if (!err) console.log(`QR guardado como: ${QR_PATH} (ábrelo y escanea con WhatsApp)`);
        });
        qrcode.toString(qr, { type: 'terminal', small: true }, (err, url) => {
            if (err) return console.log(err);
            console.log(url);
        });
    });

    // ISSUE 66: Ready state tracking with timeout
    let readyReceived = false;
    let readyTimer = null;

    sock.on('ready', async () => {
        readyReceived = true;
        if (readyTimer) clearTimeout(readyTimer);
        printStartupReport(BUSINESS_KEY, envConfig.bot.business_name || BUSINESS_KEY, startupStartTime, sock, true);

        const botJid = sock.info.wid._serialized;
        console.log('✅ Conectado como', botJid);
        try {
            require('./services/botRegistry').registerOwner(BUSINESS_KEY, botJid);
        } catch (e) {
            logger.warn(`No se pudo registrar el dueño del bot: ${e.message}`);
        }
        // ISSUE #31 - Alerta de reconexion a system admins
        try {
            await notificationService.notifyBotReconnected(sock, ctx);
        } catch (e) {
            logger.warn(`No se pudo notificar reconexion a admins sistema: ${e.message}`);
        }
        // Enviar mensaje de inicio al admin (legacy)
        try {
            const rawAdmin = process.env.ADMIN_JID || '';
            if (rawAdmin) {
                const resolved = rawAdmin.includes('@')
                    ? rawAdmin
                    : (await sock.getNumberId(rawAdmin))?._serialized || rawAdmin + '@c.us';
                // 14 dic 2026: a Bri le llegaba "el bot se ha iniciado con exito" en cada reinicio (3 hoy). Es un aviso
                // técnico: solo va si ese número está entre los admins de SISTEMA, nunca a la dueña del negocio.
                const sysAdmins = notificationService.getSystemAdminJids();
                if (sysAdmins.includes(resolved)) {
                    await say(sock, resolved, `Hola, el bot se ha iniciado con exito! ✅`, ctx);
                } else {
                    logger.info('Saludo de inicio omitido: el ADMIN_JID no es admin de sistema (no se le manda lo técnico a la dueña)');
                }
            }
        } catch (e) {
            logger.warn(`No se pudo notificar al admin en inicio: ${e.message}`);
        }
        // 14 dic 2026: buzón para leer el historial de chats (solo lectura) cuando el .bat de lectura lo pida.
        try {
            require('./services/knownContact').setClient(sock);
            require('./services/chatHistoryExport').startChatHistoryExport(sock, {
                dataDir: path.join(__dirname, 'data'), businessKey: RAW_BUSINESS_KEY, logger
            });
        } catch (e) {
            logger.warn(`No se pudo iniciar el buzón de lectura de chats: ${e.message}`);
        }
        // ISSUE #33+#34 - Iniciar heartbeat SOLO despues de conectar WhatsApp
        const healthMonitor = require('./services/healthMonitor');
        healthMonitor.init(sock, ctx);

        // Start night reporter for finance flows (7-8 PM daily)
        try {
            const flowReg = require('./handlers/flowRegistry');
            const flowMod = flowReg.getFlow(envConfig.business?.type) || flowReg.getFlow(BUSINESS_KEY);
            if (flowMod && typeof flowMod.startNightReporter === 'function') {
                flowMod.startNightReporter(sock, ctx);
                console.log('✅ Night reporter iniciado');
            }
        } catch (e) {
            console.warn('Night reporter no disponible:', e.message);
        }

        // Jobs programados del negocio (ej. campana de sabados + recordatorios
        // de clase de Bri Pilates - clientas recurrentes) — hook generico
        // reusable por cualquier otro bot de citas que necesite lo mismo,
        // mismo patron opcional que el night reporter de arriba.
        try {
            const flowReg = require('./handlers/flowRegistry');
            const flowMod = flowReg.getFlow(envConfig.business?.type) || flowReg.getFlow(BUSINESS_KEY);
            if (flowMod && typeof flowMod.startScheduledJobs === 'function') {
                flowMod.startScheduledJobs(sock, ctx);
                console.log('✅ Jobs programados iniciados');
            }
        } catch (e) {
            console.warn('Jobs programados no disponibles:', e.message);
        }

        // Estados de WhatsApp automáticos (solo con STATUS_ENABLED=1 en .env.<negocio>): 3 al día a horas al azar.
        try {
            require('./services/whatsappStatusPoster').startStatusPoster(sock, BUSINESS_KEY);
        } catch (e) {
            console.warn('Estados automáticos no disponibles:', e.message);
        }

        // Resumen diario automatico + preguntas graduales de conocimiento
        // (issue "reporte diario + aprendizaje") - generico para cualquier
        // bot de WhatsApp multi-tenant (heladeria/pescaderia/pilates), no
        // depende de que el flow tenga nada especial. Leo Financiero no pasa
        // por aca (usa index-telegram.js, un proceso separado).
        try {
            require('./services/dailySummaryScheduler').startDailySummaryJob(sock, ctx);
            require('./services/onboardingScheduler').startOnboardingScheduler(sock, ctx);
            console.log('✅ Resumen diario y preguntas graduales iniciados');
            // Red de seguridad (SAFETY_NET=1): seguimiento a los 3 min, aviso a la dueña a los 5 min y revisión
            // diaria a Telegram para Johan. Apagada por defecto (no cambia nada en los negocios que no la activan).
            if (require('./services/safetyNet').start(sock, ctx)) console.log('✅ Red de seguridad activa');
            if (require('./services/dailyReview').start()) console.log('✅ Revisión diaria a Telegram activa');
        } catch (e) {
            console.warn('Resumen diario/preguntas graduales no disponibles:', e.message);
        }

        // Detectar desconexion del browser (caida internet, crash)
        if (sock.pupBrowser) {
            sock.pupBrowser.on('disconnected', () => {
                if (shuttingDown) return;
                logger.error('Browser CDP connection lost - reiniciando');
                process.exit(0);
            });
        }
    });

    sock.on('disconnected', async (reason) => {
        if (shuttingDown) return;
        logger.error({ reason }, '❌ Conexion cerrada.');
        // ISSUE #30 - Alerta de desconexion a system admins
        try {
            await notificationService.notifyBotDisconnected(sock, ctx, reason);
        } catch (e) {
            logger.warn(`No se pudo notificar desconexion a admins sistema: ${e.message}`);
        }
        if (reason !== 'LOGGED_OUT') {
            console.log(`Reconectando (${reason})...`);
            // ISSUE 58+59: Cerrar browser muerto antes de reconectar
            try {
                if (sock.pupBrowser) {
                    await sock.pupBrowser.close().catch(() => {});
                }
            } catch (_) {}
            // Pequena pausa para que el SO libere recursos
            await new Promise(r => setTimeout(r, 2000));
            currentSock = null;
            // ISSUE 60: En lugar de llamar startBot() recursivamente (crea duplicados),
            // salimos del proceso para que PM2 lo reinicie limpio
            console.log('Saliendo para que PM2 reinicie el proceso...');
            process.exit(0);
        } else {
            console.log(`❌ Desconectado (LOGGED_OUT). Borra la carpeta ${AUTH_DIR} si quieres reconectar.`);
        }
    });

    setupSocketHandlers(sock, ctx);

    const PAIR_CODE_STALE_MS = 200000; // el código de WhatsApp dura ~3 min
    let pairRefreshFails = 0;
    // ISSUE 66: Start ready timeout BEFORE initialize (cubre casos donde initialize cuelga)
    const onReadyTimeout = async () => {
        if (!readyReceived && pairingWatch.isWaiting()) {
            // Esperando que alguien ponga el código en el celular: no es una falla, no se reinicia (evita el bucle).
            // 14 dic 2026: WhatsApp dejó de mandar códigos nuevos a las ~2 h y el bot esperaba con uno vencido. Si el
            // código tiene más de ~3 min, se pide uno fresco; si WhatsApp no lo da 3 veces seguidas, se reinicia UNA vez
            // (Chrome nuevo = código nuevo), que ya no es bucle porque solo pasa cuando de verdad se trabó.
            const age = pairingWatch.codeAgeMs();
            if (pairPhone.length >= 11 && (age === null || age > PAIR_CODE_STALE_MS)) {
                try {
                    await Promise.race([
                        sock.requestPairingCode(pairPhone, true, 180000),
                        new Promise((_, rej) => setTimeout(() => rej(new Error('WhatsApp no respondió en 30 s')), 30000))
                    ]);
                    pairRefreshFails = 0;
                } catch (e) {
                    pairRefreshFails++;
                    logger.warn(`No pude pedir un código nuevo a WhatsApp (${pairRefreshFails}/3): ${e.message}`);
                }
            }
            if (pairRefreshFails < 3) {
                const st = pairingWatch.stats();
                logger.warn(`Esperando vinculación de WhatsApp. Código vigente: ${pairingWatch.currentCode() || '(pidiendo uno)'}`
                    + ` · aviso a Telegram: ${st.lastSendOk === true ? 'enviado' : st.lastSendOk === false ? 'NO salió' : 'pendiente'} · no reinicio`);
                readyTimer = setTimeout(onReadyTimeout, 60000);
                return;
            }
            logger.error('WhatsApp no da códigos nuevos: reinicio una vez para pedir uno fresco');
            process.exit(0);
        }
        if (!readyReceived) {
            logger.error('READY TIMEOUT - el bot no entro en estado ready');
            console.error('❌ TIMEOUT: El bot no alcanzo estado ready.');
            printStartupReport(BUSINESS_KEY, envConfig.bot.business_name || BUSINESS_KEY, startupStartTime, sock, false);
            try {
                const ns = require('./services/notificationService');
                await ns.notifySystemAlert(sock, ctx, '⏰', 'STARTUP TIMEOUT',
                    `El bot *${BUSINESS_KEY}* no alcanzo estado ready.\nNode PID: ${process.pid}\nSe reiniciara automaticamente.`);
            } catch (_) {}
            process.exit(0);
        }
    };
    readyTimer = setTimeout(onReadyTimeout, 300000);

    // ISSUE 60: Reintentar initialize si falla por Chrome ya corriendo
    // ISSUE 66: Timeout por si initialize cuelga (Chrome nunca termina de cargar)
    for (let attempt = 1; attempt <= 2; attempt++) {
        try {
            await Promise.race([
                sock.initialize(),
                new Promise((_, reject) => setTimeout(() => reject(new Error('Initialize timeout (120s)')), 120000))
            ]);
            break;
        } catch (e) {
            const msg = e.message || '';
            if (attempt === 1 && msg.includes('browser is already running')) {
                console.log('Chrome ocupado, matando proceso y reintentando...');
                try {
                    const cp = require('child_process');
                    const dir = sessionDir;
                    cp.execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
                        `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -match [regex]::Escape('${dir}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`
                    ], { timeout: 8000, stdio: 'pipe' });
                } catch (_) {}
                await new Promise(r => setTimeout(r, 2000));
                continue;
            }
            logger.error({ err: msg }, 'Initialize fallo');
            console.error(`❌ Initialize fallo (intento ${attempt}): ${msg}`);
            // Primer intento: matar Chrome y reintentar
            if (attempt === 1) {
                console.log('Matando Chrome y reintentando...');
                try {
                    const cp = require('child_process');
                    const dir = sessionDir;
                    cp.execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
                        `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -match [regex]::Escape('${dir}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`
                    ], { timeout: 8000, stdio: 'pipe' });
                } catch (_) {}
                await new Promise(r => setTimeout(r, 2000));
                continue;
            }
            isStarting = false;
            throw e;
        }
    }

    isStarting = false;
};

// Start the bot and catch top-level startup errors to avoid unhandled rejections
startBot().catch(err => {
    isStarting = false;
    try {
        console.error('Fallo al iniciar el bot:', err && err.stack ? err.stack : err);
    } catch (e) {
        console.error('Fallo al iniciar el bot (no se pudo formatear error):', String(err));
    }
    try { logger.error({ err: err && err.stack ? err.stack : String(err) }, 'Fallo al iniciar startBot'); } catch (e) { /* best effort */ }
    // Exit with non-zero code so supervisors can restart or report failure
    process.exit(1);
});