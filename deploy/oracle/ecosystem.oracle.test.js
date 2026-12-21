const test=require('node:test');const assert=require('node:assert/strict');
const c=require('./ecosystem.oracle.config.js');
test('se mudan solo las apps elegidas',()=>{assert.equal(c.apps.length,10);assert.ok(!c.apps.some(a=>/mascotas|pescaderia|dev|tunel|publico|importar/.test(a.name)))});
test('rutas y python de Linux',()=>{for(const a of c.apps){assert.ok(!a.cwd.includes('\\'));assert.ok(a.env.TZ==='America/Bogota')}
 const dj=c.apps.find(a=>a.name==='django-heladeria');assert.match(dj.interpreter,/\.venv\/bin\/python$/);
 assert.ok(c.apps.filter(a=>a.name.startsWith('bot-')).every(a=>a.env.CHROME_PATH));
 assert.ok(c.apps.filter(a=>a.name.startsWith('agentvents')).every(a=>a.cwd.endsWith('agentvents')&&!a.env.CHROME_PATH));
 assert.equal(c.apps.find(a=>a.name==='agentvents-seguimientos').cron_restart,'45 7 * * 1-6')});
test('ruta desconocida avisa',()=>assert.throws(()=>c.linuxCwd('D:\\otra'),/No sé dónde/));
test('el cartero vive solo en Oracle, en 8105, y no insiste si falla con 78',()=>{const k=c.apps.find(a=>a.name==='cartero');
 assert.ok(k);assert.equal(k.env.CARTERO_PORT,'8105');assert.deepEqual(k.stop_exit_codes,[78]);assert.ok(k.max_restarts<=10);
 assert.ok(k.cwd.endsWith('bot-wasap')&&!k.cwd.includes('\\'));
 assert.ok(!require('../../ecosystem.config.js').apps.some(a=>a.name==='cartero'),'no arranca en el PC')});
