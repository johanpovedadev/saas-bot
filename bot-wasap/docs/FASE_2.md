# Fase 2 — Pruebas con chats reales y videos para vender el bot

Decidido con Johan el 29 nov 2026. La fase 1 (v2) dejó todo el pedido de la heladería atendido por el agente. La fase 2
es **que no vuelva a salir un error delante de Isa** (Mundo Helados, la primera clienta) y **mostrarlo en video**.

## 1. Pruebas con los chats reales (IA simulada)

**En fácil:** cogemos conversaciones de verdad que Johan guardó (en su carpeta de Descargas), le "volvemos a mandar" al
bot cada mensaje del cliente y miramos qué le habría contestado. Como la IA está simulada, no se gasta saldo: para cada
mensaje se escribe qué herramienta elegiría la IA (lo mismo que ya hacen las pruebas `test_heladeria_replay_*.js`), y
lo que se revisa es **lo que de verdad le llega al cliente**.

**Nombre técnico:** pruebas de regresión por *replay* (repetición) con *mocks* (simulacros) de la IA.
**Para recordarlo:** "replay" = repetir la jugada, como en el fútbol; "mock" = muñeco de práctica que hace de IA.

### Cómo se hace

1. Johan deja los chats en Descargas (exportados de WhatsApp como `.txt`, o capturas).
2. Se copian a `tests_sim/fixtures/chats_reales/` **sin datos personales**: nombres, teléfonos y direcciones se cambian
   por datos de prueba (los teléfonos con los prefijos sintéticos 57399...).
3. Por cada chat se arma un escenario: mensaje del cliente → herramientas que elegiría la IA → qué debe recibir.
4. Revisiones en TODOS los chats (si una falla, la prueba falla):
   - nunca "¿Cuántas unidades deseas?" (desde el 29 nov el helado entra con 1; "2" después = "que sean 2");
   - un "hola" a mitad del pedido no lo reinicia ni repite la bienvenida;
   - nada del formulario viejo ("sepáralos por comas", "Escribe *1*");
   - nunca el tiempo de entrega (regla de Isa);
   - precios y total siempre del catálogo, nunca de la IA;
   - los datos de entrega se piden en UN solo mensaje y no se repiten al cliente que vuelve;
   - la lista completa de toppings al agregar un producto que los admite (regla de Isa).
5. Lo que falle se arregla en el entendimiento de la IA (prompt, herramientas), **no con parches en el formulario**.

### Lo que NO se hace

- No se usa `scripts/heladeria-agent/replay.js` con la IA real (gasta saldo; solo si Johan lo pide con `ALLOW_REAL_AI=1`).
- No se suben al repo chats con datos personales reales.

### Estado (30 nov 2026)

- ✅ Chats reales leídos desde Descargas (`_mh_chats`: 7 chats de clientes de sep-nov 2026, ~130 mensajes de clientes).
- ✅ `test_frases_reales_clientes.js`: 25 casos con las frases tal cual ("ron pasa", "3 leche", "Q pena, en cuanto
  tiempo llega el domicilio?", "Una de 18 y una de 16", "Se puede pagar cuando se vaya a recoger"...). Ya encontró 2
  errores reales, corregidos:
  1. "Se puede pagar cuando se vaya a recoger" no se tomaba como forma de pago (el bot la volvía a preguntar).
  2. Con dos productos en un mensaje, al pasar al segundo solo salía "¿Le agregamos toppings?" sin decir para cuál.
- Siguiente: más casos de los chats (pedidos completos de Mirna Polo y Placas Y Passion Frut) y los 16 casos del
  diagnóstico de octubre (`_mh_chats/DIAGNOSTICO_LOGS_BOT_HELADERIA_OCT2026.md`) que aún no tengan prueba.

## 1b. Cómo lo hacen las empresas grandes (y qué aplicamos)

Fuentes: Anthropic ("Demystifying evals for AI agents"), Sierra (τ-bench), Uber, Intercom Fin, Twilio.

| Práctica | En fácil | Nombre técnico | Aquí |
|---|---|---|---|
| Darle al bot toda la información | el catálogo dice qué trae cada cosa y cómo le dicen los clientes | *grounding* / RAG | pendiente: columnas "también le dicen" y "trae" en el Sheet |
| Una herramienta para cada pregunta | "¿qué hay con X?", "¿cuánto vale?", "¿a qué hora?"... | *tool coverage* | ✅ "¿qué hay con gomitas?" (#232) |
| Cada error real = una prueba | el mismo error no vuelve | *regression evals* | ✅ `test_frases_reales_clientes.js` |
| Cliente simulado | otra IA hace de cliente (afanado, mayor, con errores) | *simulated user* | con guion: `tests_sim` (39 escenarios). Con IA real: solo si Johan lo aprueba, con tope de gasto |
| Acertar SIEMPRE, no una vez | correr la misma prueba varias veces | *pass^k* | solo con IA real (mismo permiso) |
| Mirar producción todos los días | un detector marca lo raro y una persona lo revisa | *observability* | ✅ detector de humo (`services/replyAudit.js`) en la revisión diaria por Telegram |

### Detector de humo (30 nov 2026)

Cada respuesta del agente se revisa antes de enviarla y lo sospechoso se anota para la revisión diaria de Johan
(`services/dailyReview.js`, por Telegram, con `DAILY_REVIEW=1`): "no tenemos X", formulario viejo, IA sin responder,
cliente molesto ("no me entiendes", "con una persona"), sin respuesta. No guarda lo que escribió el cliente (ADR-014),
solo el tipo de señal y el chat con su link. El MISMO detector es el que revisa las pruebas de frases reales.

## 2. Videos para vender el bot (estilo Romuald)

Estudiamos crearvideoviral.com (29 nov 2026): es una carpeta de instrucciones para Claude Code que hace reels
explicativos de 30-60 s (guion con gancho → voz con ElevenLabs → animación con HyperFrames → subtítulos y sonidos →
MP4 vertical). No hace falta comprarla: lo mismo se puede hacer aquí. Lo que sirve es la receta:

- gancho en los 2 primeros segundos;
- UN solo dato o caso por video;
- subtítulos grandes, 30-60 s, vertical 1080×1920;
- cierre con una pregunta o una invitación clara.

**Primer video propuesto:** "Así le responde el bot a un cliente a las 11 p. m., con la heladería cerrada", con una
conversación real de Mundo Helados (datos del cliente cambiados) que haya pasado las pruebas del punto 1.

Orden: primero el punto 1 (el bot sin errores para Isa), después el video.

## 3. Pendiente conocido

- El menú viejo por pasos (solo atiende cuando la IA no responde, por ejemplo sin saldo en Gemini) todavía pregunta la
  cantidad. Desde el 29 nov el dueño recibe un aviso por WhatsApp cuando la IA se queda sin saldo, para recargarla.
