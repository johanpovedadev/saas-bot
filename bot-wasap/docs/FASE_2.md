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
