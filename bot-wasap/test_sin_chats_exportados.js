'use strict';
/**
 * REGLA (Johan, 20 dic 2026): el repo es PÚBLICO (es la muestra de cómo se hacen los proyectos), así que ningún chat
 * exportado de WhatsApp de un cliente real puede quedar versionado. Origen: un chat exportado de un cliente de
 * Mundo Helados (nombre, dirección y teléfono) estuvo en bot-wasap/ desde agosto de 2026.
 *
 * Revisa TODOS los archivos que git sigue (no solo bot-wasap/):
 *   A) ningún nombre de archivo parece un chat exportado ("Chat de WhatsApp con ...", "WhatsApp Chat with ...", .vcf);
 *   B) ningún archivo de texto trae la cabecera que WhatsApp pone al exportar un chat.
 * Un chat de prueba se anonimiza a mano y se guarda como fixture (tests_sim/fixtures/), sin esa cabecera.
 * No usa IA ni red ni puertos.
 *
 * Uso: node test_sin_chats_exportados.js
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
let failures = 0;
let passed = 0;
function check(cond, msg) { if (cond) { passed++; console.log('✅', msg); } else { failures++; console.log('❌', msg); } }

const git = spawnSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' });
if (git.status !== 0) {
    // Sin git (p. ej. una copia suelta del código) no hay nada que revisar: no es un fallo del código.
    console.log('⚠️  git no disponible aquí; prueba omitida');
    process.exit(0);
}
const files = git.stdout.split('\0').filter(Boolean);
check(files.length > 0, `git sigue ${files.length} archivos`);

// A) Nombres de archivo
const NOMBRE_CHAT = /(^|\/)(Chat de WhatsApp con |WhatsApp Chat with |WhatsApp Chat - )|\.vcf$/i;
const nombres = files.filter((f) => NOMBRE_CHAT.test(f));
check(nombres.length === 0, `A) ningún archivo con nombre de chat exportado${nombres.length ? ': ' + nombres.join(', ') : ''}`);

// B) Contenido: la cabecera que WhatsApp escribe al exportar (en español y en inglés). Solo se lee el comienzo de
// cada archivo de texto, que es donde va.
const CABECERA = [
    /^\d{1,2}\/\d{1,2}\/\d{2,4},? [^-\n]{3,20} - Los mensajes y las llamadas están cifrados de extremo a extremo/m,
    /^\[?\d{1,2}\/\d{1,2}\/\d{2,4},? [^-\]\n]{3,20}\]? ?-? ?Messages and calls are end-to-end encrypted/m
];
const TEXTO = /\.(txt|md|json|csv|log|js|py)$/i;
const conCabecera = [];
for (const f of files) {
    if (!TEXTO.test(f) || f.endsWith(path.basename(__filename))) continue;
    let head = '';
    try {
        const fd = fs.openSync(path.join(ROOT, f), 'r');
        const buf = Buffer.alloc(4096);
        const n = fs.readSync(fd, buf, 0, buf.length, 0);
        fs.closeSync(fd);
        head = buf.slice(0, n).toString('utf8');
    } catch (e) { continue; } // borrado en el árbol de trabajo pero aún en el índice
    if (CABECERA.some((re) => re.test(head))) conCabecera.push(f);
}
check(conCabecera.length === 0, `B) ningún archivo trae la cabecera de un chat exportado${conCabecera.length ? ': ' + conCabecera.join(', ') : ''}`);

// C) La regla de .gitignore sigue puesta (si alguien la borra, el próximo chat volvería a subirse).
const ignore = spawnSync('git', ['check-ignore', '--no-index', '-q', 'bot-wasap/Chat de WhatsApp con Prueba.txt'], { cwd: ROOT });
check(ignore.status === 0, 'C) .gitignore ignora "Chat de WhatsApp con *.txt"');

console.log(`\n${passed} OK, ${failures} fallos`);
process.exit(failures ? 1 : 0);
