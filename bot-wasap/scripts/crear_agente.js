'use strict';

/**
 * Crear un AGENTE DE CITAS con un solo mensaje del dueño (Lion IA, 26 dic 2026).
 *
 *   node scripts/crear_agente.js --clave barberia-juan --archivo mensaje.txt
 *   node scripts/crear_agente.js --clave barberia-juan --texto "Soy Juan, tengo una barbería en Kennedy..."
 *       Muestra la ficha que armaría (vista previa). No guarda nada.
 *
 *   ... --guardar         guarda config/fichas/<clave>.json y config/businesses/<clave>.json
 *   ... --reemplazar      con --guardar, pisa un negocio que ya existe con esa clave
 *
 * Usa la IA de verdad (Gemini, una sola llamada por negocio): lo corre Johan, no las pruebas.
 * Prueba con IA simulada: node test_creador_agente.js
 *
 * En fácil: el dueño cuenta su negocio como se lo contaría a un amigo y Lion arma solo su agente de citas.
 * Detalle y términos: docs/CREADOR_DE_AGENTES.md.
 */

const fs = require('fs');
const creador = require('../v2/creadorAgente');

function args(argv) {
    const out = { guardar: false, reemplazar: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--guardar') out.guardar = true;
        else if (a === '--reemplazar') out.reemplazar = true;
        else if (a === '--clave') out.clave = argv[++i];
        else if (a === '--texto') out.texto = argv[++i];
        else if (a === '--archivo') out.archivo = argv[++i];
    }
    return out;
}

function printList(title, items) {
    if (!items || !items.length) return;
    console.log(`\n${title}`);
    for (const it of items) console.log(`  - ${it}`);
}

async function main() {
    const opt = args(process.argv.slice(2));
    if (!opt.clave || (!opt.texto && !opt.archivo)) {
        console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(3, 12).map((l) => l.replace(/^ \* ?/, '')).join('\n'));
        process.exitCode = 64;
        return;
    }
    try { require('../config/env.loader'); } catch (_) { /* sin .env: la IA avisará que falta la clave */ }
    const texto = opt.texto || fs.readFileSync(opt.archivo, 'utf8');

    const res = await creador.crearDesdeMensaje({ texto, clave: opt.clave });
    printList('Avisos de la revisión:', res.avisos);
    if (!res.ok) {
        console.log(`\n❌ ${res.error}`);
        printList('Lo que falta preguntarle al negocio:', res.faltan);
        process.exitCode = 1;
        return;
    }
    console.log(`\n✅ Ficha de "${res.ficha.negocio}" (${res.ficha.productos.length} servicios):\n`);
    console.log(JSON.stringify(res.ficha, null, 2));
    printList('Lo que falta preguntarle al negocio:', res.faltan);

    if (!opt.guardar) {
        console.log('\nVista previa: no se guardó nada. Para guardarla, agrega --guardar.');
        return;
    }
    const saved = creador.guardar({ clave: opt.clave, ficha: res.ficha, negocio: res.negocio, reemplazar: opt.reemplazar });
    if (!saved.ok) {
        console.log(`\n❌ ${saved.error}`);
        process.exitCode = 1;
        return;
    }
    printList('Guardado:', saved.archivos);
    console.log(`\nSiguiente paso: crear .env.${opt.clave} en el servidor (BUSINESS_KEY=${opt.clave}, CITAS_AI_AGENT=1), sus números en`);
    console.log(`config/businesses/${opt.clave}.private.json y prenderlo en su contenedor (deploy/oracle/bot_evolution.sh).`);
}

main().catch((e) => { console.error(`❌ ${e.message}`); process.exitCode = 1; });
