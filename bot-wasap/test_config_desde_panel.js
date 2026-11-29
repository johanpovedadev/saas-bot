'use strict';
/**
 * Configuración del negocio editable desde Lion Platform (29 nov 2026). Sin IA ni WhatsApp: HTTP real contra
 * lion-status-server.js y los stores en archivos temporales.
 * Revisa: candado del token, lectura de la configuración actual, números de aviso que mandan sobre el config (y que el
 * bot los reconoce como administradores), datos y reglas que llegan a la ficha de la IA, prender/apagar la IA, catálogo
 * "web" editable y catálogo del Sheet protegido, y que lo inválido no se guarda.
 * Uso: node test_config_desde_panel.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'config-panel-'));
process.env.SETTINGS_STORE_PATH = path.join(TMP, 'business_settings.json');
process.env.HOURS_STORE_PATH = path.join(TMP, 'business_hours.json');
process.env.BUSINESS_KEY = 'demo-recepcionista';
process.env.LION_STATUS_TOKEN = '__token_config_panel__';
delete process.env.RECEPCIONISTA_AI_AGENT;

const TEST_PORT = 8197;
const { startStatusServer } = require('./lion-status-server');
const settingsStore = require('./services/settingsStore');
const notificationService = require('./services/notificationService');
const adminHandler = require('./handlers/modules/admin.handler');
const agentRegistry = require('./handlers/agent/agentRegistry');
const card = require('./v2/businessCard');

let failures = 0;
function check(ok, label) { console.log(`${ok ? '✅' : '❌'} ${label}`); if (!ok) failures++; }

function request(method, urlPath, { token, body } = {}) {
    return new Promise((resolve, reject) => {
        const payload = body ? JSON.stringify(body) : null;
        const req = http.request({
            hostname: '127.0.0.1', port: TEST_PORT, path: urlPath, method,
            headers: {
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
                'X-Lion-User': 'dueno@ejemplo.com',
                ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {})
            }
        }, (res) => {
            let raw = '';
            res.on('data', (c) => { raw += c; });
            res.on('end', () => { let b = null; try { b = JSON.parse(raw); } catch (_) {} resolve({ status: res.statusCode, body: b }); });
        });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
}

(async () => {
    let server;
    const token = process.env.LION_STATUS_TOKEN;
    try {
        server = startStatusServer({ botName: 'Demo', businessSlug: 'demo-recepcionista', port: TEST_PORT });
        await new Promise((r) => setTimeout(r, 150));

        // 1. Candado y lectura.
        let res = await request('GET', '/settings/business');
        check(res.status === 401, '1) sin token: 401 (nadie lee la configuración sin permiso)');
        res = await request('GET', '/settings/business', { token });
        const s0 = res.body && res.body.settings;
        check(res.status === 200 && s0.numbers.orders.includes('573138777115'), '1) muestra los números de aviso del config de siempre');
        check(s0.numbersFromPanel === false && s0.ai.enabled === false && s0.ai.fromPanel === false, '1) nada tocado desde el panel: IA como diga el .env (apagada)');
        check(s0.catalog.source === 'web' && s0.catalog.editable === true && s0.catalog.products.length > 0, '1) negocio con ficha: catálogo "web", editable, con sus productos');

        // 2. Números de aviso.
        res = await request('POST', '/settings/business', { token, body: { numbers: { orders: ['abc'] } } });
        check(res.status === 400 && res.body.error === 'invalid_phone', '2) un número inválido no se guarda');
        check(settingsStore.get('demo-recepcionista') === null, '2) ...y no queda nada a medias');
        res = await request('POST', '/settings/business', { token, body: { numbers: { orders: ['313 693 9663'], business: ['+57 300 111 2233'] } } });
        check(res.status === 200, '2) números válidos se guardan');
        check(notificationService.getOrdersAdminJids().join() === '573136939663@c.us', '2) los pedidos ahora le llegan al número del panel (celular sin 57: se le pone)');
        check(notificationService.getBusinessAdminJids().join() === '573001112233@c.us', '2) los avisos del negocio también');
        check(notificationService.getSafetyNetAdminJids().join() === '573001112233@c.us', '2) red de seguridad sin número propio: va a la dueña (business)');
        check(adminHandler.isAdmin('573136939663@c.us') === true, '2) el bot reconoce al número nuevo como administrador (no lo atiende como cliente)');
        check(settingsStore.get('demo-recepcionista').updatedBy === 'dueno@ejemplo.com', '2) queda anotado quién hizo el cambio');
        res = await request('POST', '/settings/business', { token, body: { numbers: { orders: ['1', '2', '3', '4', '5', '6'] } } });
        check(res.status === 400, '2) más de 5 números por aviso: no se guarda');

        // 3. Datos del negocio y reglas: llegan a la ficha que lee la IA.
        res = await request('POST', '/settings/business', { token, body: { business: { nombre: 'Panadería La Espiga Norte', pagos: ['Nequi', 'Efectivo'], domicilio_costo: '6000', reglas: ['Nunca decir el tiempo de entrega'] } } });
        check(res.status === 200 && res.body.settings.business.nombre === 'Panadería La Espiga Norte', '3) los datos del negocio se guardan y se devuelven');
        const c = card.load('demo-recepcionista');
        const text = card.describe(c);
        check(/NEGOCIO: Panadería La Espiga Norte/.test(text) && /PAGOS: Nequi, Efectivo/.test(text) && /costo: \$6\.000/.test(text), '3) la IA ve el nombre, los pagos y el domicilio nuevos');
        check(/REGLAS DEL NEGOCIO[\s\S]*Nunca decir el tiempo de entrega/.test(text), '3) y las reglas del dueño, como reglas que debe cumplir');
        check(settingsStore.get('demo-recepcionista').numbers.orders[0] === '573136939663', '3) guardar los datos no borra los números (cada sección aparte)');
        res = await request('POST', '/settings/business', { token, body: { business: { domicilio_costo: -5 } } });
        check(res.status === 400 && res.body.error === 'invalid_domicilio_costo', '3) un costo de domicilio negativo no se guarda');

        // 4. Prender / apagar la IA.
        res = await request('POST', '/settings/business', { token, body: { ai: { enabled: 'si' } } });
        check(res.status === 400, '4) el interruptor solo acepta prendido/apagado');
        res = await request('POST', '/settings/business', { token, body: { ai: { enabled: true } } });
        check(res.body.settings.ai.enabled === true && agentRegistry.active() === require('./v2/recepcionista.agent'), '4) prender la IA desde el panel enciende la Recepcionista sin tocar el .env');
        process.env.RECEPCIONISTA_AI_AGENT = '1';
        res = await request('POST', '/settings/business', { token, body: { ai: { enabled: false } } });
        check(agentRegistry.active() === null && res.body.settings.ai.enabled === false, '4) apagarla en el panel manda aunque el .env la tenga prendida');
        delete process.env.RECEPCIONISTA_AI_AGENT;

        // 5. Catálogo web.
        res = await request('POST', '/settings/catalog', { token, body: { products: [{ nombre: 'Pan rollo', precio: 'mil' }] } });
        check(res.status === 400 && res.body.error === 'invalid_price', '5) un precio que no es número no se guarda');
        res = await request('POST', '/settings/catalog', { token, body: { products: [{ nombre: 'Pan rollo', precio: 1200, categoria: 'Panes' }, { nombre: 'Torta', precio: 50000, disponible: false }] } });
        check(res.status === 200 && res.body.settings.catalog.products.length === 2, '5) el catálogo nuevo se guarda');
        const lines = card.productLines(card.load('demo-recepcionista')).join('\n');
        check(/Pan rollo \| \$1\.200/.test(lines) && /Torta \| \$50\.000 \| AGOTADO/.test(lines) && !/Croissant/.test(lines), '5) la IA vende con los precios del panel (y sabe qué está agotado)');

        // 6. Un negocio nuevo sin archivo de ficha: se arma solo con lo del panel.
        settingsStore.update('negocio-nuevo', { business: { nombre: 'Barbería Lion' }, products: [{ nombre: 'Corte', precio: 25000 }] });
        const nuevo = card.load('negocio-nuevo', path.join(TMP, 'no-existe.json'));
        check(nuevo && nuevo.negocio === 'Barbería Lion' && nuevo.productos[0].precio === 25000, '6) negocio nuevo: la ficha sale toda del panel, sin archivo');

        // 7. Mundo Helados: el catálogo sigue en el Sheet.
        check(card.catalogSource('heladeria') === 'sheet' && card.catalogSource('pescaderia') === 'sheet', '7) heladería y restaurante: catálogo del Sheet');
        server.close();
        server = startStatusServer({ botName: 'Mundo Helados', businessSlug: 'heladeria', port: TEST_PORT });
        await new Promise((r) => setTimeout(r, 150));
        res = await request('POST', '/settings/catalog', { token, body: { products: [{ nombre: 'x', precio: 1 }] } });
        check(res.status === 409 && res.body.error === 'catalog_from_sheet', '7) desde el panel no se pisa el catálogo del Sheet');
        res = await request('GET', '/settings/business', { token });
        check(res.body.settings.catalog.editable === false, '7) el panel lo muestra como "se cambia en el Sheet"');
    } catch (e) {
        failures++;
        console.error('Error en la prueba:', e.stack || e.message);
    } finally {
        try { server && server.close(); } catch (_) {}
        fs.rmSync(TMP, { recursive: true, force: true });
        console.log(failures ? `\n❌ ${failures} prueba(s) fallaron` : '\n✅ Configuración desde el panel: todo bien');
        setTimeout(() => process.exit(failures ? 1 : 0), 100);
    }
})();
