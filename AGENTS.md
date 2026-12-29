# Proyecto: Bot WhatsApp Multitenant

> ⚡ **¿Entrás al proyecto? Empieza por [`bot-wasap/docs/AGENTE_ARRANQUE.md`](bot-wasap/docs/AGENTE_ARRANQUE.md)**: en 2 minutos sabés cómo trabajar, probar, subir y desplegar sin demorarte.
>
> 🟢 **Clientes en producción (Oracle): Mundo Helados y Bri Pilates.** Pescadería y mascotas están abajo a propósito: no los arranques ni los arregles salvo que el issue lo pida. Dónde corre cada servicio: [`docs/DONDE_CORRE_CADA_COSA.md`](docs/DONDE_CORRE_CADA_COSA.md).
>
> **¿El issue es de Leo Financiero (finanzas, `finance`)?** Lee primero `bot-wasap/docs/LEO_MAPA.md`: dice qué archivo hace qué y cómo probar en ~2 min. No recorras el repo ni corras la suite completa.

> 📜 **Primero lee [`REGLAS_ECOSISTEMA.md`](REGLAS_ECOSISTEMA.md)**: reglas obligatorias de TODOS los proyectos de Johan (gitflow, pruebas antes de subir, puertos libres antes de arrancar, multitenant, bots que no pierden chats, secretos). Lo de abajo es propio de este proyecto.

## 🚨 REGLAS OBLIGATORIAS DE SEGURIDAD (Validar SIEMPRE)

### 1. Aislamiento Multitenant Estricto

- CADA consulta, estado, flujo o función de base de datos DEBE estar asociada al `tenant_id` o `phone_number_id`.
- Queda PROHIBIDO usar variables globales en memoria (ej. `let estado = {}`) para guardar conversaciones.
- NUNCA modifiques una función de búsqueda de usuario sin incluir la cláusula del tenant.
- ANTES de modificar un archivo existente, debes analizar todas las dependencias e importaciones de ese archivo para no romper otros flujos.

### 2. Protocolo de Modificación de Código

- Aplica cambios de forma incremental (un módulo a la vez).
- NUNCA borres ni refactorices funciones existentes a menos que se te indique explícitamente.

### 3. Formato de Respuesta

- Explica brevemente qué archivos vas a editar y cuál es el impacto esperado antes de generar código.

### 4. 🧪 Las pruebas SIMULAN la IA, siempre (Johan, 6 oct 2026)

Los tokens reales los gasta Johan probando en la vida real; ninguna prueba, agente ni script los gasta por su cuenta. Origen: el 30 sept una sola corrida de pruebas hizo ~7.500 llamadas (≈85 % del gasto de 28 días) y el 3 oct las pruebas agotaron la cuota diaria.

- Toda prueba (`test_*.js`, simulador `tests_sim/`) usa IA simulada. `services/geminiGuard.js` lo hace cumplir en el SDK: un proceso cuyo script principal es un test, o con `NODE_ENV=test`, no llega a Gemini aunque tenga clave real.
- Gastar tokens reales en una prueba, un replay o un script es una decisión de Johan y se declara a propósito: `ALLOW_REAL_AI=1` (y acota con `AI_DAILY_MAX`). Nunca lo actives por tu cuenta ni lo dejes puesto en un `.env`.
- Tope diario duro `AI_DAILY_MAX` (5000 por defecto): un bucle se corta solo.
- Un agente, flujo o negocio nuevo se entrega con su prueba de IA simulada; la validación con IA real la corre Johan.
- `test_regla_ia_simulada_en_pruebas.js` demuestra la regla con procesos reales: si falla, no se entrega.

### 5. 🔌 Puertos libres ANTES de arrancar, en todos los proyectos (Johan, 17 oct 2026)

