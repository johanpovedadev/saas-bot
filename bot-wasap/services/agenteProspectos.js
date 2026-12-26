'use strict';

/**
 * AGENTE DE PROSPECTOS del 313 (Johan, 20 dic 2026: "ponte a tareas en ello").
 *
 * En fácil: cuando alguien que vio un video de Lion le escribe al 313, este agente le contesta como lo haría Johan:
 * corto, amable, una pregunta a la vez. Le pregunta qué negocio tiene y cómo maneja hoy las citas, y le ofrece una
 * demo de 15 minutos con Johan (dos opciones de día y hora). Si la persona deja de contestar, a los 2 días le vuelve a
 * escribir UNA vez con algo de valor. Si acuerdan la demo, si la persona pide hablar con Johan, si se molesta o si el
 * agente no está seguro, le avisa a Johan por Telegram y se queda callado en ese chat.
 *
 * Hasta el pago (Johan, 20 dic 2026: "desde que el lead entra… hasta que yo simplemente llegara a validar que ya
 * pagaron"): después de la hora de la demo, el agente le pregunta qué le pareció y le ofrece el piloto (el texto de
 * PROSPECTOS_PILOTO, tal cual). Si dice que sí, le manda los datos de pago (PROSPECTOS_PAGO, tal cual) y le pide el
 * comprobante. Cuando llega el comprobante, le dice que Johan lo revisa y le avisa a Johan para que él valide. El agente
 * NUNCA confirma un pago ni inventa precios o cuentas: si esas dos variables están vacías, le pasa el chat a Johan.
 *
 * Qué NO hace (a propósito):
 *  - No le habla a nadie que ya tenía chat con el 313 (amigos, clientes, la tienda): solo conversaciones NUEVAS.
 *  - No le habla a quien la IA no ve como prospecto del agente de WhatsApp (una reparación, un Mac, un saludo suelto).
 *  - No da precios ni manda enlaces. No dice que es humano: si le preguntan si es un bot, dice que sí.
 *  - Si Johan escribe en un chat, ese chat queda de Johan: el agente no vuelve a escribir ahí.
 *  - Apagado por defecto: solo corre con PROSPECTOS_AGENTE=1.
 *
 * Técnico: máquina de estados por chat (nuevo → conversando → demo / pasado a Johan / frío), con la IA decidiendo el
 * contenido (qué entendió, qué responder, si ya hay acuerdo) y el código poniendo los límites (horario, pausas,
 * freno bot contra bot, validación del texto, tope de mensajes). Todo inyectado (IA, envío, reloj) para probarlo con
 * IA simulada. Para recordarlo: "la IA piensa, el código pone la cerca".
 */

const fs = require('fs');
const path = require('path');
const loopGuard = require('./botLoopGuard');

const MIN = 60 * 1000;
const HORA = 60 * MIN;

// Estados de un chat. Los "finales" no vuelven a recibir mensajes del agente.
const FINALES = new Set(['viejo', 'no_es', 'johan', 'pasado', 'pago_por_validar']);
// Etapas en las que, si la persona deja de contestar, se le hace el seguimiento.
const SEGUIBLES = new Set(['conversando', 'post_demo', 'pago']);
const ETAPA = {
    nuevo: 'primer mensaje',
    conversando: 'conversando para acordar la demo',
    demo: 'demo ya acordada',
    post_demo: 'después de la demo, ya le ofreciste el piloto',
    pago: 'ya le mandaste los datos de pago, esperas el comprobante'
};

function lista(v) {
    return String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
}
function num(v, d) {
    return v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v);
}
function soloDigitos(jid) {
    return String(jid || '').split('@')[0].replace(/\D/g, '');
}

// Mejora aprobada por Johan el 26 dic 2026: lo primero que se pregunta es quién contesta cuando está atendiendo, para que
// el dueño cuente su problema antes de oír del agente. Unisex: "atendiendo a alguien" sirve para barbería o estética.
const PREGUNTA_GUIA = 'Cuando estás atendiendo a alguien y entra un mensaje, ¿quién lo contesta?';

/** Lee el texto de la guía. Si no existe o está vacío, devuelve '' (y el agente sigue el flujo normal con la IA). */
function leerGuia(file) {
    try { return fs.readFileSync(file, 'utf8').trim(); } catch (_) { return ''; }
}

/** ¿El mensaje pide la guía? (GUÍA, guia, "quiero la guía"…; el enlace del privado ya trae el texto "GUÍA"). */
function pideGuia(text) {
    return /(^|[^a-z0-9áéíóúñ])gu[ií]a([^a-z0-9áéíóúñ]|$)/i.test(String(text || ''));
}

