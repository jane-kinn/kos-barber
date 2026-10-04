// =====================================================================
//  REVISAR USUARIOS  —  diagnóstico, NO modifica nada
//  ---------------------------------------------------------------
//  Muestra las cuentas que existen y detecta los problemas típicos:
//  nombres con espacios de más, cuentas sin contraseña cifrada,
//  barberos sin cuenta y nombres repetidos.
//
//  Se ejecuta así, dentro del servidor:
//      cd ~/kos-barber/src && node revisar-usuarios.js
//
//  NUNCA muestra contraseñas: solo dice si están bien guardadas.
// =====================================================================

const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const ruta = path.join(__dirname, 'barberia.sqlite');
const db = new sqlite3.Database(ruta, sqlite3.OPEN_READONLY, (err) => {
    if (err) {
        console.error('\n❌ No se pudo abrir la base de datos en:', ruta);
        console.error('   Ejecuta este archivo desde la carpeta src.\n');
        process.exit(1);
    }
});

const marca = (t) => '"' + t + '"';   // las comillas dejan ver los espacios

db.all(`SELECT u.id, u.username, u.role, u.barber_id, u.password, b.name as barbero, b.status
        FROM users u LEFT JOIN barbers b ON b.id = u.barber_id
        ORDER BY CASE u.role WHEN 'superadmin' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.id`,
    [], (err, filas) => {
        if (err) { console.error('Error leyendo la base:', err.message); process.exit(1); }

        console.log('\n=====================================================');
        console.log('  CUENTAS QUE EXISTEN EN EL SISTEMA');
        console.log('=====================================================\n');

        const problemas = [];
        const vistos = new Map();

        (filas || []).forEach(u => {
            const nombre = u.username === null || u.username === undefined ? '' : String(u.username);
            const cifrada = String(u.password || '').startsWith('scrypt$');
            const espacios = nombre !== nombre.trim();
            const vacio = nombre.trim() === '';

            console.log(`  [${u.role}]  usuario: ${marca(nombre)}`
                + (u.barbero ? `   (barbero: ${u.barbero}${u.status === 'inactivo' ? ' - ARCHIVADO' : ''})` : '')
                + `\n           contraseña ${cifrada ? 'bien guardada' : '⚠️  SIN CIFRAR'}`
                + (espacios ? '   ⚠️  TIENE ESPACIOS DE MÁS' : '')
                + (vacio ? '   ⚠️  NOMBRE DE USUARIO VACÍO' : '') + '\n');

            if (espacios) problemas.push(`El usuario ${marca(nombre)} (${u.role}) tiene espacios de más: al escribirlo sin espacios no entra.`);
            if (vacio) problemas.push(`Hay una cuenta (${u.role}${u.barbero ? ', barbero ' + u.barbero : ''}) sin nombre de usuario: no puede entrar hasta que se lo pongas.`);
            if (!cifrada) problemas.push(`La contraseña de ${marca(nombre)} está sin cifrar (se arregla sola al reiniciar el servidor).`);

            const clave = nombre.trim().toLowerCase();
            if (clave && vistos.has(clave)) {
                problemas.push(`Hay DOS cuentas que se llaman igual salvo por mayúsculas: ${marca(vistos.get(clave))} y ${marca(nombre)}.`);
            } else if (clave) vistos.set(clave, nombre);
        });

        db.all(`SELECT b.id, b.name FROM barbers b
                WHERE IFNULL(b.status,'activo') != 'inactivo'
                  AND NOT EXISTS (SELECT 1 FROM users u WHERE u.barber_id = b.id)`,
            [], (e2, sinCuenta) => {
                (sinCuenta || []).forEach(b => {
                    problemas.push(`El profesional "${b.name}" (id ${b.id}) NO tiene cuenta para entrar al panel. Edita su ficha y ponle usuario y contraseña.`);
                });

                console.log('=====================================================');
                if (!problemas.length) {
                    console.log('  ✅ No se detectaron problemas en las cuentas.');
                    console.log('     Si aun así no puedes entrar, fíjate en que el');
                    console.log('     usuario se escriba EXACTAMENTE como aparece arriba.');
                } else {
                    console.log(`  ⚠️  ${problemas.length} problema(s) encontrados:\n`);
                    problemas.forEach((p, i) => console.log(`   ${i + 1}. ${p}`));
                }
                console.log('=====================================================\n');
                db.close();
            });
    });
