'use strict';
/**
 * Leo avisa a la Oficina de agentes de Lion Platform (Johan, 20 dic 2026: "Leo sale Sin datos").
 *  - Con llave: se presenta (nombre, qué hace, horario 9 p. m.), marca "empecé" y luego "terminé bien" o "falló".
 *  - Sin llave, con llave corta o con Lion Platform caído: no lanza nada y el trabajo se hace igual.
 *  - En pruebas nunca sale a la red (sin transporte falso no hay llamada).
 *  - La frase que viaja solo trae conteos: nunca nombres ni montos.
 * Sin dependencias (no necesita npm ci), sin IA. Uso: node test_finance_oficina.js
 */
const assert = require('assert');

process.env.NODE_ENV = 'test';
delete process.env.LION_OFFICE_URL;
const office = require('./services/financeOffice');

const LLAVE = 'llave-de-la-oficina-solo-para-pruebas-0123';
const logs = [];

function falso(respuestas = {}) {
    const llamadas = [];
    office._setTransport(async (method, url, headers, body) => {
        llamadas.push({ method, url, headers, body });
        const clave = `${method} ${url.replace(/.*\/office-reports/, '')}`;
        const r = respuestas[clave];
        if (r instanceof Error) throw r;
        return r || { status: method === 'POST' ? 201 : 200, json: method === 'POST' ? { id: 7, status: 'RUNNING' } : {} };
    });
    return llamadas;
}

function limpiar() {
    office._reset();
    office._setLogger((m) => logs.push(m));
    logs.length = 0;
    delete process.env.LION_OFFICE_TOKEN;
}

