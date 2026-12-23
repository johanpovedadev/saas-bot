'use strict';
/**
 * Hora al azar cada día (services/randomDailyTime.js). Johan, 5 dic 2026: "todo es aleatorio... todos los días
 * cambiar". La confirmación de la noche sale entre 7:00 y 7:30 p. m., el informe entre 8:00 y 8:30 p. m. y la
 * pregunta del sábado entre 8:00 y 10:00 a. m., una sola vez al día y a una hora distinta cada día. Reloj falso.
 * Uso: node test_horas_al_azar.js
 */
const D = require('./services/randomDailyTime');
let passed = 0;
let failed = 0;
function check(c, l) { if (c) { passed++; console.log(`  ✅ ${l}`); } else { failed++; console.log(`  ❌ ${l}`); } }

function firstDue(ctx, key, day, from, to, opts) {
    for (let m = 0; m < 24 * 60; m++) {
        const now = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, m, 0);
        if (D.isDue(ctx, key, now, from, to, opts)) return now;
    }
    return null;
}

console.log('\n🎲 Horas al azar\n');
const ctx = {};
const horas = [];
let veces = 0;
for (let i = 0; i < 20; i++) {
    const day = new Date(2026, 11, 7 + i);
    const t = firstDue(ctx, 'confirmacion', day, '19:00', '19:30');
    if (t) horas.push(t.getHours() * 60 + t.getMinutes());
    for (let m = 0; m < 24 * 60; m++) if (D.isDue(ctx, 'confirmacion', new Date(2026, 11, 7 + i, 0, m), '19:00', '19:30')) veces++;
}
check(horas.length === 20 && horas.every((h) => h >= 19 * 60 && h <= 19 * 60 + 31), 'la confirmación sale todos los días entre 7:00 y 7:30 p. m.');
check(new Set(horas).size >= 10, `cambia de un día a otro (${[...new Set(horas)].slice(0, 6).map((h) => `${Math.floor(h / 60)}:${String(h % 60).padStart(2, '0')}`).join(', ')}…)`);
check(veces === 0, 'una sola vez al día');

const ctx2 = {};
const r = firstDue(ctx2, 'informe', new Date(2026, 11, 7), '20:00', '20:30');
check(r && r.getHours() === 20 && r.getMinutes() <= 30, `el informe sale entre 8:00 y 8:30 p. m. (${r && r.toTimeString().slice(0, 5)})`);

const ctx3 = {};
check(firstDue(ctx3, 'sabado', new Date(2026, 11, 7), '08:00', '10:00', { days: [6] }) === null, 'la pregunta del sábado no sale un lunes');
const sab = firstDue(ctx3, 'sabado', new Date(2026, 11, 12), '08:00', '10:00', { days: [6] });
// La hora sorteada lleva segundos (p. ej. 9:59:30) y aquí se revisa minuto a minuto, así que la primera vez que toca puede
// ser justo 10:00 (como el 7:31 de la confirmación arriba). Antes se exigía < 10 y fallaba ~2 de cada 100 corridas (CI, 20 dic 2026).
const sabMin = sab ? sab.getHours() * 60 + sab.getMinutes() : -1;
check(sab && sabMin >= 8 * 60 && sabMin <= 10 * 60, `el sábado sale entre 8 y 10 a. m. (${sab && sab.toTimeString().slice(0, 5)})`);

const ctx4 = {};
const tarde = new Date(2026, 11, 7, 23, 50);
check(!D.isDue(ctx4, 'confirmacion', tarde, '19:00', '19:30'), 'si el bot arranca muy tarde (11:50 p. m.) no manda la confirmación a deshoras');
const reinicio = {};
D.todaysTime(reinicio, 'confirmacion', new Date(2026, 11, 7, 12), 19 * 60, 19 * 60 + 30, () => 0.5);
check(D.isDue(reinicio, 'confirmacion', new Date(2026, 11, 7, 20, 0), '19:00', '19:30'), 'si el bot se reinició a las 7:15 y vuelve a las 8:00, igual la manda (margen de 1 hora)');

console.log(`\n${passed} pasaron, ${failed} fallaron`);
process.exit(failed ? 1 : 0);
