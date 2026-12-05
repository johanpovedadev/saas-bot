# Estados de WhatsApp automáticos (5 dic 2026)

**En fácil:** el negocio deja fotos o videos en una carpeta y el bot los sube como estados de WhatsApp, 3 al día, a
horas que cambian cada día (una en la mañana, una al mediodía y una en la tarde, con minutos y segundos al azar), para
que no se note que es un bot.

| Qué | Dónde |
| --- | --- |
| Código | `services/whatsappStatusPoster.js` (se enciende en `index.js`) |
| Fotos por subir | `data/estados/<negocio>/pendientes/` (orden por nombre: `01_...`, `02_...`) |
| Texto de cada foto | un `.txt` con el mismo nombre (`01_respira.jpg` + `01_respira.txt`) |
| Ya publicadas | `data/estados/<negocio>/publicados/` y `registro.json` |
| Encender | `STATUS_ENABLED=1` en `.env.<negocio>` |
| Cuántos al día | `STATUS_PER_DAY` (3 por defecto) |
| Varios seguidos ya (pruebas) | crear `data/estados/<negocio>/publicar_ahora` con el número (ej. `3`): salen cada 5 a 10 min (`STATUS_BURST_GAP_MIN/MAX`) |
| Pruebas | `test_estados_whatsapp.js` (sin WhatsApp real) |

Franjas: 7:20 a 10:40 a. m., 11:40 a. m. a 2:10 p. m. y 4:20 a 7:40 p. m.

**Técnico:** whatsapp-web.js publica un estado enviando el mensaje a `status@broadcast`. No es una función oficial de
WhatsApp: por eso pocos al día, horas al azar y primero varios días de prueba en el número de pruebas.
