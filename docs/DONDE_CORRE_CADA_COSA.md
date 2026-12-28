# Dónde corre cada cosa (servidor de Oracle, PC de Johan y nube)

> **Regla 21 de `REGLAS_ECOSISTEMA.md`:** antes de decir dónde corre algo, o de dar pasos para actualizarlo, se mira
> aquí. Cada vez que algo se mueve (del PC a Oracle, se prende o se apaga), se actualiza este archivo **en el mismo PR**.
> Lo que no se pudo comprobar dice **por confirmar** y cómo comprobarlo.

**En fácil:** es el mapa de la casa. Dice en qué cuarto vive cada programa, para no buscarlo en el cuarto equivocado
(el 20 dic 2026 se dijo que Jarvis estaba en el PC y Johan dijo que ya está en Oracle).

**Técnico:** inventario de despliegue (*deployment inventory*). Truco para recordarlo: "antes de mover algo, mira el
mapa; después de moverlo, corrige el mapa".

Última revisión: 28 dic 2026 (cola de Redis de Bri; Claude con Remote Control), antes 21 dic 2026 (cartero), antes 20 dic 2026, hecha desde el código (`deploy/oracle/`, `ecosystem*.config.js`) y lo que Johan dijo.

## 1. Servidor de Oracle (siempre prendido)

