'use strict';

/**
 * Pruebas del AGENTE de Bri Pilates (handlers/flows/pilates.agent.js) — IA SIMULADA, base temporal.
 * Nunca gasta tokens ni toca data/pilates.db. Correr: node test_pilates_agente.js
 *
 * Qué se prueba (lo mismo que se le exige a Mundo Helados):
 *  - Responde con datos de la ficha; si la IA inventa un precio, se descarta y se pide otra respuesta.
 *  - Persona nueva: pide el nombre, agenda su CORTESÍA de verdad (base) y le avisa a Bri; una segunda vez ya no.
 *  - Clienta con paquete: agenda, cuenta "llevas X de 4", ve sus clases, reagenda y cancela (el cupo se libera).
 *  - Horario que no existe: no agenda y ofrece los cupos reales.
 *  - Paquete agotado: pasa a Bri en vez de agendar.
 *  - IA caída, "quiero hablar con Bri" y 2 "no sé" seguidos: la persona nunca queda sin respuesta y Bri se entera.
 *  - Se enciende solo para pilates_clientas con PILATES_AI_AGENT=1.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pilates-agente-'));
process.env.PILATES_DB_PATH = path.join(tmp, 'pilates.db');
process.env.BUSINESS_KEY = 'pilates_clientas';
// Ficha de prueba = la ficha real + un .privado.json de mentira (en el repo público no van datos de pago reales).
fs.copyFileSync(path.join(__dirname, 'config', 'fichas', 'pilates_clientas.json'), path.join(tmp, 'pilates_clientas.json'));
fs.writeFileSync(path.join(tmp, 'pilates_clientas.privado.json'), JSON.stringify({
    pagos: ['Bre-B (llave de prueba): @PRUEBA123'],
    enlaces: { formulario_inscripcion: 'https://forms.gle/PRUEBA' }
}));
process.env.FICHA_PATH = path.join(tmp, 'pilates_clientas.json');
process.env.NODE_ENV = 'test';
process.env.LION_TEST = '1';
delete process.env.GOOGLE_CALENDAR_ID;

const PHASE = require('./utils/phases');
const store = require('./services/pilatesStore');
const agent = require('./handlers/flows/pilates.agent');

let passed = 0;
let failed = 0;
function check(cond, msg) {
    if (cond) { passed++; console.log(`  ✅ ${msg}`); } else { failed++; console.log(`  ❌ ${msg}`); }
}

// --- Mundo falso: chat, avisos a Bri y la IA simulada -------------------------------------------------------------------
const chats = {};      // jid -> [{fromMe, text}]
const owner = [];      // avisos a Bri
let script = [];       // respuestas que dará la IA simulada, en orden (función(content) -> objeto | 'throw')
const prompts = [];    // lo que le llegó a la IA

const fakeDeps = {
    say: async (sock, jid, text) => { (chats[jid] = chats[jid] || []).push({ fromMe: true, text }); },
    history: (jid) => (chats[jid] || []).slice(0, -1).concat([]).filter(Boolean),
    notifyOwner: async (sock, ctx, text) => { owner.push(text); return 1; },
    markWaiting: () => {},
    recordUnanswered: () => {},
    memory: { recordTurn: () => {}, describeCustomer: () => '' },
    audit: () => [],
    model: async (system, content) => {
        prompts.push(content);
        const step = script.shift();
        if (!step) throw new Error('la IA simulada no tenía respuesta preparada');
        const out = typeof step === 'function' ? step(content) : step;
        if (out === 'throw') throw new Error('503 IA caída (simulada)');
        return JSON.stringify(out);
    }
};
agent._setDeps(fakeDeps);

async function turn(jid, text, session) {
    (chats[jid] = chats[jid] || []).push({ fromMe: false, text });
    const before = (chats[jid] || []).filter((m) => m.fromMe).length;
    const handled = await agent.processMessage(null, jid, text, session, {});
    const replies = (chats[jid] || []).filter((m) => m.fromMe).slice(before).map((m) => m.text);
    return { handled, reply: replies.join('\n') };
}

/** Las fechas/horas de CUPOS LIBRES que vio la IA (para que la prueba no dependa del día en que corre). */
function cuposDe(content) {
    const block = content.split('CUPOS LIBRES (fecha')[1] || '';
    const out = [];
    for (const line of block.split('\n')) {
        const m = line.match(/^- (\d{4}-\d{2}-\d{2}) \(([^)]+)\): (.+)$/);
        if (m) out.push({ fecha: m[1], etiqueta: m[2], horas: (m[3].match(/\d{2}:\d{2}/g) || []) });
    }
    return out;
}

