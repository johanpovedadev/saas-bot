'use strict';
/**
 * Creador de agentes en un mensaje (v2/creadorAgente.js) con IA SIMULADA: nunca gasta tokens.
 * Revisa que del mensaje de un dueño salga una ficha de citas que el bot puede usar, que la IA no meta precios ni
 * horarios inventados, que no se guarden celulares, que diga qué falta y que no pise un negocio que ya existe.
 * Uso: node test_creador_agente.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.SETTINGS_STORE_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'creador-settings-')), 'settings.json');

const creador = require('./v2/creadorAgente');
const businessCard = require('./v2/businessCard');
const A = require('./v2/citasAgenda');

let failures = 0;
function check(ok, label) { console.log(`${ok ? '✅' : '❌'} ${label}`); if (!ok) failures++; }

const MENSAJE = `Hola, soy Juan y tengo la Barbería El Parche en Kennedy, Bogotá. Somos dos: yo y Camilo.
Corte de cabello $25.000 (media hora), barba 15 mil, corte + barba 35k que dura una hora.
Camilo hace los diseños y cejas. Atendemos lunes a viernes de 9 a 7 y sábados de 8 a 2. Domingos no.
Recibimos efectivo y Nequi. Mi cel es 300 000 0123. Por favor que el bot no prometa descuentos.`;

const PROPUESTA = {
    negocio: 'Barbería El Parche',
    tipo: 'Barbería: cortes, barba y diseños',
    ciudad: 'Bogotá',
    direccion: null,
    horario: 'Lunes a viernes de 9:00 a. m. a 7:00 p. m. y sábados de 8:00 a. m. a 2:00 p. m. Domingos cerrado. Cel 300 000 0123',
    horario_por_dia: {
        lunes: [['09:00', '19:00']], martes: [['09:00', '19:00']], miércoles: [['09:00', '19:00']],
        jueves: [['09:00', '19:00']], viernes: [['09:00', '19:00']], sabado: [['08:00', '14:00']],
        domingo: [['25:00', '26:00']], feriado: [['09:00', '12:00']]
    },
    tono: null,
    profesionales: [
        { nombre: 'Juan', servicios: ['Corte de cabello', 'Barba', 'Corte + barba'] },
        { nombre: 'Camilo', servicios: ['Diseño y cejas'] }
    ],
    servicios: [
        { nombre: 'Corte de cabello', precio: 25000, duracion_min: 30 },
        { nombre: 'Barba', precio: 15000, duracion_min: null },
        { nombre: 'Corte + barba', precio: 35000, duracion_min: 60 },
        { nombre: 'Diseño y cejas', precio: 20000, duracion_min: 20 }
    ],
    pagos: ['efectivo', 'Nequi'],
    preguntas_frecuentes: [],
    reglas: ['No prometer descuentos.']
};

const fakeModel = (reply) => {
    const calls = [];
    const fn = async (system, content) => { calls.push({ system, content }); return typeof reply === 'function' ? reply() : reply; };
    fn.calls = calls;
    return fn;
};

(async () => {
    console.log('\n— Del mensaje del dueño a la ficha —');
    const model = fakeModel('```json\n' + JSON.stringify(PROPUESTA) + '\n```');
    const res = await creador.crearDesdeMensaje({ texto: MENSAJE, clave: 'barberia-el-parche', model });
    check(res.ok, 'sale una ficha válida aunque la IA envuelva el JSON en ```json');
    check(model.calls.length === 1, 'una sola llamada a la IA por negocio');
    check(model.calls[0].content.includes('Barbería El Parche'), 'la IA recibe el mensaje del dueño');
    const f = res.ficha;
    check(businessCard.validate(f).length === 0, 'la ficha pasa la misma revisión que usa el bot al arrancar');

    console.log('\n— Grounding: nada inventado —');
    const precio = (n) => (f.productos.find((p) => p.nombre === n) || {}).precio;
    check(precio('Corte de cabello') === 25000, '"$25.000" queda como 25000');
    check(precio('Barba') === 15000, '"15 mil" queda como 15000');
    check(precio('Corte + barba') === 35000, '"35k" queda como 35000');
    check(precio('Diseño y cejas') === null, 'el precio inventado por la IA (20.000) se borra');
    check(res.avisos.some((a) => a.includes('Diseño y cejas')), 'y se avisa que se quitó');
    check((f.productos.find((p) => p.nombre === 'Diseño y cejas') || {}).nota === 'el valor lo confirma el negocio', 'el servicio sin precio dice que lo confirma el negocio');
    check((f.productos.find((p) => p.nombre === 'Barba') || {}).duracion_min === 30, 'sin duración en el mensaje: 30 minutos por defecto');
    check(res.avisos.some((a) => a.includes('"Barba" quedó de 30 minutos')), 'y se avisa la duración supuesta');

    console.log('\n— Horario —');
    const week = f.citas.horario_por_dia;
    check(JSON.stringify(week.miercoles) === '[["09:00","19:00"]]', '"miércoles" con tilde se guarda como "miercoles"');
    check(!week.domingo, 'una hora que no existe (25:00) se descarta y el domingo queda cerrado');
    check(!week.feriado, 'un día que no existe no entra');
    check(res.avisos.some((a) => a.startsWith('Descarté 2 franja')), 'se avisa cuántas franjas se descartaron');
    check(A.dayRanges(f, '2027-01-05').length === 1, 'el agente de citas encuentra las horas de un martes');
    check(A.dayRanges(f, '2027-01-10').length === 0, 'el domingo no se atiende');

    console.log('\n— Profesionales y servicios —');
    const prof = (n) => (f.productos.find((p) => p.nombre === n) || {}).profesional;
    check(f.citas.profesionales.map((p) => p.id).join(',') === 'juan,camilo', 'cada profesional con su id');
    check(prof('Diseño y cejas') === 'camilo' && prof('Corte de cabello') === 'juan', 'cada servicio queda con quien lo hace');
    check(A.services(f).length === 4, 'el agente de citas ve los 4 servicios');
    check(f.citas.servicio_por_defecto === 'Corte de cabello', 'servicio por defecto: el primero');
    check(f.reglas.includes('No prometer descuentos.'), 'la regla del dueño queda en la ficha');
    check(f.tono.length > 0 && f.citas.datos_personales.includes('1581'), 'tono y aviso de datos personales por defecto');

    console.log('\n— Privacidad: sin celulares —');
    const guardado = JSON.stringify({ ficha: res.ficha, negocio: res.negocio });
    check(!/300\s?000\s?0123/.test(guardado), 'el celular del dueño no queda en lo que se guarda');
    check(res.negocio.business_admin_jids.length === 0 && res.negocio.flow_module === 'citas.flow.js', 'la configuración usa el agente de citas y no lleva números');
    check(res.faltan.some((x) => x.includes('dirección')), 'pide la dirección, que el mensaje no trae');
    check(res.faltan.some((x) => x.includes('Diseño y cejas')), 'pide el precio que falta');
    check(res.faltan.some((x) => x.includes('archivo privado')), 'recuerda que el WhatsApp de avisos va en el archivo privado');
    check(!res.faltan.some((x) => x.includes('medios de pago')), 'no pide lo que ya dijo (medios de pago)');

    console.log('\n— Guardar sin pisar —');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'creador-agente-'));
    const g1 = creador.guardar({ clave: 'barberia-el-parche', ficha: res.ficha, negocio: res.negocio, configDir: dir });
    check(g1.ok && fs.existsSync(path.join(dir, 'fichas', 'barberia-el-parche.json')), 'guarda la ficha en config/fichas/');
    check(fs.existsSync(path.join(dir, 'businesses', 'barberia-el-parche.json')), 'y la configuración en config/businesses/');
    const releida = businessCard.load('barberia-el-parche', path.join(dir, 'fichas', 'barberia-el-parche.json'));
    check(releida && releida.negocio === 'Barbería El Parche', 'el bot la carga con businessCard.load');
    const g2 = creador.guardar({ clave: 'barberia-el-parche', ficha: res.ficha, negocio: res.negocio, configDir: dir });
    check(!g2.ok && g2.error.includes('Ya existe'), 'no pisa un negocio que ya existe');
    const g3 = creador.guardar({ clave: 'barberia-el-parche', ficha: res.ficha, negocio: res.negocio, configDir: dir, reemplazar: true });
    check(g3.ok, 'con reemplazar sí lo pisa');

    console.log('\n— Cuando algo sale mal, no se guarda nada —');
    const sinClave = await creador.crearDesdeMensaje({ texto: MENSAJE, clave: 'Barbería Juan', model: fakeModel('{}') });
    check(!sinClave.ok && sinClave.error.includes('minúsculas'), 'clave con espacios o tildes: se explica cómo va');
    const corto = await creador.crearDesdeMensaje({ texto: 'barbería', clave: 'barberia', model: fakeModel('{}') });
    check(!corto.ok && corto.error.includes('Cuéntame'), 'mensaje muy corto: pide más datos sin llamar a la IA');
    const caida = await creador.crearDesdeMensaje({ texto: MENSAJE, clave: 'barberia', model: fakeModel(() => { throw new Error('Timeout'); }) });
    check(!caida.ok && caida.error.includes('No se guardó nada'), 'IA caída: mensaje claro');
    const basura = await creador.crearDesdeMensaje({ texto: MENSAJE, clave: 'barberia', model: fakeModel('lo siento, no puedo') });
    check(!basura.ok && basura.error.includes('no devolvió una ficha'), 'respuesta que no es JSON: mensaje claro');
    const vacia = await creador.crearDesdeMensaje({ texto: MENSAJE, clave: 'barberia', model: fakeModel('{"negocio":"X"}') });
    check(!vacia.ok && vacia.faltan.some((x) => x.includes('servicios')), 'ficha sin servicios: dice qué falta');

    console.log('\n— Montos que reconoce —');
    const m = creador.amountsIn('Corte $25.000, barba 15 mil, combo 35k, paquete 1.200.000 y uñas 18000');
    check([25000, 15000, 35000, 1200000, 18000].every((n) => m.has(n)), 'lee $25.000, 15 mil, 35k, 1.200.000 y 18000');

    console.log(failures ? `\n❌ ${failures} prueba(s) fallaron` : '\n✅ Todas las pruebas del creador de agentes pasaron');
    process.exit(failures ? 1 : 0);
})();