(async () => {
    try {
        // --- 1. Sin llave: no avisa, no lanza y el trabajo corre igual ---
        limpiar();
        let llamadas = falso();
        let r = await office.conRegistro(async () => ({ informes: 2, usuarios: 2 }), { resumen: office.resumenNoche });
        assert.deepStrictEqual(r, { informes: 2, usuarios: 2 }, 'el trabajo devuelve lo mismo');
        assert.strictEqual(llamadas.length, 0, 'sin llave no hay llamadas');
        assert.strictEqual(logs.filter((l) => /sin LION_OFFICE_TOKEN/.test(l)).length, 1, 'avisa una sola vez en el log');
        await office.registrar();
        assert.strictEqual(logs.filter((l) => /sin LION_OFFICE_TOKEN/.test(l)).length, 1, 'no repite el aviso');
        process.env.LION_OFFICE_TOKEN = 'corta';
        assert.strictEqual(office.config().token, null, 'una llave corta no cuenta');
        console.log('OK: sin llave (o con llave corta) Leo no avisa, no lanza y trabaja igual');

        // --- 2. En pruebas, sin transporte falso, nunca sale a la red ---
        limpiar();
        process.env.LION_OFFICE_TOKEN = LLAVE;
        assert.strictEqual(await office.registrar(), false, 'NODE_ENV=test sin transporte: no llama');
        console.log('OK: en pruebas nunca sale a la red');

        // --- 3. Con llave: se presenta, empieza y termina bien ---
        limpiar();
        process.env.LION_OFFICE_TOKEN = LLAVE;
        llamadas = falso();
        r = await office.conRegistro(async () => ({ usuarios: 8, informes: 3, recordatorios: 1, avisos: 1, errores: 0 }),
            { resumen: office.resumenNoche });
        assert.deepStrictEqual(llamadas.map((l) => `${l.method} ${l.url}`), [
            'PUT http://127.0.0.1:8081/api/v1/office-reports/agents/leo-financiero',
            'POST http://127.0.0.1:8081/api/v1/office-reports/agents/leo-financiero/runs',
            'PATCH http://127.0.0.1:8081/api/v1/office-reports/agents/leo-financiero/runs/7'
        ]);
        assert.ok(llamadas.every((l) => l.headers['X-Lion-Office'] === LLAVE), 'la llave va en X-Lion-Office');
        assert.deepStrictEqual(llamadas[0].body, { ...office.AGENTE });
        assert.strictEqual(llamadas[0].body.cron, '0 21 * * *', 'horario: todos los días a las 9 p. m.');
        assert.deepStrictEqual(llamadas[2].body, {
            status: 'OK', summary: 'Informe de la noche: 3 informes, 1 recordatorio y 1 aviso (8 personas)'
        });
        console.log('OK: con llave se presenta, marca "empecé" y "terminé bien" con una frase de conteos');

        // --- 4. Si el trabajo falla: se anota FAILED y el error sigue su camino como antes ---
        llamadas = falso();
        await assert.rejects(office.conRegistro(async () => { throw new Error('Telegram no respondió'); }), /Telegram no respondió/);
        assert.deepStrictEqual(llamadas[2].body, { status: 'FAILED', summary: 'Falló: Telegram no respondió' });
        llamadas = falso();
        await office.conRegistro(async () => ({ error: 'no se pudo leer la lista de usuarios' }), { resumen: office.resumenNoche });
        assert.deepStrictEqual(llamadas[2].body, { status: 'FAILED', summary: 'Falló: no se pudo leer la lista de usuarios' });
        console.log('OK: un trabajo que falla queda como "falló" y el error no se esconde');

        // --- 5. Lion Platform caído o rechazando: el trabajo se hace igual ---
        let hecho = false;
        llamadas = falso({
            'PUT /agents/leo-financiero': new Error('connect ECONNREFUSED 127.0.0.1:8081'),
            'POST /agents/leo-financiero/runs': { status: 401, json: { error: 'Unauthorized' } }
        });
        r = await office.conRegistro(async () => { hecho = true; return 1; }, { resumen: office.resumenSemana });
        assert.strictEqual(hecho, true);
        assert.strictEqual(r, 1);
        // Sin id de la corrida abierta, al final se anota la corrida ya terminada (un POST con status).
        assert.deepStrictEqual(llamadas[llamadas.length - 1].body, { status: 'OK', summary: 'Informe del sábado: 1 enviado' });
        assert.ok(logs.some((l) => /ECONNREFUSED/.test(l)) && logs.some((l) => /respondió 401/.test(l)), 'queda en el log');
        console.log('OK: con Lion Platform caído o con la llave mala, Leo manda los informes igual');

        // --- 6. Un resumen que lanza no tumba nada ---
        llamadas = falso();
        await office.conRegistro(async () => 5, { resumen: () => { throw new Error('x'); } });
        assert.deepStrictEqual(llamadas[2].body, { status: 'OK', summary: 'Terminó bien' });
        console.log('OK: si armar la frase falla, se anota "Terminó bien"');

        // --- 7. Las frases: solo conteos, una línea, nunca montos ---
        assert.strictEqual(office.resumenNoche({ usuarios: 0, informes: 0, recordatorios: 0, avisos: 0, errores: 0 }),
            'Informe de la noche: nadie para informe esta noche (0 personas)');
        assert.strictEqual(office.resumenNoche({ usuarios: 1, informes: 1 }), 'Informe de la noche: 1 informe (1 persona)');
        assert.strictEqual(office.resumenNoche({ usuarios: 4, informes: 2, errores: 2 }), 'Informe de la noche: 2 informes y 2 con error (4 personas)');
        assert.strictEqual(office.resumenNoche(undefined), 'Informe de la noche: terminó');
        assert.strictEqual(office.resumenNoche({ skipped: true }), 'Informe de la noche: ya había uno en curso, no se repitió');
        assert.strictEqual(office.resumenSemana(0), 'Informe del sábado: nadie para enviar');
        assert.strictEqual(office.resumenSemana(2), 'Informe del sábado: 2 enviados');
        assert.strictEqual(office.resumir('uno\ndos'), 'uno');
        assert.strictEqual(office.resumir('x'.repeat(400)).length, 300);
        for (const f of [office.resumenNoche({ usuarios: 3, informes: 3 }), office.resumenSemana(1)]) {
            assert.ok(!/\$/.test(f), `sin montos: ${f}`);
        }
        console.log('OK: las frases solo tienen conteos, una línea y nada de plata');

        // --- 8. La URL se puede cambiar (PC o servidor) sin barras de más ---
        process.env.LION_OFFICE_URL = 'http://localhost:8081///';
        assert.strictEqual(office.config().url, 'http://localhost:8081');
        delete process.env.LION_OFFICE_URL;
        console.log('OK: LION_OFFICE_URL se respeta (por defecto 127.0.0.1:8081)');

        console.log('\nTODO OK: test_finance_oficina');
        process.exit(0);
    } catch (e) {
        console.error('FALLA:', e && e.stack ? e.stack : e);
        process.exit(1);
    }
})();
