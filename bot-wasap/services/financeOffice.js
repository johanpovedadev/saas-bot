'use strict';

/**
 * Leo avisa a la oficina de agentes de Lion Platform (20 dic 2026).
 *
 * EN FÁCIL: es el mismo "reloj de tarjeta" que usan los agentes de AGentVents. Cuando Leo empieza el informe de la
 * noche (o el del sábado) marca "entré"; al terminar marca "salí bien" o "salí con un problema", con una frase corta.
 * Así la pantalla "Oficina de agentes" lo muestra trabajando, con su horario, su último informe y la próxima vez.
 * Si Lion Platform no contesta, o no hay llave, Leo trabaja igual: anotar NUNCA le impide mandar los informes.
 *
 * TÉRMINOS:
 *  - API key de servicio (`LION_OFFICE_TOKEN`, encabezado `X-Lion-Office`): llave que solo abre
 *    /api/v1/office-reports en Lion Platform; no lee el CRM ni nada de nadie.
 *  - "best effort" (mejor esfuerzo): se intenta una vez, con tiempo límite de 5 s, y si falla se sigue.
 *  - Para recordarlo: "Leo timbra en la portería; si nadie abre, igual sigue a lo suyo".
 *
 * Privacidad: la frase que viaja solo trae conteos ("3 informes"). Nunca nombres, montos ni textos de usuarios.
 * En pruebas (NODE_ENV=test) no sale nada a la red: se usa un transporte falso con `_setTransport()`.
 *
 * Config (.env.finance): LION_OFFICE_TOKEN (mín. 32 letras; sin ella no se avisa) y LION_OFFICE_URL
 * (por defecto http://127.0.0.1:8081, donde corre Lion Platform en el servidor de Oracle).
 */

const JOB = 'leo-financiero';
const TIMEOUT_MS = 5000;
const MIN_TOKEN = 32;

const AGENTE = Object.freeze({
    name: 'Leo Financiero',
    role: 'anota tus gastos por Telegram y te manda el informe de la noche y el de los sábados',
    doing: 'mandando el informe de la noche',
    cron: '0 21 * * *',
    order: 1
});

function config(env = process.env) {
    const token = String(env.LION_OFFICE_TOKEN || '').trim();
    const url = String(env.LION_OFFICE_URL || 'http://127.0.0.1:8081').trim().replace(/\/+$/, '');
    return { token: token.length >= MIN_TOKEN ? token : null, url };
}

async function fetchTransport(method, url, headers, body) {
    const res = await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    let json = null;
    try { json = await res.json(); } catch (_) { json = null; }
    return { status: res.status, json };
}

let transport = null; // null = el real (fetch); las pruebas ponen uno falso.
let avisoSinLlave = false;
let log = (msg) => console.warn(msg);

function _setTransport(fn) { transport = fn; }
function _setLogger(fn) { log = fn; }
function _reset() { transport = null; avisoSinLlave = false; log = (msg) => console.warn(msg); }

/** Una llamada a Lion Platform. Devuelve { status, json } o null si no se pudo; nunca lanza. */
async function call(method, path, body) {
    const c = config();
    if (!c.token) {
        if (!avisoSinLlave) {
            avisoSinLlave = true;
            log('[oficina] sin LION_OFFICE_TOKEN en .env.finance: Leo no avisa a la Oficina de agentes (trabaja igual).');
        }
        return null;
    }
    const send = transport || (process.env.NODE_ENV === 'test' ? null : fetchTransport);
    if (!send) return null; // en pruebas, sin transporte falso, jamás se sale a la red
    try {
        const r = await send(method, `${c.url}/api/v1/office-reports${path}`,
            { 'Content-Type': 'application/json', 'X-Lion-Office': c.token }, body);
        if (!r || r.status >= 400) {
            log(`[oficina] Lion Platform respondió ${r ? r.status : 'nada'} a ${method} ${path}`);
            return null;
        }
        return r;
    } catch (e) {
        log(`[oficina] no se pudo avisar a Lion Platform (${method} ${path}): ${e && e.message ? e.message : e}`);
        return null;
    }
}

/** Dice a la oficina quién es Leo y a qué hora trabaja. */
async function registrar() {
    const r = await call('PUT', `/agents/${JOB}`, AGENTE);
    return Boolean(r);
}

/** La primera línea, sin saltos, máx. 300 letras (lo mismo corta Lion Platform). */
function resumir(texto) {
    const primera = String(texto || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
    return primera.length > 300 ? `${primera.slice(0, 299)}…` : primera;
}

/**
 * Corre `trabajo()` marcando la tarjeta. `resumen(resultado)` da la frase (solo conteos). Devuelve lo mismo que el
 * trabajo; si el trabajo lanza, se anota "falló" y se relanza igual que antes. Anotar nunca lanza.
 */
async function conRegistro(trabajo, { resumen } = {}) {
    await registrar();
    const abierto = await call('POST', `/agents/${JOB}/runs`, {});
    const id = abierto && abierto.json && abierto.json.id > 0 ? abierto.json.id : null;
    const cerrar = async (status, texto) => {
        const summary = resumir(texto) || (status === 'OK' ? 'Terminó bien' : 'Falló');
        if (id) await call('PATCH', `/agents/${JOB}/runs/${id}`, { status, summary });
        else await call('POST', `/agents/${JOB}/runs`, { status, summary });
    };
    let resultado;
    try {
        resultado = await trabajo();
    } catch (error) {
        await cerrar('FAILED', `Falló: ${error && error.message ? error.message : error}`);
        throw error;
    }
    let texto = '';
    try { texto = resumen ? resumen(resultado) : ''; } catch (_) { texto = ''; }
    const fallo = resultado && resultado.error;
    await cerrar(fallo ? 'FAILED' : 'OK', fallo ? `Falló: ${resultado.error}` : texto);
    return resultado;
}

/** "Informe de la noche: 3 informes, 1 recordatorio y 1 aviso (8 personas)". Solo conteos. */
function resumenNoche(r) {
    if (!r) return 'Informe de la noche: terminó';
    if (r.error) return `Falló: ${r.error}`;
    if (r.skipped) return 'Informe de la noche: ya había uno en curso, no se repitió';
    const partes = [];
    const n = (k, uno, varios) => { if (r[k] > 0) partes.push(`${r[k]} ${r[k] === 1 ? uno : varios}`); };
    n('informes', 'informe', 'informes');
    n('recordatorios', 'recordatorio', 'recordatorios');
    n('avisos', 'aviso', 'avisos');
    n('errores', 'con error', 'con error');
    const lista = partes.length === 0 ? 'nadie para informe esta noche'
        : partes.length === 1 ? partes[0] : `${partes.slice(0, -1).join(', ')} y ${partes[partes.length - 1]}`;
    return `Informe de la noche: ${lista} (${r.usuarios || 0} ${r.usuarios === 1 ? 'persona' : 'personas'})`;
}

function resumenSemana(enviados) {
    const n = Number(enviados) || 0;
    return n > 0 ? `Informe del sábado: ${n} enviado${n === 1 ? '' : 's'}` : 'Informe del sábado: nadie para enviar';
}

module.exports = {
    JOB, AGENTE, config, registrar, conRegistro, resumir, resumenNoche, resumenSemana,
    _setTransport, _setLogger, _reset
};
