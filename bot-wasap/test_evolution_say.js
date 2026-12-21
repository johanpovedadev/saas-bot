'use strict';
/**
 * say() de siempre sobre Evolution (20 dic 2026): el mismo camino que usan todos los flujos para contestar.
 *  - El texto sale por /message/sendText al número (sin @c.us) y queda en el CRM de Lion Platform con su id.
 *  - Con botones: Evolution no los muestra, así que van como opciones numeradas en el texto (igual que WhatsApp Web).
 *  - Se muestra "escribiendo…" antes de contestar.
 * Sin red y sin IA: el cliente de Evolution es falso. Uso: node test_evolution_say.js
 */
const assert = require('assert');

process.env.NODE_ENV = 'test';
process.env.BUSINESS_KEY = 'finance'; // igual que test_telegram_botones.js: say() no depende del negocio
process.env.TIME_WRITING_SIMULATION_MS = '1';

const { EvolutionAdapter } = require('./services/evolutionAdapter');
const { say } = require('./services/bot_core');

const quiet = { info() {}, warn() {}, error() {}, debug() {} };

(async () => {
    try {
        const calls = [];
        const client = {
            instance: 'prueba01',
            async isConnected() { return true; },
            async ownerJid() { return '573001112233@s.whatsapp.net'; },
            async sendText(number, text) { calls.push({ kind: 'text', number, text }); return { key: { id: `OUT${calls.length}` } }; },
            async sendPresence(number) { calls.push({ kind: 'presence', number }); return {}; }
        };
        const adapter = new EvolutionAdapter({ client, logger: quiet, cfg: { instance: 'prueba01' } });
        await adapter.initialize();
        const ctx = {};
        const JID = '573000009791@c.us';

        await say(adapter, JID, 'Hola, ¿en qué te ayudo?', ctx);
        const texts = calls.filter((c) => c.kind === 'text');
        assert.strictEqual(texts.length, 1, 'un solo mensaje');
        assert.strictEqual(texts[0].number, '573000009791', 'al número sin @c.us');
        assert.strictEqual(texts[0].text, 'Hola, ¿en qué te ayudo?');
        await new Promise((r) => setImmediate(r));
        assert.ok(calls.some((c) => c.kind === 'presence' && c.number === '573000009791'), '"escribiendo…" antes de contestar');
        assert.strictEqual(ctx.lastSent[JID], 'Hola, ¿en qué te ayudo?', 'queda como último mensaje enviado');

        await say(adapter, JID, '¿Qué prefieres?', ctx, { buttons: [[{ text: 'Agendar', data: 'agendar' }, { text: 'Precios', data: 'precios' }]] });
        const withButtons = calls.filter((c) => c.kind === 'text')[1].text;
        assert.ok(/Agendar/.test(withButtons) && /Precios/.test(withButtons) && /1/.test(withButtons), `botones como opciones numeradas: ${withButtons}`);

        console.log('✅ test_evolution_say: say() funciona igual sobre Evolution');
        process.exit(0);
    } catch (e) {
        console.error('❌ test_evolution_say falló:', e && e.stack ? e.stack : e);
        process.exit(1);
    }
})();
