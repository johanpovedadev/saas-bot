# Versión 2 — toma de pedidos con agente: requisitos

**Fuente:** prueba real de Johan en la heladería (28 nov 2026) y pedidos explícitos de Isa (dueña de Mundo Helados).
Cada punto se vuelve una prueba con IA simulada antes de pasar la heladería a la v2.

## Lo que salió bien (se mantiene)
- Entiende lo que piden, recomienda productos con precio y arma el pedido con sabores y toppings por producto.
- El total es exacto (prueba: Ensalada de Frutas con Helado + queso, Copa Payasito + Zucaritas = $37.500).
- Habla como el cliente: si el cliente es cariñoso ("amor", "mi vida"), el bot también; si es seco, el bot es seco.

## Reglas del negocio que NO cambian (son fijas, no las decide la IA)
1. **La lista completa de toppings se envía siempre** al agregar un producto que los admite, la pidan o no (Isa: da ganas de comprar más).
2. **Nunca se le dice al cliente cuánto se demora el pedido en llegar.**
3. Todas las reglas que ya tiene la heladería (precios del catálogo, sabores por producto, escalamiento a Isa, etc.).

## Lo que falló y la v2 debe resolver
| # | Falla en la prueba | Cómo debe quedar |
|---|---|---|
| 1 | Con varios productos a la vez se le perdía el hilo: volvió a preguntar sabores ya anotados y la cantidad dos veces | La IA ve la **ficha completa del pedido** en cada mensaje (cada línea con producto, cantidad, sabores, toppings) y no pregunta lo que ya está |
| 2 | "¿Cuántas unidades de Zucaritas?" | Un topping es uno por producto salvo que el cliente diga otra cosa |
| 3 | Pidió la dirección dos veces; al confirmar, el formulario viejo la volvió a pedir con el mensaje largo "separado por comas" | **Los datos los toma la IA** (dirección, nombre, teléfono, pago), pregunta solo lo que falta y usa lo que ya le dieron |
| 4 | "La misma dirección" → "se me cruzaron los cables" | Entender "la misma" / "lo de siempre" con la memoria del cliente |
| 5 | Excusas inventadas ("como tengo tantos pedidos…") | Nunca inventar excusas; máximo una disculpa corta |

## Clientes que vuelven (pedido de Johan)
- Guardar **los últimos datos** (dirección, nombre, teléfono, forma de pago) y **el último pedido** de cada cliente.
- Si vuelve: no pedirle otra vez los datos; ofrecer "¿lo mismo de la vez pasada?" y permitir cambiarlo (otro sabor, agregar topping, quitar algo).
- Solo lo último (no un historial largo).

## Qué desaparece en la v2
El "flujo de datos" por pasos fijos (fases ASK_ADDRESS, ASK_NAME…, el mensaje "separado por comas"). Lo que queda son
**candados** que el sistema revisa antes de confirmar: el pedido tiene productos válidos, dirección (o recoge), nombre y
forma de pago; los precios salen del catálogo; el total lo calcula el sistema, no la IA.

## Estado (29 nov 2026): todo el pedido con el agente

| # | Requisito | Cómo quedó | Dónde |
|---|---|---|---|
| 1 | Ficha completa del pedido en cada mensaje | La IA recibe el carrito con producto, cantidad, sabores, toppings y notas, y los datos de entrega | `heladeria.agent.js` `describeState` |
| 2 | Topping = uno por producto | Sin "¿cuántas unidades de Zucaritas?" (prueba) | `test_v2_pedido_completo_agente.js` |
| 3 | Los datos los toma la IA | Al confirmar el carrito se pide TODO lo que falta en un solo mensaje; el teléfono es el del WhatsApp; ni "1" abre el formulario viejo | `v2/datosEntrega.js`, `plugin.datosPorAgente` |
| 4 | "La misma dirección" | Herramienta `usar_datos_anteriores` con los datos guardados del último pedido (si no hay, no inventa: los pide) | `cartAgent.core.js` |
| 5 | Sin excusas inventadas | Regla en el redactor y en las instrucciones de la IA | `conversationWriter.js`, `heladeria.agent.js` 12d |
| — | Cliente que vuelve | Sus datos y su último pedido se rellenan solos y se muestran en el resumen para que diga "sí"; "lo mismo de la vez pasada (pero con…)" = `repetir_ultimo_pedido` + los cambios | `v2/datosEntrega.js`, `cartAgent.core.js` |
| Isa 1 | Lista completa de toppings siempre | Al agregar un producto que los admite llega la lista completa con precios | presentador (sin cambio) + prueba |
| Isa 2 | Nunca el tiempo de entrega | Filtro final después de la IA: si una frase promete minutos u horas, se cambia por "En lo que demoramos en preparar 😋🥰 y el domi en llegar 🛵" | `v2/reglasFijas.js` |

Prueba de punta a punta (IA simulada): `node test_v2_pedido_completo_agente.js`.
