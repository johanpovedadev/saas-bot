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
