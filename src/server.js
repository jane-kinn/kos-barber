// =====================================================================
//  K-OS BARBER STUDIO — SERVIDOR
//  Versión 6.2 (archivar barberos sin perder su historial)
//  ---------------------------------------------------------------
//  Novedades 6.2:
//   - Un barbero con ventas se ARCHIVA en vez de borrarse: sale de la agenda y del portal,
//     pero su nombre y sus ventas siguen en los reportes. Se puede reactivar cuando sea.
//   - Un barbero sin ventas (perfil de prueba) sí se elimina del todo
//  ---------------------------------------------------------------
//  Novedades 6.1:
//   - Al eliminar un barbero se borran sus reservas sin atender (las atendidas se conservan)
//   - Herramienta para limpiar citas de barberos que ya no existen
//  ---------------------------------------------------------------
//  Novedades 6.0:
//   - Cuenta corriente por barbero que arrienda: arriendo semanal automático, consumos y abonos
//   - Catálogo editable de consumibles (bebestibles y regalos al cliente)
//   - Arriendo semanal configurable desde el panel
//  ---------------------------------------------------------------
//  Novedades 5.9:
//   - El panel y la página del cliente ya no se guardan en caché: cada versión nueva se ve enseguida
//  ---------------------------------------------------------------
//  Novedades 5.8:
//   - Cada cita atendida registra si se pagó en efectivo o por transferencia
//  ---------------------------------------------------------------
//  Novedades 5.7:
//   - Base de datos en modo WAL y más índices
//  ---------------------------------------------------------------
//  Novedades 5.6:
//   - Índices en la base de datos: la agenda sigue rápida aunque se acumulen años de citas
//  ---------------------------------------------------------------
//  Novedades 5.5:
//   - El navegador ya no guarda copias viejas de los datos: los cambios se ven de inmediato
//  ---------------------------------------------------------------
//  Novedades 5.4:
//   - Correos del cliente y del barbero rediseñados, con el logo de la barbería
//  ---------------------------------------------------------------
//  Novedades 5.3:
//   - El cliente puede dejar un mensaje al reservar, y el barbero lo ve en su agenda
//   - Cada barbero registra correo y teléfono, y recibe un aviso por correo con cada reserva web
//  ---------------------------------------------------------------
//  Novedades 5.2:
//   - Cada barbero tiene un color propio (sin repetir) para la agenda del panel
//  ---------------------------------------------------------------
//  Novedades 5.1:
//   - Cada barbero tiene su horario: días, primera y última hora, y duración del bloque
//   - Las horas disponibles y los choques se calculan por minutos reales
//  ---------------------------------------------------------------
//  Novedades 5.0:
//   - Llave de la API: el panel necesita sesión iniciada para leer o cambiar datos
//   - Permisos: barbero solo toca lo suyo; admin gestiona el negocio;
//     la lista de administradores es solo del superadmin
//   - Contraseñas cifradas (las antiguas se cifran solas al arrancar)
//   - Bloqueo de 15 minutos tras 10 intentos fallidos de inicio de sesión
//  ---------------------------------------------------------------
//  Cambios de la versión 4.1:
//   1. La clave de Resend y el dominio salieron del código -> config.js
//   2. El superadmin ya NO se borra y recrea en cada arranque
//   3. El login ahora sí devuelve el nombre real del usuario
//   4. Se eliminó el bloque de gastos que estaba escrito dos veces
//   5. Todas las rutas avisan cuando hay un error (antes fallaban en silencio)
//   6. El servidor verifica que la hora esté libre antes de aceptar
//      una reserva pública (antes solo lo revisaba el navegador)
//   7. El servidor verifica día y horario de atención
//   8. Los bloqueos de agenda ya no dependen de la zona horaria
// =====================================================================

const express = require('express');
// El servidor de la nube viene en horario de Londres. Sin esta línea, de noche
// el sistema cree que ya es el día siguiente: la caja diaria corta antes de tiempo,
// los abonos quedan con la fecha equivocada y la membresía se bloquea un día antes.
process.env.TZ = 'America/Santiago';

const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const cors = require('cors');
const crypto = require('crypto');

// --- Carga de la configuración ---
let CONFIG;
try {
    CONFIG = require('./config');
} catch (e) {
    console.error('\n❌ NO SE ENCONTRÓ EL ARCHIVO config.js');
    console.error('   Debe estar en la misma carpeta que server.js (carpeta src).\n');
    process.exit(1);
}

// Si alguno de estos valores se borra o queda en blanco en config.js, las
// revisiones que dependen de él se apagarían en silencio. Con esto nunca pasa.
CONFIG.ANTELACION_MINIMA_MIN = Number(CONFIG.ANTELACION_MINIMA_MIN) || 0;
CONFIG.MAX_RESERVAS_POR_DIA = Number(CONFIG.MAX_RESERVAS_POR_DIA) || 2;
CONFIG.STRIKES_PARA_BLOQUEO = Number(CONFIG.STRIKES_PARA_BLOQUEO) || 3;
CONFIG.MINUTOS_ANTES_DE_CERRAR = Number(CONFIG.MINUTOS_ANTES_DE_CERRAR) || 10;

// --- Motor de correos (Resend) ---
const { Resend } = require('resend');
const resend = new Resend(CONFIG.RESEND_API_KEY);
const CORREOS_ACTIVOS = CONFIG.RESEND_API_KEY && !CONFIG.RESEND_API_KEY.startsWith('PEGA_AQUI');
if (!CORREOS_ACTIVOS) {
    console.warn('⚠️  Aviso: la clave de Resend no está configurada. El sistema funcionará, pero NO enviará correos.');
}

const app = express();
const PORT = process.env.PORT || CONFIG.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: '15mb' }));
// =====================================================================
//  DIRECCIONES DEL SITIO
//   kosbarberstudio.cl               -> portal de reservas del cliente
//   kosbarberstudio.cl/agenda        -> portal de reservas del cliente
//   kosbarberstudio.cl/administracion -> panel administrativo
//   kosbarberstudio.cl/admin.html    -> bloqueado (la dirección vieja ya no sirve)
// =====================================================================
const CARPETA_PUBLICA = path.join(__dirname, '../public');
const RUTA_ADMIN = CONFIG.RUTA_ADMIN || '/administracion';
const RUTA_AGENDA = CONFIG.RUTA_AGENDA || '/agenda';

// Si alguien escribe la dirección con "/" al final, se la corregimos
app.use((req, res, next) => {
    const p = req.path.toLowerCase();
    if (p === RUTA_AGENDA + '/' || p === RUTA_ADMIN + '/') {
        return res.redirect(301, req.path.slice(0, -1));
    }
    next();
});

// Las páginas nunca se guardan en caché (ni en el navegador ni en Cloudflare):
// así, cuando subimos una versión nueva, todos la ven de inmediato.
// Las imágenes y el logo sí se siguen guardando, que es lo que conviene.
const enviarPagina = (res, archivo) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.sendFile(path.join(CARPETA_PUBLICA, archivo));
};
app.get(['/', RUTA_AGENDA], (req, res) => enviarPagina(res, 'index.html'));
app.get(RUTA_ADMIN, (req, res) => enviarPagina(res, 'admin.html'));
app.get('/admin.html', (req, res) => res.status(404).send('Página no encontrada'));

app.use(express.static(CARPETA_PUBLICA, {
    index: false,
    setHeaders: (res, ruta) => {
        if (ruta.endsWith('.html') || ruta.endsWith('sw.js') || ruta.endsWith('manifest.json')) res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    }
}));

const dbPath = path.join(__dirname, 'barberia.sqlite');
const db = new sqlite3.Database(dbPath, (err) => {
    if (err) console.error('Error DB:', err.message);
    else console.log('Conectado a SQLite local - K-OS Barber Studio V6.2');
});

// =====================================================================
//  AYUDANTES INTERNOS
// =====================================================================

// Responde con un error claro en vez de quedarse en silencio
const fallo = (res, err) => res.status(500).json({ success: false, error: err.message });

// Los servicios de una cita se guardan como "3,7,12". Si ahí entra cualquier otra
// cosa, las consultas de la agenda y de los reportes fallan y el panel completo
// deja de cargar. Por eso TODO lo que llegue pasa por aquí antes de guardarse.
const limpiarServicios = (valor) => String(valor === undefined || valor === null ? '' : valor)
    .split(',').map(t => t.trim()).filter(t => /^\d{1,9}$/.test(t)).slice(0, 20).join(',');

// Lo que vale una cita. Si ya fue atendida, manda el monto que se congeló ese día;
// si todavía no, se calcula con los precios de hoy.
// El "SUM((SELECT price ...))" en vez de "id IN (...)" es a propósito: así un mismo
// servicio repetido dos veces en la cita se cobra dos veces, no una.
// El CASE WHEN de adelante revisa que la lista de servicios sea de verdad
// "3,7,12". Si una fila vieja quedó con basura, esa cita vale 0 en vez de tumbar
// la consulta completa y dejar el panel sin cargar.
const SERVICIOS_VALIDOS = `a.service_ids IS NOT NULL AND a.service_ids <> ''
    AND a.service_ids NOT GLOB '*[^0-9,]*' AND a.service_ids NOT GLOB '*,,*'
    AND a.service_ids NOT GLOB ',*' AND a.service_ids NOT GLOB '*,'`;
const SQL_MONTO = `COALESCE(a.total_cobrado, CASE WHEN ${SERVICIOS_VALIDOS}
                   THEN (SELECT SUM((SELECT price FROM services WHERE id = j.value))
                         FROM json_each('[' || a.service_ids || ']') j) ELSE 0 END)`;

// Deja el teléfono chileno siempre igual: "+569 1234 5678".
// Acepta lo que escriba el cliente: 912345678, 9 1234 5678, 56912345678,
// +56 9 1234 5678, 12345678... y lo deja parejo para la base de datos.
function telefonoChile(valor) {
    const crudo = String(valor === undefined || valor === null ? '' : valor).trim();
    if (!crudo) return '';
    let n = crudo.replace(/\D/g, '');
    if (n.startsWith('00')) n = n.slice(2);          // salida internacional
    if (n.startsWith('56')) n = n.slice(2);          // código de Chile
    if (n.length === 8) n = '9' + n;                 // le faltaba el 9 del celular
    if (n.length === 9 && n.startsWith('9')) {
        return `+569 ${n.slice(1, 5)} ${n.slice(5)}`;
    }
    if (n.length === 9 && n.startsWith('2')) {       // fijo de Santiago
        return `+562 ${n.slice(1, 5)} ${n.slice(5)}`;
    }
    // Cualquier otro caso (extranjero o incompleto) se guarda tal como lo escribieron
    return crudo.replace(/\s+/g, ' ');
}

