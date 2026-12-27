'use strict';

const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const { logger } = require('../utils/logger');

// PILATES_DB_PATH: para pruebas aisladas (agente de Bri, 1 dic 2026); en producción, data/pilates.db de siempre.
const DB_PATH = process.env.PILATES_DB_PATH || path.join(__dirname, '..', 'data', 'pilates.db');
const DB_DIR = path.dirname(DB_PATH);

let db = null;

function getDb() {
    if (db) return db;
    try {
        if (!fs.existsSync(DB_DIR)) fs.mkdirSync(DB_DIR, { recursive: true });
        db = new Database(DB_PATH);
        db.pragma('journal_mode = WAL');
        db.exec(`
            CREATE TABLE IF NOT EXISTS pilates_bookings (
                id TEXT PRIMARY KEY,
                jid TEXT NOT NULL,
                name TEXT NOT NULL DEFAULT '',
                phone TEXT NOT NULL DEFAULT '',
                day TEXT NOT NULL DEFAULT '',
                time_label TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'pendiente',
                calendar_synced INTEGER NOT NULL DEFAULT 0,
                calendar_event_id TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )
        `);
        // Clases grupales (bot-pilates-clientas): una "sesion" = dia+hora de una
        // fecha concreta, con hasta `capacity` reservas. Calendar solo sabe
        // ocupado/libre, asi que el conteo real de cupos vive aqui.
        db.exec(`
            CREATE TABLE IF NOT EXISTS pilates_sessions (
                id TEXT PRIMARY KEY,
                day TEXT NOT NULL,
                date_iso TEXT NOT NULL,
                start_time TEXT NOT NULL,
                end_time TEXT NOT NULL,
                calendar_event_id TEXT,
                capacity INTEGER NOT NULL DEFAULT 6,
                booked_count INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'activa',
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE(date_iso, start_time)
            )
        `);
        db.exec(`
            CREATE TABLE IF NOT EXISTS pilates_pauses (
                id TEXT PRIMARY KEY,
                jid TEXT NOT NULL,
                week_of TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )
        `);
        // Roster local de clientas recurrentes, cargado desde el panel web
        // (telefono + cuantas clases al mes) — alternativa/complemento al
        // Google Sheet en pilatesRoster.js para quien prefiera no usar Sheets.
        // El cupo se resetea solo cada mes: "usadas este mes" siempre se
        // cuenta en vivo contra la fecha actual (countBookingsThisMonth), no
        // hay que restablecer nada manualmente el dia 1.
        db.exec(`
            CREATE TABLE IF NOT EXISTS pilates_clients (
                jid TEXT PRIMARY KEY,
                nombre TEXT NOT NULL DEFAULT '',
                telefono TEXT NOT NULL,
                allotment INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )
        `);
        // 15 dic 2026: paquete de N clases que NO va por mes calendario (Bri vende paquetes de 8 o 12 sesiones).
        // ya_tomadas = clases que ya llevaba al cargarla; paquete_desde = desde cuándo se cuentan las del bot.
        const ccols = db.prepare(`PRAGMA table_info(pilates_clients)`).all().map(c => c.name);
        if (!ccols.includes('ya_tomadas')) db.exec(`ALTER TABLE pilates_clients ADD COLUMN ya_tomadas INTEGER NOT NULL DEFAULT 0`);
        if (!ccols.includes('paquete_desde')) db.exec(`ALTER TABLE pilates_clients ADD COLUMN paquete_desde TEXT`);
        // Migracion aditiva: pilates_bookings puede existir de antes (bot de
        // captacion) sin la columna session_id — se agrega si falta.
        const cols = db.prepare(`PRAGMA table_info(pilates_bookings)`).all().map(c => c.name);
        if (!cols.includes('session_id')) {
            db.exec(`ALTER TABLE pilates_bookings ADD COLUMN session_id TEXT`);
        }
        // Migracion aditiva: marca si ya se le mando recordatorio de 30-45min
        // antes de clase a esta sesion (para no mandarlo dos veces).
        const sessionCols = db.prepare(`PRAGMA table_info(pilates_sessions)`).all().map(c => c.name);
        if (!sessionCols.includes('reminded')) {
            db.exec(`ALTER TABLE pilates_sessions ADD COLUMN reminded INTEGER NOT NULL DEFAULT 0`);
        }
        // Migracion aditiva: marca si una reserva es la clase de cortesia
        // (gratis, primera vez) de una clienta nueva que todavia no esta en
        // el roster - asi is_cortesia=1 identifica quien ya uso su cortesia
        // (no elegible para otra) sin depender de estar en el roster.
        if (!cols.includes('is_cortesia')) {
            db.exec(`ALTER TABLE pilates_bookings ADD COLUMN is_cortesia INTEGER NOT NULL DEFAULT 0`);
        }
        // Migracion aditiva: marca si ya se le mando el recordatorio del DIA
        // ANTERIOR (5-7pm, aviso de la hora de mañana) - separado de
        // `reminded` (el de 30-45min antes) porque son 2 avisos distintos con
        // ventanas distintas, una sesion pasa por ambos.
        if (!sessionCols.includes('day_before_reminded')) {
            db.exec(`ALTER TABLE pilates_sessions ADD COLUMN day_before_reminded INTEGER NOT NULL DEFAULT 0`);
        }
        // Migracion aditiva (16 dic 2026, Bri): ya se mandó el enlace de Meet de esta clase (o se le avisó a Bri que falta).
        if (!sessionCols.includes('link_sent')) {
            db.exec(`ALTER TABLE pilates_sessions ADD COLUMN link_sent INTEGER NOT NULL DEFAULT 0`);
        }
        // Migracion aditiva (3 dic 2026, Bri): la clienta confirma "sí" la noche anterior -> queda marcada.
        const bookingCols2 = db.prepare(`PRAGMA table_info(pilates_bookings)`).all().map(c => c.name);
        if (!bookingCols2.includes('attendance_confirmed')) {
            db.exec(`ALTER TABLE pilates_bookings ADD COLUMN attendance_confirmed INTEGER NOT NULL DEFAULT 0`);
        }
        // Registro de lo que pasa en el día (cortesías, reprogramaciones con su motivo, confirmaciones) para el
        // informe corto de la noche a Bri.
        db.exec(`CREATE TABLE IF NOT EXISTS pilates_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, type TEXT NOT NULL, jid TEXT, name TEXT, detail TEXT)`);
        // Horario editable desde el panel (Fase 4): antes vivia quemado en
        // codigo (AVAILABLE_DAYS/SLOTS en pilates_clientas.flow.js). Si la
        // tabla esta vacia (primera vez), se siembra con esos MISMOS valores
        // para que el bot no se quede sin horarios el dia del despliegue.
        db.exec(`
            CREATE TABLE IF NOT EXISTS pilates_schedule_days (
                id TEXT PRIMARY KEY,
                day_key TEXT NOT NULL UNIQUE,
                day_label TEXT NOT NULL,
                dow INTEGER NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )
        `);
        db.exec(`
            CREATE TABLE IF NOT EXISTS pilates_schedule_slots (
                id TEXT PRIMARY KEY,
                start_time TEXT NOT NULL UNIQUE,
                end_time TEXT NOT NULL,
                capacity INTEGER NOT NULL DEFAULT 6,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            )
        `);
        // Migracion aditiva (2 dic 2026): un horario puede valer solo ciertos días. Bri: la mañana es lunes, miércoles y
        // viernes; la tarde, de lunes a viernes. dows = "1,3,5" (0=domingo..6=sábado); vacío = todos los días de clase.
        const slotCols = db.prepare(`PRAGMA table_info(pilates_schedule_slots)`).all().map(c => c.name);
        if (!slotCols.includes('dows')) {
            db.exec(`ALTER TABLE pilates_schedule_slots ADD COLUMN dows TEXT`);
        }
        const daysCount = db.prepare(`SELECT COUNT(*) n FROM pilates_schedule_days`).get().n;
        if (daysCount === 0) {
            const insertDay = db.prepare(`INSERT INTO pilates_schedule_days (id, day_key, day_label, dow) VALUES (?, ?, ?, ?)`);
            insertDay.run('day_lunes', 'lunes', 'Lunes', 1);
            insertDay.run('day_martes', 'martes', 'Martes', 2);
            insertDay.run('day_miercoles', 'miercoles', 'Miércoles', 3);
            insertDay.run('day_jueves', 'jueves', 'Jueves', 4);
            insertDay.run('day_viernes', 'viernes', 'Viernes', 5);
        }
        const slotsCount = db.prepare(`SELECT COUNT(*) n FROM pilates_schedule_slots`).get().n;
        if (slotsCount === 0) {
            const insertSlot = db.prepare(`INSERT INTO pilates_schedule_slots (id, start_time, end_time, capacity, dows) VALUES (?, ?, ?, ?, ?)`);
            // Horario real de Bri (1-2 dic 2026): mañana lunes, miércoles y viernes, abierto de 6 a 10 a. m. (cupos 6 y 7);
            // tarde de lunes a viernes, abierto de 4 a 7 p. m. (cupos 5 y 6). Se cambia desde el panel sin tocar código.
            insertSlot.run('slot_0600', '06:00', '07:00', 6, '1,3,5');
            insertSlot.run('slot_0700', '07:00', '08:00', 6, '1,3,5');
            // Tarde (Bri, 2 dic 2026): de lunes a viernes, abierto de 4 a 7 p. m.; hoy con cupos a las 5 y a las 6.
            insertSlot.run('slot_1700', '17:00', '18:00', 6, '1,2,3,4,5');
            insertSlot.run('slot_1800', '18:00', '19:00', 6, '1,2,3,4,5');
        }
        applyScheduleUpdates(db);
        logger.info(`pilatesStore: DB opened at ${DB_PATH}`);
        return db;
    } catch (err) {
        logger.error(`pilatesStore: Failed to open DB: ${err.message}`);
        return null;
    }
}