VM Ampere A1 Always Free (2 OCPU, ARM, Ubuntu 24.04; `lion-servidor`). RAM: 5,8 GB, medida con `free -h` el 28 dic 2026 (el mapa decía 12 GB). Se ve el estado con **/servidor** en Jarvis (bots, WhatsApp de
Evolution, RAM y disco). Se actualiza solo desde `develop` cada 10 min (`auto_actualizar.sh`), AGentVents incluido (conserva su `.env` y
`data/`). El `.bat` del PC solo hace falta cuando cambia una llave del `.env` (28 dic 2026: el mapa decía "salvo
AGentVents" y eso estaba mal desde el 27 nov).

| Qué | Cómo corre | De dónde sale | Cómo se actualiza |
|---|---|---|---|
| Base de datos del CRM (Postgres) | Docker `postgres` | `deploy/oracle/stack/docker-compose.yml` | — |
| Lion Platform API | Docker `lion-api` (127.0.0.1:8081) | lion-platform-api | stack de Docker |
| Lion Platform web | archivos en `/srv/web` que sirve Caddy | lion-platform-web | stack de Docker |
| Caddy (HTTPS, `149-130-188-163.sslip.io`) | Docker `caddy` | `stack/Caddyfile.plantilla` | stack de Docker |
| Bot de Mundo Helados + su Django | Docker `heladeria-bot`, `heladeria-django` | saas-bot | auto_actualizar (10 min) |
| Bot de Bri Pilates | Docker `bri-bot` | `stack/docker-compose.bri.yml` | auto_actualizar |
| Cola de mensajes de Bri (Redis) | Docker `bri-redis`, sin red ni puerto: el bot le habla por el socket `/redis/redis.sock` (volumen `lion-bri_bri-redis`) | `stack/docker-compose.bri.yml` (28 dic 2026, `bot-wasap/docs/COLA_MENSAJES.md`) | se crea solo con el bot de Bri cuando cambia su compose (auto_actualizar). **Por confirmar** que quedó prendido: `sudo docker ps \| grep bri-redis` |
| Escucha de Bri (solo lectura) | Docker `escucha-bri` | `stack/docker-compose.escucha.yml` | auto_actualizar |
| Evolution API (WhatsApp por API: `johan313`, `bri302`…) | Docker `lion-evolution` (127.0.0.1:8090) | contenedor aparte | a mano |
| Escucha del 313 + estados automáticos + avisos a Telegram + lector de grupos (todos los grupos, **prendido**; interruptor `/grupos` para Lion Platform, 23 dic 2026) | Docker `escucha-313` | `stack/docker-compose.escucha313.yml` | auto_actualizar |
| Agente de prospectos del 313 (contesta a quien llega por los videos y ofrece la demo) | dentro de `escucha-313` | `bot-wasap/services/agenteProspectos.js` | **apagado**; se prende desde Lion Platform (interruptor en la tarjeta de la escucha del 313) |
| Leo Financiero | PM2 `bot-finance-telegram` (avisa a la Oficina de agentes de Lion Platform con `LION_OFFICE_TOKEN`, que pone `instalar_stack.sh` o, sin mudanza, `deploy/oracle/llave_oficina_leo.sh`) | saas-bot | auto_actualizar |
| AGentVents (10 tareas y el receptor de Meta) | PM2 `agentvents-*` | AGentVents `deploy/oracle/ecosystem.oracle.config.js` | auto_actualizar (código); `mudar_agentvents_oracle.bat` desde el PC solo si cambian llaves del `.env` |
| Envío de ventas por el 313 | PM2 `agentvents-ventas-envio` (lun–vie 9:35) | AGentVents (PR del 20 dic 2026) | **apagado** hasta `VENTAS_ENVIO=1` |
| Reporte del blog (Search Console + AdSense) | PM2 `agentvents-blog-reporte` (jue 5:50) | AGentVents ADR-019 (PR #45) | **espera el permiso de Google**: `autorizar_google_blog.bat` en el PC |
| Cartero de avisos (el único que escribe a Telegram; urgentes ya, el resto en resúmenes 6:15 a. m. y 6:30 p. m.) | PM2 `cartero` (127.0.0.1:8105) | saas-bot `bot-wasap/cartero.js` (21 dic 2026) | **por prender**: `pm2 start ~/saas-bot/deploy/oracle/ecosystem.oracle.config.js --only cartero`. Ver `bot-wasap/docs/CARTERO.md` |
| Agente del blog (deja un borrador en Blogger; publicar espera el sí) | PM2 `agentvents-blog-agente` (vie 6:10) | AGentVents ADR-019 (PR #45) | igual: sin permiso de Google avisa y no hace nada |
| Claude Code con Remote Control (Claude trabaja en el servidor desde la app; se ve como `lion-servidor`, carpeta `lion-stack`) | systemd `claude-rc` (`/usr/bin/claude` 2.1.357, máx. 2 conversaciones, techo 1,5 GB, sin puertos hacia internet; por dentro uno al azar en 127.0.0.1) | saas-bot `deploy/oracle/claude-rc.service` (28 dic 2026) | a mano; ver `deploy/oracle/REMOTE_CONTROL.md`. La sesión de Claude vence: `claude auth status --text` |

**Cartero (21 dic 2026):** los agentes que tienen `CARTERO_URL` le entregan el aviso al cartero en vez de escribir
directo. Sin `CARTERO_URL`, o con el cartero apagado, siguen mandando directo como antes.

**Ojo con los avisos de Telegram:** la escucha del 313, el bot de Bri y `auto_actualizar.sh` mandan avisos con la
llave de Telegram de Jarvis. Por eso llegan "de Jarvis" aunque el PC esté apagado. Eso no dice dónde corre Jarvis.

## 2. Jarvis (Hermes, bot de Telegram)

| Qué | Dónde | Estado |
|---|---|---|
| El Jarvis que te contesta (comandos y agente) | **por confirmar**. El código lo arranca con PM2 del PC (`hermes-telegram-bot/ecosystem.config.js`, entra a Oracle por SSH con la llave del PC). Johan dijo el 20 dic 2026 que ya corre en Oracle. | Prueba: con el PC apagado, mándale **/servidor**. Si contesta, está en Oracle: corrige esta fila. |
| Cola de desarrollo (OpenCode programa y abre PR) | PC (usa los repos del PC) | por confirmar si sigue prendida (`HERMES_COLA`) |

**Parte del día doble (20 dic 2026):** llegó dos veces seguidas, señal de que hay **dos Jarvis prendidos** (PC y Oracle).
Desde el PR del 20 dic solo el primero manda el parte (`lion-ctl.sh turno-parte`), pero los avisos del vigía también
salen dos veces hasta apagar uno: en el PC, `pm2 stop` del Jarvis si el de Oracle ya contesta.

## 3. PC de Johan (DESKTOP-939J3ID)

Solo corre si el PC está prendido y con internet.

| Qué | Cómo corre | Por qué sigue en el PC |
|---|---|---|
| Tarea de Cowork "Ventas: enviar el plan de Jarvis" (lun–vie 8:41) | Claude con el Chrome del PC | Hasta prender el envío del servidor; las dos juntas mandarían doble |
| Tarea de Cowork "Métricas de videos → Lion Platform" (vie 7:23 p. m.) | Claude con el Chrome del PC | Lee TikTok Studio y Meta con sesión; el recolector de AGentVents en Oracle ya mide IG, FB y YouTube por API |
| Tarea de Cowork "Ofertas de empleo" (lun–sáb 5:52) | Claude con el Chrome del PC | LinkedIn y Computrabajo piden sesión |
| Tarea de Cowork "Agente del blog" (vie 5:51) | Claude con el Chrome del PC | **Se apaga** cuando el permiso de Google llegue al servidor (ya existe `agentvents-blog-agente`) |
| Tarea de Cowork "Reporte del blog" (jue 5:50) | Claude con el Chrome del PC | **Se apaga** cuando el permiso de Google llegue al servidor (ya existe `agentvents-blog-reporte`) |
| Importador de chats de AGentVents (cada 15 min) | PM2 del PC | **por confirmar** si sigue prendido; la escucha del 313 en Oracle ya pasa los chats al CRM |
| Túnel de Cloudflare | PC | Para entrar al PC desde afuera |
| Instaladores (`mudar_agentvents_oracle.bat` y otros) | doble clic en el PC | Tienen las llaves (`.env`, `empanadas/.oracle/`) |
| Todos los pendientes en orden (`scripts/windows/pendientes_pc.bat`, 21 dic 2026) | doble clic en el PC | Trae develop en los 5 repos, revisa el `.env` de AGentVents y corre los instaladores de AGentVents, Lion Platform, la llave de Leo y Jarvis; para en el primer error |

El permiso de Google del blog vive en el `.env` de AGentVents (`GOOGLE_BLOG_REFRESH_TOKEN`): en el PC lo escribe
`autorizar_google_blog.bat` y en el servidor queda en `~/agentvents/.env` (solo lo lee el usuario `ubuntu`).

Las tareas de Cowork gastan la cuota semanal de Claude: el 18 dic 2026 fallaron todas por el límite semanal, no por el PC.

## 4. En la nube de Claude (no necesitan el PC)

| Qué | Cuándo |
|---|---|
| Resumen de la mañana y revisiones del día (Claude Duet) | 8:21 a. m. y cada 6 h |
| Kaizen diario (mejoras pequeñas por proyecto) | 6:52 a. m. |
| Recordatorio de Marketplace | sábados 5:51 p. m. |

## 5. Apagado a propósito

- Demo del agente de citas para consultorios odontológicos (`BUSINESS_KEY=demo-odontologia`, puerto 8106): **por
  montar**. Está el código (PR del 20 dic 2026); falta el número de demos y el PR 290 (bots en Evolution). Pasos en
  `bot-wasap/docs/DEMO_ODONTOLOGIA.md`, sección 6. Cuando se monte, pasa a la tabla de Oracle.

- GitHub Actions `social-collect.yml` y `social-inbox.yml` de AGentVents (pasaron a Oracle el 20 nov 2026).
- Tareas de Cowork "Chats de WhatsApp → Lion Platform" (desde el 7 dic 2026) y "Leo: compras del correo" (desde el 10 nov 2026).
- Bots de mascotas (desde el 7 nov 2026) y pescadería.
  Los bots de Lion Platform apagados a propósito van en `deploy/oracle/bots_apagados.txt`: así el parte del día de
  Jarvis dice "apagado" y no "⚠️ no respondió". Al prender uno, se borra su línea en el mismo PR.
