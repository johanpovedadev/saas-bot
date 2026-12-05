# Freno bot contra bot (5 dic 2026)

**Origen:** el bot de Bri Pilates se encontró con OTRO bot, se respondieron sin parar y WhatsApp le bloqueó el celular
a Bri (casi tocó reinstalar WhatsApp). Mundo Helados tiene el mismo miedo.

**En fácil:** una persona no contesta en 2 segundos cada vez, no escribe 80 letras en 8 segundos, no repite el mismo
mensaje justo después de cada respuesta ni manda 15 mensajes en 2 minutos. Otro bot sí. Si un chat se ve así, el bot
**deja de contestarle a ese chat por 12 horas** y la dueña recibe **un solo aviso** con el enlace al chat.

**Técnico:** limitador de frecuencia (*rate limiter*) + cortacircuitos (*circuit breaker*). Para recordarlo: como el
taco de la luz de la casa, si pasa demasiada corriente, se baja solo.

| Regla | Valor por defecto | Variable |
| --- | --- | --- |
| Contesta al instante después del bot, 3 veces seguidas | 2,5 s (u 8 s si el texto tiene 80+ letras) | `LOOP_GUARD_FAST_MS`, `LOOP_GUARD_LONG_FAST_MS`, `LOOP_GUARD_FAST_STREAK` |
| Mismo mensaje repetido justo después del bot | 3 veces en 10 min | `LOOP_GUARD_REPEAT`, `LOOP_GUARD_REPEAT_WINDOW_MS` |
| Mensajes entrantes de un chat | 15 en 2 min | `LOOP_GUARD_IN_BURST`, `LOOP_GUARD_IN_WINDOW_MS` |
| Mensajes del bot a un chat | 15 en 2 min | `LOOP_GUARD_OUT_BURST`, `LOOP_GUARD_OUT_WINDOW_MS` |
| Mensajes del bot en total | 60 en 1 min → pausa de 5 min | `LOOP_GUARD_GLOBAL_BURST`, `LOOP_GUARD_GLOBAL_PAUSE_MS` |
| Silencio del chat | 12 horas | `LOOP_GUARD_MUTE_MS` |

- Los números de la administración nunca se frenan y sus avisos siempre salen.
- Vive en `services/botLoopGuard.js`; se usa en `services/bot_core.js#say` (antes de enviar) y en
  `handlers/handler.js#processSocketMessage` (al recibir). Sirve para **todos** los negocios.
- `LOOP_GUARD=0` lo apaga. En las pruebas automáticas va apagado salvo `LOOP_GUARD=1`.
- Pruebas: `test_freno_bot_contra_bot.js`.
