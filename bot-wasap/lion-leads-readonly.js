'use strict';

// Tracking de actividad de leads — aditivo, en memoria, se reinicia con el bot.
// Alimentado por listeners propios de Lion Platform en index.js (independientes
// del handler de negocio en handlers/handler.js — no lo tocan ni interfieren).
//
// Estados posibles de lastOutboundStatus (enum real de Baileys, WebMessageInfo.Status):
// PENDING, SERVER_ACK, DELIVERY_ACK, READ, PLAYED. "Leído" = READ (valor 4 en Baileys —
// distinto del ack===3 de whatsapp-web.js, son librerías distintas).
//
// RF-11: intentionLevel se calcula con lion-intent-classifier.js (reglas +
// escalamiento opcional a IA). Solo se guarda el nivel (LOW/MEDIUM/HIGH) —
// nunca el texto del cliente, ver docs/business-owner-tools-study.md §3.3
// en lion-platform-api sobre no persistir contenido de chat de clientes.

//
// Guardado en disco (20 dic 2026): el parte del día de Jarvis decía "0 chats en 24 h" en Bri, Mundo Helados y
// Service Store aunque los bots sí atendían. Causa: esta lista vivía SOLO en RAM y auto_actualizar.sh reinicia los
// bots cada vez que entra algo nuevo a develop (esa noche, hasta las 2 a. m.), así que a las 7 a. m. la lista estaba
// casi vacía. Con enablePersistence(ruta) cada proceso guarda su lista en un JSON propio y la recupera al arrancar.
// En fácil: antes el bot apuntaba las visitas en el tablero y al reiniciar se borraba el tablero; ahora también las
// apunta en un cuaderno. Técnico: persistencia "write-behind" (se escribe un par de segundos después del cambio) con
// escritura atómica. Solo se guardan fechas, el nivel de interés y el estado del último envío: NUNCA el texto del
// cliente (ADR-014). Lo que lleva más de LEADS_RETENTION_DAYS sin movimiento se borra solo.

const fs = require('fs');
const path = require('path');
const { detectSignals, levelFromSignals, classifyWithAI } = require('./lion-intent-classifier-readonly');

const leads = new Map(); // phone (remoteJid) -> lead record expuesto por /leads
const signalsByPhone = new Map(); // phone -> Set<string>, interno, nunca se expone
const SAVED_FIELDS = ['phone', 'lastActivityAt', 'lastOutboundMessageAt', 'lastOutboundMessageId', 'lastOutboundStatus', 'intentionLevel'];
const SAVE_DELAY_MS = 2000;
let storePath = null;
let saveTimer = null;

function retentionMs(env = process.env) {
	const days = Number(env.LEADS_RETENTION_DAYS || 35);
	return (Number.isFinite(days) && days > 0 ? days : 35) * 86400000;
}

function lastMovement(lead) {
	const t = [lead.lastActivityAt, lead.lastOutboundMessageAt].map((x) => Date.parse(x || '')).filter(Number.isFinite);
	return t.length ? Math.max(...t) : 0;
}

/** Ruta del cuaderno de ESTE proceso: una por negocio y puerto, para que dos bots nunca escriban el mismo archivo. */
function defaultStorePath(env = process.env, baseDir = __dirname) {
	if (env.LION_LEADS_STORE_PATH) return path.resolve(baseDir, env.LION_LEADS_STORE_PATH);
	const key = [env.BUSINESS_KEY || 'escucha', env.LION_STATUS_PORT || env.LION_READONLY_STATUS_PORT || 'sin-puerto']
		.join('_').replace(/[^A-Za-z0-9_-]/g, '');
	return path.join(baseDir, 'data', `lion_leads_${key}.json`);
}

