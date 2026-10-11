// Correos de reserva y de reagenda, contra el servidor DE VERDAD.
// No se manda nada afuera: se intercepta la llamada al servicio de correos
// y se revisa QUÉ se habría enviado, a quién y con qué texto.
const BASE = 'http://127.0.0.1:4075';
let ok = 0, mal = 0;
const ver = (n, c, extra = '') => { if (c) { ok++; console.log('  OK    ' + n); } else { mal++; console.log('  FALLA ' + n + '  ' + extra); } };
const j = async (r) => { try { return await r.json(); } catch { return null; } };
const espera = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
    const s = await j(await fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'superadmin', password: require(process.env.KOS_CONFIG).SUPERADMIN_PASSWORD }) }));
    const cab = { 'Content-Type': 'application/json', Authorization: `Bearer ${s.token}` };
    const api = (m, r, c) => fetch(BASE + r, { method: m, headers: cab, body: c ? JSON.stringify(c) : undefined });

    const BUZON = 'http://127.0.0.1:' + (Number(BASE.split(':')[2]) + 1000);
    const buzon = async () => j(await fetch(BUZON));
    const vaciar = async () => fetch(BUZON, { method: 'DELETE' });

    // --- preparar barbero con correo, servicio y cliente ---
    const mods = await j(await api('GET', '/api/modalities'));
    await api('POST', '/api/categories', { name: 'Cortes' });
    const cats = await j(await api('GET', '/api/categories'));
    await api('POST', '/api/services', { category_id: cats[0].id, name: 'Corte', duration: 60, price: 15000 });
    const srvs = await j(await api('GET', '/api/services'));
    const b = await j(await api('POST', '/api/barbers', { name: 'Kevin Soto', specialty: 'Fade', schedule: '',
        contract_type: String(mods[0].id), username: 'kevinmail', password: 'clave123', email: 'kevin@barberia.cl' }));
    const c = await j(await api('POST', '/api/clients', { name: 'lucas pasten', phone: '912345678',
        email: 'lucas@gmail.com', notes: '' }));

    console.log('\n=== 1. CITA AGENDADA DESDE EL PANEL ===');
    await vaciar();
    const cita = await j(await api('POST', '/api/appointments', { barber_id: b.id, client_id: c.id,
        service_ids: String(srvs[0].id), date: '2027-05-10', time: '15:00', duration: 60,
        status: 'confirmada', notes: '' }));
    ver('se crea la cita', cita && cita.success, JSON.stringify(cita));
    await espera(900);
    let m = await buzon();
    ver('salieron DOS correos (cliente y barbero)', m.length === 2, `salieron ${m.length}: ` + JSON.stringify(m.map(x => x.to)));
    const alCliente = m.find(x => x.to === 'lucas@gmail.com');
    const alBarbero = m.find(x => x.to === 'kevin@barberia.cl');
    ver('le llega al cliente', !!alCliente, JSON.stringify(m.map(x => x.to)));
    ver('le llega al barbero', !!alBarbero, JSON.stringify(m.map(x => x.to)));
    ver('el del cliente dice que quedó agendada', alCliente && /quedó agendada/i.test(alCliente.subject), alCliente && alCliente.subject);
    ver('NO le pide confirmar (la tomó el local)', alCliente && !/CONFIRMAR MI CITA/.test(alCliente.html));
    ver('trae el día y la hora', alCliente && /10 de mayo/i.test(alCliente.html) && /15:00/.test(alCliente.html));
    ver('trae el servicio y el profesional', alCliente && /Corte/.test(alCliente.html) && /Kevin Soto/.test(alCliente.html));
    ver('el del barbero dice reserva nueva', alBarbero && /Nueva reserva/i.test(alBarbero.subject), alBarbero && alBarbero.subject);

    console.log('\n=== 2. SE REAGENDA: CAMBIA EL DÍA ===');
    await vaciar();
    await api('PUT', `/api/appointments/${cita.id}`, { barber_id: b.id, client_id: c.id,
        service_ids: String(srvs[0].id), date: '2027-05-12', time: '15:00', duration: 60 });
    await espera(900);
    m = await buzon();
    ver('salieron DOS correos', m.length === 2, `salieron ${m.length}`);
    const rCliente = m.find(x => x.to === 'lucas@gmail.com');
    const rBarbero = m.find(x => x.to === 'kevin@barberia.cl');
    ver('el asunto avisa el cambio al cliente', rCliente && /cambió/i.test(rCliente.subject), rCliente && rCliente.subject);
    ver('el asunto avisa el cambio al barbero', rBarbero && /reagendada/i.test(rBarbero.subject), rBarbero && rBarbero.subject);
    ver('muestra la hora VIEJA tachada', rCliente && /<s>[^<]*10 de mayo[^<]*<\/s>/i.test(rCliente.html),
        rCliente && (rCliente.html.match(/<s>.{0,60}/) || ['(no está)'])[0]);
    ver('muestra la hora NUEVA', rCliente && /12 de mayo/i.test(rCliente.html));
    ver('mantiene la misma información', rCliente && /Corte/.test(rCliente.html) && /Kevin Soto/.test(rCliente.html) && /15:00/.test(rCliente.html));
    ver('no le pide confirmar de nuevo', rCliente && !/CONFIRMAR MI CITA/.test(rCliente.html));

    console.log('\n=== 3. SE REAGENDA: CAMBIA SOLO LA HORA ===');
    await vaciar();
    await api('PUT', `/api/appointments/${cita.id}`, { barber_id: b.id, client_id: c.id,
        service_ids: String(srvs[0].id), date: '2027-05-12', time: '17:30', duration: 60 });
    await espera(900);
    m = await buzon();
    ver('también avisa', m.length === 2, `salieron ${m.length}`);
    const h = m.find(x => x.to === 'lucas@gmail.com');
    ver('muestra la hora vieja y la nueva', h && /15:00/.test(h.html) && /17:30/.test(h.html));

    console.log('\n=== 4. EDITAR OTRA COSA NO MANDA CORREO ===');
    await vaciar();
    await api('PUT', `/api/appointments/${cita.id}`, { notes: 'El cliente pidió degradado' });
    await espera(900);
    m = await buzon();
    ver('cambiar una nota NO manda correo', m.length === 0, `salieron ${m.length}`);

    await vaciar();
    await api('PUT', `/api/appointments/${cita.id}`, { barber_id: b.id, client_id: c.id,
        service_ids: String(srvs[0].id), date: '2027-05-12', time: '17:30', duration: 60 });
    await espera(900);
    m = await buzon();
    ver('guardar sin cambiar el día ni la hora NO manda correo', m.length === 0, `salieron ${m.length}`);

    console.log('\n=== 5. LO QUE NO DEBE AVISAR ===');
    await vaciar();
    await api('POST', '/api/appointments', { barber_id: b.id, client_id: null, service_ids: '',
        date: '2027-05-13', time: '13:00', duration: 60, status: 'bloqueado', notes: 'Almuerzo' });
    await espera(700);
    m = await buzon();
    ver('bloquear una hora NO manda correo', m.length === 0, `salieron ${m.length}`);

    await vaciar();
    await api('POST', '/api/appointments', { barber_id: b.id, client_id: c.id, service_ids: String(srvs[0].id),
        date: '2027-05-14', time: '11:00', duration: 60, status: 'atendida', notes: '' });
    await espera(700);
    m = await buzon();
    ver('registrar un corte ya atendido NO manda correo', m.length === 0, `salieron ${m.length}`);

    console.log('\n=== 6. CLIENTE SIN CORREO ===');
    const c2 = await j(await api('POST', '/api/clients', { name: 'sin correo', phone: '987654321', email: '', notes: '' }));
    await vaciar();
    await api('POST', '/api/appointments', { barber_id: b.id, client_id: c2.id, service_ids: String(srvs[0].id),
        date: '2027-05-15', time: '12:00', duration: 60, status: 'confirmada', notes: '' });
    await espera(900);
    m = await buzon();
    ver('igual le avisa al barbero', m.length === 1 && m[0].to === 'kevin@barberia.cl', JSON.stringify(m.map(x => x.to)));

    console.log('\n=== 7. LA RESERVA POR LA WEB SIGUE IGUAL ===');
    // El cliente primero verifica su correo con el código (ese correo no se cuenta aquí)
    const tokPedro = await require('./verificar-correo')(BASE, 'pedro@gmail.com');
    await vaciar();
    const hor = { dias: [0,1,2,3,4,5,6], inicio: '10:00', ultima: '19:00', bloque: 60, fijos: [] };
    await api('PUT', `/api/barbers/${b.id}/horario`, { horario: hor });
    const web = await j(await fetch(`${BASE}/api/public/appointments`, { method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ barber_id: b.id, service_ids: String(srvs[0].id), date: '2027-05-20',
            time: '16:00', duration: 60, client_name: 'Pedro Soto', client_phone: '911112222',
            client_email: 'pedro@gmail.com', client_message: 'Quiero fade',
            email_token: tokPedro }) }));
    ver('la web acepta la reserva', web && web.success, JSON.stringify(web));
    await espera(900);
    m = await buzon();
    const wCliente = m.find(x => x.to === 'pedro@gmail.com');
    ver('al cliente le sigue llegando el de confirmar', wCliente && /Confirma tu hora/i.test(wCliente.subject), wCliente && wCliente.subject);
    ver('con su botón de confirmar', wCliente && /CONFIRMAR MI CITA/.test(wCliente.html));

    console.log('\n=== 8. CORREO PEGADO SUCIO, DESDE LA WEB ===');
    const tokAna = await require('./verificar-correo')(BASE, 'Ana Rojas <ANA@Gmail.com>\u00a0');
    await vaciar();
    await fetch(`${BASE}/api/public/appointments`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ barber_id: b.id, service_ids: String(srvs[0].id), date: '2027-05-21',
            time: '16:00', duration: 60, client_name: 'Ana Rojas', client_phone: '911113333',
            client_email: 'Ana Rojas <ANA@Gmail.com>\u00a0',
            email_token: tokAna }) });
    await espera(900);
    m = await buzon();
    ver('el servidor guarda y usa el correo limpio', m.some(x => x.to === 'ana@gmail.com'), JSON.stringify(m.map(x => x.to)));

    console.log('\n=== 9. CORREO DEL BARBERO PEGADO SUCIO ===');
    // Los caracteres invisibles van escritos con código, nunca pegados
    const unBarbero = async (id) => (await j(await api('GET', '/api/barbers'))).find(x => x.id === id);
    const g = await j(await api('POST', '/api/barbers', { name: 'Gabriel Prueba', specialty: '', schedule: '',
        contract_type: String(mods[0].id), username: 'gabrielmail', password: 'clave123',
        email: '\u200bGabriel.Prueba@iCloud.com\u00a0' }));
    let gb = await unBarbero(g.id);
    ver('al crearlo, el correo queda limpio', gb && gb.email === 'gabriel.prueba@icloud.com', gb && JSON.stringify(gb.email));

    await api('PUT', `/api/barbers/${g.id}`, { name: gb.name, specialty: gb.specialty, schedule: gb.schedule,
        contract_type: gb.contract_type, image: gb.image, allowed_services: gb.allowed_services,
        username: 'gabrielmail', email: 'mailto:Gabriel.Prueba@iCloud.com,', phone: gb.phone });
    gb = await unBarbero(g.id);
    ver('al editarlo, el correo queda limpio', gb && gb.email === 'gabriel.prueba@icloud.com', gb && JSON.stringify(gb.email));

    const sg = await j(await fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'gabrielmail', password: 'clave123' }) }));
    const perfil = await j(await fetch(`${BASE}/api/profile`, { method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sg.token}` },
        body: JSON.stringify({ email: 'Gabriel <Gabriel.Prueba@icloud.com>\u200b' }) }));
    gb = await unBarbero(g.id);
    ver('desde Mi perfil, el correo queda limpio', perfil && perfil.success && gb.email === 'gabriel.prueba@icloud.com',
        JSON.stringify(perfil) + ' ' + (gb && JSON.stringify(gb.email)));

    await vaciar();
    await api('POST', '/api/appointments', { barber_id: g.id, client_id: c.id, service_ids: String(srvs[0].id),
        date: '2027-05-22', time: '12:00', duration: 60, status: 'confirmada', notes: '' });
    await espera(900);
    m = await buzon();
    ver('el aviso le llega a la dirección limpia', m.some(x => x.to === 'gabriel.prueba@icloud.com'), JSON.stringify(m.map(x => x.to)));

    console.log('\n=== 10. SI EL SERVICIO DE CORREOS RECHAZA UNO ===');
    const r = await j(await api('POST', '/api/barbers', { name: 'Rechazado Prueba', specialty: '', schedule: '',
        contract_type: String(mods[0].id), username: 'rechazomail', password: 'clave123', email: 'rechazado@icloud.com' }));
    await vaciar();
    const citaR = await j(await api('POST', '/api/appointments', { barber_id: r.id, client_id: c.id,
        service_ids: String(srvs[0].id), date: '2027-05-23', time: '12:00', duration: 60, status: 'confirmada', notes: '' }));
    ver('la cita se crea igual', citaR && citaR.success, JSON.stringify(citaR));
    await espera(900);
    m = await buzon();
    ver('al cliente le llega igual', m.some(x => x.to === 'lucas@gmail.com'), JSON.stringify(m.map(x => x.to)));
    const reg = await j(await fetch(BUZON + '/registro'));
    ver('el registro dice que NO se pudo enviar', reg.some(l => /No se pudo enviar el correo a rechazado@icloud\.com/.test(l)), JSON.stringify(reg));
    ver('el registro NO dice que se envió', !reg.some(l => /Correo enviado a rechazado/.test(l)), JSON.stringify(reg));
    ver('el servidor sigue respondiendo', (await api('GET', '/api/barbers')).ok);

    console.log(`\n  ${mal === 0 ? 'TODO CORRECTO' : 'HAY FALLAS'}  (${ok} bien, ${mal} mal)`);
    process.exit(mal === 0 ? 0 : 1);
})();
