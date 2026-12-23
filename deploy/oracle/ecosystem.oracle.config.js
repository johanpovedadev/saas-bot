/**
 * PM2 en el servidor gratis de Oracle (Ubuntu ARM). Johan, 15-17 nov 2026: pasar a la nube lo que
 * corre en el PC para no depender de dejarlo prendido.
 *
 * No duplica la configuración: toma las apps del ecosystem.config.js del PC (la fuente de verdad)
 * y solo cambia lo que es distinto en Linux: carpetas, Python del entorno virtual y el Chromium
 * del sistema (el Chrome que trae puppeteer no existe para ARM).
 *
 * Uso en el servidor:  pm2 start deploy/oracle/ecosystem.oracle.config.js
 */
const path = require('path');
const windows = require('../../ecosystem.config.js');

const HOME = process.env.HOME || '/home/ubuntu';
const SAAS = path.join(HOME, 'saas-bot');
const AGENTVENTS = path.join(HOME, 'agentvents');

// Lo que se muda. Lo demás se queda en el PC o está apagado a propósito:
// mascotas (apagado desde el 7 nov), pescadería (caída), bot-dev, el túnel y la copia pública del CRM
// (ya no hacen falta con Lion Platform en la nube) y el importador de chats (lee archivos que deja
// la tarea nocturna en el PC).
const MUDAR = new Set([
  'django-heladeria', 'bot-heladeria',
  'bot-finance', 'bot-finance-telegram',
  'bot-pilates', 'bot-pilates-clientas',
  'agentvents-seguimientos', 'agentvents-ventas', 'agentvents-marketing'
]);

function linuxCwd(winCwd) {
  const w = String(winCwd || '');
  if (/\\AGentVents$/i.test(w)) return AGENTVENTS;
  const resto = w.split(/\\Documents\\empanadas/i)[1];
  if (resto === undefined) throw new Error(`No sé dónde queda en Linux: ${w}`);
  return path.join(SAAS, ...resto.split('\\').filter(Boolean));
}

function adaptar(app) {
  const out = { ...app, cwd: linuxCwd(app.cwd), env: { ...(app.env || {}), TZ: 'America/Bogota' } };
  if (app.interpreter === 'python') out.interpreter = path.join(SAAS, '.venv', 'bin', 'python');
  if (/^bot-/.test(app.name)) out.env.CHROME_PATH = process.env.CHROME_PATH || '/snap/bin/chromium';
  return out;
}

// Lo que vive SOLO en Oracle (no está en el ecosystem del PC).
// El cartero de avisos (21 dic 2026, bot-wasap/cartero.js): el único que le escribe a Johan por Telegram. Escucha en
// 127.0.0.1:8105 (config/ports.json). Sin llave de Telegram o con el puerto ocupado sale con 78 y PM2 no insiste.
// Se prende a mano: pm2 start ~/saas-bot/deploy/oracle/ecosystem.oracle.config.js --only cartero && pm2 save
const SOLO_ORACLE = [
  {
    name: 'cartero',
    cwd: path.join(SAAS, 'bot-wasap'),
    script: 'cartero.js',
    interpreter: 'node',
    watch: false,
    autorestart: true,
    max_restarts: 10,
    min_uptime: '20s',
    restart_delay: 5000,
    stop_exit_codes: [78],
    env: { NODE_ENV: 'production', TZ: 'America/Bogota', CARTERO_PORT: '8105' }
  }
];

const apps = [...windows.apps.filter((a) => MUDAR.has(a.name)).map(adaptar), ...SOLO_ORACLE];

module.exports = { apps, MUDAR, SOLO_ORACLE, linuxCwd, adaptar };
