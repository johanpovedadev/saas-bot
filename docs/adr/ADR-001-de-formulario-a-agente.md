# ADR-001 — De formulario a agente (versión 2)

- **Fecha:** 27–28 nov 2026
- **Estado:** aceptada
- **Decide:** Johan Poveda Saray

## Contexto
La versión 1 atiende con una **máquina de estados** de 18+ fases (menú → producto → sabores → toppings → dirección →
nombre → pago → confirmación). En 2026 se le agregó un agente con IA (`handlers/agent/cartAgent.core.js` + un plugin por
negocio), pero solo para armar el carrito: los datos de entrega siguieron en el formulario. En pruebas reales:
- el bot repetía preguntas cuando el cliente pedía varias cosas a la vez (el formulario mandaba su paso aunque no encajara);
- la heladería perdió pedidos por bucles (p. ej. un Banana Split en oct 2026);
- cada negocio nuevo necesitaba su propio plugin (heladería ~1.500 líneas, pescadería ~700).

## Decisión
Pasar a **agentes que leen una ficha** (versión 2, carpeta `bot-wasap/v2/`):
- Un solo cerebro por conversación, que ve todo el estado (ficha del negocio + ficha del pedido) en cada mensaje.
- El negocio se describe con datos (`config/fichas/<negocio>.json`), no con código.
- Los pasos fijos desaparecen; quedan **candados** que el sistema verifica (precios del catálogo, total calculado por el
  sistema, datos completos antes de confirmar, paso a una persona si no entiende 2 veces).

Se hace con el **patrón estrangulador** (*strangler pattern*): la v2 crece al lado de la v1 en el mismo repositorio y la
reemplaza por partes. Primero la Recepcionista (responde y pasa al dueño), luego la toma de pedidos completa, y al final
la heladería se migra y se apaga el formulario.

## Alternativas descartadas
- **Seguir parchando la v1:** cada arreglo tocaba otra fase; no termina nunca.
- **Repositorio nuevo desde cero:** semanas sin vender y se pierde la historia del proyecto.

## Consecuencias
- Negocio nuevo en minutos (ficha) en vez de días (plugin).
- Más uso de IA por mensaje (se controla con el modelo barato y, más adelante, enrutamiento con OpenRouter).
- Mientras dure la migración conviven v1 y v2; `handlers/agent/agentRegistry.js` decide cuál atiende cada negocio.