function agenteConfig(env = process.env) {
    return {
        // Cómo arranca la PRIMERA vez. Después manda el interruptor de Lion Platform, que se guarda en el almacén
        // (data/prospectos_agente_313.json) y sobrevive reinicios: si Johan lo apagó allá, un reinicio no lo prende.
        enabled: env.PROSPECTOS_AGENTE === '1',
        // Lo que Johan propone para la demo. La IA ofrece dos opciones de aquí; Johan confirma la hora exacta.
        horariosDemo: String(env.PROSPECTOS_HORARIOS_DEMO || 'lunes a viernes entre 7:00 y 8:30 p. m., o sábado entre 9:00 a. m. y 12:00 m.'),
        // Palabra que los videos piden escribir ("escríbeme AGENTE"). Ayuda a la IA a reconocer a quien viene del video.
        palabras: lista(env.PROSPECTOS_PALABRAS || 'agente,lion,video,citas,bot,fundador'),
        ignorar: new Set(lista(env.PROSPECTOS_IGNORAR || env.ESCUCHA_IGNORAR || '573138777115').map((x) => x.replace(/\D/g, ''))),
        seguimientoHoras: num(env.PROSPECTOS_SEGUIMIENTO_HORAS, 48),
        maxSeguimientos: num(env.PROSPECTOS_MAX_SEGUIMIENTOS, 1),
        maxRespuestas: num(env.PROSPECTOS_MAX_RESPUESTAS, 20),
        // Espera antes de contestar (como una persona que agarra el celular), y para juntar varios mensajes seguidos.
        esperaMinSeg: num(env.PROSPECTOS_ESPERA_MIN_SEG, 25),
        esperaMaxSeg: num(env.PROSPECTOS_ESPERA_MAX_SEG, 70),
        // Horario para contestar (Bogotá). Fuera de él, contesta a la mañana siguiente.
        contestaDesde: num(env.PROSPECTOS_CONTESTA_DESDE, 7 * 60),
        contestaHasta: num(env.PROSPECTOS_CONTESTA_HASTA, 21 * 60 + 30),
        // Horario del seguimiento (lunes a sábado). Nunca un domingo ni de noche.
        seguimientoDesde: num(env.PROSPECTOS_SEGUIMIENTO_DESDE, 9 * 60),
        seguimientoHasta: num(env.PROSPECTOS_SEGUIMIENTO_HASTA, 18 * 60 + 30),
        // Hasta el pago. Johan los escribe en ~/lion-stack/.env; el agente los manda TAL CUAL, nunca los inventa.
        // Vacíos = cuando la persona quiere arrancar, el chat pasa a Johan.
        piloto: String(env.PROSPECTOS_PILOTO || '').replace(/\\n/g, '\n').trim(),
        pago: String(env.PROSPECTOS_PAGO || '').replace(/\\n/g, '\n').trim(),
        // Horas después de la hora de la demo para preguntar qué le pareció.
        postDemoHoras: num(env.PROSPECTOS_POST_DEMO_HORAS, 2),
        // Flujo GUÍA (Johan, 20 dic 2026): quien llega escribiendo GUÍA (desde el comentario en redes) recibe la guía tal
        // cual, y enseguida la pregunta de "estamos mejorando el producto". Sin archivo de guía, sigue el flujo normal.
        guia: leerGuia(env.PROSPECTOS_GUIA_PATH || path.join(__dirname, '..', 'config', 'guia_agente_citas.txt')),
        preguntaGuia: String(env.PROSPECTOS_PREGUNTA_GUIA || PREGUNTA_GUIA),
        // Modo de prueba: si trae números, el agente SOLO les contesta a esos (los demás chats nuevos ni se tocan).
        soloNumeros: new Set(lista(env.PROSPECTOS_SOLO_NUMEROS).map((x) => x.replace(/\D/g, '')).filter(Boolean)),
        storePath: env.PROSPECTOS_STORE_PATH || path.join(__dirname, '..', 'data', 'prospectos_agente.json'),
        label: env.LION_READONLY_BOT_NAME || '313'
    };
}

// ---- Reloj de Bogotá (UTC-5 fijo) -----------------------------------------------------------------------------------

function bogota(ms) {
    const d = new Date(ms - 5 * HORA);
    return { dia: d.getUTCDay(), minutos: d.getUTCHours() * 60 + d.getUTCMinutes(), fecha: d.toISOString().slice(0, 10) };
}

/** Primer momento >= ms que cae dentro de [desde, hasta) en un día permitido. */
function siguienteVentana(ms, desde, hasta, diaPermitido = () => true) {
    let t = ms;
    for (let i = 0; i < 9; i++) {
        const b = bogota(t);
        if (diaPermitido(b.dia)) {
            if (b.minutos >= desde && b.minutos < hasta) return t;
            if (b.minutos < desde) return t + (desde - b.minutos) * MIN;
        }
        // al día siguiente a las 00:00 de Bogotá
        t = t + (24 * 60 - b.minutos) * MIN;
        t -= t % MIN;
    }
    return t;
}

const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

// ---- Almacén (JSON en data/, dentro del servidor) -------------------------------------------------------------------