/**
 * Horario nuevo de Bri (Johan, 22 dic 2026): lunes a viernes 5, 6, 7, 8 y 9 a. m. y 5 y 6 p. m.; sábado 7, 8 y 9 a. m.
 * y 5 y 6 p. m.; 6 personas por clase. Se aplica UNA sola vez por base (queda la marca en pilates_events); después Bri
 * lo sigue cambiando desde su asistente o el panel, y esto no lo vuelve a pisar.
 * En fácil: como pegar el horario nuevo en la cartelera una vez; si luego Bri lo cambia, se respeta lo de ella.
 */
const SCHEDULE_UPDATES = [{
    id: 'horario_2026_12_22',
    days: [['lunes', 'Lunes', 1], ['martes', 'Martes', 2], ['miercoles', 'Miércoles', 3], ['jueves', 'Jueves', 4], ['viernes', 'Viernes', 5], ['sabado', 'Sábado', 6]],
    slots: [
        ['05:00', '06:00', '1,2,3,4,5'], ['06:00', '07:00', '1,2,3,4,5'],
        ['07:00', '08:00', '1,2,3,4,5,6'], ['08:00', '09:00', '1,2,3,4,5,6'], ['09:00', '10:00', '1,2,3,4,5,6'],
        ['17:00', '18:00', '1,2,3,4,5,6'], ['18:00', '19:00', '1,2,3,4,5,6']
    ],
    capacity: 6
}];

