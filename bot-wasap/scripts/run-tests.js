'use strict';
/**
 * Corredor de pruebas real para CI. Este repo no usa un framework (Jest/
 * Mocha) - cada test_*.js es un script independiente que se corre con
 * `node archivo.js` y falla con exit code != 0. Este script los recopila
 * todos, los corre uno por uno, y falla el proceso completo (exit 1) si
 * alguno falla - antes CI tenía "npm test || true", que ocultaba CUALQUIER
 * fallo real sin que nadie se enterara.
 *
 * Un test puede marcarse "no para CI" (ej: usa la IA real, tarda minutos,
 * pensado para correr a mano antes de una demo) escribiendo literalmente la
 * frase "no es para correr en cada commit" en su comentario de cabecera.
 */
const { spawn, spawnSync } = require('child_process');
const os = require('os');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SKIP_MARKER = 'no es para correr';
const AI_MARKER = '@usa-ia-real';
// Clave de cifrado de finanzas SOLO para pruebas (32 bytes en base64): en una máquina limpia no hay .env con la real.
const TEST_FINANCE_KEY = Buffer.alloc(32, 7).toString('base64');
// Almacenes de datos de las pruebas: una carpeta temporal por corrida. Antes, un test que no fijaba su ruta escribía en
// bot-wasap/data/ (la REAL cuando se corría desde el checkout del bot): chats "esperando atención" y preguntas de prueba
// terminaron en el informe y en los avisos de la dueña de Mundo Helados (11 oct 2026). Un test que fija su propia ruta la sigue usando.
const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lion-tests-data-'));
const TEST_STORE_ENV = {
    WAITING_HUMAN_STORE_PATH: path.join(TEST_DATA_DIR, 'waiting_human_chats.json'),
    UNANSWERED_QUESTIONS_STORE_PATH: path.join(TEST_DATA_DIR, 'unanswered_questions.json'),
    PENDING_ADMIN_QUESTION_STORE_PATH: path.join(TEST_DATA_DIR, 'pending_admin_question.json'),
    ONBOARDING_STORE_PATH: path.join(TEST_DATA_DIR, 'onboarding_progress.json'),
    MUTED_STORE_PATH: path.join(TEST_DATA_DIR, 'muted_chats.json'),
    DAILY_ACTIVITY_STORE_PATH: path.join(TEST_DATA_DIR, 'daily_activity.json'),
    LION_LEADS_STORE_PATH: path.join(TEST_DATA_DIR, 'lion_leads.json'),
    OWNER_STATS_STORE_PATH: path.join(TEST_DATA_DIR, 'owner_stats.json'),
    HOURS_STORE_PATH: path.join(TEST_DATA_DIR, 'business_hours.json'),
    SETTINGS_STORE_PATH: path.join(TEST_DATA_DIR, 'business_settings.json'),
    BOT_OWNERS_STORE_PATH: path.join(TEST_DATA_DIR, 'bot_owners.json'),
    BOOKING_STORE_PATH: path.join(TEST_DATA_DIR, 'appointments.json'),
    USER_STORE_DB_PATH: path.join(TEST_DATA_DIR, 'users.db'),
    CUSTOMER_PROFILES_PATH: path.join(TEST_DATA_DIR, 'customer_profiles.json'),
    AUDIT_LOG_PATH: path.join(TEST_DATA_DIR, 'audit.jsonl'),
    SAFETY_EVENTS_STORE_PATH: path.join(TEST_DATA_DIR, 'safety_events.json'),
    FOLLOWUP_STORE_PATH: path.join(TEST_DATA_DIR, 'followups.json'),
    DAILY_REVIEW_STORE_PATH: path.join(TEST_DATA_DIR, 'daily_review_sent.json'),
    // Números de dueñas y pedidos: los inventados de test_fixtures/, nunca los .private.json reales (23 dic 2026).
    LION_DATOS_PRIVADOS_DIR: path.join(__dirname, '..', 'test_fixtures', 'datos_privados')
};
// Historial de conversaciones de las pruebas: una base temporal, nunca bot-wasap/data/<negocio>-conversations.db.
const CONV_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lion-tests-conv-'));
// --with-ai: corre SOLO los tests que dependen de Gemini de verdad (con la clave real y gastando cuota).
// Sin la bandera, esos tests no corren y NINGÚN test sale a la red.
const WITH_AI = process.argv.includes('--with-ai');
// --only=test_finance corre solo las pruebas de un negocio (p. ej. Leo), con el mismo entorno que la suite completa.
const ONLY = (process.argv.find((a) => a.startsWith('--only=')) || '').slice('--only='.length);

