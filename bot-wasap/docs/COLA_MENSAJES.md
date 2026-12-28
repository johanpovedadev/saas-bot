# Cola de mensajes con Redis (bot de Bri Pilates, 28 dic 2026)

> Johan, 28 dic 2026: "eso que me dices es interesante de una vez meterlo al proyecto". Primero en Bri Pilates.
> Apagada por defecto en el código (regla 11 del ecosistema); se prende por negocio con `COLA_MENSAJES=redis`.

## 1. En fácil

Piensa en una recepción con una libreta.

- **Antes:** la recepcionista oía a la alumna y se lo guardaba en la cabeza. Si en ese momento se iba la luz (el bot se
  reinicia en cada actualización, o cuando WhatsApp Web se cae), al volver no se acordaba y la alumna se quedaba
  esperando sin que nadie lo supiera.
- **Ahora:** apenas llega el mensaje, lo **apunta** en la libreta (Redis). Lo **atiende**. Cuando termina, lo **tacha**.
  Si se va la luz, al volver lee la libreta y atiende lo que quedó sin tachar.
- Si la misma alumna "suena dos veces" con el mismo mensaje, la libreta ya lo tiene: **no contesta doble**.
- Si algo falla antes de contestar, lo vuelve a intentar dos veces más, esperando un poquito. Si ya le había contestado,
  no lo repite (sería contestar dos veces).
- Si el mensaje ya es muy viejo (más de 6 horas) o WhatsApp ya no lo tiene, no contesta sola: **le avisa a Bri** con el
  link al chat para que escriba ella.
- Si la libreta se pierde (Redis apagado), la recepcionista sigue atendiendo como siempre. La libreta ayuda, nunca estorba.

## 2. Técnico

| Pieza | Qué hace | Nombre técnico |
|---|---|---|
| `SET lion:<negocio>:visto:<id> 1 NX EX 259200` | Recuerda cada id de mensaje 3 días: el segundo que llega igual se ignora | **Idempotencia** (deduplicación por clave) |
| HASH `lion:<negocio>:pendientes` | Lo apuntado y sin tachar: id, chat, hora, intentos, si ya se respondió. **Sin el texto** | **Diario / journal** (cola durable) |
| Cadena de promesas por chat | Los mensajes de una persona van en orden; personas distintas, a la vez | Serialización por clave (*per-key ordering*) |
| Reintento a los 2 s y a los 8 s | Solo si falló **antes** de escribirle a la persona | **Reintentos con espera creciente** (*retry with backoff*) |
| `sendMessage` envuelto | Cada envío exitoso marca "ya le respondí" a ese chat (también si llegó como `@lid`) | *at-most-once reply* |
| `recuperar()` al conectar | Lee lo pendiente y lo retoma; lo viejo o perdido va a la dueña | Recuperación tras caída (*crash recovery*) |
| LIST `lion:<negocio>:fallidos` | Los últimos 200 que no se pudieron atender, sin texto | **Cola de mensajes muertos** (*dead-letter queue*) |
| Redis caído → memoria | Se sigue atendiendo igual que antes | Degradar con gracia (*graceful degradation*) |

**Por qué el "trabajador" (worker) vive dentro del mismo bot y no en otro contenedor:** la sesión de WhatsApp Web
(whatsapp-web.js con Chromium) es una sola y vive en el proceso del bot. Un worker aparte no podría contestar sin
abrir otra sesión. Redis es la libreta; el bot es quien apunta y quien atiende.

**Por qué un cliente de Redis propio (`services/redisMini.js`) y no el paquete `redis` de npm:** el servidor de Oracle se
actualiza solo desde `develop` (`auto_actualizar.sh`) pero no reinstala `node_modules`. Con un paquete nuevo la cola
se quedaría apagada hasta una instalación a mano desde el PC. Las órdenes que se usan son pocas y simples (RESP2).

**Cómo corre en Oracle** (`deploy/oracle/stack/docker-compose.bri.yml`):

- Contenedor propio `bri-redis` (`redis:7-alpine`), **sin red** (`network_mode: none`) y **sin puerto** (`--port 0`).
  El bot le habla por un archivo especial, el socket Unix `/redis/redis.sock`, en el volumen compartido `bri-redis`.
  Así no puede chocar con ningún puerto del servidor (regla de puertos libres) y nadie de afuera llega a él.
- Topado: `--maxmemory 32mb` y `mem_limit: 64m`. `noeviction`: si se llenara, prefiere decir "no" a botar pendientes.
- `--appendonly yes`: si Redis se reinicia, la libreta no se borra.
- Se crea solo: cuando cambia el compose de Bri, `auto_actualizar.sh` hace `docker compose -p lion-bri up -d --force-recreate`.

**¿Pesa mucho para el servidor?** No. La VM tiene 12 GB; los límites de todos los contenedores del repo suman unos
5 GB. Redis vacío usa ~1 MB (medido el 28 dic 2026 con las mismas opciones) y con miles de mensajes apuntados no pasa de
unos pocos MB. Para ver el servidor en vivo (solo lectura, no cambia nada):

```
free -h; sudo docker stats --no-stream --format 'table {{.Name}}\t{{.MemUsage}}'
```

**Revisar la cola en el servidor** (solo lectura):

```
sudo docker exec bri-redis redis-cli -s /data/redis.sock HLEN lion:pilates_clientas:pendientes
sudo docker exec bri-redis redis-cli -s /data/redis.sock LRANGE lion:pilates_clientas:fallidos -5 -1
```

**Apagarla:** borrar `COLA_MENSAJES` y `REDIS_URL` del servicio `bri-bot` en el compose. Vuelve la fila en memoria de antes.

**Límites honestos:**

- Hay una ventana muy chica en la que se puede contestar doble: si el bot se cae justo después de enviar y antes de
  apuntar "ya respondí" (milisegundos).
- Un reintento repite el turno completo del agente. Por eso las herramientas (`agendar`, `reagendar`) revisan antes de
  actuar si ya está hecho.
- El contexto corto de la conversación sigue donde estaba (memoria y base del bot). Pasarlo a Redis es un paso aparte.

## 3. Para recordarlo (entrevistas)

- **"Apunto, atiendo, tacho"** = *enqueue → process → ack*.
- **"Lo mismo dos veces no cuenta doble"** = idempotencia (`SET NX`).
- **"Si me caigo, leo la libreta"** = cola durable + *crash recovery*.
- **"Reintento, pero no repito lo que ya dije"** = *retry with backoff* + *at-most-once reply*.
- **"Lo que no pude, a la caja de reclamos"** = *dead-letter queue*.
- **"Sin libreta también atiendo"** = *graceful degradation*.

Pregunta típica: *¿Por qué no basta con una cola en memoria?* Porque la memoria se borra al reiniciar el proceso, y un
proceso de Node se reinicia muchas veces (despliegues, caídas de Chromium). Redis vive en otro proceso y guarda a disco.

## 4. Pruebas

`node test_cola_mensajes.js` (sin IA y sin Redis instalado: trae un Redis de prueba que habla RESP; si la máquina tiene
`redis-server`, repite todo contra el real). Casos: duplicados, orden por chat, reintento antes de responder, sin
reintento después de responder, caída y recuperación, lo viejo a la dueña, `@lid`, grupos y estados, Redis caído, y que
el compose de Bri deje Redis sin red ni puerto.
