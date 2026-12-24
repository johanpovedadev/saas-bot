'use strict';
/**
 * Biblioteca de Leo: fichas para aprender de plata (idea de Kebo, Johan 23 dic 2026).
 *  - Todas las fichas de config/leo-biblioteca se leen (título, palabras y texto) y no traen montos con $.
 *  - "aprender", "enseñame de deudas", "¿qué es un CDT?" responden con la ficha, sin IA (sirve en el plan Gratis).
 *  - Lo que no es de la biblioteca sigue su camino ("cuál es mi saldo", "explicame el resumen", "cuentame un chiste").
 *  - Con la IA simulada, la IA solo escoge la ficha (herramienta "aprender") y el texto es el de la ficha.
 * Base temporal, ID de prueba, IA simulada. Uso: node test_finance_biblioteca.js
 */
const assert = require('assert');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const fs = require('fs');

const TMP_DB = path.join(os.tmpdir(), `leo_biblioteca_${process.pid}.db`);
process.env.NODE_ENV = 'test';
process.env.BUSINESS_KEY = 'finance';
process.env.FINANCE_DB_PATH = TMP_DB;
process.env.FINANCE_ENCRYPTION_KEY = process.env.FINANCE_ENCRYPTION_KEY || crypto.randomBytes(32).toString('base64');
process.env.LEO_TRIAL_PROMO_UNTIL = '2000-01-01';
process.env.TIME_WRITING_SIMULATION_MS = '1';

const library = require('./services/financeLibrary');

// --- 1. Las fichas (sin dependencias) ---
const files = fs.readdirSync(library.DEFAULT_DIR).filter((f) => f.endsWith('.md') && f !== 'README.md');
const cards = library.loadCards();
assert.strictEqual(cards.length, files.length, 'toda ficha .md se puede leer (título y texto)');
assert.ok(cards.length >= 9);
for (const c of cards) {
    assert.ok(/^[a-z0-9-]+$/.test(c.id), `id en minúsculas y guiones: ${c.id}`);
    assert.ok(c.title && c.keywords.length >= 3 && c.body.length > 100, `ficha completa: ${c.id}`);
    assert.ok(!/\$\s?\d/.test(c.body), `sin montos con $: ${c.id}`);
    for (const kw of c.keywords) {
        assert.ok(!/^(saldo|meta|metas|gasto|gastos|resumen|menu|informe|ingreso)$/.test(kw), `"${kw}" taparía un comando de Leo: ${c.id}`);
    }
}
console.log(`OK: las ${cards.length} fichas se leen y no tapan comandos de Leo`);

// --- 2. Qué ficha responde (sin dependencias) ---
const idFor = (t) => { const r = library.parseCommand(t); return r && (r.card ? r.card.id : r.action); };
assert.strictEqual(idFor('aprender'), 'list');
assert.strictEqual(idFor('Biblioteca'), 'list');
assert.strictEqual(idFor('enséñame de deudas'), 'salir-de-deudas');
assert.strictEqual(idFor('enseñame sobre el interés compuesto'), 'interes-compuesto');
assert.strictEqual(idFor('¿Qué es un CDT?'), 'cdt');
assert.strictEqual(idFor('vale la pena un cdt'), 'cdt');
assert.strictEqual(idFor('explícame el cdt'), 'cdt');
assert.strictEqual(idFor('¿Cómo salgo de deudas?'), 'salir-de-deudas');
assert.strictEqual(idFor('como empiezo a ahorrar'), 'ahorrar-con-poco');
assert.strictEqual(idFor('como ahorro para un apartamento'), 'ahorrar-para-vivienda');
assert.strictEqual(idFor('que es un fondo de emergencia'), 'fondo-emergencia');
assert.strictEqual(idFor('que es la regla 50 30 20'), 'regla-50-30-20');
assert.strictEqual(idFor('enseñame de bitcoin'), 'not_found');
for (const t of ['cual es mi saldo', 'como voy con mi meta', 'explicame el resumen', 'cuentame un chiste', 'que es leo',
    'almuerzo 15 mil', 'ahorro 2 millones al mes', 'mi meta', 'resumen', '¿en qué se me va la plata?']) {
    assert.strictEqual(library.parseCommand(t), null, `no es de la biblioteca: ${t}`);
}
assert.ok(/📚 \*Qué es un CDT\*/.test(library.formatCard(library.getCard('cdt'))));
console.log('OK: cada pregunta encuentra su ficha, y lo que no es de la biblioteca sigue su camino');

// --- 3. Con la IA simulada y en el chat ---
const tools = require('./services/financeAiTools');
const decl = tools.TOOL_DECLARATIONS.find((d) => d.name === 'aprender');
assert.deepStrictEqual(decl.parameters.properties.tema.enum, library.topicIds(), 'la IA solo puede escoger fichas que existen');
const fin = { transactions: [] };
assert.deepStrictEqual(tools.toIntent([{ name: 'aprender', args: { tema: 'cdt' } }], 'quiero invertir en algo seguro', fin, {}).intent, 'learn');
assert.strictEqual(tools.toIntent([{ name: 'aprender', args: { tema: 'no-existe' } }], 'hola', fin, {}).intent, 'chat', 'una ficha inventada no se usa');
console.log('OK: la IA solo escoge la ficha; una ficha inventada cae a la charla');

const financeStore = require('./services/financeStore');
const financeFlow = require('./handlers/flows/finance.flow.js');
const financeAdmin = require('./services/financeAdmin');
const { todayInBogota } = require('./utils/financeDate');

const JID = '573000009774@telegram';
const sent = [];
const sock = { sendMessage: async (jid, payload) => { sent.push(typeof payload === 'string' ? payload : payload.text); }, getChatById: async () => null };
const ctx = { sessions: {}, mutedChats: new Set(), carts: {}, lastSent: {}, botEnabled: true, order: {}, geminiKey: null, geminiAvailable: false, productsCache: [] };
async function send(text) {
    sent.length = 0;
    ctx.sessions[JID] = ctx.sessions[JID] || {};
    await financeFlow.handle(sock, JID, text, ctx.sessions[JID], ctx);
    return sent.join('\n');
}

(async () => {
    try {
        const today = todayInBogota();
        financeStore.saveFinance(JID, { name: 'Prueba', balance: 100000, todaySpending: 0, transactions: [], loans: [], lastCheckinDate: today, firstTransactionDone: true });
        financeAdmin.registerUser(JID, 'Prueba');
        ctx.sessions[JID] = {};
        let r = await send('aprender');
        assert.ok(/Aprendé con Leo/.test(r) && /Qué es un CDT/.test(r), r);
        r = await send('¿Qué es un CDT?');
        assert.ok(/📚 \*Qué es un CDT\*/.test(r) && /Fogafín/.test(r) && /no es asesor financiero/.test(r), r);
        r = await send('enseñame de bitcoin');
        assert.ok(/Todavía no tengo una ficha sobre "bitcoin"/.test(r), r);
        console.log('OK: en el chat, sin IA, Leo manda la ficha entera con el aviso');

        console.log('\nTodos los tests pasaron.');
    } catch (e) {
        console.error('Test failed:', e.stack || e.message);
        process.exitCode = 1;
    } finally {
        try {
            const d = require('better-sqlite3')(path.join(__dirname, 'data', 'admin.db'));
            d.prepare('DELETE FROM admin_users WHERE jid = ?').run(JID);
            d.close();
        } catch (e) { /* nada */ }
        try { financeStore.closeDb(); } catch (e) { /* nada */ }
        for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(TMP_DB + s); } catch (e) { /* no existe */ } }
    }
})();