function fileStore(file) {
    let cache = null;
    return {
        load() {
            if (cache) return cache;
            try { cache = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { cache = {}; }
            return cache;
        },
        save(data) {
            cache = data;
            fs.mkdirSync(path.dirname(file), { recursive: true });
            const tmp = `${file}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
            fs.renameSync(tmp, file);
        }
    };
}

function memoryStore(initial = {}) {
    let data = initial;
    return { load: () => data, save: (d) => { data = d; } };
}

// ---- Lo que el agente le dice a la IA -------------------------------------------------------------------------------

const OFERTA = [
    'Johan Poveda (Bogotá) implementa agentes de WhatsApp para negocios que trabajan con CITAS (estética, uñas, barberías,',
    'odontología, pilates, yoga, fisioterapia, psicología, veterinarias…): el agente responde a cualquier hora, agenda,',
    'confirma un día antes y le pasa a la dueña lo que no sabe. Johan lo deja funcionando con cada negocio, paso a paso',
    '(no es un curso). Ya funciona en un estudio de pilates de Bogotá. Este mismo chat es un ejemplo de cómo responde.'
].join(' ');

function formatearHistorial(historial) {
    return (historial || []).slice(-20).map((m) => `${m.fromMe ? 'Tú' : 'Persona'}: ${String(m.text || '').replace(/\s+/g, ' ').slice(0, 500)}`).join('\n');
}

/**
 * Arma la instrucción para la IA. `modo` = 'responder' (llegó un mensaje) o 'seguimiento' (no contestó en 2 días).
 * La IA devuelve SOLO un JSON con lo que entendió y lo que va a decir.
 */
function armarPrompt({ historial, estado, modo, cfg, ahora }) {
    const b = bogota(ahora);
    const nuevo = !estado || !estado.estado || estado.estado === 'nuevo';
    const etapa = (estado && estado.estado) || 'nuevo';
    const base = [
        'Eres el agente de WhatsApp de Johan en su número 313 (Bogotá, Colombia). Escribes como Johan: español de Colombia,',
        'cercano, natural, frases cortas (máximo 3 líneas por mensaje), un emoji como mucho (🦁 está bien). Nada de textos largos.',
        '',
        `QUÉ OFRECE JOHAN: ${OFERTA}`,
        '',
        `HOY: ${DIAS[b.dia]} ${b.fecha}, son las ${String(Math.floor(b.minutos / 60)).padStart(2, '0')}:${String(b.minutos % 60).padStart(2, '0')} en Bogotá.`,
        `HORARIOS PARA LA DEMO (15 minutos por videollamada o llamada con Johan): ${cfg.horariosDemo}`,
        '',
        'TU OBJETIVO: entender qué negocio tiene la persona y cómo le llegan hoy las citas, y ACORDAR una demo de 15 minutos con Johan.',
        'Cómo:',
        '1. Saluda corto y pregunta qué negocio tiene (si ya lo dijo, no lo vuelvas a preguntar).',
        '2. Haz UNA pregunta a la vez sobre su situación: quién contesta hoy el WhatsApp, si se le quedan mensajes sin responder (de noche, mientras atiende), cuántas citas maneja.',
        '3. Cuando ya sepas su negocio y su dolor, ofrece la demo con DOS opciones concretas de día y hora tomadas de los horarios de la demo, a partir de mañana. Explica en una frase qué verá: el agente respondiendo con SU negocio.',
        '4. Cuando la persona elija una opción (o proponga otra dentro de los horarios), confírmale corto que Johan le escribe para confirmar, y marca demo.acordada = true.',
        '',
        'REGLAS:',
        '- NUNCA des precios ni cifras de dinero. Si pregunta cuánto vale: el valor depende de lo que necesite su negocio y en la demo Johan le muestra opciones; luego sigue con tu pregunta.',
        '- NUNCA mandes enlaces ni números de teléfono. No inventes clientes, cifras ni resultados.',
        '- No te presentes como "asistente virtual". Pero si te preguntan si eres un bot o una persona, di la verdad: eres el agente de Johan, justo el tipo de agente que él deja en los negocios.',
        '- Adapta el tono a cómo escribe la persona; si escribe con errores, entiende lo que quiere decir. Unisex: no asumas si es hombre o mujer.',
        '- Si la persona pide hablar con Johan, se molesta, quiere algo que no es el agente de WhatsApp (una reparación, comprar un equipo, otra cosa), o no sabes qué contestar: accion = "pasar_a_johan" y en respuesta una frase corta diciendo que Johan le escribe hoy mismo.',
        '- Termina siempre buscando un acuerdo concreto (una pregunta que lleve al siguiente paso), nunca "cualquier cosa me avisas".'
    ];
    if (nuevo) {
        base.push(
            '',
            'ES UN CHAT NUEVO: primero decide si la persona es un PROSPECTO del agente de WhatsApp.',
            `- "si": muestra interés en el agente, un bot, automatizar su WhatsApp, agendar citas de su negocio, o menciona el video, a Lion o escribe una de estas palabras de los videos: ${cfg.palabras.join(', ')}.`,
            '- "no": es otra cosa (un amigo, un cliente de la tienda de tecnología, una reparación, un Mac, publicidad, un número equivocado). Entonces respuesta vacía y accion "callar".',
            '- "no_se": no se puede saber (por ejemplo solo "hola", "info" o un audio sin contexto). Entonces respuesta vacía y accion "callar": Johan lo revisa.'
        );
    }
    if (estado && estado.guiaEnviada) {
        base.push('', 'YA LE MANDASTE LA GUÍA GRATIS (los 3 mensajes para que no lo dejen plantado) y le preguntaste quién contesta los mensajes cuando está atendiendo (arriba). No la vuelvas a mandar. Escucha su respuesta: es su problema, contado por él. Si no sabes su negocio, pregúntalo. Una pregunta a la vez, hasta acordar la demo.');
    }
    base.push('', `ETAPA DE ESTE CHAT: ${ETAPA[etapa] || etapa}${estado && estado.negocio ? `. Negocio: ${estado.negocio}` : ''}${estado && estado.demo ? `. Demo: ${estado.demo}` : ''}${etapa === 'post_demo' || etapa === 'pago' ? `. Piloto ya ofrecido: ${estado && estado.pilotoOfrecido ? 'sí' : 'no'}` : ''}.`);
    if (modo === 'post_demo') base.push('YA PASÓ LA HORA DE LA DEMO: escríbele para saber qué le pareció.');
    if (etapa === 'demo' && modo !== 'post_demo') {
        base.push('La demo ya está acordada. Contesta corto lo que pregunte y recuérdale la demo. Si quiere cambiar la hora o cancelarla: accion "pasar_a_johan". No ofrezcas nada más todavía.');
    }
    if (modo === 'post_demo' || etapa === 'post_demo' || etapa === 'pago') {
        base.push(
            '',
            'DESPUÉS DE LA DEMO (hasta el pago):',
            cfg.piloto
                ? '- Si aún no le has ofrecido el piloto: pregúntale corto qué le pareció la demo y ofrécele arrancar el piloto. accion = "ofrecer_piloto" (el programa manda después el texto exacto del piloto con su valor; tú NO escribas precios).'
                : '- Todavía no hay oferta de piloto configurada: pregúntale qué le pareció y, si quiere arrancar, accion = "pasar_a_johan" con una frase de que Johan le manda los detalles.',
            '- Si ya le ofreciste el piloto y dice que sí, quiere arrancar o pregunta cómo pagar: accion = "enviar_pago" y en respuesta una frase corta como "Listo, te dejo los datos para el pago" (el programa manda los datos exactos; tú NO escribas números de cuenta ni valores).',
            '- Si ya tiene los datos de pago y manda el comprobante (una imagen, un documento) o dice que ya pagó: accion = "comprobante" y en respuesta algo como "¡Gracias! Johan lo revisa y te confirma". NUNCA digas que el pago está confirmado o aprobado: eso solo lo hace Johan.',
            '- Si tiene dudas, contéstalas corto y vuelve a la pregunta. Si dice que no o que más adelante: respeta, despídete amable (sin insistir) y accion = "cerrar".'
        );
    }
    if (modo === 'seguimiento') {
        base.push(
            '',
            `SEGUIMIENTO: la persona dejó de contestar hace ${cfg.seguimientoHoras} horas. Escribe UN mensaje corto para retomarla que lleve algo de VALOR`,
            '(por ejemplo: cómo le respondería el agente a una clienta de SU negocio a las 9 de la noche, o una pregunta sobre su temporada o su hora pico).',
            'No escribas solo "¿cómo vas?" ni hagas sentir mal a la persona. Termina con una pregunta fácil de contestar o con las dos opciones de demo.'
        );
    }
    base.push(
        '',
        'CONVERSACIÓN HASTA AHORA (la última línea es lo más reciente):',
        formatearHistorial(historial) || '(vacía)',
        '',
        'Devuelve EXCLUSIVAMENTE un JSON válido, sin texto antes ni después:',
        '{"es_prospecto":"si"|"no"|"no_se","accion":"responder"|"pasar_a_johan"|"callar"|"ofrecer_piloto"|"enviar_pago"|"comprobante"|"cerrar","respuesta":"<lo que le escribes, o vacío>",',
        '"negocio":"<tipo de negocio si ya lo sabes, o vacío>","demo":{"acordada":true|false,"cuando":"<día y hora acordados en palabras, o vacío>","fecha_hora":"<la misma fecha y hora en formato 2026-12-22T19:00, hora de Bogotá, o vacío>"},',
        '"motivo":"<en pocas palabras por qué decidiste eso>"}'
    );
    return base.join('\n');
}

// ---- Revisión del texto antes de mandarlo (la cerca) ----------------------------------------------------------------

/** Motivo para NO mandar el texto (corto), o null si está bien. */
function motivoParaNoMandar(text) {
    const t = String(text || '').trim();
    if (t.length < 2) return 'respuesta vacía';
    if (t.length > 600) return 'respuesta muy larga';
    if (/https?:|www\.|\.com\b|\.co\b|wa\.me|bit\.ly/i.test(t)) return 'trae un enlace';
    if (/\$\s?\d|\bCOP\b|\bUSD\b|\d+\s?mil\b|mil pesos|mill[oó]n|\bluca/i.test(t)) return 'trae un precio';
    if (/[{}<>]|\bTODO\b|XXX/.test(t)) return 'plantilla sin llenar';
    if (/\b3\d{2}[\s.-]?\d{3}[\s.-]?\d{4}\b/.test(t)) return 'trae un número de teléfono';
    if (/asistente virtual/i.test(t)) return 'se presenta como asistente virtual';
    if (/\bsoy (una persona|humano|humana|johan)\b/i.test(t)) return 'dice que es una persona';
    if (/pago (confirmado|aprobado|recibido y confirmado)|confirm(o|amos) (el|tu) pago|ya qued[oó] (pagado|activo)/i.test(t)) return 'da por confirmado un pago';
    return null;
}

function leerJson(raw) {
    if (raw && typeof raw === 'object') return raw;
    let s = String(raw || '').trim();
    if (s.startsWith('```')) s = s.replace(/^```(json)?/i, '').replace(/```$/, '').trim();
    try { return JSON.parse(s); } catch (_) { return null; }
}

/** "2026-12-22T19:00" (hora de Bogotá) → milisegundos, o null si no se entiende. */
function horaBogota(v) {
    const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})/.exec(String(v || '').trim());
    if (!m) return null;
    const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] + 5, +m[5]);
    return Number.isFinite(ms) ? ms : null;
}

