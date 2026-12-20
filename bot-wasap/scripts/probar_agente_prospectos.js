'use strict';

/**
 * Probar el AGENTE DE PROSPECTOS del 313 sin WhatsApp (20 dic 2026).
 *
 *   node scripts/probar_agente_prospectos.js
 *       Conversación de ejemplo con IA SIMULADA (gratis): muestra qué haría el agente, paso a paso.
 *
 *   ALLOW_REAL_AI=1 node scripts/probar_agente_prospectos.js --ia-real
 *       Chateas tú en la consola como si fueras un cliente y responde la IA de verdad (Gemini, gasta tokens).
 *       Nada sale por WhatsApp ni por Telegram: todo se muestra aquí. Para salir: escribe "salir".
 *
 * En fácil: es el "simulador de vuelo" del agente. Para recordarlo: se prueba en tierra antes de despegar.
 */

const readline = require('readline');
const A = require('../services/agenteProspectos');

const PHONE = '573000000000@c.us';

function armar(ai, extra = {}) {
    let t = Date.now();
    const hist = [];
    const cfg = A.agenteConfig({ PROSPECTOS_AGENTE: '1', PROSPECTOS_ESPERA_MIN_SEG: '0', PROSPECTOS_ESPERA_MAX_SEG: '1', PROSPECTOS_CONTESTA_DESDE: '0', PROSPECTOS_CONTESTA_HASTA: '1440', PROSPECTOS_SEGUIMIENTO_DESDE: '0', PROSPECTOS_SEGUIMIENTO_HASTA: '1440', ...extra });
    const agente = A.createAgenteProspectos(cfg, {
        ai,
        send: async (_p, text) => { hist.push({ fromMe: true, text }); console.log(`  🦁 Agente: ${text}`); return { key: { id: `S${hist.length}` } }; },
        history: () => hist,
        alert: async (text) => { console.log(`  📲 (aviso a Johan por Telegram) ${text.replace(/\n/g, ' | ')}`); return true; },
        store: A.memoryStore(),
        now: () => t
    });
    async function cliente(text) {
        t += 60 * 1000; // una persona tarda en contestar (si no, el freno bot contra bot lo frena, como debe ser)
        console.log(`\n  👤 Cliente: ${text}`);
        hist.push({ fromMe: false, text });
        await agente.onMessage({ kind: 'message', phone: PHONE, fromMe: false, text });
        t += 5 * 1000;
        await agente.tick();
    }
    return { agente, cliente, avanzar: (ms) => { t += ms; } };
}

async function simulado() {
    const guion = [
        { es_prospecto: 'si', accion: 'responder', respuesta: '¡Hola! Qué bueno que escribiste 🦁 ¿Qué negocio tienes?', negocio: '', demo: { acordada: false } },
        { es_prospecto: 'si', accion: 'responder', respuesta: 'Un salón de uñas, qué bien. ¿Quién te contesta el WhatsApp mientras estás atendiendo?', negocio: 'salón de uñas', demo: { acordada: false } },
        { es_prospecto: 'si', accion: 'responder', respuesta: 'Te entiendo, eso pasa mucho. ¿Te muestro en 15 minutos cómo respondería con tu salón? ¿Martes 7 p. m. o miércoles 7:30 p. m.?', negocio: 'salón de uñas', demo: { acordada: false } },
        { es_prospecto: 'si', accion: 'responder', respuesta: 'Listo, el miércoles 7:30 p. m. Johan te escribe para confirmar 🙌', negocio: 'salón de uñas', demo: { acordada: true, cuando: 'miércoles 7:30 p. m.', fecha_hora: '2026-12-23T19:30' } },
        { es_prospecto: 'si', accion: 'ofrecer_piloto', respuesta: '¿Qué te pareció la demo? Si quieres, arrancamos con tu salón esta semana.', negocio: 'salón de uñas', demo: { acordada: true } },
        { es_prospecto: 'si', accion: 'enviar_pago', respuesta: 'Listo, te dejo los datos para el pago 👇', negocio: 'salón de uñas', demo: { acordada: true } },
        { es_prospecto: 'si', accion: 'comprobante', respuesta: '¡Gracias! Johan lo revisa y te confirma 🙌', negocio: 'salón de uñas', demo: { acordada: true } }
    ];
    const s = armar(async () => guion.shift() || null, {
        PROSPECTOS_PILOTO: '(aquí va el texto del piloto que tú escribas en PROSPECTOS_PILOTO_313)',
        PROSPECTOS_PAGO: '(aquí van tus datos de pago de PROSPECTOS_PAGO_313)'
    });
    console.log('Conversación de ejemplo (IA simulada, no gasta nada):');
    await s.cliente('Hola, vi el video del león, me interesa el agente');
    await s.cliente('tengo un salón de uñas');
    await s.cliente('nadie, yo misma y se me quedan mensajes');
    await s.cliente('el miércoles me sirve');
    console.log('\n  … (pasa la demo con Johan) …');
    s.avanzar(Date.UTC(2026, 11, 24, 3, 0) - Date.now());
    await s.agente.tick();
    await s.cliente('me encantó, ¿cómo arrancamos?');
    await s.cliente('📷 Imagen: ya pagué');
    console.log(`\nEstado final del chat: ${s.agente.estado(PHONE).estado}\n`);
}

async function real() {
    if (process.env.ALLOW_REAL_AI !== '1') {
        console.log('Para usar la IA real (gasta tokens) corre: ALLOW_REAL_AI=1 node scripts/probar_agente_prospectos.js --ia-real');
        process.exitCode = 1;
        return;
    }
    const key = A.geminiKey();
    if (!key) { console.log('No encontré GEMINI_API_KEY (ni en el entorno ni en bot-wasap/.env).'); process.exitCode = 1; return; }
    const ai = A.createGeminiAi({ apiKey: key });
    const s = armar(ai);
    console.log('Escribe como si fueras un cliente que vio un video de Lion ("salir" para terminar). Nada sale por WhatsApp.');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    for await (const line of rl) {
        if (/^salir$/i.test(line.trim())) break;
        if (line.trim()) await s.cliente(line.trim());
        const st = s.agente.estado(PHONE);
        if (st && A.FINALES.has(st.estado)) { console.log(`\n(El chat quedó en "${st.estado}": el agente ya no escribe más.)`); break; }
    }
    rl.close();
}

if (require.main === module) {
    (process.argv.includes('--ia-real') ? real() : simulado()).catch((e) => { console.error(e.message); process.exitCode = 1; });
}

module.exports = { simulado };