function saveNow() {
	if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
	if (!storePath) return;
	try {
		const limit = Date.now() - retentionMs();
		const rows = [];
		for (const lead of leads.values()) {
			if (lastMovement(lead) < limit) continue;
			const row = {};
			for (const f of SAVED_FIELDS) if (lead[f] !== undefined) row[f] = lead[f];
			rows.push(row);
		}
		fs.mkdirSync(path.dirname(storePath), { recursive: true });
		const tmp = `${storePath}.${process.pid}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify({ version: 1, leads: rows }));
		fs.renameSync(tmp, storePath);
	} catch (_) { /* guardar es best-effort: nunca tumba al bot */ }
}

function scheduleSave() {
	if (!storePath || saveTimer) return;
	saveTimer = setTimeout(saveNow, SAVE_DELAY_MS);
	if (saveTimer.unref) saveTimer.unref();
}

/** Prende el guardado en disco y carga lo que quedó de la corrida anterior. Devuelve cuántos leads recuperó. */
function enablePersistence(filePath = defaultStorePath()) {
	storePath = filePath || null;
	if (!storePath) return 0;
	let loaded = 0;
	try {
		const data = JSON.parse(fs.readFileSync(storePath, 'utf8'));
		const limit = Date.now() - retentionMs();
		for (const row of (data && data.leads) || []) {
			if (!row || !row.phone || leads.has(row.phone) || lastMovement(row) < limit) continue;
			const lead = {};
			for (const f of SAVED_FIELDS) if (row[f] !== undefined) lead[f] = row[f];
			leads.set(row.phone, lead);
			loaded += 1;
		}
	} catch (_) { /* sin archivo (primera vez) o ilegible: se empieza en blanco */ }
	process.once('exit', saveNow);
	return loaded;
}

// 2026-09-03: se intentó pedir la foto de perfil real de WhatsApp
// (client.getProfilePicUrl) por cada lead nuevo, pero el bot de solo lectura
// de Service Store VIP —que mira TODO el WhatsApp real, no una lista curada
// de clientes— perdió la sesión ("problema de sincronización") poco después
// de que esa función empezara a correr con tráfico real, incluso ya
// encolada/espaciada. Decisión de Johan: quitarla del todo — el riesgo de
// perder la sesión de WhatsApp no vale la foto. `getAllLeads()` sigue
// exponiendo `profilePicUrl` (siempre null/undefined); Lion Platform ya cae
// a un círculo con la inicial del teléfono cuando no hay foto.

function recordInboundMessage(phone, text, options = {}) {
	if (!phone) return;
	const existing = leads.get(phone) || { phone };
	existing.lastActivityAt = new Date().toISOString();

	const signals = signalsByPhone.get(phone) || new Set();
	for (const signal of detectSignals(text)) {
		signals.add(signal);
	}
	signalsByPhone.set(phone, signals);

	existing.intentionLevel = levelFromSignals(signals);
	leads.set(phone, existing);
	scheduleSave();

	// Escalamiento opcional a IA — apagado por defecto (LION_INTENT_AI_ENABLED),
	// no bloquea este mensaje y nunca lanza si falla.
	if (existing.intentionLevel === 'LOW' && options.geminiApiKey) {
		classifyWithAI(text, options.geminiApiKey)
			.then((aiLevel) => {
				if (!aiLevel || aiLevel === 'LOW') return;
				const current = leads.get(phone);
				if (current) {
					current.intentionLevel = aiLevel;
					leads.set(phone, current);
					scheduleSave();
				}
			})
			.catch(() => {});
	}
}

function recordOutboundMessage(phone, messageId) {
	if (!phone || !messageId) return;
	const existing = leads.get(phone) || { phone };
	existing.lastOutboundMessageAt = new Date().toISOString();
	existing.lastOutboundMessageId = messageId;
	existing.lastOutboundStatus = 'PENDING';
	leads.set(phone, existing);
	scheduleSave();
}

function recordOutboundStatusUpdate(phone, messageId, statusName) {
	if (!phone || !messageId) return;
	const existing = leads.get(phone);
	if (!existing || existing.lastOutboundMessageId !== messageId) return;
	existing.lastOutboundStatus = statusName;
	leads.set(phone, existing);
	scheduleSave();
}

function getAllLeads() {
	return Array.from(leads.values());
}

/** Solo pruebas: vacía la lista en RAM y apaga el guardado, sin borrar el archivo. */
function _resetForTests() {
	if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
	leads.clear();
	signalsByPhone.clear();
	storePath = null;
}

module.exports = {
	recordInboundMessage, recordOutboundMessage, recordOutboundStatusUpdate, getAllLeads,
	enablePersistence, defaultStorePath, saveNow, _resetForTests
};
