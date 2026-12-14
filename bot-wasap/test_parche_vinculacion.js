'use strict';
// Prueba del parche de vinculación con código (14 dic 2026). Sin red ni WhatsApp: página y librería simuladas.
const { applyPairingPatch } = require('./utils/wwebjsPairingPatch');
let passed = 0, failed = 0;
const check = (ok, name) => { if (ok) { passed++; console.log(`  ✅ ${name}`); } else { failed++; console.log(`  ❌ ${name}`); } };

function fakeClient(windowObj) {
    class FakeClient { requestPairingCode() { throw new Error('vieja'); } emit(ev, code) { this.emitted.push([ev, code]); } }
    const deps = {
        puppeteerUtil: { exposeFunctionIfAbsent: async (_page, name, fn) => { windowObj[name] = fn; } },
        constants: { Events: { CODE_RECEIVED: 'code' } }
    };
    check(applyPairingPatch(FakeClient, deps) === true, 'se aplica el parche');
    const c = new FakeClient();
    c.emitted = [];
    c.pupPage = { evaluate: async (fn, ...args) => { global.window = windowObj; try { return await fn(...args); } finally { clearInterval(windowObj.codeInterval); } } };
    return c;
}
function fakeApi(code, calls) {
    return {
        setPairingType: (t) => calls.push(t),
        initializeAltDeviceLinking: async () => calls.push('init'),
        startAltLinkingFlow: async (phone, notif) => { calls.push(`${phone}/${notif}`); return code; }
    };
}

(async () => {
    console.log('WhatsApp Web nuevo (window.require)');
    const calls = [];
    const w = { require: (m) => { if (m === 'WAWebAltDeviceLinkingApi') return fakeApi('NUEVO123', calls); throw new Error('no ' + m); } };
    const c = fakeClient(w);
    const code = await c.requestPairingCode('573028465015', true, 180000);
    check(code === 'NUEVO123', 'devuelve el código de la pieza nueva');
    check(c.emitted.length === 1 && c.emitted[0][0] === 'code' && c.emitted[0][1] === 'NUEVO123', 'emite el evento code (lo recibe el vigilante)');
    check(calls.join(',') === 'ALT_DEVICE_LINKING,init,573028465015/true', 'pide el código para el número correcto');

    console.log('WhatsApp Web viejo (AuthStore)');
    const calls2 = [];
    const w2 = { AuthStore: { PairingCodeLinkUtils: fakeApi('VIEJO456', calls2) } };
    const c2 = fakeClient(w2);
    check(await c2.requestPairingCode('573028465015') === 'VIEJO456', 'si no está la pieza nueva, usa la vieja');

    console.log('Sin ninguna pieza');
    const c3 = fakeClient({ require: () => { throw new Error('x'); } });
    let err = null;
    try { await c3.requestPairingCode('573028465015', true, 180000); } catch (e) { err = e; }
    check(err && /no tiene la función de vincular/.test(err.message), 'error claro en español (no la "t" muda)');

    console.log('index.js');
    const src = require('fs').readFileSync(require.resolve('./index.js'), 'utf8');
    check(/applyPairingPatch\(Client\)/.test(src), 'index.js aplica el parche al arrancar');
    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})();
