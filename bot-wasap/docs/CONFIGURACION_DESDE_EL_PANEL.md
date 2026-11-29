# Configuración del bot desde Lion Platform

*29 nov 2026. Pedido de Johan: "que desde el CRM se puedan cambiar los números y demás; cada dueño la suya, yo como súper admin todas, y se le enseña al dueño para que lo haga él mismo".*

## Para el dueño del negocio (cómo se usa)

1. Entra a Lion Platform con tu usuario.
2. En **Mis bots**, toca **Configurar** al lado de tu bot.
3. Cambia lo que necesites y toca el botón **Guardar** de ese bloque. El bot lo empieza a usar de una vez; no hay que reiniciar nada.

| Bloque | Qué cambias | Ejemplo |
| --- | --- | --- |
| Números que reciben los avisos | A qué WhatsApp llegan los pedidos, los informes y las alertas | Celular con 10 dígitos: `3001234567`. Varios, separados con coma. |
| Datos del negocio y reglas | Nombre, dirección, horario en palabras, medios de pago, costo del domicilio y reglas | Regla: "Nunca decir cuánto se demora el domicilio" |
| Inteligencia artificial | Prender o apagar la IA | Apagada = el bot atiende con el menú de opciones |
| Productos y precios | Lista de productos, precio y si hay o se agotó | Precio sin puntos ni $: `4500` |

- **Mundo Helados y el restaurante** siguen cambiando sus productos en su hoja de cálculo (Sheet), como siempre. En el panel se ve un aviso.
- Un usuario **operador** solo puede ver; cambiar lo hace el dueño (o Johan como súper admin).
- Cada cambio queda anotado: quién lo hizo y cuándo (auditoría de Lion Platform).

## Para el desarrollador (cómo funciona)

**En fácil:** el dueño escribe en el panel → Lion Platform se lo pasa al bot → el bot lo anota en su cuaderno (`data/business_settings.json`) → cada vez que lo necesita, el bot mira primero el cuaderno y, si algo no está ahí, usa el archivo de siempre (`config/businesses/<negocio>.json` o la ficha).

**Términos:** capa de sobrescritura (*override*), plano de control (*control plane*: `lion-status-server.js`), fuente de verdad (el bot, no Lion Platform).

| Pieza | Archivo |
| --- | --- |
| Cuaderno (guarda por negocio, con candado entre procesos) | `services/settingsStore.js` |
| Ventanilla (arma la foto actual y valida lo que llega) | `services/settingsPanel.js` |
| Endpoints `GET/POST /settings/business`, `POST /settings/catalog` | `lion-status-server.js` |
| Números de aviso (mandan sobre el config) y admins | `services/notificationService.js`, `handlers/modules/admin.handler.js` |
| Interruptor de la IA (manda sobre el `.env`) | `handlers/agent/agentRegistry.js` |
| Datos, reglas y productos encima de la ficha | `v2/businessCard.js` (`withPanel`, `catalogSource`) |
| Dónde salen los productos | `catalog_source` en `config/businesses/<negocio>.json` (`sheet` / `web`); sin el campo: `web` si hay ficha, `sheet` si no |

API: `GET/PUT /api/v1/bots/{id}/config`, `PUT /api/v1/bots/{id}/catalog` (lion-platform-api). Pantalla: `/bots/:botId/config` (lion-platform-web).

Pruebas: `node test_config_desde_panel.js` (bot), `BotConfigIntegrationTest` (API), `BotConfigPage.test.tsx` (web).