**Origen:** el 7 de octubre, una app arrancada a mano en PM2 (`agentes-redes`) quedó apuntando a un archivo que ya no existía tras un cambio de rama. Desde entonces se reinició unas 370.000 veces al día, llenó 3 GB de logs, y el 17 de octubre PM2 se cayó con todos los bots, Mundo Helados incluido.

- **Registro único:** `config/ports.json` tiene el puerto de cada servicio de **todos** los proyectos del equipo: saas-bot, AGentVents, lion-platform-api/web, social-bot, etc. Un servicio nuevo, de este o de otro proyecto, se registra AQUÍ antes de usar su puerto.
- **Puerto nuevo:** `node scripts/check-ports.js --new <puerto>` (o `--suggest <desde>`). Tiene que estar libre y sin dueño.
- **Arrancar:** `npm run start:safe -- <app> [<app>...]` en vez de `pm2 start` a mano. Valida el registro y ecosystem, y no arranca si el puerto está ocupado. Si la app ya corre, hace restart.
- **Nada se arranca a mano en PM2:** toda app va en `ecosystem.config.js`, que trae `min_uptime: '20s'`, `max_restarts: 10` y `stop_exit_codes: [78]`. La salida 78 significa puerto ocupado o configuración inválida, y no se reintenta.
- **Todo servidor nuevo** atiende `EADDRINUSE` con un mensaje claro y `process.exit(78)`. Ver `admin-panel/server.js`.
- **Ver el estado de todos los puertos:** `npm run ports`.
- `bot-wasap/test_puertos_libres.js` lo prueba: si falla, no se entrega.

## 🏗 Arquitectura

- Un solo código (`bot-wasap/`) para varios negocios (tenants).
- Cada tenant se distingue por `BUSINESS_KEY` (ej: `pescaderia`, `mascotas`, `finance`).
- Cada tenant corre como proceso PM2 separado — un crash de un bot no tumba a los demás.
- Un bug en archivos compartidos (`handlers/handler.js`, `config/env.loader.js`, `handlers/flowRegistry.js`) ROMPE a todos los tenants.

## 🧩 Requisitos: el pedido no debe romperse cuando el cliente se sale del flujo

**Origen (24 sep 2026):** casi un año de parches puntuales por tenant (heladería, pescadería) para el mismo síntoma: el cliente pide un producto, pregunta otra cosa a mitad de camino, pide algo más — y el bot "explota" (no entiende, pierde lo ya armado, o responde con un error genérico) en vez de seguir armando el pedido. Esto se repite en cada negocio porque cada uno tiene su propia máquina de pasos fija (`RESTAURANT_PHASES` en `pescaderia.flow.js`, equivalente en `heladeria.flow.js`) que espera la respuesta exacta al paso actual. La solución NO es otro parche por tenant — son los requisitos de abajo, pensados para valer en cualquier bot nuevo sin reescribirlos cada vez.

### Requisitos funcionales (RF)

