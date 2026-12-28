/**
 * @fileoverview Handler Principal Refactorizado - Orquestador de Módulos
 * 
 * Este archivo es el punto de entrada principal para el manejo de mensajes.
 * Delega toda la lógica de negocio a módulos especializados.
 * 
 * @module handlers/handler
 * @version 2.0.0
 * @requires handlers/modules/message.handler
 * @requires handlers/modules/greetings.handler
 * @requires handlers/modules/admin.handler
 * @requires handlers/modules/menu.handler
 * @requires handlers/modules/products.handler
 * @requires handlers/modules/selection.handler
 * @requires handlers/modules/reservations.handler
 * @requires handlers/modules/parser.handler
 * @requires handlers/modules/ai.handler
 * @requires handlers/modules/handler.utils
 */

'use strict';

// ===================================
// IMPORTS - Core Dependencies
// ===================================
const { logger } = require('../utils/logger');
const PHASE = require('../utils/phases');
const empathy = require('../utils/empathyMessages');
const frustrationService = require('../services/frustrationService');
const safetyNet = require('../services/safetyNet');
const waitingHumanStore = require('../services/waitingHumanStore');

/**
 * ¿La espera de una persona ya venció? Cuenta desde lo último que pasó en ese chat (el paso a la persona o el último
 * mensaje del cliente mientras esperaba): si la dueña está conversando con el cliente, él escribe seguido y no vence;
 * si pasaron WAITING_HUMAN_MAX_MS sin nada, la conversación se acabó o nadie atendió. 0 o sin valor = nunca vence
 * (así los bots que no lo configuran siguen igual).
 */
function waitingHumanExpired(userSession, now = Date.now()) {
    const max = Number(process.env.WAITING_HUMAN_MAX_MS || 0);
    const last = Math.max(Number(userSession && userSession.frustrationTimestamp) || 0, Number(userSession && userSession.waitingLastMsgAt) || 0);
    return max > 0 && last > 0 && now - last > max;
}

/** Recordatorio al cliente que sigue escribiendo mientras espera (solo con WAITING_HUMAN_ACK=1). */
async function maybeAckWaiting(sock, jid, userSession, ctx, now = Date.now()) {
    if (process.env.WAITING_HUMAN_ACK !== '1') return false;
    const every = Number(process.env.WAITING_HUMAN_ACK_EVERY_MS || 30 * 60 * 1000);
    if (userSession.waitingAckAt && now - userSession.waitingAckAt < every) return false;
    userSession.waitingAckAt = now;
    const quien = process.env.OWNER_DISPLAY_NAME ? `*${process.env.OWNER_DISPLAY_NAME}*` : 'una persona del equipo';
    try {
        await require('../services/bot_core').say(sock, jid, `Ya le avisé a ${quien} y te escribe por aquí en cuanto pueda 🙏`, ctx);
        return true;
    } catch (e) {
        logger.error(`[${jid}] No se pudo enviar el recordatorio de espera: ${e.message}`);
        return false;
    }
}

// ===================================
// IMPORTS - Specialized Modules
// ===================================
const messageHandler = require('./modules/message.handler');
const greetingsHandler = require('./modules/greetings.handler');
const adminHandler = require('./modules/admin.handler');
const menuHandler = require('./modules/menu.handler');
const productsHandler = require('./modules/products.handler');
const selectionHandler = require('./modules/selection.handler');
const reservationsHandler = require('./modules/reservations.handler');
const parserHandler = require('./modules/parser.handler');
const aiHandler = require('./modules/ai.handler');
const handlerUtils = require('./modules/handler.utils');
const checkoutHandler = require('./checkoutHandler');
const cartInfoQuestions = require('./modules/cartInfoQuestions');
const recurringCustomer = require('./modules/recurringCustomer');
const agentRegistry = require('./agent/agentRegistry');
const { say } = require('./modules/handler.utils');
const { sendTypingIndicator, loadAllProductsCache } = require('../services/bot_core');
const axios = require('axios');
const dailyActivityStore = require('../services/dailyActivityStore');
const pendingAdminQuestion = require('../services/pendingAdminQuestion');
const unansweredQuestionsStore = require('../services/unansweredQuestionsStore');
const sheetsWriter = require('../services/sheetsWriter');
const auditLog = require('../services/auditLog');
const securityGuard = require('../services/securityGuard');
const configUpdateAi = require('../services/configUpdateAi');

// ===================================
// IMPORTS - Services
// ===================================
const sessionService = require('../services/sessionService');
const { isGreeting } = require('../config/greetings/greetings.colombia');
const envConfig = require('../config/env.loader');
const flowRegistry = require('./flowRegistry');

function getCurrentFlow() {
    return flowRegistry.getTenantFlow();
}

// ===================================
// SESSION INITIALIZATION
// ===================================

/**
 * Inicializa la sesión de un usuario
 * @param {string} jid - WhatsApp JID del usuario
 * @param {Object} ctx - Contexto global de la aplicación
 * @returns {Object} Sesión del usuario inicializada
 */
function initializeUserSession(jid, ctx) {
    return sessionService.initializeUserSession(jid, ctx);
}

/**
 * Obtiene los JIDs de los administradores
 * @returns {string[]} Lista de JIDs de administradores
 */
function getAdminJids() {
    return adminHandler.getAdminJids();
}

// ===================================
// POST-ADD OPTIONS HANDLER
// ===================================

/**
 * Línea de ejemplo para "escribe el nombre del producto": dos platos REALES del menú del negocio (antes era un
 * ejemplo fijo, "Empanada de pollo", que en un restaurante de pescados o una heladería no significaba nada).
 */
function exampleLineFor(ctx) {
    try {
        const menuFlow = flowRegistry.getTenantFlowWithCapability('getMenuProducts');
        const list = menuFlow ? menuFlow.getMenuProducts(ctx) : ((ctx && (ctx.productsCache || ctx.cachedInventory)) || []);
        const names = (list || []).map(p => String(p.NombreProducto || p.nombre || '').trim()).filter(Boolean).slice(0, 2);
        if (names.length) return `_Ejemplo: ${names.map(n => `"${n}"`).join(', ')}_`;
    } catch (_) { /* sin catálogo: ejemplo genérico */ }
    return '_Ejemplo: escribe el nombre tal como aparece en el menú_';
}

/**
 * Maneja las opciones después de agregar un producto al carrito
 * Opciones: 1=seguir comprando, 2=ir a pagar, 3=menú principal
 * 
 * @param {Object} sock - Cliente de whatsapp-web.js
 * @param {string} jid - JID del usuario
 * @param {string} text - Texto del mensaje
 * @param {Object} userSession - Sesión del usuario
 * @param {Object} ctx - Contexto global
 */