// --changed: corre solo lo que tocan los cambios contra develop (los de Hermes/OpenCode llegan sin commit).
// Si TODO lo que cambió es de Leo (finance), corre solo las pruebas de Leo (~2 min en vez de ~25); si no, la suite completa.
const CHANGED = process.argv.includes('--changed');
const LEO_FILE = /(^|\/)(test_finance[^/]*\.js|services\/finance[^/]*\.js|utils\/finance[^/]*\.js|handlers\/flows\/finance\.flow\.js|docs\/LEO_MAPA\.md|config\/leo-biblioteca\/[^/]*\.md)$/;
function changedFiles() {
    const { execSync } = require('child_process');
    const run = (cmd) => { try { return execSync(cmd, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { return null; } };
    const base = run('git rev-parse --verify origin/develop') ? 'origin/develop' : 'develop';
    const diff = run(`git diff --name-only ${base}`);
    const untracked = run('git ls-files --others --exclude-standard');
    if (diff === null) return null;
    return [...diff.split('\n'), ...(untracked || '').split('\n')].map((f) => f.trim()).filter(Boolean);
}
let onlyPrefix = ONLY;
if (CHANGED && !onlyPrefix) {
    const files = changedFiles();
    const relevant = (files || []).filter((f) => !/\.md$/.test(f) || /LEO_MAPA/.test(f));
    if (files && relevant.length > 0 && relevant.every((f) => LEO_FILE.test(f))) {
        onlyPrefix = 'test_finance';
        console.log(`--changed: ${relevant.length} archivo(s) de Leo cambiados → solo pruebas de Leo`);
    } else {
        console.log('--changed: hay cambios fuera de Leo (o no se pudo leer git) → suite completa');
    }
}

// REGLA del proyecto: las pruebas simulan la IA, siempre. Gastar tokens reales es decisión de Johan y se declara
// a propósito (ALLOW_REAL_AI=1); sin eso ni siquiera arranca, para que no pase por accidente (30 sept y 3 oct 2026).
if (WITH_AI && process.env.ALLOW_REAL_AI !== '1') {
    console.error('✋ --with-ai gasta tokens REALES de Gemini. Las pruebas simulan la IA por regla; si de verdad quieres gastar cuota, corre:');
    console.error('   ALLOW_REAL_AI=1 node scripts/run-tests.js --with-ai');
    process.exit(2);
}

function findTestFiles() {
    const rootFiles = fs.readdirSync(ROOT)
        .filter(f => /^test_.*\.js$/.test(f))
        .map(f => path.join(ROOT, f));

    const nestedTestJs = [];
    (function walk(dir) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.isFile() && /\.test\.js$/.test(entry.name)) nestedTestJs.push(full);
        }
    })(ROOT);

    return [...rootFiles, ...nestedTestJs];
}

function isSkipped(file) {
    try {
        return fs.readFileSync(file, 'utf8').includes(SKIP_MARKER);
    } catch (e) {
        return false;
    }
}