- **RF-01 — Extracción de datos independiente del orden:** la IA debe poder reconocer cualquier dato del pedido (producto, cantidad, sabor/variante, complemento, dirección, medio de pago) en cualquier mensaje del cliente, sin importar en qué paso cree estar el bot.
- **RF-02 — El pedido es un conjunto de campos, no un paso fijo:** el pedido en construcción se representa como un objeto con campos independientes (ej. `{producto, cantidad, sabor, complemento, direccion, pago}`), no como "estás en el paso 3". Cada campo se llena apenas el cliente lo menciona, en cualquier orden.
- **RF-03 — Preguntar solo lo que falta:** en cada turno, el bot identifica qué campos obligatorios siguen vacíos y pregunta específicamente por esos — nunca un genérico "no entendí, sigamos" que reinicia la conversación.
- **RF-04 — Preguntas ajenas al pedido no lo interrumpen:** si el cliente pregunta algo a mitad de armar el pedido (horario, dirección del local, un precio suelto), el bot responde esa pregunta y sigue recordando lo que ya se había armado — el carrito nunca se pierde por una pregunta intermedia.
- **RF-05 — Contrato de salida estructurado obligatorio:** la IA siempre responde en JSON con esquema fijo (algo como `{respuesta_usuario, campos_extraidos, falta}`), nunca en texto libre sin validar. `heladeriaAi.js` ya hace esto parcialmente (`responseMimeType: 'application/json'`) — hay que generalizarlo y aplicarlo también donde falte (ej. `restaurantAi.js` en pescadería no lo tiene todavía).
- **RF-06 — Fallback determinista ante fallo de la IA:** si la IA no cumple el contrato (JSON inválido, campos inconsistentes) o la llamada falla, el bot NUNCA debe devolver un error crudo ni quedarse en silencio — cae a un mensaje de respaldo fijo y, si corresponde, escala a humano (mismo patrón ya documentado arriba en "Patrón fijo: escalar a humano con criterio de la IA").
- **RF-07 — Reutilizable por negocio vía datos, no código nuevo:** el conjunto de "campos obligatorios del pedido" y las instrucciones específicas del negocio deben poder definirse por configuración (JSON/env) por tenant, para que agregar un negocio nuevo no implique escribir un archivo de flujo de cientos de líneas desde cero.

### Requisitos no funcionales (RNF)

- **RNF-01 — Aislamiento entre tenants:** el motor que resuelve RF-01 a RF-07 vive en un módulo neutral y reutilizable, no en `handlers/handler.js` ni en `handlers/modules/*` tal como están hoy — así un cambio para un negocio no arrastra a los demás (ver regla de arriba: "un bug en archivos compartidos rompe a todos los tenants").
- **RNF-02 — Regresión cero sobre lo que ya funciona:** cualquier cambio a un flujo existente debe pasar los tests de ESE tenant antes de mezclarse (heladería ya tiene ~90 `test_heladeria_*.js`).
- **RNF-03 — El carrito nunca se pierde en sesión:** el estado del pedido en construcción sobrevive preguntas intermedias, mensajes que la IA no entendió, y no se resetea salvo que el cliente cancele explícitamente.
- **RNF-04 — Degradar con gracia, nunca "explotar":** ante cualquier error (parseo, timeout de IA, dato inesperado), el cliente siempre recibe una respuesta útil — nunca un error técnico ni silencio total.
- **RNF-05 — Trazabilidad:** cada turno donde la IA extrae o decide algo queda en el log estructurado (ya existe vía pino/`*-conversations.log`) — sin esto, diagnosticar un fallo real implica adivinar sobre semanas de logs, como pasó hoy.

**Cómo aplicar:** el plan es construirlo primero en un solo negocio (candidato: donde se esté reproduciendo el síntoma con un caso real confirmado), validarlo contra sus tests existentes, y solo después extraerlo a un módulo compartido para que el próximo negocio nazca con esto de fábrica. No migrar todos los tenants de una vez.

### 🤖 Decisión de arquitectura: ¿JSON estructurado o agente con function calling? (24 sep 2026)

Johan preguntó si esto debería ser "un agente" para que el pedido llegue de inicio a fin sin romperse. Aclaración importante: **RF-01 a RF-07 arriba YA son un agente**, en su forma más simple — la IA recibe el mensaje libre, extrae lo que reconoce, y el motor decide qué falta. Hay dos maneras de implementar eso:

1. **Salida JSON estructurada (lo que proponen los RF de arriba):** una sola llamada a la IA por turno, devuelve `{respuesta_usuario, campos_extraidos, falta}`. Rápido (una sola ida y vuelta), ya validado parcialmente en `heladeriaAi.js` (`responseMimeType: 'application/json'`). Suficiente para resolver el síntoma real de hoy: que el pedido no se rompa si el cliente habla desordenado.
2. **Agente con function calling real:** la IA tiene herramientas de verdad (`buscar_producto(nombre)`, `agregar_al_carrito(...)`, `registrar_pedido(...)`) y decide sola cuál llamar, pudiendo encadenar varias en un mismo turno (ej. buscar el precio y luego agregarlo al carrito sin que el backend se lo tenga que servir todo precalculado en el prompt). Es más potente — podría reemplazar buena parte de la lógica manual de desambiguación que hoy vive en `handlers/modules/selection.handler.js` (832 líneas) y `utils/fuzzySearch.js` — pero cada llamada a herramienta implica una ida y vuelta extra con la IA, así que un pedido con 3-4 pasos puede tardar varios segundos en vez de uno.