function applyScheduleUpdates(database) {
    for (const u of SCHEDULE_UPDATES) {
        try {
            const done = database.prepare(`SELECT 1 FROM pilates_events WHERE type = 'horario_actualizado' AND detail = ? LIMIT 1`).get(u.id);
            if (done) continue;
            database.transaction(() => {
                database.prepare(`DELETE FROM pilates_schedule_days`).run();
                database.prepare(`DELETE FROM pilates_schedule_slots`).run();
                const insDay = database.prepare(`INSERT INTO pilates_schedule_days (id, day_key, day_label, dow) VALUES (?, ?, ?, ?)`);
                for (const [k, label, dow] of u.days) insDay.run(`day_${k}`, k, label, dow);
                const insSlot = database.prepare(`INSERT INTO pilates_schedule_slots (id, start_time, end_time, capacity, dows) VALUES (?, ?, ?, ?, ?)`);
                for (const [start, end, dows] of u.slots) insSlot.run(`slot_${start.replace(':', '')}`, start, end, u.capacity, dows);
                database.prepare(`INSERT INTO pilates_events (at, type, detail) VALUES (?, 'horario_actualizado', ?)`).run(Date.now(), u.id);
            })();
            logger.info(`pilatesStore: horario actualizado (${u.id})`);
        } catch (err) {
            logger.error(`pilatesStore: no se pudo aplicar el horario ${u.id}: ${err.message}`);
        }
    }
}

function saveBooking(booking) {
    const database = getDb();
    if (!database) return null;
    try {
        database.prepare(`
            INSERT INTO pilates_bookings (id, jid, name, phone, day, time_label, status, calendar_synced, calendar_event_id, session_id, is_cortesia)
            VALUES (@id, @jid, @name, @phone, @day, @time_label, @status, @calendar_synced, @calendar_event_id, @session_id, @is_cortesia)
        `).run({
            id: booking.id,
            jid: booking.jid,
            name: booking.name || '',
            phone: booking.phone || '',
            day: booking.day || '',
            time_label: booking.timeLabel || '',
            status: booking.status || 'pendiente',
            calendar_synced: booking.calendarSynced ? 1 : 0,
            calendar_event_id: booking.calendarEventId || null,
            session_id: booking.sessionId || null,
            is_cortesia: booking.isCortesia ? 1 : 0
        });
        return booking.id;
    } catch (err) {
        logger.error(`pilatesStore: saveBooking error: ${err.message}`);
        return null;
    }
}

function markCalendarSynced(id, eventId) {
    const database = getDb();
    if (!database) return;
    try {
        database.prepare(`UPDATE pilates_bookings SET calendar_synced = 1, calendar_event_id = ? WHERE id = ?`).run(eventId || null, id);
    } catch (err) {
        logger.error(`pilatesStore: markCalendarSynced error: ${err.message}`);
    }
}

function getBookingsByJid(jid) {
    const database = getDb();
    if (!database) return [];
    try {
        return database.prepare(`SELECT * FROM pilates_bookings WHERE jid = ? ORDER BY created_at DESC`).all(jid);
    } catch (err) {
        logger.error(`pilatesStore: getBookingsByJid error: ${err.message}`);
        return [];
    }
}

/**
 * true si esta clienta (por jid) ya usó su clase de cortesía alguna vez -
 * cualquier reserva marcada is_cortesia=1, sin importar su estado (aunque
 * la haya cancelado, ya "gastó" el beneficio). Se usa para no dar mas de
 * una clase de cortesía a la misma persona.
 */
function hasUsedCortesia(jid) {
    const database = getDb();
    if (!database) return false;
    try {
        const row = database.prepare(`SELECT 1 FROM pilates_bookings WHERE jid = ? AND is_cortesia = 1 LIMIT 1`).get(jid);
        return !!row;
    } catch (err) {
        logger.error(`pilatesStore: hasUsedCortesia error: ${err.message}`);
        return false;
    }
}

/**
 * Todas las reservas (mas recientes primero), paginado. Para la vista de
 * "leads" del panel de administracion.
 */
