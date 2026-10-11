// =====================================================================
//  K-OS BARBER STUDIO — TARJETA DE FIDELIZACIÓN (PRUEBA PILOTO)
//  ---------------------------------------------------------------
//  Tarjeta de sellos para los clientes: cada corte atendido suma un sello y,
//  al juntar los necesarios, el siguiente corte tiene un premio. Cada barbero
//  elige su premio (corte gratis, % de descuento o un producto con su valor).
//
//    kosbarberstudio.cl/pruebapiloto           inscripción y tarjeta del cliente
//    kosbarberstudio.cl/pruebapiloto/t/XXXX    la tarjeta de un cliente (su enlace)
//    kosbarberstudio.cl/pruebapiloto/panel     página para barberos y administración
//
//  SEPARADO DE LA AGENDA A PROPÓSITO:
//   - Tiene su propia base de datos: src/fidelizacion.sqlite
//   - De la base de la agenda SOLO LEE (clientes y citas atendidas). Nunca escribe.
//   - Lo carga una sola línea al final de server.js, dentro de un try/catch:
//     si este archivo no está, la agenda funciona igual.
//
//  PARA QUITARLO DEL TODO:
//   1. Borrar la línea "fidelizacion" del final de server.js (opcional: sin
//      este archivo, esa línea solo anota un aviso).
//   2. Borrar este archivo, la carpeta public/fidelizacion y src/fidelizacion.sqlite.
//
//  REGLAS DE LOS SELLOS (acordadas con Alejandro, octubre 2026):
//   - Un sello por cada cita ATENDIDA con al menos un servicio del listado
//     (un "monto extra" sin servicios no cuenta), desde el día de la inscripción.
//   - Máximo un sello por día.
//   - El cliente se reconoce por su teléfono (últimos 8 dígitos).
//   - La cita en que se usa el beneficio NO suma sello.
//   - Referidos: gana UN sello el que invitó, cuando su amigo es cliente nuevo
//     (sin cortes atendidos antes de inscribirse) y hace su primer corte.
//   - El premio lo define y lo paga el barbero que atiende la cita donde se usa:
//     la página de control muestra cuánto suma por barbero. La caja de la agenda
//     NO se modifica.
//   - Dos modos (Ajustes): "toda la barbería" (los sellos se juntan con cualquier
//     barbero) o "por barbero" (cada barbero lleva su propia cuenta de sellos con
//     el cliente; el sello de un referido va al barbero que le hizo su primer corte).
//   - El recordatorio "ya toca corte" aprende cada cuánto viene cada cliente
//     (la mediana de sus últimos cortes) y avisa unos días después de esa fecha.
// =====================================================================

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const sqlite3 = require('sqlite3');