**Decisión:** empezar por la opción 1 (ya especificada arriba) porque resuelve el problema real de HOY sin el costo de latencia ni la complejidad extra de un loop de herramientas. La opción 2 queda como la evolución natural una vez que la 1 esté probada y estable — ahí sí tiene sentido migrar la búsqueda/desambiguación de productos a herramientas reales de la IA. No saltar directo a la opción 2 sin haber probado la 1 primero — sería repetir el patrón de "arreglarlo todo de una" que ya lleva casi un año sin funcionar.

### 🧭 REGLA (Johan, 3 oct 2026): agente inteligente, multitenant y que atienda como una persona

Esta regla manda sobre cualquier decisión de implementación del agente. Origen: la dueña de Mundo Helados rechazó el bot de reglas ("si la persona tiene que leer y seguir instrucciones, no pega") y cada arreglo de una frase dejaba pasar la siguiente.

1. **Entender, no parchear.** Un mensaje que el bot no entendió se resuelve mejorando la capa que ENTIENDE (el agente: prompt, herramientas, datos del catálogo), nunca agregando un regex / lista de frases / `if texto es X` para esa frase. Prohibido el ciclo "falla una frase -> parche -> falla la siguiente".
2. **Un solo agente para todos los nichos con carrito.** El núcleo (`handlers/agent/`) sirve a cualquier negocio que venda con carrito (heladería, restaurante, panadería, comidas, tiendas...). Lo propio de un nicho (opciones del producto: sabores, toppings, tamaños, término, acompañamientos...) se describe con DATOS (catálogo + config del tenant), no con código nuevo por nicho. Un nicho nuevo no debería requerir un plugin de cientos de líneas.
3. **Que parezca una persona atendiendo.** Respuestas naturales, cortas, cálidas, en el tono del negocio: responde lo que preguntaron "de una", confirma lo que entendió y pregunta SOLO lo que falta. Nunca menús numerados, códigos (S1/T1), "escribe el número", ni pasos que el cliente ya respondió.
4. **Natural pero verdadero.** Lo que el cliente lee lo puede redactar la IA, pero toda cifra, precio, producto, disponibilidad o estado del pedido sale de datos reales (catálogo/carrito/resultado de herramientas) y lo verifica el núcleo antes de enviarse (grounding). Si no se puede verificar, se pregunta o se pasa a una persona.
5. **Regresión con conversaciones reales.** Antes de entregar un cambio del agente se corre el replay de conversaciones reales (`scripts/heladeria-agent/`) con la IA real; el conteo de "no entendí", escalamientos innecesarios y pedidos mal armados no puede subir. Cada conversación mala que reporte un cliente se agrega al corpus del replay.

Estado al 3 oct 2026: el núcleo y los candados (punto 4) están; `heladeria.agent.presenter.js` (reescritura por regex de textos del flujo de reglas) es TRANSITORIO para el piloto y contradice los puntos 1-3 - se reemplaza cuando la redacción de la respuesta pase a la IA con grounding y las opciones del producto pasen a configuración (ver `bot-wasap/docs/agente_carrito_nucleo_y_plugins.md`).

## 📋 Antes de tocar código compartido

Si modificas `handlers/handler.js`, `config/env.loader.js`, `handlers/flowRegistry.js`, `services/sessionService.js` o cualquier archivo bajo `handlers/modules/`:

