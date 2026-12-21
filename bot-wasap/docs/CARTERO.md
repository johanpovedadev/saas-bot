# El cartero de avisos

> Pedido de Johan (21 dic 2026): "Sí, arranca cartero de avisos en Telegram". Parte del plan "un dueño, un cartero,
> un tablero" para que los agentes dejen de escribirle por todos lados y repetirse.

## En fácil

Antes, unos 15 agentes le escribían a Johan directo por Telegram, cada uno a su hora, y a veces el mismo aviso llegaba
dos veces. Ahora cada agente le deja la carta al **cartero** y el cartero decide:

| Tipo | Qué es | Cuándo sale |
|---|---|---|
| `critico` | un bot caído, el servidor sin disco | ya, también de noche |
| `urgente` | un cliente esperando, algo que pide tu sí hoy | ya; de 10 p. m. a 6 a. m. espera al resumen de la mañana |
| `resumen` | informes, planes, métricas, "todo bien" | en el resumen de las **6:15 a. m.** o de las **6:30 p. m.**, en un solo mensaje agrupado por agente |
| repetido | el mismo aviso del mismo agente en las últimas 6 h (aunque cambien los números) | no sale; el resumen dice cuántos se botaron |

Si Telegram falla, nada se pierde: el aviso queda en la cola (un archivo) y sale en el siguiente resumen. Si el cartero
está apagado o no contesta, cada agente manda su aviso directo, como antes.

## En técnico

Pasarela de notificaciones (*notification gateway*): servidor HTTP en `127.0.0.1:8105` (`bot-wasap/cartero.js`) con la
lógica en `bot-wasap/services/cartero.js` (prioridades, deduplicación por clave con ventana, horas de silencio y
*digest*). Los agentes Node usan `services/carteroCliente.js` (`avisar()`), que cae al canal directo si el cartero no
está. Para recordarlo: "un dueño, un cartero, un tablero": este es el cartero.

```
POST /aviso   {"agente": "escucha-313", "prioridad": "urgente", "texto": "…", "clave": "opcional"}
GET  /estado  cuántos esperan, por agente, enviados, fallidos, repetidos, último resumen
```

Con `CARTERO_TOKEN` puesto, cada llamada lleva el encabezado `X-Cartero` con esa llave.

## Quién ya pasa por el cartero

| Agente | Repo | Prioridad | Cómo se prende |
|---|---|---|---|
| Escucha del 313 (sin respuesta a los 15 min, MAC/GUÍA) | saas-bot | urgente | `CARTERO_URL_313=http://127.0.0.1:8105` en `~/lion-stack/.env` |
| Tareas de AGentVents (informes, plan, oficina, blog…) | AGentVents | según la tarea | `CARTERO_URL=http://127.0.0.1:8105` en `~/agentvents/.env` |
| Actualizaciones del servidor (`auto_actualizar.sh`) | saas-bot | ✅ resumen; ⚠️ y ❌ urgente | lee el mismo `CARTERO_URL` de `~/agentvents/.env` |
| Jarvis: vigía de PM2 y del servidor, parte del día, aviso de dos Jarvis | hermes-telegram-bot | caídas crítico; "se normalizó" y el parte, resumen; el resto urgente | `CARTERO_URL=http://127.0.0.1:8105` en el `.env` de Jarvis |

Fuera a propósito: los avisos de Bri a Jarvis (son para soporte; se pasan solo si Johan lo pide), las respuestas de
Jarvis a tus comandos y la cola de desarrollo (tienen botones).

**Agente nuevo** (por ejemplo el resumen de los grupos de tecnología del 313): manda
`{ "agente": "grupos-313", "prioridad": "resumen", "texto": "…" }` y sale en su propia sección del resumen. Si el
agente es nuevo, se agrega su nombre bonito en `NOMBRES` de `services/cartero.js`.

## Cómo se prende (en el servidor de Oracle, una vez)

1. Revisar el puerto: `cd ~/saas-bot && node scripts/check-ports.js --app cartero`.
2. Arrancar: `pm2 start ~/saas-bot/deploy/oracle/ecosystem.oracle.config.js --only cartero && pm2 save`.
   Toma `HERMES_BOT_TOKEN` y `HERMES_CHAT_ID` de `bot-wasap/.env`. Sin ellos sale con 78 y avisa en el log.
3. Probar: `curl -s 127.0.0.1:8105/estado`.
4. Pasar los agentes: poner `CARTERO_URL_313` en `~/lion-stack/.env` (la escucha se recrea sola con
   `auto_actualizar`, o `bash deploy/oracle/escucha_313.sh`) y `CARTERO_URL` en `~/agentvents/.env`.

Para apagarlo: `pm2 stop cartero`. Los agentes vuelven solos a mandar directo.

## Variables

| Variable | Por defecto | Qué hace |
|---|---|---|
| `CARTERO_PORT` | 8105 | puerto (registrado en `config/ports.json`) |
| `CARTERO_RESUMENES` | `06:15,18:30` | horas de los resúmenes (hora de Bogotá) |
| `CARTERO_SILENCIO` | `22-6` | horas en que los urgentes esperan; vacío = sin silencio |
| `CARTERO_REPETIDO_HORAS` | 6 | ventana para botar repetidos |
| `CARTERO_COLA` | `bot-wasap/data/cartero_cola.json` | dónde guarda la cola |
| `CARTERO_TOKEN` | (vacío) | llave para hablarle al cartero |

Pruebas: `node test_cartero.js` (sin Telegram real ni IA).
