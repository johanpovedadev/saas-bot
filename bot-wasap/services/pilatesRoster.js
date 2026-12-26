'use strict';

/**
 * Roster de clientas de Bri Pilates: fusiona dos fuentes posibles —
 * (1) un Google Sheet opcional que Bri mantiene a mano (columnas: Nombre,
 * Telefono, Dia, Hora, Clases_por_mes), y (2) el roster local cargado desde
 * el panel web (telefono + cuantas clases al mes, sin necesitar Sheets — ver
 * pilatesStore.upsertLocalClient). Si una clienta esta en ambas, gana el
 * dato del panel (mas facil de corregir al vuelo que editar el Sheet).
 *
 * El cupo mensual (allotment) es lo unico que se guarda — cuantas ha tomado
 * y cuantas le quedan SIEMPRE se calculan en vivo contra las reservas
 * confirmadas del mes en curso (pilatesStore.countBookingsThisMonth). Por
 * eso el corte de mes es automatico: no hay que "resetear" nada el dia 1,
 * el conteo simplemente vuelve a empezar en 0 porque ya es otro mes.
 *
 * Mientras no haya GOOGLE_SHEET_ID/credenciales configuradas, el Sheet se
 * omite en silencio y el roster local solo (panel) sigue funcionando igual.
 */

const { logger } = require('../utils/logger');
const pilatesStore = require('./pilatesStore');

function isConfigured() {
    return !!(process.env.GOOGLE_SHEET_ID &&
        (process.env.GOOGLE_APPLICATION_CREDENTIALS || process.env.GOOGLE_SERVICE_ACCOUNT_B64 || process.env.GOOGLE_SERVICE_ACCOUNT));
}

function loadCredentials() {
    const fs = require('fs');
    const keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    if (keyFile) {
        return JSON.parse(fs.readFileSync(keyFile, 'utf8'));
    }
    const b64 = process.env.GOOGLE_SERVICE_ACCOUNT_B64 || process.env.GOOGLE_SERVICE_ACCOUNT;
    const data = Buffer.from(b64, 'base64').toString('utf8').startsWith('{')
        ? Buffer.from(b64, 'base64').toString('utf8')
        : Buffer.from(b64, 'utf8').toString('utf8');
    return JSON.parse(data);
}

let sheetClient = null;

async function getSheet() {
    if (sheetClient) return sheetClient;
    const { GoogleSpreadsheet } = require('google-spreadsheet');
    const { JWT } = require('google-auth-library');

    const creds = loadCredentials();
    const auth = new JWT({
        email: creds.client_email,
        key: creds.private_key,
        scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly']
    });

    const doc = new GoogleSpreadsheet(process.env.GOOGLE_SHEET_ID, auth);
    await doc.loadInfo();
    const tabName = process.env.GOOGLE_SHEET_TAB || 'Clientas';
    const sheet = doc.sheetsByTitle[tabName];
    if (!sheet) throw new Error(`No existe la pestana "${tabName}" en el Sheet`);
    sheetClient = sheet;
    return sheet;
}

/** Normaliza un telefono colombiano a jid de WhatsApp (@c.us). */
function phoneToJid(phone) {
    let digits = String(phone || '').replace(/\D/g, '');
    if (!digits) return null;
    if (digits.length === 10) digits = `57${digits}`; // numero sin indicativo de pais
    return `${digits}@c.us`;
}

async function getSheetRows() {
    if (!isConfigured()) return [];
    try {
        const sheet = await getSheet();
        const rows = await sheet.getRows();
        return rows.map(r => ({
            nombre: r.get('Nombre') || '',
            telefono: r.get('Telefono') || r.get('Teléfono') || '',
            dia: r.get('Dia') || r.get('Día') || '',
            hora: r.get('Hora') || '',
            clasesPorMes: parseInt(r.get('Clases_por_mes'), 10) || 0
        }));
    } catch (err) {
        logger.error(`pilatesRoster: error leyendo el Sheet: ${err.message}`);
        return [];
    }
}

/**
 * jid con el que se reconoce a una clienta. 15 dic 2026: WhatsApp ahora identifica a muchas personas con un código
 * interno (…@lid) en vez del número (…@c.us); las clientas activas de Bri escriben así. Si la fila se cargó con su
 * @lid, se reconoce por ese; si no, por el teléfono como siempre.
 */
function rowJid(r) {
    if (r && r.jid && /@lid$/.test(String(r.jid))) return r.jid;
    return phoneToJid(r && r.telefono);
}

function getLocalRows() {
    return pilatesStore.getLocalClients().map(c => ({
        jid: c.jid,
        yaTomadas: c.ya_tomadas || 0,
        paqueteDesde: c.paquete_desde || null,
        nombre: c.nombre,
        telefono: c.telefono,
        dia: '',
        hora: '',
        clasesPorMes: c.allotment
    }));
}

/** Roster fusionado: local (panel) tiene prioridad sobre el Sheet por telefono. */
async function getRosterRows() {
    const sheetRows = await getSheetRows();
    const localRows = getLocalRows();
    const localPhones = new Set(localRows.map(r => phoneToJid(r.telefono)).filter(Boolean));
    const merged = [...localRows, ...sheetRows.filter(r => !localPhones.has(phoneToJid(r.telefono)))];
    return merged;
}

/** Filas con cupo mensual > 0 — las que entran a la campana de sabados. */
async function getActiveRegulars() {
    const rows = await getRosterRows();
    return rows
        .filter(r => r.clasesPorMes > 0)
        .map(r => ({ ...r, jid: rowJid(r) }))
        .filter(r => r.jid);
}