1. Corre el smoke test con al menos **dos tenants distintos**:
   ```bash
   node -e "process.env.BUSINESS_KEY='pescaderia'; require('./config/env.loader'); require('./handlers/handler.js'); console.log('OK')"
   node -e "process.env.BUSINESS_KEY='finance'; require('./config/env.loader'); require('./handlers/handler.js'); console.log('OK')"
   ```
2. Corre los tests existentes en `bot-wasap/`.
3. Si el cambio toca nombres de funciones/variables entre archivos, grep el nombre en todo el repo antes de asumir que existe.

## 🔧 Checklist para agregar un negocio/bot nuevo

1. Crea `config/businesses/<key>.json` (**sin celulares reales**: los de la dueña, pedidos y avisos van en `config/businesses/<key>.private.json`, que está en `.gitignore` y se crea solo en el servidor; `test_datos_privados.js` falla si un celular real entra al repo) o, si necesita lógica propia, `handlers/flows/<key>.flow.js` con `module.exports.config`.
2. Agrega el tenant a `ecosystem.config.js` con su propio `BUSINESS_KEY`. Si escucha en un puerto (`LION_STATUS_PORT`, `DJANGO_PORT`), regístralo primero en `config/ports.json` con `node scripts/check-ports.js --new <puerto>`.
3. Si necesita variables propias, créale `.env.<BUSINESS_KEY>` en la raíz del proyecto (tiene prioridad sobre `.env` compartido).
4. Corre el checklist de "Antes de tocar código compartido".

## 📐 Estándares de calidad (política tipo empresa, para portafolio de trabajo)

Johan está buscando trabajo de desarrollador y quiere que sus proyectos se vean y se trabajen como en una empresa real — esta es la rúbrica literal que le exigieron en una prueba técnica de contratación (Trycore), adaptada al alcance real de este repo.

- **Rama + Pull Request real para todo cambio de código**, incluso trabajando solo — nunca commit ni push directo a `main` ni a `develop`. Rama descriptiva (`feature/<algo>`, `fix/<algo>`). Commits imperativos y descriptivos (`Add EVM calculation service`, `Fix CPI edge case when AC is zero`); nunca genéricos (`fix`, `cambios`, `wip`).
- **Gitflow completo (decisión de Johan, 7 oct 2026):** `main` (producción, con etiquetas `vX.Y.Z`), `develop` (integración), `feature/*`, `fix/*`, `docs/*`, `release/*` y `hotfix/*`. Ninguna rama de integración recibe commits directos: todo entra por PR con la CI en verde y merge commit. El detalle está en `CONTRIBUTING.md`. OpenAPI/Swagger no aplica aquí (este repo no expone una API REST propia); sí aplica en `lion-platform-api`.
- **Cero code smells:** sin bloques de código comentados, sin variables sin usar, sin números/strings "mágicos", nombres descriptivos, lógica de negocio nunca en los controladores/handlers genéricos, responsabilidad única, abstraer lógica repetida más de 2 veces. Ya hay smells conocidos en este repo (`handlers/handler.js.backup`, `handler.js.backup2`) — limpiarlos cuando se toque esa zona, no dejarlos acumular.
- **Pruebas:** cobertura real sobre la lógica de negocio (objetivo 80%), cubriendo casos borde, no solo el camino feliz. Hoy los ~90 `test_*.js` de este repo se corren a mano (`node test_x.js`), sin framework de cobertura — falta meter Jest (o similar) antes de poder medir esto en serio; es un prerrequisito, no un detalle.
- **Excepción explícita:** NO agregar logging tipo `AI_PROCESS.md` (registro verbatim de cada prompt) a este repo — esa práctica era específica para probarle algo al proceso de contratación de Trycore, no aplica a proyectos comerciales propios de Johan.

## 🧠 Patrón fijo: escalar a humano con criterio de la IA, no con lista de palabras

