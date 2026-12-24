'use strict';

/**
 * Novedades de Leo en el informe de la noche (#129): "🆕 Leo aprendió cosas nuevas".
 *
 * Johan: "cuando hagamos mejoras, que en la noche envíe un mensaje diciendo lo que se ha mejorado para que lo
 * prueben". Cada release con un cambio que el usuario ve agrega una entrada en NEWS (ver docs/AGENTE_ARRANQUE.md):
 * texto en voseo, corto, sin montos y con un "probalo" concreto. Cambios internos (pruebas, docs) no van.
 *
 * Cada usuario ve cada versión una sola vez (fin.lastNewsSeen). Quien se registró después de la fecha de una
 * novedad no la recibe: para esa persona todo es nuevo. Funciones puras; finance.flow.js solo las llama.
 *
 * Orden: la versión más nueva arriba; dentro de cada versión, lo más importante primero.
 */
const NEWS = [
    {
        id: '1.13.0',
        date: '2026-12-24',
        items: [
            { text: 'Podés ponerle *presupuesto* a cada categoría y te muestro una barrita de cómo vas en el mes', probar: 'escribí _presupuesto comida 400 mil_' },
            { text: 'Ahora tengo *fichas para aprender de plata*: fondo de emergencia, CDT, salir de deudas y más', probar: 'escribí *aprender*' },
            { text: 'Si tenés presupuesto, te aviso *una sola vez* cuando vas en el 80 % y cuando llegás al 100 %', probar: 'escribí *mis presupuestos*' },
        ],
    },
    {
        id: '1.11.0',
        date: '2026-11-08',
        items: [
            { text: 'Cuando me mandás la *foto del recibo*, te muestro cada producto con su tienda (aunque la factura diga "Jerónimo Martins", sé que es *Ara*) y lo guardo para comparar precios', probar: 'mandame la foto de tu próximo recibo y escribí _precio de la leche_', ai: true },
            { text: 'Podés ver *tus compras de la semana*, producto por producto y por tienda', probar: 'escribí _mis compras de la semana_', ai: true },
        ],
    },
    {
        id: '1.9.0',
        date: '2026-11-03',
        items: [
            { text: 'Leo ahora entiende mejor lo que le escribís, y en *un audio* podés contarme todos tus gastos del día', probar: 'mandame un audio con tus gastos de hoy', ai: true },
            { text: 'Tus informes ahora vienen con *gráficas*', probar: 'escribí *gráfica*' },
            { text: 'Podés *ocultar tu plata* para que nadie la vea', probar: 'escribí *ocultar saldo*' },
            { text: 'Tus gastos de siempre ahora están *a un toque*', probar: 'escribí *menú* y tocá tu gasto de siempre' },
            { text: 'Te entiendo como hablás: lucas, barras, un palo, "el lunes"', probar: 'escribí _almuerzo 15 lucas el lunes_' },
            { text: 'Si me decís con qué pagaste y cuándo, ya no te lo pregunto', probar: 'escribí _almuerzo 15 mil con la Rappi ayer_' },
        ],
    },
    {
        id: '1.8.0',
        date: '2026-11-03',
        items: [
            { text: 'Ahora tocás *botones* en vez de escribir comandos, y en cada pantalla hay ⬅️ Volver', probar: 'escribí *menú*' },
            { text: 'Los gastos claros se *guardan de una*; si algo salió mal, lo arreglás con ✏️ Corregir o 🗑️ Borrar', probar: 'escribí _almuerzo 15 mil_' },
            { text: 'Entiendo *varias cosas en un mensaje* y cantidades', probar: 'escribí _almuerzo 14 mil, arepas 4000, pan 2000_' },
            { text: '*Mi meta* te muestra cuánto llevás, cuándo llegás y tu próximo escalón', probar: 'escribí *metas*' },
        ],
    },
];

const MAX_VERSIONS = 2;
const MAX_ITEMS = 3;

/** -1, 0 o 1 comparando versiones "x.y.z" (una vacía es la más vieja). */
function compareVersions(a, b) {
    const pa = String(a || '').split('.').map(Number);
    const pb = String(b || '').split('.').map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const diff = (pa[i] || 0) - (pb[i] || 0);
        if (diff !== 0) return Math.sign(diff);
    }
    return 0;
}

/**
 * Las novedades que este usuario no ha visto: versiones posteriores a fin.lastNewsSeen y anteriores a su registro
 * (máx. las 2 últimas versiones y 3 ítems en total, las más nuevas). `registeredOn` es "YYYY-MM-DD..." o vacío.
 * `withAi: false` deja afuera las novedades que necesitan la IA (`ai: true`).
 */
function pendingNews(fin, { registeredOn = '', news = NEWS, withAi = true } = {}) {
    const registered = String(registeredOn || '').slice(0, 10);
    const versions = news
        .filter((v) => compareVersions(v.id, fin.lastNewsSeen) > 0)
        .filter((v) => !registered || registered < v.date)
        .sort((a, b) => compareVersions(b.id, a.id))
        .slice(0, MAX_VERSIONS);
    // `ai: true`: solo si la IA de Leo está prendida (con FINANCE_AI_ENABLED=0 no se promete el audio).
    return versions.flatMap((v) => v.items).filter((item) => withAi || !item.ai).slice(0, MAX_ITEMS);
}

function itemLines(items) {
    return items.map((item) => `• ${item.text} → probalo: ${item.probar}`).join('\n');
}

/** Bloque del informe de la noche ('' si no hay nada nuevo). */
function formatNews(items) {
    return items.length > 0 ? `🆕 *Leo aprendió cosas nuevas:*\n${itemLines(items)}` : '';
}

/** Para el reenganche de quien no volvió (#123): las novedades son una buena excusa para volver. */
function formatNewsWhileAway(items) {
    return items.length > 0 ? `🆕 Mientras no estabas, Leo aprendió:\n${itemLines(items)}` : '';
}

/** Marca como vistas todas las novedades hasta la versión más nueva. */
function markNewsSeen(fin, news = NEWS) {
    const latest = news.map((v) => v.id).sort(compareVersions).pop();
    if (latest && compareVersions(latest, fin.lastNewsSeen) > 0) fin.lastNewsSeen = latest;
    return fin;
}

module.exports = { NEWS, pendingNews, formatNews, formatNewsWhileAway, markNewsSeen, compareVersions };
