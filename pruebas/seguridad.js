// Seguridad de las reservas por la web, contra el servidor DE VERDAD:
//  - El correo se verifica con un código de 6 números antes de reservar.
//  - Lista negra estricta: basta el teléfono O el correo de un bloqueado, y el
//    dato nuevo que traiga también queda bloqueado. Gmail sin puntos ni "+algo".
//  - El barbero bloquea desde una cita suya; desbloquea solo el admin.
const BASE = 'http://127.0.0.1:4078';
const BUZON = 'http://127.0.0.1:5078';
const tokenDeCorreo = require('./verificar-correo');
let ok = 0, mal = 0;
const ver = (n, c, extra = '') => { if (c) { ok++; console.log('  OK    ' + n); } else { mal++; console.log('  FALLA ' + n + '  ' + extra); } };
const j = async (r) => { try { return await r.json(); } catch { return null; } };
process.env.TZ = 'America/Santiago';
const fecha = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dia = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return fecha(d); };

(async () => {
    const login = async (u, p) => j(await fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: u, password: p }) }));
    const llamar = (token) => async (m, r, c, extra = {}) => {
        const h = { 'Content-Type': 'application/json', ...extra };
        if (token) h.Authorization = `Bearer ${token}`;
        const res = await fetch(BASE + r, { method: m, headers: h, body: c ? JSON.stringify(c) : undefined });
        return { status: res.status, d: await j(res) };
    };
    const admin = llamar((await login('superadmin', require(process.env.KOS_CONFIG).SUPERADMIN_PASSWORD)).token);
    const publico = llamar(null);
    const buzon = async () => j(await fetch(BUZON));

    // --- Preparación: un servicio y dos barberos que atienden todos los días ---
    const mods = (await admin('GET', '/api/modalities')).d;
    await admin('POST', '/api/categories', { name: 'Cortes' });
    const cat = (await admin('GET', '/api/categories')).d[0];
    await admin('POST', '/api/services', { category_id: cat.id, name: 'Corte', duration: 60, price: 10000 });
    const corte = (await admin('GET', '/api/services')).d[0];
    const hor = { dias: [0, 1, 2, 3, 4, 5, 6], inicio: '10:00', ultima: '19:00', bloque: 60, fijos: [] };
    const b1 = (await admin('POST', '/api/barbers', { name: 'Kevin', specialty: 'F', schedule: '', contract_type: String(mods[0].id), username: 'kevin', password: 'clave123' })).d;
    const b2 = (await admin('POST', '/api/barbers', { name: 'Gabriel', specialty: 'F', schedule: '', contract_type: String(mods[0].id), username: 'gabriel', password: 'clave123' })).d;
    await admin('PUT', `/api/barbers/${b1.id}/horario`, { horario: hor });
    await admin('PUT', `/api/barbers/${b2.id}/horario`, { horario: hor });
    const kevin = llamar((await login('kevin', 'clave123')).token);
    const gabriel = llamar((await login('gabriel', 'clave123')).token);

    let hora = 10, diaReserva = 3;
    const siguienteHora = () => { if (hora > 18) { hora = 10; diaReserva++; } return `${String(hora++).padStart(2, '0')}:00`; };
    const reservar = (nombre, telefono, correo, token, barbero = b1.id) => publico('POST', '/api/public/appointments', {
        barber_id: barbero, service_ids: String(corte.id), date: dia(diaReserva), time: siguienteHora(), duration: 60,
        client_name: nombre, client_phone: telefono, client_email: correo, email_token: token });
    const clienteDe = async (telefono) => (await admin('GET', '/api/clients')).d.find(c => c.phone === telefono);

    console.log('\n=== 1. EL CORREO SE VERIFICA CON UN CÓDIGO ===');
    const sinCodigo = await reservar('Juan Pérez', '911110000', 'juan.perez@gmail.com', null);
    ver('sin verificar el correo no se puede reservar', sinCodigo.status === 400 && sinCodigo.d.verificar_correo, JSON.stringify(sinCodigo.d));
    ver('rechaza un correo mal escrito', (await publico('POST', '/api/public/correo/codigo', { email: 'juan@' })).status === 400);
    const temporal = await publico('POST', '/api/public/correo/codigo', { email: 'alguien@yopmail.com' });
    ver('rechaza los correos temporales (desechables)', temporal.status === 400 && /temporal/.test(temporal.d.message), JSON.stringify(temporal.d));
    const pedido = await publico('POST', '/api/public/correo/codigo', { email: 'Juan.Perez@Gmail.com ' });
    ver('manda el código al correo (limpio)', pedido.d.success && pedido.d.correo === 'juan.perez@gmail.com', JSON.stringify(pedido.d));
    await new Promise(r => setTimeout(r, 200));
    const correo = (await buzon()).filter(c => c.to === 'juan.perez@gmail.com').pop();
    const codigo = correo && correo.subject.slice(0, 6);
    ver('llega un código de 6 números', /^\d{6}$/.test(codigo || ''), correo && correo.subject);
    ver('no se puede pedir otro al tiro (freno)', (await publico('POST', '/api/public/correo/codigo', { email: 'juan.perez@gmail.com' })).status === 429);
    const malo = codigo === '000000' ? '111111' : '000000';
    const errado = await publico('POST', '/api/public/correo/verificar', { email: 'juan.perez@gmail.com', codigo: malo });
    ver('un código equivocado no sirve', errado.status === 400 && !errado.d.token, JSON.stringify(errado.d));
    const bueno = await publico('POST', '/api/public/correo/verificar', { email: 'juan.perez@gmail.com', codigo });
    ver('el código correcto entrega la verificación', bueno.d.success && /^[0-9a-f]{48}$/.test(bueno.d.token), JSON.stringify(bueno.d));
    ver('el mismo código no sirve dos veces', (await publico('POST', '/api/public/correo/verificar', { email: 'juan.perez@gmail.com', codigo })).status === 400);
    const tokJuan = bueno.d.token;
    const conCodigo = await reservar('Juan Pérez', '911110000', 'juan.perez@gmail.com', tokJuan);
    ver('con el correo verificado sí reserva', conCodigo.d.success, JSON.stringify(conCodigo.d));
    const otroCorreo = await reservar('Juan Pérez', '911110000', 'otro@gmail.com', tokJuan);
    ver('la verificación de un correo no sirve para otro', otroCorreo.status === 400 && otroCorreo.d.verificar_correo);
    ver('una verificación inventada no sirve', (await reservar('Juan Pérez', '911110000', 'juan.perez@gmail.com', 'a'.repeat(48))).status === 400);

    // Muchos intentos: a los 5 errores el código queda inservible
    await publico('POST', '/api/public/correo/codigo', { email: 'adivino@gmail.com' });
    await new Promise(r => setTimeout(r, 200));
    const real = (await buzon()).filter(c => c.to === 'adivino@gmail.com').pop().subject.slice(0, 6);
    const falso = real === '123456' ? '654321' : '123456';
    for (let i = 0; i < 5; i++) await publico('POST', '/api/public/correo/verificar', { email: 'adivino@gmail.com', codigo: falso });
    const tarde = await publico('POST', '/api/public/correo/verificar', { email: 'adivino@gmail.com', codigo: real });
    ver('después de 5 intentos fallidos ni el código correcto sirve', tarde.status === 429 && !tarde.d.token, JSON.stringify(tarde.d));

    console.log('\n=== 2. LISTA NEGRA POR INASISTENCIAS ===');
    const juan = await clienteDe('+569 1111 0000');
    for (let i = 0; i < 3; i++) {
        const c = (await admin('POST', '/api/appointments', { barber_id: b1.id, client_id: juan.id, service_ids: String(corte.id),
            date: dia(-(i + 1)), time: '12:00', duration: 60, status: 'confirmada', notes: '' })).d;
        await admin('PATCH', `/api/appointments/${c.id}/status`, { status: 'no asistio' });
    }
    await new Promise(r => setTimeout(r, 200));
    const juanBloq = await clienteDe('+569 1111 0000');
    ver('con 3 inasistencias queda en la lista negra', juanBloq.bloqueado && juanBloq.bloqueo.origen === 'strikes', JSON.stringify(juanBloq));
    const mismo = await reservar('Juan Pérez', '911110000', 'juan.perez@gmail.com', tokJuan);
    ver('ya no puede reservar', mismo.status === 403 && mismo.d.bloqueado, JSON.stringify(mismo.d));

    console.log('\n=== 3. CAMBIAR UN DATO NO SIRVE ===');
    const tokNuevo = await tokenDeCorreo(BASE, 'juancho.nuevo@hotmail.com');
    const otroNombre = await reservar('Juancho P', '+56 9 1111 0000', 'juancho.nuevo@hotmail.com', tokNuevo);
    ver('mismo teléfono con otro nombre y otro correo: bloqueado', otroNombre.status === 403, JSON.stringify(otroNombre.d));
    const tokCuñado = await tokenDeCorreo(BASE, 'cunado@gmail.com').catch(() => null);
    const contagio = await reservar('Pedro Díaz', '922229999', 'juancho.nuevo@hotmail.com', tokNuevo);
    ver('ese correo nuevo quedó bloqueado también (aunque ahora traiga otro teléfono)', contagio.status === 403, JSON.stringify(contagio.d));
    const telContagio = await reservar('Pedro Díaz', '922229999', 'cunado@gmail.com', tokCuñado);
    ver('y el teléfono nuevo de ese intento también', telContagio.status === 403, JSON.stringify(telContagio.d));
    const truco = await publico('POST', '/api/public/correo/codigo', { email: 'j.u.a.n.p.e.r.e.z+2@googlemail.com' });
    ver('el truco de Gmail (puntos y +) se reconoce: ni siquiera le llega código', truco.status === 403 && truco.d.bloqueado, JSON.stringify(truco.d));
    ver('un barbero no puede desbloquear', (await kevin('PATCH', `/api/clients/${juan.id}/toggle-block`)).status === 403);
    const desbl = await admin('PATCH', `/api/clients/${juan.id}/toggle-block`);
    ver('el admin lo desbloquea', desbl.d.success && desbl.d.isBlocked === false, JSON.stringify(desbl.d));
    const vuelve = await reservar('Juan Pérez', '911110000', 'juan.perez@gmail.com', tokJuan);
    ver('y vuelve a poder reservar', vuelve.d.success, JSON.stringify(vuelve.d));
    const libre = await reservar('Juancho P', '922229999', 'juancho.nuevo@hotmail.com', tokNuevo);
    ver('los datos que se habían bloqueado por su culpa también quedan libres', libre.d.success, JSON.stringify(libre.d));

    console.log('\n=== 4. EL BARBERO BLOQUEA DESDE SU CITA ===');
    const tokSofi = await tokenDeCorreo(BASE, 'hermana@gmail.com');
    const r1 = await reservar('Sofía Rojas', '933334444', 'hermana@gmail.com', tokSofi, b1.id);
    const r2 = await reservar('Sofía Rojas', '933334444', 'hermana@gmail.com', tokSofi, b2.id);
    ver('la clienta reserva con Kevin y con Gabriel', r1.d.success && r2.d.success, JSON.stringify([r1.d, r2.d]));
    const citas = (await admin('GET', '/api/appointments')).d;
    const sofi = await clienteDe('+569 3333 4444');
    const conKevin = citas.find(c => c.client_id === sofi.id && c.barber_id === b1.id);
    const conGabriel = citas.find(c => c.client_id === sofi.id && c.barber_id === b2.id);
    ver('sin motivo no se bloquea', (await kevin('POST', `/api/appointments/${conKevin.id}/bloquear-cliente`, { motivo: '' })).status === 400);
    ver('Gabriel no puede bloquear desde una cita de Kevin', (await gabriel('POST', `/api/appointments/${conKevin.id}/bloquear-cliente`, { motivo: 'X no' })).status === 403);
    const bloq = await kevin('POST', `/api/appointments/${conKevin.id}/bloquear-cliente`, { motivo: 'Reservó con datos de su hermana', cancelar_horas: true });
    ver('Kevin la bloquea y se cancela su hora con él', bloq.d.success && bloq.d.canceladas === 1, JSON.stringify(bloq.d));
    const despues = (await admin('GET', '/api/appointments')).d;
    ver('la hora con Kevin queda cancelada y la de Gabriel no la toca (no es suya)',
        despues.find(c => c.id === conKevin.id).status === 'cancelada' && despues.find(c => c.id === conGabriel.id).status === 'pendiente');
    const sofiBloq = await clienteDe('+569 3333 4444');
    ver('queda en lista negra con el motivo y quién la bloqueó', sofiBloq.bloqueado && sofiBloq.bloqueo.origen === 'barbero'
        && sofiBloq.bloqueo.motivo === 'Reservó con datos de su hermana' && sofiBloq.bloqueo.por === 'kevin', JSON.stringify(sofiBloq.bloqueo));
    const listaKevin = (await kevin('GET', '/api/clients')).d.find(c => c.id === sofi.id);
    ver('el barbero ve que está bloqueada, sin los detalles internos', listaKevin.bloqueado && !listaKevin.bloqueo);
    ver('ya no puede reservar', (await reservar('Sofía Rojas', '933334444', 'hermana@gmail.com', tokSofi)).status === 403);
    ver('Kevin no puede desbloquearla', (await kevin('PATCH', `/api/clients/${sofi.id}/toggle-block`)).status === 403);

    console.log('\n=== 5. DATOS COMPARTIDOS ===');
    // Otra ficha con el mismo teléfono de Sofía (ej: la hermana de verdad)
    const hermana = (await admin('POST', '/api/clients', { name: 'Camila Rojas', phone: '933334444', email: 'camila@gmail.com' })).d;
    const fichaHermana = (await admin('GET', '/api/clients')).d.find(c => c.id === hermana.id);
    ver('una ficha con el teléfono bloqueado también aparece bloqueada', fichaHermana.bloqueado, JSON.stringify(fichaHermana));
    const desHermana = (await admin('PATCH', `/api/clients/${hermana.id}/toggle-block`)).d;
    ver('si el admin la desbloquea pero el teléfono es de Sofía (bloqueada), se le avisa',
        desHermana.success && desHermana.isBlocked === true && /otro cliente/.test(desHermana.aviso || ''), JSON.stringify(desHermana));

    console.log('\n=== 6. EL ADMIN BLOQUEA A MANO ===');
    const tokLuis = await tokenDeCorreo(BASE, 'luis@gmail.com');
    await reservar('Luis Soto', '944445555', 'luis@gmail.com', tokLuis);
    const luis = await clienteDe('+569 4444 5555');
    const bloqAdmin = (await admin('PATCH', `/api/clients/${luis.id}/toggle-block`, { motivo: 'Trato agresivo' })).d;
    ver('el admin lo bloquea con motivo', bloqAdmin.isBlocked && (await clienteDe('+569 4444 5555')).bloqueo.motivo === 'Trato agresivo');
    ver('no puede reservar con otro teléfono y su mismo correo', (await reservar('Luis', '955556666', 'luis@gmail.com', tokLuis)).status === 403);

    console.log(`\n  ${mal === 0 ? 'TODO CORRECTO' : 'HAY FALLAS'}  (${ok} bien, ${mal} mal)`);
    process.exit(mal === 0 ? 0 : 1);
})().catch(e => { console.error('ERROR EN LA PRUEBA:', e); console.log(`  (${ok} bien, ${mal + 1} mal)`); process.exit(1); });
