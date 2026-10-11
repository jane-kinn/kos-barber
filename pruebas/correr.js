// =====================================================================
//  CORRER LAS PRUEBAS
//  ---------------------------------------------------------------
//  Levanta el servidor DE VERDAD (src/server.js) y le hace cientos de
//  peticiones, igual que lo haría el panel o la página de reservas.
//
//  Cada prueba corre en una carpeta temporal, con una base de datos nueva
//  y una configuración de prueba. NUNCA toca src/barberia.sqlite ni
//  src/config.js, así que se puede correr sin miedo en cualquier equipo.
//  Los correos tampoco salen: se atrapan y se revisan (shim-correos.js).
//
//      npm install                       (solo la primera vez)
//      node pruebas/correr.js            (todas)
//      node pruebas/correr.js correos    (solo una)
// =====================================================================

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const RAIZ = path.join(__dirname, '..');

// Cada prueba usa su puerto (está escrito dentro de cada archivo).
// "antes" = otra prueba que tiene que correr primero para crear datos.
const PRUEBAS = [
    { nombre: 'pruebas', puerto: 4071, que: 'Ingreso, permisos, dinero, reservas, membresía, arriendo' },
    { nombre: 'horas',   puerto: 4071, que: 'Bloquear y liberar horas', antes: 'pruebas' },
    { nombre: 'nuevas',  puerto: 4072, que: 'Servicios por barbero, catálogo, bloqueos fijos' },
    { nombre: 'cuenta',  puerto: 4073, que: 'Cuenta corriente: borrar y devolver semanas' },
    { nombre: 'dias',    puerto: 4074, que: 'Arriendo: día y monto propio por barbero' },
    { nombre: 'correos', puerto: 4075, que: 'Correos al agendar y al reagendar' },
    { nombre: 'extra',   puerto: 4076, que: 'Monto extra en la silla y comisión' },
    { nombre: 'fidelizacion', puerto: 4077, que: 'Tarjeta de fidelización (prueba piloto)' },
    { nombre: 'seguridad', puerto: 4078, que: 'Código al correo, lista negra estricta, bloqueo desde la cita' },
];

const esperar = (ms) => new Promise(r => setTimeout(r, ms));

// Espera a que el servidor conteste, hasta 25 segundos
async function servidorListo(puerto) {
    for (let i = 0; i < 100; i++) {
        const ok = await new Promise(res => {
            const req = http.get({ host: '127.0.0.1', port: puerto, path: '/api/public/catalogo', timeout: 800 },
                r => { r.resume(); res(r.statusCode > 0); });
            req.on('error', () => res(false));
            req.on('timeout', () => { req.destroy(); res(false); });
        });
        if (ok) return true;
        await esperar(250);
    }
    return false;
}

// Arma una copia descartable del sistema, con su propia configuración de prueba
function prepararCopia(puerto) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kos-prueba-'));
    fs.mkdirSync(path.join(dir, 'src'));
    fs.copyFileSync(path.join(RAIZ, 'src', 'server.js'), path.join(dir, 'src', 'server.js'));
    // La tarjeta de fidelización vive en su propio archivo (si se borra, las pruebas siguen)
    if (fs.existsSync(path.join(RAIZ, 'src', 'fidelizacion.js'))) {
        fs.copyFileSync(path.join(RAIZ, 'src', 'fidelizacion.js'), path.join(dir, 'src', 'fidelizacion.js'));
    }
    fs.cpSync(path.join(RAIZ, 'public'), path.join(dir, 'public'), { recursive: true });

    const base = require(path.join(RAIZ, 'src', 'config.example.js'));
    const config = {
        ...base,
        PORT: puerto,
        URL_PUBLICA: `http://127.0.0.1:${puerto}`,
        RESEND_API_KEY: 're_prueba_local',          // activa los correos (se atrapan, no salen)
        SUPERADMIN_PASSWORD: 'clave-de-prueba-123',
    };
    const archivo = path.join(dir, 'src', 'config.js');
    fs.writeFileSync(archivo, 'module.exports = ' + JSON.stringify(config, null, 2) + ';\n');
    return { dir, config: archivo };
}

