// =====================================================================
//  DIAGNÓSTICO DE CORREOS (solo lectura)
//  ---------------------------------------------------------------
//  Lo corre la receta de GitHub en modo "revisar" con archivos =
//  "diagnostico-correos". Se ejecuta DENTRO del servidor, desde
//  ~/kos-barber/src (llega por ssh, no se guarda allá). No cambia nada:
//   1. Lee el correo de cada barbero (base abierta en solo lectura).
//   2. Le pregunta a Resend qué pasó con los últimos correos enviados a
//      cada barbero (entregado, rebotado, bloqueado...) y si el dominio
//      remitente sigue verificado. Usa la clave de config.js sin mostrarla.
//   3. Busca en los registros del sistema los errores de esos correos.
//  Los correos de los clientes NO se muestran.
// =====================================================================
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const sqlite3 = require('sqlite3');

let CONFIG = {};
try { CONFIG = require(path.resolve('config.js')); } catch (e) { console.log('- No se pudo leer config.js:', e.message); }

const INVISIBLES = /[\u00a0\u200b-\u200f\u2028\u2029\u2060\ufeff]/g;
const limpio = (c) => String(c || '').replace(INVISIBLES, '').trim().toLowerCase();

function resend(ruta) {
    return new Promise((ok) => {
        if (!CONFIG.RESEND_API_KEY) return ok({ error: 'sin clave de Resend en config.js' });
        const req = https.request({ host: 'api.resend.com', path: ruta, method: 'GET', timeout: 20000,
            headers: { Authorization: 'Bearer ' + CONFIG.RESEND_API_KEY, 'User-Agent': 'kos-diagnostico' } }, (res) => {
            let d = '';
            res.on('data', (x) => d += x);
            res.on('end', () => { try { ok({ status: res.statusCode, ...JSON.parse(d) }); } catch (e) { ok({ status: res.statusCode, error: d.slice(0, 200) }); } });
        });
        req.on('error', (e) => ok({ error: e.message }));
        req.on('timeout', () => { req.destroy(); ok({ error: 'Resend no respondió' }); });
        req.end();
    });
}

(async () => {
    const db = new sqlite3.Database(path.resolve('barberia.sqlite'), sqlite3.OPEN_READONLY);
    const barberos = await new Promise((ok) => db.all(`SELECT id, name, email, IFNULL(status, 'activo') as status FROM barbers ORDER BY id`, [], (e, f) => ok(f || [])));
    db.close();

    console.log('#### Correo de cada barbero');
    for (const b of barberos) {
        const crudo = String(b.email || '');
        const raros = crudo.match(INVISIBLES);
        console.log(`- ${b.name}${b.status === 'inactivo' ? ' (inactivo)' : ''}: "${crudo}"` +
            (raros ? ' — TIENE CARACTERES INVISIBLES' : '') + (crudo && crudo !== crudo.trim() ? ' — tiene espacios' : '') +
            (crudo && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(limpio(crudo)) ? ' — NO TIENE FORMA DE CORREO' : ''));
    }

    console.log('');
    console.log('#### Dominio remitente en Resend');
    console.log(`- Remitente configurado: ${CONFIG.CORREO_REMITENTE || '(sin remitente)'}`);
    const dominios = await resend('/domains');
    if (dominios.data) dominios.data.forEach(d => console.log(`- ${d.name}: ${d.status}`));
    else console.log(`- No se pudo consultar (${dominios.status || ''} ${dominios.message || dominios.error || dominios.name || ''})`);

    console.log('');
    console.log('#### Últimos correos a los barberos, según Resend');
    const correosBarberos = new Map(barberos.filter(b => limpio(b.email)).map(b => [limpio(b.email), b.name]));
    const enviados = [];
    let despues = '';
    for (let pagina = 0; pagina < 5; pagina++) {
        const r = await resend('/emails?limit=100' + (despues ? '&after=' + encodeURIComponent(despues) : ''));
        if (!r.data) { console.log(`- No se pudo consultar la lista de correos (${r.status || ''} ${r.message || r.error || r.name || ''})`); break; }
        enviados.push(...r.data);
        if (!r.has_more || !r.data.length) break;
        despues = r.data[r.data.length - 1].id;
    }
    if (enviados.length) {
        const conteo = {};
        enviados.forEach(e => { conteo[e.last_event] = (conteo[e.last_event] || 0) + 1; });
        console.log(`- Revisados los últimos ${enviados.length} correos del sistema: ` + Object.entries(conteo).map(([k, v]) => `${k} ${v}`).join(', '));
        for (const [correo, nombre] of correosBarberos) {
            const suyos = enviados.filter(e => (e.to || []).some(t => limpio(t) === correo)).slice(0, 12);
            console.log(`- **${nombre}** (${correo}): ${suyos.length ? '' : 'ningún correo en esta lista'}`);
            suyos.forEach(e => console.log(`    ${String(e.created_at).slice(0, 16)}  ${e.last_event}  "${String(e.subject).slice(0, 60)}"`));
        }
        // El detalle del último rebote de cada barbero (Resend lo explica ahí)
        for (const [correo, nombre] of correosBarberos) {
            const malo = enviados.find(e => (e.to || []).some(t => limpio(t) === correo) && ['bounced', 'suppressed', 'failed', 'complained'].includes(e.last_event));
            if (!malo) continue;
            const det = await resend('/emails/' + malo.id);
            const extra = Object.keys(det).filter(k => /bounce|reason|error|event/i.test(k)).map(k => `${k}: ${JSON.stringify(det[k])}`).join(' | ');
            console.log(`- Detalle del último problema de ${nombre}: ${det.last_event || ''} ${extra}`);
        }
    }

    console.log('');
    console.log('#### Errores de envío en los registros del sistema (solo correos de barberos)');
    const carpeta = path.join(os.homedir(), '.pm2', 'logs');
    let hallados = 0;
    for (const archivo of ['kos-barber-out.log', 'kos-barber-error.log']) {
        let texto = '';
        try { texto = fs.readFileSync(path.join(carpeta, archivo), 'utf8'); } catch (e) { continue; }
        const lineas = texto.split('\n').slice(-20000);
        for (const l of lineas) {
            const bajo = l.toLowerCase();
            for (const [correo, nombre] of correosBarberos) {
                if (bajo.includes(correo) && /no se pudo|error|rechaz/i.test(l)) { console.log(`- ${archivo}: ${l.trim().slice(0, 220)}`); hallados++; }
            }
        }
    }
    if (!hallados) console.log('- Ninguno: el sistema le entregó todos los correos de barberos a Resend sin error.');
})();
