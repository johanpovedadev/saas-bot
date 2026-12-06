'use strict';
/**
 * Costo de la IA (dic 2026): geminiGuard suma los tokens de cada respuesta y su costo estimado, y al cambiar de día lo
 * guarda en el historial que lee el parte diario de Jarvis. Sin IA real: solo se llama noteUsage con números de ejemplo.
 * Uso: node test_costo_ia.js
 */
process.env.BUSINESS_KEY = 'prueba_costo';
const g = require('./services/geminiGuard');

let passed = 0;
let failed = 0;
function check(cond, label) { if (cond) { passed++; console.log(`  ✅ ${label}`); } else { failed++; console.log(`  ❌ ${label}`); } }

console.log('\n💲 Costo de la IA\n');
check(g.priceFor('models/gemini-3.1-flash-lite').in === 0.25 && g.priceFor('models/gemini-3.1-flash-lite').out === 1.5, 'Flash-Lite: US$0,25 entrada / US$1,50 salida por millón');
check(g.priceFor('models/gemini-flash-latest').out === 3.75, '"latest" se cobra al precio alto (no sabemos a cuál apunta)');
check(g.priceFor('modelo-raro').out === 3.75, 'modelo desconocido: precio alto, para no quedarse corto');
g._reset();
g.noteUsage('models/gemini-3.1-flash-lite', { promptTokenCount: 1000000, candidatesTokenCount: 100000, thoughtsTokenCount: 100000 });
const s = g.status();
check(Math.abs((s.costUsd || 0) - 0.55) < 1e-9, '1M de entrada + 200k de salida (con "pensamiento") = US$0,55');
check(s.tokensIn === 1000000 && s.tokensOut === 200000, 'cuenta tokens de entrada y salida (incluye los de pensar)');
g.noteUsage('x', null);
check(Math.abs((g.status().costUsd || 0) - 0.55) < 1e-9, 'una respuesta sin datos de uso no suma ni rompe');

console.log(`\n${passed} pasaron, ${failed} fallaron`);
process.exit(failed ? 1 : 0);
