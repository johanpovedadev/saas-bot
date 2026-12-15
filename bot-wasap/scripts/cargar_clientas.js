'use strict';
/**
 * Carga o actualiza clientas en el roster local de un negocio de clases (Bri Pilates), sin tocar nada más.
 * 15 dic 2026. Uso (dentro del contenedor del bot):  node scripts/cargar_clientas.js /ruta/clientas.json
 *
 * clientas.json (NO va al repo: son datos de clientas):
 *   [ { "jid": "123...@lid" | "57300...@c.us", "nombre": "Andrea", "telefono": "573001112222", "clases": 12, "ya_tomadas": 11 }, ... ]
 * Con "ya_tomadas" la clienta queda en modo PAQUETE: le quedan clases - ya_tomadas, y desde hoy se suman las del bot.
 * jid puede ser el código interno de WhatsApp (@lid) o el número (@c.us); teléfono es opcional si hay jid.
 */
const fs = require('fs');
const roster = require('../services/pilatesRoster');

function cargar(lista) {
    const out = [];
    for (const c of lista) {
        const jid = c.jid || roster.phoneToJid(c.telefono);
        const r = roster.setLocalClientByJid(jid, c.nombre || '', c.telefono || '', c.clases, c.ya_tomadas);
        out.push({ nombre: c.nombre, jid: jid ? `…${String(jid).replace(/\D/g, '').slice(-4)}` : null, ok: r.ok, error: r.error });
    }
    return out;
}

if (require.main === module) {
    const file = process.argv[2];
    if (!file) { console.error('Uso: node scripts/cargar_clientas.js clientas.json'); process.exit(2); }
    const res = cargar(JSON.parse(fs.readFileSync(file, 'utf8')));
    for (const r of res) console.log(`${r.ok ? '✅' : '❌'} ${r.nombre} ${r.jid || ''} ${r.error || ''}`);
    process.exit(res.every(r => r.ok) ? 0 : 1);
}

module.exports = { cargar };
