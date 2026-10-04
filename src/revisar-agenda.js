// =====================================================================
//  REVISAR AGENDA DE UN DÍA  —  diagnóstico, NO modifica nada
//  ---------------------------------------------------------------
//  Dice, barbero por barbero, por qué un cliente puede o no puede
//  agendar en una fecha determinada.
//
//  Se ejecuta así, dentro del servidor:
//      cd ~/kos-barber/src && node revisar-agenda.js 2026-10-03
//
//  Si no le pones fecha, revisa el próximo sábado.
// =====================================================================

const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const CORTOS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

// --- Fecha a revisar ---
let fecha = process.argv[2];
if (!fecha || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    const d = new Date();
    d.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7 || 7));   // próximo sábado
    const p = (n) => String(n).padStart(2, '0');
    fecha = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
const diaSemana = new Date(fecha + 'T12:00:00').getDay();

const aMin = (t) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '').trim());
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const aHora = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

const db = new sqlite3.Database(path.join(__dirname, 'barberia.sqlite'), sqlite3.OPEN_READONLY, (err) => {
    if (err) {
        console.error('\n❌ No se pudo abrir la base. Ejecuta esto desde la carpeta src.\n');
        process.exit(1);
    }
});

console.log(`\n=====================================================`);
console.log(`  AGENDA DEL ${fecha}  (${DIAS[diaSemana]})`);
console.log(`=====================================================\n`);

db.all(`SELECT id, name, schedule_config, IFNULL(status,'activo') as status FROM barbers ORDER BY id`,
    [], (err, barberos) => {
        if (err) { console.error('Error:', err.message); process.exit(1); }
        if (!barberos || !barberos.length) {
            console.log('  No hay barberos cargados.\n');
            return db.close();
        }

        db.all(`SELECT barber_id, time, duration, status, notes FROM appointments
                WHERE date = ? AND status NOT IN ('cancelada','no asistio')`, [fecha], (e2, citas) => {
            if (e2) { console.error('Error:', e2.message); process.exit(1); }

            let alguienAtiende = false;

            barberos.forEach(b => {
                let h = {};
                try { h = JSON.parse(b.schedule_config || '{}') || {}; } catch (x) { h = {}; }
                const dias = Array.isArray(h.dias) ? h.dias : null;
                const inicio = h.inicio || '(sin definir)';
                const ultima = h.ultima || '(sin definir)';
                const bloque = h.bloque || 60;
                const fijos = Array.isArray(h.fijos) ? h.fijos : [];

                console.log(`  ${b.name}${b.status === 'inactivo' ? '   [ARCHIVADO]' : ''}`);

                if (b.status === 'inactivo') {
                    console.log('     No aparece en la página: está archivado.\n');
                    return;
                }
                if (!dias) {
                    console.log('     ⚠️  No tiene horario configurado: usa el horario por defecto del local.\n');
                    return;
                }

                console.log(`     Días que atiende: ${dias.map(d => CORTOS[d]).join(', ')}`);
                console.log(`     Horario: ${inicio} a ${ultima} · bloques de ${bloque} min`);

                if (!dias.includes(diaSemana)) {
                    console.log(`     ❌ NO ATIENDE los ${DIAS[diaSemana]}. Por eso los clientes no pueden agendarle ese día.`);
                    console.log(`        Se arregla en el panel: Mi Disponibilidad → marcar ${CORTOS[diaSemana]} → Guardar Horario.\n`);
                    return;
                }

                alguienAtiende = true;
                const fijosHoy = fijos.filter(f => Array.isArray(f.dias) && f.dias.includes(diaSemana));
                if (fijosHoy.length) {
                    console.log(`     Horas bloqueadas siempre: ` +
                        fijosHoy.map(f => `${f.nombre} (${f.inicio}-${f.fin})`).join(', '));
                }

                const suyas = (citas || []).filter(c => String(c.barber_id) === String(b.id));
                const diaEntero = suyas.find(c => c.status === 'bloqueado' && Number(c.duration) >= 1440);
                if (diaEntero) {
                    console.log(`     ❌ DÍA COMPLETO BLOQUEADO${diaEntero.notes ? ': ' + diaEntero.notes : ''}.`);
                    console.log(`        Se quita en el panel: Mi Disponibilidad → Liberar Fechas.\n`);
                    return;
                }

                // Cuenta las horas de la grilla que quedan libres
                const ini = aMin(inicio), ult = aMin(ultima);
                let libres = [], ocupadas = 0, bloqueadas = 0;
                if (ini !== null && ult !== null) {
                    for (let m = ini; m <= ult; m += bloque) {
                        const fin = m + bloque;
                        const choca = suyas.find(c => {
                            const ci = aMin(c.time), cf = ci + (Number(c.duration) || 60);
                            return ci !== null && m < cf && ci < fin;
                        });
                        const fijo = fijosHoy.find(f => m < aMin(f.fin) && aMin(f.inicio) < fin);
                        if (fijo) bloqueadas++;
                        else if (choca) { if (choca.status === 'bloqueado') bloqueadas++; else ocupadas++; }
                        else libres.push(aHora(m));
                    }
                }

                if (!libres.length) {
                    console.log(`     ❌ No queda ninguna hora libre (${ocupadas} con cliente, ${bloqueadas} bloqueadas).\n`);
                } else {
                    console.log(`     ✅ ${libres.length} hora(s) libres: ${libres.join(' · ')}`);
                    console.log(`        (${ocupadas} con cliente, ${bloqueadas} bloqueadas)\n`);
                }
            });

            console.log('=====================================================');
            if (!alguienAtiende) {
                console.log(`  ⚠️  NINGÚN barbero atiende los ${DIAS[diaSemana]}.`);
                console.log('     Por eso los clientes no pueden agendar ese día.');
            } else {
                console.log('  Si arriba aparece al menos un barbero con horas libres,');
                console.log('  ese día SÍ se puede agendar desde la página.');
            }
            console.log('=====================================================\n');
            db.close();
        });
    });
