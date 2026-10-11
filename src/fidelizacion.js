// =====================================================================
//  K-OS BARBER STUDIO — TARJETA DE FIDELIZACIÓN
//  ---------------------------------------------------------------
//  Tarjeta de sellos para los clientes: cada corte atendido suma un sello y,
//  al juntar los necesarios, el siguiente corte tiene un premio. Cada barbero
//  elige su premio (corte gratis, % de descuento o un producto con su valor).
//
//    kosbarberstudio.cl/tarjetakos             inscripción (QR general del local)
//    kosbarberstudio.cl/tarjetakos/kevin       inscripción con el QR personal de un barbero
//    kosbarberstudio.cl/tarjetakos/t/XXXX      la tarjeta de un cliente (su enlace)
//    kosbarberstudio.cl/administracion         el equipo la maneja en la pestaña
//                                              "Tarjetas de Fidelidad" (va a /administracion/tarjetas)
//  Las direcciones de la prueba piloto (/pruebapiloto...) llevan a las nuevas,
//  para que los clientes que ya tenían su tarjeta guardada no la pierdan.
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
//   - DOS TIPOS DE TARJETA, según el QR con que se inscribe el cliente (él no elige):
//      * De la barbería (QR general del local, y siempre la de un invitado):
//        los sellos se juntan con cualquier barbero; el premio es el del local y
//        lo paga el local. Cuando el cliente lleva 3 cortes (Ajustes) con un mismo
//        barbero, la tarjeta pasa sola a ser de ese barbero, con los sellos que ya
//        tenía. Desde ahí solo suman los cortes con él.
//      * De un barbero (QR personal del barbero): solo suman los cortes con él,
//        el premio es el suyo, lo paga él y solo se usa en un corte con él.
//     Solo el admin cambia el tipo de una tarjeta. Cada cambio vale desde ese día:
//     los cortes de antes se cuentan con la regla de antes (no se pierden sellos).
//   - La caja de la agenda NO se modifica: "Premios entregados" muestra cuánto
//     paga cada barbero y cuánto el local.
//   - El recordatorio "ya toca corte" aprende cada cuánto viene cada cliente
//     (la mediana de sus últimos cortes) y avisa unos días después de esa fecha.
//   - Faltar a una cita (marcada "no asistió" en la agenda) descuenta 1 sello,
//     aunque tenga el premio listo. Sin sellos, solo queda el strike de la agenda.
//   - Si el cliente cae en la lista negra de la agenda (por su teléfono o correo),
//     su tarjeta queda ANULADA y no puede sacar otra, aunque después lo
//     desbloqueen en la agenda. Solo el admin puede volver a permitírsela (desde
//     la ficha), y entonces parte de cero.
// =====================================================================

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const sqlite3 = require('sqlite3');