module.exports = function iniciarFidelizacion(h) {
    const { app, db, CONFIG, SQL_MONTO, telefonoChile, nombrePropio, correoLimpio, fechaLocal,
        plantillaCorreo, filaCorreo, escaparHtmlCorreo, resend, CORREOS_ACTIVOS, CARPETA_PUBLICA } = h;

    const RUTA = '/pruebapiloto';
    const CARPETA = path.join(CARPETA_PUBLICA, 'fidelizacion');
    const fdb = new sqlite3.Database(path.join(__dirname, 'fidelizacion.sqlite'));

    // ---------------------------------------------------------------
    //  Ayudantes de base de datos (con promesas, para leer más claro)
    // ---------------------------------------------------------------
    const todas = (base, sql, p = []) => new Promise((ok, mal) => base.all(sql, p, (e, r) => e ? mal(e) : ok(r || [])));
    const una = (base, sql, p = []) => new Promise((ok, mal) => base.get(sql, p, (e, r) => e ? mal(e) : ok(r)));
    const ejecutar = (base, sql, p = []) => new Promise((ok, mal) => base.run(sql, p, function (e) { e ? mal(e) : ok(this); }));

    const listo = (async () => {
        await ejecutar(fdb, `CREATE TABLE IF NOT EXISTS fid_tarjetas (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            token TEXT UNIQUE NOT NULL,          -- va en el enlace de la tarjeta del cliente
            codigo TEXT UNIQUE NOT NULL,         -- código corto para referidos y para buscarlo
            nombre TEXT NOT NULL,
            telefono TEXT NOT NULL,
            cola TEXT UNIQUE NOT NULL,           -- últimos 8 dígitos del teléfono
            correo TEXT,
            acepta_avisos INTEGER DEFAULT 0,
            referido_por INTEGER,
            creada TEXT NOT NULL,                -- fecha de inscripción (hora de Chile)
            creada_en INTEGER
        )`);
        await ejecutar(fdb, `CREATE TABLE IF NOT EXISTS fid_canjes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tarjeta_id INTEGER NOT NULL,
            cita_id INTEGER UNIQUE NOT NULL,     -- una cita solo puede tener un beneficio
            fecha TEXT NOT NULL,
            barber_id INTEGER,
            barbero TEXT,
            tipo TEXT NOT NULL,                  -- gratis | descuento
            porcentaje INTEGER,
            precio INTEGER NOT NULL,             -- lo que valía la cita
            monto INTEGER NOT NULL,              -- lo que se descontó (lo paga el barbero)
            sellos_usados INTEGER NOT NULL,
            creado_por TEXT,
            creado_en INTEGER
        )`);
        await ejecutar(fdb, `CREATE TABLE IF NOT EXISTS fid_avisos (
            tarjeta_id INTEGER NOT NULL,
            clave TEXT NOT NULL,
            enviado_en INTEGER,
            PRIMARY KEY (tarjeta_id, clave)
        )`);
        await ejecutar(fdb, `CREATE TABLE IF NOT EXISTS fid_config (clave TEXT PRIMARY KEY, valor TEXT)`);
        // El premio que eligió cada barbero (si no eligió, se usa el del local)
        await ejecutar(fdb, `CREATE TABLE IF NOT EXISTS fid_premios (
            barber_id INTEGER PRIMARY KEY,
            tipo TEXT NOT NULL,                  -- gratis | descuento | producto
            porcentaje INTEGER,
            texto TEXT,                          -- el producto o lo que regala
            valor INTEGER,                       -- lo que vale ese producto (lo paga el barbero)
            actualizado_por TEXT,
            actualizado_en INTEGER
        )`);
        // Columnas que llegaron después: se agregan sin tocar lo ya guardado
        const columnas = (await todas(fdb, `PRAGMA table_info(fid_canjes)`)).map(c => c.name);
        if (!columnas.includes('texto')) await ejecutar(fdb, `ALTER TABLE fid_canjes ADD COLUMN texto TEXT`);
    })();
    listo.catch(e => console.error('⚠️  Tarjeta de fidelización: no se pudo preparar su base:', e.message));

    // ---------------------------------------------------------------
    //  Configuración del programa (se cambia desde la página de control)
    // ---------------------------------------------------------------
    const POR_DEFECTO = {
        activo: '1',          // inscripciones abiertas
        meta: '5',            // sellos para ganar el beneficio
        tipo: 'gratis',       // premio del local (para el barbero que no eligió el suyo): gratis | descuento
        porcentaje: '50',     // solo si es descuento
        modo: 'local',        // local: sellos con cualquier barbero | barbero: cada barbero lleva su cuenta
        avisos: '0',          // recordatorios automáticos por correo (parten apagados)
        margen: '3',          // días de atraso, sobre lo que suele demorar el cliente, antes del "ya toca corte"
        dias_vuelve: '30',    // si todavía no se sabe cada cuánto viene, se usa esto
        ultimo_envio: ''      // último día en que corrieron los recordatorios
    };
    const entre = (n, min, max, def) => { n = parseInt(n, 10); return isNaN(n) ? def : Math.min(max, Math.max(min, n)); };

    async function leerConfig() {
        const filas = await todas(fdb, `SELECT clave, valor FROM fid_config`);
        const v = { ...POR_DEFECTO };
        filas.forEach(f => { v[f.clave] = f.valor; });
        return {
            activo: v.activo === '1',
            meta: entre(v.meta, 2, 20, 5),
            tipo: v.tipo === 'descuento' ? 'descuento' : 'gratis',
            porcentaje: entre(v.porcentaje, 5, 100, 50),
            modo: v.modo === 'barbero' ? 'barbero' : 'local',
            avisos: v.avisos === '1',
            margen: entre(v.margen, 1, 15, 3),
            dias_vuelve: entre(v.dias_vuelve, 7, 120, 30),
            ultimo_envio: v.ultimo_envio || ''
        };
    }
    const guardarConfig = (clave, valor) =>
        ejecutar(fdb, `INSERT INTO fid_config (clave, valor) VALUES (?, ?)
                       ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor`, [clave, String(valor)]);

    // ---------------------------------------------------------------
    //  Premios: cada barbero elige el suyo; si no eligió, va el del local
    // ---------------------------------------------------------------
    const describirPremio = (p) => p.tipo === 'gratis' ? 'Corte gratis'
        : p.tipo === 'descuento' ? `${p.porcentaje}% de descuento en el corte`
        : String(p.texto || 'Premio sorpresa');
    // "y el 6º va gratis" / "y el 6º va con 30% de descuento" / "y con el 6º te llevas una cera"
    const frasePremio = (p, n) => p.tipo === 'gratis' ? `y el ${n}º va gratis`
        : p.tipo === 'descuento' ? `y el ${n}º va con ${p.porcentaje}% de descuento`
        : `y con el ${n}º te llevas: ${p.texto}`;
    // Lo que paga el barbero y lo que paga el cliente en la cita del premio
    const montosPremio = (p, precio) => {
        if (p.tipo === 'gratis') return { monto: precio, cobrar: 0 };
        if (p.tipo === 'descuento') { const m = Math.round(precio * p.porcentaje / 100); return { monto: m, cobrar: precio - m }; }
        return { monto: Math.round(Number(p.valor) || 0), cobrar: precio };
    };

    async function leerPremios(cfg) {
        const defecto = { tipo: cfg.tipo, porcentaje: cfg.porcentaje, texto: null, valor: null, propio: false };
        const barberos = await todas(db, `SELECT id, name, IFNULL(status, 'activo') as status FROM barbers ORDER BY id`);
        const filas = await todas(fdb, `SELECT * FROM fid_premios`);
        const porBarbero = new Map(filas.map(f => [f.barber_id, { tipo: f.tipo, porcentaje: f.porcentaje, texto: f.texto, valor: f.valor, propio: true }]));
        const nombres = new Map(barberos.map(b => [b.id, b.name]));
        const de = (barberId) => porBarbero.get(Number(barberId)) || defecto;
        const lista = barberos.filter(b => b.status !== 'inactivo').map(b => ({ barber_id: b.id, barbero: b.name, ...de(b.id), descripcion: describirPremio(de(b.id)) }));
        // Si todos los barberos dan lo mismo, la tarjeta lo dice directo
        const distintos = new Set(lista.map(x => x.descripcion));
        const unico = lista.length === 0 ? defecto : (distintos.size === 1 ? de(lista[0].barber_id) : null);
        return { defecto, de, lista, unico, nombres };
    }

    const textoPrograma = (cfg, premios) => {
        const conQuien = cfg.modo === 'barbero' ? ' con tu barbero' : '';
        return premios.unico ? `Junta ${cfg.meta} cortes${conQuien} ${frasePremio(premios.unico, cfg.meta + 1)}`
            : `Junta ${cfg.meta} cortes${conQuien} y el ${cfg.meta + 1}º tiene premio`;
    };

    // ---------------------------------------------------------------
    //  Ayudantes generales
    // ---------------------------------------------------------------
    const hoy = () => fechaLocal(new Date());
    const sumarDias = (fecha, dias) => { const d = new Date(fecha + 'T12:00:00'); d.setDate(d.getDate() + dias); return fechaLocal(d); };
    const diasDesde = (fecha) => Math.round((Date.parse(hoy() + 'T12:00:00') - Date.parse(fecha + 'T12:00:00')) / 86400000);
    const colaTelefono = (t) => { const n = String(t || '').replace(/\D/g, ''); return n.length >= 8 ? n.slice(-8) : ''; };
    const esCorte = (ids) => /^\d+(,\d+)*$/.test(String(ids || '').trim());
    const correoValido = (c) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(c || ''));
    const tokenValido = (t) => /^[A-Za-z0-9_-]{20,64}$/.test(String(t || ''));
    const enlaceTarjeta = (t) => `${CONFIG.URL_PUBLICA}${RUTA}/t/${t.token}`;
    const nuevoToken = () => crypto.randomBytes(18).toString('base64url');
    const ocultarTelefono = (t) => String(t || '').replace(/\d(?=(?:\D*\d){4})/g, '•');
    const ocultarCorreo = (c) => { const [u, d] = String(c || '').split('@'); return d ? `${u.slice(0, 2)}•••@${d}` : ''; };

    const sinPermiso = (res) => res.status(403).json({ success: false, error: 'No tienes permiso para esta acción.' });
    const esAdmin = (req) => req.user && ['admin', 'superadmin'].includes(req.user.role);
    const conSesion = (req) => !!(req.user && ['admin', 'superadmin', 'barber'].includes(req.user.role));

    // Cualquier error queda en el registro y el cliente recibe un mensaje claro;
    // nunca tumba el servidor ni afecta a la agenda.
    const ruta = (fn) => (req, res) => listo.then(() => fn(req, res)).catch(e => {
        console.error('⚠️  Tarjeta de fidelización:', e && e.message);
        if (!res.headersSent) res.status(500).json({ success: false, error: 'Error interno de la tarjeta de fidelización.' });
    });

    // Freno simple para que nadie llene el sistema de inscripciones falsas
    const intentos = new Map();
    const frenado = (clave, max, ventanaMs) => {
        const ahora = Date.now();
        const lista = (intentos.get(clave) || []).filter(t => ahora - t < ventanaMs);
        lista.push(ahora);
        intentos.set(clave, lista);
        return lista.length > max;
    };
    const ipDe = (req) => String(req.headers['cf-connecting-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0]
        || (req.socket && req.socket.remoteAddress) || '').trim();

    // ---------------------------------------------------------------
    //  EL CÁLCULO: sellos, beneficios y referidos de cada tarjeta.
    //  No se guardan los sellos: se cuentan siempre desde las citas atendidas.
    //  Así, si una cita deja de estar atendida, el sello desaparece solo.
    // ---------------------------------------------------------------
    async function calcular(opciones = {}) {
        const cfg = await leerConfig();
        const premios = await leerPremios(cfg);
        const porBarbero = cfg.modo === 'barbero';
        const tarjetas = await todas(fdb, `SELECT * FROM fid_tarjetas ORDER BY id`);
        const canjes = await todas(fdb, `SELECT * FROM fid_canjes ORDER BY fecha, id`);

        // Clientes de la agenda cuyo teléfono coincide con alguna tarjeta
        const colas = new Set(tarjetas.map(t => t.cola));
        const clientes = await todas(db, `SELECT id, phone FROM clients WHERE phone IS NOT NULL AND TRIM(phone) <> ''`);
        const colaDeCliente = new Map();
        clientes.forEach(c => { const k = colaTelefono(c.phone); if (colas.has(k)) colaDeCliente.set(c.id, k); });

        const ids = [...colaDeCliente.keys()];
        const citas = ids.length ? await todas(db, `SELECT a.id, a.client_id, a.date, a.time, a.barber_id, a.service_ids
            FROM appointments a WHERE a.status = 'atendida' AND a.client_id IN (SELECT value FROM json_each(?))`,
            [JSON.stringify(ids)]) : [];
        const cortesPorCola = new Map();
        citas.filter(c => esCorte(c.service_ids)).forEach(c => {
            const k = colaDeCliente.get(c.client_id);
            if (!cortesPorCola.has(k)) cortesPorCola.set(k, []);
            cortesPorCola.get(k).push(c);
        });

        const excluidas = new Set(canjes.map(c => c.cita_id));
        if (opciones.excluirCita) excluidas.add(Number(opciones.excluirCita));
        const canjesPorTarjeta = new Map();
        canjes.forEach(c => {
            if (!canjesPorTarjeta.has(c.tarjeta_id)) canjesPorTarjeta.set(c.tarjeta_id, []);
            canjesPorTarjeta.get(c.tarjeta_id).push(c);
        });

        // Primera pasada: visitas propias de cada tarjeta
        const estados = new Map();
        tarjetas.forEach(t => {
            const cortes = (cortesPorCola.get(t.cola) || []).slice()
                .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
            const previas = cortes.filter(c => c.date < t.creada).length;
            // Un sello por día como máximo (por barbero, si cada barbero lleva su cuenta)
            const vistos = new Set();
            const visitas = [];
            cortes.filter(c => c.date >= t.creada && !excluidas.has(c.id)).forEach(c => {
                const clave = porBarbero ? `${c.date}|${c.barber_id}` : c.date;
                if (!vistos.has(clave)) { vistos.add(clave); visitas.push(c); }
            });
            const ultima = cortes.length ? cortes[cortes.length - 1].date : null;

            // Cada cuánto viene: la mediana de sus últimos intervalos entre cortes
            const fechas = [...new Set(cortes.map(c => c.date))];
            const intervalos = [];
            for (let i = 1; i < fechas.length; i++) {
                const d = Math.round((Date.parse(fechas[i] + 'T12:00:00') - Date.parse(fechas[i - 1] + 'T12:00:00')) / 86400000);
                if (d > 0) intervalos.push(d);
            }
            const ultimos = intervalos.slice(-6).sort((a, b) => a - b);
            let frecuencia = null;
            if (ultimos.length) {
                const m = ultimos.length % 2 ? ultimos[(ultimos.length - 1) / 2]
                    : (ultimos[ultimos.length / 2 - 1] + ultimos[ultimos.length / 2]) / 2;
                frecuencia = Math.min(90, Math.max(7, Math.round(m)));
            }
            estados.set(t.id, { tarjeta: t, previas, visitas, ultima_visita: ultima, frecuencia,
                canjes: canjesPorTarjeta.get(t.id) || [] });
        });

        // Segunda pasada: referidos que ya cuentan y la cuenta de sellos de cada "ámbito"
        // (uno solo en el modo de toda la barbería; uno por barbero en el otro modo)
        estados.forEach((e, id) => {
            const invitados = tarjetas.filter(r => r.referido_por === id);
            const efectivos = invitados.filter(r => {
                const er = estados.get(r.id);
                return er.previas === 0 && er.visitas.length >= 1;
            });
            const ambitos = new Map();
            const ambito = (barberId) => {
                const k = porBarbero ? Number(barberId) || 0 : 0;
                if (!ambitos.has(k)) ambitos.set(k, { barber_id: porBarbero ? k : null, sellos: 0, usados: 0, canjes: 0 });
                return ambitos.get(k);
            };
            if (!porBarbero) ambito(0);
            e.visitas.forEach(v => { ambito(v.barber_id).sellos++; });
            // El sello del referido va al barbero que le hizo su primer corte al amigo
            efectivos.forEach(r => { ambito(estados.get(r.id).visitas[0].barber_id).sellos++; });
            e.canjes.forEach(c => { const a = ambito(c.barber_id); a.usados += Number(c.sellos_usados || 0); a.canjes++; });

            const lista = [...ambitos.values()].map(a => {
                const actuales = a.sellos - a.usados;
                const disponibles = actuales >= cfg.meta ? Math.floor(actuales / cfg.meta) : 0;
                return { ...a, barbero: a.barber_id ? (premios.nombres.get(a.barber_id) || '') : null,
                    progreso: Math.max(0, actuales - disponibles * cfg.meta), disponibles,
                    faltan: disponibles > 0 ? 0 : Math.max(0, cfg.meta - Math.max(0, actuales)) };
            }).sort((a, b) => (b.disponibles - a.disponibles) || (b.progreso - a.progreso));
            const principal = lista[0] || { barber_id: null, barbero: null, sellos: 0, progreso: 0, disponibles: 0, faltan: cfg.meta, canjes: 0 };

            Object.assign(e, {
                referidos: { invitados: invitados.length, efectivos: efectivos.length, lista: invitados.map(r => ({
                    id: r.id, nombre: r.nombre, cuenta: efectivos.includes(r) })) },
                ambitos: lista,
                principal,
                sellos_totales: e.visitas.length + efectivos.length,
                progreso: principal.progreso,
                disponibles: lista.reduce((s, a) => s + a.disponibles, 0),
                faltan: principal.faltan
            });
        });
        return { cfg, premios, tarjetas, canjes, estados, colaDeCliente };
    }

    // El ámbito donde se cuenta una cita: el único (toda la barbería) o el de su barbero
    const ambitoDeCita = (e, cfg, barberId) => cfg.modo === 'barbero'
        ? e.ambitos.find(a => String(a.barber_id) === String(barberId))
        : e.ambitos[0];

    const vistaAmbito = (a, premios) => ({
        barber_id: a.barber_id, barbero: a.barbero, sellos: a.progreso, disponibles: a.disponibles, faltan: a.faltan,
        premio: a.barber_id ? describirPremio(premios.de(a.barber_id)) : null
    });

    // Lo que ve el cliente en su tarjeta (sin teléfono ni correo completos)
    const vistaCliente = (e, cfg, premios) => ({
        nombre: e.tarjeta.nombre,
        codigo: e.tarjeta.codigo,
        miembro_desde: e.tarjeta.creada,
        meta: cfg.meta,
        modo: cfg.modo,
        programa: textoPrograma(cfg, premios),
        premio_unico: premios.unico ? describirPremio(premios.unico) : null,
        premios: premios.lista.map(p => ({ barbero: p.barbero, premio: p.descripcion })),
        ambitos: e.ambitos.map(a => vistaAmbito(a, premios)),
        sellos: e.progreso,
        disponibles: e.disponibles,
        faltan: e.faltan,
        ultima_visita: e.ultima_visita,
        visitas: e.visitas.length,
        canjes: e.canjes.length,
        referidos: { invitados: e.referidos.invitados, efectivos: e.referidos.efectivos },
        acepta_avisos: !!e.tarjeta.acepta_avisos,
        tiene_correo: !!e.tarjeta.correo,
        correo: ocultarCorreo(e.tarjeta.correo),
        local: CONFIG.NOMBRE_LOCAL || 'K-OS Barber Studio'
    });

    // Lo que ve el equipo en la página de control
    const vistaEquipo = (e, cfg, premios) => ({
        id: e.tarjeta.id,
        ...vistaCliente(e, cfg, premios),
        telefono: e.tarjeta.telefono,
        correo: e.tarjeta.correo || '',
        enlace: enlaceTarjeta(e.tarjeta),
        era_cliente: e.previas > 0,
        frecuencia: e.frecuencia,
        referido_por: e.tarjeta.referido_por || null
    });

    // ---------------------------------------------------------------
    //  Correos
    // ---------------------------------------------------------------
    function mandarCorreo(para, asunto, html) {
        if (!CORREOS_ACTIVOS || !para) return Promise.resolve(false);
        return resend.emails.send({ from: CONFIG.CORREO_REMITENTE, to: para, subject: asunto, html })
            .then(r => {
                if (r && r.error) { console.error(`⚠️  Tarjeta: no se pudo enviar el correo a ${para}: ${r.error.message || r.error.name}`); return false; }
                console.log(`✉️  Tarjeta: correo enviado a ${para}`);
                return true;
            })
            .catch(e => { console.error(`⚠️  Tarjeta: no se pudo enviar el correo a ${para}:`, e && e.message); return false; });
    }

    const parrafo = (t) => `<p style="margin:0 0 14px 0; font-family:Arial,Helvetica,sans-serif; font-size:14px; line-height:1.6; color:#a0a0a0;">${t}</p>`;
    const pieAvisos = (t) => `Recibes este aviso porque lo pediste al inscribir tu tarjeta.<br>
        <a href="${enlaceTarjeta(t)}?avisos=no" style="color:#6b6b6b;">Dejar de recibir avisos</a>`;

    function correoBienvenida(t, cfg, premios) {
        const nombre = escaparHtmlCorreo(String(t.nombre).split(' ')[0]);
        const premio = premios.unico ? describirPremio(premios.unico) : 'Lo elige tu barbero (míralo en tu tarjeta)';
        return plantillaCorreo({
            titulo: 'Tu tarjeta K-OS',
            saludo: `${nombre}, ya tienes tu tarjeta de sellos`,
            cuerpo: parrafo(`${escaparHtmlCorreo(textoPrograma(cfg, premios))}. Cada corte que te hagas en el local suma un sello solo, no tienes que hacer nada.`) +
                filaCorreo('Tu código', escaparHtmlCorreo(t.codigo)) +
                filaCorreo('Premio', escaparHtmlCorreo(premio)) +
                parrafo(`<br>Guarda tu tarjeta en la pantalla de inicio del celular para tenerla siempre a mano. Si invitas a un amigo que nunca ha venido, ganas un sello cuando él haga su primer corte.`),
            boton: { url: enlaceTarjeta(t), texto: 'VER MI TARJETA' },
            pie: 'Guarda este correo: el botón siempre abre tu tarjeta.'
        });
    }

    // Cuándo se le recuerda volver: unos días después de lo que suele demorar.
    // Si todavía no hay historial suficiente, se usan los días fijos de Ajustes.
    const diasParaRecordar = (e, cfg) => e.frecuencia ? e.frecuencia + cfg.margen : cfg.dias_vuelve;

    // Recordatorios: a lo más uno por cliente cada vez que se revisan, y nunca
    // el mismo dos veces (quedan anotados en fid_avisos).
    async function avisosPendientes() {
        const { cfg, premios, estados, colaDeCliente } = await calcular();
        const enviados = new Set((await todas(fdb, `SELECT tarjeta_id, clave FROM fid_avisos`)).map(a => a.tarjeta_id + '|' + a.clave));

        // Quien ya tiene una hora tomada no necesita que le recordemos volver
        const conHora = new Set();
        const ids = [...colaDeCliente.keys()];
        if (ids.length) {
            (await todas(db, `SELECT client_id FROM appointments WHERE status IN ('pendiente', 'confirmada')
                AND date >= ? AND client_id IN (SELECT value FROM json_each(?))`, [hoy(), JSON.stringify(ids)]))
                .forEach(c => conHora.add(colaDeCliente.get(c.client_id)));
        }
        const fuerte = (t) => `<strong style="color:#ffffff;">${escaparHtmlCorreo(t)}</strong>`;
        const premioDe = (a) => a.barber_id ? describirPremio(premios.de(a.barber_id))
            : (premios.unico ? describirPremio(premios.unico) : null);

        const lista = [];
        estados.forEach(e => {
            const t = e.tarjeta;
            if (!t.correo || !t.acepta_avisos) return;
            const nombre = escaparHtmlCorreo(String(t.nombre).split(' ')[0]);
            const conPremio = e.ambitos.find(a => a.disponibles > 0);
            const casi = e.ambitos.find(a => a.faltan === 1 && a.sellos > 0);
            const dias = e.ultima_visita ? diasDesde(e.ultima_visita) : 0;
            let aviso = null;
            if (conPremio) {
                const premio = premioDe(conPremio);
                const conQuien = conPremio.barbero ? ` con ${escaparHtmlCorreo(conPremio.barbero)}` : '';
                aviso = { tipo: 'beneficio', clave: `beneficio-${conPremio.barber_id || 0}-${conPremio.canjes}`,
                    asunto: premio ? `Tu premio te espera: ${premio} · ${CONFIG.NOMBRE_LOCAL}` : `Completaste tu tarjeta · ${CONFIG.NOMBRE_LOCAL}`,
                    saludo: `${nombre}, completaste tu tarjeta`,
                    cuerpo: parrafo(`Juntaste tus ${cfg.meta} sellos${conQuien}. ` + (premio
                        ? `En tu próximo corte te espera: ${fuerte(premio)}.`
                        : `Tu premio lo elige el barbero que te atienda: míralo en tu tarjeta.`) +
                        ` Reserva tu hora y muéstrale tu tarjeta a tu barbero.`) };
            } else if (casi) {
                const premio = premioDe(casi);
                aviso = { tipo: 'falta_uno', clave: `falta1-${casi.barber_id || 0}-${casi.canjes}`,
                    asunto: `Te falta 1 sello · ${CONFIG.NOMBRE_LOCAL}`,
                    saludo: `${nombre}, te falta un solo sello`,
                    cuerpo: parrafo(`Con tu próximo corte${casi.barbero ? ` con ${escaparHtmlCorreo(casi.barbero)}` : ''} completas la tarjeta` +
                        (premio ? `, y en el siguiente te espera: ${fuerte(premio)}.` : ', y el siguiente tiene premio.')) };
            } else if (e.ultima_visita && dias >= 7 && dias >= diasParaRecordar(e, cfg) && !conHora.has(t.cola)) {
                const llevas = e.principal.barbero ? ` con ${escaparHtmlCorreo(e.principal.barbero)}` : '';
                aviso = { tipo: 'vuelve', clave: `vuelve-${e.ultima_visita}`,
                    asunto: `${String(t.nombre).split(' ')[0]}, ¿y ese pelo? · ${CONFIG.NOMBRE_LOCAL}`,
                    saludo: `${nombre}, tu pelo nos mandó saludos`,
                    cuerpo: parrafo((e.frecuencia
                        ? `Sueles venir cada ${e.frecuencia} días y ya van ${dias}.`
                        : `Ya van ${dias} días desde tu último corte.`) +
                        ` No te estamos vigilando... bueno, solo un poquito.`) +
                        parrafo(`Llevas ${fuerte(`${e.principal.progreso} de ${cfg.meta}`)} sellos${llevas}. Reserva tu hora y sigue sumando.`),
                    boton: { url: `${CONFIG.URL_PUBLICA}/agenda`, texto: 'RESERVAR MI HORA' } };
            }
            if (!aviso || enviados.has(t.id + '|' + aviso.clave)) return;
            aviso.html = plantillaCorreo({ titulo: 'Tu tarjeta K-OS', saludo: aviso.saludo,
                cuerpo: aviso.cuerpo + (aviso.boton ? parrafo(`<a href="${enlaceTarjeta(t)}" style="color:#8aa0ff;">Ver mi tarjeta</a>`) : ''),
                boton: aviso.boton || { url: enlaceTarjeta(t), texto: 'VER MI TARJETA' }, pie: pieAvisos(t) });
            lista.push({ tarjeta: t, ...aviso });
        });
        return lista;
    }

    async function enviarAvisos() {
        const lista = await avisosPendientes();
        let enviados = 0;
        for (const a of lista) {
            if (await mandarCorreo(a.tarjeta.correo, a.asunto, a.html)) {
                enviados++;
                await ejecutar(fdb, `INSERT OR IGNORE INTO fid_avisos (tarjeta_id, clave, enviado_en) VALUES (?, ?, ?)`,
                    [a.tarjeta.id, a.clave, Date.now()]);
            }
        }
        return { revisados: lista.length, enviados };
    }

    // Revisa una vez al día, desde las 11:00 (hora de Chile), solo si están encendidos
    setInterval(() => {
        listo.then(async () => {
            const cfg = await leerConfig();
            if (!cfg.avisos || !CORREOS_ACTIVOS || new Date().getHours() < 11 || cfg.ultimo_envio === hoy()) return;
            await guardarConfig('ultimo_envio', hoy());
            const r = await enviarAvisos();
            console.log(`Tarjeta K-OS: recordatorios del día: ${r.enviados} enviados.`);
        }).catch(e => console.error('⚠️  Tarjeta: recordatorios:', e && e.message));
    }, 20 * 60 * 1000);

    // ---------------------------------------------------------------
    //  PÁGINAS
    // ---------------------------------------------------------------
    const pagina = (archivo, cambiar) => (req, res) => {
        fs.readFile(path.join(CARPETA, archivo), 'utf8', (err, html) => {
            if (err) return res.status(404).send('Página no encontrada');
            res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
            res.type('html').send(cambiar ? cambiar(html, req) : html);
        });
    };
    // El enlace de "guardar en inicio" tiene que abrir la tarjeta de ESE cliente
    const conManifiesto = (html, req) => tokenValido(req.params.token)
        ? html.replace('__MANIFIESTO__', `${RUTA}/manifiesto/${req.params.token}.json`)
        : html.replace(/<link rel="manifest"[^>]*>/, '');

    app.get(RUTA, pagina('cliente.html', conManifiesto));
    app.get(RUTA + '/t/:token', pagina('cliente.html', conManifiesto));
    app.get(RUTA + '/panel', pagina('panel.html'));
    app.get(RUTA + '/manifiesto/:archivo', (req, res) => {
        const token = String(req.params.archivo).replace(/\.json$/, '');
        if (!tokenValido(token)) return res.status(404).json({});
        res.set('Cache-Control', 'no-store');
        res.type('application/manifest+json').send(JSON.stringify({
            name: 'Tarjeta K-OS', short_name: 'Tarjeta K-OS',
            start_url: `${RUTA}/t/${token}`, scope: `${RUTA}/`, display: 'standalone',
            background_color: '#0b0b0d', theme_color: '#0b0b0d',
            icons: [{ src: '/icono-192.png', sizes: '192x192', type: 'image/png' },
                    { src: '/icono-512.png', sizes: '512x512', type: 'image/png' }]
        }));
    });

    // ---------------------------------------------------------------
    //  API PÚBLICA (la usa la tarjeta del cliente)
    // ---------------------------------------------------------------
    const PUB = '/api/public/fidelizacion';

    app.get(PUB + '/programa', ruta(async (req, res) => {
        const cfg = await leerConfig();
        const premios = await leerPremios(cfg);
        res.json({ success: true, activo: cfg.activo, meta: cfg.meta, modo: cfg.modo, programa: textoPrograma(cfg, premios),
            premio_unico: premios.unico ? describirPremio(premios.unico) : null,
            premios: premios.lista.map(p => ({ barbero: p.barbero, premio: p.descripcion })), local: CONFIG.NOMBRE_LOCAL });
    }));

    async function codigoNuevo(nombre) {
        // Con el primer nombre: "Carlos Muñoz" -> CARLOS42
        const base = String(nombre || '').split(' ')[0].normalize('NFD').replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 8) || 'KOS';
        for (let i = 0; i < 30; i++) {
            const codigo = base + String(10 + crypto.randomInt(90));
            if (!(await una(fdb, `SELECT id FROM fid_tarjetas WHERE codigo = ?`, [codigo]))) return codigo;
        }
        return base + crypto.randomBytes(3).toString('hex').toUpperCase();
    }

    app.post(PUB + '/inscribir', ruta(async (req, res) => {
        const cfg = await leerConfig();
        if (!cfg.activo) return res.status(403).json({ success: false, error: 'Las inscripciones están cerradas por ahora.' });
        if (frenado('inscribir:' + ipDe(req), 30, 60 * 60 * 1000)) {
            return res.status(429).json({ success: false, error: 'Demasiados intentos. Prueba de nuevo en un rato.' });
        }
        const b = req.body || {};
        const nombre = nombrePropio(String(b.nombre || '').replace(/[<>]/g, '')).slice(0, 60);
        const telefono = telefonoChile(b.telefono);
        const correo = correoLimpio(b.correo);
        if (nombre.length < 2) return res.status(400).json({ success: false, error: 'Escribe tu nombre.' });
        if (!/^\+569 \d{4} \d{4}$/.test(telefono)) return res.status(400).json({ success: false, error: 'Escribe un celular chileno válido (ej: 9 1234 5678).' });
        if (correo && !correoValido(correo)) return res.status(400).json({ success: false, error: 'El correo no parece válido. Revísalo o déjalo en blanco.' });
        const cola = colaTelefono(telefono);

        // Un teléfono, una tarjeta. Si ya existe no se muestra: se le manda por correo
        // (así nadie puede ver la tarjeta de otro escribiendo su número).
        const existe = await una(fdb, `SELECT * FROM fid_tarjetas WHERE cola = ?`, [cola]);
        if (existe) {
            let reenviada = false;
            if (existe.correo && !frenado('reenvio:' + existe.id, 1, 10 * 60 * 1000)) {
                reenviada = await mandarCorreo(existe.correo, `Tu tarjeta K-OS`, correoBienvenida(existe, cfg, await leerPremios(cfg)));
            }
            return res.status(409).json({ success: false, existe: true, reenviada, correo: ocultarCorreo(existe.correo),
                error: existe.correo
                    ? `Ese teléfono ya tiene tarjeta. Te la enviamos a ${ocultarCorreo(existe.correo)}.`
                    : 'Ese teléfono ya tiene tarjeta. Pídele a tu barbero que te la muestre para abrirla en tu celular.' });
        }

        let referidoPor = null;
        const ref = String(b.ref || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
        if (ref) {
            const quien = await una(fdb, `SELECT id FROM fid_tarjetas WHERE codigo = ?`, [ref]);
            if (quien) referidoPor = quien.id;
        }

        const t = { token: nuevoToken(), codigo: await codigoNuevo(nombre), nombre, telefono, cola,
            correo: correo || null, acepta_avisos: (b.acepta_avisos && correo) ? 1 : 0, referido_por: referidoPor,
            creada: hoy(), creada_en: Date.now() };
        await ejecutar(fdb, `INSERT INTO fid_tarjetas (token, codigo, nombre, telefono, cola, correo, acepta_avisos, referido_por, creada, creada_en)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [t.token, t.codigo, t.nombre, t.telefono, t.cola, t.correo, t.acepta_avisos, t.referido_por, t.creada, t.creada_en]);
        if (t.correo) mandarCorreo(t.correo, `Tu tarjeta K-OS`, correoBienvenida(t, cfg, await leerPremios(cfg)));
        res.json({ success: true, token: t.token, enlace: enlaceTarjeta(t), referido: !!referidoPor });
    }));

    async function tarjetaPorToken(token) {
        if (!tokenValido(token)) return null;
        return una(fdb, `SELECT id FROM fid_tarjetas WHERE token = ?`, [token]);
    }

    app.get(PUB + '/tarjeta/:token', ruta(async (req, res) => {
        const t = await tarjetaPorToken(req.params.token);
        if (!t) return res.status(404).json({ success: false, error: 'No encontramos esta tarjeta.' });
        const { cfg, premios, estados } = await calcular();
        res.json({ success: true, tarjeta: vistaCliente(estados.get(t.id), cfg, premios) });
    }));

    app.post(PUB + '/tarjeta/:token/avisos', ruta(async (req, res) => {
        const t = await tarjetaPorToken(req.params.token);
        if (!t) return res.status(404).json({ success: false, error: 'No encontramos esta tarjeta.' });
        await ejecutar(fdb, `UPDATE fid_tarjetas SET acepta_avisos = ? WHERE id = ? AND correo IS NOT NULL`,
            [req.body && req.body.acepta ? 1 : 0, t.id]);
        res.json({ success: true });
    }));

    // ---------------------------------------------------------------
    //  API DEL EQUIPO (con la misma sesión del panel)
    // ---------------------------------------------------------------
    const API = '/api/fidelizacion';
    const equipo = (fn) => ruta(async (req, res) => conSesion(req) ? fn(req, res) : sinPermiso(res));
    const soloAdmin = (fn) => ruta(async (req, res) => esAdmin(req) ? fn(req, res) : sinPermiso(res));

    app.get(API + '/buscar', equipo(async (req, res) => {
        const texto = String(req.query.q || '').trim().toLowerCase();
        const digitos = texto.replace(/\D/g, '');
        const { cfg, premios, estados } = await calcular();
        let lista = [...estados.values()];
        if (texto) {
            lista = lista.filter(e => e.tarjeta.nombre.toLowerCase().includes(texto)
                || e.tarjeta.codigo.toLowerCase() === texto.replace(/\s/g, '')
                || (digitos.length >= 4 && e.tarjeta.telefono.replace(/\D/g, '').includes(digitos)));
        }
        lista.sort((a, b) => (b.disponibles - a.disponibles) || ((b.tarjeta.creada_en || 0) - (a.tarjeta.creada_en || 0)));
        res.json({ success: true, total: estados.size, tarjetas: lista.slice(0, 40).map(e => {
            const v = vistaEquipo(e, cfg, premios);
            // El barbero no necesita el teléfono completo para encontrar al cliente
            if (!esAdmin(req)) { v.telefono = ocultarTelefono(v.telefono); v.correo = ocultarCorreo(v.correo); }
            return v;
        }) });
    }));

    app.get(API + '/tarjetas/:id', equipo(async (req, res) => {
        const id = Number(req.params.id);
        const { cfg, premios, estados, colaDeCliente } = await calcular();
        const e = estados.get(id);
        if (!e) return res.status(404).json({ success: false, error: 'Esa tarjeta ya no existe.' });

        const ids = [...colaDeCliente.entries()].filter(([, k]) => k === e.tarjeta.cola).map(([cid]) => cid);

        // Citas donde se puede usar el premio: las de hoy (el admin también ve los últimos 7 días)
        const desde = esAdmin(req) ? sumarDias(hoy(), -7) : hoy();
        const canjeadas = new Set((await todas(fdb, `SELECT cita_id FROM fid_canjes`)).map(c => c.cita_id));
        const citas = ids.length && e.disponibles > 0 ? await todas(db, `SELECT a.id, a.date, a.time, a.status, a.barber_id, a.service_ids,
                ${SQL_MONTO} as monto FROM appointments a
            WHERE a.client_id IN (SELECT value FROM json_each(?)) AND a.date >= ? AND a.date <= ?
              AND a.status IN ('pendiente', 'confirmada', 'atendida') ORDER BY a.date DESC, a.time DESC`,
            [JSON.stringify(ids), desde, hoy()]) : [];
        const candidatas = citas.filter(c => esCorte(c.service_ids) && !canjeadas.has(c.id))
            .filter(c => esAdmin(req) || String(c.barber_id) === String(req.user.barber_id));

        // Solo se ofrecen las citas donde de verdad se puede usar: el corte que completa
        // la tarjeta no sirve (el premio es para el siguiente) y, si cada barbero lleva
        // su cuenta, tiene que ser con el barbero con quien completó.
        const validas = [];
        for (const c of candidatas) {
            const sin = (await calcular({ excluirCita: c.id })).estados.get(id);
            const amb = sin && ambitoDeCita(sin, cfg, c.barber_id);
            if (!amb || amb.disponibles < 1) continue;
            const premio = premios.de(c.barber_id);
            const precio = Math.round(Number(c.monto) || 0);
            validas.push({ id: c.id, fecha: c.date, hora: c.time, estado: c.status,
                barbero: premios.nombres.get(c.barber_id) || '', precio, premio: describirPremio(premio),
                tipo: premio.tipo, ...montosPremio(premio, precio) });
        }

        const v = vistaEquipo(e, cfg, premios);
        if (!esAdmin(req)) { v.telefono = ocultarTelefono(v.telefono); v.correo = ocultarCorreo(v.correo); }
        let referidoPor = null;
        if (e.tarjeta.referido_por && estados.get(e.tarjeta.referido_por)) {
            referidoPor = estados.get(e.tarjeta.referido_por).tarjeta.nombre;
        }
        const proximo = e.ultima_visita ? sumarDias(e.ultima_visita, diasParaRecordar(e, cfg)) : null;
        res.json({ success: true, tarjeta: v, referido_por_nombre: referidoPor, recordatorio_desde: proximo,
            visitas: e.visitas.slice(-30).reverse().map(c => ({ fecha: c.date, barbero: premios.nombres.get(c.barber_id) || '' })),
            canjes: e.canjes.slice().reverse().map(c => ({ id: c.id, fecha: c.fecha, barbero: c.barbero, monto: c.monto, tipo: c.tipo,
                premio: describirPremio(c) })),
            referidos: e.referidos.lista, citas_para_beneficio: validas });
    }));

    app.post(API + '/canjear', equipo(async (req, res) => {
        const tarjetaId = Number((req.body || {}).tarjeta_id);
        const citaId = Number((req.body || {}).cita_id);
        const t = await una(fdb, `SELECT * FROM fid_tarjetas WHERE id = ?`, [tarjetaId]);
        if (!t) return res.status(404).json({ success: false, error: 'Esa tarjeta ya no existe.' });
        const cita = await una(db, `SELECT a.id, a.date, a.status, a.barber_id, a.service_ids, c.phone, ${SQL_MONTO} as monto
            FROM appointments a LEFT JOIN clients c ON c.id = a.client_id WHERE a.id = ?`, [citaId]);
        if (!cita) return res.status(404).json({ success: false, error: 'Esa cita no existe.' });
        if (colaTelefono(cita.phone) !== t.cola) return res.status(400).json({ success: false, error: 'Esa cita no es de este cliente.' });
        if (!['pendiente', 'confirmada', 'atendida'].includes(cita.status) || !esCorte(cita.service_ids)) {
            return res.status(400).json({ success: false, error: 'El premio solo se usa en una cita activa con servicios.' });
        }
        if (!esAdmin(req) && String(cita.barber_id) !== String(req.user.barber_id)) return sinPermiso(res);
        const limite = esAdmin(req) ? sumarDias(hoy(), -7) : hoy();
        if (cita.date < limite || cita.date > hoy()) {
            return res.status(400).json({ success: false, error: 'El premio se usa en la cita de hoy.' });
        }
        if (await una(fdb, `SELECT id FROM fid_canjes WHERE cita_id = ?`, [citaId])) {
            return res.status(409).json({ success: false, error: 'Esa cita ya tiene el premio aplicado.' });
        }
        // Se revisa SIN contar esta cita: el premio es para el corte siguiente a
        // completar la tarjeta, no para el que la completa.
        const { cfg, premios, estados } = await calcular({ excluirCita: citaId });
        const e = estados.get(t.id);
        const amb = e && ambitoDeCita(e, cfg, cita.barber_id);
        if (!amb || amb.disponibles < 1) {
            const quien = cfg.modo === 'barbero' ? ` con ${premios.nombres.get(cita.barber_id) || 'este barbero'}` : '';
            return res.status(400).json({ success: false, error: `Todavía no completa la tarjeta${quien} (le faltan ${amb ? amb.faltan : cfg.meta} sellos).` });
        }
        const premio = premios.de(cita.barber_id);
        const precio = Math.round(Number(cita.monto) || 0);
        const { monto, cobrar } = montosPremio(premio, precio);
        await ejecutar(fdb, `INSERT INTO fid_canjes (tarjeta_id, cita_id, fecha, barber_id, barbero, tipo, porcentaje, texto, precio, monto, sellos_usados, creado_por, creado_en)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [t.id, citaId, cita.date, cita.barber_id, premios.nombres.get(cita.barber_id) || '', premio.tipo,
             premio.tipo === 'descuento' ? premio.porcentaje : null, premio.tipo === 'producto' ? premio.texto : null,
             precio, monto, cfg.meta, req.user.username || '', Date.now()]);
        res.json({ success: true, precio, monto, cobrar, premio: describirPremio(premio) });
    }));

    app.delete(API + '/canjes/:id', soloAdmin(async (req, res) => {
        const r = await ejecutar(fdb, `DELETE FROM fid_canjes WHERE id = ?`, [Number(req.params.id)]);
        res.json({ success: r.changes > 0 });
    }));

    app.delete(API + '/tarjetas/:id', soloAdmin(async (req, res) => {
        const id = Number(req.params.id);
        await ejecutar(fdb, `DELETE FROM fid_canjes WHERE tarjeta_id = ?`, [id]);
        await ejecutar(fdb, `DELETE FROM fid_avisos WHERE tarjeta_id = ?`, [id]);
        await ejecutar(fdb, `UPDATE fid_tarjetas SET referido_por = NULL WHERE referido_por = ?`, [id]);
        const r = await ejecutar(fdb, `DELETE FROM fid_tarjetas WHERE id = ?`, [id]);
        res.json({ success: r.changes > 0 });
    }));

    app.post(API + '/tarjetas/:id/reenviar', equipo(async (req, res) => {
        const t = await una(fdb, `SELECT * FROM fid_tarjetas WHERE id = ?`, [Number(req.params.id)]);
        if (!t) return res.status(404).json({ success: false, error: 'Esa tarjeta ya no existe.' });
        if (!t.correo) return res.status(400).json({ success: false, error: 'Este cliente no dejó correo.' });
        const cfg = await leerConfig();
        const ok = await mandarCorreo(t.correo, `Tu tarjeta K-OS`, correoBienvenida(t, cfg, await leerPremios(cfg)));
        res.json({ success: ok, error: ok ? undefined : 'No se pudo enviar el correo.' });
    }));

    // Beneficios entregados en un mes: cuánto suma cada barbero (lo paga él)
    app.get(API + '/canjes', equipo(async (req, res) => {
        const mes = /^\d{4}-\d{2}$/.test(String(req.query.mes || '')) ? req.query.mes : hoy().slice(0, 7);
        let canjes = await todas(fdb, `SELECT c.*, t.nombre FROM fid_canjes c LEFT JOIN fid_tarjetas t ON t.id = c.tarjeta_id
            WHERE substr(c.fecha, 1, 7) = ? ORDER BY c.fecha DESC, c.id DESC`, [mes]);
        if (!esAdmin(req)) canjes = canjes.filter(c => String(c.barber_id) === String(req.user.barber_id));
        const porBarbero = {};
        canjes.forEach(c => {
            const k = c.barbero || 'Sin barbero';
            porBarbero[k] = porBarbero[k] || { barbero: k, cantidad: 0, monto: 0 };
            porBarbero[k].cantidad++;
            porBarbero[k].monto += Number(c.monto) || 0;
        });
        res.json({ success: true, mes, canjes: canjes.map(c => ({ id: c.id, fecha: c.fecha, cliente: c.nombre || '(tarjeta borrada)',
            barbero: c.barbero, tipo: c.tipo, porcentaje: c.porcentaje, premio: describirPremio(c), precio: c.precio, monto: c.monto })),
            por_barbero: Object.values(porBarbero).sort((a, b) => b.monto - a.monto) });
    }));

    // Los números que importan, según la guía: vuelta a 30 días, activos a 90 y canjes
    app.get(API + '/resumen', soloAdmin(async (req, res) => {
        const { cfg, premios, estados, canjes } = await calcular();
        const lista = [...estados.values()];
        const porcentaje = (a, b) => b ? Math.round(a * 100 / b) : null;

        const maduras = lista.filter(e => diasDesde(e.tarjeta.creada) >= 30);
        const volvieron = maduras.filter(e => e.visitas.some(v => v.date > e.tarjeta.creada && v.date <= sumarDias(e.tarjeta.creada, 30)));
        const activos = lista.filter(e => e.ultima_visita && diasDesde(e.ultima_visita) <= 90);
        const ganados = canjes.length + lista.reduce((s, e) => s + e.disponibles, 0);
        const mes = hoy().slice(0, 7);

        res.json({ success: true, config: cfg, programa: textoPrograma(cfg, premios), correos_activos: !!CORREOS_ACTIVOS,
            premios: premios.lista,
            enlace_inscripcion: `${CONFIG.URL_PUBLICA}${RUTA}`,
            numeros: {
                inscritos: lista.length,
                inscritos_mes: lista.filter(e => e.tarjeta.creada.slice(0, 7) === mes).length,
                nuevos: lista.filter(e => e.previas === 0).length,
                con_correo: lista.filter(e => e.tarjeta.correo).length,
                con_avisos: lista.filter(e => e.tarjeta.correo && e.tarjeta.acepta_avisos).length,
                vuelta_30: porcentaje(volvieron.length, maduras.length),
                vuelta_30_base: maduras.length,
                activos_90: porcentaje(activos.length, lista.length),
                beneficios_ganados: ganados,
                beneficios_usados: canjes.length,
                tasa_canje: porcentaje(canjes.length, ganados),
                por_canjear: lista.reduce((s, e) => s + e.disponibles, 0),
                referidos_invitados: lista.reduce((s, e) => s + e.referidos.invitados, 0),
                referidos_efectivos: lista.reduce((s, e) => s + e.referidos.efectivos, 0)
            },
            top_referidos: lista.filter(e => e.referidos.efectivos > 0)
                .sort((a, b) => b.referidos.efectivos - a.referidos.efectivos).slice(0, 5)
                .map(e => ({ id: e.tarjeta.id, nombre: e.tarjeta.nombre, efectivos: e.referidos.efectivos }))
        });
    }));

    app.put(API + '/config', soloAdmin(async (req, res) => {
        const b = req.body || {};
        if (b.meta !== undefined) await guardarConfig('meta', entre(b.meta, 2, 20, 5));
        if (b.tipo !== undefined) await guardarConfig('tipo', b.tipo === 'descuento' ? 'descuento' : 'gratis');
        if (b.porcentaje !== undefined) await guardarConfig('porcentaje', entre(b.porcentaje, 5, 100, 50));
        if (b.activo !== undefined) await guardarConfig('activo', b.activo ? '1' : '0');
        if (b.avisos !== undefined) await guardarConfig('avisos', b.avisos ? '1' : '0');
        if (b.dias_vuelve !== undefined) await guardarConfig('dias_vuelve', entre(b.dias_vuelve, 7, 120, 30));
        if (b.margen !== undefined) await guardarConfig('margen', entre(b.margen, 1, 15, 3));
        if (b.modo !== undefined) await guardarConfig('modo', b.modo === 'barbero' ? 'barbero' : 'local');
        const cfg = await leerConfig();
        res.json({ success: true, config: cfg, programa: textoPrograma(cfg, await leerPremios(cfg)) });
    }));

    // Ver qué recordatorios saldrían hoy y, si se pide, mandarlos ya
    app.post(API + '/avisos', soloAdmin(async (req, res) => {
        if (req.body && req.body.enviar) {
            if (!CORREOS_ACTIVOS) return res.status(400).json({ success: false, error: 'Los correos no están configurados en el servidor.' });
            const r = await enviarAvisos();
            return res.json({ success: true, ...r });
        }
        const lista = await avisosPendientes();
        res.json({ success: true, pendientes: lista.map(a => ({ nombre: a.tarjeta.nombre, correo: a.tarjeta.correo, tipo: a.tipo, asunto: a.asunto })) });
    }));

    // ---------------------------------------------------------------
    //  PREMIO DE CADA BARBERO: lo define y lo cambia el propio barbero
    //  (el admin también puede cambiar el de cualquiera)
    // ---------------------------------------------------------------
    app.get(API + '/premios', equipo(async (req, res) => {
        const cfg = await leerConfig();
        const premios = await leerPremios(cfg);
        res.json({ success: true, modo: cfg.modo, meta: cfg.meta, defecto: { ...premios.defecto, descripcion: describirPremio(premios.defecto) },
            mi_barber_id: req.user.barber_id || null, premios: premios.lista });
    }));

    const puedeEditarPremio = (req, barberId) => esAdmin(req) || (req.user.role === 'barber' && String(req.user.barber_id) === String(barberId));

    app.put(API + '/premios/:barberId', equipo(async (req, res) => {
        const barberId = Number(req.params.barberId);
        if (!puedeEditarPremio(req, barberId)) return sinPermiso(res);
        if (!(await una(db, `SELECT id FROM barbers WHERE id = ?`, [barberId]))) return res.status(404).json({ success: false, error: 'Ese barbero no existe.' });
        const b = req.body || {};
        const tipo = ['gratis', 'descuento', 'producto'].includes(b.tipo) ? b.tipo : null;
        if (!tipo) return res.status(400).json({ success: false, error: 'Elige qué tipo de premio das.' });
        let porcentaje = null, texto = null, valor = null;
        if (tipo === 'descuento') {
            porcentaje = parseInt(b.porcentaje, 10);
            if (!(porcentaje >= 5 && porcentaje <= 100)) return res.status(400).json({ success: false, error: 'El descuento tiene que ser entre 5% y 100%.' });
        }
        if (tipo === 'producto') {
            texto = String(b.texto || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
            valor = Math.round(Number(String(b.valor === undefined ? '' : b.valor).replace(/\D/g, '')));
            if (texto.length < 3) return res.status(400).json({ success: false, error: 'Escribe qué regalas (ej: Cera para el pelo).' });
            if (!(valor > 0 && valor <= 1000000)) return res.status(400).json({ success: false, error: 'Escribe cuánto vale lo que regalas: es lo que se anota a tu nombre.' });
        }
        await ejecutar(fdb, `INSERT INTO fid_premios (barber_id, tipo, porcentaje, texto, valor, actualizado_por, actualizado_en)
            VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(barber_id) DO UPDATE SET tipo = excluded.tipo, porcentaje = excluded.porcentaje,
            texto = excluded.texto, valor = excluded.valor, actualizado_por = excluded.actualizado_por, actualizado_en = excluded.actualizado_en`,
            [barberId, tipo, porcentaje, texto, valor, req.user.username || '', Date.now()]);
        res.json({ success: true, premio: describirPremio({ tipo, porcentaje, texto }) });
    }));

    // Vuelve al premio del local
    app.delete(API + '/premios/:barberId', equipo(async (req, res) => {
        const barberId = Number(req.params.barberId);
        if (!puedeEditarPremio(req, barberId)) return sinPermiso(res);
        await ejecutar(fdb, `DELETE FROM fid_premios WHERE barber_id = ?`, [barberId]);
        res.json({ success: true });
    }));

    console.log(`Tarjeta de fidelización (prueba piloto) lista en ${RUTA}`);
};
