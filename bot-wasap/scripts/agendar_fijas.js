'use strict';
/**
 * Agenda las clases FIJAS de una clienta (mismos días y hora cada semana) entre dos fechas, por el mismo camino que usa
 * el bot (cupo de la clase, Google Calendar de la dueña con su Meet, lista de quién viene). 17 dic 2026.
 *
 * Uso (dentro del contenedor):  node scripts/agendar_fijas.js /ruta/fijas.json
 * fijas.json (NO va al repo: son datos de clientas):
 *   { "desde": "2026-12-18", "hasta": "2026-12-31", "saltar": ["2026-12-25"],
 *     "clientas": [ { "nombre": "Lijia", "dias": ["lunes","miercoles","viernes"], "hora": "07:00" }, ... ] }
 * La clienta se busca en el roster por nombre (debe estar cargada). No duplica: si ya tiene clase ese día, la salta.
 * Si la hora no está en el horario del negocio, igual crea la clase (1 h) para esa clienta.
 */
const fs = require('fs');

const DOW = { domingo: 0, lunes: 1, martes: 2, miercoles: 3, jueves: 4, viernes: 5, sabado: 6 };
const norm = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

function fechasEntre(desde, hasta, dias, saltar = []) {
    const want = new Set(dias.map((d) => DOW[norm(d)]).filter((n) => n !== undefined));
    const out = [];
    for (let d = new Date(`${desde}T12:00:00Z`); d <= new Date(`${hasta}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
        const iso = d.toISOString().slice(0, 10);
        if (want.has(d.getUTCDay()) && !saltar.includes(iso)) out.push({ iso, dayKey: Object.keys(DOW).find((k) => DOW[k] === d.getUTCDay()) });
    }
    return out;
}

function slotPara(flow, hora) {
    const known = flow.SLOTS.find((s) => s.start === hora);
    if (known) return known;
    const [h, m] = hora.split(':').map(Number);
    const end = `${String((h + 1) % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    return { start: hora, end, label: `${(h % 12) || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`, capacity: 6 };
}

async function agendar(plan, { flow, store, roster }) {
    const rows = await roster.getRosterRows();
    const out = [];
    for (const c of plan.clientas) {
        // c.row: la fila ya elegida (asistente de Bri, 20 dic 2026), para no volver a buscar por nombre y equivocarse
        // de clienta cuando dos se llaman parecido.
        const row = c.row || rows.find((r) => norm(r.nombre).startsWith(norm(c.nombre)));
        if (!row) { out.push({ nombre: c.nombre, error: 'no está en el roster' }); continue; }
        const jid = row.telefono ? roster.phoneToJid(row.telefono) : roster.rowJid(row);
        const jids = [...new Set([jid, roster.rowJid(row)].filter(Boolean))];
        const slot = slotPara(flow, c.hora);
        for (const f of fechasEntre(plan.desde, plan.hasta, c.dias, plan.saltar || [])) {
            const ya = jids.some((j) => store.getBookingsForJidBetween(j, f.iso, f.iso).length);
            if (ya) { out.push({ nombre: c.nombre, fecha: f.iso, hora: c.hora, estado: 'ya tenía clase ese día' }); continue; }
            const r = await flow.commitBooking(jid, String(row.nombre).trim(), row.telefono || '', f.dayKey, f.iso, slot, false);
            out.push({ nombre: c.nombre, fecha: f.iso, hora: c.hora, estado: r && r.ok ? 'agendada' : `no se pudo (${(r && r.reason) || 'error'})` });
        }
    }
    return out;
}

if (require.main === module) {
    (async () => {
        const file = process.argv[2];
        if (!file) { console.error('Uso: node scripts/agendar_fijas.js fijas.json'); process.exit(2); }
        try { require('../config/env.loader'); } catch (_) { /* en pruebas no hace falta */ }
        const flow = require('../handlers/flows/pilates_clientas.flow')._internal;
        const res = await agendar(JSON.parse(fs.readFileSync(file, 'utf8')), {
            flow, store: require('../services/pilatesStore'), roster: require('../services/pilatesRoster')
        });
        for (const r of res) console.log(`${r.estado === 'agendada' ? '✅' : 'ℹ️ '} ${r.nombre} ${r.fecha || ''} ${r.hora || ''} ${r.estado || r.error}`);
        process.exit(0);
    })().catch((e) => { console.error(e.message); process.exit(1); });
}

module.exports = { agendar, fechasEntre, slotPara };