function normalizarDecision(raw) {
    const d = leerJson(raw);
    if (!d || typeof d !== 'object') return null;
    const es = ['si', 'no', 'no_se'].includes(d.es_prospecto) ? d.es_prospecto : 'no_se';
    const accion = ['responder', 'pasar_a_johan', 'callar', 'ofrecer_piloto', 'enviar_pago', 'comprobante', 'cerrar'].includes(d.accion) ? d.accion : 'callar';
    const demo = d.demo && typeof d.demo === 'object' ? d.demo : {};
    return {
        esProspecto: es,
        accion,
        respuesta: String(d.respuesta || '').trim().replace(/^["“]|["”]$/g, ''),
        negocio: String(d.negocio || '').trim().slice(0, 80),
        demoAcordada: demo.acordada === true,
        demoCuando: String(demo.cuando || '').trim().slice(0, 120),
        demoEn: horaBogota(demo.fecha_hora),
        motivo: String(d.motivo || '').trim().slice(0, 200)
    };
}

function prettyPhone(jid) {
    const d = soloDigitos(jid);
    return d.startsWith('57') && d.length === 12 ? `+57 ${d.slice(2, 5)} ${d.slice(5, 8)} ${d.slice(8)}` : `+${d}`;
}
function corto(text, n = 160) {
    const s = String(text || '').replace(/\s+/g, ' ').trim();
    return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

// ---- El agente ------------------------------------------------------------------------------------------------------

/**
 * @param {object} cfg   salida de agenteConfig
 * @param {object} deps  {
 *   ai(prompt) => Promise<objeto|texto JSON|null>,  // la IA (real o simulada)
 *   send(phone, text) => Promise<{key:{id}}>,       // manda por Evolution
 *   history(phone) => [{fromMe, text, timestamp}],  // historial del chat (el de la escucha)
 *   alert(text) => Promise<boolean>,                // aviso a Johan (Telegram)
 *   store, now() => ms, random() => [0,1)
 * }
 */
function createAgenteProspectos(cfg, deps = {}) {
    const now = deps.now || (() => Date.now());
    const random = deps.random || Math.random;
    const store = deps.store || memoryStore();
    const alert = deps.alert || (async () => false);
    const guardCtx = {};
    let ocupado = false;

    // ---- Interruptor (Lion Platform, 23 dic 2026) ----
    function prendido() {
        const d = store.load() || {};
        return typeof d.prendido === 'boolean' ? d.prendido : cfg.enabled === true;
    }
    function prender(on, quien = 'lion-platform') {
        const d = datos();
        d.prendido = on === true;
        d.interruptor = { por: String(quien || '').slice(0, 80), en: new Date(now()).toISOString() };
        store.save(d);
        return prendido();
    }
    function resumen() {
        const cuenta = {};
        for (const st of Object.values(datos().chats || {})) {
            const e = (st && st.estado) || 'nuevo';
            cuenta[e] = (cuenta[e] || 0) + 1;
        }
        return cuenta;
    }

    function datos() {
        const d = store.load() || {};
        if (!d.chats) d.chats = {};
        return d;
    }
    function guardar(d) {
        store.save(d);
    }
    async function avisar(texto) {
        try { return !!(await alert(texto)); } catch (_) { return false; }
    }

    function fijarEstado(d, phone, cambios) {
        d.chats[phone] = { ...(d.chats[phone] || {}), ...cambios, actualizado: now() };
        return d.chats[phone];
    }

    /** Recibe una acción del escucha ({kind:'message', phone, fromMe, text, id}). */
    async function onMessage(a) {
        if (!prendido() || !a || a.kind !== 'message' || !a.phone) return null;
        if (cfg.ignorar.has(soloDigitos(a.phone))) return null;
        if (cfg.soloNumeros.size && !cfg.soloNumeros.has(soloDigitos(a.phone))) return null;
        const d = datos();
        const st = d.chats[a.phone];

        if (a.fromMe) {
            // ¿Es un mensaje que mandó el agente (el eco de Evolution)? Entonces no es Johan.
            if (st && Array.isArray(st.enviados) && a.id && st.enviados.includes(a.id)) return 'eco';
            if (st && st.enviando && String(a.text || '').trim() === String(st.enviando).trim()) return 'eco';
            // Con la demo acordada es normal que Johan escriba (confirmar la hora): se anota y el agente no se mete,
            // pero el chat no pasa a ser suyo todavía. Si Johan escribe después de la hora de la demo, ahí sí es suyo.
            if (st && st.estado === 'demo') {
                fijarEstado(d, a.phone, { johanUltimo: now(), pendiente: false });
                guardar(d);
                return 'johan-demo';
            }
            // Johan escribió en el chat: desde ya es suyo (también si fue él quien escribió primero).
            if (!st || !FINALES.has(st.estado)) {
                fijarEstado(d, a.phone, { estado: 'johan', pendiente: false, motivo: 'Johan escribió en el chat' });
                guardar(d);
            }
            return 'johan';
        }

        if (st && FINALES.has(st.estado)) return st.estado;
        // Demo acordada y Johan ya está hablando con la persona: el agente no se mete hasta después de la demo.
        if (st && st.estado === 'demo' && st.johanUltimo) {
            fijarEstado(d, a.phone, { ultimoCliente: now() });
            guardar(d);
            return 'johan-habla';
        }

        // Chat que ya existía antes (hay mensajes anteriores a este): no es una conversación nueva del video.
        if (!st) {
            const hist = (deps.history ? deps.history(a.phone) : []) || [];
            const anteriores = hist.filter((m) => !(m && !m.fromMe && String(m.text || '') === String(a.text || '')));
            if (anteriores.length) {
                fijarEstado(d, a.phone, { estado: 'viejo', motivo: 'ya tenía chat con el 313' });
                guardar(d);
                return 'viejo';
            }
        }

        const freno = loopGuard.onIncoming(guardCtx, a.phone, a.text, now());
        if (freno.block) {
            const ya = st && st.estado === 'pasado';
            fijarEstado(d, a.phone, { estado: 'pasado', pendiente: false, motivo: `freno: ${freno.reason}` });
            guardar(d);
            if (!ya) await avisar(`🛑 Agente de prospectos: dejé de contestarle a ${prettyPhone(a.phone)} porque ${freno.reason}. Revísalo tú.`);
            return 'freno';
        }

        const espera = (cfg.esperaMinSeg + Math.floor(random() * Math.max(1, cfg.esperaMaxSeg - cfg.esperaMinSeg))) * 1000;
        const cuando = siguienteVentana(now() + espera, cfg.contestaDesde, cfg.contestaHasta);
        fijarEstado(d, a.phone, {
            estado: st && st.estado ? (st.estado === 'frio' ? (st.etapaAntes || 'conversando') : st.estado) : 'nuevo',
            pendiente: true,
            responderEn: cuando,
            ultimoCliente: now(),
            pidioGuia: !!((st && st.pidioGuia) || ((!st || st.estado === 'nuevo') && pideGuia(a.text))),
            seguimientoEn: null,
            seguimientos: 0
        });
        guardar(d);
        return 'pendiente';
    }

    async function mandar(d, phone, st, texto) {
        const g = loopGuard.beforeSend(guardCtx, phone, now());
        if (!g.allow) {
            fijarEstado(d, phone, { estado: 'pasado', pendiente: false, motivo: `freno: ${g.reason}` });
            guardar(d);
            await avisar(`🛑 Agente de prospectos: no le mandé nada a ${prettyPhone(phone)} (${g.reason}). Revísalo tú.`);
            return false;
        }
        fijarEstado(d, phone, { enviando: texto });
        guardar(d);
        let res;
        try {
            res = await deps.send(phone, texto);
        } catch (e) {
            fijarEstado(d, phone, { enviando: null, estado: 'pasado', pendiente: false, motivo: `error al mandar: ${e.message}` });
            guardar(d);
            await avisar(`⚠️ Agente de prospectos: no pude mandarle el mensaje a ${prettyPhone(phone)} (${corto(e.message, 80)}). Respóndele tú.\nIba a decir: «${corto(texto)}»`);
            return false;
        }
        const id = res && res.key && res.key.id;
        const cur = d.chats[phone] || {};
        fijarEstado(d, phone, {
            enviando: null,
            enviados: [...(cur.enviados || []), ...(id ? [id] : [])].slice(-40),
            respuestas: (cur.respuestas || 0) + 1,
            ultimoAgente: now()
        });
        guardar(d);
        return true;
    }

    function programarSeguimiento(st) {
        const base = (st.ultimoAgente || now()) + cfg.seguimientoHoras * HORA + Math.floor(random() * 90) * MIN;
        return siguienteVentana(base, cfg.seguimientoDesde, cfg.seguimientoHasta, (dia) => dia !== 0);
    }

    /** Primer turno de quien escribió GUÍA: manda la guía tal cual y la pregunta de su negocio. Sin IA. */
    async function turnoGuia(d, phone) {
        const quien = prettyPhone(phone);
        fijarEstado(d, phone, { estado: 'conversando', pendiente: false, guiaEnviada: true });
        guardar(d);
        if (!(await mandar(d, phone, d.chats[phone], cfg.guia))) return 'error';
        if (!(await mandar(d, phone, d.chats[phone], cfg.preguntaGuia))) return 'error';
        fijarEstado(d, phone, { seguimientoEn: programarSeguimiento(d.chats[phone]) });
        guardar(d);
        await avisar(`📩 Agente de prospectos: ${quien} pidió la GUÍA. Se la mandé y le pregunté qué negocio maneja y qué le complica.`);
        return 'guia';
    }

    async function turno(d, phone, modo) {
        const st = d.chats[phone];
        if (modo === 'responder' && st.estado === 'nuevo' && st.pidioGuia && !st.guiaEnviada && cfg.guia) return turnoGuia(d, phone);
        const marca = st.ultimoCliente;
        const historial = (deps.history ? deps.history(phone) : []) || [];
        let decision = null;
        try {
            decision = normalizarDecision(await deps.ai(armarPrompt({ historial, estado: st, modo, cfg, ahora: now() })));
        } catch (_) {
            decision = null;
        }
        // Mientras la IA pensaba pudo cambiar el chat: si Johan escribió, ya es suyo; si la persona mandó otro mensaje,
        // esta respuesta quedó vieja y se vuelve a pensar con todo (nunca se contesta a medias).
        const ahoraSt = d.chats[phone];
        if (FINALES.has(ahoraSt.estado)) return 'cambio';
        if (ahoraSt.ultimoCliente !== marca) return 'reintento';
        const ultimo = [...historial].reverse().find((m) => m && !m.fromMe);
        const quien = prettyPhone(phone);

        if (!decision) {
            fijarEstado(d, phone, { estado: 'pasado', pendiente: false, motivo: 'la IA no respondió' });
            guardar(d);
            await avisar(`⚠️ Agente de prospectos: no pude pensar la respuesta para ${quien}. Respóndele tú.\nÚltimo mensaje: «${corto(ultimo && ultimo.text)}»`);
            return 'sin-ia';
        }

        if (st.estado === 'nuevo' && decision.esProspecto !== 'si') {
            fijarEstado(d, phone, { estado: 'no_es', pendiente: false, motivo: decision.motivo || decision.esProspecto });
            guardar(d);
            if (decision.esProspecto === 'no_se') {
                await avisar(`🤔 Agente de prospectos: ${quien} escribió y no supe si viene por el agente, así que no le contesté.\n«${corto(ultimo && ultimo.text)}»\nRespóndele tú.`);
            }
            return decision.esProspecto === 'no' ? 'no-es' : 'no-se';
        }

        if (decision.accion === 'callar') {
            // En una conversación ("gracias, lo pienso"): no contesta y queda el seguimiento de 48 h. En un seguimiento:
            // la IA vio que no vale la pena insistir, así que el chat queda frío sin escribir.
            let cambios = modo === 'seguimiento'
                ? { estado: 'frio', etapaAntes: st.estado, seguimientoEn: null }
                : { seguimientoEn: st.ultimoAgente ? programarSeguimiento(st) : null };
            if (modo === 'post_demo') cambios = { estado: 'post_demo', seguimientoEn: programarSeguimiento({ ultimoAgente: now() }) };
            fijarEstado(d, phone, { pendiente: false, negocio: decision.negocio || st.negocio || '', ...cambios });
            guardar(d);
            return 'callar';
        }

        if ((st.respuestas || 0) >= cfg.maxRespuestas) decision.accion = 'pasar_a_johan';
        // Sin oferta o sin datos de pago configurados, el agente no improvisa: le pasa el chat a Johan.
        let faltaConfig = '';
        if (decision.accion === 'ofrecer_piloto' && !cfg.piloto) faltaConfig = 'quiere saber del piloto y no tengo la oferta configurada (PROSPECTOS_PILOTO)';
        if (decision.accion === 'enviar_pago' && !cfg.pago) faltaConfig = 'quiere arrancar el piloto y no tengo los datos de pago configurados (PROSPECTOS_PAGO)';
        if (faltaConfig) {
            decision.accion = 'pasar_a_johan';
            decision.motivo = faltaConfig;
            decision.respuesta = '¡Qué bien! Johan te escribe hoy mismo con los detalles para arrancar 🙌';
        }
        const yaHayDemo = ['demo', 'post_demo', 'pago'].includes(st.estado);

        const malo = motivoParaNoMandar(decision.respuesta);
        if (malo) {
            fijarEstado(d, phone, { estado: 'pasado', pendiente: false, motivo: `no mandé: ${malo}` });
            guardar(d);
            await avisar(`✋ Agente de prospectos: no le mandé la respuesta a ${quien} porque ${malo}. Respóndele tú.\nÚltimo mensaje: «${corto(ultimo && ultimo.text)}»`);
            return 'bloqueado';
        }

        if (st.estado === 'nuevo') fijarEstado(d, phone, { estado: 'conversando' });
        fijarEstado(d, phone, { pendiente: false, negocio: decision.negocio || st.negocio || '' });
        const ok = await mandar(d, phone, d.chats[phone], decision.respuesta);
        if (!ok) return 'error';

        const negocio = d.chats[phone].negocio ? ` (${d.chats[phone].negocio})` : '';
        if (decision.demoAcordada && !yaHayDemo) {
            fijarEstado(d, phone, { estado: 'demo', demo: decision.demoCuando || 'por confirmar', demoEn: decision.demoEn, seguimientoEn: null });
            guardar(d);
            const despues = decision.demoEn
                ? `Después de la demo le pregunto qué le pareció y le ofrezco el piloto${cfg.piloto ? '' : ' (aún no tengo la oferta configurada: si quiere arrancar, te lo paso)'}.`
                : 'No entendí la hora exacta, así que después de la demo sigues tú.';
            await avisar(`📅 Agente de prospectos: ${quien}${negocio} quiere la demo: ${decision.demoCuando || 'día por confirmar'}\nConfírmale tú la hora. ${despues}`);
            return 'demo';
        }
        if (decision.accion === 'ofrecer_piloto') {
            const ok2 = await mandar(d, phone, d.chats[phone], cfg.piloto);
            if (!ok2) return 'error';
            fijarEstado(d, phone, { estado: 'post_demo', pilotoOfrecido: true, seguimientos: 0, seguimientoEn: programarSeguimiento(d.chats[phone]) });
            guardar(d);
            return 'piloto';
        }
        if (decision.accion === 'enviar_pago') {
            const ok2 = await mandar(d, phone, d.chats[phone], `${cfg.pago}\n\nCuando pagues, me mandas el comprobante por aquí 🙌`);
            if (!ok2) return 'error';
            fijarEstado(d, phone, { estado: 'pago', seguimientos: 0, seguimientoEn: programarSeguimiento(d.chats[phone]) });
            guardar(d);
            await avisar(`💳 Agente de prospectos: ${quien}${negocio} quiere arrancar el piloto. Le mandé los datos de pago y le pedí el comprobante.`);
            return 'pago';
        }
        if (decision.accion === 'comprobante') {
            fijarEstado(d, phone, { estado: 'pago_por_validar', seguimientoEn: null });
            guardar(d);
            await avisar(`💰 Agente de prospectos: ${quien}${negocio} mandó el comprobante de pago.\nRevísalo tú en el WhatsApp y confírmale. Yo no le confirmé nada.\nÚltimo mensaje: «${corto(ultimo && ultimo.text)}»`);
            return 'comprobante';
        }
        if (decision.accion === 'cerrar') {
            fijarEstado(d, phone, { estado: 'frio', etapaAntes: d.chats[phone].estado, seguimientoEn: null });
            guardar(d);
            await avisar(`👋 Agente de prospectos: ${quien}${negocio} dijo que no o que más adelante. Me despedí y no le vuelvo a escribir.\nÚltimo mensaje: «${corto(ultimo && ultimo.text)}»`);
            return 'cerrado';
        }
        if (decision.accion === 'pasar_a_johan') {
            fijarEstado(d, phone, { estado: 'pasado', motivo: decision.motivo || 'pasar a Johan', seguimientoEn: null });
            guardar(d);
            await avisar(`🙋 Agente de prospectos: ${quien}${negocio} necesita que le escribas tú (${decision.motivo || 'lo pidió'}).\nÚltimo mensaje: «${corto(ultimo && ultimo.text)}»`);
            return 'pasado';
        }
        const cur = d.chats[phone];
        if (modo === 'post_demo') fijarEstado(d, phone, { estado: 'post_demo' });
        if (modo === 'seguimiento') fijarEstado(d, phone, { seguimientos: (cur.seguimientos || 0) + 1 });
        fijarEstado(d, phone, { seguimientoEn: programarSeguimiento(d.chats[phone]) });
        guardar(d);
        return modo === 'seguimiento' ? 'seguimiento' : 'respondido';
    }

    /** Revisa lo pendiente: respuestas que ya toca mandar y seguimientos de 2 días. Se llama cada 15 s. */
    async function tick() {
        if (!prendido() || ocupado) return [];
        ocupado = true;
        const hechos = [];
        try {
            const d = datos();
            const t = now();
            for (const [phone, st] of Object.entries(d.chats)) {
                if (!st || FINALES.has(st.estado)) continue;
                if (st.pendiente && st.responderEn && st.responderEn <= t) {
                    hechos.push([phone, await turno(d, phone, 'responder')]);
                    continue;
                }
                // Después de la demo: a las N horas de la hora acordada, pregunta qué le pareció y ofrece el piloto.
                if (st.estado === 'demo' && !st.pendiente && st.demoEn && t >= st.demoEn + cfg.postDemoHoras * HORA) {
                    if (st.johanUltimo && st.johanUltimo > st.demoEn) {
                        fijarEstado(d, phone, { estado: 'johan', motivo: 'Johan siguió el chat después de la demo' });
                        guardar(d);
                        hechos.push([phone, 'johan']);
                        continue;
                    }
                    const v = siguienteVentana(t, cfg.seguimientoDesde, cfg.seguimientoHasta, (dia) => dia !== 0);
                    if (v > t) continue;
                    hechos.push([phone, await turno(d, phone, 'post_demo')]);
                    continue;
                }
                if (SEGUIBLES.has(st.estado) && !st.pendiente && st.seguimientoEn && st.seguimientoEn <= t) {
                    if ((st.seguimientos || 0) >= cfg.maxSeguimientos) {
                        fijarEstado(d, phone, { estado: 'frio', etapaAntes: st.estado, seguimientoEn: null });
                        guardar(d);
                        const negocio = st.negocio ? ` (${st.negocio})` : '';
                        await avisar(`🧊 Agente de prospectos: ${prettyPhone(phone)}${negocio} no contestó ni el seguimiento. No le vuelvo a escribir; si quieres, retómalo tú con otra oferta.`);
                        hechos.push([phone, 'frio']);
                        continue;
                    }
                    hechos.push([phone, await turno(d, phone, 'seguimiento')]);
                }
            }
        } finally {
            ocupado = false;
        }
        return hechos;
    }

    function estado(phone) {
        return (datos().chats || {})[phone] || null;
    }

    return { onMessage, tick, estado, prendido, prender, resumen, _guardCtx: guardCtx };
}

// ---- IA real (Gemini) y arranque en la escucha ----------------------------------------------------------------------

/** Lee GEMINI_API_KEY del entorno o, si no está, solo esa línea del bot-wasap/.env (no carga el resto del archivo). */
function geminiKey(env = process.env, envFile = path.join(__dirname, '..', '.env')) {
    if (env.GEMINI_API_KEY) return env.GEMINI_API_KEY;
    try {
        const parsed = require('dotenv').parse(fs.readFileSync(envFile, 'utf8'));
        return parsed.GEMINI_API_KEY || '';
    } catch (_) {
        return '';
    }
}

function createGeminiAi({ apiKey, model = 'models/gemini-3.1-flash-lite', timeoutMs = 20000 }) {
    const { GoogleGenerativeAI } = require('@google/generative-ai');
    require('./geminiGuard').installSdkGuard();
    const m = new GoogleGenerativeAI(apiKey).getGenerativeModel({ model, generationConfig: { responseMimeType: 'application/json' } });
    return async (prompt) => {
        const r = await Promise.race([
            m.generateContent(prompt),
            new Promise((_, rej) => setTimeout(() => rej(new Error('Timeout')), timeoutMs))
        ]);
        return r.response.text();
    };
}

/**
 * Arranca el agente dentro de la escucha y devuelve su CONTROL (el interruptor de Lion Platform):
 *   { disponible, motivo, onMessage(a), tick(), estadoInterruptor(), cambiarInterruptor(prendido, quien) }.
 * Si le falta algo (llave de IA, Telegram para avisarle a Johan, Evolution), queda "no disponible": no contesta a nadie
 * y Lion Platform muestra por qué (falla cerrado). Prendido o apagado lo decide el interruptor guardado; la primera vez,
 * PROSPECTOS_AGENTE=1.
 */
function startAgenteProspectos(env = process.env, { evo, chatHistory, sendTelegram, ai, store } = {}) {
    const cfg = agenteConfig(env);
    const token = env.ESCUCHA_TELEGRAM_TOKEN || env.HERMES_BOT_TOKEN || '';
    const chatId = env.ESCUCHA_TELEGRAM_CHAT || env.HERMES_CHAT_ID || '';
    const key = ai ? 'simulada' : geminiKey(env);
    let motivo = null;
    if (!key) motivo = 'falta la llave de IA (GEMINI_API_KEY en bot-wasap/.env)';
    else if (!token || !chatId) motivo = 'falta el Telegram para avisarte (ESCUCHA_TELEGRAM_TOKEN y ESCUCHA_TELEGRAM_CHAT)';
    else if (!evo || typeof evo.sendText !== 'function') motivo = 'falta la conexión con Evolution';

    if (motivo) {
        if (cfg.enabled) console.warn(`[agente-prospectos] PROSPECTOS_AGENTE=1 pero ${motivo}: queda apagado`);
        const nada = async () => null;
        return {
            disponible: false,
            motivo,
            onMessage: nada,
            tick: async () => [],
            estadoInterruptor: () => ({ disponible: false, prendido: false, motivo }),
            cambiarInterruptor: () => ({ ok: false, status: 409, error: motivo, ...{ disponible: false, prendido: false, motivo } })
        };
    }

    const tg = sendTelegram || require('./dailyReview').sendTelegram;
    const agente = createAgenteProspectos(cfg, {
        ai: ai || createGeminiAi({ apiKey: key, model: env.PROSPECTOS_MODELO || 'models/gemini-3.1-flash-lite' }),
        // Sin key.id Evolution no confirmó el envío: se trata como fallo (Johan recibe el aviso), no como mensaje enviado.
        send: async (phone, text) => {
            const r = await evo.sendText(soloDigitos(phone), String(text));
            if (!r || !r.key) throw new Error('Evolution: el mensaje no devolvió confirmación');
            return r;
        },
        history: (phone) => chatHistory.getRecentMessages(phone),
        // Cartero de avisos (21 dic 2026): con CARTERO_URL el aviso pasa por el cartero (un solo canal, sin repetidos);
        // si el cartero no está, sale directo a Telegram como siempre. Nunca se pierde un aviso.
        alert: async (text) => (await require('./carteroCliente').avisar(
            { agente: env.CARTERO_AGENTE_PROSPECTOS || 'agente-prospectos-313', prioridad: 'urgente', texto: text },
            { fallback: (t) => tg(t, { token, chatId }), env }
        )).ok,
        store: store || fileStore(cfg.storePath)
    });
    setInterval(() => { agente.tick().catch((e) => console.error('[agente-prospectos] tick:', e.message)); }, 15 * 1000).unref();
    console.log(`[agente-prospectos] listo, ${agente.prendido() ? 'PRENDIDO' : 'apagado'} (se prende y apaga desde Lion Platform)`);

    const estadoInterruptor = () => ({ disponible: true, prendido: agente.prendido(), motivo: null, chats: agente.resumen() });
    return {
        disponible: true,
        motivo: null,
        onMessage: (a) => agente.onMessage(a),
        tick: () => agente.tick(),
        estado: (p) => agente.estado(p),
        estadoInterruptor,
        cambiarInterruptor: (on, quien) => {
            if (typeof on !== 'boolean') return { ok: false, status: 400, error: 'prendido debe ser true o false' };
            const antes = agente.prendido();
            agente.prender(on, quien);
            if (antes !== on) console.log(`[agente-prospectos] ${on ? 'PRENDIDO' : 'apagado'} por ${quien || 'lion-platform'}`);
            return { ok: true, ...estadoInterruptor() };
        }
    };
}

function bearerOk(req, token) {
    if (!token) return false;
    const m = /^Bearer\s+(.+)$/i.exec(req.headers['authorization'] || '');
    return !!m && m[1].trim() === token;
}

function leerCuerpo(req, max = 16 * 1024) {
    return new Promise((resolve) => {
        let size = 0;
        const chunks = [];
        req.on('data', (c) => { size += c.length; if (size <= max) chunks.push(c); });
        req.on('end', () => {
            if (size > max) return resolve(null);
            try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (_) { resolve(null); }
        });
        req.on('error', () => resolve(null));
    });
}

/**
 * Ruta del interruptor en el control-plane de la escucha (mismo token que /status), con la misma forma que /grupos del
 * lector de grupos: GET /agente-prospectos → {ok, disponible, prendido, motivo, chats}; POST {"prendido": true|false}.
 * Devuelve true si respondió.
 */
function agenteRoute(control, token, sendJson) {
    return async (req, res, url) => {
        if (url.pathname !== '/agente-prospectos') return false;
        if (!bearerOk(req, token)) { sendJson(res, 401, { ok: false, error: 'unauthorized' }); return true; }
        if (req.method === 'GET') { sendJson(res, 200, { ok: true, ...control.estadoInterruptor() }); return true; }
        if (req.method === 'POST') {
            const body = await leerCuerpo(req);
            if (!body) { sendJson(res, 400, { ok: false, error: 'bad_json' }); return true; }
            const r = control.cambiarInterruptor(body.prendido, String(body.by || 'lion-platform').slice(0, 80));
            const { status, ...resto } = r;
            sendJson(res, r.ok ? 200 : status || 500, resto);
            return true;
        }
        sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
        return true;
    };
}

module.exports = {
    agenteConfig, createAgenteProspectos, startAgenteProspectos, armarPrompt, motivoParaNoMandar, normalizarDecision,
    siguienteVentana, bogota, fileStore, memoryStore, geminiKey, createGeminiAi, horaBogota, agenteRoute, FINALES, pideGuia, leerGuia, PREGUNTA_GUIA
};
