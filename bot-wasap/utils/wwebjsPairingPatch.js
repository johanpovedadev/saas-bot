'use strict';

/**
 * Código de vinculación de WhatsApp que sí funciona (14 dic 2026, bot de Bri Pilates).
 *
 * Qué pasaba: WhatsApp Web cambió por dentro. La versión 1.34.7 de whatsapp-web.js buscaba la pieza de "vincular con
 * número" en un lugar viejo (window.AuthStore.PairingCodeLinkUtils) y fallaba con un error mudo ("t"): el bot nunca
 * daba código, o daba uno que el celular rechazaba ("No se pudo vincular el dispositivo").
 *
 * Arreglo: la 1.34.8 ya la busca en el lugar nuevo (window.require('WAWebAltDeviceLinkingApi')). En vez de subir toda la
 * librería (la comparten Mundo Helados y los escuchas, y un cambio de dependencias no se instala solo en el servidor),
 * se trae SOLO esa función, como el parche de id._serialized. Si la página no tiene el lugar nuevo, usa el viejo.
 *
 * Técnico: "monkey patch" (reemplazar un método de una librería en tiempo de ejecución) con "fallback".
 * Para recordarlo: cambiarle una sola pieza al carro en vez de cambiar el carro.
 */

function applyPairingPatch(Client, deps = {}) {
    if (!Client || !Client.prototype || typeof Client.prototype.requestPairingCode !== 'function') return false;
    if (Client.prototype.requestPairingCode.__lionPatched) return true;
    const { exposeFunctionIfAbsent } = deps.puppeteerUtil || require('whatsapp-web.js/src/util/Puppeteer');
    const { Events } = deps.constants || require('whatsapp-web.js/src/util/Constants');

    async function requestPairingCode(phoneNumber, showNotification = true, intervalMs = 180000) {
        await exposeFunctionIfAbsent(this.pupPage, 'onCodeReceivedEvent', async (code) => {
            this.emit(Events.CODE_RECEIVED, code);
            return code;
        });
        return await this.pupPage.evaluate(async (phoneNumber, showNotification, intervalMs) => {
            const api = () => {
                try {
                    if (typeof window.require === 'function') return window.require('WAWebAltDeviceLinkingApi');
                } catch (_) { /* página vieja */ }
                return window.AuthStore && window.AuthStore.PairingCodeLinkUtils;
            };
            const getCode = async () => {
                let a = api();
                for (let i = 0; !a && i < 120; i++) { await new Promise((r) => setTimeout(r, 250)); a = api(); }
                if (!a) throw new Error('WhatsApp Web no tiene la función de vincular con número');
                a.setPairingType('ALT_DEVICE_LINKING');
                await a.initializeAltDeviceLinking();
                return a.startAltLinkingFlow(phoneNumber, showNotification);
            };
            const unpaired = () => {
                try {
                    const st = window.require('WAWebSocketModel').Socket.state;
                    return st === 'UNPAIRED' || st === 'UNPAIRED_IDLE';
                } catch (_) {
                    return !!(window.AuthStore && window.AuthStore.AppState && /UNPAIRED/.test(window.AuthStore.AppState.state));
                }
            };
            if (window.codeInterval) clearInterval(window.codeInterval);
            window.codeInterval = setInterval(async () => {
                if (!unpaired()) { clearInterval(window.codeInterval); return; }
                try { window.onCodeReceivedEvent(await getCode()); } catch (_) { /* el siguiente intento lo vuelve a pedir */ }
            }, intervalMs);
            return window.onCodeReceivedEvent(await getCode());
        }, phoneNumber, showNotification, intervalMs);
    }
    requestPairingCode.__lionPatched = true;
    Client.prototype.requestPairingCode = requestPairingCode;
    return true;
}

module.exports = { applyPairingPatch };
