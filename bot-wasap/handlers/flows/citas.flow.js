'use strict';

/**
 * @fileoverview Flujo de los negocios de CITAS 1:1 con agente (v2/citas.agent.js): demo de consultorio odontológico
 * (20 dic 2026) y, después, barberías, estética… Cada uno con su ficha en config/fichas/<negocio>.json.
 *
 * EN FÁCIL: es la "puerta" por la que el sistema le entrega los mensajes a la recepción de citas. Los textos ya llegan
 * por el gancho del agente (handler.js); aquí entran los AUDIOS y fotos ya transcritos y cualquier mensaje que el
 * agente no haya tomado. Si la conversación la tiene el consultorio (esperando humano), no se responde nada.
 * También arranca lo programado: el recordatorio del día antes y el reporte diario al dueño (v2/citasReporte.js).
 *
 * Para un negocio nuevo, en su config/businesses/<negocio>.json:  "flow_module": "citas.flow.js"
 * y en su .env:  CITAS_AI_AGENT=1  (más la ficha con la sección "citas").
 */

const agent = require('../../v2/citas.agent');

module.exports = {
    async handle(sock, jid, text, userSession, ctx) {
        await agent.processMessage(sock, jid, text, userSession, ctx);
    },
    startScheduledJobs(sock, ctx) {
        const { say } = require('../../services/bot_core');
        const ns = require('../../services/notificationService');
        const notifyOwner = async (text) => {
            const admins = [...new Set([...ns.getOrdersAdminJids(), ...ns.getBusinessAdminJids()])];
            for (const a of admins) await say(sock, a, text, ctx);
        };
        require('../../v2/citasReporte').startScheduledJobs(sock, ctx, { notifyOwner, say });
    }
};
