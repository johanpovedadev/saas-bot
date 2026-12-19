'use strict';
/**
 * Genera el enlace para que la dueña conecte su Google Calendar al bot (permiso para crear los Meet de cada clase).
 * Se corre DENTRO del contenedor del negocio:   BUSINESS_KEY=pilates_clientas node scripts/conectar_google.js
 * Imprime el enlace (no tiene secretos; vence en 30 min y sirve una sola vez) y si ya estaba conectado.
 */
require('../config/env.loader'); // carga .env y .env.<negocio> (BUSINESS_KEY), como el bot
const auth = require('../services/googleUserAuth');

if (auth.isConnected()) console.log('YA_CONECTADO: el Google de la dueña ya está conectado (se puede volver a autorizar igual).');
if (!auth.canAuthorize()) {
    console.log('FALTA: cliente OAuth (GOOGLE_OAUTH_CLIENT_FILE) o GOOGLE_OAUTH_REDIRECT_URI. Nada que hacer todavía.');
    process.exit(1);
}
console.log(`ENLACE: ${auth.createAuthUrl()}`);