function correrArchivo(nombre, envExtra, mostrar) {
    return new Promise(res => {
        const p = spawn(process.execPath, [path.join(__dirname, nombre + '.js')], {
            cwd: RAIZ, env: { ...process.env, ...envExtra }
        });
        let salida = '';
        p.stdout.on('data', d => { salida += d; if (mostrar) process.stdout.write(d); });
        p.stderr.on('data', d => { salida += d; if (mostrar) process.stdout.write(d); });
        p.on('close', codigo => res({ codigo, salida }));
    });
}

async function correrUna(prueba, detalle) {
    const copia = prepararCopia(prueba.puerto);
    const env = {
        ...process.env,
        PORT: String(prueba.puerto),
        NODE_PATH: path.join(RAIZ, 'node_modules'),
    };
    // KOS_PRECARGA permite cargar un módulo extra antes del servidor (solo para
    // equipos donde la librería de la base de datos no compila). Casi nunca hace falta.
    const precarga = process.env.KOS_PRECARGA ? ['--require', process.env.KOS_PRECARGA] : [];
    const servidor = spawn(process.execPath,
        [...precarga, '--require', path.join(__dirname, 'shim-correos.js'), path.join(copia.dir, 'src', 'server.js')],
        { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let registro = '';
    servidor.stdout.on('data', d => { registro += d; });
    servidor.stderr.on('data', d => { registro += d; });

    let resultado;
    try {
        if (!(await servidorListo(prueba.puerto))) {
            resultado = { codigo: 1, salida: 'El servidor no arrancó:\n' + registro.slice(-1500) };
        } else {
            const envPrueba = { KOS_CONFIG: copia.config };
            if (prueba.antes) await correrArchivo(prueba.antes, envPrueba, false);
            resultado = await correrArchivo(prueba.nombre, envPrueba, detalle);
        }
    } finally {
        servidor.kill();
        await esperar(700);   // que suelte el puerto antes de la siguiente
        try { fs.rmSync(copia.dir, { recursive: true, force: true }); } catch (e) { }
    }

    const bien = resultado.codigo === 0;
    const cuenta = (resultado.salida.match(/\((\d+) bien, (\d+) mal\)|RESULTADO: (\d+) bien, (\d+) mal/) || []);
    const numeros = cuenta[1] ? `${cuenta[1]} bien, ${cuenta[2]} mal` : (cuenta[3] ? `${cuenta[3]} bien, ${cuenta[4]} mal` : '');
    return { bien, numeros, salida: resultado.salida };
}

(async () => {
    if (!fs.existsSync(path.join(RAIZ, 'node_modules'))) {
        console.log('Falta instalar las librerías. Corre primero:  npm install');
        process.exit(1);
    }
    const pedida = process.argv[2];
    const lista = pedida ? PRUEBAS.filter(p => p.nombre === pedida) : PRUEBAS;
    if (!lista.length) {
        console.log('No existe esa prueba. Las que hay: ' + PRUEBAS.map(p => p.nombre).join(', '));
        process.exit(1);
    }

    console.log('\nPruebas del sistema K-OS (servidor real, base de datos descartable)\n');
    let fallas = 0;
    for (const p of lista) {
        const r = await correrUna(p, !!pedida);
        if (!r.bien) fallas++;
        if (!pedida) {
            console.log(`  ${r.bien ? 'OK   ' : 'FALLA'}  ${p.nombre.padEnd(8)} ${(r.numeros || '').padEnd(16)} ${p.que}`);
            if (!r.bien) {
                const lineas = r.salida.split('\n').filter(l => /FALLA|Error|rror:/.test(l)).slice(0, 8);
                lineas.forEach(l => console.log('           ' + l.trim()));
            }
        }
    }
    console.log(`\n  ${fallas === 0 ? 'TODO CORRECTO' : fallas + ' prueba(s) con fallas'}\n`);
    process.exit(fallas ? 1 : 0);
})();