async function handlePostAddOptions(sock, jid, text, userSession, ctx) {
    const { say } = handlerUtils;
    const t = (text || '').trim().toLowerCase();
    
    logger.debug(`[POST_ADD_OPTIONS] Procesando opción: "${t}"`);
    
    // Verificar si es una dirección combinada (atajo para checkout rápido)
    const looksLikeCombined = (typeof text === 'string' && text.includes(',')) && (
        /\b(cra|carrera|calle|cll|av|avenida|#)\b/i.test(text) ||
        /\b(transferencia|efectivo|nequi|daviplata|tarjeta)\b/i.test(text) ||
        /\d{7,}/.test(text)
    );
    
    if (looksLikeCombined) {
        // Atajo: usuario envió dirección completa directamente
        logger.info(`[POST_ADD_OPTIONS] Atajo detectado: dirección combinada`);
        userSession.awaitingField = null;
        await reservationsHandler.handleEnterAddress(sock, jid, text, userSession, ctx, false);
        return;
    }      // Opción 1: Seguir comprando
    if (t === '1' || t === 'seguir' || t === 'más') {
        logger.info(`[POST_ADD_OPTIONS] Opción 1: Seguir comprando`);
        
        // ✅ Resetear errorCount al seleccionar opción válida
        userSession.errorCount = 0;
        
        // IMPORTANTE: Enviar mensaje ANTES de cambiar fase para mantener consistencia
        await say(sock, jid, 
            '✅ Perfecto! Escribe el nombre del producto que deseas añadir.\n\n' +
            exampleLineFor(ctx), 
            ctx
        );
        
        // Solo después de enviar exitosamente, cambiar estado
        userSession.awaitingField = null;
        userSession.phase = PHASE.BROWSE_IMAGES;
        return;
    }      // Opción 2: Ir a pagar / Ver carrito
    if (t === '2' || t === 'pagar' || t === 'carrito' || t === 'checkout') {
        logger.info(`[POST_ADD_OPTIONS] Opción 2: Ir a pagar`);
        
        // ✅ Resetear errorCount al seleccionar opción válida
        userSession.errorCount = 0;
        
        // Limpiar awaitingField ANTES de delegar (handleCartSummary cambiará la fase)
        userSession.awaitingField = null;
        await checkoutHandler.handleCartSummary(sock, jid, userSession, ctx);
        return;
    }
      // Opción 3: Menú principal
    if (t === '3' || t === 'menu' || t === 'menú' || t === 'inicio') {
        logger.info(`[POST_ADD_OPTIONS] Opción 3: Menú principal`);
        
        // ✅ Resetear errorCount al seleccionar opción válida
        userSession.errorCount = 0;
        
        // IMPORTANTE: Resetear ANTES de enviar menú para mantener consistencia
        userSession.awaitingField = null;
        sessionService.resetChat(jid, ctx);
        await menuHandler.sendMainMenu(sock, jid, ctx);
        return;
    }
      // Opción inválida: intentar IA híbrida antes del mensaje genérico
    logger.warn(`[POST_ADD_OPTIONS] Opción inválida: "${t}"`);

    // El flow con IA decide subir o no errorCount puertas adentro de su
    // propio handleNotUnderstood (ver products.handler.js#handleNoProductsFoundEmpathic
    // para la explicacion completa de por qué no se sube acá a ciegas antes
    // de intentar la IA - hacerlo escalaba conversaciones normales por error).
    try {
        const flowRegistry = require('./flowRegistry');
        const aiFlow = flowRegistry.getTenantFlowWithCapability('handleNotUnderstood');
        if (aiFlow) {
            await aiFlow.handleNotUnderstood(sock, jid, text, userSession, ctx);
            return;
        }
    } catch (aiErr) {
        logger.error(`[${jid}] Error delegando post_add_options a IA: ${aiErr.message}`);
    }

    // Sin flow con IA: acá SÍ hay que subir el contador nosotros mismos.
    userSession.errorCount = (userSession.errorCount || 0) + 1;
    if (userSession.errorCount >= 2) {
        await frustrationService.handleFrustration(
            sock, jid, userSession, ctx,
            `${userSession.errorCount} opciones inválidas consecutivas en post_add_options`
        );
        return; // Salir del flujo, admin se hace cargo
    }

    await say(sock, jid,
        '❌ Opción no válida. Por favor elige:\n\n' +
        '1️⃣ Seguir comprando\n' +
        '2️⃣ Ir a pagar\n' +
        '3️⃣ Menú principal\n\n' +
        'Escribe el número de la opción.',
        ctx
    );
}

// ===================================
// MAIN MESSAGE PROCESSOR
// ===================================

/**
 * Chequeo global de frustración/escalada — DEBE llamarse siempre después de
 * procesar un mensaje, sin importar por cuál rama salió processIncomingMessage.
 * Antes solo se llamaba una vez, al final (después del paso 9), pero los
 * campos pendientes del paso 8 (cantidad, sabores/toppings, post_add_options,
 * reservas) hacían `return` ANTES de llegar ahí — así que el chequeo nunca
 * corría para esos flujos. Bug real encontrado probando en vivo: un cliente
 * podía fallar la cantidad 2+ veces seguidas sin que el sistema se enterara.
 */
async function checkGlobalFrustration(sock, jid, text, userSession, ctx) {
    // Bots de reglas (sin agente de IA): al 2do error consecutivo se escala a humano.
    // Con el agente de IA encendido, la IA decide si hay frustración (ve toda la conversación; services/escalationPolicy):
    // 2 errores seguidos ya no pasan solos a la dueña (regla de Johan, 20 nov 2026). 4 queda como red de seguridad.
    const frustrationThreshold = agentRegistry.active() ? 4 : 2;
    const customNotifyFlow = flowRegistry.getTenantFlowWithCapability('notifyHumanEscalation');
    if (userSession.errorCount >= frustrationThreshold && userSession.phase !== PHASE.WAITING_HUMAN) {
        logger.warn(`[${jid}] 🚨 Verificación global de frustración: errorCount=${userSession.errorCount}`);

        if (customNotifyFlow) {
            // Bots que no son de WhatsApp (hoy: Leo/Telegram) nunca se
            // silencian - solo se avisa al admin, el bot sigue respondiendo.
            try {
                await customNotifyFlow.notifyHumanEscalation(
                    sock, jid, `Posible loop/no entiende (errorCount=${userSession.errorCount})`, ctx
                );
            } catch (e) {
                logger.error(`[${jid}] Error notificando frustración (flow propio): ${e.message}`);
            }
            userSession.errorCount = 0;
        } else {
            // Detectar frustración y derivar a admin si es necesario
            const isFrustrated = await frustrationService.detectAndHandleFrustration(
                sock, jid, text, userSession, ctx
            );
            if (isFrustrated) {
                logger.info(`[${jid}] ✅ Usuario derivado a admin por frustración global`);
            }
        }
    }

    // Sincroniza con el registro compartido (waitingHumanStore) para que el
    // panel web — que corre en OTRO proceso y no ve userSession en memoria —
    // pueda listar y reactivar estos chats. Se salta para bots tipo Leo
    // (notifyHumanEscalation): esos nunca pasan a WAITING_HUMAN, no hay nada
    // que sincronizar.
    if (!customNotifyFlow) {
        if (userSession.phase === PHASE.WAITING_HUMAN) {
            waitingHumanStore.markWaiting(process.env.BUSINESS_KEY, jid, userSession.frustrationReason || 'Esperando atención humana');
        } else {
            waitingHumanStore.clearWaiting(process.env.BUSINESS_KEY, jid);
        }
    }
}

// Prefijos de comandos de admin ya existentes (mute/mia/toma-control) - si el
// mensaje empieza con uno de estos, ni se molesta en llamar a Gemini para el
// clasificador de actualizacion de Sheet (Caso B): son comandos, no una
// instruccion de negocio.
const KNOWN_ADMIN_COMMAND_PREFIXES = [
    'silenciar ', 'mute ', 'desilenciar ', 'unmute ', 'mia ', 'yo continuo',
    'reactivar', 'prender', 'apagar', '/pm2'
];

// Bug real (2026-09-03): el dueño probando su propio pedido como cliente
// ("Cra 23 #10-05, Juan Pérez, 3000001210, efectivo") quedó atrapado por el
// clasificador de IA de Caso B, que lo interpretó como "actualizar un campo
// del Sheet" y guardó basura en vez de dejarlo seguir el checkout normal.
// Mismo filtro determinístico que KNOWN_ADMIN_COMMAND_PREFIXES, para este
// patrón específico: dirección/nombre/teléfono/pago en un solo mensaje con
// comas - nunca es una instrucción de negocio, ni ambigua, así que ni
// siquiera se llama a Gemini para decidir.
function looksLikeCheckoutMessage(text) {
    const parts = String(text || '').split(',').map(p => p.trim()).filter(Boolean);
    if (parts.length < 3) return false;
    const hasPhone = parts.some(p => {
        const digits = p.replace(/[^0-9]/g, '');
        return digits.length >= 7 && p.replace(/[0-9\s]/g, '').length <= 3;
    });
    const hasPayment = parts.some(p => /efectivo|transferencia|nequi|daviplata|tarjeta/i.test(p));
    return hasPhone && hasPayment;
}

/**
 * Pedido de Johan (2026-09-03): "la idea es que el usuario vea que tiene
 * guardado y si quiere borrar algo sea fácil" — ver y borrar las preguntas
 * ya guardadas en Preguntas_Frecuentes, por chat, sin tener que abrir el
 * Sheet. Se revisa ANTES que la pregunta pendiente (Caso A) — si el dueño
 * escribe "ver preguntas" en vez de contestar, eso no debe tratarse como
 * la respuesta a lo que se le preguntó.
 */
async function handleFaqManagementCommand(sock, jid, text, ctx) {
    const sheetId = process.env.GOOGLE_SHEET_ID;
    if (!sheetId) return false;
    const trimmed = String(text || '').trim();

    if (/^(ver preguntas|ver faqs|mis preguntas( guardadas)?)$/i.test(trimmed)) {
        try {
            const rows = await sheetsWriter.getFaqRows(sheetId);
            if (rows.length === 0) {
                await say(sock, jid, 'Todavía no tienes ninguna pregunta guardada. 📋', ctx);
                return true;
            }
            const lines = rows.map(r => `*${r.index})* ${r.question}\n   _${r.answer}_`);
            await say(sock, jid,
                `📋 *Preguntas guardadas (${rows.length}):*\n\n${lines.join('\n\n')}\n\n` +
                `_Para borrar una, escribe "borrar pregunta <número>"._`, ctx);
        } catch (e) {
            logger.error(`handleFaqManagementCommand: error listando FAQs: ${e.message}`);
            await say(sock, jid, `⚠️ No pude leer las preguntas guardadas: ${e.message}`, ctx);
        }
        return true;
    }

    const deleteMatch = /^(borrar|eliminar)\s+(pregunta|faq)\s+(\d+)$/i.exec(trimmed);
    if (deleteMatch) {
        const index = parseInt(deleteMatch[3], 10);
        try {
            const result = await sheetsWriter.deleteFaqRowByIndex(sheetId, index);
            if (!result.ok) {
                await say(sock, jid, `❌ No encontré la pregunta *${index}* — escribe "ver preguntas" para ver la lista actual.`, ctx);
            } else {
                auditLog.record({ action: 'faq_deleted', actor: jid, role: 'owner', text, details: { numero: index, pregunta: result.question } });
                await say(sock, jid, `🗑️ Listo, borré: "${result.question}"`, ctx);
            }
        } catch (e) {
            logger.error(`handleFaqManagementCommand: error borrando FAQ: ${e.message}`);
            await say(sock, jid, `⚠️ No pude borrar eso: ${e.message}`, ctx);
        }
        return true;
    }

    return false;
}

/**
 * Pedido de Johan (2026-09-04): "se está refrescando muy rápido" — el
 * inventario ya no se pide a Google Sheets en cada búsqueda de producto
 * (ver inventario/google_sheets.py, cacheado indefinido). Este comando le
 * da al dueño una forma explícita de forzar el refresco cuando de verdad
 * cambió algo en la hoja, en vez de esperar un timer.
 */
async function handleInventoryRefreshCommand(sock, jid, text, ctx) {
    const trimmed = String(text || '').trim();
    if (!/^(actualizar|refrescar)\s+inventario$/i.test(trimmed)) return false;

    const rawBase = (envConfig.backend.apiBase || process.env.API_BASE || 'http://127.0.0.1:8000/api').replace(/\/$/, '');
    const apiBase = rawBase.includes('/api') ? rawBase : rawBase + '/api';
    const bizId = process.env.BIZ_ID || process.env.BUSINESS_ID;

    try {
        const response = await axios.post(`${apiBase}/refrescar_inventario/`, {}, {
            params: bizId ? { biz_id: bizId } : {},
            timeout: 15000
        });
        if (!response.data?.ok) throw new Error(response.data?.error || 'respuesta sin ok');

        await loadAllProductsCache(ctx);
        auditLog.record({ action: 'inventory_refresh', actor: jid, role: 'owner', text: 'actualizar inventario', details: { productos: response.data.productos } });
        await say(sock, jid, `✅ Inventario actualizado — ${response.data.productos} productos cargados desde el Sheet.`, ctx);
    } catch (e) {
        logger.error(`handleInventoryRefreshCommand: error refrescando inventario: ${e.message}`);
        await say(sock, jid, `⚠️ No pude actualizar el inventario: ${e.message}`, ctx);
    }
    return true;
}

/**
 * Intercepta mensajes del DUENO del negocio (issue "reporte diario +
 * preguntas graduales", Parte 3) ANTES del flujo normal:
 *  - Caso A: si hay una pregunta pendiente (services/pendingAdminQuestion.js
 *    - una pregunta real sin responder, o el campo de onboarding del dia),
 *    el mensaje ES la respuesta - se guarda en el Sheet y se confirma.
 *  - Caso B: si no hay nada pendiente, se pasa el mensaje por un
 *    clasificador (services/configUpdateAi.js) para ver si es una
 *    instruccion de actualizar un precio/dato del negocio. Si es ambiguo,
 *    se pregunta en vez de adivinar; si no es una actualizacion, se deja
 *    pasar (el dueno puede seguir usando el bot como cliente de prueba).
 * Devuelve true si el mensaje quedo resuelto acá (no debe seguir al flow).
 */
async function handleAdminSheetUpdate(sock, jid, text, ctx) {
    const businessKey = process.env.BUSINESS_KEY;
    const sheetId = process.env.GOOGLE_SHEET_ID;
    const onboardingStore = require('../services/onboardingStore');
    const { money } = require('../utils/util');

    if (await handleFaqManagementCommand(sock, jid, text, ctx)) return true;
    if (await handleInventoryRefreshCommand(sock, jid, text, ctx)) return true;

    const pending = pendingAdminQuestion.getPending(businessKey);
    if (pending) {
        // Pedido de Johan (2026-09-03): una pregunta escalada sin responder
        // no debe bloquear la cola para siempre, ni tragarse un mensaje real
        // del dueño (ej: probando su propio pedido) como si fuera la
        // respuesta. 3+ horas sin contestar → se descarta sola y ESTE
        // mensaje sigue su camino normal (no se toma como respuesta).
        const STALE_PENDING_MS = 3 * 60 * 60 * 1000;
        if (Date.now() - (pending.askedAt || 0) > STALE_PENDING_MS) {
            if (pending.type === 'unanswered_question') {
                unansweredQuestionsStore.skip(businessKey, pending.payload.id, 'expiró sin respuesta (3+ horas)');
            }
            pendingAdminQuestion.clearPending(businessKey);
            // Sin "return true": este mensaje NO era la respuesta, sigue de largo.
        } else if (pending.type === 'unanswered_question' && /^(2|no|omitir|saltar|skip|dejalo|déjalo|olvidalo|olvídalo|despues|después|luego|ahora no|otra cosa|hablemos de otra cosa|quiero hablar de otra cosa)$/i.test(String(text || '').trim())) {
            // Responder "2" (o decir de forma explícita que quiere hablar de
            // otra cosa / dejarlo para después) descarta la pregunta sin
            // inventar ni guardar ninguna respuesta. Coincidencia EXACTA a
            // propósito (no "contiene") — una respuesta real puede empezar
            // con "No..." (ej: "No hacemos envíos fuera de la ciudad") y esa
            // sí debe guardarse tal cual, no tratarse como un "no" de salida.
            unansweredQuestionsStore.skip(businessKey, pending.payload.id, 'omitida por el dueño');
            pendingAdminQuestion.clearPending(businessKey);
            await say(sock, jid, '👍 Listo, no la actualizo.', ctx);
            return true;
        } else {
            try {
                const value = String(text || '').trim();
                if (pending.type === 'unanswered_question') {
                    if (sheetId) await sheetsWriter.appendFaqRow(sheetId, pending.payload.question, value);
                    unansweredQuestionsStore.markAnswered(businessKey, pending.payload.id, value);
                    auditLog.record({ action: 'faq_added', actor: jid, role: 'owner', text, details: { pregunta: pending.payload.question, respuesta: value, enHoja: !!sheetId } });
                } else if (pending.type === 'onboarding_field') {
                    const field = pending.payload;
                    if (field.kind === 'faq') {
                        if (sheetId) await sheetsWriter.appendFaqRow(sheetId, field.faqQuestion, value);
                    } else if (sheetId) {
                        await sheetsWriter.updateConfigField(sheetId, field.sheetTab, field.matchLabel, value);
                    }
                    onboardingStore.saveAnswer(businessKey, field.key, value);
                    auditLog.record({ action: field.kind === 'faq' ? 'faq_added' : 'config_field', actor: jid, role: 'owner', text, details: { campo: field.key, etiqueta: field.matchLabel || field.faqQuestion, valor: value, enHoja: !!sheetId } });
                }
                pendingAdminQuestion.clearPending(businessKey);
                await say(sock, jid, '¡Listo, ya quedó guardado! 🙌', ctx);
            } catch (e) {
                logger.error(`handleAdminSheetUpdate: error guardando respuesta pendiente: ${e.message}`);
                await say(sock, jid, `⚠️ No pude guardar eso en el Sheet: ${e.message}`, ctx);
            }
            return true;
        }
    }

    if (!sheetId) return false; // sin Sheet configurado no hay nada que actualizar por chat
    const lower = String(text || '').trim().toLowerCase();
    if (KNOWN_ADMIN_COMMAND_PREFIXES.some(p => lower.startsWith(p))) return false;
    if (looksLikeCheckoutMessage(text)) return false;

    let result;
    try {
        const products = (ctx.productsCache || []).map(p => p.NombreProducto || p.nombre).filter(Boolean).slice(0, 200);
        result = await configUpdateAi.interpretUpdateInstruction(text, { products });
    } catch (e) {
        logger.error(`handleAdminSheetUpdate: error clasificando actualizacion: ${e.message}`);
        return false;
    }
    if (!result || !result.isUpdate || result.confidence < 0.6) return false;

    try {
        if (result.kind === 'product_price' && result.product && result.newPrice) {
            const tab = process.env.SHEET_NAME_PRODUCTS || 'Inventario';
            const outcome = await sheetsWriter.updateProductPrice(sheetId, tab, result.product, result.newPrice);
            if (outcome.ok) {
                auditLog.record({ action: 'price_update', actor: jid, role: 'owner', text, details: { producto: outcome.product, precioNuevo: result.newPrice, clasificadorConfianza: result.confidence } });
                await say(sock, jid, `${outcome.product} ahora en ${money(result.newPrice)} ✅`, ctx);
                return true;
            }
            if (outcome.candidates && outcome.candidates.length > 1) {
                await say(sock, jid, `¿Te referís a ${outcome.candidates.join(' o ')}?`, ctx);
                return true;
            }
            await say(sock, jid, `No encontré ningún producto que coincida con "${result.product}" en el inventario. ¿Podés escribir el nombre exacto?`, ctx);
            return true;
        }
        if (result.kind === 'field' && result.field && result.value) {
            await sheetsWriter.appendFaqRow(sheetId, result.field, result.value);
            auditLog.record({ action: 'faq_added', actor: jid, role: 'owner', text, details: { campo: result.field, valor: result.value, clasificadorConfianza: result.confidence } });
            await say(sock, jid, `¡Listo, guardé "${result.field}: ${result.value}"! ✅`, ctx);
            return true;
        }
    } catch (e) {
        logger.error(`handleAdminSheetUpdate: error escribiendo actualizacion proactiva: ${e.message}`);
        await say(sock, jid, `⚠️ No pude guardar eso en el Sheet: ${e.message}`, ctx);
        return true;
    }
    return false;
}

/**
 * Procesa un mensaje entrante y lo delega al módulo correspondiente
 *
 * @param {Object} sock - Cliente de whatsapp-web.js
 * @param {Object} messageData - Datos del mensaje (from, text, key)
 * @param {Object} ctx - Contexto global
 */
/**
 * Punto de entrada de cada mensaje. Con el agente de heladería encendido, las respuestas numéricas del cliente
 * ("1", "2", "S1 S3"...) las resuelve el flujo de reglas (gratis y exacto), pero esos textos traen menús numerados y
 * códigos: se presentan en tono conversacional, igual que los turnos del agente.
 */
async function processIncomingMessage(sock, messageData, ctx) {
    // Red de seguridad (services/safetyNet.js, SAFETY_NET=1): ve lo que el bot le respondió al cliente en este turno
    // para detectar bucles y chats que no avanzan, y programa el seguimiento si el pedido queda abierto. Con la red
    // apagada no hace nada (mismo camino de siempre).
    const safeJid = messageData && messageData.from;
    let snapshot = null;
    try {
        snapshot = safeJid && typeof messageData.text === 'string' ? safetyNet.beforeTurn(safeJid, ctx, messageData.text) : null;
    } catch (e) {
        logger.error(`[${safeJid}] safetyNet.beforeTurn: ${e.message}`);
    }
    if (!snapshot) return processIncomingMessageGuarded(sock, messageData, ctx);
    const sentTexts = [];
    try {
        return await processIncomingMessageGuarded(safetyNet.tapSocket(sock, safeJid, sentTexts), messageData, ctx);
    } finally {
        await safetyNet.afterTurn(sock, safeJid, ctx, snapshot, sentTexts);
    }
}

async function processIncomingMessageGuarded(sock, messageData, ctx) {
    const jid = messageData && messageData.from;
    const presentingAgent = jid && typeof (messageData && messageData.text) === 'string' ? agentRegistry.active() : null;
    if (presentingAgent) {
        try {
            const session = ctx && ctx.sessions && ctx.sessions[jid];
            if (presentingAgent.shouldPresentRules(messageData.text, session, jid)) {
                return await presentingAgent.runWithPresentation(sock, jid, messageData.text, session, ctx, (bufferedSock) => processIncomingMessageCore(bufferedSock, messageData, ctx));
            }
        } catch (e) {
            logger.error(`[${jid}] error preparando la presentación del agente, sigue por reglas: ${e.message}`);
        }
    }
    return processIncomingMessageCore(sock, messageData, ctx);
}

async function processIncomingMessageCore(sock, messageData, ctx) {
    const { from: jid, text } = messageData;
    
    try {
        // 1. Validar mensaje
        if (!messageHandler.isValidMessage(messageData)) {
            logger.debug(`[${jid}] Mensaje inválido o vacío, ignorando`);
            return;
        }        // 2. Verificar si el chat está silenciado
        if (adminHandler.isChatMuted(jid, ctx)) {
            logger.info(`[${jid}] Chat silenciado, ignorando mensaje`);
            return;
        }
        // 14 dic 2026: bot APAGADO desde Lion Platform (services/botPause.js): no atiende a nadie, ni siquiera a los
        // admins (lo prende Johan desde la plataforma). El mensaje igual queda registrado para verlo allá.
        if (require('../services/botPause').isPaused(process.env.BUSINESS_KEY)) {
            logger.info(`[${jid}] Bot apagado desde Lion Platform: no respondo`);
            try { messageHandler.logIncomingMessage(jid, text, null); } catch (_) { /* solo registro */ }
            return;
        }

        // Pedido de Johan: mostrar "escribiendo..." apenas llega el mensaje
        // (mientras el bot "piensa" - clasifica intención, llama a la IA,
        // etc.), no solo justo antes de enviar la respuesta. Plantilla base
        // para TODOS los tenants actuales y futuros (vive en el dispatcher
        // genérico, no en un flow específico). No bloquea el procesamiento
        // si falla (ej: canal sin soporte de "typing", como Telegram).
        sendTypingIndicator(sock, jid).catch(() => {});

        // Reporte diario + edicion del Sheet por chat (issue "reporte diario
        // automatico + preguntas graduales"): si quien escribe es el dueno
        // del negocio, se intercepta ANTES del flow normal - o esta
        // respondiendo una pregunta pendiente, o esta pidiendo actualizar
        // algo del Sheet. Si no aplica ninguno de los dos casos, sigue de
        // largo (el dueno puede seguir usando el bot como cliente de prueba).
        if (adminHandler.isAdmin(jid, ctx)) {
            // REGLA "admins aparte": los administradores NUNCA se procesan como
            // cliente. Solo reciben comandos de control (handleAdminCommand) y la
            // edición del Sheet (handleAdminSheetUpdate). Esto evita que un bot
            // responda con flujo de cliente a su propio admin — causa raíz de los
            // "flujos revueltos" cuando el número del admin está conectado a otro
            // bot (ej: pilates_clientas en el número personal de Johan).
            const handled = await handleAdminSheetUpdate(sock, jid, text, ctx);
            if (handled) return;
            const adminSession = initializeUserSession(jid, ctx);
            if (await adminHandler.handleAdminCommand(sock, jid, text, adminSession, ctx)) {
                return;
            }
            // 20 dic 2026 (Johan): Bri Pilates tiene su propia asistente. Lo que Bri le pide al bot desde su número
            // (agendarle el mes a una clienta, abrir los sábados...) se entiende y se aplica de una vez, sin pasar por
            // Johan. Solo en pilates_clientas y solo con los números de la dueña; ver handlers/flows/pilates.owner.agent.js.
            if (process.env.BUSINESS_KEY === 'pilates_clientas') {
                try {
                    if (await require('./flows/pilates.owner.agent').processMessage(sock, jid, text, adminSession, ctx)) return;
                } catch (ownerErr) {
                    logger.error(`[${jid}] Asistente de la dueña: ${ownerErr.message}`);
                }
            }
            logger.info(`[${jid}] Admin detectado — mensaje NO procesado como cliente (regla: admins siempre aparte)`);
            return;
        } else {
            // Cuenta para el resumen diario ("respondi en X conversaciones") -
            // solo conversaciones de clientes, no los mensajes del propio dueno.
            dailyActivityStore.recordActivity(process.env.BUSINESS_KEY, jid);
            // Cifras del informe de la dueña: ¿escribió dentro o fuera del horario del negocio?
            try {
                require('../services/ownerStatsStore').recordChat(process.env.BUSINESS_KEY, jid, !require('../utils/businessHours').isWithinBusinessHours());
            } catch (statsErr) { logger.warn(`ownerStatsStore.recordChat: ${statsErr.message}`); }
        }

        // 3. Inicializar sesión del usuario
        const userSession = initializeUserSession(jid, ctx);
        // Datos del transporte (Telegram) para el flow de finanzas (registro de usuarios)
        if (messageData.username) userSession.telegramUsername = messageData.username;
        if (messageData.firstName) userSession.telegramFirstName = messageData.firstName;

        // SEGURIDAD BÁSICA (todos los negocios): un cliente solo puede ver y manejar SU pedido. Datos de otros clientes,
        // información interna, claves/prompt o intentos de cambiar las reglas se responden con un texto fijo, no llegan a la
        // IA ni al flujo, y quedan en el registro de auditoría. Ver services/securityGuard.js.
        if (!adminHandler.isAdmin(jid, ctx) && userSession.phase !== PHASE.WAITING_HUMAN) {
            const sec = securityGuard.inspect(text);
            if (sec.blocked) {
                messageHandler.logIncomingMessage(jid, text, userSession);
                userSession.securityStrikes = (userSession.securityStrikes || 0) + 1;
                auditLog.record({ action: 'security_blocked', actor: jid, role: 'customer', text, details: { categoria: sec.category, fase: userSession.phase, intento: userSession.securityStrikes } });
                if (userSession.securityStrikes >= 3) {
                    await frustrationService.handleFrustration(sock, jid, userSession, ctx, `Intentos repetidos de pedir información sensible o cambiar las reglas (${sec.category})`);
                    return;
                }
                await say(sock, jid, securityGuard.replyFor(sec.category), ctx);
                return;
            }
        }

        // Cliente recurrente: si ya compró y saluda, se le ofrece "lo de siempre" con sus datos guardados; "borra mis
        // datos" funciona en cualquier fase. Solo en negocios con carrito (ver handlers/modules/recurringCustomer.js).
        if (!adminHandler.isAdmin(jid, ctx) && userSession.phase !== PHASE.WAITING_HUMAN
            && await recurringCustomer.tryHandle(sock, jid, text, userSession, ctx)) {
            return;
        }

        // Agente IA de Mundo Helados (handlers/flows/heladeria.agent.js):
        // APAGADO por defecto. Solo corre con HELADERIA_AI_AGENT=1 en un
        // proceso con BUSINESS_KEY=heladeria - con el flag apagado este
        // bloque no hace ni el require, el flujo es exactamente el de
        // siempre. Si el agente devuelve false (fase que no cubre, protocolo
        // numérico, o la IA no respondió) no tocó nada y el mensaje sigue por
        // las reglas de abajo como siempre.
        const tenantAgent = agentRegistry.active();
        if (tenantAgent) {
            if (await tenantAgent.processMessage(sock, jid, text, userSession, ctx)) {
                await checkGlobalFrustration(sock, jid, text, userSession, ctx);
                return;
            }
        }

        // Preguntas informativas EN CUALQUIER fase ("¿qué llevo?", "¿cuánto va?",
        // "¿cuánto cuesta el cono?", "¿qué opciones hay?"): se responden con los
        // datos reales (carrito y catálogo) y se retoma la pregunta pendiente.
        // Va ANTES de la captura de entrega para que una pregunta nunca se
        // guarde como si fuera la dirección (regla de Johan, 3 oct 2026).
        // Solo actúa en tenants que implementan getInfoCatalog; si el mensaje
        // no es solo una pregunta de este tipo devuelve false y todo sigue igual.
        if (await cartInfoQuestions.tryAnswerInfoQuestion(sock, jid, text, userSession, ctx, say)) {
            return;
        }

        // Captura de campos de entrega (dirección/teléfono/pago) EN CUALQUIER
        // fase, para cualquier negocio de carrito — no solo cuando el bot los
        // pidió explícitamente. Evita que se pierdan en silencio cuando llegan
        // junto con otra cosa que un handler determinístico de fase ya
        // resuelve por su cuenta (ver ticket "Mundo Helados no debe romperse
        // fuera de flujo", 24-25 sep 2026). Se salta en las fases que YA piden
        // estos datos explícitamente (esas usan classifyDeliveryParts, más
        // completo, con su propio fallback de nombre) y en WAITING_HUMAN
        // (nada se procesa ni se guarda mientras espera un humano).
        const CHECKOUT_DEDICATED_PHASES = new Set([
            PHASE.CHECK_DIR, PHASE.CHECK_NAME, PHASE.CHECK_TELEFONO, PHASE.CHECK_PAGO
        ]);
        // Datos sensibles (tarjeta, cédula, clave): se revisan en TODAS las fases, también en las que piden
        // dirección, nombre, teléfono o pago - allí un número de tarjeta se guardaba como si fuera la dirección,
        // y de ahí viajaba al pedido, a la hoja y al aviso de la administración.
        if (CHECKOUT_DEDICATED_PHASES.has(userSession.phase)) {
            const sensitiveFlowCheckout = flowRegistry.getTenantFlowWithCapability('escalateIfSensitive');
            if (sensitiveFlowCheckout && await sensitiveFlowCheckout.escalateIfSensitive(sock, jid, text, userSession, ctx)) return;
        }
        if (!CHECKOUT_DEDICATED_PHASES.has(userSession.phase) && userSession.phase !== PHASE.WAITING_HUMAN) {
            // Nunca guardar nada de un mensaje con datos sensibles (tarjeta,
            // cédula, clave) — se verifica ANTES de capturar, usando la
            // capacidad opcional del tenant (hoy solo heladería la tiene; un
            // tenant sin esta capacidad simplemente no la bloquea, igual que
            // antes de este cambio).
            const sensitiveFlow = flowRegistry.getTenantFlowWithCapability('escalateIfSensitive');
            const alreadyEscalated = sensitiveFlow && await sensitiveFlow.escalateIfSensitive(sock, jid, text, userSession, ctx);
            if (alreadyEscalated) return;
            // Corrección de un campo de entrega YA capturado (cambiar/quitar:
            // "cambia mi dirección a Cra 45 #12-30", "quita la dirección",
            // "mejor pago con transferencia"). Se evalúa ANTES del captador
            // pasivo para que el prefijo de intención no se guarde como parte
            // del valor. Si el mensaje era una corrección, se consume (el
            // flujo no debe reinterpretar la instrucción como un pedido) y el
            // pedido sigue su curso normal — nunca se reinicia ni pierde lo
            // ya armado.
            const correction = await checkoutHandler.handleFieldCorrection(sock, jid, text, userSession, ctx);
            if (correction && correction.changed) return;
            // Quitar una adición/topping YA agregado al pedido en curso
            // ("quítale las gomitas", "sácame el queso"), sin importar la
            // fase — capability opcional del tenant (hoy solo heladería;
            // ver tryRemoveOrderAddition en heladeria.flow.js para la
            // historia de por qué esto NO puede vivir condicionado a una
            // lista de fases).
            const removalFlow = flowRegistry.getTenantFlowWithCapability('tryRemoveOrderAddition');
            const removed = removalFlow && await removalFlow.tryRemoveOrderAddition(sock, jid, text, userSession, ctx);
            if (removed) return;
            checkoutHandler.captureSideChannelFields(text, userSession);
        }
        
        // 4. ✅ VALIDAR FASE ANTES DE PROCESAR (Máquina de Estados)
        const currentFlow = getCurrentFlow();
        const phaseIsValid = userSession.phase && Object.values(PHASE).includes(userSession.phase);
        const phaseBelongsToFlow = currentFlow && currentFlow.isFlowPhase(userSession.phase);
        const needsRedirect = !phaseIsValid || (currentFlow && !phaseBelongsToFlow);
        if (needsRedirect) {
            const fallbackPhase = currentFlow ? currentFlow.getInitialPhase() : PHASE.SELECCION_OPCION;
            logger.warn(`[${jid}] ⚠️ Fase "${userSession.phase}" no pertenece al flow. Reiniciando a ${fallbackPhase}.`);
            userSession.phase = fallbackPhase;
            userSession.errorCount = 0;
            if (currentFlow) {
                await currentFlow.showWelcome(sock, jid, ctx, text);
            } else {
                await menuHandler.sendMainMenu(sock, jid, ctx);
            }
            return;
        }

        // 4.5 Reactivación SILENCIOSA desde el panel web: a diferencia del
        // comando de WhatsApp "reactivar mia" (que le avisa al cliente "un
        // administrador te reactivó"), reactivar desde el panel no debe
        // notificarle nada — pedido explícito del negocio, para que el
        // cliente no se dé cuenta de que se está reactivando de nuevo. Si
        // sigue en WAITING_HUMAN pero el panel ya lo sacó del registro
        // compartido, se resetea la fase y se le muestra el saludo normal.
        // 4.4 La espera VENCE (8 dic 2026): Johan le escribió al bot de Bri "me duele la oreja", el bot lo pasó a una
        // persona, el aviso se fue al mismo número del bot y nadie lo atendió; el chat quedó mudo para siempre.
        // En fácil: si el chat lleva WAITING_HUMAN_MAX_MS sin movimiento (2 h en el bot de Bri), el bot retoma y responde
        // ESTE mensaje.
        // Técnico: timeout del handoff humano. Para recordarlo: la llamada en espera se cae sola y vuelve a la operadora.
        if (userSession.phase === PHASE.WAITING_HUMAN && waitingHumanExpired(userSession)) {
            const fallbackPhase = currentFlow ? currentFlow.getInitialPhase() : PHASE.SELECCION_OPCION;
            logger.info(`[${jid}] La espera de atención humana venció sin que nadie atendiera — el bot retoma en ${fallbackPhase}`);
            waitingHumanStore.clearWaiting(process.env.BUSINESS_KEY, jid);
            userSession.waitingForHuman = false;
            delete userSession.frustrationTimestamp;
            delete userSession.waitingAckAt;
            delete userSession.waitingLastMsgAt;
            userSession.phase = fallbackPhase;
            userSession.errorCount = 0;
            // Sin return: el mensaje que acaba de llegar se procesa normal (el agente le responde lo que pidió).
        }

        if (userSession.phase === PHASE.WAITING_HUMAN && !waitingHumanStore.isWaiting(process.env.BUSINESS_KEY, jid)) {
            const fallbackPhase = currentFlow ? currentFlow.getInitialPhase() : PHASE.SELECCION_OPCION;
            logger.info(`[${jid}] Reactivado desde el panel web — reseteando fase a ${fallbackPhase}`);
            userSession.phase = fallbackPhase;
            userSession.errorCount = 0;
            if (currentFlow) {
                await currentFlow.showWelcome(sock, jid, ctx, text);
            } else {
                await menuHandler.sendMainMenu(sock, jid, ctx);
            }
            return;
        }

        logger.debug(`[${jid}] 📍 Fase actual: ${userSession.phase}`);
        
        // 5. Log de conversación
        messageHandler.logIncomingMessage(jid, text, userSession);        // 6. Detectar comandos de administrador
        if (await adminHandler.handleAdminCommand(sock, jid, text, userSession, ctx)) {
            return;
        }

        // 6.5. Detectar LOOP: 2 mensajes entrantes seguidos con el MISMO texto
        // exacto (comparación de solo texto, a propósito - ver el comentario
        // en checkMessageLoop de frustrationService.js sobre por qué NO se
        // compara también la fase). Corre en TODO mensaje, sin esperar ningún
        // umbral de errorCount (a diferencia del chequeo global de abajo) —
        // existe justo para el caso de un loop entre dos bots, donde cada
        // mensaje SÍ se entiende y se responde "correctamente" cada vez, así
        // que errorCount nunca sube.
        // Regla fija: los bots de WhatsApp se apagan siempre, sin excepción. Los
        // que no son de WhatsApp (hoy: Leo/Telegram, vía notifyHumanEscalation)
        // solo avisan al admin y siguen respondiendo, nunca se apagan.
        //
        // Excepciones puntuales (bugs reales encontrados con testing
        // exhaustivo, preexistentes) donde repetir el mismo texto NO es un
        // loop sino una acción legítima distinta:
        // - HELADO_SABORES/TOPPINGS (y sus variantes per-unit): repetir el
        //   MISMO nombre en dos mensajes separados es forma válida de pedir
        //   "2 de lo mismo" (funcionalidad probada, ver
        //   _test_fix_sabores_repetidos.js).
        // - SELECCION_PRODUCTO: el cliente escribe un número (ej. "1") para
        //   ver el menú, la IA narrows la lista a un solo producto por su
        //   propia búsqueda, y el cliente escribe el MISMO número otra vez
        //   para seleccionar ese único resultado — coincidencia de texto, no
        //   loop (ver _test_conchita.js).
        // Ambos casos quedan protegidos igual por el chequeo global de
        // errorCount más abajo si de verdad el cliente queda atascado.
        //
        // IMPORTANTE: checkMessageLoop debe llamarse SIEMPRE, en TODO mensaje,
        // para que lastMessageText seguí el último texto real - la excepción
        // de abajo solo debe suprimir la ESCALADA, no el registro. Bug real
        // encontrado con testing exhaustivo (_validate_heladeria.js): si se
        // salta la llamada durante las fases exentas, lastMessageText queda
        // "congelado" en el último mensaje de una fase NO exenta - y un
        // mensaje futuro y no relacionado (ej. "1" para cantidad, varias fases
        // después) puede coincidir por pura casualidad con ese texto viejo y
        // disparar una escalada falsa.
        const REPEAT_ALLOWED_PHASES = new Set([
            PHASE.HELADO_SABORES, PHASE.HELADO_TOPPINGS,
            PHASE.HELADO_PER_UNIT_SABORES, PHASE.HELADO_PER_UNIT_TOPPINGS,
            PHASE.SELECCION_PRODUCTO
        ]);
        // Bug real (24-26 sep 2026, ticket "Mundo Helados no debe romperse
        // fuera de flujo"): el cliente puede responder el mismo número corto
        // dos veces seguidas para DOS preguntas distintas - primero se vio
        // en el menú principal ("1" para "seguir comprando", luego "1" para
        // "ver menú"), después en la transición cantidad -> personalización
        // ("2" para "quiero 2 unidades", luego "2" para "cada una
        // diferente"). Cualquier transición entre dos preguntas numeradas
        // seguidas puede repetir el mismo dígito por coincidencia legítima -
        // no tiene sentido exentar fase por fase cada vez que aparece un
        // caso nuevo. Probé exentar solo SELECCION_OPCION primero pero eso
        // no alcanzaba (rompió con HELADO_QUANTITY -> HELADO_UNITS_MODE);
        // antes de eso probé exentar la fase COMPLETA y eso rompió
        // test_waiting_human_panel.js: un cliente que manda el MISMO mensaje
        // de TEXTO LIBRE dos veces (ej. "nadie me ayuda") SÍ es una señal
        // real de que está atascado y debe escalar, sin importar la fase.
        // La diferencia real nunca fue la fase, es el CONTENIDO: un número
        // corto de menú (1-2 dígitos) repetido nunca es loop, en NINGUNA
        // fase; un mensaje de texto libre repetido sí lo es, en cualquiera.
        const isBareMenuDigit = /^\d{1,2}$/.test(String(text || '').trim());
        const isMessageLoop = frustrationService.checkMessageLoop(userSession, text);
        // Un saludo o un "gracias/ok" repetido no es un loop: es lo que escribe un cliente que no vio respuesta
        // enseguida (las imágenes del menú tardan). Antes el segundo "hola" lo mandaba con una persona y el bot callaba.
        const isHarmlessRepeat = frustrationService.isHarmlessRepeat(text);
        if (userSession.phase !== PHASE.WAITING_HUMAN && !REPEAT_ALLOWED_PHASES.has(userSession.phase) &&
            !isBareMenuDigit && !isHarmlessRepeat &&
            isMessageLoop) {
            const loopNotifyFlow = flowRegistry.getTenantFlowWithCapability('notifyHumanEscalation');
            if (loopNotifyFlow) {
                try {
                    await loopNotifyFlow.notifyHumanEscalation(sock, jid, `Posible loop: mensaje repetido "${text.substring(0, 100)}"`, ctx);
                } catch (e) {
                    logger.error(`[${jid}] Error notificando loop (flow propio): ${e.message}`);
                }
                userSession.lastMessageText = null; // no repetir el aviso mientras siga igual
            } else {
                logger.warn(`[${jid}] 🚨 Loop detectado: mismo mensaje 2 veces seguidas, apagando el bot para este chat`);
                await frustrationService.handleFrustration(sock, jid, userSession, ctx, `Mensaje repetido (posible loop): "${text.substring(0, 100)}"`);
                return;
            }
        }

        // 7. Detectar saludos - NUNCA mientras se está esperando atención humana:
        // si no, un saludo (ej. "Hola" - justo la forma de la mayoría de loops
        // reales) reactivaría el flujo automático solo y deshace la escalada.
        const greetingDetected = userSession.phase !== PHASE.WAITING_HUMAN && greetingsHandler.isGreeting(text);
        logger.debug(`[${jid}] Verificando saludo: "${text}" -> ${greetingDetected}`);

        if (greetingDetected) {
            if (userSession.phase === PHASE.AWAITING_NAME) {
                // Ya le preguntamos el nombre, dejar pasar para que el delegate lo procese
                logger.debug(`[${jid}] Saludo ignorado: ya en AWAITING_NAME`);
            } else {
                const currentFlow = getCurrentFlow();
                // Si hay flow registrado (mascotas/seguros), NO pedir nombre — ir directo al flow
                if (currentFlow) {
                    if (currentFlow.isFlowPhase(userSession.phase)) {
                        // Reiniciar flow al inicio
                        logger.debug(`[${jid}] Saludo en flow (${userSession.phase}), reiniciando`);
                    }
                    userSession.phase = currentFlow.getInitialPhase();
                    userSession.errorCount = 0;
                    delete userSession._gatoOpcionMostrada;
                    delete userSession._perroOpcionMostrada;
                    delete userSession._premiumOpcionMostrada;
                    delete userSession._titularStepId;
                    delete userSession._mascotaStepId;
                    delete userSession._finalSent;
                    delete userSession._rechazoSent;
                    userSession.planSeleccionado = null;
                    userSession.tipoMascota = null;
                    await currentFlow.showWelcome(sock, jid, ctx, text);
                    return;
                }
                // Sin flow (finance) — pedir nombre si no lo tiene
                const userStore = require('../services/userStore');
                const user = userStore.getUser(jid);
                if (!user || !user.name) {
                    userSession.phase = PHASE.AWAITING_NAME;
                    userSession.greetingProcessed = true;
                    await handlerUtils.say(sock, jid, '¡Hola! Antes de empezar, ¿cuál es tu nombre?', ctx);
                    return;
                }
                userSession.userName = user.name;
                await greetingsHandler.handleGreeting(sock, jid, userSession, ctx);
                return;
            }
        }
        
        // 8. Manejar campos pendientes (awaitingField)
        if (userSession.awaitingField) {
            logger.info(`[${jid}] Procesando campo pendiente: ${userSession.awaitingField}`);

            // Campos de selección de producto: sabores, toppings, detalles
            if (['sabores', 'toppings', 'paso1', 'paso2', 'details'].includes(userSession.awaitingField)) {
                await selectionHandler.handleSelectDetails(sock, jid, text, userSession, ctx);
                await checkGlobalFrustration(sock, jid, text, userSession, ctx);
                return;
            }

            // Campo de cantidad (productos simples sin pasos)
            if (userSession.awaitingField === 'quantity') {
                await selectionHandler.handleSelectQuantity(sock, jid, text, userSession, ctx);
                await checkGlobalFrustration(sock, jid, text, userSession, ctx);
                return;
            }

            // Opciones después de agregar al carrito
            if (userSession.awaitingField === 'post_add_options') {
                await handlePostAddOptions(sock, jid, text, userSession, ctx);
                await checkGlobalFrustration(sock, jid, text, userSession, ctx);
                return;
            }
              // Campos de reserva: telefono_reserva, confirm_reserva, etc.
            await reservationsHandler.handleAwaitingField(sock, jid, text, userSession, ctx);
            await checkGlobalFrustration(sock, jid, text, userSession, ctx);
            return;
        }

        // 9. Delegar según la fase actual (Máquina de Estados)
        await delegateToPhaseHandler(sock, jid, text, userSession, ctx);
        // 10. VERIFICACIÓN GLOBAL DE FRUSTRACIÓN
        await checkGlobalFrustration(sock, jid, text, userSession, ctx);

    } catch (error) {
        // Mostrar stack completo para debug
        console.error('\n🔴 ERROR COMPLETO:', error);
        console.error('Stack trace:', error?.stack || 'No stack available');
        logger.error(`❌ Error procesando mensaje de ${jid}:`, error?.stack || error);
        await messageHandler.handleProcessingError(sock, jid, error, ctx);

        // Error real de verdad (no "no entendí") -> avisar al admin de una, sin
        // esperar a que se repita. userSession puede no existir si el error pasó
        // antes de inicializarla (ej. validando el mensaje).
        try {
            const userSession = ctx?.sessions?.[jid];
            if (userSession) {
                const reason = `Error técnico: ${error?.message || error}`;
                const customNotifyFlow = flowRegistry.getTenantFlowWithCapability('notifyHumanEscalation');
                if (customNotifyFlow) {
                    // Bots que no son de WhatsApp (hoy: Leo/Telegram) NUNCA se
                    // silencian - solo se avisa al admin, el bot sigue respondiendo.
                    await customNotifyFlow.notifyHumanEscalation(sock, jid, reason, ctx);
                } else {
                    await frustrationService.handleFrustration(sock, jid, userSession, ctx, reason);
                }
            }
        } catch (escalationErr) {
            logger.error(`[${jid}] Error escalando a humano tras excepción: ${escalationErr.message}`);
        }
    }
}

/**
 * Delega el manejo del mensaje al módulo correspondiente según la fase
 * 
 * MÁQUINA DE ESTADOS: Esta función es el switch principal que determina
 * qué handler se ejecuta según la fase actual del usuario.
 * 
 * Cada case debe:
 * 1. Validar la fase usando constantes PHASE.*
 * 2. Llamar al handler correspondiente
 * 3. El handler DEBE establecer la siguiente fase explícitamente
 * 
 * @param {Object} sock - Cliente de whatsapp-web.js
 * @param {string} jid - WhatsApp JID
 * @param {string} text - Texto del mensaje
 * @param {Object} userSession - Sesión del usuario
 * @param {Object} ctx - Contexto global
 */
async function delegateToPhaseHandler(sock, jid, text, userSession, ctx) {
    const phase = userSession.phase;
    const t = text.toLowerCase().trim();

    logger.debug(`[${jid}] 🔄 Delegando a handler | Fase: ${phase} | Mensaje: "${text.substring(0, 50)}..."`);

    switch (phase) {        
        // ===================================
        // FASE: ESPERANDO NOMBRE (primer saludo)
        // Guarda el nombre y avanza al menu/flow
        // ===================================
        case PHASE.AWAITING_NAME: {
            const userStore = require('../services/userStore');
            const existing = userStore.getUser(jid);
            if (existing && existing.name) {
                userSession.userName = existing.name;
                userStore.saveUser(jid, existing.name, process.env.BUSINESS_KEY || '');
                const currentFlow = getCurrentFlow();
                if (currentFlow) {
                    userSession.phase = currentFlow.getInitialPhase();
                    // El texto de este turno es el NOMBRE, no un pedido: se pasa vacío para que la bienvenida no lo interprete
                    // (antes el cliente recibía "No entendí bien lo que necesitas" justo después de darle su nombre).
                    await currentFlow.showWelcome(sock, jid, ctx, '');
                } else {
                    userSession.phase = PHASE.SELECCION_OPCION;
                    userSession.errorCount = 0;
                    await menuHandler.sendMainMenu(sock, jid, ctx);
                }
                return;
            }
            const name = text.trim().replace(/[^a-zA-ZáéíóúüñÁÉÍÓÚÜÑ\s]/g, '');
            const greetings = /^(hola|ola|alo|buenas|buen[oa]s|hey|ey|hi|hello|men[uú]|volver|atr[aá]s)$/i;
            if (!name || name.length < 2 || greetings.test(name.trim())) {
                await handlerUtils.say(sock, jid, 'Por favor, escríbeme tu nombre para poder ayudarte.', ctx);
                return;
            }
            userStore.saveUser(jid, name, process.env.BUSINESS_KEY || '');
            userSession.userName = name;
            const currentFlow = getCurrentFlow();
            if (currentFlow) {
                userSession.phase = currentFlow.getInitialPhase();
                // El texto de este turno es el NOMBRE, no un pedido: se pasa vacío para que la bienvenida no lo interprete
                    // (antes el cliente recibía "No entendí bien lo que necesitas" justo después de darle su nombre).
                    await currentFlow.showWelcome(sock, jid, ctx, '');
            } else {
                userSession.phase = PHASE.SELECCION_OPCION;
                userSession.errorCount = 0;
                await menuHandler.sendMainMenu(sock, jid, ctx);
            }
            return;
        }

        // ===================================
        // FASE: SELECCIÓN DE OPCIÓN PRINCIPAL
        // Siguiente: BROWSE_IMAGES, ENCARGO, etc.
        // ===================================
        case PHASE.SELECCION_OPCION:
            await menuHandler.handleSeleccionOpcion(sock, jid, t, userSession, ctx);
            break;

        // ===================================
        // FASE: NAVEGACIÓN/BÚSQUEDA DE PRODUCTOS
        // Siguiente: SELECCION_PRODUCTO, AWAITING_CONFIRMATION
        // ===================================
        case PHASE.BROWSE_IMAGES:
            await productsHandler.handleBrowseImages(sock, jid, t, userSession, ctx);
            break;

        // ===================================
        // FASE: SELECCIÓN DE PRODUCTO ESPECÍFICO
        // Siguiente: SELECT_DETAILS, SELECT_QUANTITY
        // ===================================
        case PHASE.SELECCION_PRODUCTO:
            await productsHandler.handleSeleccionProducto(sock, jid, text, userSession, ctx);
            break;

        // ===================================
        // FASE: CONFIRMACIÓN DE SUGERENCIA (SISTEMA HÍBRIDO)
        // Siguiente: SELECT_DETAILS, SELECT_QUANTITY, BROWSE_IMAGES
        // ===================================
        case PHASE.AWAITING_CONFIRMATION:
            await handleConfirmation(sock, jid, t, userSession, ctx);
            break;

        // ===================================
        // FASE: SELECCIÓN DE DETALLES (SABORES/TOPPINGS/PASOS)
        // Siguiente: SELECT_QUANTITY
        // ===================================
        case PHASE.SELECT_DETAILS:
            await selectionHandler.handleSelectDetails(sock, jid, text, userSession, ctx);
            break;

        // ===================================
        // FASE: SELECCIÓN DE CANTIDAD
        // Siguiente: BROWSE_IMAGES (con awaitingField=post_add_options)
        // ===================================
        // ===================================        case PHASE.SELECT_QUANTITY:
            await selectionHandler.handleSelectQuantity(sock, jid, text, userSession, ctx);
            break;

        // ===================================
        // FASES: CHECKOUT (PROCESO DE PAGO)
        // Siguiente: CHECK_DIR → CHECK_NAME → CHECK_TELEFONO → CHECK_PAGO → FINALIZE_ORDER
        // ===================================
        case PHASE.CONFIRM_ORDER:
        case PHASE.CHECK_DIR:
        case PHASE.CHECK_NAME:
        case PHASE.CHECK_TELEFONO:
        case PHASE.CHECK_PAGO:
        case PHASE.CHECK_REF:
        case PHASE.FINALIZE_ORDER:
            await checkoutHandler.handleCheckoutPhase(sock, jid, text, userSession, ctx);
            break;

        // ===================================
        // FASE: EDICIÓN DE OPCIONES
        // Siguiente: Varía según la edición
        // ===================================
        case PHASE.EDIT_OPTIONS:
        case PHASE.EDIT_CART_SELECTION:
            await checkoutHandler.handleEditPhase(sock, jid, text, userSession, ctx);
            break;

        // ===================================
        // FASE: ENCARGO PERSONALIZADO
        // Siguiente: BROWSE_IMAGES o SELECCION_OPCION
        // ===================================
        case PHASE.ENCARGO: {
            // Un tenant puede envolver el encargo para contar errores (hoy:
            // heladería). Sin la capacidad, comportamiento idéntico al de
            // siempre - los demás tenants no cambian.
            const encargoFlow = flowRegistry.getTenantFlowWithCapability('handleEncargoPhase');
            if (encargoFlow) {
                await encargoFlow.handleEncargoPhase(sock, jid, text, userSession, ctx);
            } else {
                await reservationsHandler.handleEncargo(sock, jid, text, userSession, ctx);
            }
            break;
        }

        // ===================================
        // FASE: ESPERANDO ATENCIÓN HUMANA
        // Siguiente: Requiere intervención de admin
        // ===================================
        case PHASE.WAITING_HUMAN:
            logger.info(`[${jid}] Usuario esperando atención humana. Mensaje: "${text.substring(0, 50)}..."`);
            // 22 dic 2026 (Bri Pilates): un "Gracias" / "ok listo" / "👍" solo cierra la conversación: no se le avisa a la
            // dueña ("sigue esperando a que lo atiendan") ni se le contesta. Tampoco alarga la espera (services/closingMessage.js).
            if (require('../services/closingMessage').isClosingMessage(text)) {
                logger.info(`[${jid}] Mensaje de cierre mientras espera a una persona: sin aviso ni respuesta`);
                break;
            }
            // Reenviar mensaje del cliente a los admins. Si el flow tiene su propio
            // notificador (ej. finance/Telegram vía Jarvis - notificationService.js
            // asume JIDs de WhatsApp y falla en silencio para transportes distintos),
            // se usa ese en vez del genérico.
            try {
                const customNotifyFlow = flowRegistry.getTenantFlowWithCapability('notifyHumanEscalation');
                if (customNotifyFlow) {
                    await customNotifyFlow.notifyHumanEscalation(sock, jid, text, ctx);
                } else {
                    const notificationService = require('../services/notificationService');
                    // Un aviso por cliente cada 10 min (no uno por mensaje), con su nombre, número y link al chat.
                    await notificationService.notifyHumanNeeded(sock, ctx, { jid, kind: 'persona', said: text, reason: 'Sigue esperando a que lo atiendan' });
                }
            } catch (_) {}
            // Que el cliente no quede "sin nada" (8 dic 2026): con WAITING_HUMAN_ACK=1, si vuelve a escribir mientras
            // espera, se le recuerda (máx. una vez cada WAITING_HUMAN_ACK_EVERY_MS) que ya hay alguien avisado.
            await maybeAckWaiting(sock, jid, userSession, ctx);
            userSession.waitingLastMsgAt = Date.now();
            break;

        // ===================================
        // FASE: FLUJO DE NEGOCIO (plugin)
        // Se delega al flow registrado según business_type
        // ===================================
        // Producto agregado por el agente de un negocio sin fase propia (restaurante): 1) seguir, 2) pagar, 3) menú.
        case PHASE.POST_ADD:
            await handlePostAddOptions(sock, jid, text, userSession, ctx);
            break;

        default: {
            const currentFlow = getCurrentFlow();
            if (currentFlow && currentFlow.isFlowPhase(phase)) {
                await currentFlow.handle(sock, jid, text, userSession, ctx);
                break;
            }
            // Modo híbrido: si algún flow expone IA, intentar interpretar antes de resetear
            try {
                const aiFlow = flowRegistry.getTenantFlowWithCapability('handleNotUnderstood');
                if (aiFlow) {
                    await aiFlow.handleNotUnderstood(sock, jid, text, userSession, ctx);
                    break;
                }
            } catch (aiErr) {
                logger.error(`[${jid}] Error delegando fase desconocida a IA: ${aiErr.message}`);
            }
            logger.error(`[${jid}] ❌ Fase desconocida o no manejada: "${phase}"`);
            if (currentFlow) {
                userSession.phase = currentFlow.getInitialPhase();
                userSession.errorCount = 0;
                await currentFlow.showWelcome(sock, jid, ctx, text);
            } else {
                userSession.phase = PHASE.SELECCION_OPCION;
                userSession.errorCount = 0;
                await menuHandler.sendMainMenu(sock, jid, ctx);
            }
            break;
        }
    }
    
    // Log de transición de fase
    logger.debug(`[${jid}] 📍 Fase después del handler: ${userSession.phase}`);
}

/**
 * Maneja la confirmación de sugerencias del sistema híbrido
 * @param {Object} sock - Socket de WhatsApp
 * @param {string} jid - WhatsApp JID
 * @param {string} text - Texto del mensaje
 * @param {Object} userSession - Sesión del usuario
 * @param {Object} ctx - Contexto global
 */
async function handleConfirmation(sock, jid, text, userSession, ctx) {
    const pending = userSession.pendingConfirmation;
    
    if (!pending) {
        logger.warn(`[${jid}] No hay confirmación pendiente`);
        userSession.phase = PHASE.BROWSE_IMAGES;
        await menuHandler.sendMainMenu(sock, jid, ctx);
        return;
    }

    const normalized = text.toLowerCase().trim();
    const isYes = /^(1|si|sip|sep|ok|okay|dale|confirmo|correcto|yes)$/i.test(normalized);
    const isNo = /^(2|no|nop|nope|negativo)$/i.test(normalized);

    if (isYes) {
        // Confirmar y proceder
        const { type, item } = pending;
        
        if (type === 'product') {
            await productsHandler.handleSingleProductFound(sock, jid, item, userSession, ctx);
        } else if (type === 'sabor' || type === 'topping') {
            // Aquí manejarías confirmación de sabores/toppings
            // Por ahora delegamos a selectDetails
            userSession.phase = PHASE.SELECT_DETAILS;
        }
        
        // Limpiar confirmación pendiente
        delete userSession.pendingConfirmation;
        userSession.errorCount = 0;
        
    } else if (isNo) {
        // Usuario rechaza la sugerencia
        delete userSession.pendingConfirmation;
        
        const { type } = pending;
        
        if (type === 'product') {
            userSession.phase = PHASE.BROWSE_IMAGES;
            await say(sock, jid, 
                '¡Perfecto! 😊\n\n' +
                '¿Qué producto te gustaría?\n\n' +
                '💡 Escribe el nombre o "menú" para ver opciones.',
                ctx
            );
        }
          } else {
        // Respuesta no clara
        userSession.errorCount++;
        
        // ✅ Detectar frustración después de 2 errores
        if (userSession.errorCount >= 2) {
            // Activar sistema de frustración: notifica admins y deriva a humano
            await frustrationService.handleFrustration(
                sock, 
                jid, 
                userSession, 
                ctx, 
                `${userSession.errorCount} errores consecutivos en confirmación de datos`
            );
            return; // Salir del flujo, el admin se hará cargo
        }
        
        const message = userSession.errorCount >= 2
            ? empathy.getFrustrationRecoveryMessage(userSession.errorCount)
            : '¿Es correcto? 😊\n\n1️⃣ Sí\n2️⃣ No';
        
        await say(sock, jid, message, ctx);
    }
}

// ===================================
// SOCKET EVENT HANDLERS
// ===================================

// Descarga de media con respaldo para la falla "t: t" de whatsapp-web.js 1.34.7
// (ver utils/waMediaDownload.js).
const waMediaDownload = require('../utils/waMediaDownload');
function downloadMediaWithRetry(msg, jid, maxAttempts = 3) {
    return waMediaDownload.downloadMediaWithRetry(msg, jid, { logger, maxAttempts });
}

/**
 * Configura los event handlers del socket de whatsapp-web.js
 * 
 * @param {Object} sock - Cliente de whatsapp-web.js
 * @param {Object} ctx - Contexto global
 */
function setupSocketHandlers(sock, ctx) {
    if (!sock || typeof sock.on !== 'function') {
        logger.error('setupSocketHandlers: sock or sock.on missing');
        return;
    }

    if (ctx._handlersInstalled) {
        logger.warn('setupSocketHandlers ya fue llamado, omitiendo duplicado');
        return;
    }
    ctx._handlersInstalled = true;

    if (!ctx._processedMsgIds) {
        ctx._processedMsgIds = new Set();
    }
    setInterval(() => {
        if (ctx._processedMsgIds.size > 1000) ctx._processedMsgIds.clear();
    }, 60000);

    // Cola por chat: los mensajes de UN MISMO usuario se procesan en orden
    // (uno tras otro) para evitar carreras sobre la MISMA sesión cuando llegan
    // varios mensajes seguidos (ej: texto + audio en ráfaga). Chats distintos
    // siguen procesándose en paralelo: 20 usuarios a la vez no se bloquean
    // entre sí.
    if (!ctx._chatQueues) {
        ctx._chatQueues = new Map();
    }

    // Cola de mensajes con Redis (28 dic 2026, services/colaMensajes.js): apagada salvo COLA_MENSAJES=redis en el
    // negocio (hoy solo Bri Pilates). Apunta cada mensaje antes de atenderlo, lo retoma si el bot se cae a mitad de
    // camino, no contesta doble un mensaje repetido y reintenta si falló antes de responder. Sin la variable, todo
    // sigue por el camino de abajo, igual que antes.
    if (ctx._colaMensajes === undefined) {
        ctx._colaMensajes = null;
        try {
            const colaMensajes = require('../services/colaMensajes');
            ctx._colaMensajes = colaMensajes.crearDesdeEntorno({
                logger,
                procesar: async (msg, job) => {
                    const data = messageHandler.extractMessageData(msg);
                    if (!data.from) return;
                    // processSocketMessage cambia data.from al número real (@lid -> @c.us): así la cola reconoce
                    // también los envíos a ese número como "ya le respondí".
                    if (job) job._destino = () => data.from;
                    await processSocketMessage(sock, msg, data, ctx);
                },
                alFallar: (job, err) => messageHandler.handleProcessingError(sock, job.chat, err, ctx),
                alPerder: async (job, motivo) => {
                    const num = String(job.chat || '').split('@')[0];
                    const cuando = motivo === 'muy_viejo' ? 'hace varias horas, mientras el bot estaba caído' : 'mientras el bot se reiniciaba';
                    await require('../services/notificationService').notifyAdmin(sock, ctx,
                        `📩 Un mensaje de ${num} llegó ${cuando} y quedó sin respuesta. Escríbele tú: https://wa.me/${num}`);
                }
            });
            if (ctx._colaMensajes) {
                colaMensajes.engancharEnvios(sock, ctx._colaMensajes);
                sock.on('ready', () => {
                    if (typeof sock.getMessageById !== 'function') return;
                    ctx._colaMensajes.recuperar((id) => sock.getMessageById(id))
                        .then((r) => { if (r.recuperados || r.perdidos) logger.info(`[cola] al conectar: ${r.recuperados} retomados, ${r.perdidos} avisados a la dueña`); })
                        .catch((e) => logger.warn(`[cola] no se pudo revisar lo pendiente: ${e.message}`));
                });
            }
        } catch (colaErr) {
            logger.warn(`[cola] no se pudo prender la cola de mensajes, sigo como antes: ${colaErr.message}`);
            ctx._colaMensajes = null;
        }
    }

    // Handler de mensajes entrantes
    sock.on('message', (msg) => {
        if (ctx._colaMensajes) {
            try {
                const id = msg && msg.id ? (msg.id._serialized || msg.id.id || String(msg.id)) : null;
                const data = messageHandler.extractMessageData(msg);
                if (!data.from) return;
                ctx._colaMensajes.recibir({ id, data, msg })
                    .catch((err) => logger.error('[cola] no se pudo apuntar el mensaje:', err?.message || err));
            } catch (error) {
                logger.error('message handler (cola) failed:', error?.message || error);
            }
            return;
        }
        try {
            if (msg.id && ctx._processedMsgIds.has(msg.id._serialized || msg.id.id || msg.id)) {
                logger.debug(`Mensaje duplicado ignorado: ${msg.id._serialized || msg.id}`);
                return;
            }
            if (msg.id) {
                ctx._processedMsgIds.add(msg.id._serialized || msg.id.id || msg.id);
            }

            const preliminary = messageHandler.extractMessageData(msg);
            if (!preliminary.from) return;

            // Serializar por chat: encadenar detrás del mensaje anterior del
            // mismo usuario (si lo hay) para preservar orden y estado.
            const prev = ctx._chatQueues.get(preliminary.from) || Promise.resolve();
            const next = prev
                .then(() => processSocketMessage(sock, msg, preliminary, ctx))
                .catch((err) => {
                    logger.error('Error critico al procesar mensaje:', err?.stack || err);
                    messageHandler.handleProcessingError(sock, preliminary.from, err, ctx);
                });
            ctx._chatQueues.set(preliminary.from, next);
        } catch (error) {
            logger.error('message handler failed:', error?.message || error);
        }
    });

    logger.info('Event handlers de whatsapp-web.js configurados correctamente');
}

/**
 * Procesa un mensaje individual dentro de la cola por chat (setupSocketHandlers).
 * Resuelve LID (@lid -> @c.us), maneja media (audio/imagen) y delega el texto a
 * processIncomingMessage. Se AWAITED dentro de la cadena por chat, de modo que
 * cada mensaje del mismo usuario espera al anterior.
 */
async function processSocketMessage(sock, msg, messageData, ctx) {
    // WhatsApp migró a JIDs @lid (privacidad): los mensajes entrantes de contactos
    // sin conversación previa llegan como "xxx@lid". Enviar de vuelta al @lid suele
    // fallar silenciosamente, así que resolvemos el teléfono real (@c.us) con la API
    // oficial de whatsapp-web.js (getContactLidAndPhone) y respondemos a ese JID.
    if (messageData.from && messageData.from.endsWith('@lid') && typeof sock.getContactLidAndPhone === 'function') {
        try {
            const lidResults = await sock.getContactLidAndPhone([messageData.from]);
            const resolved = Array.isArray(lidResults) ? lidResults[0] : null;
            if (resolved && resolved.pn) {
                logger.info(`[${messageData.from}] LID resuelto a ${resolved.pn}`);
                messageData.from = resolved.pn;
            }
        } catch (lidErr) {
            logger.warn(`No se pudo resolver LID ${messageData.from}: ${lidErr.message}`);
        }
    }

    // Freno bot contra bot (services/botLoopGuard.js, incidente de Bri Pilates dic 2026): si este chat parece otro
    // bot (contesta al instante, repite, o escribe demasiado), no se le responde y la administración recibe un aviso.
    if (messageData.from && !messageData.fromMe && !/@g\.us|status@broadcast|@newsletter/.test(messageData.from)) {
        const loopGuard = require('../services/botLoopGuard');
        let isAdmin = false;
        try { isAdmin = require('../services/notificationService').getAdminJids().some((a) => String(a).split('@')[0] === String(messageData.from).split('@')[0]); } catch (_) { isAdmin = false; }
        const verdict = loopGuard.onIncoming(ctx, messageData.from, messageData.text || messageData.mediaType || '', Date.now(), { isAdmin });
        if (verdict.block) {
            logger.warn(`[freno-bots] ${messageData.from} ignorado: ${verdict.reason}`);
            if (verdict.justMuted && loopGuard.shouldAlertOnce(ctx, `chat:${messageData.from}:${Date.now()}`)) {
                try { await require('../services/notificationService').notifyAdmin(sock, ctx, loopGuard.alertText(messageData.from, verdict.reason)); } catch (_) { /* best-effort */ }
            }
            return;
        }
    }

    // Handle audio/image messages BEFORE text validation (media may have no caption)
    if (messageData.mediaType === 'audio' || messageData.mediaType === 'image') {
        // Ignorar media de grupos/estados/boletines y propios (igual que shouldProcessMessage)
        if (!messageData.from ||
            messageData.from.includes('@g.us') ||
            messageData.from.includes('status@broadcast') ||
            messageData.from.includes('@newsletter') ||
            messageData.fromMe) {
            logger.debug(`[${messageData.from}] Media de grupo/estado/propio ignorado`);
            return;
        }
        // REGLA "bots aparte": ignorar media de números registrados como otros bots
        if (messageHandler.isRegisteredBotNumber(messageData.from)) {
            logger.debug(`[${messageData.from}] Media de número registrado de otro bot ignorado (regla: bots aparte)`);
            return;
        }
        logger.info(`[${messageData.from}] 📎 Media detectado: ${messageData.mediaType}`);
        const userSession = initializeUserSession(messageData.from, ctx);
        if (messageData.username) userSession.telegramUsername = messageData.username;
        if (messageData.firstName) userSession.telegramFirstName = messageData.firstName;
        const currentFlow = getCurrentFlow();

        // Política propia de multimedia (capability opcional del flow): el negocio decide qué hacer con audios e
        // imágenes sin pasar por la transcripción general (heladería: audio ignorado, imagen solo si es comprobante).
        if (currentFlow && typeof currentFlow.handleMedia === 'function') {
            try {
                const outcome = await currentFlow.handleMedia(sock, messageData.from, {
                    type: messageData.mediaType,
                    caption: messageData.text || '',
                    download: () => downloadMediaWithRetry(msg, messageData.from)
                }, userSession, ctx);
                // Un audio entendido sigue como si el cliente lo hubiera escrito (seguridad, agente, flujo...).
                if (outcome && outcome.text) {
                    return processSocketMessage(sock, msg, { ...messageData, text: outcome.text, mediaType: null }, ctx);
                }
            } catch (mediaPolicyErr) {
                logger.error(`[${messageData.from}] Error en la política de multimedia: ${mediaPolicyErr.message}`);
            }
            return;
        }

        // Gate premium (capability opcional del flow): bloquear la transcripción
        // con IA (audio/imagen) de usuarios fuera de la prueba sin tocar la IA.
        // Solo aplica si el flow del tenant expone isPremiumBlocked; el resto de
        // tenants siguen igual.
        if (currentFlow && typeof currentFlow.isPremiumBlocked === 'function' && currentFlow.isPremiumBlocked(messageData.from)) {
            logger.info(`[${messageData.from}] 📎 Media bloqueado por gate premium`);
            try {
                if (typeof currentFlow.onPremiumBlocked === 'function') {
                    await currentFlow.onPremiumBlocked(sock, messageData.from, ctx);
                } else {
                    await sock.sendMessage(messageData.from, '🔒 Esta función requiere Premium. Escribí "Actualizar a Pro" para ver cómo activarlo. 🦁');
                }
            } catch (gateErr) {
                logger.error(`[${messageData.from}] Error en gate premium de media: ${gateErr.message}`);
            }
            return;
        }

        const isAudio = messageData.mediaType === 'audio';
        // Resolver función de transcripción: método del flow (pescaderia) o financeAi (retro-compat finance)
        let transcribeFn = currentFlow ? (isAudio ? currentFlow.transcribeAudio : currentFlow.transcribeImage) : null;
        if (!transcribeFn && process.env.BUSINESS_KEY === 'finance') {
            const financeAi = require('../services/financeAi');
            transcribeFn = async (data, sess, mime) => {
                return isAudio ? financeAi.interpretAudio(data, sess) : financeAi.interpretImage(data, sess, mime || 'image/jpeg');
            };
        }
        if (transcribeFn || (currentFlow && currentFlow.processAudio)) {
            try {
                logger.info(`[${messageData.from}] media: descargando...`);
                const media = await downloadMediaWithRetry(msg, messageData.from);
                logger.info(`[${messageData.from}] media: descarga terminó: ${media ? 'con datos' : 'null'}`);
                if (!media || !media.data) {
                    await sock.sendMessage(messageData.from, 'No pude recibir el archivo. Intenta de nuevo.');
                    return;
                }
                if (isAudio) {
                    await sock.sendMessage(messageData.from, '🎙️ Procesando tu nota de voz...');
                } else {
                    await sock.sendMessage(messageData.from, '🖼️ Leyendo tu imagen...');
                }
                // Ruta combinada (1 solo call IA): transcribe + clasifica intención en un solo request.
                const processMedia = currentFlow && isAudio ? currentFlow.processAudio : null;
                if (processMedia) {
                    await processMedia(sock, messageData.from, media.data, media.mimetype || 'audio/ogg', isAudio, userSession, ctx);
                    return;
                }
                logger.info(`[${messageData.from}] media: transcribiendo (mime=${media.mimetype})...`);
                // Bug real (auditoría 23/9, foto real de una clienta): una
                // imagen con pie de foto (ej: "3 de esta xfavor") traía ese
                // texto en messageData.text (extractMessageData ya lo lee de
                // msg.body/caption), pero acá NUNCA se pasaba - solo se
                // analizaban los bytes de la imagen, así que la cantidad/
                // intención que el cliente escribió junto a la foto se
                // perdía en silencio. Ahora se pasa como 4to argumento
                // (transcribeAudio lo ignora sin problema, solo lo usa
                // transcribeImage).
                const transcribed = await transcribeFn(media.data, userSession, media.mimetype || 'image/jpeg', messageData.text || '');
                logger.info(`[${messageData.from}] media: transcripción terminó: ${transcribed ? JSON.stringify(transcribed.substring(0, 60)) : 'null'}`);
                if (!transcribed) {
                    await sock.sendMessage(messageData.from, 'No pude entender el contenido. Intenta escribirlo como texto.');
                    return;
                }
                // Reenviar la foto del recibo al admin (capability opcional del flow,
                // hoy solo la implementa finance.flow.js) - no bloquea el flujo si falla.
                if (!isAudio && currentFlow && typeof currentFlow.notifyAdminReceipt === 'function') {
                    try {
                        await currentFlow.notifyAdminReceipt(sock, messageData.from, userSession, ctx, media.data, media.mimetype, transcribed);
                    } catch (notifyErr) {
                        logger.error(`[${messageData.from}] Error reenviando recibo al admin: ${notifyErr.message}`);
                    }
                }
                // Enrutar el texto transcrito a través del flow
                await currentFlow.handle(sock, messageData.from, transcribed, userSession, ctx);
                return;
            } catch (mediaErr) {
                const errDesc = mediaErr instanceof Error
                    ? `${mediaErr.name}: ${mediaErr.message}\n${(mediaErr.stack || '').split('\n').slice(0, 8).join('\n')}`
                    : `[valor: ${typeof mediaErr}] ${JSON.stringify(mediaErr, Object.getOwnPropertyNames(mediaErr || {}))}`;
                logger.error(`Error procesando media (detalle):\n${errDesc}`);
                try {
                    await sock.sendMessage(messageData.from, 'Hubo un error procesando tu archivo. Intenta de nuevo.');
                } catch (e2) {
                    logger.error(`Además, falló enviar el aviso de error: ${e2?.message || e2}`);
                }
                return;
            }
        }
        // Sin flow con transcripción: ignorar media silenciosamente
        logger.debug(`[${messageData.from}] Media ignorado (no hay flow con transcripción)`);
        return;
    }

    // Validar mensaje (text-only from here)
    if (!messageHandler.isValidMessage(messageData)) {
        logger.debug(`Mensaje inválido o vacío, ignorando`);
        return;
    }

    // Procesar mensaje (await: la cola por chat serializa por usuario)
    await processIncomingMessage(sock, messageData, ctx);
}

// ===================================
// UTILITY FUNCTIONS (Re-exports)
// ===================================

/**
 * Envía el menú principal
 */
const sendMainMenu = menuHandler.sendMainMenu;

/**
 * Maneja la selección de opción del menú principal
 */
const handleSeleccionOpcion = menuHandler.handleSeleccionOpcion;

/**
 * Maneja la navegación de imágenes de productos
 */
const handleBrowseImages = productsHandler.handleBrowseImages;

/**
 * Maneja la selección de producto
 */
const handleSeleccionProducto = productsHandler.handleSeleccionProducto;

/**
 * Maneja la selección de detalles (sabores, toppings)
 */
const handleSelectDetails = selectionHandler.handleSelectDetails;

/**
 * Maneja la selección de cantidad
 */
const handleSelectQuantity = selectionHandler.handleSelectQuantity;

/**
 * Detiene tareas de fondo
 */
const stopBackgroundTasks = handlerUtils.stopBackgroundTasks;

/**
 * Verifica si un chat está silenciado
 */
const isChatMuted = handlerUtils.isChatMuted;

/**
 * Desmutea un chat
 */
const unmuteChat = handlerUtils.unmuteChat;

// ===================================
// EXPORTS
// ===================================

module.exports = {
    // Espera de una persona (8 dic 2026)
    waitingHumanExpired,
    maybeAckWaiting,
    // Main processors
    processIncomingMessage,
    processSocketMessage,
    setupSocketHandlers,
    
    // Session management
    initializeUserSession,
    getAdminJids,
    
    // Phase handlers (re-exports for backward compatibility)
    sendMainMenu,
    handleSeleccionOpcion,
    handleBrowseImages,
    handleSeleccionProducto,
    handleSelectDetails,
    handleSelectQuantity,
    
    // Utilities
    stopBackgroundTasks,
    isChatMuted,
    unmuteChat
};