- El JSON que devuelve `askGemini` (`services/bot_core.js`) SIEMPRE incluye `necesitaHumano` (boolean) y `razon` (string o null), en el MISMO objeto que ya devuelve `items`/`respuesta_texto`/`accion` — es texto agregado al mismo prompt, no una llamada nueva a la IA. La razón: usar un LLM para "razonar" en una llamada aparte gastaría el doble de tokens; pedirle el juicio en la misma respuesta que de todos modos ya se está pagando es casi gratis.
- **Prohibido volver a una lista fija de palabras clave** (tipo `FRUSTRATION_KEYWORDS` en `frustrationService.js`) para decidir si un cliente necesita un humano, en cualquier bot NUEVO que se construya sobre esta base. Esa lista existe hoy como capa de respaldo/gratis (filtro previo, cero tokens, para cuando ni siquiera se llegó a llamar a Gemini) — no como el juicio principal.
- Quien llame a `askGemini` DEBE revisar `necesitaHumano` en la respuesta parseada y, si es `true`, llamar a `waitingHumanStore.markWaiting(BUSINESS_KEY, jid, razon)` + notificar al admin (mismo mecanismo que ya usa `frustrationService.js`) — no duplicar esa lógica de notificación en cada bot nuevo.
- **Nota de estado (2026-09-10):** esto aplica al `askGemini` GENÉRICO de `bot_core.js`, que hoy está desconectado del flujo real (`handlers/handler.js` no lo importa ni lo llama — solo queda cableado en `handlers/modules/ai.handler.js` y `services/miaService.js`, ninguno de los dos se ejecuta). **Heladería NO usa ese `askGemini` genérico** — tiene su propia IA en `services/heladeriaAi.js`, llamada desde `handlers/flows/heladeria.flow.js`, que SÍ está viva y que YA escala con criterio real: `interpretOrderText()` detecta una `duda`, `answerDoubt()` la responde, y si `answerDoubt()` sale vacío o `isUnknownAnswer()` detecta que la IA no supo responder, escala con `handleHumanRequest()` — sin lista de keywords. Antes de tocar la IA de un tenant, revisa primero si tiene su propio archivo `<negocio>Ai.js` (heladeriaAi, financeAi, pilatesAi, restaurantAi) — cada uno puede tener su propio patrón de escalación ya construido y probado; no asumas que todos pasan por `bot_core.js`.

## 🐛 Bugs ya corregidos (no los reintroduzcas)

- `handlers/handler.js` bloque de audio/imagen: usaba `sessionService.getOrCreateUserSession(...)` y `flowsRegistry.getCurrentFlow(...)` — ambos incorrectos. Fix: usar funciones locales `initializeUserSession()` y `getCurrentFlow()` + comparar `process.env.BUSINESS_KEY === 'finance'`.
- `finance.flow.js` no trae `businessKey` en `module.exports`. Usa `BUSINESS_KEY` / `envConfig.business.type`.
- PM2 reutiliza el env con que fue creado. Si editas `ecosystem.config.js`: `pm2 delete <app>` → `pm2 start ecosystem.config.js --only <app>` → `pm2 save`.
- `bot-pescaderia` (restaurante Ricuras del Pacífico) mostraba el saludo de mascotas (🐾) y apuntaba a la hoja de mascotas porque no existía `.env.pescaderia` y el backend Django lee el `.env` compartido. Fix: crear `.env.<BUSINESS_KEY>` por tenant (saludo 🐟, nomenclatura plato/complementos/bebidas) y que el backend del tenant cargue SU hoja.
- **`config/businesses/<key>.json` — `business_admin_jids` / `system_admin_jids` / `orders_admin_jids` (incidente 24 sep 2026):** heladería y pescadería quedaron con los 3 roles colapsados en un solo número (todo le llegaba a Johan, Isa dejó de recibir su resumen diario) porque dos sesiones de Claude Code arreglaron el split EN RAMAS DE GIT DISTINTAS el mismo día — una puso los números reales en los JSON, la otra construyó el código que sabe leer `orders_admin_jids` — y ninguna rama se fusionó con la otra ni con `main`. `test_admin_roles_split.js` fija el split de los 3 roles con números inventados (`test_fixtures/datos_privados/`); si cambias estos campos y el test falla, es porque rompiste el split, no porque el test esté desactualizado. **Desde el 23 dic 2026 los números reales NO van en el JSON** (el repo es público): van en `config/businesses/<key>.private.json`, solo en el servidor (ver abajo). **Antes de tocar estos 3 campos en cualquier `config/businesses/*.json`:** corré `node test_admin_roles_split.js`, y antes de dar por terminada una sesión que tocó estos archivos, corré `git log --all --oneline -- config/businesses/` para confirmar que no hay una rama hermana con el mismo cambio a medio camino sin fusionar.

