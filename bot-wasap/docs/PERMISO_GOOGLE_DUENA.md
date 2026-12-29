# Permiso de Google de la dueña (Calendar y Meet) que no vence

*English version below.*

## En fácil

Para crear las salas de Meet y leer el calendario de la dueña, el bot usa un permiso que ella le presta una sola vez
desde su Gmail. Si la "app" de Google Cloud está en modo **Prueba**, Google borra ese permiso a los **7 días**. Si está
**En producción**, el permiso dura hasta que ella lo quite (o pasen 6 meses sin usarlo, cosa que con un bot que lee el
calendario cada minuto no pasa).

**Término técnico:** *refresh token* de OAuth 2.0. En modo *Testing* vence a los 7 días; en *In production* no vence
solo. Truco: "en prueba, la llave es de 7 días; en producción, la llave es tuya hasta que la devuelvas".

## Paso 1. Pasar la app a "En producción" (Johan, una sola vez)

1. Entra a https://console.cloud.google.com con la cuenta de Google de los bots (Master Tecno Reparaciones).
2. Escoge el proyecto del cliente OAuth del bot. Para saber cuál es, en Oracle:
   `python3 -c "import json;d=json.load(open('$HOME/lion-stack/saas-bot/google_oauth_client.json'));c=d.get('web') or d.get('installed');print(c.get('project_id'))"`
   (también se reconoce en **APIs y servicios → Credenciales**: es el cliente OAuth con la dirección
   `https://<PUBLIC_HOST>/oauth/bri/callback`).
3. Menú **Google Auth Platform → Público** (en la consola vieja: **APIs y servicios → Pantalla de consentimiento de OAuth**).
4. En **Estado de publicación** dice "Prueba". Toca **Publicar aplicación** → **Confirmar**. Debe quedar
   **En producción**.
5. Google puede decir que la app "necesita verificación" porque pide el calendario. No hace falta verificarla para uso
   propio: funciona hasta con 100 personas; solo sale una pantalla de aviso al autorizar (paso 2).

## Paso 2. La dueña vuelve a dar el permiso (una vez, después del paso 1)

El permiso que se dio en modo Prueba sigue teniendo su vencimiento de 7 días: hay que darlo de nuevo.

1. En Oracle (no reinicia el bot):
   `sudo docker exec -w /app/bot-wasap -e BUSINESS_KEY=pilates_clientas bri-bot node scripts/conectar_google.js`
2. Copia la línea `ENLACE: …` y mándasela a la dueña. Vence en 30 minutos y sirve una sola vez.
3. Ella lo abre en su celular, entra con su Gmail del calendario, y si sale "Google no verificó esta app" toca
   **Configuración avanzada → Ir a … (no seguro)**, marca el permiso del calendario y toca **Continuar**.
4. Le sale "✅ Listo: tu Google Calendar quedó conectado". El bot lo usa al instante, sin reiniciar.

## Si el permiso vuelve a fallar

El bot sigue funcionando con la cuenta de servicio (lee el calendario y los Meet que la dueña puso; solo no crea salas
nuevas) y le llega a Johan un aviso por Jarvis: "🔑 … venció el permiso de Google de la dueña", una vez por permiso.
Se arregla con el paso 2 (y el paso 1 si la app volvió a quedar en Prueba).

---

# The owner's Google permission (Calendar and Meet) that does not expire

## In short

The bot creates Meet rooms and reads the owner's calendar with an OAuth 2.0 permission she grants once from her Gmail.
If the Google Cloud OAuth app is in **Testing**, Google revokes the refresh token after **7 days**. In **In production**
it does not expire on its own (only if she revokes it or it goes unused for 6 months).

## Step 1. Publish the app (once)

Google Cloud console (bots account) → the project of the bot's OAuth client (`project_id` in
`~/lion-stack/saas-bot/google_oauth_client.json`, or the client whose redirect URI is
`https://<PUBLIC_HOST>/oauth/bri/callback`) → **Google Auth Platform → Audience** (old console: **OAuth consent
screen**) → **Publish app** → **Confirm**. Verification is not required for personal use (up to 100 users); users see
an "unverified app" warning.

## Step 2. The owner grants the permission again (once)

Run `sudo docker exec -w /app/bot-wasap -e BUSINESS_KEY=pilates_clientas bri-bot node scripts/conectar_google.js` on the
server, send her the `ENLACE:` link (valid 30 minutes, single use). She signs in, accepts the warning (**Advanced → Go
to … (unsafe)**), allows calendar access and sees the success page. The bot picks it up without a restart.

## If it fails again

The bot falls back to the service account (reads the calendar and the owner's Meet links; cannot create new rooms) and
sends one Telegram alert per permission. Fix it with step 2 (and step 1 if the app is back in Testing).
