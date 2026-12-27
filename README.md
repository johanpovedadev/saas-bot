# SaaS Bot — WhatsApp Multi-Business Chatbot Platform

> **Arquitectura multi-tenant config-driven** para automatizar ventas y atención al cliente vía WhatsApp, diseñada para operar múltiples negocios desde una sola base de código.

![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=nodedotjs)
![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python)
![Django](https://img.shields.io/badge/Django-5.2-092E20?logo=django)
![whatsapp-web.js](https://img.shields.io/badge/whatsapp--web.js-1.34-25D366?logo=whatsapp)
![Google Sheets](https://img.shields.io/badge/Google%20Sheets-API-34A853?logo=googlesheets)
![License](https://img.shields.io/badge/license-MIT-blue)

---

> **Contribuir:** ramas, commits, PRs y pruebas siguen [CONTRIBUTING.md](CONTRIBUTING.md) (Gitflow, CI obligatoria, pruebas con IA simulada).

## 🧭 Evolución del proyecto

| Etapa | Qué era | Qué aprendimos |
|---|---|---|
| **v1 — Formulario (2025)** | Máquina de estados de 18+ fases: menú → producto → sabores → datos → pago | Funciona con clientes que siguen los pasos; se traba con los que escriben como hablan |
| **v1.5 — Agente sobre el formulario (sep–nov 2026)** | IA que arma el carrito (`handlers/agent/`) + un plugin por negocio; los datos de entrega siguen en el formulario | Entiende mucho mejor, pero son "dos cerebros": se pierde con varios productos y vuelve a pedir datos |
| **v2 — Agentes con ficha (nov 2026 →)** | Un solo agente que lee la ficha del negocio y la del pedido (`bot-wasap/v2/`) | Negocio nuevo = ficha nueva, sin código; sin pasos fijos donde trabarse |

La migración se hace sin apagar lo que funciona (patrón estrangulador). Decisión y razones:
[ADR-001 — De formulario a agente](docs/adr/ADR-001-de-formulario-a-agente.md) ·
requisitos de la toma de pedidos: [V2_PEDIDOS_REQUISITOS](bot-wasap/docs/V2_PEDIDOS_REQUISITOS.md) ·
Recepcionista: [RECEPCIONISTA_V2](bot-wasap/docs/RECEPCIONISTA_V2.md).

## 📋 Tabla de Contenidos

- [Cómo funciona hoy (v2)](#-cómo-funciona-hoy-v2)
- [El viaje de un mensaje: qué archivo llama a cuál](#-el-viaje-de-un-mensaje-qué-archivo-llama-a-cuál)
- [Arquitectura v1 (histórica)](#-arquitectura-v1-histórica)
- [Stack Tecnológico](#-stack-tecnológico)
- [Características Clave](#-características-clave)
- [Estructura del Proyecto](#-estructura-del-proyecto)
- [Modelo Multi-Tenant](#-modelo-multi-tenant)
- [Máquina de Estados](#-máquina-de-estados)
- [Casos de Uso Reales](#-casos-de-uso-reales)
- [Instalación Rápida](#-instalación-rápida)
- [Roadmap](#-roadmap)

---

## 🧩 Cómo funciona hoy (v2)

**En fácil:** cada negocio tiene su propio bot, metido en su propia "cajita" (un contenedor Docker) en un servidor de
Oracle que está prendido todo el día. WhatsApp no le llega al bot directo: le llega a **Evolution API**, que tiene el
número vinculado. Evolution le avisa al bot cada mensaje nuevo, el bot le pregunta a un **agente de IA** qué hacer
(agendar, cancelar, tomar un pedido, pasarle la charla a una persona) y contesta por Evolution.

**Técnico:** arquitectura multi-tenant *config-driven* con un contenedor por tenant. El transporte de WhatsApp se
elige por negocio con `WA_TRANSPORT` (Evolution API por webhook, o `whatsapp-web.js` + Puppeteer en los bots que aún no
se mudan). Un **patrón adaptador** (`EvolutionAdapter`) emite los mismos eventos que el cliente de `whatsapp-web.js`,
así el resto del bot no sabe cuál de los dos está usando. Encima corren **agentes de lenguaje natural con
herramientas** (Gemini con *function calling*) que leen la ficha del negocio.

```mermaid
flowchart LR
    U(["Cliente en WhatsApp"]) --> EVO["Evolution API<br/>(contenedor aparte)"]
    EVO -->|"webhook POST /evolution/&lt;clave&gt;"| WH["evolutionWebhook.js<br/>valida la clave · responde 200 · trabaja después"]
    WH --> AD["EvolutionAdapter<br/>emite 'message' como whatsapp-web.js"]
    AD --> H["handlers/handler.js<br/>orquestador"]
    H --> FR["handlers/flowRegistry.js<br/>¿qué flujo tiene este negocio?"]
    FR --> FL["handlers/flows/&lt;negocio&gt;.flow.js"]
    FL --> AG["v2/citas.agent.js · v2/recepcionista.agent.js<br/>agente con herramientas"]
    AG -->|"geminiGuard: en pruebas la IA es simulada"| IA(["Gemini"])
    AG --> ST[("bookingStore · customerMemory<br/>SQLite / JSON por negocio")]
    AG -->|"say()"| AD --> EVO --> U
    AG -.->|"avisos"| CA["cartero.js → Telegram del dueño"]
```

| Pieza | Dónde vive | Para qué |
|---|---|---|
| Un contenedor Docker por bot | `deploy/oracle/stack/docker-compose.*.yml`, `Dockerfile.bot` | Si un bot se cae, los demás siguen |
| Evolution API | contenedor aparte en Oracle | Mantiene el número de WhatsApp vinculado, sin abrir un Chrome por bot |
| Puerto propio por bot | `config/ports.json` | Cada bot tiene su servidor de estado y su puerta de webhook; se valida que el puerto esté libre antes de arrancar |
| Ficha del negocio | `bot-wasap/config/businesses/<negocio>.json` + `.env.<negocio>` (los datos reales, solo en el servidor) | Negocio nuevo = ficha nueva, sin código nuevo |
| Pruebas | `bot-wasap/test_*.js` con `scripts/run-tests.js` | Herméticas y **con IA simulada**: ninguna prueba gasta tokens reales |
| Dónde corre cada cosa | [`docs/DONDE_CORRE_CADA_COSA.md`](docs/DONDE_CORRE_CADA_COSA.md) | El mapa del servidor, del PC y de la nube |

## 🔀 El viaje de un mensaje: qué archivo llama a cuál

**En fácil:** es como seguir una carta desde que entra por la puerta hasta que sale la respuesta.
Todas las rutas son dentro de `bot-wasap/`.

1. **`index.js`** arranca el bot del negocio (`BUSINESS_KEY`). Si `WA_TRANSPORT=evolution`, le pasa el mando a
   **`index-evolution.js`**.
2. `index-evolution.js` carga la ficha con **`config/env.loader.js`**, prende el servidor de estado
   (**`lion-status-server.js`**) y le cuelga la puerta del webhook (**`services/evolutionWebhook.js`**).
3. Evolution hace un POST con el mensaje. La puerta revisa la clave, contesta **200 de una vez** (así Evolution no lo
   reenvía) y se lo entrega a **`services/evolutionAdapter.js`** (`handleWebhook`).
4. El adaptador convierte el aviso en un evento `message`, igual al de `whatsapp-web.js`.
5. **`handlers/handler.js`** (`setupSocketHandlers`) recibe el evento y le pregunta a **`handlers/flowRegistry.js`** cuál
   es el flujo de este negocio.
6. El flujo, por ejemplo **`handlers/flows/citas.flow.js`**, le pasa la conversación al agente
   **`v2/citas.agent.js`**, que lee la agenda (`v2/citasAgenda.js`), revisa las reglas (`services/escalationPolicy.js`)
   y llama a la IA a través de **`services/geminiGuard.js`**.
7. El agente responde con **`services/bot_core.js`** (`say`), que vuelve por el adaptador hasta Evolution y llega al
   cliente. Si hace falta una persona, avisa al dueño por **`cartero.js`**.

**Técnico, en una línea:** *entrypoint* → *transport adapter* → *webhook handler* (ack inmediato, proceso asíncrono) →
*dispatcher* (`handler.js`) → *registry* por tenant → *flow* → *agent* con *tool calling* → respuesta por el mismo
adaptador.

---

## 🏗️ Arquitectura v1 (histórica)

> Así nació el proyecto (2025): un bot con `whatsapp-web.js` que guardaba los pedidos en Google Sheets a través de
> Django. Parte de esto sigue vivo (el inventario de Mundo Helados), pero los bots nuevos van por la v2 de arriba.

```
┌─────────────────────────────────────────────────────┐
│                  WhatsApp User                       │
└────────────────────┬────────────────────────────────┘
                     │
               ┌─────▼─────────────────────┐
               │  whatsapp-web.js (Bot)     │
               │  Node.js + Puppeteer + QR  │
               │  handlers / services /     │
               │  config / flows             │
               └─────┬─────────────────────┘
                     │ POST /api/registrar_entrega/
                     │ GET  /api/productos/
               ┌─────▼─────────────────────┐
               │  Django REST API (Python)  │
               │  inventario/views.py       │
               │  gspread + google-auth     │
               └─────┬─────────────────────┘
                     │ append_row()
               ┌─────▼─────────────────────┐
               │  Google Sheets             │
               │  ┌──────────┐ ┌──────────┐ │
               │  │Inventario│ │Domicilios│ │
               │  └──────────┘ └──────────┘ │
               └────────────────────────────┘
```

### Principios Arquitectónicos

| Principio | Implementación |
|-----------|---------------|
| **Multi-tenant config-driven** | Un solo código, N negocios. Cada negocio tiene su `.env` + archivo de configuración en `config/businesses/` |
| **Máquina de estados** | 18+ fases definidas en `utils/phases.js` que orquestan el flujo conversacional |
| **Microservicios** | Bot (Node.js) separado del backend de datos (Python/Django). Comunicación vía REST API |
| **Base de datos como documento** | Google Sheets como DB operativa (flexible, sin schema fijo, columnas configurables) |
| **Defensive coding** | Validaciones en cada punto de entrada, manejo global de errores, fallback local de pedidos |
| **Sistema anti-frustración** | Detecta errores repetidos del usuario y deriva a atención humana automáticamente |

---

## 🛠️ Stack Tecnológico

| Capa | Tecnología | Versión | Propósito |
|------|-----------|---------|-----------|
| **Bot** | Node.js | 20 | Lógica conversacional, manejo de WhatsApp (misma versión que el contenedor y la CI) |
| **WhatsApp (v2)** | Evolution API | - | Número vinculado por API; avisa cada mensaje por webhook |
| **Agentes (v2)** | Google Gemini con *function calling* | - | Agentes de lenguaje natural con herramientas (agendar, cancelar, reagendar) |
| **Despliegue** | Docker + Oracle Cloud (Ampere A1) | - | Un contenedor por bot; se actualiza solo desde `develop` |
| **Datos de los bots** | SQLite (better-sqlite3) + JSON | 12.x | Citas, memoria de clientes y estados por negocio |
| **WhatsApp** | whatsapp-web.js | 1.34 | Cliente WhatsApp Web via Puppeteer |
| **Browser** | Puppeteer + Chrome | - | Automatización del navegador para WhatsApp Web |
| **Backend API** | Django + DRF | 5.2 / 3.14 | API REST para persistencia de datos |
| **DB Operativa** | Google Sheets (gspread) | 6.0 | Almacenamiento de inventario y pedidos |
| **DB Admin** | SQLite | 3.x | Sesiones Django y admin |
| **IA** | Google Gemini / OpenAI | - | Asistente virtual conversacional (opcional) |
| **Auth Google** | google-auth + Service Account | 2.27 | Autenticación para Google Sheets API |
| **Logging** | Pino (Node) + logging (Python) | 8.x / stdlib | Logging estructurado |

### Dependencias Clave (Node.js)

```json
{
  "whatsapp-web.js": "^1.34.7",
  "axios": "^1.6.2",
  "pino": "^8.16.0",
  "dotenv": "^17.2.3",
  "@google/generative-ai": "^0.24.1",
  "puppeteer": "^24.0.0",
  "qrcode": "^1.5.4",
  "fast-levenshtein": "^3.0.0"
}
```

### Dependencias Clave (Python)

```
Django==5.2.4
djangorestframework==3.14.0
pandas==2.2.0
gspread==6.0.0
google-auth==2.27.0
python-dotenv==1.0.0
```

---

## ✨ Características Clave

### Flujo Conversacional Inteligente
- Máquina de estados con **18+ fases**: saludo → selección → personalización → carrito → checkout → pago → confirmación
- **Input parsing avanzado**: detecta comandos combinados (dirección, nombre, teléfono y pago en un solo mensaje)
- **Sistema híbrido de búsqueda**: fuzzy search + coincidencia exacta + sugerencia con confirmación

### Arquitectura Multi-Negocio
- **Config-driven**: el comportamiento cambia según archivos de configuración sin modificar código
- **Nomenclatura dinámica**: sabores, toppings, categorías, tipos de producto — todo configurable desde `.env`
- **Campos de BD dinámicos**: columnas de Google Sheets mapeables a nombres genéricos

### Checkout Completo
- Carrito de compras multi-item
- Recolecta: dirección, nombre, teléfono, método de pago
- Soporte para pago por transferencia con QR
- Resumen final con confirmación
- **Persistencia en Google Sheets** (pestaña "Domicilios") con 11 columnas

### Sistema Anti-Frustración
- Detecta errores repetidos del usuario (>2)
- Mensajes empáticos automáticos
- Deriva a atención humana si persiste
- Notifica al administrador vía WhatsApp

### Gestión de Sesiones
- Sesiones en memoria por JID de WhatsApp
- Timeout por inactividad (30 min)
- Limpieza automática de sesiones antiguas (24 h)
- Persistencia de carrito entre mensajes

### Administración
- Comandos de admin: `/stats`, `/users`, `/broadcast`, `/reload`, `/clear`, `/mute`, `/unmute`
- Notificaciones en tiempo real para: nuevos pedidos, errores, clientes frustrados
- Respaldos locales de pedidos si el backend falla

---

## 📁 Estructura del Proyecto

```
/
├── .env                          # Configuración del negocio activo
├── manage.py                     # Entry point Django
├── requirements.txt              # Dependencias Python
├── package.json                  # Dependencias Node (root)
│
├── bot-wasap/                    # 🤖 BOT WHATSAPP (Node.js)
│   ├── index.js                  # Entry point (Client + QR + ready handler)
│   ├── package.json              # Dependencias del bot
│   │
│   ├── config/                   # ⚙️ CONFIGURACIONES
│   │   ├── env.loader.js         # Cargador universal de .env
│   │   ├── businesses/           # Archivos por negocio
│   │   │   ├── template.config.js
│   │   │   ├── heladeria1.config.js
│   │   │   └── seguros_mascotas.config.js
│   │   └── greetings/            # Saludos colombianos
│   │
│   ├── handlers/                 # 🎯 MANEJADORES
│   │   ├── handler.js            # Orquestador principal
│   │   ├── checkoutHandler.js    # Flujo de checkout (dirección, pago)
│   │   ├── modules/              # Módulos especializados
│   │   │   ├── admin.handler.js
│   │   │   ├── menu.handler.js
│   │   │   ├── products.handler.js
│   │   │   ├── greetings.handler.js
│   │   │   ├── selection.handler.js
│   │   │   ├── reservations.handler.js
│   │   │   ├── parser.handler.js
│   │   │   ├── ai.handler.js
│   │   │   ├── message.handler.js
│   │   │   └── handler.utils.js
│   │   └── flows/                # Flujos específicos por negocio
│   │       ├── greeting.flow.js
│   │       └── seguros.flow.js   # 🐾 Flujo Seguros Mascotas
│   │
│   ├── services/                 # 🔧 SERVICIOS
│   │   ├── bot_core.js           # Core: say, sendImage, addToCart
│   │   ├── cartService.js        # Gestión de carrito
│   │   ├── sessionService.js     # Sesiones de usuario
│   │   ├── notificationService.js# Notificaciones a admins
│   │   ├── productService.js     # Búsqueda de productos
│   │   ├── frustrationService.js # Sistema anti-frustración
│   │   ├── miaService.js         # Servicio de IA (Gemini)
│   │   ├── parseOrderText.js     # Parseo de texto
│   │   └── checkoutHandler.js    # Procesamiento de pagos
│   │
│   ├── utils/                    # 🛠️ UTILIDADES
│   │   ├── phases.js             # Definición de fases (constantes)
│   │   ├── logger.js             # Logger estructurado (Pino)
│   │   ├── util.js               # money(), sleep(), etc.
│   │   ├── empathyMessages.js    # Mensajes empáticos
│   │   └── flexibleInput.js      # Input flexible
│   │
│   └── assets/                   # 📸 Imágenes de productos/planes
│
├── inventario/                   # 🔌 BACKEND DJANGO (API REST)
│   ├── views.py                  # Endpoints: productos, entregas, búsqueda
│   ├── google_sheets.py          # Microservicio de limpieza de datos
│   ├── models.py                 # Modelo Producto (reservado)
│   ├── urls.py                   # Rutas de la API
│   ├── admin.py
│   └── tests.py
│
├── inventario_wasap/             # ⚙️ CONFIG DJANGO
│   ├── settings.py               # Settings (carga .env, SQLite)
│   ├── urls.py                   # Ruta base: /api/
│   ├── wsgi.py / asgi.py
│
├── scripts/                      # 📜 Scripts auxiliares
│   ├── check_gsheets.py          # Validación de Google Sheets
│   ├── clean_appstate.ps1        # Limpieza de estado de sesión
│   └── ...
│
└── templates/                    # 🎨 Templates HTML
```

---

## 🏪 Modelo Multi-Tenant

Cada negocio ("tenant") se define mediante dos artefactos:

### 1. Archivo de Configuración (`config/businesses/`)

```javascript
// seguros_mascotas.config.js (ejemplo)
module.exports = {
    business: {
        id: 'SEGUROS_MASCOTAS',
        name: 'Seguros Mascotas',
        type: 'seguros_mascotas',
        industry: 'insurance',
    },
    bot: {
        welcomeMessage: '🐾 Hola, bienvenido...',
        insuranceFlow: {
            enabled: true,
            messages: { /* ... */ },
            images: { /* ... */ }
        }
    },
    backend: {
        apiBase: process.env.API_BASE || 'http://127.0.0.1:8001/api',
        sheets: { enabled: false }
    }
    // ...
};
```

### 2. Variables de Entorno (`.env`)

```env
BUSINESS_CONFIG=seguros_mascotas.config.js
BUSINESS_TYPE=seguros_mascotas
GOOGLE_SHEET_ID=<id-de-la-hoja-del-negocio>
PRODUCT_TYPE_SINGULAR=plan
ITEM_PRIMARY_PLURAL=mascotas
```

### Modelo de Datos por Tenant

Cada negocio tiene su propio **Google Sheet** con dos pestañas:

```
📊 [Google Sheet ID único por negocio]
├── 📋 Inventario → Productos, catálogo (columnas configurables)
└── 📋 Domicilios → Pedidos (11 columnas: Fecha, Nombre, Producto, Código,
                      Teléfono, Dirección, Monto, Pago, Estado, Observaciones, ReferidoPor)
```

### Negocios Soportados Actualmente

| Negocio | Tipo | Flujo | Items | Personalización |
|---------|------|-------|-------|----------------|
| 🐾 **Seguros Mascotas** | Seguros | InsuranceFlow | Perro PLUS, PREMIUM, Gato | Datos titular + mascota |
| 🍨 **Helados** | Alimentos | Productos | Sabores + Toppings | Sabores, toppings, cantidad |
| 🥟 **Empanadas** | Alimentos | Productos | Simples | Sin personalización |
| 🐟 **Pescadería** | Alimentos | Productos | Entrada + Sopa | Pasos personalizados |
| 🍕 **Pizzería** | Alimentos | Productos | Varios | Configurable |

---

## 🔄 Máquina de Estados

El bot opera con **18+ fases** definidas como constantes en `utils/phases.js`. Cada fase determina cómo se procesa el siguiente mensaje del usuario.

### Fases del Flujo Genérico

```
SELECCION_OPCION → BROWSE_IMAGES → SELECCION_PRODUCTO → SELECT_DETAILS
    → SELECT_QUANTITY → CONFIRM_ORDER → CHECK_DIR → CHECK_NAME
    → CHECK_TELEFONO → CHECK_PAGO → FINALIZE_ORDER
```

### Fases del Flujo Seguros Mascotas

```
INS_SALUDO → INS_FLUJO_GATO/INS_FLUJO_PERRO → INS_FLUJO_PERRO_PREMIUM
    → INS_DATOS_TITULAR (8 preguntas) → INS_DATOS_MASCOTA (5 preguntas)
    → INS_CONFIRMACION → INS_PAGO → INS_FINAL
```

### Principios de la Máquina de Estados

1. **Cada fase tiene un handler dedicado** → código limpio y testeable
2. **Transición explícita** → cada handler establece la siguiente fase
3. **Validación en cada entrada** → fase inválida → reinicio seguro a menú principal
4. **Persistencia en sesión** → el estado se mantiene en `ctx.sessions[jid]`

---

## 💼 Casos de Uso Reales

### 🐾 Seguros Mascotas (Seguros)

```
Usuario: "Hola"
Bot: 🐾 Hola, bienvenido... ¿A quién quieres cuidar hoy?
      1️⃣ Perro  2️⃣ Gato

Usuario: "1"  (selecciona Perro)
Bot: [Imagen Plan PLUS] Plan PLUS - Protección esencial
     1️⃣ Elegir este plan  2️⃣ Ver plan PREMIUM

Usuario: "1"  (elige PLUS)
Bot: ✍️ ¿Cuál es tu nombre completo?
→ Recolecta 8 datos del titular + 5 datos de la mascota
→ Muestra confirmación → Usuario confirma
→ Bot: Link de pago → Usuario paga y escribe "LISTO"
→ Bot: ✅ Registra en Google Sheets + notifica al admin
```

### 🍨 Mundo Helados (Alimentos)

```
Usuario: "Hola"
Bot: 🍦 ¡Bienvenido! Opciones: 1️⃣ Ver menú  2️⃣ Dirección  3️⃣ Encargos

Usuario: "1"
Bot: [Imágenes] Escribe el nombre del producto

Usuario: "Fresas mágicas"
Bot: [Imagen + info] Sabores disponibles: fresa, chocolate, vainilla...
     Elige sabor:

→ Usuario selecciona → elige toppings → cantidad → carrito
→ Checkout: dirección, nombre, teléfono, pago
→ Confirmación → registra en Google Sheets
```

---

## 🚀 Instalación Rápida

### Prerrequisitos

- Node.js 20
- Python 3.11+
- Google Chrome
- Cuenta de Google Cloud con Sheets API habilitada
- Cuenta de WhatsApp

### Backend (API + Google Sheets)

```bash
# Entorno virtual
python -m venv venv
source venv/bin/activate  # Linux/Mac
.\venv\Scripts\activate   # Windows

# Dependencias
pip install -r requirements.txt

# Configurar .env con GOOGLE_SHEET_ID y service_account.json
python manage.py migrate
python manage.py runserver 8001
```

### Bot WhatsApp

```bash
cd bot-wasap
npm install
npm start
# Escanear QR con WhatsApp
```

---

## 🗺️ Roadmap

| Fase | Estado | Descripción |
|------|--------|-------------|
| ✅ **Fase 1** | Completado | Máquina de estados, flujo básico de productos |
| ✅ **Fase 2** | Completado | Defensive coding, manejo de errores, logging |
| ✅ **Fase 3** | Completado | Lógica de saltos, flujo genérico multi-negocio |
| ✅ **Fase 4** | Completado | Flujo Seguros Mascotas (insuranceFlow) |
| 🔜 **Fase 5** | Pendiente | Panel web multi-tenant, dashboard de ventas |
| 🔜 **Fase 6** | Pendiente | Base de datos compartida (PostgreSQL) con aislamiento por schema |
| 🔜 **Fase 7** | Pendiente | Rate limiting por tenant, API keys, facturación |

---

## 📄 Licencia

MIT © [johanpovedadev](https://github.com/johanpovedadev)

---

<p align="center">
  <sub>Construido con ❤️ usando Node.js, Python, whatsapp-web.js y Google Sheets</sub>
</p>
