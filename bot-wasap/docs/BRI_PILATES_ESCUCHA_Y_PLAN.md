# Bri Pilates — escucha en la nube y plan (2 dic 2026)

Compromiso con Bri para el 2 de diciembre: **empezar a escuchar su WhatsApp para aprender cómo atiende** (qué responde,
horarios, cómo agenda) y dejar listo cómo ella **prende o apaga el bot en cada chat** desde el CRM. Después: estados de
WhatsApp, respuestas y citas (contrato con Bri).

## 1. Escucha (ya)

**En fácil:** un "oído" conectado al WhatsApp de Bri que solo lee y guarda (cifrado) las conversaciones. No contesta nada.
Corre en Oracle, aparte de Mundo Helados y de Lion Platform.

- Código: `lion-readonly-bot.js` + `lion-readonly-config.js` (el mismo escucha de Service Store VIP, ahora configurable).
- Vinculación **con código de 8 letras** (sin QR): WhatsApp → ⋮ → Dispositivos vinculados → Vincular un dispositivo →
  *Vincular con número de teléfono*. Término: *pairing code*.
- Servidor: `deploy/oracle/escucha_bri.sh 57XXXXXXXXXX` → crea token y clave (sin mostrarlos), revisa que el puerto 8097
  esté libre, prende el contenedor `escucha-bri` (proyecto `lion-escucha`), crea el negocio "Bri Pilates" y su bot en
  Lion Platform si no existen, y muestra el código para Bri.
- Las conversaciones se ven en Lion Platform (Leads del negocio Bri Pilates). Retención: 90 días.

## 2. Aprender cómo atiende (con lo que escuche)

Con unos días de conversaciones: preguntas frecuentes, cómo responde, horarios reales y cupos, cómo confirma, tono. De ahí
sale la ficha del negocio y los casos de prueba (como `test_frases_reales_clientes.js` de Mundo Helados).

## 3. Prender/apagar el bot por chat desde el CRM

Ya existe en Lion Platform para los bots que responden (Leads → conversación → "Silenciar chat"; usa `/chats/mute`,
`/chats/unmute`, `/chats/reactivate` del bot). Falta: mostrar en la lista qué chats están silenciados y un interruptor
general. Se activa cuando el bot de Bri pase de escuchar a responder.

## 4. Después (contrato)

- Estados de WhatsApp programados (promos, cupos libres) con aprobación de Bri.
- Confirmar asistencia a clases y liberar el cupo si no viene.
- Agente (mejoras de Mundo Helados): entiende sin formulario, no reinicia con un "hola", sobrevive a reinicios, detector
  de respuestas sospechosas, pruebas con chats reales.
- Pendiente de aclarar con Bri: "Sergio exclusivo", cupos de 6 a 10 vs. solo 6 a 7 a. m., qué vende sin ella.