/** Creditos de una fila del roster para el mes en curso: cupo menos reservas confirmadas de este mes. */
function creditsForRow(row, jid, ym) {
    // 15 dic 2026: si la clienta está en modo PAQUETE (cargada con ya_tomadas), sus clases se cuentan desde que se
    // cargó, sumando las que ya llevaba (p. ej. Andrea 11 de 12), no por mes calendario.
    // 17 dic 2026 (Bri): una clienta puede reservar desde su código interno (@lid) o desde su número (@c.us): se
    // cuentan las reservas de los dos. Solo cuentan las confirmadas/pendientes: si la cancela, se le devuelve; si la
    // reagenda, sigue contando una sola (la vieja queda cancelada).
    const jids = [...new Set([jid, rowJid(row), row.telefono ? phoneToJid(row.telefono) : ''].filter(Boolean))];
    const sum = (fn) => jids.reduce((n, j) => n + fn(j), 0);
    const usedThisMonth = !jid ? 0 : row.paqueteDesde
        ? (row.yaTomadas || 0) + sum((j) => pilatesStore.countBookingsSince(j, row.paqueteDesde))
        : sum((j) => pilatesStore.countBookingsThisMonth(j, ym));
    const allotment = row.clasesPorMes;
    return {
        nombre: row.nombre,
        telefono: row.telefono,
        paquete: !!row.paqueteDesde,
        allotment,
        usedThisMonth,
        remaining: Math.max(0, allotment - usedThisMonth)
    };
}

/** Vista de creditos para el panel: cupo mensual, usadas y restantes de cada clienta. */
async function getCreditsSummary() {
    const rows = await getRosterRows();
    return rows.map(r => creditsForRow(r, rowJid(r)));
}

/**
 * Cupo mensual de UNA clienta puntual (para "ver mis clases" en el flow).
 * null si no aparece en el roster (ej. escribio sin que Bri la haya
 * registrado todavia con su cupo mensual).
 */
/** @param {string} [ym] mes 'YYYY-MM' de la clase (26 dic 2026: una clase de enero se cuenta en el cupo de enero). */
async function getClientCredit(jid, ym) {
    const rows = await getRosterRows();
    const row = rows.find(r => rowJid(r) === jid || (r.telefono && phoneToJid(r.telefono) === jid));
    if (!row) return null;
    return creditsForRow(row, jid, ym);
}

/**
 * Todos los jid con los que escribe o reserva UNA clienta (18 dic 2026, Andrea): su código interno (@lid) y su número
 * (@c.us). Las reservas pueden quedar con cualquiera de los dos (el bot, el script de clases fijas o Bri), así que para
 * saber qué clases tiene se miran todos. Si no está en el roster, solo el jid con el que escribió.
 */
async function clientJids(jid) {
    if (!jid) return [];
    const rows = await getRosterRows();
    const row = rows.find(r => rowJid(r) === jid || (r.telefono && phoneToJid(r.telefono) === jid));
    if (!row) return [jid];
    return [...new Set([jid, rowJid(row), row.telefono ? phoneToJid(row.telefono) : ''].filter(Boolean))];
}

/**
 * Carga/actualiza una clienta desde el panel web: telefono, nombre y cuantas
 * clases al mes. Cuantas ha tomado y cuantas le quedan siempre se calculan
 * en vivo (ver creditsForRow) — nada que resetear el dia 1, el conteo del
 * mes anterior simplemente deja de contar porque ya no es el mes en curso.
 */
function setLocalClient(telefono, nombre, clasesPorMes) {
    const jid = phoneToJid(telefono);
    if (!jid) return { ok: false, error: 'Numero de telefono invalido.' };
    const allotment = Math.max(0, parseInt(clasesPorMes, 10) || 0);
    const id = pilatesStore.upsertLocalClient(jid, nombre, telefono, allotment);
    if (!id) return { ok: false, error: 'No se pudo guardar la clienta.' };
    return { ok: true };
}

/**
 * 15 dic 2026: cargar una clienta que WhatsApp identifica por código interno (@lid), con o sin su teléfono.
 * Es lo que usa la carga de las clientas activas de Bri desde su historial de chats.
 */
function setLocalClientByJid(jid, nombre, telefono, clasesPorMes, yaTomadas) {
    const j = String(jid || '');
    if (!/@(lid|c\.us)$/.test(j)) return { ok: false, error: 'jid invalido.' };
    const allotment = Math.max(0, parseInt(clasesPorMes, 10) || 0);
    const id = pilatesStore.upsertLocalClient(j, nombre, String(telefono || ''), allotment);
    if (!id) return { ok: false, error: 'No se pudo guardar la clienta.' };
    if (yaTomadas !== undefined && yaTomadas !== null) {
        const desde = new Date().toISOString().replace('T', ' ').slice(0, 19);
        pilatesStore.setClientPackage(j, yaTomadas, desde);
    }
    return { ok: true };
}

module.exports = {
    isConfigured, getActiveRegulars, getCreditsSummary, getClientCredit, clientJids,
    setLocalClient, setLocalClientByJid, phoneToJid, rowJid,
    // 20 dic 2026: scripts/agendar_fijas.js y la asistente de Bri leen la lista completa de clientas (antes no estaba
    // exportada y el script fallaba con "getRosterRows is not a function" fuera de las pruebas).
    getRosterRows
};
