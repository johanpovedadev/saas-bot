# Creador de agentes en un mensaje (Lion IA)

**Fecha:** 26 dic 2026 · **Pedido de Johan:** "quiero generar esto para Lion IA, más fácil que lo fácil", después de ver
la historia de Nicolás Rojas, fundador de Dapta ("Cómo construí 2 empresas que facturan $6 millones al año").

## De dónde sale la idea

En el video, Nicolás cuenta que a Dapta le fue bien por dos cosas:

1. **Ser lo más fácil para crear un agente.** "Uno solo pone un prompt, como quiero un agente de voz que reciba mis
   llamadas, y listo, sale." Todo es autoservicio.
2. **Conseguir clientes con videos en redes.** La persona ve el video, busca la marca, crea su cuenta y paga sola.

También cuenta que el primer año fracasaron vendiéndole a programadores (muchos likes, nadie pagaba) y que despegaron
cuando le vendieron a gente no técnica algo **crítico para el negocio**: vender y atender clientes. Lion IA ya está en
ese lugar (citas por WhatsApp); lo que faltaba era el punto 1: que crear el agente fuera así de fácil.

## En fácil

Antes, para montar un agente de citas había que llenar la ficha a mano (`config/fichas/<negocio>.json`): servicios,
precios, duración, profesionales, horario por día... Ahora el dueño **cuenta su negocio en un mensaje**, como se lo
contaría a un amigo, y Lion arma la ficha sola:

> Hola, soy Juan y tengo la Barbería El Parche en Kennedy. Somos dos: yo y Camilo. Corte $25.000 (media hora), barba
> 15 mil, corte + barba 35k que dura una hora. Atendemos lunes a viernes de 9 a 7 y sábados de 8 a 2.

Lion devuelve la ficha lista y la lista de lo que falta preguntar (la dirección, un precio que no dijo, el WhatsApp que
recibe los avisos).

## Cómo se usa (hoy, desde la consola)

```bash
cd bot-wasap
# 1. Vista previa: muestra la ficha y lo que falta. No guarda nada.
node scripts/crear_agente.js --clave barberia-el-parche --archivo mensaje-del-dueno.txt
# 2. Si se ve bien, guardarla.
node scripts/crear_agente.js --clave barberia-el-parche --archivo mensaje-del-dueno.txt --guardar
```

Hace **una sola llamada** a la IA real (Gemini) por negocio. Después, lo de siempre para prender un bot: `.env.<clave>`
con `BUSINESS_KEY=<clave>` y `CITAS_AI_AGENT=1`, los números en `config/businesses/<clave>.private.json` (solo en el
servidor) y su contenedor con `deploy/oracle/bot_evolution.sh`.

## Los candados (la IA propone, el programa firma)

| Candado | Qué hace |
|---|---|
| Precios solo del mensaje | Si la IA pone un precio que el dueño no escribió, se borra y queda "el valor lo confirma el negocio". Entiende "$25.000", "25 mil", "25k". |
| Horario real | Una hora que no existe (25:00), una franja que cierra antes de abrir o un día inventado se descartan, y se avisa. |
| Duración | Si el mensaje no dice cuánto dura un servicio, queda de 30 minutos y se avisa para confirmarlo. |
| Sin celulares | Ningún número de celular queda en la ficha ni en la configuración: el repo es público. |
| Misma revisión del bot | La ficha pasa por `businessCard.validate`, la misma que usa el bot al arrancar. |
| No pisa | Si ya existe un negocio con esa clave, no lo reemplaza (salvo `--reemplazar`). |
| IA caída o respuesta rara | Mensaje claro y no se guarda nada. |

## Lo que sigue (no está construido)

1. **Que el dueño lo haga solo:** el mismo creador detrás de un formulario de una sola caja en Lion Platform o de un
   chat en WhatsApp ("cuéntame tu negocio"). Es el autoservicio de Dapta.
2. **Desde una foto o un audio:** la lista de precios en foto o un audio del dueño, transcritos, entran por el mismo
   camino (el bot ya transcribe audios y fotos).
3. **Video para redes:** Lion mostrando cómo un mensaje se vuelve un agente, como gancho del embudo.

## Términos (para aprender)

| Término | Qué es | Truco para recordarlo |
|---|---|---|
| **Onboarding** | Dar de alta a un cliente nuevo | *on board* = subir al barco |
| **Autoservicio** (*self-service*) | El cliente lo hace solo, sin que nadie lo atienda | como la caja de autopago del súper |
| **Extracción de datos** (*data extraction*) | Sacar campos ordenados de un texto libre | sacar los ingredientes de una receta contada |
| **Salida estructurada** (*structured output*) | Pedirle a la IA JSON con una forma fija | un formulario que la IA llena |
| **Grounding** | Todo dato sale del mensaje del dueño, nada inventado | con los pies en la tierra (*ground*) |
| **Validación** | El programa revisa lo que propuso la IA antes de guardarlo | la IA propone, el programa firma |
| **Product-led growth** | Crecer porque el producto es tan fácil que se vende solo (lo que hizo Dapta) | el producto es el vendedor |

## Archivos

- `v2/creadorAgente.js` — arma y revisa la ficha (`crearDesdeMensaje`, `guardar`).
- `scripts/crear_agente.js` — la puerta desde la consola.
- `test_creador_agente.js` — 42 pruebas con IA simulada.