const allFiles = findTestFiles();
const usesRealAi = (f) => { try { return fs.readFileSync(f, 'utf8').includes(AI_MARKER); } catch (e) { return false; } };
const toRun = allFiles.filter(f => !isSkipped(f) && (!onlyPrefix || path.basename(f).startsWith(onlyPrefix)) && (WITH_AI ? usesRealAi(f) : !usesRealAi(f)));
const skipped = allFiles.filter(isSkipped);

console.log(`Encontrados ${allFiles.length} archivos de test (${skipped.length} excluidos por marcador "${SKIP_MARKER}")\n`);

// Backend falso (scripts/fake-backend.js): las pruebas no dependen de que haya un Django en localhost:8000. Se levanta
// como proceso aparte (API_BASE_OVERRIDE le gana al api_base del JSON de cada negocio) porque spawnSync bloquea este (no podría atender las peticiones de las pruebas).
function startFakeBackend() {
    const portFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fake-backend-')), 'port');
    const child = spawn(process.execPath, [path.join(__dirname, 'fake-backend.js'), portFile], { stdio: 'ignore' });
    const sleeper = new Int32Array(new SharedArrayBuffer(4));
    for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) Atomics.wait(sleeper, 0, 0, 50);
    if (!fs.existsSync(portFile)) { child.kill(); throw new Error('El backend falso de pruebas no arrancó'); }
    return { child, apiBase: `http://127.0.0.1:${fs.readFileSync(portFile, 'utf8')}/api` };
}
const fakeBackend = WITH_AI ? null : startFakeBackend();

let passed = 0;
const failedFiles = [];

for (const file of toRun) {
    const rel = path.relative(ROOT, file);
    process.stdout.write(`  ${rel} ... `);
    const result = spawnSync(process.execPath, [file], {
        cwd: ROOT,
        timeout: 120000,
        encoding: 'utf8',
        // Las pruebas NUNCA gastan cuota real de Gemini (3 oct 2026: se agotó la
        // cuota de pruebas de Johan). LION_DISABLE_AI=1 corta toda llamada en
        // services/geminiGuard.js, y la clave falsa (dotenv no pisa lo que ya
        // existe en el entorno) hace que cualquier otro cliente de IA que se
        // salte la guarda falle con "clave inválida" en vez de consumir cuota.
        env: WITH_AI ? process.env : { ...process.env, LION_DISABLE_AI: '1', GEMINI_API_KEY: 'TEST-NO-NETWORK-KEY-NO-QUOTA-0000', HELADERIA_AI_AGENT: process.env.HELADERIA_AI_AGENT_SUITE || '0', SYSTEM_ALERTS_MUTED: '0', ALLOW_REAL_AI: '0', FINANCE_ENCRYPTION_KEY: TEST_FINANCE_KEY, API_BASE: fakeBackend.apiBase, API_BASE_URL: fakeBackend.apiBase, API_BASE_OVERRIDE: fakeBackend.apiBase, CONVERSATION_DB_PATH: path.join(CONV_DIR, 'conversations.db'), ...TEST_STORE_ENV }
    });
    if (result.status === 0 && !result.error) {
        console.log('OK');
        passed++;
    } else {
        console.log('FAIL');
        failedFiles.push({ rel, code: result.status, error: result.error, stderr: (result.stderr || '').slice(-1500) });
    }
}

console.log(`\n${'='.repeat(60)}`);
console.log(`Resultado: ${passed}/${toRun.length} pasaron, ${failedFiles.length} fallaron, ${skipped.length} excluidos.`);
if (failedFiles.length > 0) {
    console.log('\nArchivos con fallos:');
    for (const f of failedFiles) {
        console.log(`\n--- ${f.rel} (exit ${f.code}) ---`);
        if (f.stderr) console.log(f.stderr);
    }
}
console.log('='.repeat(60));

if (fakeBackend) fakeBackend.child.kill();
try { fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true }); } catch (_) { /* temporal */ }
try { fs.rmSync(CONV_DIR, { recursive: true, force: true }); } catch (_) { /* temporal */ }
process.exit(failedFiles.length > 0 ? 1 : 0);