## 🔒 Datos privados fuera del repo (Johan, 23 dic 2026)

El repo es **público**. Ningún archivo rastreado por git lleva celulares, correos ni chats de clientes o dueñas.

- **Números de cada negocio:** `config/businesses/<key>.private.json` (solo en el servidor, `chmod 600`). `config/datosPrivados.js` lo mezcla encima del `<key>.json` al arrancar; si está dañado, avisa y sigue con lo público.
- **Pruebas:** usan números inventados `300 000 0…` y los `.private.json` de `test_fixtures/datos_privados/` (la suite fija `LION_DATOS_PRIVADOS_DIR`). Nunca leen ni escriben los reales.
- **Servidor:** `deploy/oracle/datos_privados.sh` crea los `.private.json` a partir de la config que había antes; `auto_actualizar.sh` no los toca porque no vienen del repo.
- `test_datos_privados.js` lo hace cumplir: falla si un celular con apariencia real entra al repo o si un `.private.json` queda en git.

## 📌 Recordatorio de aislamiento

- Un solo `.env` compartido en la raíz para todos los tenants. Variables globales salvo `.env.<BUSINESS_KEY>` específico.
- `sheet_id` / `api_base` son por-tenant desde `config/businesses/<key>.json`.
- Antes de editar `.env` compartido, pregúntate si debería ser por-tenant.

### 🗂 Cada flujo/negocio maneja un Google Sheet DISTINTO

- CADA tenant/flujo apunta a SU PROPIO Google Sheet (`sheet_id` en `config/businesses/<key>.json`). Los sheets NO se comparten entre negocios.
- El backend (Django `inventario/`) que sirve a un tenant DEBE cargar el env de ESE tenant: `GOOGLE_SHEET_ID`, `SHEET_NAME_PRODUCTS` (hoja de productos) y `SHEET_TAB_DOMICILIOS` (hoja de pedidos). Si el backend lee el `.env` compartido, servirá la hoja de OTRO negocio (ej: bot de restaurante mostrando inventario de mascotas).
- Para un negocio nuevo: crear `.env.<BUSINESS_KEY>` con su `GOOGLE_SHEET_ID` y nombres de hoja, y levantar su propio backend Django con ese env (no reusar el de otro tenant).
- El `business_name` y el saludo/menú del bot se resuelven desde `config/businesses/<key>.json` + `.env.<BUSINESS_KEY>`; si un bot muestra el saludo de otro negocio, es porque está cargando el env compartido sin archivo propio.

## 🖥 Comandos útiles

```bash
# Ver estado de bots
pm2 status

# Logs en tiempo real
pm2 logs bot-finance --lines 50
pm2 logs bot-mascotas-prod --lines 50

# Puertos: estado de todos / arrancar validando que estén libres
npm run ports
npm run start:safe -- bot-heladeria django-heladeria

# Reiniciar
pm2 restart bot-finance
pm2 restart bot-mascotas-prod

# Guardar estado (después de cambios)
pm2 save

# Verificar auto-start configurado
pm2-startup status
```