module.exports = function iniciarFidelizacion(h) {
    const { app, db, CONFIG, SQL_MONTO, telefonoChile, nombrePropio, correoLimpio, fechaLocal,
        plantillaCorreo, filaCorreo, escaparHtmlCorreo, resend, CORREOS_ACTIVOS, CARPETA_PUBLICA } = h;
    // Correo normalizado igual que la lista negra de la agenda (Gmail sin puntos ni "+algo")
    const claveCorreo = h.claveCorreo || ((c) => correoLimpio(c));

    const RUTA = '/tarjetakos';
    const RUTA_VIEJA = '/pruebapiloto';                                    // la de la prueba piloto
    const RUTA_PANEL = (CONFIG.RUTA_ADMIN || '/administracion') + '/tarjetas'; // va dentro del panel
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
        // Tarjetas anuladas por la lista negra. Queda por teléfono (cola): así no
        // se puede sacar otra aunque en la agenda lo desbloqueen. Solo el admin
        // la vuelve a permitir.
        await ejecutar(fdb, `CREATE TABLE IF NOT EXISTS fid_bloqueos (
            cola TEXT PRIMARY KEY,
            motivo TEXT,
            desde TEXT,                          -- día en que se anuló
            permitido INTEGER DEFAULT 0,         -- 1 = el admin la volvió a permitir
            permitido_desde TEXT,                -- desde ese día cuenta de cero
            permitido_en INTEGER,
            actualizado_por TEXT
        )`);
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
        // Quién paga el premio: 'local' o 'barbero' (los canjes antiguos los pagaba el barbero)
        if (!columnas.includes('paga')) await ejecutar(fdb, `ALTER TABLE fid_canjes ADD COLUMN paga TEXT`);
        // El tipo de cada tarjeta y sus cambios en el tiempo (JSON). Vacío = de la barbería, automática.
        const colTarjetas = (await todas(fdb, `PRAGMA table_info(fid_tarjetas)`)).map(c => c.name);
        if (!colTarjetas.includes('periodos')) {
            // Todo junto o nada: si algo falla a la mitad, la base queda como estaba
            await ejecutar(fdb, 'BEGIN');
            try {
                await ejecutar(fdb, `ALTER TABLE fid_tarjetas ADD COLUMN periodos TEXT`);
                // Las tarjetas que ya existían no pierden nada: lo de antes de hoy se sigue
                // contando como tarjeta de la barbería, y la regla nueva (pasar a un barbero
                // al cumplir N cortes con él) corre desde hoy.
                const dia = fechaLocal(new Date());
                const viejas = await todas(fdb, `SELECT id, creada FROM fid_tarjetas`);
                for (const t of viejas) {
                    const periodos = t.creada < dia
                        ? [{ desde: t.creada, regla: 'local', por: 'antes' }, { desde: dia, regla: 'auto', por: 'inscripcion' }]
                        : [{ desde: t.creada, regla: 'auto', por: 'inscripcion' }];
                    await ejecutar(fdb, `UPDATE fid_tarjetas SET periodos = ? WHERE id = ?`, [JSON.stringify(periodos), t.id]);
                }
                await ejecutar(fdb, 'COMMIT');
            } catch (e) {
                await ejecutar(fdb, 'ROLLBACK').catch(() => null);
                throw e;
            }
        }
    })();
    listo.catch(e => console.error('⚠️  Tarjeta de fidelización: no se pudo preparar su base:', e.message));

    // ---------------------------------------------------------------
    //  Configuración del programa (se cambia desde la página de control)
    // ---------------------------------------------------------------
    const POR_DEFECTO = {
        activo: '1',          // inscripciones abiertas
        meta: '5',            // sellos para ganar el beneficio
        tipo: 'gratis',       // premio del local: gratis | descuento | producto
        porcentaje: '50',     // solo si es descuento
        texto: '',            // solo si es producto: qué se regala
        valor: '',            // solo si es producto: cuánto vale
        evoluciona: '3',      // cortes con un mismo barbero para que la tarjeta de la barbería pase a ser suya
        avisos: '0',         // recordatorios automáticos por correo (parten apagados)
        margen: '3',          // días de atraso, sobre lo que suele demorar el cliente, antes del "ya toca corte"
        dias_vuelve: '30',    // si todavía no se sabe cada cuánto viene, se usa esto
        ultimo_envio: ''      // último día en que corrieron los recordatorios
    };
    const entre = (n, min, max, def) => { n = parseInt(n, 10); return isNaN(n) ? def : Math.min(max, Math.max(min, n)); };

    async function leerConfig() {
        const filas = await todas(fdb, `SELECT clave, valor FROM fid_config`);
        const v = { ...POR_DEFECTO };
        filas.forEach(f => { v[f.clave] = f.valor; });
        const valor = Math.round(Number(v.valor) || 0);
        // Un producto sin nombre o sin valor no sirve de premio: se vuelve al corte gratis
        const producto = v.tipo === 'producto' && String(v.texto || '').length >= 3 && valor > 0;
        return {
            activo: v.activo === '1',
            meta: entre(v.meta, 2, 20, 5),
            tipo: producto ? 'producto' : (v.tipo === 'descuento' ? 'descuento' : 'gratis'),
            porcentaje: entre(v.porcentaje, 5, 100, 50),
            texto: producto ? String(v.texto) : '',
            valor: producto ? valor : null,
            evoluciona: entre(v.evoluciona, 2, 20, 3),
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
    //  Premios: el del local (tarjetas de la barbería, lo paga el local) y el de
    //  cada barbero (sus tarjetas, lo paga él; si no eligió, da el del local)
    // ---------------------------------------------------------------
    const textoProducto = (t) => String(t || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const valorProducto = (v) => Math.round(Number(String(v === undefined || v === null ? '' : v).replace(/\D/g, '')));
    const describirPremio = (p) => p.tipo === 'gratis' ? 'Corte gratis'
        : p.tipo === 'descuento' ? `${p.porcentaje}% de descuento en el corte`
        : String(p.texto || 'Premio sorpresa');
    // "y el 6º va gratis" / "y el 6º va con 30% de descuento" / "y con el 6º te llevas una cera"
    const frasePremio = (p, n) => p.tipo === 'gratis' ? `y el ${n}º va gratis`
        : p.tipo === 'descuento' ? `y el ${n}º va con ${p.porcentaje}% de descuento`
        : `y con el ${n}º te llevas: ${p.texto}`;
    // Lo que paga quien asume el premio (el barbero o el local) y lo que paga el cliente
    const montosPremio = (p, precio) => {
        if (p.tipo === 'gratis') return { monto: precio, cobrar: 0 };
        if (p.tipo === 'descuento') { const m = Math.round(precio * p.porcentaje / 100); return { monto: m, cobrar: precio - m }; }
        return { monto: Math.round(Number(p.valor) || 0), cobrar: precio };
    };

    async function leerPremios(cfg) {
        const defecto = { tipo: cfg.tipo, porcentaje: cfg.porcentaje, texto: cfg.texto || null, valor: cfg.valor, propio: false };
        const barberos = await todas(db, `SELECT id, name, IFNULL(status, 'activo') as status FROM barbers ORDER BY id`);
        const filas = await todas(fdb, `SELECT * FROM fid_premios`);
        const porBarbero = new Map(filas.map(f => [f.barber_id, { tipo: f.tipo, porcentaje: f.porcentaje, texto: f.texto, valor: f.valor, propio: true }]));
        const nombres = new Map(barberos.map(b => [b.id, b.name]));
        const activos = new Set(barberos.filter(b => b.status !== 'inactivo').map(b => b.id));
        const de = (barberId) => porBarbero.get(Number(barberId)) || defecto;
        // El nombre del enlace de cada barbero. Tiene que ser ESTABLE: un QR impreso
        // no puede dejar de funcionar porque llegó otro barbero con el mismo nombre.
        // Por eso el primer nombre es del barbero más antiguo que lo tiene; a los
        // siguientes se les pone el nombre completo (y el número si aun así se repite).
        const primero = new Map(), slugs = new Map(), usados = new Set();
        barberos.forEach(b => { const k = aSlug(String(b.name).split(' ')[0]); if (k && !primero.has(k)) primero.set(k, b.id); });
        barberos.forEach(b => {
            const corto = aSlug(String(b.name).split(' ')[0]);
            let slug = corto && primero.get(corto) === b.id ? corto : aSlug(b.name);
            if (!slug || usados.has(slug) || primero.has(slug) && primero.get(slug) !== b.id) slug = `${slug || 'barbero'}-${b.id}`;
            usados.add(slug);
            slugs.set(b.id, slug);
        });
        const lista = barberos.filter(b => activos.has(b.id)).map(b => ({ barber_id: b.id, barbero: b.name, ...de(b.id), descripcion: describirPremio(de(b.id)),
            slug: slugs.get(b.id), enlace: enlaceBarbero(slugs.get(b.id)) }));
        return { defecto, de, lista, nombres, activos, slugs };
    }

    // "Junta 5 cortes y el 6º va gratis" / "Junta 5 cortes con Kevin y con el 6º te llevas: Cera"
    const textoPrograma = (cfg, premio, barbero) =>
        `Junta ${cfg.meta} cortes${barbero ? ` con ${barbero}` : ''} ${frasePremio(premio, cfg.meta + 1)}`;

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
    // El QR personal de cada barbero lleva su nombre: /tarjetakos/kevin
    const enlaceBarbero = (slug) => `${CONFIG.URL_PUBLICA}${RUTA}/${slug}`;
    const aSlug = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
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
    //  EL TIPO DE CADA TARJETA EN EL TIEMPO
    //  "periodos" guarda cada tipo que tuvo la tarjeta y desde qué día:
    //    auto     de la barbería; pasa sola a un barbero al cumplir N cortes con él
    //    local    de la barbería, fija (no pasa a ningún barbero)
    //    barbero  de un barbero (por su QR, porque el admin la asignó, o porque pasó sola)
    //  Cada corte se cuenta con la regla que tenía la tarjeta ese día.
    // ---------------------------------------------------------------
    const REGLAS = ['auto', 'local', 'barbero'];
    function leerPeriodos(t) {
        let p = null;
        try { p = JSON.parse(t.periodos || 'null'); } catch (e) { p = null; }
        p = (Array.isArray(p) ? p : []).filter(x => x && REGLAS.includes(x.regla) && /^\d{4}-\d{2}-\d{2}$/.test(String(x.desde))
            && (x.regla !== 'barbero' || Number(x.barber_id) > 0));
        if (!p.length) p = [{ desde: t.creada, regla: 'auto', por: 'inscripcion' }];
        p.sort((a, b) => a.desde.localeCompare(b.desde));
        // El primer tipo vale desde la inscripción
        if (t.creada && t.creada < p[0].desde) p[0] = { ...p[0], desde: t.creada };
        return p;
    }

    // Arma los tramos de la tarjeta, incluido el paso automático a un barbero.
    // "cortes" son los de después de la inscripción, ordenados.
    function tramosDeTarjeta(t, cortes, cfg) {
        const periodos = leerPeriodos(t);
        const tramos = [];
        periodos.forEach((p, i) => {
            const hasta = periodos[i + 1] ? periodos[i + 1].desde : null;   // sin incluir
            const tramo = { desde: p.desde, regla: p.regla, barber_id: p.regla === 'barbero' ? Number(p.barber_id) : null,
                origen: p.por || 'inscripcion' };
            tramos.push(tramo);
            if (p.regla !== 'auto') return;
            // Cuántos días distintos se ha cortado con cada barbero en este tramo
            const dias = new Map();
            for (const c of cortes) {
                if (c.date < p.desde || (hasta && c.date >= hasta)) continue;
                const b = Number(c.barber_id) || 0;
                if (!b) continue;
                if (!dias.has(b)) dias.set(b, new Set());
                dias.get(b).add(c.date);
                if (dias.get(b).size >= cfg.evoluciona) {
                    // Este corte todavía cuenta como de la barbería; desde el día siguiente, solo los de él
                    const desde = sumarDias(c.date, 1);
                    if (!hasta || desde < hasta) tramos.push({ desde, regla: 'barbero', barber_id: b, origen: 'evolucion', cumplio: c.date });
                    return;
                }
            }
            // Todavía no pasa a nadie: con quién va más cerca (lo ve el equipo en la ficha)
            let mejor = null;
            dias.forEach((s, b) => { if (!mejor || s.size > mejor.cortes) mejor = { barber_id: b, cortes: s.size }; });
            tramo.camino = mejor;
        });
        const reglaEn = (fecha) => { let r = tramos[0]; for (const x of tramos) if (x.desde <= fecha) r = x; return r; };
        const cuenta = (c) => { const r = reglaEn(c.date); return r.regla !== 'barbero' || Number(c.barber_id) === r.barber_id; };
        return { tramos, actual: tramos[tramos.length - 1], reglaEn, cuenta };
    }

    // Teléfonos y correos en la lista negra de la agenda (solo se lee).
    // Devuelve, para cada dato, desde cuándo está bloqueado (milisegundos).
    async function listaNegraAgenda() {
        const tel = new Map(), correo = new Map();
        const poner = (mapa, k, cuando) => { if (k) mapa.set(k, Math.max(mapa.has(k) ? mapa.get(k) : 0, Number(cuando) || 0)); };
        const filas = await todas(db, `SELECT tipo, valor, creado_en FROM lista_negra`).catch(() => []);
        filas.forEach(f => poner(f.tipo === 'telefono' ? tel : correo, f.valor, f.creado_en));
        const conStrikes = await todas(db, `SELECT phone, email FROM clients WHERE COALESCE(no_show_count, 0) >= ?`,
            [Number(CONFIG.STRIKES_PARA_BLOQUEO) || 3]).catch(() => []);
        conStrikes.forEach(c => { poner(tel, colaTelefono(c.phone), 0); poner(correo, claveCorreo(c.email), 0); });
        // -1 = no está bloqueado
        const desde = (cola, mail) => Math.max(tel.has(cola) ? tel.get(cola) : -1, mail && correo.has(claveCorreo(mail)) ? correo.get(claveCorreo(mail)) : -1);
        return { desde };
    }

    // ---------------------------------------------------------------
    //  EL CÁLCULO: sellos, beneficios y referidos de cada tarjeta.
    //  No se guardan los sellos: se cuentan siempre desde las citas atendidas.
    //  Así, si una cita deja de estar atendida, el sello desaparece solo.
    //  "excluirCita" calcula como si esa cita no existiera (para saber si el
    //  premio se puede usar en ella).
    // ---------------------------------------------------------------
    async function calcular(opciones = {}) {
        const cfg = await leerConfig();
        const premios = await leerPremios(cfg);
        const tarjetas = await todas(fdb, `SELECT * FROM fid_tarjetas ORDER BY id`);
        const canjes = await todas(fdb, `SELECT * FROM fid_canjes ORDER BY fecha, id`);

        // Tarjetas de clientes en la lista negra: se anulan (y queda anotado aquí,
        // para que no revivan si en la agenda lo desbloquean). Si el admin la había
        // vuelto a permitir y lo bloquean OTRA vez después, se anula de nuevo.
        const negra = await listaNegraAgenda();
        const bloqueos = new Map((await todas(fdb, `SELECT * FROM fid_bloqueos`)).map(b => [b.cola, b]));
        for (const t of tarjetas) {
            const desde = negra.desde(t.cola, t.correo);
            if (desde < 0) continue;
            const b = bloqueos.get(t.cola);
            if (!b) {
                const nuevo = { cola: t.cola, motivo: 'Lista negra de la agenda', desde: hoy(), permitido: 0 };
                await ejecutar(fdb, `INSERT OR IGNORE INTO fid_bloqueos (cola, motivo, desde, permitido) VALUES (?, ?, ?, 0)`,
                    [nuevo.cola, nuevo.motivo, nuevo.desde]);
                bloqueos.set(t.cola, nuevo);
            } else if (b.permitido && desde > (Number(b.permitido_en) || 0)) {
                await ejecutar(fdb, `UPDATE fid_bloqueos SET permitido = 0, desde = ?, motivo = 'Lista negra de la agenda (otra vez)' WHERE cola = ?`, [hoy(), t.cola]);
                Object.assign(b, { permitido: 0, desde: hoy(), motivo: 'Lista negra de la agenda (otra vez)' });
            }
        }

        // Clientes de la agenda cuyo teléfono coincide con alguna tarjeta
        const colas = new Set(tarjetas.map(t => t.cola));
        const clientes = await todas(db, `SELECT id, phone FROM clients WHERE phone IS NOT NULL AND TRIM(phone) <> ''`);
        const colaDeCliente = new Map();
        clientes.forEach(c => { const k = colaTelefono(c.phone); if (colas.has(k)) colaDeCliente.set(c.id, k); });

        const ids = [...colaDeCliente.keys()];
        const citas = ids.length ? await todas(db, `SELECT a.id, a.client_id, a.date, a.time, a.barber_id, a.service_ids, a.status
            FROM appointments a WHERE a.status IN ('atendida', 'no asistio') AND a.client_id IN (SELECT value FROM json_each(?))`,
            [JSON.stringify(ids)]) : [];
        const fuera = opciones.excluirCita ? Number(opciones.excluirCita) : null;
        const cortesPorCola = new Map();
        const faltasPorCola = new Map();
        citas.filter(c => c.id !== fuera).forEach(c => {
            const k = colaDeCliente.get(c.client_id);
            const mapa = c.status === 'no asistio' ? faltasPorCola : (esCorte(c.service_ids) ? cortesPorCola : null);
            if (!mapa) return;
            if (!mapa.has(k)) mapa.set(k, []);
            mapa.get(k).push(c);
        });

        const canjeadas = new Set(canjes.map(c => c.cita_id));
        const canjesPorTarjeta = new Map();
        canjes.forEach(c => {
            if (!canjesPorTarjeta.has(c.tarjeta_id)) canjesPorTarjeta.set(c.tarjeta_id, []);
            canjesPorTarjeta.get(c.tarjeta_id).push(c);
        });

        // Primera pasada: el tipo y las visitas propias de cada tarjeta
        const estados = new Map();
        tarjetas.forEach(t => {
            const cortes = (cortesPorCola.get(t.cola) || []).slice()
                .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
            const previas = cortes.filter(c => c.date < t.creada).length;
            // Anulada por la lista negra, o vuelta a permitir (entonces cuenta de cero desde ese día)
            const bloqueo = bloqueos.get(t.cola) || null;
            const anulada = !!(bloqueo && !bloqueo.permitido);
            const inicio = bloqueo && bloqueo.permitido && bloqueo.permitido_desde > t.creada ? bloqueo.permitido_desde : t.creada;
            const desdeInscripcion = cortes.filter(c => c.date >= inicio);
            const faltas = (faltasPorCola.get(t.cola) || []).filter(c => c.date >= inicio)
                .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
            const tipo = tramosDeTarjeta(t, desdeInscripcion, cfg);
            // Un sello por día como máximo; el corte donde se usó un premio no suma
            const vistos = new Set();
            const visitas = [];
            desdeInscripcion.forEach(c => {
                if (canjeadas.has(c.id) || vistos.has(c.date) || !tipo.cuenta(c)) return;
                vistos.add(c.date);
                visitas.push(c);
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

            const actual = tipo.actual;
            const deBarbero = actual.regla === 'barbero';
            estados.set(t.id, { tarjeta: t, previas, visitas, primer_corte: desdeInscripcion[0] || null,
                ultima_visita: ultima, frecuencia, canjes: (canjesPorTarjeta.get(t.id) || []).filter(c => c.fecha >= inicio), tipo,
                faltas, anulada, bloqueo, inicio,
                barber_id: deBarbero ? actual.barber_id : null,
                barbero: deBarbero ? (premios.nombres.get(actual.barber_id) || 'su barbero') : null,
                premio: deBarbero ? premios.de(actual.barber_id) : premios.defecto,
                paga: deBarbero ? 'barbero' : 'local' });
        });

        // Segunda pasada: referidos que ya cuentan y la cuenta de sellos.
        // El sello del que invitó cuenta si el primer corte del amigo habría contado
        // en su tarjeta (en una tarjeta de barbero, tiene que ser con ese barbero).
        estados.forEach((e, id) => {
            const invitados = tarjetas.filter(r => r.referido_por === id);
            const efectivos = invitados.filter(r => {
                const er = estados.get(r.id);
                return er.previas === 0 && er.primer_corte && e.tipo.cuenta(er.primer_corte);
            });
            // Se recorre todo en orden de fecha: los cortes y los amigos suman, el
            // premio usado resta sus sellos, y cada falta resta 1 si tiene alguno
            // (aunque eso le quite el premio listo). Nunca baja de cero.
            const conSello = efectivos.filter(r => estados.get(r.id).primer_corte.date >= e.inicio);
            const eventos = [];
            e.visitas.forEach(c => eventos.push({ k: c.date + ' ' + c.time, suma: 1 }));
            conSello.forEach(r => { const pc = estados.get(r.id).primer_corte; eventos.push({ k: pc.date + ' ' + pc.time, suma: 1 }); });
            e.canjes.forEach(c => eventos.push({ k: c.fecha + ' 99', suma: -Number(c.sellos_usados || 0) }));
            e.faltas.forEach(f => eventos.push({ k: f.date + ' ' + f.time, falta: f }));
            eventos.sort((a, b) => a.k.localeCompare(b.k));
            let actuales = 0;
            const descontadas = [];
            eventos.forEach(ev => {
                if (ev.falta) { if (actuales > 0) { actuales--; descontadas.push(ev.falta); } }
                else actuales = Math.max(0, actuales + ev.suma);
            });
            if (e.anulada) actuales = 0;
            const disponibles = actuales >= cfg.meta ? Math.floor(actuales / cfg.meta) : 0;
            Object.assign(e, {
                referidos: { invitados: invitados.length, efectivos: conSello.length, lista: invitados.map(r => ({
                    id: r.id, nombre: r.nombre, cuenta: conSello.includes(r) })) },
                sellos_totales: e.visitas.length + conSello.length,
                faltas_descontadas: descontadas,
                progreso: Math.max(0, actuales - disponibles * cfg.meta),
                disponibles,
                faltan: disponibles > 0 ? 0 : Math.max(0, cfg.meta - actuales)
            });
        });
        return { cfg, premios, tarjetas, canjes, estados, colaDeCliente };
    }

    // Lo que ve el cliente en su tarjeta (sin teléfono ni correo completos)
    const vistaCliente = (e, cfg) => ({
        nombre: e.tarjeta.nombre,
        codigo: e.tarjeta.codigo,
        miembro_desde: e.tarjeta.creada,
        meta: cfg.meta,
        tipo: e.barber_id ? 'barbero' : 'local',
        barbero: e.barbero,
        automatica: e.tipo.actual.regla === 'auto',
        evoluciona: cfg.evoluciona,
        programa: textoPrograma(cfg, e.premio, e.barbero),
        premio: describirPremio(e.premio),
        sellos: e.progreso,
        disponibles: e.disponibles,
        faltan: e.faltan,
        ultima_visita: e.ultima_visita,
        visitas: e.visitas.length,
        canjes: e.canjes.length,
        faltas: e.faltas.length,                       // citas a las que no vino (desde la inscripción)
        faltas_descontadas: e.faltas_descontadas.length, // las que le quitaron un sello
        anulada: e.anulada,
        referidos: { invitados: e.referidos.invitados, efectivos: e.referidos.efectivos },
        acepta_avisos: !!e.tarjeta.acepta_avisos,
        tiene_correo: !!e.tarjeta.correo,
        correo: ocultarCorreo(e.tarjeta.correo),
        local: CONFIG.NOMBRE_LOCAL || 'K-OS Barber Studio'
    });

    // Lo que ve el equipo en la página de control
    const vistaEquipo = (e, cfg, premios) => {
        const a = e.tipo.actual;
        return {
            id: e.tarjeta.id,
            ...vistaCliente(e, cfg),
            regla: a.regla,                     // auto | local | barbero
            barber_id: e.barber_id,
            origen: a.origen,                   // inscripcion | referido | qr | admin | evolucion
            tipo_desde: a.desde,
            cumplio: a.cumplio || null,         // si pasó sola a un barbero: el día del corte que la hizo pasar
            camino: a.camino ? { barbero: premios.nombres.get(a.camino.barber_id) || '', cortes: a.camino.cortes } : null,
            paga: e.paga,
            premio_valor: e.premio.tipo === 'producto' ? Number(e.premio.valor) || 0 : null,
            telefono: e.tarjeta.telefono,
            correo: e.tarjeta.correo || '',
            enlace: enlaceTarjeta(e.tarjeta),
            era_cliente: e.previas > 0,
            frecuencia: e.frecuencia,
            referido_por: e.tarjeta.referido_por || null,
            bloqueo: e.bloqueo ? { anulada: e.anulada, desde: e.bloqueo.desde, motivo: e.bloqueo.motivo,
                permitida_desde: e.bloqueo.permitido ? e.bloqueo.permitido_desde : null } : null
        };
    };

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

    // El correo con la tarjeta (al inscribirse o cuando se la reenvían)
    async function correoBienvenida(tarjetaId) {
        const { cfg, estados } = await calcular();
        const e = estados.get(tarjetaId);
        if (!e) return null;
        const t = e.tarjeta;
        const nombre = escaparHtmlCorreo(String(t.nombre).split(' ')[0]);
        const conQuien = e.barbero ? `con ${escaparHtmlCorreo(e.barbero)}` : 'que te hagas en el local';
        return plantillaCorreo({
            titulo: 'Tu tarjeta K-OS',
            saludo: `${nombre}, ya tienes tu tarjeta de sellos`,
            cuerpo: parrafo(`${escaparHtmlCorreo(textoPrograma(cfg, e.premio, e.barbero))}. Cada corte ${conQuien} suma un sello solo, no tienes que hacer nada.`) +
                filaCorreo('Tu código', escaparHtmlCorreo(t.codigo)) +
                filaCorreo('Premio', escaparHtmlCorreo(describirPremio(e.premio))) +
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
        const { cfg, estados, colaDeCliente } = await calcular();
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

        const lista = [];
        estados.forEach(e => {
            const t = e.tarjeta;
            if (!t.correo || !t.acepta_avisos || e.anulada) return;
            const nombre = escaparHtmlCorreo(String(t.nombre).split(' ')[0]);
            const premio = describirPremio(e.premio);
            const conQuien = e.barbero ? ` con ${escaparHtmlCorreo(e.barbero)}` : '';
            const dias = e.ultima_visita ? diasDesde(e.ultima_visita) : 0;
            let aviso = null;
            // Las claves no cambian con el tipo de tarjeta: así nunca llega el mismo aviso dos veces
            if (e.disponibles > 0) {
                aviso = { tipo: 'beneficio', clave: `beneficio-0-${e.canjes.length}`,
                    asunto: `Tu premio te espera: ${premio} · ${CONFIG.NOMBRE_LOCAL}`,
                    saludo: `${nombre}, completaste tu tarjeta`,
                    cuerpo: parrafo(`Juntaste tus ${cfg.meta} sellos${conQuien}. En tu próximo corte${conQuien} te espera: ${fuerte(premio)}.` +
                        ` Reserva tu hora y muéstrale tu tarjeta a tu barbero.`) };
            } else if (e.faltan === 1) {
                aviso = { tipo: 'falta_uno', clave: `falta1-0-${e.canjes.length}`,
                    asunto: `Te falta 1 sello · ${CONFIG.NOMBRE_LOCAL}`,
                    saludo: `${nombre}, te falta un solo sello`,
                    cuerpo: parrafo(`Con tu próximo corte${conQuien} completas la tarjeta, y en el siguiente te espera: ${fuerte(premio)}.`) };
            } else if (e.ultima_visita && dias >= 7 && dias >= diasParaRecordar(e, cfg) && !conHora.has(t.cola)) {
                aviso = { tipo: 'vuelve', clave: `vuelve-${e.ultima_visita}`,
                    asunto: `${String(t.nombre).split(' ')[0]}, ¿y ese pelo? · ${CONFIG.NOMBRE_LOCAL}`,
                    saludo: `${nombre}, tu pelo nos mandó saludos`,
                    cuerpo: parrafo((e.frecuencia
                        ? `Sueles venir cada ${e.frecuencia} días y ya van ${dias}.`
                        : `Ya van ${dias} días desde tu último corte.`) +
                        ` No te estamos vigilando... bueno, solo un poquito.`) +
                        parrafo(`Llevas ${fuerte(`${e.progreso} de ${cfg.meta}`)} sellos${conQuien}. Reserva tu hora y sigue sumando.`),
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
    // El panel del equipo va dentro de la administración (pestaña "Tarjetas de Fidelidad")
    app.get(RUTA_PANEL, pagina('panel.html'));

    // Las direcciones de la prueba piloto llevan a las nuevas: así no pierde su
    // tarjeta el cliente que la guardó en el celular o abre el correo antiguo.
    // El panel viejo (/pruebapiloto/panel) ya no existe.
    const consulta = (req) => { const i = req.originalUrl.indexOf('?'); return i >= 0 ? req.originalUrl.slice(i) : ''; };
    app.get(RUTA_VIEJA, (req, res) => res.redirect(301, RUTA + consulta(req)));
    app.get(RUTA_VIEJA + '/t/:token', (req, res) => tokenValido(req.params.token)
        ? res.redirect(301, `${RUTA}/t/${req.params.token}${consulta(req)}`) : res.status(404).send('Página no encontrada'));
    app.get(RUTA_VIEJA + '/manifiesto/:archivo', (req, res) => tokenValido(String(req.params.archivo).replace(/\.json$/, ''))
        ? res.redirect(301, `${RUTA}/manifiesto/${req.params.archivo}`) : res.status(404).json({}));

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

    // QR personal de un barbero: /tarjetakos/kevin (si el nombre no existe, igual
    // abre la inscripción normal, de la barbería)
    app.get(RUTA + '/:barbero', (req, res, next) => /^[a-z0-9-]{1,60}$/.test(req.params.barbero)
        ? pagina('cliente.html', conManifiesto)(req, res) : next());

    // ---------------------------------------------------------------
    //  API PÚBLICA (la usa la tarjeta del cliente)
    // ---------------------------------------------------------------
    const PUB = '/api/public/fidelizacion';

    // El barbero del QR personal, si existe y está activo
    // Acepta el nombre del enlace (/tarjetakos/kevin) o el número (QR de la prueba piloto: ?barbero=3)
    const barberoDelQr = (premios, valor) => {
        const v = String(valor || '').trim().toLowerCase();
        let id = /^\d+$/.test(v) ? Number(v) : 0;
        if (!id && v) premios.slugs.forEach((slug, bid) => { if (slug === v) id = bid; });
        return id && premios.activos.has(id) ? id : null;
    };

    // Lo que dice la página de inscripción. Con ?barbero=ID (su QR) muestra la tarjeta con él.
    app.get(PUB + '/programa', ruta(async (req, res) => {
        const cfg = await leerConfig();
        const premios = await leerPremios(cfg);
        const barberId = barberoDelQr(premios, req.query.barbero);
        const barbero = barberId ? premios.nombres.get(barberId) : null;
        const premio = barberId ? premios.de(barberId) : premios.defecto;
        res.json({ success: true, activo: cfg.activo, meta: cfg.meta, barbero, programa: textoPrograma(cfg, premio, barbero),
            premio: describirPremio(premio), evoluciona: cfg.evoluciona, local: CONFIG.NOMBRE_LOCAL });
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
        // Lista negra: el teléfono (o el correo) bloqueado en la agenda no saca tarjeta,
        // y una tarjeta anulada no se puede volver a crear aunque lo desbloqueen.
        const NO_PUEDE = 'Este teléfono no puede inscribirse en la tarjeta. Consulta en el local.';
        const bloqueo = await una(fdb, `SELECT permitido FROM fid_bloqueos WHERE cola = ?`, [cola]);
        const permitida = !!(bloqueo && bloqueo.permitido);
        const enListaNegra = (await listaNegraAgenda()).desde(cola, correo) >= 0;
        if (!permitida && (bloqueo || enListaNegra)) {
            return res.status(403).json({ success: false, bloqueada: true, error: NO_PUEDE });
        }
        const existe = await una(fdb, `SELECT * FROM fid_tarjetas WHERE cola = ?`, [cola]);
        if (existe) {
            let reenviada = false;
            if (existe.correo && !frenado('reenvio:' + existe.id, 1, 10 * 60 * 1000)) {
                reenviada = await mandarCorreo(existe.correo, `Tu tarjeta K-OS`, await correoBienvenida(existe.id));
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

        // El tipo lo decide el QR que escaneó: el de un barbero hace la tarjeta con él.
        // Un invitado siempre parte con tarjeta de la barbería (para no amarrarlo a
        // un barbero que quizás no le acomoda).
        const creada = hoy();
        const barberId = referidoPor ? null : barberoDelQr(await leerPremios(cfg), b.barbero);
        const periodo = barberId ? { desde: creada, regla: 'barbero', barber_id: barberId, por: 'qr' }
            : { desde: creada, regla: 'auto', por: referidoPor ? 'referido' : 'inscripcion' };

        const t = { token: nuevoToken(), codigo: await codigoNuevo(nombre), nombre, telefono, cola,
            correo: correo || null, acepta_avisos: (b.acepta_avisos && correo) ? 1 : 0, referido_por: referidoPor,
            creada, creada_en: Date.now(), periodos: JSON.stringify([periodo]) };
        const r = await ejecutar(fdb, `INSERT INTO fid_tarjetas (token, codigo, nombre, telefono, cola, correo, acepta_avisos, referido_por, creada, creada_en, periodos)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [t.token, t.codigo, t.nombre, t.telefono, t.cola, t.correo, t.acepta_avisos, t.referido_por, t.creada, t.creada_en, t.periodos]);
        if (t.correo) correoBienvenida(r.lastID).then(html => html && mandarCorreo(t.correo, `Tu tarjeta K-OS`, html))
            .catch(e => console.error('⚠️  Tarjeta: correo de bienvenida:', e && e.message));
        res.json({ success: true, token: t.token, enlace: enlaceTarjeta(t), referido: !!referidoPor, con_barbero: !!barberId });
    }));

    async function tarjetaPorToken(token) {
        if (!tokenValido(token)) return null;
        return una(fdb, `SELECT id FROM fid_tarjetas WHERE token = ?`, [token]);
    }

    app.get(PUB + '/tarjeta/:token', ruta(async (req, res) => {
        const t = await tarjetaPorToken(req.params.token);
        if (!t) return res.status(404).json({ success: false, error: 'No encontramos esta tarjeta.' });
        const { cfg, estados } = await calcular();
        const e = estados.get(t.id);
        if (e.anulada) return res.status(410).json({ success: false, anulada: true, error: 'Esta tarjeta fue anulada. Si tienes dudas, consulta en el local.' });
        res.json({ success: true, tarjeta: vistaCliente(e, cfg) });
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
        // la tarjeta no sirve (el premio es para el siguiente) y, si la tarjeta es de
        // un barbero, tiene que ser un corte con él.
        const validas = [];
        for (const c of candidatas) {
            const sin = (await calcular({ excluirCita: c.id })).estados.get(id);
            const motivo = sin && motivoSinPremio(sin, c);
            if (!sin || motivo) continue;
            const precio = Math.round(Number(c.monto) || 0);
            validas.push({ id: c.id, fecha: c.date, hora: c.time, estado: c.status,
                barbero: premios.nombres.get(c.barber_id) || '', precio, premio: describirPremio(sin.premio),
                tipo: sin.premio.tipo, paga: sin.paga, pagador: sin.paga === 'local' ? 'el local' : sin.barbero,
                ...montosPremio(sin.premio, precio) });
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
                premio: describirPremio(c), paga: c.paga === 'local' ? 'local' : 'barbero' })),
            referidos: e.referidos.lista, citas_para_beneficio: validas,
            faltas: e.faltas.slice().reverse().map(f => ({ fecha: f.date, barbero: premios.nombres.get(f.barber_id) || '',
                descontada: e.faltas_descontadas.includes(f) })),
            // Para que el admin pueda cambiar el tipo de tarjeta
            barberos: esAdmin(req) ? premios.lista.map(b => ({ barber_id: b.barber_id, barbero: b.barbero })) : undefined });
    }));

    // Por qué no se puede usar el premio en una cita (calculado sin contar esa cita); null si se puede
    function motivoSinPremio(e, cita) {
        if (e.anulada) return 'Esta tarjeta está anulada (lista negra).';
        if (e.disponibles < 1) return `Todavía no completa la tarjeta (le faltan ${e.faltan} sello${e.faltan === 1 ? '' : 's'}).`;
        if (e.barber_id && Number(cita.barber_id) !== e.barber_id) {
            return `Su tarjeta es con ${e.barbero}: el premio se usa en un corte con ${e.barbero}.`;
        }
        return null;
    }

    // Cambiar el tipo de una tarjeta (solo el admin). Vale desde hoy: los cortes
    // de antes se siguen contando con la regla que tenían.
    // Tarjeta anulada por la lista negra: solo el admin la vuelve a permitir (parte de cero)
    // o la anula a mano otra vez.
    app.put(API + '/tarjetas/:id/permitir', soloAdmin(async (req, res) => {
        const t = await una(fdb, `SELECT * FROM fid_tarjetas WHERE id = ?`, [Number(req.params.id)]);
        if (!t) return res.status(404).json({ success: false, error: 'Esa tarjeta ya no existe.' });
        const permitir = !!(req.body || {}).permitir;
        const quien = req.user.username || '';
        if (permitir) {
            await ejecutar(fdb, `INSERT INTO fid_bloqueos (cola, motivo, desde, permitido, permitido_desde, permitido_en, actualizado_por)
                VALUES (?, 'Lista negra de la agenda', ?, 1, ?, ?, ?) ON CONFLICT(cola) DO UPDATE SET permitido = 1,
                permitido_desde = excluded.permitido_desde, permitido_en = excluded.permitido_en, actualizado_por = excluded.actualizado_por`,
                [t.cola, hoy(), hoy(), Date.now(), quien]);
        } else {
            await ejecutar(fdb, `INSERT INTO fid_bloqueos (cola, motivo, desde, permitido, actualizado_por) VALUES (?, 'Anulada por el admin', ?, 0, ?)
                ON CONFLICT(cola) DO UPDATE SET permitido = 0, desde = excluded.desde, motivo = excluded.motivo, actualizado_por = excluded.actualizado_por`,
                [t.cola, hoy(), quien]);
        }
        const { cfg, premios, estados } = await calcular();
        res.json({ success: true, tarjeta: vistaEquipo(estados.get(t.id), cfg, premios) });
    }));

    app.put(API + '/tarjetas/:id/tipo', soloAdmin(async (req, res) => {
        const t = await una(fdb, `SELECT * FROM fid_tarjetas WHERE id = ?`, [Number(req.params.id)]);
        if (!t) return res.status(404).json({ success: false, error: 'Esa tarjeta ya no existe.' });
        const b = req.body || {};
        const regla = REGLAS.includes(b.tipo) ? b.tipo : null;
        if (!regla) return res.status(400).json({ success: false, error: 'Elige el tipo de tarjeta.' });
        const nuevo = { desde: hoy(), regla, por: 'admin', quien: req.user.username || '' };
        if (regla === 'barbero') {
            const premios = await leerPremios(await leerConfig());
            const barberId = barberoDelQr(premios, b.barber_id);
            if (!barberId) return res.status(400).json({ success: false, error: 'Elige un barbero activo.' });
            nuevo.barber_id = barberId;
        }
        // Lo de antes de hoy queda igual; un cambio hecho hoy reemplaza al de hoy
        const periodos = leerPeriodos(t).filter(p => p.desde < nuevo.desde);
        if (!periodos.length) nuevo.desde = t.creada < nuevo.desde ? t.creada : nuevo.desde;
        periodos.push(nuevo);
        await ejecutar(fdb, `UPDATE fid_tarjetas SET periodos = ? WHERE id = ?`, [JSON.stringify(periodos), t.id]);
        const { cfg, premios, estados } = await calcular();
        res.json({ success: true, tarjeta: vistaEquipo(estados.get(t.id), cfg, premios) });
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
        const motivo = e ? motivoSinPremio(e, cita) : 'Esa tarjeta ya no existe.';
        if (motivo) return res.status(400).json({ success: false, error: motivo });
        // Tarjeta de la barbería: premio del local, lo paga el local.
        // Tarjeta de un barbero: su premio, lo paga él.
        const premio = e.premio;
        const precio = Math.round(Number(cita.monto) || 0);
        const { monto, cobrar } = montosPremio(premio, precio);
        await ejecutar(fdb, `INSERT INTO fid_canjes (tarjeta_id, cita_id, fecha, barber_id, barbero, tipo, porcentaje, texto, precio, monto, sellos_usados, creado_por, creado_en, paga)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [t.id, citaId, cita.date, cita.barber_id, premios.nombres.get(cita.barber_id) || '', premio.tipo,
             premio.tipo === 'descuento' ? premio.porcentaje : null, premio.tipo === 'producto' ? premio.texto : null,
             precio, monto, cfg.meta, req.user.username || '', Date.now(), e.paga]);
        res.json({ success: true, precio, monto, cobrar, premio: describirPremio(premio), paga: e.paga,
            pagador: e.paga === 'local' ? 'el local' : e.barbero });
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
        const ok = await mandarCorreo(t.correo, `Tu tarjeta K-OS`, await correoBienvenida(t.id));
        res.json({ success: ok, error: ok ? undefined : 'No se pudo enviar el correo.' });
    }));

    // Premios entregados en un mes: cuánto paga cada barbero y cuánto el local.
    // (Los canjes de antes de existir "paga" los pagaba el barbero.)
    app.get(API + '/canjes', equipo(async (req, res) => {
        const mes = /^\d{4}-\d{2}$/.test(String(req.query.mes || '')) ? req.query.mes : hoy().slice(0, 7);
        let canjes = await todas(fdb, `SELECT c.*, t.nombre FROM fid_canjes c LEFT JOIN fid_tarjetas t ON t.id = c.tarjeta_id
            WHERE substr(c.fecha, 1, 7) = ? ORDER BY c.fecha DESC, c.id DESC`, [mes]);
        if (!esAdmin(req)) canjes = canjes.filter(c => String(c.barber_id) === String(req.user.barber_id));
        const paga = (c) => c.paga === 'local' ? 'local' : 'barbero';
        const porBarbero = {};
        canjes.forEach(c => {
            const k = paga(c) === 'local' ? 'El local' : (c.barbero || 'Sin barbero');
            porBarbero[k] = porBarbero[k] || { barbero: k, paga: paga(c), cantidad: 0, monto: 0 };
            porBarbero[k].cantidad++;
            porBarbero[k].monto += Number(c.monto) || 0;
        });
        res.json({ success: true, mes, canjes: canjes.map(c => ({ id: c.id, fecha: c.fecha, cliente: c.nombre || '(tarjeta borrada)',
            barbero: c.barbero, tipo: c.tipo, porcentaje: c.porcentaje, premio: describirPremio(c), precio: c.precio, monto: c.monto, paga: paga(c) })),
            por_barbero: Object.values(porBarbero).sort((a, b) => (a.paga === 'local') - (b.paga === 'local') || b.monto - a.monto) });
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

        res.json({ success: true, config: cfg, programa: textoPrograma(cfg, premios.defecto), correos_activos: !!CORREOS_ACTIVOS,
            premios: premios.lista,
            enlace_inscripcion: `${CONFIG.URL_PUBLICA}${RUTA}`,
            numeros: {
                inscritos: lista.length,
                con_barbero: lista.filter(e => e.barber_id).length,
                anuladas: lista.filter(e => e.anulada).length,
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
        // El premio del local: si es un producto, hay que saber qué es y cuánto vale (lo paga el local)
        let tipo = null, texto = null, valor = null;
        if (b.tipo !== undefined) {
            tipo = ['gratis', 'descuento', 'producto'].includes(b.tipo) ? b.tipo : 'gratis';
            if (tipo === 'producto') {
                texto = textoProducto(b.texto);
                valor = valorProducto(b.valor);
                if (texto.length < 3) return res.status(400).json({ success: false, error: 'Escribe qué regala el local (ej: Cera para el pelo).' });
                if (!(valor > 0 && valor <= 1000000)) return res.status(400).json({ success: false, error: 'Escribe cuánto vale lo que regala el local.' });
            }
        }
        if (b.meta !== undefined) await guardarConfig('meta', entre(b.meta, 2, 20, 5));
        if (tipo) await guardarConfig('tipo', tipo);
        if (tipo === 'producto') { await guardarConfig('texto', texto); await guardarConfig('valor', valor); }
        if (b.porcentaje !== undefined) await guardarConfig('porcentaje', entre(b.porcentaje, 5, 100, 50));
        if (b.evoluciona !== undefined) await guardarConfig('evoluciona', entre(b.evoluciona, 2, 20, 3));
        if (b.activo !== undefined) await guardarConfig('activo', b.activo ? '1' : '0');
        if (b.avisos !== undefined) await guardarConfig('avisos', b.avisos ? '1' : '0');
        if (b.dias_vuelve !== undefined) await guardarConfig('dias_vuelve', entre(b.dias_vuelve, 7, 120, 30));
        if (b.margen !== undefined) await guardarConfig('margen', entre(b.margen, 1, 15, 3));
        const cfg = await leerConfig();
        res.json({ success: true, config: cfg, programa: textoPrograma(cfg, (await leerPremios(cfg)).defecto) });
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
        res.json({ success: true, meta: cfg.meta, evoluciona: cfg.evoluciona, defecto: { ...premios.defecto, descripcion: describirPremio(premios.defecto) },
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
            texto = textoProducto(b.texto);
            valor = valorProducto(b.valor);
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

    console.log(`Tarjeta de fidelización lista en ${RUTA}`);
};
