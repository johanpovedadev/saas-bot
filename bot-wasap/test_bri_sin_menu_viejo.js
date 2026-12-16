'use strict';
// Con el agente de IA encendido, el flujo viejo de Bri no muestra su menú ni guarda frases como nombre (16 dic 2026).
const fs = require('fs'); const os = require('os'); const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'menuviejo-'));
process.env.BUSINESS_KEY = 'pilates_clientas';
process.env.PILATES_AI_AGENT = '1';
process.env.SETTINGS_STORE_PATH = path.join(dir, 'settings.json');
process.env.USER_STORE_DB_PATH = path.join(dir, 'users.db');
let passed = 0, failed = 0;
const check = (ok, name) => { if (ok) { passed++; console.log(`  ✅ ${name}`); } else { failed++; console.log(`  ❌ ${name}`); } };

let agentCalls = 0, agentAnswer = true;
const agentPath = require.resolve('./handlers/flows/pilates.agent');
require.cache[agentPath] = { id: agentPath, filename: agentPath, loaded: true, exports: { processMessage: async () => { agentCalls++; return agentAnswer; } } };

(async () => {
    const PHASE = require('./utils/phases');
    const flow = require('./handlers/flows/pilates_clientas.flow');
    const sent = [];
    const sock = { sendMessage: async (to, m) => { sent.push(typeof m === 'string' ? m : m && m.text); return {}; } };
    const jid = '61415229358@c.us';
    const ctx = { sessions: {}, lastSent: {} };
    const session = (ctx.sessions[jid] = { phase: PHASE.PILC_ASK_NAME });
    const txt = 'Me cambiaron el turnooop. No puedo en la tarde. Podemos hacer jueves en la tarde?';

    await flow.handle(sock, jid, txt, session, ctx);
    check(agentCalls === 1, 'el mensaje lo atiende el agente de IA');
    check(!sent.some(s => /Qué necesit/.test(s || '')), 'no sale el menú viejo');
    const userStore = require('./services/userStore');
    const u = userStore.getUser(jid);
    check(!u || !/turno/.test(u.name || ''), 'su frase NO se guarda como nombre');

    agentAnswer = false; sent.length = 0;
    session.phase = PHASE.PILC_ASK_NAME;
    await flow.handle(sock, jid, txt, session, ctx);
    check(sent.length === 0, 'si el agente no lo toma, el bot se queda callado (no menú viejo)');

    const src = fs.readFileSync(require.resolve('./handlers/flows/pilates_clientas.flow.js'), 'utf8');
    check(!/necesitás/.test(src), 'sin voseo ("necesitas", no "necesitás")');
    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.log('ERROR', e.stack); process.exit(1); });
