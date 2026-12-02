# Agente de Bri Pilates (1 dic 2026)

**En fácil:** antes había dos bots de menú (uno para personas nuevas y otro para clientas). Ahora hay **un solo
agente** en el número de Bri: entiende lo que le escriben, responde con los datos reales del estudio, agenda, mueve y
cancela clases de verdad, y le pasa a Bri lo que no puede resolver. Es lo mismo que se hizo con Mundo Helados.

**Términos:** *agente* = la IA decide qué hacer; *herramienta* = la acción que hace el programa (agendar en la base y en
el Calendar); *grounding* = la IA solo dice datos que existen. Para recordarlo: **la IA habla, el programa firma**.

## Cómo funciona

| Pieza | Dónde |
| --- | --- |
| Agente | `handlers/flows/pilates.agent.js` |
| Ficha del estudio (precios, horario, reglas) | `config/fichas/pilates_clientas.json` |
| Agenda real (días, horas, cupos) | `services/pilatesStore.js`; se edita desde el panel |
| Audios y comprobantes | `pilates_clientas.flow.js#handleMedia` (el audio transcrito llega al agente como texto) |
| Aviso de la tarde anterior | `services/pilatesDayBeforeReminders.js` (5 a 7 p. m.) |
| Encendido | `PILATES_AI_AGENT=1` con `BUSINESS_KEY=pilates_clientas`, o el interruptor de IA de Lion Platform |
| Pruebas | `test_pilates_agente.js` (IA simulada, base temporal) |

Cada turno, la IA recibe la ficha, **quién escribe** (clienta con paquete, persona nueva o alguien que ya tomó su
cortesía), sus próximas clases, los **cupos libres reales** de los próximos días y la conversación. Responde en JSON con
una acción: `responder`, `agendar`, `reagendar`, `cancelar`, `ver_clases`, `no_sabe`, `no_entendi` o `pasar_al_dueno`.

## Reglas que cumple

- **Persona nueva:** pide el nombre y agenda su clase de cortesía (una sola vez). A Bri le llega el aviso.
- **Ya tomó la cortesía:** le cuenta el plan; si quiere seguir, pasa a Bri para confirmar el pago.
- **Clienta:** agenda dentro de su paquete y le cuenta su avance ("Llevas 2 de 4 clases este mes 💪"). Si ya lo usó todo, pasa a Bri.
- **Hora llena:** ofrece los cupos más cercanos y, si la quiere sí o sí, el **servicio exclusivo**. Bri valida el precio y la disponibilidad; el agente nunca da precio.
- **Menos de 2 horas para la clase:** no cancela ni mueve solo; le avisa a Bri.
- **Precios y cifras:** solo los de la ficha y la agenda. Si la IA inventa, la respuesta se descarta y se pide otra.
- **Confirmaciones:** las escribe el programa con lo que de verdad quedó guardado.
- **Nunca sin respuesta:** con la IA caída responde "ya le paso tu mensaje a Bri" y le avisa a ella. Si piden a Bri, si la persona está molesta o si no se entiende 2 veces seguidas, pasa el chat.
- **Recordatorios:** solo la tarde anterior. El de 30-45 minutos antes quedó apagado (`PILATES_REMINDER_30MIN=1` lo prende).

## Horario cargado

Lunes, miércoles y viernes. Las clases van de 6 a 10 a. m., pero por ahora solo hay cupos a las **6:00** y a las **7:00**.
Son 6 cupos por clase hasta que Bri confirme el número real. Las clases son virtuales y duran 1 hora. El plan cuesta
**$400.000 por 4 clases al mes**.

## En Oracle

```bash
bash ~/lion-stack/saas-bot/deploy/oracle/bri_bot.sh 573028465015   # número de pruebas
bash ~/lion-stack/saas-bot/deploy/oracle/bri_bot.sh 57XXXXXXXXXX   # después, el de Bri
```

- Corre en un contenedor aparte (`-p lion-bri`, servicio `bri-bot`) con el puerto de estado **8098**. El script revisa
  que el puerto esté libre.
- Crea el negocio y el bot en Lion Platform (si no existen) y muestra el **código de 8 letras** para vincular.
- Al cambiar de número, cierra la sesión vieja y pide un código nuevo.
- La escucha (`escucha_bri.sh`, puerto 8097) es aparte y puede vivir en el mismo número: WhatsApp acepta hasta 4
  dispositivos vinculados.

## Pendiente con Bri

Cupo máximo por clase, horarios de la noche, embarazadas y lesiones, tiempo para cancelar, plataforma de la clase,
condiciones de la cortesía, valor del servicio exclusivo, datos de pago, preguntas frecuentes y su correo.
