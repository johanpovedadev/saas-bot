# Estudio: cómo conversa la IA de Meta y qué copiamos (y qué no) para la v2

**Fecha:** 28 nov 2026 · **Pedido de Johan:** "toma de cómo habla y todo el proceso que lleva la IA de Meta para
mejorar el bot… necesitamos hacer uno mucho mejor que el de Meta".

**Fuentes (chats reales):** la IA de Meta en el WhatsApp 313 de Johan (cliente Alexander pidiendo arreglo de PC,
19 nov 2026; Javier preguntando por la API de WhatsApp, 7 nov 2026), la prueba de Johan con el bot de la heladería
(28 nov 2026) y las conversaciones de Isa con el bot (mayo–nov 2026).

## 1. Cómo conversa Meta (el patrón, paso a paso)

| Paso | Ejemplo real | Lo copiamos |
|---|---|---|
| **Usa el nombre** del cliente en cada respuesta | "Gracias por contarme, Alexander." | ✅ si lo sabe (sin abusar: no en todos los mensajes) |
| **Acusa recibo con empatía** de lo que dijo, antes de nada | "Eso de quedarse sin espacio hace que el pc se ponga muy lento, lo vemos bastante." | ✅ una frase, no un párrafo |
| **Conecta con lo que vende el negocio**, en negrita y corto | "Hacemos *mantenimiento, optimización y diagnóstico*…" | ✅ solo si sirve a lo que preguntó |
| **Una pregunta de diagnóstico con ejemplos/opciones** | "¿Es mecánico (HDD) o sólido (SSD)?" · "pantalla negra, letras, líneas de colores…" | ✅ preguntas con opciones concretas ayudan a mayores y niños |
| **Propone el siguiente paso** sin esperar a que el cliente lo pida | "¿Te sirve que lo agendemos?" | ✅ = nuestra regla "llegar siempre a un acuerdo" |
| **Pide los datos que faltan en UN mensaje**, diciendo exactamente cuáles | "dime tu nombre completo, qué fecha prefieres y a qué hora" | ✅ pero solo los que faltan y usando los que ya tiene |
| **Usa datos reales** (calendario) y ofrece **dos opciones concretas** | "¿Te sirve el sábado a las 3:00 p. m. o a las 5:00 p. m.?" | ✅ con el catálogo y las reglas del negocio |
| **Recapitula antes de pasar a una persona** | "Recapitulando: necesitas visita técnica…" | ✅ el resumen va para el dueño, corto |
| **Espejo del tono**: cálido con quien es cálido, de usted con quien es formal | (Johan: con su novia el bot fue cariñoso porque ella le habla así) | ✅ ya lo tenemos (`conversationStyle`) |

## 2. Dónde falla Meta (y la v2 debe ser mejor)

| Falla de Meta | Ejemplo real | Cómo lo hace mejor la v2 |
|---|---|---|
| **Bucle sin salida:** probó 6 horarios uno por uno y todos "ocupados" antes de ofrecer la salida manual | Alexander escribió 6 veces antes de "forma manual" | Al **segundo** intento fallido pasa a una persona (regla "no entiende 2 veces") y ofrece primero lo que SÍ hay |
| **Recapitula de más:** repite en cada mensaje todo lo que ya probó | "Ya probé sábado 11, 2, 3, 4, lunes 10 y martes 10…" | Recap solo al pasar al dueño, en 1–2 líneas |
| **Responde a otros bots** y se presenta con otro nombre | "Soy el asistente de Ruta De Viaje Lion" a la respuesta automática de una panadería | Detectar respuestas automáticas (saludos de bienvenida/fuera de horario) y no contestarles |
| **No sabe del negocio más allá de lo general** | "Somos Ruta De Viaje Lion" a quien pregunta por una panadería | La v2 lee la **ficha** y el **catálogo real** |
| **No toma pedidos ni cobra** | Solo agenda/conversa | La v2 arma el pedido completo, calcula el total con el catálogo y lo deja listo para el dueño |

## 3. Reglas de la v2 que salen de este estudio

1. **Primero responde lo que preguntó**, con empatía en una frase, y después una sola pregunta para avanzar (con opciones si ayuda).
2. **Siempre propone el siguiente paso** con algo concreto (dos opciones), nunca deja la conversación abierta.
3. **Pide solo lo que falta**, todo junto si son datos cortos; usa lo que el cliente ya dijo y lo que se guardó de la vez pasada ("¿a la misma dirección de la Cra 23 #20-10?").
4. **Nunca repite** lo que ya dijo ni recapitula de más; recap solo para el dueño.
5. **Nunca inventa** datos ni excusas ("se me cruzaron los cables" está prohibido); una disculpa corta como máximo.
6. **Dos intentos y pasa a una persona**, con un resumen corto para el dueño.
7. **Espejo del tono** del cliente (cariñoso, formal, de afán, neutro).
8. **Reglas fijas del negocio** por encima de todo (heladería: lista completa de toppings siempre; nunca decir el tiempo de entrega).

## 4. Cómo se prueba que somos mejores
Cada caso de este documento y de `V2_PEDIDOS_REQUISITOS.md` se vuelve una prueba con IA simulada (conversación de
entrada → lo que el bot debe y no debe responder). La v2 se prende en la heladería solo cuando pasa todas.

## Términos
| Término | Qué es | Truco |
|---|---|---|
| **Benchmark** | Comparar tu sistema contra uno de referencia (aquí, Meta) con casos iguales | *bench* = banco de pruebas |
| **Few-shot** | Darle a la IA unos pocos ejemplos de cómo responder | *few shots* = pocos disparos de ejemplo |
| **Mirroring** (espejo) | Responder con el mismo tono del cliente | como un espejo |
| **Handoff** | Pasar la conversación a una persona | *hand off* = pasar de mano |
