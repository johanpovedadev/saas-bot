'use strict';
/**
 * Script de los pendientes del PC (scripts/windows/pendientes_pc.ps1, Johan 21 dic 2026).
 * Revisa sin tocar Oracle ni GitHub: que el .bat sea de Windows (CRLF, sin acentos), que el .ps1 tenga BOM (Windows
 * PowerShell 5.1 lee mal los acentos sin él), que no traiga llaves, y, si hay PowerShell (pwsh) en la máquina, que se
 * pueda leer sin errores y que sus funciones del .env y de TikTok hagan lo que dicen. Sin pwsh, esa parte se salta.
 * Uso: node test_pendientes_pc.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const DIR = path.join(__dirname, '..', 'scripts', 'windows');
const PS1 = path.join(DIR, 'pendientes_pc.ps1');
const BAT = path.join(DIR, 'pendientes_pc.bat');
let failures = 0;
// Los ❌ van también a stderr: el corredor de CI solo muestra stderr de un test que falla.
function check(ok, label) { console.log(`${ok ? '✅' : '❌'} ${label}`); if (!ok) { failures++; console.error(`❌ ${label}`); } }

const bat = fs.readFileSync(BAT);
const ps1 = fs.readFileSync(PS1);
check(bat.includes('\r\n') && !/[^\r]\n/.test(bat.toString('latin1')), 'el .bat tiene saltos de línea de Windows (CRLF)');
check([...bat].every((b) => b < 128), 'el .bat no tiene acentos (cmd los muestra mal)');
check(ps1[0] === 0xef && ps1[1] === 0xbb && ps1[2] === 0xbf, 'el .ps1 tiene BOM para Windows PowerShell 5.1');
const texto = ps1.toString('utf8');
check(!/(AIza[0-9A-Za-z_-]{20,}|EAA[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|BEGIN [A-Z ]*PRIVATE KEY)/.test(texto), 'el .ps1 no trae llaves');
const orden = ['Paso-Revisar', 'Paso-Develop', 'Paso-Env', 'Paso-Blog', 'Paso-TikTok', 'Paso-AGentVents', 'Paso-Llaves', 'Paso-Lion', 'Paso-Leo', 'Paso-Jarvis'];
const arranque = texto.slice(texto.lastIndexOf('# Arranque'));
const pos = orden.map((p) => arranque.indexOf(`\n${p}`));
check(pos.every((p, i) => p > 0 && (i === 0 || p > pos[i - 1])), 'los 10 pasos corren en orden: el .env y los permisos antes de subir AGentVents');
check(!/mudar_heladeria_lion_oracle/.test(texto.replace(/^#.*$/gm, '')), 'no corre la mudanza completa de la heladería (apaga cosas y copia la base del PC)');

const pwsh = spawnSync('pwsh', ['-NoProfile', '-c', '1'], { encoding: 'utf8' });
if (pwsh.status !== 0) {
    console.log('⏭️  sin pwsh en esta máquina: se saltan las pruebas de las funciones');
} else {
    const T = fs.mkdtempSync(path.join(os.tmpdir(), 'pendientes-pc-'));
    const env = path.join(T, '.env');
    fs.writeFileSync(env, 'A=1\r\nSOCIAL_TENANT_ID=1\r\nTIKTOK_REFRESH_TOKEN=viejo\r\nVACIA=\r\nB="2"\r\n');
    const prueba = `
$ErrorActionPreference = 'Stop'
$env:PENDIENTES_SOLO_FUNCIONES = '1'
$env:PENDIENTES_DOCS = '${T}'
. '${PS1}'
$f = '${env}'
"quitadas=" + (Quitar-Lineas $f '^\\s*SOCIAL_TENANT_ID\\s*=\\s*["'']?1["'']?\\s*$')
Poner-Clave $f 'TIKTOK_REFRESH_TOKEN' 'nuevo'
$c = Claves-ConValor $f
"claves=" + (($c.Keys | Sort-Object) -join ',')
"codigo1=" + (Sacar-CodigoTikTok 'https://lion.co/tiktok?code=abc%2Ax_1&scopes=video.upload&state=99')
"codigo2=" + (Sacar-CodigoTikTok '  abc*x_1  ')
`;
    const res = spawnSync('pwsh', ['-NoProfile', '-c', prueba], { encoding: 'utf8' });
    const out = `${res.stdout}${res.stderr}`;
    const final = fs.readFileSync(env);
    check(res.status === 0, `las funciones cargan sin errores ${res.status === 0 ? '' : out}`);
    check(/quitadas=1/.test(out) && !final.toString().includes('SOCIAL_TENANT_ID'), 'quita SOCIAL_TENANT_ID=1 del .env');
    check(final.toString().includes('A=1\r\n') && final.toString().includes('B="2"'), 'no toca las otras líneas y respeta los saltos de línea');
    check((final.toString().match(/TIKTOK_REFRESH_TOKEN=/g) || []).length === 1 && final.toString().includes('TIKTOK_REFRESH_TOKEN=nuevo'), 'pone la llave de TikTok una sola vez');
    check(final[0] !== 0xef, 'el .env queda sin BOM (dotenv no lo entiende)');
    check(/claves=A,B,TIKTOK_REFRESH_TOKEN(\s|$)/.test(out), 'una clave vacía cuenta como que falta');
    check(/codigo1=abc\*x_1/.test(out) && /codigo2=abc\*x_1/.test(out), 'saca el código de TikTok de la dirección completa o suelto');

    // Ensayo de punta a punta en carpetas falsas: no cambia nada.
    const docs = path.join(T, 'docs');
    const repos = { empanadas: 'saas-bot', AGentVents: 'agentvents', 'lion-platform-api': 'lion-platform-api', 'lion-platform-web': 'lion-platform-web', LionTelegram: 'hermes-telegram-bot' };
    const git = (args, cwd) => spawnSync('git', args, { cwd, encoding: 'utf8' });
    for (const [d, r] of Object.entries(repos)) {
        fs.mkdirSync(path.join(docs, d), { recursive: true });
        git(['init', '-q', '-b', 'develop'], path.join(docs, d));
        git(['remote', 'add', 'origin', `https://github.com/johanpovedadev/${r}`], path.join(docs, d));
    }
    fs.mkdirSync(path.join(docs, 'empanadas', '.oracle'));
    fs.writeFileSync(path.join(docs, 'empanadas', '.oracle', 'oracle_lion'), 'llave-falsa');
    fs.writeFileSync(path.join(docs, 'lion-platform-api', '.env.oracle'), 'ORACLE_IP=1.2.3.4\n');
    fs.writeFileSync(path.join(docs, 'lion-platform-api', '.env.koyeb'), 'X=1\n');
    fs.writeFileSync(path.join(docs, 'AGentVents', '.env'), 'SOCIAL_TENANT_ID=1\n');
    fs.writeFileSync(path.join(docs, 'LionTelegram', '.env'), 'X=1\n');
    const bin = path.join(T, 'bin');
    fs.mkdirSync(bin);
    for (const c of ['ssh', 'scp']) { fs.writeFileSync(path.join(bin, c), '#!/bin/bash\necho NO-DEBIA-CORRER >&2; exit 9\n'); fs.chmodSync(path.join(bin, c), 0o755); }
    // Como en la CI: sin pnpm en la máquina (el ensayo no debe pedirlo).
    const sinPnpm = (process.env.PATH || '').split(path.delimiter).filter((d) => !fs.existsSync(path.join(d, 'pnpm'))).join(path.delimiter);
    const suelto = path.join(T, 'suelto');
    fs.mkdirSync(suelto);
    fs.copyFileSync(PS1, path.join(suelto, 'pendientes_pc.ps1'));
    fs.copyFileSync(path.join(__dirname, '..', 'deploy', 'oracle', 'llave_oficina_leo.sh'), path.join(suelto, 'llave_oficina_leo.sh'));
    const e = spawnSync('pwsh', ['-NoProfile', '-File', path.join(suelto, 'pendientes_pc.ps1'), '-Ensayo'], {
        encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${sinPnpm}`, PENDIENTES_DOCS: docs, PENDIENTES_ESTADO: path.join(T, 'estado'), TEMP: T }
    });
    const eo = `${e.stdout}${e.stderr}`;
    check(e.status === 0 && /Terminé/.test(eo), `el ensayo recorre los 10 pasos y termina ${e.status === 0 ? '' : eo.slice(-800)}`);
    check(!/NO-DEBIA-CORRER/.test(eo), 'el ensayo no entra al servidor');
    check(fs.readFileSync(path.join(docs, 'AGentVents', '.env'), 'utf8') === 'SOCIAL_TENANT_ID=1\n', 'el ensayo no cambia el .env');
    fs.rmSync(T, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} prueba(s) fallaron` : '\nTodas las pruebas del script de pendientes pasaron');
process.exit(failures ? 1 : 0);
