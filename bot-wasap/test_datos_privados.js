'use strict';
/**
 * Datos privados fuera del repo público (Johan, 23 dic 2026: "sí, arreglarlo").
 *
 * En fácil: el repo saas-bot es público y traía celulares reales de dueñas y clientes. Ahora los números viven en
 * config/businesses/<negocio>.private.json, solo en el servidor. Esta prueba revisa tres cosas:
 *   1. el bot mezcla bien el archivo privado sobre el público (y si el privado está dañado, sigue sin caerse);
 *   2. el .private.json nunca se sube (está en .gitignore);
 *   3. ningún archivo del repo trae un celular con apariencia real (los de prueba son inventados: 300 000 0…).
 * Técnico: overlay de configuración + escaneo de PII sobre `git ls-files`. Nunca muestra un número completo.
 *
 * Uso: node test_datos_privados.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { leerConfigNegocio, rutaPrivada } = require('./config/datosPrivados');

let fallos = 0;
function check(cond, msg) {
    if (cond) console.log('✅', msg);
    else { fallos++; console.log('❌', msg); }
}

const RAIZ = path.join(__dirname, '..');
const PERMITIDOS = new Set(['3138777115']); // 313 de Johan: su línea pública de ventas
const RX = /(?<!\d)(?:\+?57[ -]?)?(3[01235]\d)[ -]?(\d{3})[ -]?(\d{4})(?!\d)/g;
const EXT = /\.(js|json|md|ts|tsx|py|txt|ya?ml|sh|html|csv)$/;

/** Un número "parece real" si tiene 5 o más dígitos distintos después del 3xx y no es de los inventados (300 000 0…, 300 099…, 1234567). */
function pareceReal(d) {
    if (PERMITIDOS.has(d)) return false;
    return !(d.startsWith('30000') || d.startsWith('300099') || d.includes('1234567') || d.includes('7654321') || new Set(d.slice(3)).size < 5);
}

const previo = process.env.LION_DATOS_PRIVADOS_DIR;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'datos-privados-'));
try {
    // ---- 1. La mezcla ----
    const publico = path.join(tmp, 'tienda.json');
    fs.writeFileSync(publico, JSON.stringify({ business_name: 'Tienda', business_admin_jids: [], city: 'Bogota' }));
    delete process.env.LION_DATOS_PRIVADOS_DIR;
    check(rutaPrivada(publico) === path.join(tmp, 'tienda.private.json'), 'el privado va al lado del público: <negocio>.private.json');
    check(leerConfigNegocio(publico).business_admin_jids.length === 0, 'sin archivo privado: queda la config pública tal cual');

    fs.writeFileSync(path.join(tmp, 'tienda.private.json'), JSON.stringify({ business_admin_jids: ['573000009999@c.us'] }));
    const mezclada = leerConfigNegocio(publico);
    check(mezclada.business_admin_jids[0] === '573000009999@c.us', 'con archivo privado: el número de la dueña sale de ahí');
    check(mezclada.city === 'Bogota' && mezclada.business_name === 'Tienda', 'lo que no está en el privado se conserva del público');

    fs.writeFileSync(path.join(tmp, 'tienda.private.json'), '{ esto no es json');
    const avisos = [];
    const rota = leerConfigNegocio(publico, { log: (m) => avisos.push(m) });
    check(rota.business_name === 'Tienda' && avisos.length === 1, 'privado dañado: avisa una vez y sigue con lo público, sin caerse');

    fs.writeFileSync(path.join(tmp, 'tienda.private.json'), '["no", "es", "objeto"]');
    check(leerConfigNegocio(publico, { log: () => {} }).business_admin_jids.length === 0, 'privado que no es un objeto: se ignora');

    const otraCarpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'datos-privados-dir-'));
    process.env.LION_DATOS_PRIVADOS_DIR = otraCarpeta;
    check(rutaPrivada(publico) === path.join(otraCarpeta, 'tienda.private.json'),
        'LION_DATOS_PRIVADOS_DIR (las pruebas) apunta a otra carpeta: nunca se tocan los .private.json reales');

    // ---- 2. Nunca se sube ----
    const gitignore = fs.readFileSync(path.join(RAIZ, '.gitignore'), 'utf8');
    check(/^\*\*\/\*\.private\.json$/m.test(gitignore), '.gitignore deja por fuera todo *.private.json');

    // ---- 3. Ningún celular real en el repo ----
    let archivos = null;
    try { archivos = execFileSync('git', ['ls-files'], { cwd: RAIZ, encoding: 'utf8' }).split('\n').filter(Boolean); } catch { /* sin git */ }
    if (!archivos) {
        console.log('⏭️ sin git: no reviso los archivos del repo');
    } else {
        const FIXTURES = 'bot-wasap/test_fixtures/datos_privados/'; // números inventados: el escaneo de abajo también los revisa
        check(!archivos.some((f) => f.endsWith('.private.json') && !f.startsWith(FIXTURES)), 'ningún .private.json real está en git');
        check(archivos.some((f) => f.startsWith(FIXTURES)), 'los .private.json de prueba sí están en git (sin ellos falla la CI)');
        const hallados = [];
        for (const f of archivos) {
            const ruta = path.join(RAIZ, f);
            if (!EXT.test(f) || f.includes('node_modules') || !fs.existsSync(ruta)) continue;
            for (const m of fs.readFileSync(ruta, 'utf8').matchAll(RX)) {
                const d = m[1] + m[2] + m[3];
                if (pareceReal(d)) hallados.push(`${f}: ${d.slice(0, 3)}****${d.slice(-3)}`);
            }
        }
        check(hallados.length === 0, hallados.length === 0
            ? 'ningún archivo del repo trae un celular real'
            : `celulares con apariencia real (cámbialos por inventados 300 000 0…):\n   ${hallados.join('\n   ')}`);
    }
    check(!pareceReal('3000001174') && !pareceReal('3001234567') && pareceReal(['315', '742', '9816'].join('')),
        'pareceReal distingue los inventados de los de verdad');
} finally {
    if (previo === undefined) delete process.env.LION_DATOS_PRIVADOS_DIR; else process.env.LION_DATOS_PRIVADOS_DIR = previo;
    fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(fallos === 0 ? '\nTodos los tests pasaron.' : `\n${fallos} FALLOS`);
process.exit(fallos === 0 ? 0 : 1);
