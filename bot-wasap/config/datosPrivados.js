/**
 * Datos privados de cada negocio, fuera de git (Johan, 23 dic 2026: el repo es público y traía celulares de clientes).
 *
 * En fácil: config/businesses/<negocio>.json va a GitHub y ya no trae números de nadie. Los números de verdad
 * (dueña, pedidos, avisos) viven en config/businesses/<negocio>.private.json, que solo existe en el servidor y
 * nunca se sube. Al arrancar, el bot lee los dos y lo privado manda.
 *
 * Técnico: "overlay" de configuración. Mezcla superficial (por clave de primer nivel) del JSON privado sobre el
 * público. El .private.json está en .gitignore y auto_actualizar.sh no lo toca (solo copia lo que viene del repo).
 * Si el privado está mal escrito, se avisa y se sigue con el público: un error de tipeo no tumba al bot.
 *
 * @module config/datosPrivados
 */
const fs = require('fs');
const path = require('path');

/** Ruta del archivo privado que acompaña a un <negocio>.json. */
function rutaPrivada(jsonPath) {
    const nombre = path.basename(jsonPath).replace(/\.json$/, '.private.json');
    // Las pruebas apuntan a test_fixtures/datos_privados/ con números inventados: nunca tocan los archivos reales.
    const dir = process.env.LION_DATOS_PRIVADOS_DIR || path.dirname(jsonPath);
    return path.join(dir, nombre);
}

/**
 * Lee el JSON público de un negocio y le pone encima su .private.json, si existe.
 * @param {string} jsonPath ruta de config/businesses/<negocio>.json
 * @param {{ log?: (msg: string) => void }} [opts]
 * @returns {object} configuración cruda ya mezclada
 */
function leerConfigNegocio(jsonPath, opts = {}) {
    const log = opts.log || ((m) => console.warn(m));
    const publico = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'));
    const privPath = rutaPrivada(jsonPath);
    if (!fs.existsSync(privPath)) return publico;
    try {
        const privado = JSON.parse(fs.readFileSync(privPath, 'utf-8'));
        if (!privado || typeof privado !== 'object' || Array.isArray(privado)) throw new Error('no es un objeto');
        return { ...publico, ...privado };
    } catch (e) {
        log(`⚠️ ${path.basename(privPath)} no se pudo leer (${e.message}): sigo con la config pública, sin números privados`);
        return publico;
    }
}

module.exports = { leerConfigNegocio, rutaPrivada };
