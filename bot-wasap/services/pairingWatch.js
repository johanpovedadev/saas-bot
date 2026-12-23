'use strict';

/**
 * Esperar la vinculación sin reiniciarse en bucle (14 dic 2026, bot de Bri Pilates).
 *
 * Qué pasaba: WhatsApp desvinculó la sesión; el bot pedía un código para volver a vincular, nadie lo ponía, a los
 * 5 minutos se rendía ("READY TIMEOUT"), salía y PM2/Docker lo volvía a prender con un código nuevo… 8+ veces.
 *
 * Ahora: si el bot está esperando que lo vinculen (llegó un código o un QR), no se rinde: se queda esperando y manda
 * el código a Telegram (Jarvis) para que alguien lo ponga en el celular. Como el código cambia cada ~3 min, reenvía el
 * nuevo como mucho cada 15 min (para no llenar de mensajes). Cuando se vincula ("ready"), avisa y deja de mandar.
 *
 * Técnico: evita un "crash loop" distinguiendo un fallo real de un estado de espera legítimo (esperar acción humana).
 * Para recordarlo: el portero no cierra el edificio porque alguien no ha llegado; espera y le vuelve a timbrar.
 */

const DEFAULT_GAP_MS = 15 * 60 * 1000;

function createPairingWatch({ send, now = () => Date.now(), gapMs = DEFAULT_GAP_MS, label = 'bot' } = {}) {
    let waiting = false;
    let lastSentAt = null;
    let sentCount = 0;
    let linked = false;
    let lastCode = null;
    let lastCodeAt = null;
    let lastSendOk = null;

    return {
        /** Llegó un código de vinculación (o un QR: code = null). Devuelve true si mandó aviso. */
        async onCode(code) {
            waiting = true;
            linked = false;
            const t = now();
            if (code) { lastCode = code; lastCodeAt = t; }
            if (lastSentAt !== null && t - lastSentAt < gapMs) return false;
            lastSentAt = t;
            sentCount++;
            const text = code
                ? `🔑 ${label}: WhatsApp pide volver a vincular el bot.\nCódigo: ${code}\nEn el celular del negocio: WhatsApp → Dispositivos vinculados → Vincular un dispositivo → "Vincular con el número de teléfono".\nEl código cambia cada ~3 min: el vigente siempre sale en Jarvis con /logs ${String(label).split(' ')[0].toLowerCase()}.`
                : `📷 ${label}: WhatsApp pide volver a vincular el bot (código QR).`;
            try { lastSendOk = !!(await send(text)); } catch (_) { lastSendOk = false; }
            return lastSendOk;
        },
        /** El bot se conectó. Avisa solo si antes había pedido vinculación. */
        async onReady() {
            const was = waiting;
            waiting = false;
            if (was && !linked) {
                linked = true;
                try { await send(`✅ ${label}: quedó vinculado y funcionando.`); } catch (_) { /* no es grave */ }
            }
            return was;
        },
        /** true mientras espera que alguien ponga el código: en ese caso NO hay que reiniciarse. */
        isWaiting() { return waiting; },
        /** Último código recibido (null si no ha llegado ninguno). */
        currentCode() { return lastCode; },
        /** Hace cuánto llegó el último código, en ms (null si nunca). Un código vive ~3 min. */
        codeAgeMs() { return lastCodeAt === null ? null : now() - lastCodeAt; },
        stats() { return { waiting, sentCount, lastSentAt, lastSendOk, lastCode, lastCodeAt }; }
    };
}

module.exports = { createPairingWatch, DEFAULT_GAP_MS };