function activeBookings(jid) { return store.getActiveBookingByJid(jid); }

(async () => {
    console.log('\n🧘‍♀️ Agente de Bri Pilates (IA simulada)\n');

    // ---------------------------------------------------------------------------------------------------------------
    console.log('1) Valores y ventas los maneja Bri (y precio inventado descartado)');
    const curiosa = '573001110010@c.us';
    const sCur = {};
    owner.length = 0;
    script = [
        { accion: 'responder', respuesta: 'El plan de 4 clases vale *$350.000* 😊' },  // inventado: se descarta
        { accion: 'pasar_al_dueno', motivo: 'venta', respuesta: '¡Hola! Qué gusto 😊 Los valores te los da Bri según tu objetivo, y tu primera clase es de cortesía 🎁' }
    ];
    let r = await turn(curiosa, 'hola cuanto vale el mes?', sCur);
    check(!/350/.test(r.reply), 'el precio inventado ($350.000) nunca le llega a la persona');
    check(!/asistente virtual/.test(r.reply), 'saludo natural, sin "asistente virtual"');
    check(/NO te presentes como "asistente virtual"/.test(agent.buildPrompt({ negocio: 'Bri Pilates' })) && /nunca mientas/.test(agent.buildPrompt({ negocio: 'Bri Pilates' })), 'el prompt pide naturalidad sin mentir si preguntan si es un bot');
    check(sCur.phase === PHASE.WAITING_HUMAN && owner.some((t) => /VENTA/.test(t)), 'pregunta de valores: pasa a Bri como venta');
    check(/FICHA DEL ESTUDIO/.test(prompts[0]) && /persona nueva/.test(prompts[0]), 'la IA recibe la ficha y sabe que es persona nueva');
    check(!/400\.000/.test(prompts[0]), 'la ficha no le da precios a la IA (los da Bri)');
    check(/@PRUEBA123/.test(prompts[0]) && /forms\.gle\/PRUEBA/.test(prompts[0]), 'la IA ve los datos de pago y el formulario del archivo privado');
    const nueva = '573001110001@c.us';
    const sNueva = {};
    const cupos = cuposDe(prompts[0]);
    check(cupos.length >= 2 && cupos.every((c) => c.horas.every((h) => ['06:00', '07:00', '17:00', '18:00'].includes(h))), `la IA ve cupos reales: 6 y 7 a. m., 5 y 6 p. m. (${cupos.slice(0, 3).map((c) => c.etiqueta).join(', ')})`);
    check(cupos.some((c) => c.horas.includes('17:00')), 'incluye la tarde (5 p. m.)');
    check(cupos.every((c) => !/^(sábado|domingo)/.test(c.etiqueta)), 'fines de semana sin agenda');
    const martesJueves = cupos.filter((c) => /^(martes|jueves)/.test(c.etiqueta));
    check(martesJueves.length > 0 && martesJueves.every((c) => !c.horas.includes('06:00') && !c.horas.includes('07:00')), 'martes y jueves solo tarde (la mañana es L-M-V)');
    check(cupos.filter((c) => /^(lunes|miércoles|viernes)/.test(c.etiqueta)).some((c) => c.horas.includes('06:00')), 'lunes, miércoles y viernes tienen mañana');
    
    // ---------------------------------------------------------------------------------------------------------------
    console.log('\n2) Persona nueva: pide el nombre, agenda la cortesía de verdad y avisa a Bri');
    const manana = cupos.filter((c) => c.horas.includes('06:00') && c.horas.includes('07:00')); // días con clase de la mañana
    const dia1 = manana[0];
    script = [{ accion: 'agendar', respuesta: 'Dale', cita: { fecha: dia1.fecha, hora: '06:00' } }];
    r = await turn(nueva, `el ${dia1.etiqueta.split(' ')[0]} a las 6`, sNueva);
    check(/nombre/i.test(r.reply), 'sin nombre, lo pide antes de agendar');
    check(activeBookings(nueva).length === 0, 'todavía no agenda nada');
    check(sNueva.briAgent && sNueva.briAgent.pending && sNueva.briAgent.pending.fecha === dia1.fecha, 'guarda la cita pendiente');

    script = [(content) => {
        check(/CITA PENDIENTE/.test(content), 'la IA ve la cita pendiente');
        return { accion: 'responder', respuesta: 'Mucho gusto Laura', nombre: 'laura gómez' };
    }];
    owner.length = 0;
    r = await turn(nueva, 'soy laura gómez', sNueva);
    const bNueva = activeBookings(nueva);
    check(bNueva.length === 1 && bNueva[0].is_cortesia === 1 && bNueva[0].name === 'Laura Gómez', 'con el nombre, agenda la cortesía en la base');
    check(/clase de cortesía/i.test(r.reply) && /6:00 a\. m\./.test(r.reply), `confirma con fecha y hora reales: "${r.reply.split('\n')[0]}"`);
    check(owner.some((t) => /cortesía/i.test(t) && /Laura/.test(t)), 'a Bri le llega el aviso de la nueva cortesía');
    check(/forms\.gle\/PRUEBA/.test(r.reply) && /valoración/.test(r.reply), 'la confirmación trae el formulario de inscripción y la valoración');

    console.log('\n3) La cortesía es una sola vez: la segunda pasa a Bri');
    const otro = manana[1];
    script = [{ accion: 'agendar', respuesta: 'Listo', cita: { fecha: otro.fecha, hora: '07:00' } }];
    owner.length = 0;
    r = await turn(nueva, `y el ${otro.etiqueta.split(' ')[0]} a las 7?`, sNueva);
    check(activeBookings(nueva).length === 1, 'no agenda una segunda cortesía');
    check(/Bri/.test(r.reply) && sNueva.phase === PHASE.WAITING_HUMAN, 'le pasa la solicitud a Bri');
    check(owner.some((t) => /Necesita plan/i.test(t)), 'Bri sabe que debe confirmarle el plan');
    r = await turn(nueva, 'ok gracias', sNueva);
    check(r.handled === false, 'mientras Bri la atiende, el agente no responde');

    // ---------------------------------------------------------------------------------------------------------------
    console.log('\n4) Clienta con paquete: agenda, contador tipo Leo, ver, reagendar y cancelar');
    const clienta = '573001110002@c.us';
    store.upsertLocalClient(clienta, 'Camila Ruiz', '573001110002', 4);
    const sCl = {};
    script = [(content) => {
        check(/clienta con paquete/.test(content) && /4 clases/.test(content), 'la IA sabe que es clienta y cuántas clases tiene');
        return { accion: 'agendar', respuesta: 'Va', cita: { fecha: dia1.fecha, hora: '07:00' } };
    }];
    r = await turn(clienta, `apartame el ${dia1.etiqueta.split(' ')[0]} a las 7`, sCl);
    check(activeBookings(clienta).length === 1 && activeBookings(clienta)[0].is_cortesia === 0, 'agenda (no como cortesía)');
    check(/Camila/.test(r.reply) && /Llevas \*1 de 4\*/.test(r.reply), `contador: "${(r.reply.match(/Llevas[^\n]*/) || [''])[0]}"`);

    script = [{ accion: 'ver_clases', respuesta: '' }];
    r = await turn(clienta, 'que clases tengo?', sCl);
    check(/próximas clases/i.test(r.reply) && /7:00 a\. m\./.test(r.reply), 've sus clases');

    const idViejo = activeBookings(clienta)[0].id;
    const sesionVieja = activeBookings(clienta)[0].session_id;
    script = [{ accion: 'reagendar', respuesta: '', reserva_id: idViejo, cita: { fecha: otro.fecha, hora: '06:00' } }];
    r = await turn(clienta, `muevela para el ${otro.etiqueta.split(' ')[0]} a las 6`, sCl);
    const tras = activeBookings(clienta);
    check(tras.length === 1 && tras[0].id !== idViejo, 'reagenda: queda una sola clase, la nueva');
    check(store.getSessionById(sesionVieja).booked_count === 0, 'el cupo viejo se libera');
    check(/Moví tu clase/.test(r.reply), 'le confirma el cambio');

    script = [{ accion: 'cancelar', respuesta: '' }];
    r = await turn(clienta, 'cancela mi clase porfa', sCl);
    check(activeBookings(clienta).length === 0 && /cancelé/i.test(r.reply), 'cancela y lo confirma');

    console.log('\n5) Horario que no existe: no agenda y ofrece cupos reales');
    script = [{ accion: 'agendar', respuesta: 'Listo', cita: { fecha: dia1.fecha, hora: '09:00' } }];
    r = await turn(clienta, 'a las 9 se puede?', sCl);
    check(activeBookings(clienta).length === 0, 'no agenda un horario sin cupo');
    check(/no tengo cupo/.test(r.reply) && /6:00 a\. m\.|7:00 a\. m\./.test(r.reply), 'ofrece los cupos de la agenda');

    console.log('\n5b) Hora llena: ofrece otras y el servicio exclusivo; si acepta, pasa a Bri');
    const dLleno = manana[2];
    const sesLlena = store.findOrCreateSession(dLleno.etiqueta.split(' ')[0].normalize('NFD').replace(/[\u0300-\u036f]/g, ''), dLleno.fecha, '06:00', '07:00');
    while (store.incrementSessionCount(sesLlena.id)) { /* se llena la clase de las 6 */ }
    const sEx = {};
    script = [{ accion: 'agendar', respuesta: '', cita: { fecha: dLleno.fecha, hora: '06:00' } }];
    r = await turn(clienta, 'a las 6 porfa', sEx);
    check(/no tengo cupo/.test(r.reply) && /entrenamiento completamente personalizado/.test(r.reply), 'ofrece otros horarios y el entrenamiento personalizado');
    check(!/\$/.test(r.reply), 'nunca le pone precio al personalizado');
    owner.length = 0;
    script = [{ accion: 'pasar_al_dueno', respuesta: 'Le pregunto a Bri 🙏' }];
    r = await turn(clienta, 'si porfa preguntale', sEx);
    check(sEx.phase === PHASE.WAITING_HUMAN && owner.some((t) => /ENTRENAMIENTO PERSONALIZADO/.test(t)), 'si le interesa, Bri recibe la solicitud del personalizado');

    console.log('\n5c) Embarazo o lesión: explica la valoración y pasa a Bri');
    const emb = '573001110011@c.us';
    const sEmb = {};
    owner.length = 0;
    script = [{ accion: 'pasar_al_dueno', motivo: 'salud', respuesta: '¡Claro que puedes! 💛 Antes de iniciar Bri te hace una valoración previa para ajustar la frecuencia y las recomendaciones médicas. No reemplaza una terapia.' }];
    r = await turn(emb, 'estoy embarazada, puedo hacer pilates?', sEmb);
    check(/valoración previa/.test(r.reply) && /Bri/.test(r.reply), 'explica la valoración previa y avisa que Bri le escribe');
    check(sEmb.phase === PHASE.WAITING_HUMAN && owner.some((t) => /SALUD/.test(t)), 'Bri recibe el caso de salud');

    console.log('\n5d) Fin de semana: pasa la solicitud a Bri');
    const finde = '573001110012@c.us';
    const sFin = {};
    owner.length = 0;
    script = [{ accion: 'pasar_al_dueno', motivo: 'agenda', respuesta: 'Los fines de semana no hay agenda, pero le paso tu solicitud a Bri 💛' }];
    r = await turn(finde, 'puedo el sabado?', sFin);
    check(sFin.phase === PHASE.WAITING_HUMAN && owner.some((t) => /FIN DE SEMANA/.test(t)), 'sábado: Bri recibe la solicitud para programarla a mano');

    console.log('\n6) Paquete agotado: pasa a Bri');
    const llena = '573001110003@c.us';
    store.upsertLocalClient(llena, 'Sofía', '573001110003', 1);
    store.saveBooking({ id: 'ya_tomada', jid: llena, name: 'Sofía', day: 'Lunes', timeLabel: '6:00 am', status: 'confirmada' });
    const sLl = {};
    owner.length = 0;
    script = [{ accion: 'agendar', respuesta: 'Listo', cita: { fecha: dia1.fecha, hora: '06:00' } }];
    r = await turn(llena, `quiero el ${dia1.etiqueta.split(' ')[0]} a las 6`, sLl);
    check(activeBookings(llena).every((b) => b.id === 'ya_tomada'), 'no agenda por encima del paquete');
    check(/1 clases/.test(r.reply) && owner.some((t) => /clase extra|1 clases del mes/.test(t)), 'le explica y avisa a Bri');

    // ---------------------------------------------------------------------------------------------------------------
    console.log('\n7) Nunca sin respuesta');
    const p4 = '573001110004@c.us';
    owner.length = 0;
    script = ['throw'];
    r = await turn(p4, 'hola', {});
    check(/Bri/.test(r.reply) && owner.some((t) => /IA sin servicio/.test(t)), 'IA caída: respuesta segura y aviso a Bri');

    const p5 = '573001110005@c.us';
    const s5 = {};
    owner.length = 0;
    r = await turn(p5, 'quiero hablar con una persona', s5);
    check(s5.phase === PHASE.WAITING_HUMAN && owner.length === 1, '"hablar con una persona": pasa a Bri sin gastar IA');

    const p6 = '573001110006@c.us';
    const s6 = {};
    owner.length = 0;
    script = [
        { accion: 'no_sabe', respuesta: 'Déjame confirmarlo con Bri y ya te cuento 🙏', pregunta_sin_respuesta: '¿hay parqueadero?' },
        { accion: 'no_sabe', respuesta: 'Eso también lo confirmo con Bri 🙏', pregunta_sin_respuesta: '¿y duchas?' }
    ];
    await turn(p6, 'hay parqueadero?', s6);
    check(owner.some((t) => /No supe responder esto/.test(t) && /Conversación:/.test(t) && /lo aprendo/.test(t)), 'lo que no sabe le llega a Bri con la conversación (y que lo aprende)');
    await turn(p6, 'y duchas?', s6);
    check(s6.phase === PHASE.WAITING_HUMAN, 'a la segunda vez sin poder resolver, pasa a Bri');

    // ---------------------------------------------------------------------------------------------------------------
    console.log('\n8) Se enciende solo donde toca');
    agent._setDeps(null);
    const registry = require('./handlers/agent/agentRegistry');
    const settings = require('./services/settingsStore');
    const fromPanel = settings.aiEnabled();
    process.env.PILATES_AI_AGENT = '1';
    check(fromPanel === false || registry.active() === agent, 'PILATES_AI_AGENT=1 en pilates_clientas enciende el agente');
    process.env.BUSINESS_KEY = 'heladeria';
    check(registry.active() !== agent, 'en otro negocio no se enciende');
    process.env.BUSINESS_KEY = 'pilates_clientas';
    check(agent.shouldPresentRules() === false, 'sin presentador de carrito');

    console.log(`\nResultado: ${passed} pasaron, ${failed} fallaron`);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* nada */ }
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