function getAllBookings({ limit = 100, offset = 0 } = {}) {
    const database = getDb();
    if (!database) return [];
    try {
        return database.prepare(`SELECT * FROM pilates_bookings ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(limit, offset);
    } catch (err) {
        logger.error(`pilatesStore: getAllBookings error: ${err.message}`);
        return [];
    }
}

/**
 * Busca la sesion (dia+hora de una fecha concreta) o la crea si no existe
 * todavia (booked_count arranca en 0). No incrementa el conteo — eso lo hace
 * incrementSessionCount despues de confirmar la reserva.
 */
function findOrCreateSession(day, dateISO, startTime, endTime) {
    const database = getDb();
    if (!database) return null;
    try {
        const existing = database.prepare(
            `SELECT * FROM pilates_sessions WHERE date_iso = ? AND start_time = ?`
        ).get(dateISO, startTime);
        if (existing) return existing;

        const id = `sess_${dateISO}_${startTime.replace(':', '')}_${Math.random().toString(36).slice(2, 6)}`;
        database.prepare(`
            INSERT INTO pilates_sessions (id, day, date_iso, start_time, end_time)
            VALUES (?, ?, ?, ?, ?)
        `).run(id, day, dateISO, startTime, endTime);
        return database.prepare(`SELECT * FROM pilates_sessions WHERE id = ?`).get(id);
    } catch (err) {
        logger.error(`pilatesStore: findOrCreateSession error: ${err.message}`);
        return null;
    }
}

function setSessionCalendarEvent(sessionId, calendarEventId) {
    const database = getDb();
    if (!database) return;
    try {
        database.prepare(`UPDATE pilates_sessions SET calendar_event_id = ? WHERE id = ?`).run(calendarEventId || null, sessionId);
    } catch (err) {
        logger.error(`pilatesStore: setSessionCalendarEvent error: ${err.message}`);
    }
}

/**
 * Suma 1 cupo ocupado a la sesion. Si llega a capacidad, la marca 'llena'.
 * Devuelve la sesion actualizada (o null si no existe / ya estaba llena).
 */
function incrementSessionCount(sessionId) {
    const database = getDb();
    if (!database) return null;
    try {
        const session = database.prepare(`SELECT * FROM pilates_sessions WHERE id = ?`).get(sessionId);
        if (!session || session.booked_count >= session.capacity) return null;
        const newCount = session.booked_count + 1;
        const status = newCount >= session.capacity ? 'llena' : 'activa';
        database.prepare(`UPDATE pilates_sessions SET booked_count = ?, status = ? WHERE id = ?`).run(newCount, status, sessionId);
        return database.prepare(`SELECT * FROM pilates_sessions WHERE id = ?`).get(sessionId);
    } catch (err) {
        logger.error(`pilatesStore: incrementSessionCount error: ${err.message}`);
        return null;
    }
}

/**
 * Resta 1 cupo ocupado (nunca baja de 0). Devuelve la sesion actualizada
 * para que el caller decida si debe borrar el evento de Calendar
 * (booked_count llego a 0) o solo actualizar el titulo con el nuevo conteo.
 */
function decrementSessionCount(sessionId) {
    const database = getDb();
    if (!database) return null;
    try {
        const session = database.prepare(`SELECT * FROM pilates_sessions WHERE id = ?`).get(sessionId);
        if (!session) return null;
        const newCount = Math.max(0, session.booked_count - 1);
        const status = newCount === 0 ? 'vacia' : 'activa';
        database.prepare(`UPDATE pilates_sessions SET booked_count = ?, status = ? WHERE id = ?`).run(newCount, status, sessionId);
        return database.prepare(`SELECT * FROM pilates_sessions WHERE id = ?`).get(sessionId);
    } catch (err) {
        logger.error(`pilatesStore: decrementSessionCount error: ${err.message}`);
        return null;
    }
}

/**
 * Cupos libres para una fecha concreta, indexado por start_time. Un horario
 * que aun no tiene fila en pilates_sessions esta implicitamente libre — el
 * caller decide la lista de horarios candidatos (5-6am/6-7am/5-6pm) y cruza
 * contra este mapa.
 */
function getSessionAvailability(dateISO) {
    const database = getDb();
    if (!database) return {};
    try {
        const rows = database.prepare(`SELECT * FROM pilates_sessions WHERE date_iso = ?`).all(dateISO);
        const map = {};
        for (const r of rows) map[r.start_time] = r;
        return map;
    } catch (err) {
        logger.error(`pilatesStore: getSessionAvailability error: ${err.message}`);
        return {};
    }
}

/**
 * Reserva(s) activa(s) de una clienta (pendiente/confirmada) — para el paso
 * 1 de reagendar ("cual es tu clase actual").
 */
function getActiveBookingByJid(jid) {
    const database = getDb();
    if (!database) return [];
    try {
        return database.prepare(
            `SELECT * FROM pilates_bookings WHERE jid = ? AND status IN ('pendiente','confirmada') ORDER BY created_at DESC`
        ).all(jid);
    } catch (err) {
        logger.error(`pilatesStore: getActiveBookingByJid error: ${err.message}`);
        return [];
    }
}

function getBookingById(id) {
    const database = getDb();
    if (!database) return null;
    try {
        return database.prepare(`SELECT * FROM pilates_bookings WHERE id = ?`).get(id);
    } catch (err) {
        logger.error(`pilatesStore: getBookingById error: ${err.message}`);
        return null;
    }
}

/**
 * Mueve una reserva existente a una sesion nueva (reagendar). El caller ya
 * debe haber hecho decrementSessionCount(sesion vieja) + incrementSessionCount
 * (sesion nueva) — esta funcion solo actualiza el puntero de la reserva.
 */
function rescheduleBooking(bookingId, newSessionId, newDay, newTimeLabel) {
    const database = getDb();
    if (!database) return;
    try {
        database.prepare(
            `UPDATE pilates_bookings SET session_id = ?, day = ?, time_label = ?, status = 'confirmada' WHERE id = ?`
        ).run(newSessionId, newDay, newTimeLabel, bookingId);
    } catch (err) {
        logger.error(`pilatesStore: rescheduleBooking error: ${err.message}`);
    }
}

function cancelBooking(bookingId) {
    const database = getDb();
    if (!database) return null;
    try {
        const booking = database.prepare(`SELECT * FROM pilates_bookings WHERE id = ?`).get(bookingId);
        if (!booking) return null;
        database.prepare(`UPDATE pilates_bookings SET status = 'cancelada' WHERE id = ?`).run(bookingId);
        return booking;
    } catch (err) {
        logger.error(`pilatesStore: cancelBooking error: ${err.message}`);
        return null;
    }
}

function markBookingConfirmed(bookingId) {
    const database = getDb();
    if (!database) return;
    try {
        database.prepare(`UPDATE pilates_bookings SET status = 'confirmada' WHERE id = ?`).run(bookingId);
    } catch (err) {
        logger.error(`pilatesStore: markBookingConfirmed error: ${err.message}`);
    }
}

/** Registra que esta semana la clienta no toma clase (campana de sabados, opcion 3). */
function savePause(jid, weekOf) {
    const database = getDb();
    if (!database) return null;
    try {
        const id = `pause_${jid}_${weekOf}`;
        database.prepare(`INSERT OR REPLACE INTO pilates_pauses (id, jid, week_of) VALUES (?, ?, ?)`).run(id, jid, weekOf);
        return id;
    } catch (err) {
        logger.error(`pilatesStore: savePause error: ${err.message}`);
        return null;
    }
}

/**
 * Cuenta reservas confirmadas/pendientes de una clienta creadas en el mes en
 * curso — base del calculo en vivo de creditos (sin job de "reseteo" mensual,
 * el corte lo da la fecha misma).
 */
/**
 * Clases del mes de una clienta. 26 dic 2026 (Johan: "revisa si el conteo de 8 clases está bien"): antes se contaba
 * por el día en que se HIZO la reserva (created_at). Así, una clase de enero agendada el 26 de diciembre (lo que hace el
 * aviso del sábado al final de mes) gastaba el cupo de diciembre, y enero arrancaba como si no tuviera ninguna. Ahora
 * cuenta el mes de la CLASE (la fecha de su sesión); si una reserva vieja no tiene sesión, se usa cuándo se hizo.
 * En fácil: la clase cuenta en el mes en que se toma, no en el mes en que se pidió.
 * @param {string} [ym] mes 'YYYY-MM' (por defecto, el mes en curso, hora de Colombia del servidor).
 */
function countBookingsThisMonth(jid, ym) {
    const database = getDb();
    if (!database) return 0;
    const now = new Date();
    const mes = /^\d{4}-\d{2}$/.test(String(ym || '')) ? ym : `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    try {
        const row = database.prepare(`
            SELECT COUNT(*) AS n FROM pilates_bookings b
            LEFT JOIN pilates_sessions s ON s.id = b.session_id
            WHERE b.jid = ? AND b.status IN ('pendiente','confirmada')
            AND COALESCE(substr(s.date_iso, 1, 7), strftime('%Y-%m', b.created_at)) = ?
        `).get(jid, mes);
        return row ? row.n : 0;
    } catch (err) {
        logger.error(`pilatesStore: countBookingsThisMonth error: ${err.message}`);
        return 0;
    }
}

/** Reservas activas de una clienta creadas desde una fecha (para paquetes que no van por mes). */
function countBookingsSince(jid, sinceIso) {
    const database = getDb();
    if (!database) return 0;
    try {
        const row = database.prepare(`
            SELECT COUNT(*) AS n FROM pilates_bookings
            WHERE jid = ? AND status IN ('pendiente','confirmada') AND created_at >= ?
        `).get(jid, sinceIso);
        return row ? row.n : 0;
    } catch (err) {
        logger.error(`pilatesStore: countBookingsSince error: ${err.message}`);
        return 0;
    }
}

/** 15 dic 2026: deja la clienta en modo paquete: ya_tomadas al cargarla y se cuenta desde hoy. */
function setClientPackage(jid, yaTomadas, desdeIso) {
    const database = getDb();
    if (!database) return false;
    try {
        database.prepare(`UPDATE pilates_clients SET ya_tomadas = ?, paquete_desde = ?, updated_at = datetime('now') WHERE jid = ?`)
            .run(Math.max(0, parseInt(yaTomadas, 10) || 0), desdeIso, jid);
        return true;
    } catch (err) {
        logger.error(`pilatesStore: setClientPackage error: ${err.message}`);
        return false;
    }
}

/** Crea o actualiza el cupo mensual de una clienta cargada desde el panel. */
function upsertLocalClient(jid, nombre, telefono, allotment) {
    const database = getDb();
    if (!database) return null;
    try {
        database.prepare(`
            INSERT INTO pilates_clients (jid, nombre, telefono, allotment, updated_at)
            VALUES (?, ?, ?, ?, datetime('now'))
            ON CONFLICT(jid) DO UPDATE SET
                nombre = CASE WHEN excluded.nombre != '' THEN excluded.nombre ELSE pilates_clients.nombre END,
                telefono = excluded.telefono, allotment = excluded.allotment, updated_at = datetime('now')
        `).run(jid, nombre || '', telefono, allotment);
        return jid;
    } catch (err) {
        logger.error(`pilatesStore: upsertLocalClient error: ${err.message}`);
        return null;
    }
}

function getSessionById(id) {
    const database = getDb();
    if (!database) return null;
    try {
        return database.prepare(`SELECT * FROM pilates_sessions WHERE id = ?`).get(id) || null;
    } catch (err) {
        logger.error(`pilatesStore: getSessionById error: ${err.message}`);
        return null;
    }
}

/** Reservas confirmadas/pendientes de una sesion — para mandar el recordatorio de clase. */
function getBookingsForSession(sessionId) {
    const database = getDb();
    if (!database) return [];
    try {
        return database.prepare(
            `SELECT * FROM pilates_bookings WHERE session_id = ? AND status IN ('pendiente','confirmada')`
        ).all(sessionId);
    } catch (err) {
        logger.error(`pilatesStore: getBookingsForSession error: ${err.message}`);
        return [];
    }
}

/**
 * Sesiones con al menos 1 reserva que empiezan entre minMinutesAhead y
 * maxMinutesAhead desde ahora, y que aun no se les mando recordatorio.
 */
function getSessionsNeedingReminder(minMinutesAhead, maxMinutesAhead) {
    const database = getDb();
    if (!database) return [];
    try {
        const rows = database.prepare(`SELECT * FROM pilates_sessions WHERE reminded = 0 AND booked_count > 0`).all();
        const now = Date.now();
        return rows.filter(r => {
            const classTime = new Date(`${r.date_iso}T${r.start_time}:00`).getTime();
            const minutesAhead = (classTime - now) / 60000;
            return minutesAhead >= minMinutesAhead && minutesAhead <= maxMinutesAhead;
        });
    } catch (err) {
        logger.error(`pilatesStore: getSessionsNeedingReminder error: ${err.message}`);
        return [];
    }
}

function markSessionReminded(sessionId) {
    const database = getDb();
    if (!database) return;
    try {
        database.prepare(`UPDATE pilates_sessions SET reminded = 1 WHERE id = ?`).run(sessionId);
    } catch (err) {
        logger.error(`pilatesStore: markSessionReminded error: ${err.message}`);
    }
}

/**
 * Sesiones con al menos 1 reserva para una fecha exacta (ej. mañana) que aun
 * no recibieron el recordatorio del día anterior — para el aviso de 5-7pm.
 */
function getSessionsForDate(dateIso) {
    const database = getDb();
    if (!database) return [];
    try {
        return database.prepare(
            `SELECT * FROM pilates_sessions WHERE date_iso = ? AND booked_count > 0 AND day_before_reminded = 0`
        ).all(dateIso);
    } catch (err) {
        logger.error(`pilatesStore: getSessionsForDate error: ${err.message}`);
        return [];
    }
}

function markSessionDayBeforeReminded(sessionId) {
    const database = getDb();
    if (!database) return;
    try {
        database.prepare(`UPDATE pilates_sessions SET day_before_reminded = 1 WHERE id = ?`).run(sessionId);
    } catch (err) {
        logger.error(`pilatesStore: markSessionDayBeforeReminded error: ${err.message}`);
    }
}

/**
 * Sesiones con al menos 1 reserva entre dos fechas (inclusive), cada una con
 * su lista de reservas activas (nombre/telefono/estado) — para la vista del
 * panel de "cuántas personas hay en cada clase". Ordenado por fecha/hora.
 */
function getSessionsWithBookings(startIso, endIso) {
    const database = getDb();
    if (!database) return [];
    try {
        const sessions = database.prepare(
            `SELECT * FROM pilates_sessions WHERE date_iso >= ? AND date_iso <= ? AND booked_count > 0
             ORDER BY date_iso ASC, start_time ASC`
        ).all(startIso, endIso);
        return sessions.map(s => ({
            ...s,
            bookings: getBookingsForSession(s.id)
        }));
    } catch (err) {
        logger.error(`pilatesStore: getSessionsWithBookings error: ${err.message}`);
        return [];
    }
}

/** Días activos de clase, ordenados por día de semana (lunes primero). */
function getScheduleDays() {
    const database = getDb();
    if (!database) return [];
    try {
        return database.prepare(`SELECT * FROM pilates_schedule_days ORDER BY dow ASC`).all();
    } catch (err) {
        logger.error(`pilatesStore: getScheduleDays error: ${err.message}`);
        return [];
    }
}

/** Agrega un día o edita uno existente (mismo day_key = reemplaza). */
function upsertScheduleDay(dayKey, dayLabel, dow) {
    const database = getDb();
    if (!database) return null;
    try {
        const id = `day_${dayKey}`;
        database.prepare(`
            INSERT INTO pilates_schedule_days (id, day_key, day_label, dow) VALUES (?, ?, ?, ?)
            ON CONFLICT(day_key) DO UPDATE SET day_label = excluded.day_label, dow = excluded.dow
        `).run(id, dayKey, dayLabel, dow);
        return id;
    } catch (err) {
        logger.error(`pilatesStore: upsertScheduleDay error: ${err.message}`);
        return null;
    }
}

function removeScheduleDay(dayKey) {
    const database = getDb();
    if (!database) return;
    try {
        database.prepare(`DELETE FROM pilates_schedule_days WHERE day_key = ?`).run(dayKey);
    } catch (err) {
        logger.error(`pilatesStore: removeScheduleDay error: ${err.message}`);
    }
}

/** Horarios (hora de inicio/fin/cupo) ofrecidos, ordenados por hora. */
function getScheduleSlots() {
    const database = getDb();
    if (!database) return [];
    try {
        return database.prepare(`SELECT * FROM pilates_schedule_slots ORDER BY start_time ASC`).all();
    } catch (err) {
        logger.error(`pilatesStore: getScheduleSlots error: ${err.message}`);
        return [];
    }
}

/** Agrega un horario o edita uno existente (misma start_time = reemplaza). */
function upsertScheduleSlot(startTime, endTime, capacity, dows) {
    const database = getDb();
    if (!database) return null;
    try {
        const id = `slot_${startTime.replace(':', '')}`;
        // dows: undefined = no cambia los días del horario; '' = todos los días de clase; '1,3,5' = solo esos.
        const d = dows === undefined ? null : String(dows).replace(/[^0-6,]/g, '');
        database.prepare(`
            INSERT INTO pilates_schedule_slots (id, start_time, end_time, capacity, dows) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(start_time) DO UPDATE SET end_time = excluded.end_time, capacity = excluded.capacity,
                dows = COALESCE(excluded.dows, pilates_schedule_slots.dows)
        `).run(id, startTime, endTime, capacity, d);
        return id;
    } catch (err) {
        logger.error(`pilatesStore: upsertScheduleSlot error: ${err.message}`);
        return null;
    }
}

/**
 * Reemplaza todo el horario (días y horas) en un solo paso. days: [[day_key, label, dow]]; slots: [[inicio, fin, dows]].
 * Lo usan las pruebas para fijar un horario conocido.
 */
function replaceSchedule(days, slots, capacity = 6) {
    const database = getDb();
    if (!database) return false;
    try {
        database.transaction(() => {
            database.prepare(`DELETE FROM pilates_schedule_days`).run();
            database.prepare(`DELETE FROM pilates_schedule_slots`).run();
            for (const [k, label, dow] of days) database.prepare(`INSERT INTO pilates_schedule_days (id, day_key, day_label, dow) VALUES (?, ?, ?, ?)`).run(`day_${k}`, k, label, dow);
            for (const [start, end, dows] of slots) database.prepare(`INSERT INTO pilates_schedule_slots (id, start_time, end_time, capacity, dows) VALUES (?, ?, ?, ?, ?)`).run(`slot_${start.replace(':', '')}`, start, end, capacity, dows || null);
        })();
        return true;
    } catch (err) {
        logger.error(`pilatesStore: replaceSchedule error: ${err.message}`);
        return false;
    }
}

function removeScheduleSlot(startTime) {
    const database = getDb();
    if (!database) return;
    try {
        database.prepare(`DELETE FROM pilates_schedule_slots WHERE start_time = ?`).run(startTime);
    } catch (err) {
        logger.error(`pilatesStore: removeScheduleSlot error: ${err.message}`);
    }
}

/** Roster local completo (clientas cargadas desde el panel, no el Sheet). */
function getLocalClients() {
    const database = getDb();
    if (!database) return [];
    try {
        return database.prepare(`SELECT * FROM pilates_clients ORDER BY updated_at DESC`).all();
    } catch (err) {
        logger.error(`pilatesStore: getLocalClients error: ${err.message}`);
        return [];
    }
}

/** Marca que la clienta confirmó que asiste (respondió "sí" al aviso de la noche anterior). */
function confirmAttendance(bookingId) {
    const database = getDb();
    if (!database) return false;
    try { return database.prepare(`UPDATE pilates_bookings SET attendance_confirmed = 1 WHERE id = ?`).run(bookingId).changes > 0; } catch (err) { logger.error(`pilatesStore: confirmAttendance error: ${err.message}`); return false; }
}

/** Reservas activas de un día (con la hora de la clase), para el informe y el aviso de la noche anterior. */
function getBookingsForDate(dateIso) {
    const database = getDb();
    if (!database) return [];
    try {
        return database.prepare(`SELECT b.*, s.start_time, s.date_iso FROM pilates_bookings b JOIN pilates_sessions s ON s.id = b.session_id
            WHERE s.date_iso = ? AND b.status IN ('pendiente','confirmada') ORDER BY s.start_time, b.name`).all(dateIso);
    } catch (err) { logger.error(`pilatesStore: getBookingsForDate error: ${err.message}`); return []; }
}

/** Reservas activas de una persona entre dos fechas (YYYY-MM-DD, inclusive), con fecha y hora. */
function getBookingsForJidBetween(jid, fromIso, toIso) {
    const database = getDb();
    if (!database) return [];
    try {
        return database.prepare(`SELECT b.*, s.start_time, s.date_iso FROM pilates_bookings b JOIN pilates_sessions s ON s.id = b.session_id
            WHERE b.jid = ? AND s.date_iso BETWEEN ? AND ? AND b.status IN ('pendiente','confirmada') ORDER BY s.date_iso, s.start_time`).all(jid, fromIso, toIso);
    } catch (err) { logger.error(`pilatesStore: getBookingsForJidBetween error: ${err.message}`); return []; }
}

function recordEvent(type, { jid = null, name = null, detail = null } = {}, at = Date.now()) {
    const database = getDb();
    if (!database) return false;
    try { database.prepare(`INSERT INTO pilates_events (at, type, jid, name, detail) VALUES (?, ?, ?, ?, ?)`).run(at, type, jid, name, detail ? String(detail).slice(0, 300) : null); return true; } catch (err) { logger.error(`pilatesStore: recordEvent error: ${err.message}`); return false; }
}

/**
 * Reservas creadas entre dos momentos (ms), para el reporte semanal de Bri (20 dic 2026). created_at se guarda en UTC
 * ("YYYY-MM-DD HH:MM:SS", datetime('now') de SQLite), así que se compara en UTC.
 */
function getBookingsCreatedBetween(fromMs, toMs) {
    const database = getDb();
    if (!database) return [];
    const utc = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
    try {
        return database.prepare(`SELECT * FROM pilates_bookings WHERE created_at >= ? AND created_at < ?`).all(utc(fromMs), utc(toMs));
    } catch (err) { logger.error(`pilatesStore: getBookingsCreatedBetween error: ${err.message}`); return []; }
}

/** ¿Ya hay un evento de ese tipo para ese chat desde `sinceMs`? (para contar cada conversación una vez al día) */
function hasEventSince(type, jid, sinceMs) {
    const database = getDb();
    if (!database) return false;
    try { return !!database.prepare(`SELECT 1 FROM pilates_events WHERE type = ? AND jid = ? AND at >= ? LIMIT 1`).get(type, jid, sinceMs); } catch (_) { return false; }
}

function getEventsSince(ts) {
    const database = getDb();
    if (!database) return [];
    try { return database.prepare(`SELECT * FROM pilates_events WHERE at >= ? ORDER BY at`).all(ts); } catch (err) { return []; }
}

/**
 * Cortesías con horario abierto (Bri, 3 dic 2026: "6, 7, 8, 9 o 10; yo después las muevo"): si la clase ya está llena,
 * le abre un cupo más para que la cortesía quede guardada igual.
 */
function ensureRoom(day, dateISO, startTime, endTime) {
    const session = findOrCreateSession(day, dateISO, startTime, endTime);
    if (!session) return null;
    if (session.booked_count < session.capacity) return session;
    try {
        getDb().prepare(`UPDATE pilates_sessions SET capacity = ?, status = 'activa' WHERE id = ?`).run(session.booked_count + 1, session.id);
        return getDb().prepare(`SELECT * FROM pilates_sessions WHERE id = ?`).get(session.id);
    } catch (err) { logger.error(`pilatesStore: ensureRoom error: ${err.message}`); return session; }
}

/** Sesiones con reservas que empiezan entre min y max minutos desde ahora y que aún no recibieron el enlace de Meet. */
function getSessionsNeedingLink(minMinutesAhead, maxMinutesAhead, now = Date.now()) {
    const database = getDb();
    if (!database) return [];
    try {
        return database.prepare(`SELECT * FROM pilates_sessions WHERE link_sent = 0 AND booked_count > 0`).all().filter((r) => {
            const minutesAhead = (new Date(`${r.date_iso}T${r.start_time}:00`).getTime() - now) / 60000;
            return minutesAhead >= minMinutesAhead && minutesAhead <= maxMinutesAhead;
        });
    } catch (err) {
        logger.error(`pilatesStore: getSessionsNeedingLink error: ${err.message}`);
        return [];
    }
}

function markSessionLinkSent(sessionId) {
    const database = getDb();
    if (!database) return;
    try {
        database.prepare(`UPDATE pilates_sessions SET link_sent = 1 WHERE id = ?`).run(sessionId);
    } catch (err) {
        logger.error(`pilatesStore: markSessionLinkSent error: ${err.message}`);
    }
}

/** Sesiones desde una fecha con reservas y sin evento en el Calendar (para ponerlas al día). */
function getSessionsWithoutCalendarEvent(fromIso) {
    const database = getDb();
    if (!database) return [];
    try {
        return database.prepare(`SELECT * FROM pilates_sessions WHERE date_iso >= ? AND booked_count > 0 AND (calendar_event_id IS NULL OR calendar_event_id = '') ORDER BY date_iso, start_time`).all(fromIso);
    } catch (err) {
        logger.error(`pilatesStore: getSessionsWithoutCalendarEvent error: ${err.message}`);
        return [];
    }
}

module.exports = {
    countBookingsSince, setClientPackage,
    ensureRoom,
    confirmAttendance, getBookingsForDate, getBookingsForJidBetween, recordEvent, getEventsSince,
    getBookingsCreatedBetween, hasEventSince,
    saveBooking, markCalendarSynced, getBookingsByJid, getAllBookings, hasUsedCortesia,
    findOrCreateSession, setSessionCalendarEvent, incrementSessionCount, decrementSessionCount,
    getSessionAvailability, getActiveBookingByJid, getBookingById, rescheduleBooking,
    cancelBooking, markBookingConfirmed, savePause, countBookingsThisMonth,
    upsertLocalClient, getLocalClients,
    getBookingsForSession, getSessionsNeedingReminder, markSessionReminded, getSessionById,
    getSessionsWithBookings, getSessionsForDate, markSessionDayBeforeReminded,
    getSessionsNeedingLink, markSessionLinkSent, getSessionsWithoutCalendarEvent,
    getScheduleDays, upsertScheduleDay, removeScheduleDay,
    getScheduleSlots, upsertScheduleSlot, removeScheduleSlot, replaceSchedule, SCHEDULE_UPDATES
};
