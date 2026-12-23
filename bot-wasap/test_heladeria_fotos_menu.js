'use strict';
/**
 * Mundo Helados (Johan, 3 dic 2026): "cuando pidan cualquier cosa del menú o cuando pidan un pedido, les envía las dos
 * fotos del menú". Se mandan una vez por conversación (cada 6 h) cuando el turno toca el menú o un pedido.
 * Correr: node test_heladeria_fotos_menu.js (sin IA, sin red).
 */
process.env.BUSINESS_KEY = 'heladeria';
process.env.NODE_ENV = 'test';
const flow = require('./handlers/flows/heladeria.flow');
const agent = require('./handlers/flows/heladeria.agent');
let sent = 0;
flow._internal.sendMenuImages = async () => { sent += 2; };
const send = agent._internal.sendMenuPhotosIfNeeded;
let ok = 0; let bad = 0;
const check = (c, m) => { if (c) { ok++; console.log(`  ✅ ${m}`); } else { bad++; console.log(`  ❌ ${m}`); } };
(async () => {
    const us = {};
    await send({ userSession: us, callNames: ['agregar_producto'] });
    check(sent === 2 && us._menuImagesAt, 'pide un producto: manda las 2 fotos del menú');
    await send({ userSession: us, callNames: ['agregar_producto'] });
    check(sent === 2, 'en la misma conversación no las repite');
    us._menuImagesAt = Date.now() - 7 * 3600e3;
    await send({ userSession: us, callNames: ['informar_precios'] });
    check(sent === 4, 'después de 6 horas, al preguntar precios, las vuelve a mandar');
    const us2 = {};
    await send({ userSession: us2, callNames: ['fijar_direccion'] });
    check(sent === 4, 'dar la dirección (checkout) no manda fotos');
    await send({ userSession: us2, callNames: ['productos_con_sabor'], menuImagesSent: true });
    check(sent === 4, 'si ya salieron en este turno (mostrar_menu o bienvenida), no se duplican');
    console.log(`\nResultado: ${ok} pasaron, ${bad} fallaron`);
    process.exit(bad ? 1 : 0);
})();
