# Dónde corre cada cosa (servidor de Oracle, PC de Johan y nube)

> **Regla 21 de `REGLAS_ECOSISTEMA.md`:** antes de decir dónde corre algo, o de dar pasos para actualizarlo, se mira
> aquí. Cada vez que algo se mueve (del PC a Oracle, se prende o se apaga), se actualiza este archivo **en el mismo PR**.
> Lo que no se pudo comprobar dice **por confirmar** y cómo comprobarlo.

**En fácil:** es el mapa de la casa. Dice en qué cuarto vive cada programa, para no buscarlo en el cuarto equivocado
(el 20 dic 2026 se dijo que Jarvis estaba en el PC y Johan dijo que ya está en Oracle).

**Técnico:** inventario de despliegue (*deployment inventory*). Truco para recordarlo: "antes de mover algo, mira el
mapa; después de moverlo, corrige el mapa".

Última revisión: 20 dic 2026, hecha desde el código (`deploy/oracle/`, `ecosystem*.config.js`) y lo que Johan dijo.

## 1. Servidor de Oracle (siempre prendido)

VM Ampere A1 Always Free (2 OCPU, 12 GB, Ubuntu). Se ve el estado con **/servidor** en Jarvis (bots, WhatsApp de
Evolution, RAM y disco). Se actualiza solo desde `develop` cada 10 min (`auto_actualizar.sh`), salvo AGentVents.

| Qué | Cómo corre | De dónde sale | Cómo se actualiza |
|---|---|---|---|
| Base de datos del CRM (Postgres) | Docker `postgres` | `deploy/oracle/stack/docker-compose.yml` | — |
| Lion Platform API | Docker `lion-api` (127.0.0.1:8081) | lion-platform-api | stack de Docker |
| Lion Platform web | archivos en `/srv/web` que sirve Caddy | lion-platform-web | stack de Docker |
| Caddy (HTTPS, `149-130-188-163.sslip.io`) | Docker `caddy` | `stack/Caddyfile.plantilla` | stack de Docker |
| Bot de Mundo Helados + su Django | Docker `heladeria-bot`, `heladeria-django` | saas-bot | auto_actualizar (10 min) |
| Bot de Bri Pilates | Docker `bri-bot` | `stack/docker-compose.bri.yml` | auto_actualizar |
| Escucha de Bri (solo lectura) | Docker `escucha-bri` | `stack/docker-compose.escucha.yml` | auto_actualizar |
| Evolution API (WhatsApp por API: `johan313`, `bri302`…) | Docker `lion-evolution` (127.0.0.1:8090) | contenedor aparte | a mano |
| Escucha del 313 + estados automáticos + avisos a Telegram | Docker `escucha-313` | `stack/docker-compose.escucha313.yml` | auto_actualizar |
| Leo Financiero | PM2 `bot-finance-telegram` | saas-bot | auto_actualizar |
| AGentVents (8 tareas y el receptor de Meta) | PM2 `agentvents-*` | AGentVents `deploy/oracle/ecosystem.oracle.config.js` | `mudar_agentvents_oracle.bat` desde el PC |
| Envío de ventas por el 313 | PM2 `agentvents-ventas-envio` (lun–vie 9:35) | AGentVents (PR del 20 dic 2026) | **apagado** hasta `VENTAS_ENVIO=1` |

**Ojo con los avisos de Telegram:** la escucha del 313, el bot de Bri y `auto_actualizar.sh` mandan avisos con la
llave de Telegram de Jarvis. Por eso llegan "de Jarvis" aunque el PC esté apagado. Eso no dice dónde corre Jarvis.

## 2. Jarvis (Hermes, bot de Telegram)

| Qué | Dónde | Estado |
|---|---|---|
| El Jarvis que te contesta (comandos y agente) | **PC, listo para pasar a Oracle.** Instalador: doble clic en `LionTelegram\deploy\oracle\instalar_jarvis_oracle.bat` (hermes-telegram-bot, PR del 20 dic 2026). En Oracle corre con PM2 `hermes` en `~/hermes-telegram-bot` y llama a `lion-ctl.sh` sin SSH (`HERMES_ORACLE_LOCAL=1`). El instalador apaga el del PC: Telegram no deja dos con la misma llave. | Prueba: con el PC apagado, mándale «¿cómo está hoy Bri?». Si contesta con el reporte, está en Oracle: cambia esta fila a **Oracle**. Se actualiza volviendo a correr el mismo `.bat`. |
| Cola de desarrollo (OpenCode programa y abre PR) | PC (usa los repos del PC) | por confirmar si sigue prendida (`HERMES_COLA`). En Oracle el instalador la deja apagada (`HERMES_COLA=0`). |

## 3. PC de Johan (DESKTOP-939J3ID)

Solo corre si el PC está prendido y con internet.

| Qué | Cómo corre | Por qué sigue en el PC |
|---|---|---|
| Tarea de Cowork "Ventas: enviar el plan de Jarvis" (lun–vie 8:41) | Claude con el Chrome del PC | Hasta prender el envío del servidor; las dos juntas mandarían doble |
| Tarea de Cowork "Métricas de videos → Lion Platform" (vie 7:23 p. m.) | Claude con el Chrome del PC | Lee TikTok Studio y Meta con sesión; el recolector de AGentVents en Oracle ya mide IG, FB y YouTube por API |
| Tarea de Cowork "Ofertas de empleo" (lun–sáb 5:52) | Claude con el Chrome del PC | LinkedIn y Computrabajo piden sesión |
| Tarea de Cowork "Agente del blog" (vie 5:51) | Claude con el Chrome del PC | Publica en Blogger con la sesión de Google |
| Tarea de Cowork "Reporte del blog" (jue 5:50) | Claude con el Chrome del PC | Search Console y AdSense con sesión |
| Importador de chats de AGentVents (cada 15 min) | PM2 del PC | **por confirmar** si sigue prendido; la escucha del 313 en Oracle ya pasa los chats al CRM |
| Túnel de Cloudflare | PC | Para entrar al PC desde afuera |
| Instaladores (`mudar_agentvents_oracle.bat`, `instalar_jarvis_oracle.bat` y otros) | doble clic en el PC | Tienen las llaves (`.env`, `empanadas/.oracle/`) |

Las tareas de Cowork gastan la cuota semanal de Claude: el 18 dic 2026 fallaron todas por el límite semanal, no por el PC.

## 4. En la nube de Claude (no necesitan el PC)

| Qué | Cuándo |
|---|---|
| Resumen de la mañana y revisiones del día (Claude Duet) | 8:21 a. m. y cada 6 h |
| Kaizen diario (mejoras pequeñas por proyecto) | 6:52 a. m. |
| Recordatorio de Marketplace | sábados 5:51 p. m. |

## 5. Apagado a propósito

- GitHub Actions `social-collect.yml` y `social-inbox.yml` de AGentVents (pasaron a Oracle el 20 nov 2026).
- Tareas de Cowork "Chats de WhatsApp → Lion Platform" (desde el 7 dic 2026) y "Leo: compras del correo" (desde el 10 nov 2026).
- Bots de mascotas (desde el 7 nov 2026) y pescadería.