// "juan pérez" -> "Juan Pérez". Respeta las partículas: "juan de la cruz" -> "Juan de la Cruz"
const PARTICULAS = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'da', 'das', 'do', 'dos', 'van', 'von']);
function nombrePropio(valor) {
    const limpio = String(valor === undefined || valor === null ? '' : valor)
        .replace(/\s+/g, ' ').trim();
    if (!limpio) return '';
    return limpio.split(' ').map((palabra, i) => {
        const baja = palabra.toLocaleLowerCase('es');
        if (i > 0 && PARTICULAS.has(baja)) return baja;
        // Respeta guiones y apóstrofes: "jean-paul" -> "Jean-Paul", "o'higgins" -> "O'Higgins"
        return baja.replace(/(^|[-'’])([\p{L}])/gu, (m, sep, letra) => sep + letra.toLocaleUpperCase('es'));
    }).join(' ');
}

// Texto que después se muestra en el panel: sin signos de etiqueta y con largo máximo
const textoSeguro = (t, max) => String(t === undefined || t === null ? '' : t)
    .replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);

// Un correo copiado y pegado casi nunca viene limpio: trae espacios duros
// (invisibles, pero el navegador los rechaza), el nombre delante como
// "Juan Pérez <juan@x.cl>", un "mailto:" al principio o una coma al final.
// Esto deja solo la dirección.
const correoLimpio = (valor) => {
    let t = String(valor === undefined || valor === null ? '' : valor)
        .replace(/[\u200b-\u200f\u2028\u2029\ufeff]/g, '')   // caracteres invisibles
        .replace(/\s+/g, ' ')                                 // \s incluye el espacio duro
        .trim();
    const entreSignos = t.match(/<([^<>]+)>/);                // Juan Pérez <juan@x.cl>
    if (entreSignos) t = entreSignos[1];
    t = t.replace(/^mailto:/i, '').trim();
    t = t.replace(/^[\s"'(]+/, '').replace(/[\s"')>,.;:]+$/, '');
    return t.replace(/[<>]/g, '').trim().slice(0, 120).toLowerCase();
};

// Convierte "14:30" en minutos desde medianoche (870)
const aMinutos = (hhmm) => {
    if (!hhmm) return null;
    const partes = String(hhmm).split(':');
    const h = Number(partes[0]);
    const m = Number(partes[1] || 0);
    if (isNaN(h) || isNaN(m)) return null;
    return h * 60 + m;
};

// Devuelve la fecha de hoy como "2026-09-09" usando la hora local (no UTC)
const fechaLocal = (d) => {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

// Solo se le muestran al público estos motivos de bloqueo
const motivoPublico = (nota) => {
    const validos = ['Vacaciones', 'Problemas de Salud', 'Motivos Personales'];
    return validos.includes(nota) ? nota : 'Motivos Personales';
};

// =====================================================================
//  AJUSTES DEL LOCAL Y ARRIENDO DE SILLA
// =====================================================================

const AJUSTES_POR_DEFECTO = {
    arriendo_semanal: '120000',   // lo que paga por semana quien arrienda silla
    arriendo_dia: '1',            // día en que se carga (0=domingo ... 6=sábado)
    arriendo_desde: ''            // desde cuándo se empieza a cobrar (se fija sola)
};

function leerAjustes(listo) {
    db.all(`SELECT clave, valor FROM settings`, [], (err, filas) => {
        const a = { ...AJUSTES_POR_DEFECTO };
        (filas || []).forEach(f => { a[f.clave] = f.valor; });
        listo(a);
    });
}

// Devuelve el lunes (o el día configurado) de la semana en que cae esa fecha
function inicioDeSemana(fecha, diaCobro) {
    const d = new Date(fecha + 'T12:00:00');
    const dif = (d.getDay() - Number(diaCobro) + 7) % 7;
    d.setDate(d.getDate() - dif);
    return fechaLocal(d);
}

// La primera fecha, desde esa en adelante, que cae en el día pedido.
// Si la fecha ya cae en ese día, se devuelve tal cual.
function proximoDiaSemana(fecha, dia) {
    const d = new Date(fecha + 'T12:00:00');
    const avance = (Number(dia) - d.getDay() + 7) % 7;
    d.setDate(d.getDate() + avance);
    return fechaLocal(d);
}

// Un día de cobro válido es 0 (domingo) a 6 (sábado). Si el barbero no tiene
// uno propio, se usa el del local.
function diaDeCobro(propio, delLocal) {
    const n = Number(propio);
    if (propio !== null && propio !== undefined && propio !== '' && Number.isInteger(n) && n >= 0 && n <= 6) return n;
    const l = Number(delLocal);
    return Number.isInteger(l) && l >= 0 && l <= 6 ? l : 1;
}

// Lo mismo con el monto: el propio manda, y si no hay, el del local.
function montoDeArriendo(propio, delLocal) {
    const n = Number(propio);
    if (propio !== null && propio !== undefined && propio !== '' && isFinite(n) && n >= 0) return n;
    return Number(delLocal) || 0;
}

// Carga el arriendo semanal a cada barbero que arrienda, sin repetir semanas.
// Se ejecuta al arrancar, cada 6 horas y antes de mostrar la cuenta corriente.
function generarArriendos(listo) {
    leerAjustes((a) => {
        const montoLocal = Number(a.arriendo_semanal) || 0;
        const diaLocal = diaDeCobro(null, a.arriendo_dia);
        const hoy = fechaLocal(new Date());

        // La primera vez, se empieza a cobrar desde la semana actual
        if (!a.arriendo_desde) {
            const desde = inicioDeSemana(hoy, diaLocal);
            db.run(`INSERT OR REPLACE INTO settings (clave, valor) VALUES ('arriendo_desde', ?)`, [desde]);
            a.arriendo_desde = desde;
        }

        // Barberos que arriendan silla = modalidad sin porcentaje para el local
        // JOIN (no LEFT JOIN) a propósito: si un barbero no tiene modalidad válida,
        // NO se le cobra arriendo. Antes se le cobraba retroactivo por error.
        db.all(`SELECT b.id, b.name, b.arriendo_desde, b.arriendo_dia, b.arriendo_monto FROM barbers b
                JOIN modalities m ON b.contract_type = m.id
                WHERE m.shop_cut = 0 AND IFNULL(b.status, 'activo') != 'inactivo'`, [], (err, arrendatarios) => {
            if (err || !arrendatarios || !arrendatarios.length) return listo && listo();

            // Semanas que el administrador quitó a mano: no se vuelven a cobrar.
            db.all(`SELECT barber_id, period FROM arriendo_omitido`, [], (err2, omitidas) => {
                const saltar = new Set((omitidas || []).map(o => `${o.barber_id}|${o.period}`));

                // Hasta dónde ya está resuelto cada barbero: la semana más nueva que
                // se le cobró O que se le quitó a mano. El cobro sigue desde ahí, no
                // desde el principio. Eso logra dos cosas: que al cambiar su día de
                // pago no se le cobre dos veces la misma semana, y que las semanas
                // borradas no reaparezcan corridas al día nuevo.
                db.all(`SELECT barber_id, MAX(period) as ultimo FROM (
                            SELECT barber_id, period FROM ledger WHERE period IS NOT NULL
                            UNION ALL
                            SELECT barber_id, period FROM arriendo_omitido
                        ) GROUP BY barber_id`, [], (err3, ultimos) => {
                    const ultimoDe = {};
                    (ultimos || []).forEach(u => { ultimoDe[u.barber_id] = u.ultimo; });

                    db.serialize(() => {
                        arrendatarios.forEach(b => {
                            const dia = diaDeCobro(b.arriendo_dia, diaLocal);
                            const monto = montoDeArriendo(b.arriendo_monto, montoLocal);
                            if (monto <= 0) return;

                            // Cada barbero tiene su propia fecha de inicio. Si no la tiene
                            // (barberos antiguos), se usa la del local, como hasta ahora.
                            const propia = String(b.arriendo_desde || '');
                            const inicio = /^\d{4}-\d{2}-\d{2}$/.test(propia) ? propia : a.arriendo_desde;

                            // Nunca antes de 7 días desde el último cobro: es lo que
                            // impide cobrar dos veces la misma semana al cambiar el día.
                            const ultimo = ultimoDe[b.id];
                            let cursor = ultimo
                                ? proximoDiaSemana(sumarDias(ultimo, 7), dia)
                                : inicioDeSemana(inicio, dia);

                            let guarda = 0;
                            while (cursor <= hoy && guarda++ < 520) {
                                if (!saltar.has(`${b.id}|${cursor}`)) {
                                    db.run(`INSERT OR IGNORE INTO ledger (barber_id, date, kind, concept, amount, qty, period, created_at)
                                            VALUES (?, ?, 'cargo', ?, ?, 1, ?, ?)`,
                                        [b.id, cursor, `Arriendo de silla · semana del ${fechaEnPalabras(cursor)}`, monto, cursor, Date.now()]);
                                }
                                cursor = sumarDias(cursor, 7);
                            }
                        });
                        listo && listo();
                    });
                });
            });
        });
    });
}

// Medios de pago que recibe la barbería
const MEDIOS_PAGO = ['efectivo', 'transferencia'];

// --- Horario de atención de cada barbero ---
const minAHora = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const BLOQUES_PERMITIDOS = [15, 20, 30, 45, 60, 90, 120];
const NOMBRES_DIAS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

// Horario por defecto: el del local (config.js), en bloques de 1 hora
const horarioPorDefecto = () => ({
    dias: Array.isArray(CONFIG.DIAS_ABIERTOS) ? CONFIG.DIAS_ABIERTOS : [1, 2, 3, 4, 5, 6],
    inicio: CONFIG.PRIMERA_HORA || '10:00',
    ultima: CONFIG.ULTIMA_HORA || '19:00',
    fijos: [],
    bloque: 60
});

// Revisa que un horario tenga sentido; si no, devuelve null
// Bloqueos fijos: horas que se repiten toda la semana, como el almuerzo.
// Se guardan junto al horario del barbero, así viajan con él a todas partes.
function normalizarFijos(lista) {
    if (!Array.isArray(lista)) return [];
    return lista.map(f => {
        if (!f || typeof f !== 'object') return null;
        const ini = aMinutos(f.inicio), fin = aMinutos(f.fin);
        if (ini === null || fin === null || fin <= ini || ini < 0 || fin > 24 * 60) return null;
        const dias = Array.isArray(f.dias)
            ? [...new Set(f.dias.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6))].sort((a, b) => a - b)
            : [];
        if (!dias.length) return null;
        return {
            nombre: String(f.nombre || 'Bloqueado').replace(/[<>]/g, '').trim().slice(0, 40) || 'Bloqueado',
            inicio: minAHora(ini), fin: minAHora(fin), dias
        };
    }).filter(Boolean).slice(0, 12);
}

function normalizarHorario(h) {
    if (!h || typeof h !== 'object' || !Array.isArray(h.dias)) return null;
    const dias = [...new Set(h.dias.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6))].sort((a, b) => a - b);
    const bloque = Number(h.bloque);
    const ini = aMinutos(h.inicio), ult = aMinutos(h.ultima);
    if (!dias.length || !BLOQUES_PERMITIDOS.includes(bloque)) return null;
    if (ini === null || ult === null || ini < 0 || ult >= 24 * 60 || ult < ini) return null;
    return { dias, inicio: minAHora(ini), ultima: minAHora(ult), bloque, fijos: normalizarFijos(h.fijos) };
}

// ¿La cita pisa un bloqueo fijo de ese barbero, ese día de la semana?
function chocaConFijo(horario, diaSemana, minutoInicio, duracion) {
    const fijos = (horario && horario.fijos) || [];
    const fin = minutoInicio + (Number(duracion) || 0);
    return fijos.find(f => {
        if (!f.dias.includes(diaSemana)) return false;
        const fi = aMinutos(f.inicio), ff = aMinutos(f.fin);
        return minutoInicio < ff && fi < fin;
    }) || null;
}

function leerHorario(texto) {
    if (!texto) return horarioPorDefecto();
    try { return normalizarHorario(JSON.parse(texto)) || horarioPorDefecto(); }
    catch (e) { return horarioPorDefecto(); }
}

const resumenHorario = (h) => `${h.dias.map(d => NOMBRES_DIAS[d]).join(', ')} · ${h.inicio} a ${h.ultima} · bloques de ${h.bloque} min`;

// ¿Dos citas se pisan? Un bloqueo de día completo (1440 min) pisa todo el día.
function seCruzan(inicioA, durA, inicioB, durB) {
    if (Number(durA) >= 1440 || Number(durB) >= 1440) return true;
    return inicioA < inicioB + (Number(durB) || 60) && inicioB < inicioA + (Number(durA) || 60);
}

// --- Colores de los barberos en la agenda (solo se ven en el panel) ---
const PALETA_BARBEROS = ['#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#a855f7', '#06b6d4',
    '#ec4899', '#84cc16', '#f97316', '#14b8a6', '#eab308', '#8b5cf6'];

// Le asigna el primer color libre a cada barbero que todavía no tenga uno
function asignarColoresFaltantes(listo) {
    db.all(`SELECT id, color FROM barbers ORDER BY id`, [], (err, filas) => {
        if (err || !filas) return listo && listo();
        const usados = new Set(filas.filter(f => f.color).map(f => f.color.toLowerCase()));
        const pendientes = filas.filter(f => !f.color);
        pendientes.forEach(f => {
            const libre = PALETA_BARBEROS.find(c => !usados.has(c)) || PALETA_BARBEROS[f.id % PALETA_BARBEROS.length];
            usados.add(libre);
            db.run(`UPDATE barbers SET color = ? WHERE id = ?`, [libre, f.id]);
        });
        listo && listo();
    });
}

// --- Cifrado de contraseñas (scrypt, viene incluido en Node, no requiere instalar nada) ---
function cifrarClave(clave) {
    const sal = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(String(clave), sal, 64).toString('hex');
    return `scrypt$${sal}$${hash}`;
}
function claveCorrecta(clave, guardada) {
    if (!guardada || clave === undefined || clave === null) return false;
    if (!guardada.startsWith('scrypt$')) return guardada === String(clave);
    const [, sal, hash] = guardada.split('$');
    const calculado = crypto.scryptSync(String(clave), sal, 64);
    const esperado = Buffer.from(hash, 'hex');
    return esperado.length === calculado.length && crypto.timingSafeEqual(esperado, calculado);
}
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const DURACION_SESION_MS = 30 * 24 * 60 * 60 * 1000; // 30 días

// =====================================================================
//  CREACIÓN Y ACTUALIZACIÓN DE TABLAS
// =====================================================================

db.serialize(() => {
    // Modo WAL: las escrituras dejan de bloquear a las lecturas (agenda más fluida con varios usuarios)
    db.run(`PRAGMA journal_mode = WAL`);
    db.run(`PRAGMA synchronous = NORMAL`);

    db.run(`CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE, password TEXT, role TEXT, barber_id INTEGER, image TEXT)`);
    db.run(`ALTER TABLE users ADD COLUMN image TEXT`, () => { });
    db.run(`ALTER TABLE users ADD COLUMN display_name TEXT`, () => { });
    // Correo y teléfono del admin y del superadmin (los barberos ya los tienen
    // en su propia ficha). Sirven para poder entrar con ellos si se olvida el usuario.
    db.run(`ALTER TABLE users ADD COLUMN email TEXT`, () => { });
    db.run(`ALTER TABLE users ADD COLUMN phone TEXT`, () => { });

    db.run(`CREATE TABLE IF NOT EXISTS expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, amount REAL, description TEXT, date TEXT)`);

    db.run(`CREATE TABLE IF NOT EXISTS barbers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, specialty TEXT, schedule TEXT, contract_type TEXT DEFAULT 'porcentaje', image TEXT, status TEXT DEFAULT 'activo', allowed_services TEXT)`);
    db.run(`ALTER TABLE barbers ADD COLUMN allowed_services TEXT`, () => { });
    db.run(`ALTER TABLE barbers ADD COLUMN schedule_config TEXT`, () => { });
    db.run(`ALTER TABLE barbers ADD COLUMN color TEXT`, () => asignarColoresFaltantes());
    db.run(`ALTER TABLE barbers ADD COLUMN email TEXT`, () => { });
    db.run(`ALTER TABLE barbers ADD COLUMN phone TEXT`, () => { });
    // Desde cuándo se le empieza a cobrar arriendo de silla A ESTE barbero.
    // Sin esto, al sumar a alguien nuevo se le cobraban todas las semanas
    // anteriores de golpe, como si hubiera estado desde el principio.
    db.run(`ALTER TABLE barbers ADD COLUMN arriendo_desde TEXT`, () => { });
    // Día de cobro y monto propios de cada barbero. Si quedan vacíos se usa el
    // del local, así los barberos antiguos siguen exactamente como estaban.
    db.run(`ALTER TABLE barbers ADD COLUMN arriendo_dia INTEGER`, () => { });
    db.run(`ALTER TABLE barbers ADD COLUMN arriendo_monto REAL`, () => { });

    db.run(`CREATE TABLE IF NOT EXISTS clients (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, phone TEXT, email TEXT, notes TEXT)`);
    db.run(`ALTER TABLE clients ADD COLUMN no_show_count INTEGER DEFAULT 0`, () => { });

    // Lista negra por DATO, no por ficha: si un bloqueado vuelve con otro nombre o
    // con otro correo pero el mismo teléfono (o al revés), igual se le reconoce.
    // tipo = 'telefono' (últimos 8 dígitos) o 'correo' (normalizado, ver claveCorreo).
    db.run(`CREATE TABLE IF NOT EXISTS lista_negra (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tipo TEXT NOT NULL,
        valor TEXT NOT NULL,
        client_id INTEGER,
        origen TEXT,            -- strikes | admin | barbero | contagio
        motivo TEXT,
        por TEXT,
        creado_en INTEGER,
        UNIQUE (tipo, valor)
    )`, () => sincronizarListaNegra());

    // Verificación del correo antes de reservar por la web: el código de 6 números
    // que se manda al correo, y los correos ya verificados (el celular los recuerda).
    db.run(`CREATE TABLE IF NOT EXISTS correo_codigos (
        correo TEXT PRIMARY KEY, codigo_hash TEXT, expira INTEGER, intentos INTEGER DEFAULT 0,
        enviados INTEGER DEFAULT 0, ventana_desde INTEGER, ultimo_envio INTEGER)`);
    db.run(`CREATE TABLE IF NOT EXISTS correos_verificados (
        token_hash TEXT PRIMARY KEY, correo TEXT NOT NULL, expira INTEGER NOT NULL, creado_en INTEGER)`);

    db.run(`CREATE TABLE IF NOT EXISTS categories (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT)`);

    db.run(`CREATE TABLE IF NOT EXISTS services (id INTEGER PRIMARY KEY AUTOINCREMENT, category_id INTEGER, name TEXT, duration INTEGER, price REAL, image TEXT, sort_order INTEGER DEFAULT 0, description TEXT)`);
    db.run(`ALTER TABLE services ADD COLUMN sort_order INTEGER DEFAULT 0`, () => { });
    db.run(`ALTER TABLE services ADD COLUMN description TEXT`, () => { });

    db.run(`CREATE TABLE IF NOT EXISTS appointments (id INTEGER PRIMARY KEY AUTOINCREMENT, barber_id INTEGER, client_id INTEGER, service_ids TEXT, date TEXT, time TEXT, duration INTEGER, status TEXT DEFAULT 'pendiente', notes TEXT)`);
    db.run(`ALTER TABLE appointments ADD COLUMN reminder_sent INTEGER DEFAULT 0`, () => { });
    db.run(`ALTER TABLE appointments ADD COLUMN confirmation_sent INTEGER DEFAULT 0`, () => { });
    db.run(`ALTER TABLE appointments ADD COLUMN client_message TEXT`, () => { });
    db.run(`ALTER TABLE appointments ADD COLUMN payment_method TEXT`, () => { });

    // Precio congelado al momento de atender. Sin esto, si mañana se sube el precio
    // de un corte, las ventas de meses pasados se recalculan solas con el valor nuevo.
    db.run(`ALTER TABLE appointments ADD COLUMN total_cobrado REAL`, () => { });
    // Código secreto del enlace "Confirmar mi cita" del correo. Antes el enlace
    // usaba el número de la cita, así que cualquiera podía confirmar citas ajenas
    // probando números del 1 en adelante.
    db.run(`ALTER TABLE appointments ADD COLUMN confirm_token TEXT`, () => { });
    // Marca los cobros que van completos al barbero, sin comisión del local.
    // Se usa en los montos extra que se cobran en la silla.
    db.run(`ALTER TABLE appointments ADD COLUMN sin_comision INTEGER DEFAULT 0`, () => { });

    db.run(`CREATE TABLE IF NOT EXISTS modalities (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, shop_cut REAL)`);
    db.get(`SELECT COUNT(*) as count FROM modalities`, [], (err, row) => {
        if (row && row.count === 0) {
            db.run(`INSERT INTO modalities (id, name, shop_cut) VALUES (1, 'Porcentaje (60/40)', 40)`);
            db.run(`INSERT INTO modalities (id, name, shop_cut) VALUES (2, 'Arriendo Fijo', 0)`);
            db.run(`UPDATE barbers SET contract_type = '1' WHERE contract_type = 'porcentaje'`);
            db.run(`UPDATE barbers SET contract_type = '2' WHERE contract_type = 'arriendo'`);
        }
    });

    // Usuarios base. "INSERT OR IGNORE" = créalo solo si NO existe.
    // Así las claves que cambies desde el panel ya no se pierden al reiniciar.
    // La clave inicial sale de config.js. Solo se usa la PRIMERA vez, cuando el
    // usuario todavía no existe; después manda la que se ponga desde el panel.
    // Si alguna cuenta quedó con espacios de más en el nombre de usuario, se limpian.
    db.run(`UPDATE users SET username = TRIM(username) WHERE username <> TRIM(username)`, function (err) {
        if (!err && this.changes) console.warn(`🧹 Se limpiaron ${this.changes} nombre(s) de usuario que tenían espacios de más.`);
    });

    db.run(`INSERT OR IGNORE INTO users (id, username, password, role) VALUES (1, 'admin', ?, 'admin')`,
        [CONFIG.ADMIN_PASSWORD || crypto.randomBytes(12).toString('hex')]);
    db.run(`INSERT OR IGNORE INTO users (username, password, role) VALUES ('superadmin', ?, 'superadmin')`, [CONFIG.SUPERADMIN_PASSWORD]);

    // Índices: hacen que las búsquedas de la agenda sean rápidas aunque se acumulen años de citas
    db.run(`CREATE INDEX IF NOT EXISTS idx_citas_fecha ON appointments(date)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_citas_barbero_fecha ON appointments(barber_id, date)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_citas_cliente ON appointments(client_id)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_servicios_categoria ON services(category_id)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_gastos_fecha ON expenses(date)`);
    // --- Ajustes generales del local (arriendo de silla, etc.) ---
    db.run(`CREATE TABLE IF NOT EXISTS settings (clave TEXT PRIMARY KEY, valor TEXT)`);

    // --- Catálogo de consumibles que se le regalan al cliente (bebestibles, etc.) ---
    db.run(`CREATE TABLE IF NOT EXISTS consumables (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, price REAL, active INTEGER DEFAULT 1)`);

    // --- Cuenta corriente de los barberos que arriendan silla ---
    // kind = 'cargo' (lo que debe) o 'abono' (lo que paga)
    db.run(`CREATE TABLE IF NOT EXISTS ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        barber_id INTEGER, date TEXT, kind TEXT, concept TEXT,
        amount REAL, qty INTEGER DEFAULT 1, period TEXT, created_at INTEGER
    )`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_ledger_barbero ON ledger(barber_id, date)`);
    // Evita que el arriendo de una misma semana se cobre dos veces
    db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_ledger_arriendo ON ledger(barber_id, period) WHERE period IS NOT NULL`);

    // --- Semanas de arriendo quitadas a mano por el administrador ---
    // El arriendo se genera solo. Si se borra una semana sin dejar constancia,
    // el sistema la vuelve a crear a los minutos. Aquí queda anotada para que
    // eso no pase, y para poder devolverla si fue un error.
    db.run(`CREATE TABLE IF NOT EXISTS arriendo_omitido (
        barber_id INTEGER NOT NULL,
        period TEXT NOT NULL,
        created_at INTEGER,
        PRIMARY KEY (barber_id, period)
    )`);

    // =================================================================
    //  MEMBRESÍA: el cobro mensual del sistema a la barbería
    // =================================================================
    // Una sola fila (id = 1) con el plan vigente.
    db.run(`CREATE TABLE IF NOT EXISTS membership (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        plan_name TEXT DEFAULT 'Plan mensual',
        amount REAL DEFAULT 0,
        billing_day INTEGER DEFAULT 5,
        next_due TEXT,
        grace_days INTEGER DEFAULT 5,
        state TEXT DEFAULT 'activa',
        manual_block INTEGER DEFAULT 0,
        contact TEXT,
        notes TEXT,
        updated_at TEXT
    )`);
    db.run(`INSERT OR IGNORE INTO membership (id, plan_name, amount, billing_day, next_due, grace_days, state)
            VALUES (1, 'Plan mensual', 0, 5, NULL, 5, 'activa')`);

    // Historial de pagos recibidos
    db.run(`CREATE TABLE IF NOT EXISTS membership_payments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        amount REAL NOT NULL,
        paid_at TEXT NOT NULL,
        covers_until TEXT,
        method TEXT,
        reference TEXT,
        registered_by TEXT,
        created_at TEXT
    )`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_pagos_membresia ON membership_payments(paid_at)`);

    // Sesiones activas (las "pulseras" del panel)
    db.run(`CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER, created_at INTEGER, expires_at INTEGER)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_sesiones_vence ON sessions(expires_at)`);
    db.run(`DELETE FROM sessions WHERE expires_at < ?`, [Date.now()]);

    // Aviso al arrancar: barberos que quedaron sin cuenta para entrar al panel
    // (los creó una versión anterior que dejaba la ficha a medias).
    db.all(`SELECT b.id, b.name FROM barbers b
            WHERE IFNULL(b.status, 'activo') != 'inactivo'
              AND NOT EXISTS (SELECT 1 FROM users u WHERE u.barber_id = b.id)`, [], (err, sinCuenta) => {
        if (err || !sinCuenta || !sinCuenta.length) return;
        console.warn(`⚠️  ${sinCuenta.length} profesional(es) sin cuenta para entrar al panel: ` +
            sinCuenta.map(b => `${b.name} (id ${b.id})`).join(', '));
        console.warn('   Edita su ficha en el panel y ponle usuario y contraseña para creársela.');
    });

    // Aviso al arrancar: cuentas que quedaron sin nombre de usuario
    db.all(`SELECT u.id, u.barber_id, b.name FROM users u LEFT JOIN barbers b ON b.id = u.barber_id
            WHERE u.username IS NULL OR TRIM(u.username) = ''`, [], (err, sinUsuario) => {
        if (err || !sinUsuario || !sinUsuario.length) return;
        console.warn(`⚠️  ${sinUsuario.length} cuenta(s) quedaron sin nombre de usuario: ` +
            sinUsuario.map(u => `${u.name || 'usuario ' + u.id} (barbero ${u.barber_id || '-'})`).join(', '));
        console.warn('   Edita su ficha en el panel y escríbele de nuevo el nombre de usuario.');
    });

    // Si alguna cita quedó con la lista de servicios mal escrita (de una versión
    // anterior o de un intento de ataque), se arregla al arrancar. Una sola fila
    // así bastaba para que la agenda y los reportes dejaran de cargar.
    db.all(`SELECT id, service_ids FROM appointments
            WHERE service_ids IS NOT NULL AND service_ids <> ''
              AND (service_ids GLOB '*[^0-9,]*' OR service_ids GLOB '*,,*'
                   OR service_ids GLOB ',*' OR service_ids GLOB '*,')`, [], (err, filas) => {
        if (err || !filas || !filas.length) return;
        filas.forEach(f => db.run(`UPDATE appointments SET service_ids = ? WHERE id = ?`,
            [limpiarServicios(f.service_ids), f.id]));
        console.log(`🧹 Se corrigieron ${filas.length} cita(s) con servicios mal guardados.`);
    });

    // Cifrado automático: toda contraseña que aún esté "a la vista" se cifra al arrancar.
    // Los usuarios siguen entrando con su misma clave de siempre.
    db.all(`SELECT id, password FROM users WHERE password IS NOT NULL AND password NOT LIKE 'scrypt$%'`, [], (err, filas) => {
        if (err || !filas) return;
        filas.forEach(f => db.run(`UPDATE users SET password = ? WHERE id = ?`, [cifrarClave(f.password), f.id]));
        if (filas.length) console.log(`🔒 Se cifraron ${filas.length} contraseña(s) que estaban sin cifrar.`);
    });
});

// El arriendo se revisa al arrancar y cada 6 horas
setTimeout(() => generarArriendos(), 3000);
setInterval(() => generarArriendos(), 6 * 60 * 60 * 1000);

// Limpieza de sesiones vencidas cada 6 horas
setInterval(() => db.run(`DELETE FROM sessions WHERE expires_at < ?`, [Date.now()]), 6 * 60 * 60 * 1000);

// =====================================================================
//  SEGURIDAD: LLAVE DE LA API Y PERMISOS
// =====================================================================

// Rutas que cualquiera puede usar sin iniciar sesión (la página del cliente)
function esRutaPublica(req) {
    const p = req.path;
    if (p.startsWith('/public/') || p.startsWith('/whatsapp/')) return true;
    if (req.method === 'POST' && p === '/login') return true;
    // Ya no hace falta abrirlas: la página de reservas usa /public/catalogo,
    // que entrega solo lo justo. Estas quedan solo para el panel, con sesión.
    return false;
}

// Las respuestas de la API nunca se guardan en el navegador:
// si no, al editar algo el panel seguiría mostrando la copia vieja hasta recargar la página.
app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.set('Pragma', 'no-cache');
    next();
});

// Revisa la "pulsera" de cada petición al panel
app.use('/api', (req, res, next) => {
    const cabecera = req.headers.authorization || '';
    const token = cabecera.startsWith('Bearer ') ? cabecera.slice(7).trim() : '';

    // La lista de barberos la usa la página del cliente: se deja pasar,
    // pero si viene con sesión se reconoce, para saber qué datos mostrar.
    if (esRutaPublica(req)) {
        if (!token) return next();
        return db.get(`SELECT s.user_id, u.username, u.role, u.barber_id FROM sessions s JOIN users u ON u.id = s.user_id
                       WHERE s.token_hash = ? AND s.expires_at > ?`, [hashToken(token), Date.now()], (err, fila) => {
            if (fila) { req.user = fila; req.token = token; }
            next();
        });
    }

    if (!token) return res.status(401).json({ success: false, valid: false, error: 'Debes iniciar sesión.' });

    db.get(`SELECT s.user_id, s.token_hash, u.username, u.role, u.barber_id
            FROM sessions s JOIN users u ON u.id = s.user_id
            WHERE s.token_hash = ? AND s.expires_at > ?`,
        [hashToken(token), Date.now()], (err, fila) => {
            if (err) return fallo(res, err);
            if (!fila) return res.status(401).json({ success: false, valid: false, error: 'Tu sesión expiró. Inicia sesión de nuevo.' });
            req.user = fila;
            req.token = token;
            next();
        });
});

// =====================================================================
//  MEMBRESÍA: estado del cobro mensual del sistema
// =====================================================================
// Se guarda en memoria para no consultar la base en cada petición.
let membresiaCache = null;

const sumarDias = (fecha, dias) => {
    const d = new Date(fecha + 'T12:00:00');
    d.setDate(d.getDate() + Number(dias || 0));
    return fechaLocal(d);
};

// Suma un mes cuidando los meses cortos: 31 de enero + 1 mes = 28/29 de febrero
const sumarMes = (fecha, meses = 1) => {
    const d = new Date(fecha + 'T12:00:00');
    const dia = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + meses);
    const ultimo = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(dia, ultimo));
    return fechaLocal(d);
};

const diasEntre = (desde, hasta) =>
    Math.round((Date.parse(hasta + 'T12:00:00') - Date.parse(desde + 'T12:00:00')) / 86400000);

// Traduce la fila guardada al estado real de hoy
function estadoMembresia(fila) {
    const hoy = fechaLocal(new Date());
    const r = {
        plan_name: (fila && fila.plan_name) || 'Plan mensual',
        amount: Number((fila && fila.amount) || 0),
        billing_day: Number((fila && fila.billing_day) || 5),
        grace_days: Number((fila && fila.grace_days) != null ? fila.grace_days : 5),
        next_due: (fila && fila.next_due) || null,
        contact: (fila && fila.contact) || '',
        notes: (fila && fila.notes) || '',
        state: 'activa',
        blocked: false,
        days_left: null,
        days_overdue: 0,
        blocks_at: null,
        today: hoy
    };
    if (!fila) return r;

    // Cancelada o bloqueada a mano: manda por sobre las fechas
    if (fila.state === 'cancelada') { r.state = 'cancelada'; r.blocked = true; return r; }
    if (Number(fila.manual_block) === 1) { r.state = 'bloqueada'; r.blocked = true; return r; }

    // Todavía sin configurar: nunca se bloquea, para no dejar a nadie afuera por error
    if (!fila.next_due) { r.state = 'sin_configurar'; return r; }

    const restan = diasEntre(hoy, fila.next_due);
    const limite = sumarDias(fila.next_due, r.grace_days);
    r.days_left = restan;
    r.blocks_at = limite;

    if (restan > 3) r.state = 'activa';
    else if (restan >= 0) r.state = 'por_vencer';
    else if (diasEntre(hoy, limite) >= 0) { r.state = 'vencida'; r.days_overdue = -restan; }
    else { r.state = 'bloqueada'; r.blocked = true; r.days_overdue = -restan; }
    return r;
}

function refrescarMembresia(listo) {
    db.get(`SELECT * FROM membership WHERE id = 1`, [], (err, fila) => {
        membresiaCache = estadoMembresia(err ? null : fila);
        if (typeof listo === 'function') listo(membresiaCache);
    });
}

// Se refresca al arrancar y cada hora (para que el bloqueo entre solo al cambiar el día)
setTimeout(() => refrescarMembresia(), 1500);
setInterval(() => refrescarMembresia(), 60 * 60 * 1000);

// Corta el acceso cuando la membresía está bloqueada.
// El superadmin SIEMPRE entra: es quien tiene que poder desbloquear.
const rutaAbiertaSiempre = (p) =>
    p === '/login' || p.startsWith('/session') || p.startsWith('/membership')
    || p === '/public/membership';

app.use('/api', (req, res, next) => {
    if (rutaAbiertaSiempre(req.path)) return next();
    if (req.user && req.user.role === 'superadmin') return next();
    if (membresiaCache && membresiaCache.blocked) {
        return res.status(403).json({
            success: false,
            membresia_bloqueada: true,
            error: 'El servicio está suspendido por falta de pago de la membresía.'
        });
    }
    next();
});

const sinPermiso = (res) => res.status(403).json({ success: false, error: 'No tienes permiso para esta acción.' });
const soloAdmin = (req, res, next) => (req.user && ['admin', 'superadmin'].includes(req.user.role)) ? next() : sinPermiso(res);
const soloSuper = (req, res, next) => (req.user && req.user.role === 'superadmin') ? next() : sinPermiso(res);
const esBarbero = (req) => req.user && req.user.role === 'barber';

// Un barbero solo puede tocar citas que sean suyas
function verificarCitaPropia(req, res, citaId, seguir) {
    if (!esBarbero(req)) return seguir();
    db.get(`SELECT barber_id FROM appointments WHERE id = ?`, [citaId], (err, fila) => {
        if (err) return fallo(res, err);
        if (!fila) return res.status(404).json({ success: false, error: 'La cita no existe.' });
        if (String(fila.barber_id) !== String(req.user.barber_id)) return sinPermiso(res);
        seguir();
    });
}

// Freno a quien intenta adivinar contraseñas: 10 intentos fallidos = 15 minutos bloqueado
const intentosFallidos = new Map();
const MAX_INTENTOS = 10;
const BLOQUEO_MS = 15 * 60 * 1000;
const ipDe = (req) => req.headers['cf-connecting-ip'] || req.headers['x-real-ip'] || req.ip;
// La cabecera de arriba la puede inventar quien ataca, así que el freno se cuenta
// TAMBIÉN por nombre de usuario: eso no se puede falsificar.
const claveDeFreno = (req) => 'u:' + String((req.body && req.body.username) || '').toLowerCase().trim().slice(0, 40);
// Cada media hora se sueltan los bloqueos viejos para que la memoria no crezca sin fin
setInterval(() => {
    const ahora = Date.now();
    for (const [k, r] of intentosFallidos) if (ahora - r.desde > BLOQUEO_MS) intentosFallidos.delete(k);
}, 30 * 60 * 1000);
function estaBloqueado(ip) {
    const r = intentosFallidos.get(ip);
    if (!r) return false;
    if (Date.now() - r.desde > BLOQUEO_MS) { intentosFallidos.delete(ip); return false; }
    return r.cuenta >= MAX_INTENTOS;
}
function registrarFallo(ip) {
    const r = intentosFallidos.get(ip);
    if (!r || Date.now() - r.desde > BLOQUEO_MS) intentosFallidos.set(ip, { cuenta: 1, desde: Date.now() });
    else r.cuenta++;
}

function crearSesion(userId, cb) {
    const token = crypto.randomBytes(32).toString('hex');
    const ahora = Date.now();
    db.run(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`,
        [hashToken(token), userId, ahora, ahora + DURACION_SESION_MS], (err) => cb(err, token));
}

// Cierra las demás sesiones de un usuario (se usa al cambiar su contraseña)
function cerrarSesionesDe(userId, excepto) {
    if (excepto) db.run(`DELETE FROM sessions WHERE user_id = ? AND token_hash != ?`, [userId, hashToken(excepto)]);
    else db.run(`DELETE FROM sessions WHERE user_id = ?`, [userId]);
}

// =====================================================================
//  AUTENTICACIÓN Y PERFIL
// =====================================================================

const SQL_PERFIL = `SELECT u.id, u.username, u.password, u.role, u.barber_id, COALESCE(b.image, u.image) as image, COALESCE(b.name, u.display_name) as display_name,
                           COALESCE(b.email, u.email) as email, COALESCE(b.phone, u.phone) as phone, b.status as barber_status
                    FROM users u LEFT JOIN barbers b ON u.barber_id = b.id`;

// Deja un teléfono en solo números, para poder compararlos aunque estén escritos
// distinto: "+56 9 1234 5678", "912345678" y "9 1234 5678" son el mismo número.
const soloNumeros = (t) => String(t || '').replace(/\D/g, '');
// Se comparan los últimos 8 dígitos: así da igual si lleva el +56 o el 9 delante.
const colaTelefono = (t) => { const n = soloNumeros(t); return n.length >= 8 ? n.slice(-8) : ''; };

app.post('/api/login', (req, res) => {
    const ip = ipDe(req);
    const porUsuario = claveDeFreno(req);
    // Se frena por IP y también por nombre de usuario: la IP se puede falsificar
    // con una cabecera, el nombre de usuario no.
    if (estaBloqueado(ip) || estaBloqueado(porUsuario)) {
        return res.status(429).json({ success: false, message: 'Demasiados intentos fallidos. Espera 15 minutos e inténtalo de nuevo.' });
    }
    const { username, password } = req.body || {};
    // Antes se comparaba el usuario carácter por carácter: si quedó guardado como
    // "Admin" o con un espacio al final, escribir "admin" no entraba nunca, por
    // mucho que se cambiara la contraseña. Ahora no importan mayúsculas ni espacios.
    const usuarioBuscado = String(username || '').trim();

    // Se puede entrar con el NOMBRE DE USUARIO, con el CORREO o con el TELÉFONO.
    // Se prueba en ese orden y se toma la primera coincidencia.
    const buscarCuenta = (listo) => {
        // 1) Nombre de usuario. El ORDER BY hace que, si hubiera dos cuentas que
        //    solo se diferencian en mayúsculas, gane la que se escribió exacta.
        db.get(`${SQL_PERFIL} WHERE LOWER(TRIM(u.username)) = LOWER(?)
                ORDER BY (TRIM(u.username) = ?) DESC LIMIT 1`,
            [usuarioBuscado, usuarioBuscado], (e1, porNombre) => {
                if (e1) return listo(e1);
                if (porNombre) return listo(null, porNombre);

                // 2) Correo electrónico (el del barbero o el de la cuenta)
                db.all(`${SQL_PERFIL} WHERE LOWER(TRIM(COALESCE(b.email, u.email))) = LOWER(?)`,
                    [usuarioBuscado], (e2, porCorreo) => {
                        if (e2) return listo(e2);
                        // Si dos cuentas comparten el mismo correo no se adivina: se pide el usuario
                        if (porCorreo && porCorreo.length === 1) return listo(null, porCorreo[0]);
                        if (porCorreo && porCorreo.length > 1) return listo(null, null, true);

                        // 3) Teléfono, comparando solo los últimos 8 dígitos
                        const cola = colaTelefono(usuarioBuscado);
                        if (!cola) return listo(null, null);
                        db.all(`${SQL_PERFIL} WHERE COALESCE(b.phone, u.phone) IS NOT NULL
                                AND TRIM(COALESCE(b.phone, u.phone)) <> ''`, [], (e3, todos) => {
                            if (e3) return listo(e3);
                            const calzan = (todos || []).filter(r => colaTelefono(r.phone) === cola);
                            if (calzan.length === 1) return listo(null, calzan[0]);
                            if (calzan.length > 1) return listo(null, null, true);
                            listo(null, null);
                        });
                    });
            });
    };

    buscarCuenta((err, row, ambiguo) => {
        if (err) return fallo(res, err);
        if (ambiguo) {
            registrarFallo(ip);
            return res.status(401).json({ success: false,
                message: 'Ese correo o teléfono lo usan dos cuentas. Entra con tu nombre de usuario.' });
        }
        if (!row || !claveCorrecta(password, row.password)) {
            registrarFallo(ip);
            registrarFallo(porUsuario);
            return res.status(401).json({ success: false, message: 'Credenciales incorrectas' });
        }
        if (row.barber_status === 'inactivo') {
            return res.status(403).json({ success: false, message: 'Este perfil está archivado. Habla con la administración del local.' });
        }
        intentosFallidos.delete(ip);
        intentosFallidos.delete(porUsuario);
        // Si la clave estaba sin cifrar, se cifra en este momento
        if (!String(row.password).startsWith('scrypt$')) {
            db.run(`UPDATE users SET password = ? WHERE id = ?`, [cifrarClave(password), row.id]);
        }
        crearSesion(row.id, (err2, token) => {
            if (err2) return fallo(res, err2);
            res.json({ success: true, token, membresia: membresiaCache || null, role: row.role, username: row.username, barber_id: row.barber_id, image: row.image, display_name: row.display_name, email: row.email, phone: row.phone });
        });
    });
});

// Revisa si la "pulsera" guardada en el navegador sigue siendo válida
app.post('/api/session/validate', (req, res) => {
    db.get(`${SQL_PERFIL} WHERE u.id = ?`, [req.user.user_id], (err, row) => {
        if (err) return res.status(500).json({ valid: false, error: err.message });
        if (!row) return res.status(401).json({ valid: false });
        res.json({ valid: true, success: true, token: req.token, membresia: membresiaCache || null, role: row.role, username: row.username, barber_id: row.barber_id, image: row.image, display_name: row.display_name, email: row.email, phone: row.phone });
    });
});

app.post('/api/logout', (req, res) => {
    db.run(`DELETE FROM sessions WHERE token_hash = ?`, [hashToken(req.token)], () => res.json({ success: true }));
});

// Cada usuario solo puede editar SU propio perfil (se identifica por la pulsera, no por lo que diga el navegador)
const correoValido = (c) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(c || '').trim());

app.put('/api/profile', (req, res) => {
    const { username, password, image, display_name, phone } = req.body || {};
    // El correo se limpia antes de revisarlo: si viene pegado de WhatsApp trae
    // caracteres invisibles que hacen que el correo nunca llegue.
    const email = req.body && req.body.email !== undefined ? correoLimpio(req.body.email) : undefined;
    const yo = req.user;

    if (email !== undefined && String(email).trim() !== '' && !correoValido(email)) {
        return res.status(400).json({ success: false, error: 'El correo no parece válido. Revísalo.' });
    }
    if (phone !== undefined && String(phone).trim() !== '' && String(phone).replace(/\D/g, '').length < 8) {
        return res.status(400).json({ success: false, error: 'El teléfono no parece válido. Incluye el número completo.' });
    }

    const campos = [], valores = [];
    if (username) { campos.push('username=?'); valores.push(username.trim()); }
    if (password) { campos.push('password=?'); valores.push(cifrarClave(password)); }
    if (image !== undefined && !yo.barber_id) { campos.push('image=?'); valores.push(image); }
    if (display_name !== undefined && !yo.barber_id) { campos.push('display_name=?'); valores.push(display_name); }
    // El admin y el superadmin guardan su contacto en su propia cuenta
    if (email !== undefined && !yo.barber_id) { campos.push('email=?'); valores.push(email); }
    if (phone !== undefined && !yo.barber_id) { campos.push('phone=?'); valores.push(String(phone).trim()); }

    const terminar = () => {
        const tareas = [];
        if (image !== undefined && yo.barber_id) {
            tareas.push(new Promise(r => db.run(`UPDATE barbers SET image=? WHERE id=?`, [image, yo.barber_id], () => r())));
        }
        if (display_name !== undefined && yo.barber_id) {
            tareas.push(new Promise(r => db.run(`UPDATE barbers SET name=? WHERE id=?`, [display_name, yo.barber_id], () => r())));
        }
        if (email !== undefined && yo.barber_id) {
            tareas.push(new Promise(r => db.run(`UPDATE barbers SET email=? WHERE id=?`, [email, yo.barber_id], () => r())));
        }
        if (phone !== undefined && yo.barber_id) {
            tareas.push(new Promise(r => db.run(`UPDATE barbers SET phone=? WHERE id=?`, [String(phone).trim(), yo.barber_id], () => r())));
        }
        if (password) cerrarSesionesDe(yo.user_id, req.token);
        Promise.all(tareas).then(() => res.json({ success: true, display_name, email, phone }));
    };

    if (!campos.length) return terminar();
    valores.push(yo.user_id);
    db.run(`UPDATE users SET ${campos.join(', ')} WHERE id=?`, valores, (err) => {
        if (err) return res.status(500).json({ success: false, error: 'Ese nombre de usuario ya está ocupado.' });
        terminar();
    });
});

// =====================================================================
//  RUTAS EXCLUSIVAS DE SUPERADMIN
// =====================================================================

app.get('/api/users/admins', soloSuper, (req, res) => {
    db.all(`SELECT id, username, role FROM users WHERE role = 'admin'`, [], (err, rows) => {
        if (err) return fallo(res, err);
        res.json(rows || []);
    });
});

app.put('/api/users/admins/:id/password', soloSuper, (req, res) => {
    if (!req.body || !req.body.password) return res.status(400).json({ success: false, error: 'Falta la nueva contraseña.' });
    db.run(`UPDATE users SET password = ? WHERE id = ? AND role = 'admin'`, [cifrarClave(req.body.password), req.params.id], function (err) {
        if (err) return fallo(res, err);
        if (this.changes === 0) return res.status(404).json({ success: false, error: 'Ese administrador ya no existe.' });
        cerrarSesionesDe(req.params.id);
        res.json({ success: true });
    });
});

app.put('/api/users/barbers/:id/password', soloAdmin, (req, res) => {
    if (!req.body || !req.body.password) return res.status(400).json({ success: false, error: 'Falta la nueva contraseña.' });
    if (String(req.body.password).length < 4) return res.status(400).json({ success: false, error: 'La contraseña debe tener al menos 4 caracteres.' });
    db.run(`UPDATE users SET password = ? WHERE barber_id = ?`, [cifrarClave(req.body.password), req.params.id], function (err) {
        if (err) return fallo(res, err);
        if (this.changes === 0) {
            return res.status(404).json({ success: false, error: 'Este profesional no tiene cuenta para entrar al panel. Edita su ficha y ponle un nombre de usuario y una contraseña.' });
        }
        db.run(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE barber_id = ?)`, [req.params.id]);
        res.json({ success: true });
    });
});

// =====================================================================
//  CATEGORÍAS
// =====================================================================

app.get('/api/categories', (req, res) => {
    db.all(`SELECT * FROM categories ORDER BY id`, [], (err, rows) => {
        if (err) return fallo(res, err);
        res.json(rows || []);
    });
});

app.post('/api/categories', soloAdmin, (req, res) => {
    db.run(`INSERT INTO categories (name) VALUES (?)`, [req.body.name], function (err) {
        if (err) return fallo(res, err);
        res.json({ success: true, id: this.lastID });
    });
});

app.put('/api/categories/:id', soloAdmin, (req, res) => {
    db.run(`UPDATE categories SET name=? WHERE id=?`, [req.body.name, req.params.id], (err) => {
        if (err) return fallo(res, err);
        res.json({ success: true });
    });
});

app.delete('/api/categories/:id', soloAdmin, (req, res) => {
    db.run(`DELETE FROM categories WHERE id=?`, [req.params.id], (err) => {
        if (err) return fallo(res, err);
        res.json({ success: true });
    });
});

// =====================================================================
//  SERVICIOS
// =====================================================================

app.get('/api/services', (req, res) => {
    db.all(`SELECT * FROM services ORDER BY sort_order ASC, id ASC`, [], (err, rows) => {
        if (err) return fallo(res, err);
        res.json(rows || []);
    });
});

app.post('/api/services', soloAdmin, (req, res) => {
    const { category_id, name, duration, price, image, description } = req.body;
    db.run(`INSERT INTO services (category_id, name, duration, price, image, description) VALUES (?, ?, ?, ?, ?, ?)`,
        [category_id, name, duration, price, image, description], function (err) {
            if (err) return fallo(res, err);
            res.json({ success: true, id: this.lastID });
        });
});

app.put('/api/services/reorder', soloAdmin, (req, res) => {
    const { orderedIds } = req.body;
    if (!orderedIds || orderedIds.length === 0) return res.json({ success: true });
    let completados = 0, huboError = null;
    orderedIds.forEach((id, index) => {
        db.run(`UPDATE services SET sort_order = ? WHERE id = ?`, [index, id], (err) => {
            if (err) huboError = err;
            completados++;
            if (completados === orderedIds.length) {
                if (huboError) return fallo(res, huboError);
                res.json({ success: true });
            }
        });
    });
});

app.put('/api/services/:id', soloAdmin, (req, res) => {
    const { category_id, name, duration, price, image, description } = req.body;
    db.run(`UPDATE services SET category_id=?, name=?, duration=?, price=?, image=?, description=? WHERE id=?`,
        [category_id, name, duration, price, image, description, req.params.id], (err) => {
            if (err) return fallo(res, err);
            res.json({ success: true });
        });
});

app.delete('/api/services/:id', soloAdmin, (req, res) => {
    db.run(`DELETE FROM services WHERE id=?`, [req.params.id], (err) => {
        if (err) return fallo(res, err);
        res.json({ success: true });
    });
});

// =====================================================================
//  MODALIDADES DE TRABAJO
// =====================================================================

app.get('/api/modalities', (req, res) => {
    db.all(`SELECT * FROM modalities ORDER BY id`, [], (err, rows) => {
        if (err) return fallo(res, err);
        res.json(rows || []);
    });
});

app.post('/api/modalities', soloAdmin, (req, res) => {
    db.run(`INSERT INTO modalities (name, shop_cut) VALUES (?, ?)`, [req.body.name, req.body.shop_cut], function (err) {
        if (err) return fallo(res, err);
        res.json({ success: true, id: this.lastID });
    });
});

app.put('/api/modalities/:id', soloAdmin, (req, res) => {
    db.run(`UPDATE modalities SET name=?, shop_cut=? WHERE id=?`, [req.body.name, req.body.shop_cut, req.params.id], (err) => {
        if (err) return fallo(res, err);
        res.json({ success: true });
    });
});

app.delete('/api/modalities/:id', soloAdmin, (req, res) => {
    db.run(`DELETE FROM modalities WHERE id=?`, [req.params.id], (err) => {
        if (err) return fallo(res, err);
        res.json({ success: true });
    });
});

// =====================================================================
//  BARBEROS
// =====================================================================

app.get('/api/barbers', (req, res) => {
    // Por defecto solo los que están trabajando. El panel pide los archivados aparte.
    const incluirArchivados = req.user && ['admin', 'superadmin'].includes(req.user.role) && req.query.archivados === '1';
    const filtro = incluirArchivados ? '' : ` WHERE IFNULL(status, 'activo') != 'inactivo'`;
    // Se agrega el nombre de usuario para que el panel lo pueda mostrar al editar.
    // Sin esto, el campo salía vacío y al guardar se borraba la cuenta.
    db.all(`SELECT b.*, (SELECT username FROM users u WHERE u.barber_id = b.id) as username
            FROM barbers b${filtro} ORDER BY IFNULL(b.status, 'activo') = 'inactivo', b.id`, [], (err, rows) => {
        if (err) return fallo(res, err);
        res.json((rows || []).map(r => {
            const b = { ...r, horario: leerHorario(r.schedule_config) };
            // Contacto y modalidad son datos internos. En cambio allowed_services
            // (qué servicios hace cada barbero) SÍ tiene que viajar: es lo que usa
            // la página de reservas para no ofrecer un servicio que el barbero no hace.
            if (!req.user) {
                delete b.email; delete b.phone; delete b.contract_type;
                delete b.status; delete b.username;
                delete b.arriendo_desde; delete b.arriendo_dia; delete b.arriendo_monto;
            }
            return b;
        }));
    });
});

// Elegir el color de un barbero: sin repetir. El admin puede cambiar cualquiera; el barbero solo el suyo.
app.put('/api/barbers/:id/color', (req, res) => {
    if (esBarbero(req) && String(req.user.barber_id) !== String(req.params.id)) return sinPermiso(res);
    const color = String((req.body && req.body.color) || '').toLowerCase();
    if (!PALETA_BARBEROS.includes(color)) return res.status(400).json({ success: false, error: 'Ese color no está en la paleta.' });
    db.get(`SELECT name FROM barbers WHERE LOWER(color) = ? AND id != ?`, [color, req.params.id], (err, otro) => {
        if (err) return fallo(res, err);
        if (otro) return res.status(409).json({ success: false, error: `Ese color ya lo usa ${otro.name}.` });
        db.run(`UPDATE barbers SET color = ? WHERE id = ?`, [color, req.params.id], function (err2) {
            if (err2) return fallo(res, err2);
            if (this.changes === 0) return res.status(404).json({ success: false, error: 'El barbero no existe.' });
            res.json({ success: true, color });
        });
    });
});

app.get('/api/barbers/paleta', (req, res) => res.json(PALETA_BARBEROS));

// Guardar el horario de un barbero: el admin puede editar cualquiera; el barbero solo el suyo
app.put('/api/barbers/:id/horario', (req, res) => {
    if (esBarbero(req) && String(req.user.barber_id) !== String(req.params.id)) return sinPermiso(res);
    const h = normalizarHorario(req.body);
    if (!h) return res.status(400).json({ success: false, error: 'Horario inválido. Revisa los días, las horas y la duración del bloque.' });
    db.run(`UPDATE barbers SET schedule_config = ?, schedule = ? WHERE id = ?`,
        [JSON.stringify(h), resumenHorario(h), req.params.id], function (err) {
            if (err) return fallo(res, err);
            if (this.changes === 0) return res.status(404).json({ success: false, error: 'El barbero no existe.' });
            res.json({ success: true, horario: h });
        });
});

// Lee el día y el monto de arriendo propios que vienen del panel.
// En blanco significa "usar el del local", y se guarda vacío a propósito:
// así, si mañana cambia el arriendo general, ese barbero lo sigue.
function leerArriendoPropio(cuerpo) {
    const salida = { dia: null, monto: null, tocaDia: false, tocaMonto: false, error: null };
    const c = cuerpo || {};

    if (c.arriendo_dia !== undefined) {
        salida.tocaDia = true;
        const t = String(c.arriendo_dia).trim();
        if (t !== '') {
            const n = Number(t);
            if (!Number.isInteger(n) || n < 0 || n > 6) {
                salida.error = 'El día de cobro del arriendo no es válido.';
                return salida;
            }
            salida.dia = n;
        }
    }

    if (c.arriendo_monto !== undefined) {
        salida.tocaMonto = true;
        const t = String(c.arriendo_monto).trim();
        if (t !== '') {
            const n = Number(t);
            if (!isFinite(n) || n < 0) {
                salida.error = 'El arriendo de ese barbero debe ser un monto válido.';
                return salida;
            }
            salida.monto = n;
        }
    }
    return salida;
}

app.post('/api/barbers', soloAdmin, (req, res) => {
    const { name, specialty, schedule, contract_type, image, allowed_services, email, phone } = req.body;
    const usuario = String(req.body.username || '').trim();
    const clave = String(req.body.password || '');

    if (!String(name || '').trim()) return res.status(400).json({ success: false, error: 'Escribe el nombre del profesional.' });
    if (!usuario) return res.status(400).json({ success: false, error: 'Escribe el nombre de usuario con el que va a entrar.' });
    if (clave.length < 4) return res.status(400).json({ success: false, error: 'La contraseña debe tener al menos 4 caracteres.' });

    // El usuario se revisa ANTES de crear nada. Si no, quedaba un barbero sin
    // cuenta de acceso, y después no había forma de que entrara al panel.
    db.get(`SELECT id FROM users WHERE LOWER(username) = LOWER(?)`, [usuario], (errU, ocupado) => {
        if (errU) return fallo(res, errU);
        if (ocupado) return res.status(409).json({ success: false, error: `El usuario "${usuario}" ya está ocupado. Elige otro.` });

        // Si no se indica desde cuándo paga arriendo, se empieza a cobrar desde hoy.
        // Antes se le cobraban todas las semanas anteriores del local.
        const desdeArr = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body.arriendo_desde || ''))
            ? req.body.arriendo_desde : fechaLocal(new Date());

        const arr = leerArriendoPropio(req.body);
        if (arr.error) return res.status(400).json({ success: false, error: arr.error });

        db.run(`INSERT INTO barbers (name, specialty, schedule, contract_type, image, allowed_services, email, phone, arriendo_desde, arriendo_dia, arriendo_monto) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [name, specialty, schedule, contract_type, image, allowed_services, correoLimpio(email), (phone || '').trim(),
             desdeArr, arr.tocaDia ? arr.dia : null, arr.tocaMonto ? arr.monto : null], function (err) {
                if (err) return fallo(res, err);
                const barberId = this.lastID;
                db.run(`INSERT INTO users (username, password, role, barber_id) VALUES (?, ?, 'barber', ?)`,
                    [usuario, cifrarClave(clave), barberId], (err2) => {
                        asignarColoresFaltantes();
                        if (err2) {
                            // Si por lo que sea falla la cuenta, no se deja el barbero a medias
                            db.run(`DELETE FROM barbers WHERE id = ?`, [barberId]);
                            return res.status(500).json({ success: false, error: 'No se pudo crear la cuenta de acceso. Intenta con otro nombre de usuario.' });
                        }
                        res.json({ success: true, id: barberId });
                    });
            });
    });
});

app.put('/api/barbers/:id', soloAdmin, (req, res) => {
    const { name, specialty, schedule, contract_type, username, password, image, allowed_services, email, phone } = req.body;

    // Una fecha mal escrita aquí dejaría el arriendo sin generarse: si no viene
    // con la forma correcta, se conserva la que ya estaba guardada.
    const desdeArr = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body.arriendo_desde || ''))
        ? req.body.arriendo_desde : null;

    const arr = leerArriendoPropio(req.body);
    if (arr.error) return res.status(400).json({ success: false, error: arr.error });

    // El día y el monto propios sí se pueden dejar en blanco a propósito
    // (significa "usar el del local"), así que no van con COALESCE.
    const extra = [];
    const vExtra = [];
    if (arr.tocaDia) { extra.push('arriendo_dia=?'); vExtra.push(arr.dia); }
    if (arr.tocaMonto) { extra.push('arriendo_monto=?'); vExtra.push(arr.monto); }

    db.run(`UPDATE barbers SET name=?, specialty=?, schedule=?, contract_type=?, image=?, allowed_services=?,
            email=COALESCE(?, email), phone=COALESCE(?, phone), arriendo_desde=COALESCE(?, arriendo_desde)
            ${extra.length ? ', ' + extra.join(', ') : ''} WHERE id=?`,
        [name, specialty, schedule, contract_type, image, allowed_services,
         email === undefined ? null : correoLimpio(email), phone === undefined ? null : String(phone).trim(),
         desdeArr, ...vExtra, req.params.id], (err) => {
            if (err) return fallo(res, err);
            // Un usuario en blanco NO se guarda: antes esto dejaba al barbero sin
            // nombre de usuario y ya no podía entrar nunca más.
            const usuario = String(username === undefined || username === null ? '' : username).trim();
            const clave = String(password || '');

            db.get(`SELECT id, username FROM users WHERE barber_id = ?`, [req.params.id], (errU, cuenta) => {
                if (errU) return fallo(res, errU);

                // Caso raro pero real: barberos antiguos que quedaron sin cuenta de acceso.
                // Aquí se les crea, en vez de guardar en silencio y que nunca puedan entrar.
                if (!cuenta) {
                    if (!usuario || clave.length < 4) {
                        return res.status(400).json({ success: false,
                            error: 'Este profesional no tiene cuenta para entrar al panel. Escríbele un nombre de usuario y una contraseña (mínimo 4 caracteres) para creársela.' });
                    }
                    return db.get(`SELECT id FROM users WHERE LOWER(username) = LOWER(?)`, [usuario], (e2, ocupado) => {
                        if (e2) return fallo(res, e2);
                        if (ocupado) return res.status(409).json({ success: false, error: `El usuario "${usuario}" ya está ocupado. Elige otro.` });
                        db.run(`INSERT INTO users (username, password, role, barber_id) VALUES (?, ?, 'barber', ?)`,
                            [usuario, cifrarClave(clave), req.params.id], (e3) => {
                                if (e3) return fallo(res, e3);
                                res.json({ success: true, cuenta_creada: true });
                            });
                    });
                }

                const campos = [], valores = [];
                if (usuario) { campos.push('username=?'); valores.push(usuario); }
                if (clave) { campos.push('password=?'); valores.push(cifrarClave(clave)); }
                if (!campos.length) return res.json({ success: true });
                valores.push(req.params.id);

                db.run(`UPDATE users SET ${campos.join(', ')} WHERE barber_id=?`, valores, (err2) => {
                    if (err2) return res.status(409).json({ success: false, error: 'Ese nombre de usuario ya está ocupado por otra persona.' });
                    if (clave) db.run(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE barber_id = ?)`, [req.params.id]);
                    res.json({ success: true });
                });
            });
        });
});

// Cuántas ventas y cuánta deuda tiene un barbero: define si se puede borrar o hay que archivarlo
app.get('/api/barbers/:id/historial', soloAdmin, (req, res) => {
    const id = req.params.id;
    db.get(`SELECT COUNT(*) as atendidas,
            COALESCE(SUM(${SQL_MONTO}), 0) as vendido
            FROM appointments a WHERE a.barber_id = ? AND a.status = 'atendida'`, [id], (err, row) => {
        if (err) return fallo(res, err);
        db.get(`SELECT COALESCE(SUM(CASE WHEN kind='cargo' THEN amount ELSE -amount END), 0) as saldo
                FROM ledger WHERE barber_id = ?`, [id], (err2, led) => {
            if (err2) return fallo(res, err2);
            const atendidas = (row && row.atendidas) || 0;
            res.json({
                atendidas,
                vendido: (row && row.vendido) || 0,
                saldo: (led && led.saldo) || 0,
                puede_borrarse: atendidas === 0
            });
        });
    });
});

// Volver a activar a un barbero archivado
app.put('/api/barbers/:id/reactivar', soloAdmin, (req, res) => {
    db.run(`UPDATE barbers SET status = 'activo' WHERE id = ?`, [req.params.id], function (err) {
        if (err) return fallo(res, err);
        if (this.changes === 0) return res.status(404).json({ success: false, error: 'El barbero no existe.' });
        generarArriendos(() => res.json({ success: true }));
    });
});

// Eliminar un barbero.
//  - Si nunca atendió a nadie, se borra de verdad (típico de un perfil de prueba).
//  - Si ya tiene ventas, se ARCHIVA: desaparece de la agenda y del portal,
//    pero su nombre y sus ventas siguen intactos en los reportes.
//  - Con ?forzar=1 se borra igual, junto con todo su historial.
app.delete('/api/barbers/:id', soloAdmin, (req, res) => {
    const id = req.params.id;
    const forzar = req.query.forzar === '1';

    const borrarDeVerdad = (conHistorial) => {
        db.run(`DELETE FROM barbers WHERE id=?`, [id], (err) => {
            if (err) return fallo(res, err);
            db.run(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE barber_id = ?)`, [id]);
            db.run(`DELETE FROM appointments WHERE barber_id = ?`, [id]);
            db.run(`DELETE FROM ledger WHERE barber_id = ?`, [id]);
            db.run(`DELETE FROM arriendo_omitido WHERE barber_id = ?`, [id]);
            db.run(`DELETE FROM users WHERE barber_id=?`, [id], (err2) => {
                if (err2) return fallo(res, err2);
                res.json({ success: true, accion: 'eliminado', historial_borrado: conHistorial });
            });
        });
    };

    db.get(`SELECT COUNT(*) as atendidas FROM appointments WHERE barber_id = ? AND status = 'atendida'`, [id], (err, row) => {
        if (err) return fallo(res, err);
        const atendidas = (row && row.atendidas) || 0;

        if (atendidas === 0 || forzar) return borrarDeVerdad(atendidas > 0);

        // Tiene ventas: se archiva para no perder el historial
        db.run(`UPDATE barbers SET status = 'inactivo' WHERE id = ?`, [id], function (err2) {
            if (err2) return fallo(res, err2);
            if (this.changes === 0) return res.status(404).json({ success: false, error: 'El barbero no existe.' });
            db.run(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE barber_id = ?)`, [id]);
            // Sus reservas futuras se liberan; las atendidas quedan como historial
            db.run(`DELETE FROM appointments WHERE barber_id = ? AND status != 'atendida'`, [id], function (err3) {
                if (err3) return fallo(res, err3);
                res.json({ success: true, accion: 'archivado', atendidas, reservas_liberadas: this.changes });
            });
        });
    });
});

// --- Registros sueltos: citas de barberos que ya no existen ---
const SQL_HUERFANAS = `SELECT a.id, a.date, a.time, a.status, c.name as client_name
                       FROM appointments a
                       LEFT JOIN clients c ON c.id = a.client_id
                       WHERE a.barber_id IS NULL
                          OR a.barber_id NOT IN (SELECT id FROM barbers)`;

app.get('/api/appointments/huerfanas', soloAdmin, (req, res) => {
    db.all(SQL_HUERFANAS + ` ORDER BY a.date DESC LIMIT 200`, [], (err, rows) => {
        if (err) return fallo(res, err);
        res.json({ total: (rows || []).length, citas: rows || [] });
    });
});

app.delete('/api/appointments/huerfanas', soloAdmin, (req, res) => {
    db.run(`DELETE FROM appointments
            WHERE barber_id IS NULL OR barber_id NOT IN (SELECT id FROM barbers)`, [], function (err) {
        if (err) return fallo(res, err);
        res.json({ success: true, eliminadas: this.changes });
    });
});

// =====================================================================
//  CLIENTES (con fusión inteligente)
// =====================================================================

app.get('/api/clients', (req, res) => {
    // El barbero necesita la lista para agendar, pero las notas internas del
    // local no le corresponden: se las quitamos.
    const columnas = esBarbero(req) ? 'id, name, phone, email, no_show_count' : '*';
    db.all(`SELECT ${columnas} FROM clients ORDER BY name`, [], (err, rows) => {
        if (err) return fallo(res, err);
        // Bloqueado por inasistencias o porque su teléfono o correo está en la lista negra
        estadosDeBloqueo(rows || [], (estados) => res.json((rows || []).map((c, i) => {
            const e = estados[i];
            const fila = { ...c, bloqueado: e.bloqueado };
            if (!esBarbero(req) && e.bloqueado) {
                fila.bloqueo = e.fila ? { origen: e.fila.origen, motivo: e.fila.motivo, por: e.fila.por, fecha: e.fila.creado_en }
                    : { origen: 'strikes', motivo: `${CONFIG.STRIKES_PARA_BLOQUEO} inasistencias` };
            }
            return fila;
        })));
    });
});

app.post('/api/clients', (req, res) => {
    const { name, phone, email, notes } = req.body;
    // El nombre se guarda con mayúscula inicial y el teléfono en formato chileno,
    // sin importar cómo lo hayan escrito.
    const n = nombrePropio(textoSeguro(name, 80));
    const p = telefonoChile(phone);
    const e = correoLimpio(email);

    db.get(`SELECT * FROM clients WHERE
        (LOWER(name) = LOWER(?) AND phone = ? AND phone != '') OR
        (LOWER(name) = LOWER(?) AND email = ? AND email != '') OR
        (phone = ? AND email = ? AND phone != '' AND email != '')`,
        [n, p, n, e, p, e], (err, row) => {
            if (err) return fallo(res, err);
            if (row) {
                const finalPhone = row.phone || p;
                const finalEmail = row.email || e;
                const finalNotes = row.notes ? (notes && !row.notes.includes(notes) ? row.notes + ' | ' + notes : row.notes) : (notes || '');
                db.run(`UPDATE clients SET phone = ?, email = ?, notes = ? WHERE id = ?`, [finalPhone, finalEmail, finalNotes, row.id], (err2) => {
                    if (err2) return fallo(res, err2);
                    res.json({ success: true, id: row.id });
                });
            } else {
                db.run(`INSERT INTO clients (name, phone, email, notes) VALUES (?, ?, ?, ?)`, [n, p, e, notes], function (err2) {
                    if (err2) return fallo(res, err2);
                    res.json({ success: true, id: this.lastID });
                });
            }
        });
});

app.put('/api/clients/:id', soloAdmin, (req, res) => {
    const { name, phone, email, notes } = req.body;
    db.run(`UPDATE clients SET name=?, phone=?, email=?, notes=? WHERE id=?`,
        [nombrePropio(textoSeguro(name, 80)), telefonoChile(phone),
         correoLimpio(email), notes, req.params.id], (err) => {
        if (err) return fallo(res, err);
        res.json({ success: true });
    });
});

app.delete('/api/clients/:id', soloAdmin, (req, res) => {
    db.run(`DELETE FROM clients WHERE id=?`, [req.params.id], (err) => {
        if (err) return fallo(res, err);
        res.json({ success: true });
    });
});

// =====================================================================
//  LISTA NEGRA ESTRICTA
//  Un cliente bloqueado (por inasistencias, por el admin o por un barbero)
//  deja bloqueados su TELÉFONO y su CORREO. Al reservar por la web basta con
//  que coincida uno de los dos. Si coincide uno y el otro es nuevo, el nuevo
//  también queda bloqueado ("contagio"): así no sirve cambiar solo el correo.
//  Bloquea: admin y barberos (estos, desde una cita suya). Desbloquea: solo admin.
// =====================================================================

// Teléfono: los últimos 8 dígitos (igual escrito como +569..., 9..., 56 9...)
const claveTelefono = (t) => { const n = soloNumeros(t); return n.length >= 8 ? n.slice(-8) : ''; };

// Correo: en minúsculas y sin el "+algo" (juan+2@x.cl llega al mismo buzón que juan@x.cl).
// En Gmail además los puntos no cuentan: juan.perez@gmail.com = juanperez@gmail.com.
function claveCorreo(c) {
    const m = correoLimpio(c).match(/^([^@\s]+)@([^@\s]+\.[^@\s]+)$/);
    if (!m) return '';
    let usuario = m[1].split('+')[0];
    let dominio = m[2];
    if (dominio === 'googlemail.com') dominio = 'gmail.com';
    if (dominio === 'gmail.com') usuario = usuario.replace(/\./g, '');
    return usuario ? `${usuario}@${dominio}` : '';
}

const MENSAJE_BLOQUEADO = 'No es posible reservar con estos datos. Si crees que es un error, comunícate con el local por WhatsApp.';

// Agrega el teléfono y el correo a la lista (si ya estaban, no hace nada)
function agregarAListaNegra({ telefono, correo, client_id, origen, motivo, por }, listo) {
    const datos = [['telefono', claveTelefono(telefono)], ['correo', claveCorreo(correo)]].filter(d => d[1]);
    let faltan = datos.length;
    if (!faltan) return listo && listo();
    datos.forEach(([tipo, valor]) => {
        db.run(`INSERT OR IGNORE INTO lista_negra (tipo, valor, client_id, origen, motivo, por, creado_en) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [tipo, valor, client_id || null, origen || null, motivo ? String(motivo).slice(0, 200) : null, por || null, Date.now()],
            () => { if (--faltan === 0 && listo) listo(); });
    });
}

// ¿El teléfono o el correo están en la lista? Devuelve la fila encontrada o null
function buscarEnListaNegra(telefono, correo, listo) {
    const t = claveTelefono(telefono), c = claveCorreo(correo);
    if (!t && !c) return listo(null, null);
    db.get(`SELECT * FROM lista_negra WHERE (tipo = 'telefono' AND valor = ?) OR (tipo = 'correo' AND valor = ?) ORDER BY id LIMIT 1`,
        [t || '-', c || '-'], listo);
}

// Revisa a quien quiere reservar. Si está bloqueado, deja bloqueado también el
// dato nuevo que trajo y responde que no. Si no, sigue.
function filtroListaNegra(res, telefono, correo, seguir) {
    buscarEnListaNegra(telefono, correo, (err, fila) => {
        if (err) return fallo(res, err);
        if (!fila) return seguir();
        agregarAListaNegra({ telefono, correo, client_id: fila.client_id, origen: 'contagio',
            motivo: 'Intentó reservar con un dato de un cliente bloqueado' }, () => {
            res.status(403).json({ success: false, bloqueado: true, message: MENSAJE_BLOQUEADO });
        });
    });
}

// Todo cliente con las inasistencias del tope queda con sus datos en la lista
function sincronizarListaNegra(listo) {
    db.all(`SELECT id, phone, email FROM clients WHERE COALESCE(no_show_count, 0) >= ?`, [CONFIG.STRIKES_PARA_BLOQUEO], (err, filas) => {
        let faltan = (filas || []).length;
        if (err || !faltan) return listo && listo();
        filas.forEach(c => agregarAListaNegra({ telefono: c.phone, correo: c.email, client_id: c.id, origen: 'strikes',
            motivo: `${CONFIG.STRIKES_PARA_BLOQUEO} inasistencias` }, () => { if (--faltan === 0 && listo) listo(); }));
    });
}

function bloquearCliente(clientId, { origen, motivo, por }, listo) {
    db.get(`SELECT id, phone, email FROM clients WHERE id = ?`, [clientId], (err, c) => {
        if (err || !c) return listo(err || new Error('Cliente no encontrado'));
        db.run(`UPDATE clients SET no_show_count = MAX(COALESCE(no_show_count, 0), ?) WHERE id = ?`, [CONFIG.STRIKES_PARA_BLOQUEO, c.id], () => {
            agregarAListaNegra({ telefono: c.phone, correo: c.email, client_id: c.id, origen, motivo, por }, () => listo(null, c));
        });
    });
}

// Quita el bloqueo de la ficha y de sus datos. Si un dato también es de OTRO
// cliente que sigue bloqueado, ese dato vuelve a quedar en la lista.
function desbloquearCliente(clientId, listo) {
    db.get(`SELECT id, phone, email FROM clients WHERE id = ?`, [clientId], (err, c) => {
        if (err || !c) return listo(err || new Error('Cliente no encontrado'));
        db.run(`UPDATE clients SET no_show_count = 0 WHERE id = ?`, [c.id], () => {
            db.run(`DELETE FROM lista_negra WHERE client_id = ? OR (tipo = 'telefono' AND valor = ?) OR (tipo = 'correo' AND valor = ?)`,
                [c.id, claveTelefono(c.phone) || '-', claveCorreo(c.email) || '-'], () => sincronizarListaNegra(() => listo(null, c)));
        });
    });
}

// Estado de bloqueo de cada cliente, para la lista del panel
function estadosDeBloqueo(clientes, listo) {
    db.all(`SELECT * FROM lista_negra`, [], (err, filas) => {
        const porDato = new Map((filas || []).map(f => [f.tipo + ':' + f.valor, f]));
        listo(clientes.map(c => {
            const fila = porDato.get('telefono:' + claveTelefono(c.phone)) || porDato.get('correo:' + claveCorreo(c.email));
            const porStrikes = Number(c.no_show_count || 0) >= CONFIG.STRIKES_PARA_BLOQUEO;
            return { bloqueado: porStrikes || !!fila, fila: fila || null };
        }));
    });
}

app.patch('/api/clients/:id/toggle-block', soloAdmin, (req, res) => {
    const { id } = req.params;
    db.get(`SELECT id, phone, email, no_show_count FROM clients WHERE id = ?`, [id], (err, row) => {
        if (err) return fallo(res, err);
        if (!row) return res.status(404).json({ success: false, message: 'Cliente no encontrado' });
        estadosDeBloqueo([row], ([estado]) => {
            if (estado.bloqueado) {
                desbloquearCliente(row.id, (err2) => {
                    if (err2) return fallo(res, err2);
                    // Puede seguir bloqueado si su teléfono o correo es de otro cliente bloqueado
                    estadosDeBloqueo([{ ...row, no_show_count: 0 }], ([despues]) => res.json({ success: true, isBlocked: despues.bloqueado,
                        aviso: despues.bloqueado ? 'Su teléfono o correo también es de otro cliente que sigue bloqueado.' : undefined }));
                });
            } else {
                const motivo = textoSeguro((req.body || {}).motivo, 200) || 'Bloqueado por el admin';
                bloquearCliente(row.id, { origen: 'admin', motivo, por: req.user.username }, (err2) => {
                    if (err2) return fallo(res, err2);
                    res.json({ success: true, isBlocked: true });
                });
            }
        });
    });
});

// El barbero (o el admin) bloquea al cliente de una cita. Ej: reservó con datos
// de otra persona. Puede cancelar de paso sus horas que vienen.
app.post('/api/appointments/:id/bloquear-cliente', (req, res) => {
    const motivo = textoSeguro((req.body || {}).motivo, 200);
    if (motivo.length < 3) return res.status(400).json({ success: false, error: 'Escribe el motivo del bloqueo.' });
    verificarCitaPropia(req, res, req.params.id, () => {
        db.get(`SELECT id, client_id, barber_id FROM appointments WHERE id = ?`, [req.params.id], (err, cita) => {
            if (err) return fallo(res, err);
            if (!cita || !cita.client_id) return res.status(400).json({ success: false, error: 'Esta hora no tiene un cliente.' });
            bloquearCliente(cita.client_id, { origen: esBarbero(req) ? 'barbero' : 'admin', motivo, por: req.user.username }, (err2, cliente) => {
                if (err2) return fallo(res, err2);
                if (!(req.body || {}).cancelar_horas) return res.json({ success: true, canceladas: 0 });
                // El barbero solo cancela horas suyas; el admin, todas las que vienen
                const soloSuyas = esBarbero(req) ? ' AND barber_id = ?' : '';
                const params = [cliente.id, fechaLocal(new Date())].concat(esBarbero(req) ? [req.user.barber_id] : []);
                db.run(`UPDATE appointments SET status = 'cancelada' WHERE client_id = ? AND date >= ?
                        AND status IN ('pendiente', 'confirmada')${soloSuyas}`, params, function (err3) {
                    if (err3) return fallo(res, err3);
                    res.json({ success: true, canceladas: this.changes });
                });
            });
        });
    });
});

// =====================================================================
//  AJUSTES DEL LOCAL
// =====================================================================

app.get('/api/settings', soloAdmin, (req, res) => {
    leerAjustes((a) => res.json(a));
});

app.put('/api/settings', soloAdmin, (req, res) => {
    const permitidos = ['arriendo_semanal', 'arriendo_dia', 'arriendo_desde'];
    const cambios = Object.entries(req.body || {}).filter(([k]) => permitidos.includes(k));
    if (!cambios.length) return res.status(400).json({ success: false, error: 'No hay ajustes para guardar.' });

    const monto = Number((req.body || {}).arriendo_semanal);
    if (req.body.arriendo_semanal !== undefined && (!isFinite(monto) || monto < 0)) {
        return res.status(400).json({ success: false, error: 'El arriendo debe ser un monto válido.' });
    }
    // Si aquí entra una fecha inválida, el cobro del arriendo deja de generarse
    // para siempre y sin avisar. Por eso se revisa el formato antes de guardar.
    if (req.body.arriendo_desde !== undefined
        && !/^\d{4}-\d{2}-\d{2}$/.test(String(req.body.arriendo_desde))) {
        return res.status(400).json({ success: false, error: 'La fecha de inicio del arriendo no es válida.' });
    }
    const diaArr = Number((req.body || {}).arriendo_dia);
    if (req.body.arriendo_dia !== undefined && (!isFinite(diaArr) || diaArr < 0 || diaArr > 6)) {
        return res.status(400).json({ success: false, error: 'El día de cobro debe ir de domingo (0) a sábado (6).' });
    }

    db.serialize(() => {
        cambios.forEach(([k, v]) => db.run(`INSERT OR REPLACE INTO settings (clave, valor) VALUES (?, ?)`, [k, String(v)]));
        generarArriendos(() => res.json({ success: true }));
    });
});

// =====================================================================
//  CONSUMIBLES (bebestibles y regalos al cliente)
// =====================================================================

app.get('/api/consumables', (req, res) => {
    db.all(`SELECT * FROM consumables WHERE active = 1 ORDER BY name`, [], (err, rows) => {
        if (err) return fallo(res, err);
        res.json(rows || []);
    });
});

app.post('/api/consumables', soloAdmin, (req, res) => {
    const { name, price } = req.body || {};
    if (!name || !String(name).trim()) return res.status(400).json({ success: false, error: 'Falta el nombre.' });
    db.run(`INSERT INTO consumables (name, price, active) VALUES (?, ?, 1)`,
        [String(name).trim(), Number(price) || 0], function (err) {
            if (err) return fallo(res, err);
            res.json({ success: true, id: this.lastID });
        });
});

app.put('/api/consumables/:id', soloAdmin, (req, res) => {
    const { name, price } = req.body || {};
    db.run(`UPDATE consumables SET name = ?, price = ? WHERE id = ?`,
        [String(name || '').trim(), Number(price) || 0, req.params.id], (err) => {
            if (err) return fallo(res, err);
            res.json({ success: true });
        });
});

// No se borra del todo: se desactiva, para no perder el historial de consumos
app.delete('/api/consumables/:id', soloAdmin, (req, res) => {
    db.run(`UPDATE consumables SET active = 0 WHERE id = ?`, [req.params.id], (err) => {
        if (err) return fallo(res, err);
        res.json({ success: true });
    });
});

// =====================================================================
//  CUENTA CORRIENTE DE LOS BARBEROS QUE ARRIENDAN
// =====================================================================

app.get('/api/ledger', (req, res) => {
    const pedido = esBarbero(req) ? (req.user.barber_id || -1) : req.query.barber_id;
    generarArriendos(() => {
        let sql = `SELECT l.*, b.name as barber_name FROM ledger l LEFT JOIN barbers b ON b.id = l.barber_id`;
        const params = [];
        if (pedido) { sql += ` WHERE l.barber_id = ?`; params.push(pedido); }
        sql += ` ORDER BY l.date DESC, l.id DESC LIMIT 400`;
        db.all(sql, params, (err, rows) => {
            if (err) return fallo(res, err);
            res.json(rows || []);
        });
    });
});

// Saldo de cada barbero que arrienda (lo que debe hoy)
app.get('/api/ledger/saldos', (req, res) => {
    generarArriendos(() => {
        db.all(`SELECT barber_id,
                SUM(CASE WHEN kind = 'cargo' THEN amount ELSE 0 END) as cargos,
                SUM(CASE WHEN kind = 'abono' THEN amount ELSE 0 END) as abonos
                FROM ledger GROUP BY barber_id`, [], (err, rows) => {
            if (err) return fallo(res, err);
            const saldos = {};
            (rows || []).forEach(r => {
                if (esBarbero(req) && String(r.barber_id) !== String(req.user.barber_id)) return;
                saldos[r.barber_id] = { cargos: r.cargos || 0, abonos: r.abonos || 0, saldo: (r.cargos || 0) - (r.abonos || 0) };
            });
            res.json(saldos);
        });
    });
});

// Registrar un consumo, un abono o un ajuste manual
app.post('/api/ledger', soloAdmin, (req, res) => {
    const { barber_id, kind, concept, amount, qty, date } = req.body || {};
    if (!barber_id) return res.status(400).json({ success: false, error: 'Falta el barbero.' });
    if (!['cargo', 'abono'].includes(kind)) return res.status(400).json({ success: false, error: 'Tipo de movimiento no válido.' });
    const monto = Number(amount);
    if (!isFinite(monto) || monto <= 0) return res.status(400).json({ success: false, error: 'El monto debe ser mayor que cero.' });

    db.run(`INSERT INTO ledger (barber_id, date, kind, concept, amount, qty, period, created_at)
            VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
        [barber_id, date || fechaLocal(new Date()), kind, String(concept || '').trim() || (kind === 'abono' ? 'Abono' : 'Cargo'),
         monto, Number(qty) || 1, Date.now()], function (err) {
            if (err) return fallo(res, err);
            res.json({ success: true, id: this.lastID });
        });
});

// Semanas de arriendo que se quitaron a mano (para poder devolverlas)
app.get('/api/ledger/omitidos', soloAdmin, (req, res) => {
    const barbero = req.query.barber_id;
    const sql = `SELECT barber_id, period, created_at FROM arriendo_omitido
                 ${barbero ? 'WHERE barber_id = ?' : ''} ORDER BY period DESC`;
    db.all(sql, barbero ? [barbero] : [], (err, rows) => {
        if (err) return fallo(res, err);
        res.json(rows || []);
    });
});

// Devolver una semana quitada por error: se borra la anotación y se vuelve a cobrar
app.post('/api/ledger/omitidos/restaurar', soloAdmin, (req, res) => {
    const barbero = Number((req.body || {}).barber_id);
    const periodo = String((req.body || {}).period || '');
    if (!barbero || !/^\d{4}-\d{2}-\d{2}$/.test(periodo)) {
        return res.status(400).json({ success: false, error: 'Falta el barbero o la semana.' });
    }
    db.run(`DELETE FROM arriendo_omitido WHERE barber_id = ? AND period = ?`, [barbero, periodo], (err) => {
        if (err) return fallo(res, err);
        leerAjustes((a) => {
            const monto = Number(a.arriendo_semanal) || 0;
            // Se vuelve a crear el cobro aquí mismo, sin esperar a la revisión
            // automática: así el administrador lo ve de inmediato.
            db.run(`INSERT OR IGNORE INTO ledger (barber_id, date, kind, concept, amount, qty, period, created_at)
                    VALUES (?, ?, 'cargo', ?, ?, 1, ?, ?)`,
                [barbero, periodo, `Arriendo de silla · semana del ${fechaEnPalabras(periodo)}`, monto, periodo, Date.now()],
                (err2) => {
                    if (err2) return fallo(res, err2);
                    res.json({ success: true });
                });
        });
    });
});

app.delete('/api/ledger/:id', soloAdmin, (req, res) => {
    db.get(`SELECT id, barber_id, period FROM ledger WHERE id = ?`, [req.params.id], (err, fila) => {
        if (err) return fallo(res, err);
        if (!fila) return res.status(404).json({ success: false, error: 'Ese movimiento ya no existe. Actualiza la cuenta.' });

        const borrar = () => db.run(`DELETE FROM ledger WHERE id = ?`, [fila.id], function (err2) {
            if (err2) return fallo(res, err2);
            res.json({ success: true, borrados: this.changes, era_arriendo: !!fila.period });
        });

        // Si es una semana de arriendo creada por el sistema, primero queda anotada:
        // sin eso, la revisión automática la vuelve a crear a los pocos minutos.
        if (fila.period) {
            return db.run(`INSERT OR IGNORE INTO arriendo_omitido (barber_id, period, created_at) VALUES (?, ?, ?)`,
                [fila.barber_id, fila.period, Date.now()], (err3) => {
                    if (err3) return fallo(res, err3);
                    borrar();
                });
        }
        borrar();
    });
});

// =====================================================================
//  GASTOS OPERATIVOS
//  (antes este bloque completo estaba escrito DOS veces)
// =====================================================================

app.get('/api/expenses', (req, res) => {
    if (esBarbero(req)) return res.json([]);
    db.all(`SELECT * FROM expenses`, [], (err, rows) => {
        if (err) return fallo(res, err);
        res.json(rows || []);
    });
});

app.post('/api/expenses', soloAdmin, (req, res) => {
    const { amount, description, date } = req.body;
    db.run(`INSERT INTO expenses (amount, description, date) VALUES (?, ?, ?)`, [amount, description, date], function (err) {
        if (err) return fallo(res, err);
        res.json({ success: true, id: this.lastID });
    });
});

app.put('/api/expenses/:id', soloAdmin, (req, res) => {
    const { amount, description, date } = req.body;
    db.run(`UPDATE expenses SET amount = ?, description = ?, date = ? WHERE id = ?`, [amount, description, date, req.params.id], (err) => {
        if (err) return fallo(res, err);
        res.json({ success: true });
    });
});

app.delete('/api/expenses/:id', soloAdmin, (req, res) => {
    db.run(`DELETE FROM expenses WHERE id = ?`, [req.params.id], (err) => {
        if (err) return fallo(res, err);
        res.json({ success: true });
    });
});

// =====================================================================
//  CITAS
// =====================================================================

app.get('/api/appointments', (req, res) => {
    // El barbero solo ve su propia agenda
    const bId = esBarbero(req) ? (req.user.barber_id || -1) : req.query.barber_id;
    const ocultarPrivados = (filas) => (filas || []).map(f => {
        // El código del enlace de confirmación es secreto: no sale nunca del servidor.
        delete f.confirm_token;
        // Las notas internas del cliente son del local, no del barbero.
        if (esBarbero(req)) delete f.client_notes;
        return f;
    });
    let query = `SELECT a.*, b.name as barber_name, c.name as client_name, c.phone as client_phone, c.notes as client_notes,
    (CASE WHEN ${SERVICIOS_VALIDOS} THEN
        (SELECT GROUP_CONCAT(name, ', ') FROM services WHERE id IN (SELECT value FROM json_each('[' || a.service_ids || ']')))
     ELSE '' END) as service_name,
    ${SQL_MONTO} as sum_price
    FROM appointments a LEFT JOIN barbers b ON a.barber_id = b.id LEFT JOIN clients c ON a.client_id = c.id`;
    const params = [];
    if (bId) { query += ` WHERE a.barber_id = ?`; params.push(bId); }
    query += ` ORDER BY a.date ASC, a.time ASC`;
    db.all(query, params, (err, rows) => {
        if (err) return fallo(res, err);
        res.json(ocultarPrivados(rows));
    });
});

const ESTADOS_CITA = ['pendiente', 'confirmada', 'atendida', 'cancelada', 'no asistio', 'bloqueado'];

// Estados en los que tiene sentido avisar por correo: la hora está por venir.
// Una cita marcada como atendida, cancelada, no asistida o un bloqueo de agenda
// no llevan aviso: sería confuso recibir "tu hora quedó agendada" por algo ya pasado.
const ESTADOS_QUE_AVISAN = ['pendiente', 'confirmada'];

// Reúne lo que necesitan los correos a partir de la cita ya guardada
function datosDeCitaParaCorreo(citaId, listo) {
    db.get(`SELECT a.id, a.barber_id, a.service_ids, a.date, a.time, a.status, a.client_message,
                   c.name as cliente, c.email as correo, c.phone as telefono
            FROM appointments a LEFT JOIN clients c ON c.id = a.client_id
            WHERE a.id = ?`, [citaId], (err, fila) => listo(err ? null : fila));
}

// Avisa de una cita creada o movida desde el panel. Se llama DESPUÉS de responderle
// al panel: si el servicio de correos demora, nadie se queda esperando.
function avisarDeCita(citaId, tipo, antes) {
    if (!CORREOS_ACTIVOS) return;
    datosDeCitaParaCorreo(citaId, (f) => {
        if (!f || !ESTADOS_QUE_AVISAN.includes(f.status)) return;
        enviarCorreosDeReserva({
            tipo, antes, citaId: f.id, barberId: f.barber_id, service_ids: f.service_ids,
            cliente: f.cliente, correoCliente: f.correo, telefono: f.telefono,
            fecha: f.date, hora: f.time, mensaje: f.client_message
        });
    });
}


app.post('/api/appointments', (req, res) => {
    const { client_id, date, time, duration, notes, client_message } = req.body;
    const barber_id = esBarbero(req) ? req.user.barber_id : req.body.barber_id;
    const servicios = limpiarServicios(req.body.service_ids);
    // Un barbero no puede crear una cita ya marcada como atendida: eso inflaría
    // sus ventas en los reportes sin que nadie lo note.
    let estado = ESTADOS_CITA.includes(req.body.status) ? req.body.status : 'pendiente';
    if (esBarbero(req) && estado === 'atendida') estado = 'confirmada';

    // Monto escrito a mano: sirve para los cobros extra que se hacen en la silla
    // y que no corresponden a un servicio del listado. Si viene, manda sobre el
    // precio de los servicios.
    let montoManual = null;
    const crudoMonto = req.body.total_cobrado;
    if (crudoMonto !== undefined && crudoMonto !== null && String(crudoMonto).trim() !== '') {
        const n = Number(crudoMonto);
        if (!isFinite(n) || n < 0) {
            return res.status(400).json({ success: false, error: 'El monto cobrado no es válido.' });
        }
        montoManual = n;
    }

    // Marca el cobro como "completo para el barbero": el local no le descuenta comisión
    const sinComision = (req.body.sin_comision === true || req.body.sin_comision === 1
        || req.body.sin_comision === '1') ? 1 : 0;

    if (estado !== 'bloqueado' && !servicios && montoManual === null) {
        return res.status(400).json({ success: false, error: 'Debes elegir al menos un servicio o escribir un monto.' });
    }
    db.run(`INSERT INTO appointments (barber_id, client_id, service_ids, date, time, duration, status, notes, client_message, total_cobrado, sin_comision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [barber_id, client_id, servicios, date, time, duration, estado, notes, (client_message || '').trim().slice(0, 300),
         montoManual, sinComision], function (err) {
            if (err) return fallo(res, err);
            const citaId = this.lastID;
            res.json({ success: true, id: citaId });
            // Antes solo avisaban por correo las reservas hechas por la web. Las que
            // toma el barbero o el admin en el local también avisan ahora.
            avisarDeCita(citaId, 'agendada');
        });
});

app.put('/api/appointments/:id', (req, res) => {
    verificarCitaPropia(req, res, req.params.id, () => {
        const { client_id, date, time, duration, notes } = req.body;
        const barber_id = esBarbero(req) ? req.user.barber_id : req.body.barber_id;
        const servicios = req.body.service_ids === undefined ? null : (limpiarServicios(req.body.service_ids) || null);
        const estado = ESTADOS_CITA.includes(req.body.status) ? req.body.status : null;
        // Se guarda cómo estaba ANTES para saber si esto fue una reagenda
        // (cambio de día o de hora) y avisar por correo solo en ese caso.
        db.get(`SELECT date, time FROM appointments WHERE id = ?`, [req.params.id], (errAntes, antes) => {
            if (errAntes) return fallo(res, errAntes);

            // COALESCE en cada campo: lo que no venga en la petición se conserva.
            // Sin esto, editar solo el estado dejaba la cita sin fecha ni barbero.
            db.run(`UPDATE appointments SET barber_id=COALESCE(?,barber_id), client_id=COALESCE(?,client_id),
                    service_ids=COALESCE(?,service_ids), date=COALESCE(?,date), time=COALESCE(?,time),
                    duration=COALESCE(?,duration), status=COALESCE(?,status), notes=COALESCE(?,notes),
                    client_message=COALESCE(?, client_message) WHERE id=?`,
                [barber_id === undefined ? null : barber_id, client_id === undefined ? null : client_id,
                 servicios, date === undefined ? null : date, time === undefined ? null : time,
                 duration === undefined ? null : duration, estado, notes === undefined ? null : notes,
                 req.body.client_message === undefined ? null : String(req.body.client_message).trim().slice(0, 300), req.params.id], function (err) {
                    if (err) return fallo(res, err);
                    if (this.changes === 0) return res.status(404).json({ success: false, error: 'Esa cita ya no existe.' });
                    res.json({ success: true });

                    const cambioDia = date !== undefined && antes && String(date) !== String(antes.date);
                    const cambioHora = time !== undefined && antes && String(time) !== String(antes.time);
                    if (cambioDia || cambioHora) {
                        avisarDeCita(req.params.id, 'reagendada', { fecha: antes.date, hora: antes.time });
                    }
                });
        });
    });
});

app.patch('/api/appointments/:id/status', (req, res) => {
    const newStatus = req.body.status;
    const appointmentId = req.params.id;
    const medioPago = MEDIOS_PAGO.includes(req.body.payment_method) ? req.body.payment_method : null;

    verificarCitaPropia(req, res, appointmentId, () => {
        db.serialize(() => {
            if (medioPago) db.run(`UPDATE appointments SET payment_method = ? WHERE id = ?`, [medioPago, appointmentId]);
            // Si la cita deja de estar atendida, el medio de pago ya no corresponde
            if (['cancelada', 'no asistio', 'pendiente'].includes(newStatus)) {
                db.run(`UPDATE appointments SET payment_method = NULL WHERE id = ?`, [appointmentId]);
            }
            if (newStatus === 'no asistio') {
                // El "AND status != 'no asistio'" evita que apretar el botón dos veces
                // sume dos faltas y mande al cliente a la lista negra sin corresponder.
                db.run(`UPDATE clients SET no_show_count = COALESCE(no_show_count, 0) + 1
                        WHERE id = (SELECT client_id FROM appointments WHERE id = ? AND status != 'no asistio')`, [appointmentId],
                    // Si con esta falta llegó al tope, su teléfono y correo pasan a la lista negra
                    () => sincronizarListaNegra());
            }
            // Al marcarla atendida se guarda cuánto valió HOY, para que los reportes
            // de meses pasados no cambien si después se modifican los precios.
            if (newStatus === 'atendida') {
                db.run(`UPDATE appointments SET total_cobrado = (
                            SELECT SUM((SELECT price FROM services WHERE id = j.value))
                            FROM json_each('[' || service_ids || ']') j)
                        WHERE id = ? AND total_cobrado IS NULL`, [appointmentId]);
            }
            db.run(`UPDATE appointments SET status=? WHERE id=?`, [newStatus, appointmentId], function (err) {
                if (err) return fallo(res, err);
                if (this.changes === 0) return res.status(404).json({ success: false, error: 'Esa cita ya no existe.' });
                res.json({ success: true });
            });
        });
    });
});

// Corregir cómo pagó el cliente (efectivo o transferencia)
app.patch('/api/appointments/:id/pago', (req, res) => {
    const medio = req.body.payment_method;
    if (medio !== null && medio !== '' && !MEDIOS_PAGO.includes(medio)) {
        return res.status(400).json({ success: false, error: 'Medio de pago no válido.' });
    }
    verificarCitaPropia(req, res, req.params.id, () => {
        db.run(`UPDATE appointments SET payment_method = ? WHERE id = ?`, [medio || null, req.params.id], (err) => {
            if (err) return fallo(res, err);
            res.json({ success: true });
        });
    });
});

// Citas ya terminadas que siguen pendientes o confirmadas (check-in post-cita)
app.get('/api/appointments/pending-checkin', (req, res) => {
    const barber_id = esBarbero(req) ? (req.user.barber_id || -1) : req.query.barber_id;
    const ahora = new Date();
    const hoyStr = fechaLocal(ahora);
    const ahoraMin = ahora.getHours() * 60 + ahora.getMinutes();

    let sql = `SELECT a.*, c.name as client_name, b.name as barber_name
               FROM appointments a
               LEFT JOIN clients c ON a.client_id = c.id
               LEFT JOIN barbers b ON a.barber_id = b.id
               WHERE a.status IN ('pendiente','confirmada') AND a.date <= ?`;
    const params = [hoyStr];
    if (barber_id) { sql += ` AND a.barber_id = ?`; params.push(barber_id); }

    db.all(sql, params, (err, rows) => {
        if (err) return fallo(res, err);
        const margen = Number(CONFIG.MINUTOS_ANTES_DE_CERRAR);
        const antes = isFinite(margen) ? margen : 10;
        const pendientes = (rows || []).filter(a => {
            if (a.date < hoyStr) return true;
            const inicio = aMinutos(a.time) || 0;
            return (inicio + (a.duration || 0) - antes) <= ahoraMin;
        }).map(a => ({ ...a, service_name: null }));

        // Se agregan los servicios y el total de cada una, para mostrarlos en el cuestionario
        if (!pendientes.length) return res.json([]);
        let listos = 0;
        pendientes.forEach((a) => {
            const ids = String(a.service_ids || '').split(',').filter(Boolean);
            const huecos = ids.length ? ids.map(() => '?').join(',') : "''";
            db.all(`SELECT name, price FROM services WHERE id IN (${huecos})`, ids, (e2, srvs) => {
                a.service_name = (srvs || []).map(x => x.name).join(', ');
                a.sum_price = (srvs || []).reduce((t, x) => t + (Number(x.price) || 0), 0);
                if (++listos === pendientes.length) res.json(pendientes);
            });
        });
    });
});

app.delete('/api/appointments/:ids', (req, res) => {
    const ids = req.params.ids.split(',').filter(Boolean);
    if (!ids.length) return res.json({ success: true });
    const huecos = ids.map(() => '?').join(',');
    let sql = `DELETE FROM appointments WHERE id IN (${huecos})`;
    const params = [...ids];
    // El barbero solo puede borrar citas suyas
    if (esBarbero(req)) { sql += ` AND barber_id = ?`; params.push(req.user.barber_id); }
    db.run(sql, params, (err) => {
        if (err) return fallo(res, err);
        res.json({ success: true });
    });
});

app.delete('/api/appointments', soloAdmin, (req, res) => {
    if (req.query.barber_id) {
        db.run(`DELETE FROM appointments WHERE barber_id = ?`, [req.query.barber_id], (err) => {
            if (err) return fallo(res, err);
            res.json({ success: true });
        });
    } else {
        db.run(`DELETE FROM appointments`, [], (err) => {
            if (err) return fallo(res, err);
            res.json({ success: true });
        });
    }
});

// =====================================================================
//  BLOQUEO DE AGENDA
// =====================================================================

app.post('/api/appointments/block-range', (req, res) => {
    const { start_date, end_date, notes } = req.body;
    const barber_id = esBarbero(req) ? req.user.barber_id : req.body.barber_id;
    let curr = new Date(start_date + 'T12:00:00');
    const fin = new Date(end_date + 'T12:00:00');
    if (isNaN(curr.getTime()) || isNaN(fin.getTime()) || fin < curr) {
        return res.status(400).json({ success: false, message: 'Las fechas no son válidas.' });
    }
    if ((fin - curr) / 86400000 > 366) {
        return res.status(400).json({ success: false, message: 'No se puede bloquear más de un año de una vez.' });
    }

    db.serialize(() => {
        db.run('BEGIN IMMEDIATE', (errT) => { if (errT) return fallo(res, errT); });
        while (curr <= fin) {
            // CORREGIDO: antes usaba toISOString(), que podía correr el día
            // según la zona horaria. Ahora usa la fecha local siempre.
            db.run(`INSERT INTO appointments (barber_id, date, time, duration, status, notes) VALUES (?, ?, '10:00', 1440, 'bloqueado', ?)`,
                [barber_id, fechaLocal(curr), notes]);
            curr.setDate(curr.getDate() + 1);
        }
        db.run('COMMIT', (err) => {
            if (err) return fallo(res, err);
            res.json({ success: true });
        });
    });
});

app.post('/api/appointments/unblock-range', (req, res) => {
    const { start_date, end_date } = req.body;
    const barber_id = esBarbero(req) ? req.user.barber_id : req.body.barber_id;
    db.run(`DELETE FROM appointments WHERE barber_id = ? AND status = 'bloqueado' AND date BETWEEN ? AND ?`,
        [barber_id, start_date, end_date], (err) => {
            if (err) return fallo(res, err);
            res.json({ success: true });
        });
});

// =====================================================================
//  DASHBOARD FINANCIERO
// =====================================================================

app.get('/api/dashboard/today', (req, res) => {
    const date = req.query.date;
    const bId = esBarbero(req) ? (req.user.barber_id || -1) : req.query.barber_id;
    let query = '';
    const params = [date];

    if (bId) {
        query = `SELECT
            COUNT(*) as total_scheduled,
            SUM(CASE WHEN a.status = 'atendida' THEN 1 ELSE 0 END) as total_completed,
            COALESCE(SUM(CASE WHEN a.status = 'atendida' THEN ${SQL_MONTO} ELSE 0 END), 0) as total_sales
            FROM appointments a WHERE a.date = ? AND a.status IN ('atendida', 'confirmada', 'pendiente') AND a.barber_id = ?`;
        params.push(bId);
    } else {
        query = `SELECT
            COUNT(a.id) as total_scheduled,
            SUM(CASE WHEN a.status = 'atendida' THEN 1 ELSE 0 END) as total_completed,
            COALESCE(SUM(CASE WHEN a.status = 'atendida' THEN ${SQL_MONTO} ELSE 0 END), 0) as total_sales,
            COALESCE(SUM(
                CASE WHEN a.status = 'atendida' AND IFNULL(a.sin_comision, 0) = 0 THEN
                    ${SQL_MONTO}
                    * IFNULL((SELECT shop_cut FROM modalities WHERE id = b.contract_type), 40) / 100.0
                ELSE 0 END
            ), 0) as shop_profit
        FROM appointments a
        LEFT JOIN barbers b ON a.barber_id = b.id
        WHERE a.date = ? AND a.status IN ('atendida', 'confirmada', 'pendiente')`;
    }

    db.get(query, params, (err, row) => {
        if (err) return fallo(res, err);
        // CORREGIDO: antes, si no había datos, se enviaba "nada" y el panel quedaba en blanco
        res.json(row || { total_scheduled: 0, total_completed: 0, total_sales: 0, shop_profit: 0 });
    });
});

app.get('/api/dashboard/barbers-breakdown', soloAdmin, (req, res) => {
    const date = req.query.date;
    db.all(`SELECT
        b.id, b.name, b.image, b.contract_type, m.shop_cut, m.name as modality_name,
        COUNT(a.id) as total_scheduled,
        SUM(CASE WHEN a.status = 'atendida' THEN 1 ELSE 0 END) as total_completed,
        COALESCE(SUM(CASE WHEN a.status = 'atendida' THEN ${SQL_MONTO} ELSE 0 END), 0) as total_sales
        FROM barbers b
        LEFT JOIN appointments a ON b.id = a.barber_id AND a.date = ? AND a.status IN ('atendida', 'confirmada', 'pendiente')
        LEFT JOIN modalities m ON b.contract_type = m.id
        WHERE IFNULL(b.status, 'activo') != 'inactivo' OR a.id IS NOT NULL
        GROUP BY b.id`, [date], (err, rows) => {
        if (err) return fallo(res, err);
        res.json(rows || []);
    });
});

// =====================================================================
//  RUTAS PÚBLICAS (página de reservas del cliente)
// =====================================================================

// =====================================================================
//  CATÁLOGO PÚBLICO (lo que carga la página de reservas)
//  Antes se pedían 3 direcciones distintas y las fotos viajaban DENTRO
//  del texto, así que se volvían a descargar enteras en cada visita.
//  Ahora: una sola petición liviana + las fotos aparte, que el navegador
//  sí puede guardar en caché.
// =====================================================================
app.get('/api/public/catalogo', (req, res) => {
    db.all(`SELECT id, name, specialty, schedule_config, allowed_services,
            (image IS NOT NULL AND image <> '') as tiene_foto
            FROM barbers WHERE IFNULL(status, 'activo') != 'inactivo' ORDER BY id`, [], (err, barberos) => {
        if (err) return fallo(res, err);
        db.all(`SELECT id, category_id, name, duration, price, description, sort_order,
                (image IS NOT NULL AND image <> '') as tiene_foto
                FROM services ORDER BY sort_order, id`, [], (err2, servicios) => {
            if (err2) return fallo(res, err2);
            db.all(`SELECT id, name FROM categories`, [], (err3, categorias) => {
                if (err3) return fallo(res, err3);
                res.json({
                    barbers: (barberos || []).map(b => ({
                        id: b.id, name: b.name, specialty: b.specialty,
                        allowed_services: b.allowed_services,
                        horario: leerHorario(b.schedule_config),
                        tiene_foto: !!b.tiene_foto
                    })),
                    services: servicios || [],
                    categories: categorias || []
                });
            });
        });
    });
});

// Las fotos, una por una y con permiso para guardarse en caché un día entero.
app.get('/api/public/imagen/:tipo/:id', (req, res) => {
    const tabla = req.params.tipo === 'barbero' ? 'barbers'
        : req.params.tipo === 'servicio' ? 'services' : null;
    if (!tabla) return res.sendStatus(404);
    db.get(`SELECT image FROM ${tabla} WHERE id = ?`, [req.params.id], (err, fila) => {
        if (err || !fila || !fila.image) return res.sendStatus(404);
        const partes = String(fila.image).match(/^data:([\w/+.-]+);base64,(.*)$/);
        if (!partes) return res.sendStatus(404);
        const datos = Buffer.from(partes[2], 'base64');
        const sello = '"' + crypto.createHash('sha1').update(datos).digest('hex').slice(0, 16) + '"';
        // Si el navegador ya la tiene y no cambió, se le responde "sigue igual" (sin reenviarla)
        if (req.headers['if-none-match'] === sello) {
            res.removeHeader('Pragma');
            res.set('ETag', sello);
            res.set('Cache-Control', 'public, max-age=86400');
            return res.status(304).end();
        }
        res.removeHeader('Pragma');
        res.set('Content-Type', partes[1]);
        res.set('ETag', sello);
        res.set('Cache-Control', 'public, max-age=86400');
        res.send(datos);
    });
});

app.get('/api/public/booked-times', (req, res) => {
    const { barber_id, date } = req.query;
    db.all(`SELECT id, time, duration, status, notes FROM appointments
            WHERE barber_id = ? AND date = ? AND status != 'cancelada' AND status != 'no asistio'`,
        [barber_id, date], (err, rows) => {
            if (err) return fallo(res, err);
            // Al público solo se le entrega el motivo de los BLOQUEOS, y filtrado.
            // Antes viajaban las notas internas de todas las citas.
            // El número de cada cita SOLO viaja para el equipo con sesión: el panel
            // lo necesita para liberar una hora bloqueada. Al público no se le manda,
            // porque con él se podían confirmar citas ajenas probando números.
            const delEquipo = !!req.user;
            const seguras = (rows || []).map(r => {
                const salida = {
                    time: r.time,
                    duration: r.duration,
                    status: r.status,
                    notes: r.status === 'bloqueado' ? motivoPublico(r.notes) : ''
                };
                if (delEquipo) salida.id = r.id;
                return salida;
            });
            res.json(seguras);
        });
});

// =====================================================================
//  VERIFICACIÓN DEL CORREO (antes de reservar por la web)
//  Se manda un código de 6 números al correo; solo quien lo recibe puede
//  reservar. Un correo inventado o mal escrito no recibe nada y no pasa.
//  Una vez verificado, ese celular lo recuerda 90 días (no se pide cada vez).
// =====================================================================
const CODIGO_VIGENCIA_MS = 10 * 60 * 1000;
const VERIFICADO_VIGENCIA_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_INTENTOS_CODIGO = 5;
const MAX_CODIGOS_POR_HORA = 5;

// Correos desechables (duran minutos): no sirven para avisar de una hora
const DOMINIOS_DESECHABLES = new Set(['mailinator.com', 'yopmail.com', 'yopmail.net', 'yopmail.fr', 'guerrillamail.com',
    'guerrillamail.info', 'guerrillamail.net', 'sharklasers.com', 'grr.la', '10minutemail.com', '10minutemail.net',
    'temp-mail.org', 'temp-mail.io', 'tempmail.com', 'tempmail.net', 'tempmail.dev', 'tmpmail.org', 'tmpmail.net',
    'trashmail.com', 'trashmail.de', 'getnada.com', 'nada.email', 'maildrop.cc', 'dispostable.com', 'mohmal.com',
    'emailondeck.com', 'throwawaymail.com', 'fakeinbox.com', 'mintemail.com', 'mailnesia.com', 'tempr.email',
    'moakt.com', 'burnermail.io', 'spamgourmet.com', 'inboxkitten.com', 'mail.tm', 'mail.gw', 'minuteinbox.com',
    'tempinbox.com', 'emailfake.com', 'temporary-mail.net', 'mailcatch.com', 'discard.email', 'mytemp.email',
    'tempmailo.com', 'luxusmail.org', 'mailpoof.com', 'linshiyouxiang.net', 'emltmp.com', 'tempmail.plus']);
const correoDesechable = (c) => DOMINIOS_DESECHABLES.has(String(c).split('@')[1] || '');

// Freno por conexión, además del freno por correo: nadie puede mandar cientos de códigos
const codigosPorIp = new Map();
setInterval(() => codigosPorIp.clear(), 60 * 60 * 1000);

// ¿El token que guardó el celular corresponde a este correo y sigue vigente?
function correoVerificado(token, correo, listo) {
    // Sin clave de correos (un PC de pruebas) no hay cómo mandar el código: no se exige.
    // En el servidor real la clave existe siempre.
    if (!CORREOS_ACTIVOS) return listo(true);
    if (!token || !/^[0-9a-f]{48}$/.test(String(token))) return listo(false);
    db.get(`SELECT correo FROM correos_verificados WHERE token_hash = ? AND expira > ?`, [hashToken(token), Date.now()],
        (err, fila) => listo(!!(fila && fila.correo === correo)));
}

app.post('/api/public/correo/codigo', (req, res) => {
    const e = correoLimpio((req.body || {}).email);
    const p = telefonoChile((req.body || {}).phone);
    if (!e || !correoValido(e)) return res.status(400).json({ success: false, message: 'Escribe un correo válido.' });
    if (correoDesechable(e)) {
        return res.status(400).json({ success: false, message: 'Ese tipo de correo temporal no sirve para reservar. Usa tu correo de siempre.' });
    }
    const ip = ipDe(req);
    const usadosIp = (codigosPorIp.get(ip) || 0) + 1;
    codigosPorIp.set(ip, usadosIp);
    if (usadosIp > 20) return res.status(429).json({ success: false, message: 'Demasiados intentos. Prueba de nuevo en una hora.' });

    // Un bloqueado no recibe código (y su dato nuevo queda bloqueado)
    filtroListaNegra(res, p, e, () => {
        const ahora = Date.now();
        db.get(`SELECT * FROM correo_codigos WHERE correo = ?`, [e], (err, fila) => {
            if (err) return fallo(res, err);
            if (fila && fila.ultimo_envio && ahora - fila.ultimo_envio < 45 * 1000) {
                return res.status(429).json({ success: false, ya_enviado: true, message: 'Ya te enviamos un código hace un momento: usa ese, o espera unos segundos para pedir otro.' });
            }
            const nuevaVentana = !fila || !fila.ventana_desde || ahora - fila.ventana_desde > 60 * 60 * 1000;
            const enviados = nuevaVentana ? 0 : Number(fila.enviados || 0);
            if (enviados >= MAX_CODIGOS_POR_HORA) {
                return res.status(429).json({ success: false, message: 'Pediste muchos códigos. Prueba de nuevo en una hora.' });
            }
            const codigo = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
            db.run(`INSERT INTO correo_codigos (correo, codigo_hash, expira, intentos, enviados, ventana_desde, ultimo_envio)
                    VALUES (?, ?, ?, 0, ?, ?, ?) ON CONFLICT(correo) DO UPDATE SET codigo_hash = excluded.codigo_hash,
                    expira = excluded.expira, intentos = 0, enviados = excluded.enviados, ventana_desde = excluded.ventana_desde,
                    ultimo_envio = excluded.ultimo_envio`,
                [e, hashToken(e + ':' + codigo), ahora + CODIGO_VIGENCIA_MS, enviados + 1,
                 nuevaVentana ? ahora : fila.ventana_desde, ahora], (err2) => {
                    if (err2) return fallo(res, err2);
                    if (!CORREOS_ACTIVOS) return res.status(503).json({ success: false, message: 'No podemos enviar correos en este momento. Reserva por WhatsApp.' });
                    const html = plantillaCorreo({
                        titulo: 'Tu código para reservar',
                        saludo: 'Tu código para reservar',
                        cuerpo: `<p style="margin:0 0 18px 0; font-family:Arial,Helvetica,sans-serif; font-size:14px; line-height:1.6; color:#a0a0a0;">Escríbelo en la página de reservas para confirmar que este correo es tuyo. Vence en 10 minutos.</p>
                            <p style="margin:0 0 18px 0; font-family:Arial,Helvetica,sans-serif; font-size:34px; letter-spacing:8px; font-weight:bold; color:#ffffff; text-align:center;">${codigo.slice(0, 3)} ${codigo.slice(3)}</p>
                            <p style="margin:0; font-family:Arial,Helvetica,sans-serif; font-size:12px; line-height:1.6; color:#6b6b6b;">Si no estabas reservando una hora, ignora este correo.</p>`,
                        pie: `${CONFIG.NOMBRE_LOCAL}`
                    });
                    resend.emails.send({ from: CONFIG.CORREO_REMITENTE, to: e, subject: `${codigo} es tu código · ${CONFIG.NOMBRE_LOCAL}`, html })
                        .then(r => {
                            if (r && r.error) throw new Error(r.error.message || r.error.name);
                            res.json({ success: true, correo: e });
                        })
                        .catch(errEnvio => {
                            console.error(`⚠️  No se pudo enviar el código a ${e}:`, errEnvio && errEnvio.message);
                            res.status(502).json({ success: false, message: 'No pudimos enviar el código a ese correo. Revisa que esté bien escrito.' });
                        });
                });
        });
    });
});

app.post('/api/public/correo/verificar', (req, res) => {
    const e = correoLimpio((req.body || {}).email);
    const codigo = soloNumeros((req.body || {}).codigo).slice(0, 6);
    db.get(`SELECT * FROM correo_codigos WHERE correo = ?`, [e], (err, fila) => {
        if (err) return fallo(res, err);
        if (!fila || !fila.codigo_hash || fila.expira < Date.now()) {
            return res.status(400).json({ success: false, message: 'El código venció. Pide uno nuevo.' });
        }
        if (fila.intentos >= MAX_INTENTOS_CODIGO) {
            return res.status(429).json({ success: false, message: 'Demasiados intentos con este código. Pide uno nuevo.' });
        }
        const esperado = Buffer.from(fila.codigo_hash, 'hex');
        const recibido = Buffer.from(hashToken(e + ':' + codigo), 'hex');
        if (codigo.length !== 6 || !crypto.timingSafeEqual(esperado, recibido)) {
            return db.run(`UPDATE correo_codigos SET intentos = intentos + 1 WHERE correo = ?`, [e], () =>
                res.status(400).json({ success: false, message: 'El código no coincide. Revísalo e inténtalo de nuevo.' }));
        }
        const token = crypto.randomBytes(24).toString('hex');
        db.run(`UPDATE correo_codigos SET codigo_hash = NULL WHERE correo = ?`, [e]);
        db.run(`INSERT INTO correos_verificados (token_hash, correo, expira, creado_en) VALUES (?, ?, ?, ?)`,
            [hashToken(token), e, Date.now() + VERIFICADO_VIGENCIA_MS, Date.now()], (err2) => {
                if (err2) return fallo(res, err2);
                res.json({ success: true, token });
            });
    });
});

// Limpieza de códigos y verificaciones vencidas
setInterval(() => {
    db.run(`DELETE FROM correos_verificados WHERE expira < ?`, [Date.now()]);
    db.run(`DELETE FROM correo_codigos WHERE expira < ? AND (ventana_desde IS NULL OR ventana_desde < ?)`, [Date.now(), Date.now() - 60 * 60 * 1000]);
}, 6 * 60 * 60 * 1000);

app.post('/api/public/appointments', (req, res) => {
    const { barber_id, service_ids, date, time, duration, client_name, client_phone, client_email } = req.body;
    const mensajeCliente = String(req.body.client_message || '').trim().slice(0, 300);

    // Estos tres textos los escribe cualquiera desde internet y después se muestran
    // en el panel: se limpian aquí para que no puedan inyectar nada.
    const n = nombrePropio(textoSeguro(client_name, 80));
    const p = telefonoChile(client_phone);
    const e = correoLimpio(client_email);
    const servicios = limpiarServicios(service_ids);
    let dur = Number(duration) || 60;

    // --- 1. La fecha y hora deben ser válidas ---
    const inicioCita = new Date(`${date}T${time}:00`);
    if (isNaN(inicioCita.getTime())) {
        return res.status(400).json({ success: false, message: 'Fecha u hora inválida.' });
    }

    const minutoInicio = aMinutos(time);
    if (minutoInicio === null) {
        return res.status(400).json({ success: false, message: 'Fecha u hora inválida.' });
    }

    // --- 2 y 3 se revisan más abajo, con el horario propio del barbero ---

    // --- 4. Antelación mínima ---
    const minimoPermitido = new Date(Date.now() + CONFIG.ANTELACION_MINIMA_MIN * 60 * 1000);
    if (inicioCita < minimoPermitido) {
        return res.status(400).json({ success: false, message: `Debes reservar con al menos ${CONFIG.ANTELACION_MINIMA_MIN} minutos de antelación.` });
    }

    // --- 5. Debe haber al menos un servicio, y tienen que ser válidos ---
    if (!servicios) {
        return res.status(400).json({ success: false, message: 'Debes seleccionar al menos un servicio.' });
    }

    // --- 5b. Nombre, teléfono y correo son obligatorios.
    // El correo es el que recibe la confirmación de la hora, así que sin él
    // la reserva no sirve. Se revisa aquí además del navegador.
    if (!n || n.length < 2) {
        return res.status(400).json({ success: false, message: 'Escribe tu nombre completo.' });
    }
    if (soloNumeros(p).length < 8) {
        return res.status(400).json({ success: false, message: 'Escribe tu teléfono, con los 8 dígitos.' });
    }
    if (!e || !correoValido(e)) {
        return res.status(400).json({ success: false, message: 'Escribe un correo válido: ahí te llega la confirmación de tu hora.' });
    }

    // --- 5c. Lista negra estricta (basta el teléfono O el correo) y correo
    // verificado con el código de 6 números. Sin las dos cosas no se reserva.
    filtroListaNegra(res, p, e, () => correoVerificado(req.body.email_token, e, (ok) => {
        if (!ok) {
            return res.status(400).json({ success: false, verificar_correo: true,
                message: 'Confirma tu correo con el código que te enviamos antes de reservar.' });
        }
        validarHoraYAgendar();
    }));

    function validarHoraYAgendar() {
    // --- 6. La duración la calcula el SERVIDOR con los servicios elegidos.
    // Antes se creía la que mandaba el navegador: alguien podía declarar 15
    // minutos para un corte de 60 y meterse en un hueco donde no cabía,
    // dejando al barbero con dos clientes a la misma hora.
    const marcas = servicios.split(',').map(() => '?').join(',');
    db.get(`SELECT SUM(duration) as total, COUNT(*) as cuantos FROM services WHERE id IN (${marcas})`,
        servicios.split(','), (errD, sumaS) => {
        if (errD) return fallo(res, errD);
        if (!sumaS || !sumaS.cuantos) {
            return res.status(400).json({ success: false, message: 'Los servicios elegidos ya no están disponibles.' });
        }
        dur = Number(sumaS.total) || 60;

    // --- 2 y 3. Día y hora dentro del horario de ESE barbero ---
    db.get(`SELECT id, name, schedule_config FROM barbers WHERE id = ?`, [barber_id], (errB, barbero) => {
        if (errB) return fallo(res, errB);
        if (!barbero) return res.status(400).json({ success: false, message: 'El barbero seleccionado no existe.' });

        const h = leerHorario(barbero.schedule_config);
        if (!h.dias.includes(inicioCita.getDay())) {
            return res.status(400).json({ success: false, message: `${barbero.name} no atiende ese día.` });
        }
        const ini = aMinutos(h.inicio), ult = aMinutos(h.ultima);
        const enLaGrilla = minutoInicio >= ini && minutoInicio <= ult && (minutoInicio - ini) % h.bloque === 0;
        if (!enLaGrilla || minutoInicio + dur > ult + h.bloque) {
            return res.status(400).json({ success: false, message: `Ese horario no está disponible con ${barbero.name}.` });
        }

        // Bloqueos fijos del barbero (almuerzo y similares): la web no los ofrece,
        // y aquí se revisa de nuevo por si alguien manda la reserva a mano.
        const fijo = chocaConFijo(h, inicioCita.getDay(), minutoInicio, dur);
        if (fijo) {
            return res.status(400).json({ success: false, message: `${barbero.name} no atiende a esa hora.` });
        }

        // --- 6. El servidor verifica que la hora esté realmente libre ---
        db.all(`SELECT time, duration FROM appointments
                WHERE barber_id = ? AND date = ? AND status NOT IN ('cancelada', 'no asistio')`,
            [barber_id, date], (err, ocupadas) => {
                if (err) return fallo(res, err);

                const choca = (ocupadas || []).some(o => {
                    const oInicio = aMinutos(o.time);
                    if (oInicio === null) return false;
                    return seCruzan(minutoInicio, dur, oInicio, o.duration);
                });

                if (choca) {
                    return res.status(409).json({ success: false, message: 'Ese horario acaba de ser tomado. Por favor elige otro.' });
                }

                continuarConCliente();
            });
    });
    });
    }

    // --- 7. Buscar o crear al cliente y agendar ---
    function continuarConCliente() {
        db.get(`SELECT * FROM clients WHERE
            (LOWER(name) = LOWER(?) AND phone = ? AND phone != '') OR
            (LOWER(name) = LOWER(?) AND email = ? AND email != '') OR
            (phone = ? AND email = ? AND phone != '' AND email != '')`,
            [n, p, n, e, p, e], (err, row) => {
                if (err) return fallo(res, err);

                if (row) {
                    if (row.no_show_count >= CONFIG.STRIKES_PARA_BLOQUEO) {
                        // Su ficha está bloqueada: sus datos de ahora también quedan en la lista
                        return agregarAListaNegra({ telefono: p, correo: e, client_id: row.id, origen: 'contagio',
                            motivo: 'Intentó reservar estando bloqueado' }, () =>
                            res.status(403).json({ success: false, bloqueado: true, message: MENSAJE_BLOQUEADO }));
                    }

                    db.get(`SELECT COUNT(*) as count FROM appointments WHERE client_id = ? AND date = ? AND status NOT IN ('cancelada', 'no asistio')`,
                        [row.id, date], (err2, countRow) => {
                            if (err2) return fallo(res, err2);
                            if (countRow && countRow.count >= CONFIG.MAX_RESERVAS_POR_DIA) {
                                return res.status(400).json({ success: false, message: `Has alcanzado el límite máximo de ${CONFIG.MAX_RESERVAS_POR_DIA} reservas para este día.` });
                            }

                            const telFinal = row.phone || p;
                            const mailFinal = row.email || e;
                            db.run(`UPDATE clients SET phone = ?, email = ? WHERE id = ?`, [telFinal, mailFinal, row.id], () => {
                                crearCita(row.id);
                            });
                        });
                } else {
                    db.run(`INSERT INTO clients (name, phone, email, notes) VALUES (?, ?, ?, '')`, [n, p, e], function (err2) {
                        if (err2) return fallo(res, err2);
                        crearCita(this.lastID);
                    });
                }
            });
    }

    function crearCita(clientId) {
        db.run(`INSERT INTO appointments (barber_id, client_id, service_ids, date, time, duration, status, notes, client_message) VALUES (?, ?, ?, ?, ?, ?, 'pendiente', 'Reservado desde Web', ?)`,
            [barber_id, clientId, servicios, date, time, dur, mensajeCliente], function (err) {
                if (err) return fallo(res, err);

                const citaId = this.lastID;
                const codigo = crypto.randomBytes(16).toString('hex');
                db.run(`UPDATE appointments SET confirm_token = ? WHERE id = ?`, [codigo, citaId]);
                enviarCorreosDeReserva({
                    citaId, codigo, barberId: barber_id, service_ids: servicios,
                    cliente: n, correoCliente: e, telefono: p,
                    fecha: date, hora: time, duracion: dur, mensaje: mensajeCliente
                });

                res.json({ success: true, message: '¡Reserva recibida! Revisa tu correo para confirmarla.' });
            });
    }
});

// =====================================================================
//  CORREOS DE LA BARBERÍA (con logo y diseño propio)
// =====================================================================

const escaparHtmlCorreo = (t) => String(t === null || t === undefined ? '' : t)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const LOGO_CORREO = CONFIG.LOGO_URL || `${CONFIG.URL_PUBLICA}/assets/img/logo.png`;
const NOMBRES_MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const NOMBRES_DIAS_LARGO = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

function fechaEnPalabras(fecha) {
    const d = new Date(fecha + 'T12:00:00');
    if (isNaN(d.getTime())) return fecha;
    return `${NOMBRES_DIAS_LARGO[d.getDay()]} ${d.getDate()} de ${NOMBRES_MESES[d.getMonth()]}`;
}

const pesos = (n) => '$' + Number(n || 0).toLocaleString('es-CL');

// Plantilla común: logo arriba, tarjeta oscura, pie con la dirección del sitio
function plantillaCorreo({ titulo, saludo, cuerpo, boton, pie }) {
    return `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escaparHtmlCorreo(titulo)}</title></head>
<body style="margin:0; padding:0; background-color:#0a0a0a;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#0a0a0a; padding:28px 12px;">
    <tr><td align="center">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%; max-width:600px; background-color:#151515; border:1px solid #2a2a2a; border-radius:16px; overflow:hidden;">

        <tr><td align="center" style="background-color:#0f0f0f; padding:28px 20px 22px 20px; border-bottom:1px solid #2a2a2a;">
          <img src="${LOGO_CORREO}" alt="${escaparHtmlCorreo(CONFIG.NOMBRE_LOCAL)}" width="150"
               style="display:block; width:150px; max-width:60%; height:auto; border:0; outline:none;">
        </td></tr>

        <tr><td style="padding:30px 32px 10px 32px; font-family:Arial,Helvetica,sans-serif;">
          <p style="margin:0 0 6px 0; font-size:12px; letter-spacing:2px; text-transform:uppercase; color:#0031ff; font-weight:bold;">${escaparHtmlCorreo(titulo)}</p>
          <p style="margin:0 0 20px 0; font-size:20px; line-height:1.35; color:#ffffff; font-weight:bold;">${saludo}</p>
        </td></tr>

        <tr><td style="padding:0 32px; font-family:Arial,Helvetica,sans-serif;">${cuerpo}</td></tr>

        ${boton ? `<tr><td align="center" style="padding:28px 32px 6px 32px;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
            <td align="center" style="background-color:#0031ff; border-radius:10px;">
              <a href="${boton.url}" target="_blank" style="display:inline-block; padding:15px 34px; font-family:Arial,Helvetica,sans-serif; font-size:15px; font-weight:bold; letter-spacing:1px; color:#ffffff; text-decoration:none;">${escaparHtmlCorreo(boton.texto)}</a>
            </td></tr></table>
        </td></tr>` : ''}

        <tr><td style="padding:26px 32px 30px 32px; font-family:Arial,Helvetica,sans-serif;">
          <p style="margin:0; padding-top:18px; border-top:1px solid #2a2a2a; font-size:12px; line-height:1.6; color:#6b6b6b; text-align:center;">
            ${pie || ''}<br>
            <a href="${CONFIG.URL_PUBLICA}" style="color:#0031ff; text-decoration:none;">${String(CONFIG.URL_PUBLICA).replace(/^https?:\/\//, '')}</a>
          </p>
        </td></tr>

      </table>
    </td></tr>
  </table>
</body></html>`;
}

// Filas de datos dentro del correo
const filaCorreo = (etiqueta, valor) => `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-bottom:1px solid #242424;">
    <tr>
      <td style="padding:11px 0; font-family:Arial,Helvetica,sans-serif; font-size:13px; color:#8a8a8a; width:38%; vertical-align:top;">${escaparHtmlCorreo(etiqueta)}</td>
      <td style="padding:11px 0; font-family:Arial,Helvetica,sans-serif; font-size:15px; color:#ffffff; font-weight:bold;">${valor}</td>
    </tr>
  </table>`;

// Recuadro que muestra el cambio cuando se reagenda: antes tachado, ahora destacado
const cajaReagenda = (antes, ahora) => `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:18px; background-color:#2a1a05; border-left:3px solid #f39c12; border-radius:8px;">
    <tr><td style="padding:14px 16px; font-family:Arial,Helvetica,sans-serif;">
      <p style="margin:0 0 6px 0; font-size:12px; color:#f39c12; font-weight:bold; letter-spacing:1px; text-transform:uppercase;">Cambio de hora</p>
      <p style="margin:0; font-size:14px; color:#8a8a8a; line-height:1.5;"><s>${escaparHtmlCorreo(antes)}</s></p>
      <p style="margin:5px 0 0 0; font-size:16px; color:#ffffff; line-height:1.5; font-weight:bold;">${escaparHtmlCorreo(ahora)}</p>
    </td></tr>
  </table>`;

const cajaMensaje = (texto) => `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:18px; background-color:#0f1430; border-left:3px solid #0031ff; border-radius:8px;">
    <tr><td style="padding:14px 16px; font-family:Arial,Helvetica,sans-serif;">
      <p style="margin:0 0 5px 0; font-size:12px; color:#0031ff; font-weight:bold; letter-spacing:1px; text-transform:uppercase;">Mensaje del cliente</p>
      <p style="margin:0; font-size:15px; color:#ffffff; line-height:1.5;">"${escaparHtmlCorreo(texto)}"</p>
    </td></tr>
  </table>`;

// Envía el correo de confirmación al cliente y el aviso al barbero
function enviarCorreosDeReserva(datos) {
    if (!CORREOS_ACTIVOS) return;

    db.get(`SELECT name, email FROM barbers WHERE id = ?`, [datos.barberId], (err, barbero) => {
        const ids = String(datos.service_ids || '').split(',').filter(Boolean);
        const huecos = ids.length ? ids.map(() => '?').join(',') : "''";

        db.all(`SELECT name, price FROM services WHERE id IN (${huecos})`, ids, (err2, servicios) => {
            const listaServicios = (servicios || []).map(s => s.name).join(', ') || 'Sin detalle';
            const total = (servicios || []).reduce((t, s) => t + (Number(s.price) || 0), 0);
            const cuando = `${fechaEnPalabras(datos.fecha)} a las ${datos.hora} hrs`;
            const nombreBarbero = barbero ? barbero.name : '';

            const enviar = (para, asunto, html) => {
                // Resend no lanza el error cuando rechaza un correo: lo devuelve en
                // la respuesta. Antes se anotaba "enviado" aunque no hubiera salido.
                resend.emails.send({ from: CONFIG.CORREO_REMITENTE, to: para, subject: asunto, html })
                    .then(r => {
                        if (r && r.error) console.error(`⚠️  No se pudo enviar el correo a ${para}: ${r.error.message || r.error.name || JSON.stringify(r.error)}`);
                        else console.log(`✉️  Correo enviado a ${para}`);
                    })
                    .catch(e => console.error(`⚠️  No se pudo enviar el correo a ${para}:`, e && e.message));
            };

            // Qué clase de aviso es:
            //   'nueva'      -> la pidió el cliente por la web y falta que la confirme
            //   'agendada'   -> la agendó el barbero o el admin desde el panel
            //   'reagendada' -> se le cambió el día o la hora a una cita que ya existía
            const tipo = datos.tipo || 'nueva';
            const antes = datos.antes
                ? `${fechaEnPalabras(datos.antes.fecha)} a las ${datos.antes.hora} hrs`
                : '';

            // ---- Cliente ----
            if (datos.correoCliente) {
                const filas =
                    filaCorreo('Día y hora', escaparHtmlCorreo(cuando)) +
                    (nombreBarbero ? filaCorreo('Profesional', escaparHtmlCorreo(nombreBarbero)) : '') +
                    filaCorreo('Servicios', escaparHtmlCorreo(listaServicios)) +
                    (total > 0 ? filaCorreo('Total', pesos(total)) : '');

                const primerNombre = escaparHtmlCorreo(String(datos.cliente || '').split(' ')[0]);
                let asunto, titulo, saludo, cuerpo, boton, pie;

                if (tipo === 'reagendada') {
                    asunto = `Tu hora cambió de día u hora · ${CONFIG.NOMBRE_LOCAL}`;
                    titulo = 'Hora reagendada';
                    saludo = `${primerNombre}, movimos tu hora`;
                    cuerpo = (antes ? cajaReagenda(antes, cuando) : '') + filas +
                        `<p style="margin:22px 0 0 0; font-family:Arial,Helvetica,sans-serif; font-size:14px; line-height:1.6; color:#a0a0a0;">
                            Tu hora quedó agendada para el nuevo horario. Si no te acomoda, escríbenos y la movemos.</p>`;
                    pie = 'Este correo reemplaza al de tu reserva anterior.';
                } else if (tipo === 'agendada') {
                    asunto = `Tu hora en ${CONFIG.NOMBRE_LOCAL} quedó agendada`;
                    titulo = 'Hora agendada';
                    saludo = `${primerNombre}, tu hora quedó agendada`;
                    cuerpo = filas +
                        `<p style="margin:22px 0 0 0; font-family:Arial,Helvetica,sans-serif; font-size:14px; line-height:1.6; color:#a0a0a0;">
                            Te esperamos. Si no puedes asistir, avísanos con tiempo para liberar el cupo.</p>`;
                    pie = 'Reserva tomada en el local.';
                } else {
                    asunto = `Confirma tu hora en ${CONFIG.NOMBRE_LOCAL}`;
                    titulo = 'Falta un último paso';
                    saludo = `${primerNombre}, tenemos tu hora reservada`;
                    cuerpo = filas +
                        `<p style="margin:22px 0 0 0; font-family:Arial,Helvetica,sans-serif; font-size:14px; line-height:1.6; color:#a0a0a0;">
                            Tu hora todavía está <strong style="color:#ffffff;">pendiente</strong>. Confírmala con el botón de abajo para dejarla asegurada.</p>`;
                    boton = { url: `${CONFIG.URL_PUBLICA}/api/public/confirm/${datos.codigo || datos.citaId}`, texto: 'CONFIRMAR MI CITA' };
                    pie = 'Si no solicitaste esta reserva, puedes ignorar este correo.';
                }

                enviar(datos.correoCliente, asunto, plantillaCorreo({ titulo, saludo, cuerpo, boton, pie }));
            }

            // ---- Barbero ----
            if (barbero && barbero.email) {
                const filas =
                    filaCorreo('Cliente', escaparHtmlCorreo(datos.cliente || 'Sin nombre')) +
                    filaCorreo('Día y hora', escaparHtmlCorreo(cuando)) +
                    filaCorreo('Servicios', escaparHtmlCorreo(listaServicios)) +
                    (total > 0 ? filaCorreo('Total', pesos(total)) : '') +
                    (datos.telefono ? filaCorreo('Teléfono', `<a href="https://wa.me/${String(datos.telefono).replace(/\D/g, '')}" style="color:#ffffff; text-decoration:none;">${escaparHtmlCorreo(datos.telefono)}</a>`) : '') +
                    (datos.mensaje ? cajaMensaje(datos.mensaje) : '');

                const primerNombre = escaparHtmlCorreo(String(barbero.name || '').split(' ')[0]);
                let asunto, titulo, saludo, cuerpo, pie;

                if (tipo === 'reagendada') {
                    asunto = `Hora reagendada: ${datos.cliente} · ${fechaEnPalabras(datos.fecha)} ${datos.hora} hrs`;
                    titulo = 'Hora reagendada';
                    saludo = `${primerNombre}, se movió una hora de tu agenda`;
                    cuerpo = (antes ? cajaReagenda(antes, cuando) : '') + filas;
                    pie = 'Al cliente también se le avisó por correo.';
                } else if (tipo === 'agendada') {
                    asunto = `Nueva reserva: ${datos.cliente} · ${fechaEnPalabras(datos.fecha)} ${datos.hora} hrs`;
                    titulo = 'Reserva nueva';
                    saludo = `${primerNombre}, se agendó una hora`;
                    cuerpo = filas;
                    pie = 'Reserva tomada desde el panel.';
                } else {
                    asunto = `Nueva reserva: ${datos.cliente} · ${fechaEnPalabras(datos.fecha)} ${datos.hora} hrs`;
                    titulo = 'Reserva nueva';
                    saludo = `${primerNombre}, te agendaron una hora`;
                    cuerpo = filas;
                    pie = 'La reserva queda pendiente hasta que el cliente la confirme desde su correo.';
                }

                enviar(barbero.email, asunto, plantillaCorreo({
                    titulo, saludo, cuerpo,
                    boton: { url: `${CONFIG.URL_PUBLICA}/administracion`, texto: 'VER MI AGENDA' },
                    pie
                }));
            }
        });
    });
}

// --- Confirmación de la cita desde el correo ---
app.get('/api/public/confirm/:id', (req, res) => {
    const { id } = req.params;
    // Los enlaces nuevos traen un código secreto. Los correos enviados antes de
    // este cambio traen el número de cita, y se siguen aceptando para no dejarlos rotos.
    const esCodigo = /^[0-9a-f]{32}$/.test(String(id));
    const condicion = esCodigo ? 'confirm_token = ?' : 'id = ? AND confirm_token IS NULL';
    db.run(`UPDATE appointments SET status = 'confirmada', confirmation_sent = 1
            WHERE ${condicion} AND status = 'pendiente'`, [id], function (err) {
        if (err) return res.status(500).send('Error en la base de datos.');

        const yaEstaba = this.changes === 0;
        const titulo = yaEstaba ? 'Tu cita ya estaba confirmada' : '¡Cita Confirmada!';
        const texto = yaEstaba
            ? 'No hace falta hacer nada más.'
            : `Tu espacio en ${CONFIG.NOMBRE_LOCAL} está asegurado.`;

        res.send(`
            <!DOCTYPE html>
            <html lang="es">
            <head>
                <meta charset="UTF-8">
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
                <title>Cita Confirmada | K-OS</title>
                <link href="https://fonts.googleapis.com/css2?family=Poppins:wght@300;400;600;800&display=swap" rel="stylesheet">
                <style>
                    body { font-family: 'Poppins', sans-serif; background-color: #121212; color: #fff; display: flex; justify-content: center; align-items: center; height: 100vh; margin: 0; background-image: radial-gradient(circle at top right, rgba(0, 49, 255, 0.15), transparent 50%); }
                    .card { background: #262626; padding: 40px 30px; border-radius: 16px; border: 1px solid #0031ff; text-align: center; max-width: 400px; box-shadow: 0 15px 35px rgba(0, 0, 0, 0.6); }
                    .icon { width: 60px; height: 60px; background: rgba(0, 49, 255, 0.1); color: #0031ff; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 30px; margin: 0 auto 20px auto; border: 1px solid #0031ff; }
                </style>
            </head>
            <body>
                <div class="card">
                    <img src="${LOGO_CORREO}" alt="${CONFIG.NOMBRE_LOCAL}" style="width: 130px; max-width: 70%; height: auto; margin-bottom: 22px;">
                    <div class="icon">✓</div>
                    <h2 style="margin-top: 0; text-transform: uppercase; letter-spacing: 1px;">${titulo}</h2>
                    <p style="color: #a0a0a0; font-size: 0.95em; line-height: 1.5;">${texto}<br><br><span style="color:#fff; font-weight:600;">Nos vemos en la silla.</span></p>
                </div>
            </body>
            </html>
        `);
    });
});

// =====================================================================
//  WEBHOOKS DE WHATSAPP (base para el futuro chatbot)
// =====================================================================

app.get('/api/whatsapp/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode && token) {
        if (mode === 'subscribe' && token === CONFIG.WHATSAPP_VERIFY_TOKEN) {
            console.log('✅ Webhook de WhatsApp verificado exitosamente por Meta.');
            res.status(200).send(challenge);
        } else {
            res.sendStatus(403);
        }
    } else {
        res.status(400).send('Faltan parámetros de verificación');
    }
});

app.post('/api/whatsapp/webhook', (req, res) => {
    const body = req.body;
    if (body && body.object) {
        try {
            const cambio = body.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
            if (cambio) {
                console.log(`📩 [NUEVO WHATSAPP] De: ${cambio.from} | Mensaje: "${cambio.text?.body || ''}"`);
            }
        } catch (e) {
            console.error('Error leyendo el mensaje de WhatsApp:', e.message);
        }
        res.sendStatus(200);
    } else {
        res.sendStatus(404);
    }
});

// =====================================================================
//  MEMBRESÍA: consultar, configurar y registrar pagos
//  Ver: admin y superadmin.  Cambiar: solo superadmin.
// =====================================================================

// Estado actual + historial de pagos
app.get('/api/membership', soloAdmin, (req, res) => {
    db.get(`SELECT * FROM membership WHERE id = 1`, [], (err, fila) => {
        if (err) return fallo(res, err);
        const estado = estadoMembresia(fila);
        membresiaCache = estado;
        db.all(`SELECT * FROM membership_payments ORDER BY paid_at DESC, id DESC LIMIT 60`, [], (err2, pagos) => {
            res.json({
                ...estado,
                manual_block: Number((fila && fila.manual_block) || 0) === 1,
                puede_editar: req.user.role === 'superadmin',
                pagos: err2 ? [] : (pagos || [])
            });
        });
    });
});

// Cambiar el plan: monto, día de cobro, días de gracia, próxima fecha
app.put('/api/membership', soloSuper, (req, res) => {
    const { plan_name, amount, billing_day, grace_days, next_due, contact, notes } = req.body || {};
    const dia = Math.min(28, Math.max(1, Number(billing_day) || 5));
    const gracia = grace_days === undefined || grace_days === null || grace_days === ''
        ? null : Math.min(60, Math.max(0, Number(grace_days) || 0));
    const monto = Math.max(0, Number(amount) || 0);
    const vence = (typeof next_due === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(next_due)) ? next_due : null;

    // COALESCE en todos: si un campo no viene en la petición, se conserva el que había.
    const oNulo = (v, max) => (v === undefined || v === null) ? null : String(v).trim().slice(0, max);
    db.run(`UPDATE membership SET plan_name = COALESCE(?, plan_name), amount = ?, billing_day = ?,
            grace_days = COALESCE(?, grace_days), next_due = COALESCE(?, next_due),
            contact = COALESCE(?, contact), notes = COALESCE(?, notes), updated_at = ? WHERE id = 1`,
        [oNulo(plan_name, 80) || null, monto, dia, gracia, vence,
         oNulo(contact, 160), oNulo(notes, 500),
         new Date().toISOString()],
        function (err) {
            if (err) return fallo(res, err);
            refrescarMembresia((estado) => res.json({ success: true, ...estado }));
        });
});

// Registrar un pago recibido: corre la fecha de vencimiento un mes y desbloquea
app.post('/api/membership/payments', soloSuper, (req, res) => {
    const { amount, paid_at, method, reference, months } = req.body || {};
    const monto = Math.max(0, Number(amount) || 0);
    const fecha = (typeof paid_at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(paid_at))
        ? paid_at : fechaLocal(new Date());
    const meses = Math.min(24, Math.max(1, Number(months) || 1));

    db.get(`SELECT * FROM membership WHERE id = 1`, [], (err, fila) => {
        if (err) return fallo(res, err);
        // Si ya venía atrasado, el nuevo período arranca hoy; si estaba al día, se suma al vencimiento
        const base = (fila && fila.next_due && diasEntre(fechaLocal(new Date()), fila.next_due) > 0)
            ? fila.next_due : fechaLocal(new Date());
        // El "día de cobro" del plan manda: si está configurado el 5, el nuevo
        // vencimiento cae el 5, no el día en que se registró el pago.
        let cubreHasta = sumarMes(base, meses);
        const diaCobro = Number(fila && fila.billing_day);
        if (diaCobro >= 1 && diaCobro <= 28) {
            cubreHasta = cubreHasta.slice(0, 8) + String(diaCobro).padStart(2, '0');
            // Si al ajustar el día quedó en el pasado, se corre al mes siguiente
            if (diasEntre(fechaLocal(new Date()), cubreHasta) <= 0) cubreHasta = sumarMes(cubreHasta, 1);
        }

        db.run(`INSERT INTO membership_payments (amount, paid_at, covers_until, method, reference, registered_by, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [monto, fecha, cubreHasta, String(method || 'transferencia').slice(0, 40),
             String(reference || '').trim().slice(0, 160), req.user.username, new Date().toISOString()],
            function (err2) {
                if (err2) return fallo(res, err2);
                // Al registrar un pago se levanta cualquier bloqueo
                db.run(`UPDATE membership SET next_due = ?, manual_block = 0, state = 'activa', updated_at = ?
                        WHERE id = 1`, [cubreHasta, new Date().toISOString()], (err3) => {
                    if (err3) return fallo(res, err3);
                    refrescarMembresia((estado) => res.json({ success: true, id: this.lastID, ...estado }));
                });
            });
    });
});

// Borrar un pago mal registrado (no mueve la fecha: se corrige a mano si hace falta)
app.delete('/api/membership/payments/:id', soloSuper, (req, res) => {
    db.run(`DELETE FROM membership_payments WHERE id = ?`, [req.params.id], function (err) {
        if (err) return fallo(res, err);
        res.json({ success: true, borrados: this.changes });
    });
});

// Bloquear / desbloquear / cancelar / reactivar a mano
app.post('/api/membership/estado', soloSuper, (req, res) => {
    const accion = String((req.body && req.body.accion) || '').toLowerCase();
    let sql = null, params = [new Date().toISOString()];

    if (accion === 'bloquear') sql = `UPDATE membership SET manual_block = 1, updated_at = ? WHERE id = 1`;
    else if (accion === 'desbloquear') sql = `UPDATE membership SET manual_block = 0, state = 'activa', updated_at = ? WHERE id = 1`;
    else if (accion === 'cancelar') sql = `UPDATE membership SET state = 'cancelada', updated_at = ? WHERE id = 1`;
    else if (accion === 'reactivar') sql = `UPDATE membership SET state = 'activa', manual_block = 0, updated_at = ? WHERE id = 1`;
    else return res.status(400).json({ success: false, error: 'Acción no reconocida.' });

    db.run(sql, params, (err) => {
        if (err) return fallo(res, err);
        refrescarMembresia((estado) => res.json({ success: true, ...estado }));
    });
});

// Para la página pública: solo dice si el local está atendiendo o no
app.get('/api/public/membership', (req, res) => {
    res.json({ activo: !(membresiaCache && membresiaCache.blocked) });
});

// Prueba piloto de la tarjeta de fidelización (kosbarberstudio.cl/pruebapiloto). Todo está en
// src/fidelizacion.js, con su propia base: si ese archivo no está, la agenda funciona igual.
try { require('./fidelizacion')({ app, db, CONFIG, SQL_MONTO, telefonoChile, nombrePropio, correoLimpio, claveCorreo, fechaLocal, plantillaCorreo, filaCorreo, escaparHtmlCorreo, resend, CORREOS_ACTIVOS, CARPETA_PUBLICA }); } catch (e) { console.error('⚠️  Tarjeta de fidelización desactivada:', e.message); }

// =====================================================================
//  RED DE SEGURIDAD
//  Si algo falla de forma inesperada, el servidor avisa pero NO se apaga.
// =====================================================================

app.use((err, req, res, next) => {
    // Datos mal formados (típico de robots que escanean internet): se rechazan sin llenar el registro de errores
    if (err && err.type === 'entity.parse.failed') return res.status(400).json({ success: false, error: 'Datos inválidos.' });
    console.error('Error no controlado:', err.message);
    res.status(500).json({ success: false, error: 'Error interno del servidor.' });
});

process.on('uncaughtException', (err) => {
    console.error('⚠️  Excepción no capturada (el servidor sigue en pie):', err.message);
});

process.on('unhandledRejection', (err) => {
    console.error('⚠️  Promesa rechazada sin manejar:', err && err.message);
});

app.listen(PORT, () => {
    console.log(`\n🚀 Servidor corriendo en http://localhost:${PORT}`);
    console.log(`   Panel:  http://localhost:${PORT}${RUTA_ADMIN}`);
    console.log(`   Web:    http://localhost:${PORT}${RUTA_AGENDA}\n`);
});
