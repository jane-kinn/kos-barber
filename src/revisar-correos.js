// =====================================================================
//  REVISAR CORREOS  —  diagnóstico, NO modifica nada
//  ---------------------------------------------------------------
//  Muestra el correo guardado de cada barbero (al que le llegan los
//  avisos de reservas) y detecta lo que hace que un correo no llegue:
//  caracteres invisibles pegados desde WhatsApp, espacios, "mailto:",
//  el nombre delante, o una dirección mal escrita.
//
//  Se ejecuta así, dentro del servidor:
//      cd ~/kos-barber/src && node revisar-correos.js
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

// Escrito con códigos, nunca con el carácter real pegado
const INVISIBLES = /[\u00a0\u200b-\u200f\u2028\u2029\u2060\ufeff]/g;
const codigo = (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0');

db.all(`SELECT id, name, email, status FROM barbers ORDER BY id`, [], (err, filas) => {
    if (err) { console.error('Error leyendo la base:', err.message); process.exit(1); }

    console.log('\n=====================================================');
    console.log('  CORREOS DE LOS BARBEROS (avisos de reservas)');
    console.log('=====================================================\n');

    let conProblemas = 0;
    for (const b of filas) {
        const correo = b.email === null || b.email === undefined ? '' : String(b.email);
        const problemas = [];

        if (!correo.trim()) {
            problemas.push('no tiene correo: no recibe avisos');
        } else {
            const invisibles = correo.match(INVISIBLES);
            if (invisibles) problemas.push('tiene caracteres invisibles (' + [...new Set(invisibles.map(codigo))].join(', ') + ')');
            if (/\s/.test(correo.replace(INVISIBLES, ''))) problemas.push('tiene espacios');
            if (/^mailto:/i.test(correo.trim())) problemas.push('empieza con "mailto:"');
            if (/[<>]/.test(correo)) problemas.push('trae el nombre o signos < >');
            const limpio = correo.replace(INVISIBLES, '').trim();
            if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(limpio)) problemas.push('no tiene forma de correo válido');
        }

        const estado = b.status === 'inactivo' ? '  (inactivo)' : '';
        console.log(`  ${b.name}${estado}`);
        console.log(`     correo: ${marca(correo)}  (${correo.length} letras)`);
        if (problemas.length) {
            conProblemas++;
            problemas.forEach(p => console.log(`     ⚠️  ${p}`));
        } else {
            console.log('     bien escrito');
        }
        console.log('');
    }

    if (conProblemas) {
        console.log(`  ${conProblemas} correo(s) con problemas. Para arreglarlo: abre el barbero en`);
        console.log('  la pestaña Barberos, borra el correo, escríbelo a mano y guarda.\n');
    } else {
        console.log('  Todos los correos están bien escritos. Si a alguien no le llegan,');
        console.log('  el problema está fuera del sistema (correo no deseado o Resend).\n');
    }
    db.close();
});
