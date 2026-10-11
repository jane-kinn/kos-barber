// Tarjeta de fidelización (prueba piloto), contra el servidor DE VERDAD.
// Reglas acordadas: 5 cortes y el 6º con beneficio; el sello se suma solo cuando la
// cita queda "atendida"; el que invita gana un sello cuando su amigo nuevo hace su
// primer corte. Tarjeta de la barbería (QR general): premio del local, lo paga el local,
// y pasa sola a un barbero al cumplir 3 cortes con él. Tarjeta de un barbero (su QR):
// solo cuentan sus cortes, su premio, lo paga él.
const path = require('path');
const sqlite3 = require('sqlite3');
const BASE = 'http://127.0.0.1:4077';
const BUZON = 'http://127.0.0.1:5077';
const CARPETA_SRC = path.dirname(process.env.KOS_CONFIG);
let ok = 0, mal = 0;
const ver = (n, c, extra = '') => { if (c) { ok++; console.log('  OK    ' + n); } else { mal++; console.log('  FALLA ' + n + '  ' + extra); } };
const j = async (r) => { try { return await r.json(); } catch { return null; } };
const esperar = (ms) => new Promise(r => setTimeout(r, ms));

const fechaLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// Las fechas en hora de Chile, igual que el servidor
process.env.TZ = 'America/Santiago';
const dia = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return fechaLocal(d); };
const HOY = dia(0);

// Para las pruebas se "envejece" una tarjeta: así sus cortes de días pasados ya cuentan
const baseFid = () => new sqlite3.Database(path.join(CARPETA_SRC, 'fidelizacion.sqlite'));
const sql = (base, consulta, p = []) => new Promise((ok2, mal2) => base.all(consulta, p, (e, r) => e ? mal2(e) : ok2(r)));

(async () => {
    const login = async (u, p) => j(await fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: u, password: p }) }));
    const s = await login('superadmin', require(process.env.KOS_CONFIG).SUPERADMIN_PASSWORD);
    const llamar = (token) => async (m, r, c) => {
        const h = { 'Content-Type': 'application/json' };
        if (token) h.Authorization = `Bearer ${token}`;
        const res = await fetch(BASE + r, { method: m, headers: h, body: c ? JSON.stringify(c) : undefined });
        return { status: res.status, d: await j(res) };
    };
    const admin = llamar(s.token);
    const publico = llamar(null);
    const buzon = async () => j(await fetch(BUZON));
    const vaciarBuzon = () => fetch(BUZON, { method: 'DELETE' });

    // ---------- Preparación: local, servicios, barberos ----------
    const mods = (await admin('GET', '/api/modalities')).d;
    const porcentaje = mods.find(m => Number(m.shop_cut) > 0);
    await admin('POST', '/api/categories', { name: 'Cortes' });
    const cat = (await admin('GET', '/api/categories')).d[0];
    await admin('POST', '/api/services', { category_id: cat.id, name: 'Corte', duration: 60, price: 10000 });
    const corte = (await admin('GET', '/api/services')).d[0];
    const b1 = (await admin('POST', '/api/barbers', { name: 'Kevin', specialty: 'F', schedule: '', contract_type: String(porcentaje.id), username: 'kevin', password: 'clave123' })).d;
    const b2 = (await admin('POST', '/api/barbers', { name: 'Gabriel', specialty: 'F', schedule: '', contract_type: String(porcentaje.id), username: 'gabriel', password: 'clave123' })).d;
    const kevin = llamar((await login('kevin', 'clave123')).token);
    const gabriel = llamar((await login('gabriel', 'clave123')).token);

    let hora = 9;
    const cita = async (clientId, fecha, estado, barbero = b1.id, extra = {}) => {
        hora = hora >= 19 ? 9 : hora + 1;
        return (await admin('POST', '/api/appointments', { barber_id: barbero, client_id: clientId, service_ids: String(corte.id),
            date: fecha, time: `${String(hora).padStart(2, '0')}:00`, duration: 60, status: estado, notes: '', ...extra })).d;
    };
    const tarjetaDe = async (token) => (await publico('GET', '/api/public/fidelizacion/tarjeta/' + token)).d;

    console.log('\n=== 1. LAS PÁGINAS EXISTEN Y LA AGENDA SIGUE IGUAL ===');
    const pag = await fetch(BASE + '/tarjetakos');
    const html = await pag.text();
    ver('kosbarberstudio.cl/tarjetakos abre la página del cliente', pag.status === 200 && html.includes('Tu tarjeta K-OS'));
    ver('sin tarjeta no lleva el manifiesto de instalación', !html.includes('__MANIFIESTO__') && !html.includes('rel="manifest"'));
    const pan = await fetch(BASE + '/administracion/tarjetas');
    const panHtml = await pan.text();
    ver('el panel de las tarjetas abre dentro de la administración, ya sin "prueba piloto"',
        pan.status === 200 && panHtml.includes('Tarjetas de Fidelidad') && !/prueba piloto/i.test(panHtml));
    // Las direcciones de la prueba piloto llevan a las nuevas (el panel viejo ya no existe)
    const sinSeguir = (ruta) => fetch(BASE + ruta, { redirect: 'manual' });
    const r1 = await sinSeguir('/pruebapiloto?ref=CARLOS10');
    ver('/pruebapiloto lleva a /tarjetakos (con su código de invitación)', r1.status === 301 && r1.headers.get('location') === '/tarjetakos?ref=CARLOS10', r1.status + ' ' + r1.headers.get('location'));
    ver('el panel viejo /pruebapiloto/panel ya no existe', (await sinSeguir('/pruebapiloto/panel')).status === 404);
    ver('una dirección rara bajo /pruebapiloto no lleva a ningún lado', (await sinSeguir('/pruebapiloto/t/<script>')).status === 404);
    ver('la agenda sigue abriendo', (await fetch(BASE + '/agenda')).status === 200 && (await fetch(BASE + '/administracion')).status === 200);
    const prog = (await publico('GET', '/api/public/fidelizacion/programa')).d;
    ver('el programa parte en "5 cortes y el 6º gratis"', prog && prog.programa === 'Junta 5 cortes y el 6º va gratis', prog && prog.programa);

    console.log('\n=== 2. INSCRIPCIÓN ===');
    const malTel = await publico('POST', '/api/public/fidelizacion/inscribir', { nombre: 'Carlos', telefono: '12345' });
    ver('rechaza un celular inválido', malTel.status === 400, malTel.status);
    const sinNombre = await publico('POST', '/api/public/fidelizacion/inscribir', { nombre: '', telefono: '911112222' });
    ver('rechaza sin nombre', sinNombre.status === 400);
    const malCorreo = await publico('POST', '/api/public/fidelizacion/inscribir', { nombre: 'Carlos', telefono: '911112222', correo: 'carlos@' });
    ver('rechaza un correo mal escrito', malCorreo.status === 400);
    await vaciarBuzon();
    const ins = await publico('POST', '/api/public/fidelizacion/inscribir', { nombre: 'carlos muñoz', telefono: '9 1111 2222',
        correo: 'Carlos <carlos@correo.cl>', acepta_avisos: true });
    ver('inscribe a Carlos', ins.d && ins.d.success && ins.d.token, JSON.stringify(ins.d));
    const tokCarlos = ins.d.token;
    await esperar(300);
    let correos = await buzon();
    ver('le llega su tarjeta por correo', correos.length === 1 && correos[0].to === 'carlos@correo.cl' && correos[0].html.includes('/tarjetakos/t/' + tokCarlos),
        JSON.stringify(correos.map(c => c.to)));
    let tc = await tarjetaDe(tokCarlos);
    ver('el nombre queda con mayúsculas', tc.tarjeta.nombre === 'Carlos Muñoz', tc.tarjeta.nombre);
    ver('su código parte con su nombre', /^CARLOS\d{2}$/.test(tc.tarjeta.codigo), tc.tarjeta.codigo);
    ver('la tarjeta pública no muestra su teléfono ni el correo completo',
        !JSON.stringify(tc).includes('1111') && !JSON.stringify(tc).includes('carlos@correo.cl'), JSON.stringify(tc.tarjeta));
    const pagT = await (await fetch(BASE + '/tarjetakos/t/' + tokCarlos)).text();
    ver('su enlace trae el manifiesto para guardarla en inicio', pagT.includes(`/tarjetakos/manifiesto/${tokCarlos}.json`));
    const man = await j(await fetch(`${BASE}/tarjetakos/manifiesto/${tokCarlos}.json`));
    ver('al abrirla desde inicio abre SU tarjeta', man && man.start_url === '/tarjetakos/t/' + tokCarlos, man && man.start_url);
    const vieja = await fetch(`${BASE}/pruebapiloto/t/${tokCarlos}`, { redirect: 'manual' });
    ver('el enlace viejo de su tarjeta (guardado en el celular) lleva a la nueva', vieja.status === 301 && vieja.headers.get('location') === '/tarjetakos/t/' + tokCarlos);
    const manViejo = await fetch(`${BASE}/pruebapiloto/manifiesto/${tokCarlos}.json`, { redirect: 'manual' });
    ver('y el de la app guardada en inicio también', manViejo.status === 301 && manViejo.headers.get('location') === `/tarjetakos/manifiesto/${tokCarlos}.json`);

    await vaciarBuzon();
    const dup = await publico('POST', '/api/public/fidelizacion/inscribir', { nombre: 'Otro', telefono: '+56 9 1111 2222' });
    ver('el mismo teléfono escrito distinto no saca otra tarjeta', dup.status === 409 && dup.d.existe, dup.status);
    ver('y NO entrega la tarjeta del otro', !dup.d.token);
    await esperar(300);
    correos = await buzon();
    ver('se la reenvía a su correo, no a quien la pidió', correos.length === 1 && correos[0].to === 'carlos@correo.cl');
    ver('tarjeta inexistente responde 404', (await publico('GET', '/api/public/fidelizacion/tarjeta/' + 'x'.repeat(24))).status === 404);

    console.log('\n=== 3. LOS SELLOS SE SUMAN SOLOS CON LAS CITAS ATENDIDAS ===');
    // Carlos ya era cliente: tenía un corte de hace 40 días (antes de inscribirse)
    const cliCarlos = (await admin('POST', '/api/clients', { name: 'Carlos Muñoz', phone: '911112222', email: '' })).d;
    await cita(cliCarlos.id, dia(-40), 'atendida');
    // Se envejece la tarjeta: inscrita hace 20 días, para poder usar cortes pasados
    const f = baseFid();
    await sql(f, `UPDATE fid_tarjetas SET creada = ? WHERE token = ?`, [dia(-20), tokCarlos]);
    tc = await tarjetaDe(tokCarlos);
    ver('el corte de ANTES de inscribirse no cuenta', tc.tarjeta.sellos === 0 && tc.tarjeta.faltan === 5, JSON.stringify(tc.tarjeta));

    await cita(cliCarlos.id, dia(-15), 'atendida');
    tc = await tarjetaDe(tokCarlos);
    ver('un corte atendido suma 1 sello', tc.tarjeta.sellos === 1, tc.tarjeta.sellos);
    ver('con el QR general la tarjeta es de la barbería', tc.tarjeta.tipo === 'local' && tc.tarjeta.automatica && !tc.tarjeta.barbero, JSON.stringify(tc.tarjeta));
    await cita(cliCarlos.id, dia(-15), 'atendida');
    tc = await tarjetaDe(tokCarlos);
    ver('dos cortes el mismo día suman solo 1', tc.tarjeta.sellos === 1, tc.tarjeta.sellos);
    await cita(cliCarlos.id, dia(-14), 'confirmada');
    await cita(cliCarlos.id, dia(-13), 'cancelada');
    await cita(cliCarlos.id, dia(-12), 'atendida', b1.id, { service_ids: '', total_cobrado: 3000 });
    tc = await tarjetaDe(tokCarlos);
    ver('confirmadas, canceladas y montos extra no suman', tc.tarjeta.sellos === 1, tc.tarjeta.sellos);
    const porBarbero = (await kevin('POST', '/api/appointments', { client_id: cliCarlos.id, service_ids: String(corte.id),
        date: dia(-11), time: '12:00', duration: 60, status: 'atendida' })).d;
    tc = await tarjetaDe(tokCarlos);
    ver('un barbero no puede regalarse sellos (su "atendida" queda confirmada)', tc.tarjeta.sellos === 1 && porBarbero.success, tc.tarjeta.sellos);

    // Otro cliente de la agenda con el MISMO teléfono (ej: se registró dos veces)
    const cliCarlos2 = (await admin('POST', '/api/clients', { name: 'Charly', phone: '+56911112222', email: '' })).d;
    await cita(cliCarlos2.id, dia(-10), 'atendida');
    await cita(cliCarlos.id, dia(-9), 'atendida');
    await cita(cliCarlos.id, dia(-8), 'atendida');
    tc = await tarjetaDe(tokCarlos);
    ver('se reconoce por teléfono aunque esté dos veces en la agenda: 4 sellos', tc.tarjeta.sellos === 4 && tc.tarjeta.faltan === 1, JSON.stringify(tc.tarjeta));
    ver('al cumplir 3 cortes con Kevin, su tarjeta pasó sola a ser de Kevin (sin perder sellos)', tc.tarjeta.tipo === 'barbero' && tc.tarjeta.barbero === 'Kevin',
        JSON.stringify(tc.tarjeta));
    const quinta = await cita(cliCarlos.id, HOY, 'atendida');
    tc = await tarjetaDe(tokCarlos);
    ver('con el 5º corte completa la tarjeta', tc.tarjeta.disponibles === 1 && tc.tarjeta.faltan === 0, JSON.stringify(tc.tarjeta));

    console.log('\n=== 4. USAR EL BENEFICIO (TARJETA DE KEVIN: LO PAGA KEVIN) ===');
    const busca = (await kevin('GET', '/api/fidelizacion/buscar?q=1111')).d;
    ver('el barbero lo encuentra por teléfono', busca.success && busca.tarjetas.length === 1);
    ver('al barbero no se le muestra el teléfono completo', busca.tarjetas[0].telefono.includes('•'), busca.tarjetas[0].telefono);
    const idCarlos = busca.tarjetas[0].id;
    const mal5 = await admin('POST', '/api/fidelizacion/canjear', { tarjeta_id: idCarlos, cita_id: quinta.id });
    ver('NO se puede usar en el mismo corte que completa la tarjeta', mal5.status === 400, JSON.stringify(mal5.d));
    const sexta = await cita(cliCarlos.id, HOY, 'pendiente');
    const ficha = (await kevin('GET', '/api/fidelizacion/tarjetas/' + idCarlos)).d;
    ver('la ficha ofrece la cita de hoy para aplicarlo', ficha.citas_para_beneficio.some(c => c.id === sexta.id), JSON.stringify(ficha.citas_para_beneficio));
    const fichaAdmin = (await admin('GET', '/api/fidelizacion/tarjetas/' + idCarlos)).d;
    ver('y NO ofrece el corte que completó la tarjeta', !fichaAdmin.citas_para_beneficio.some(c => c.id === quinta.id) && fichaAdmin.citas_para_beneficio.some(c => c.id === sexta.id),
        JSON.stringify(fichaAdmin.citas_para_beneficio.map(c => c.id)));
    const deOtro = await gabriel('POST', '/api/fidelizacion/canjear', { tarjeta_id: idCarlos, cita_id: sexta.id });
    ver('otro barbero no puede aplicarlo en una cita que no es suya', deOtro.status === 403, deOtro.status);
    const canje = await kevin('POST', '/api/fidelizacion/canjear', { tarjeta_id: idCarlos, cita_id: sexta.id });
    ver('Kevin aplica el beneficio en su cita', canje.d && canje.d.success, JSON.stringify(canje.d));
    ver('corte gratis: el cliente paga $0 y el descuento es $10.000', canje.d.cobrar === 0 && canje.d.monto === 10000, JSON.stringify(canje.d));
    ver('como la tarjeta es de Kevin, lo paga Kevin', canje.d.paga === 'barbero' && canje.d.pagador === 'Kevin', JSON.stringify(canje.d));
    const otraVez = await kevin('POST', '/api/fidelizacion/canjear', { tarjeta_id: idCarlos, cita_id: sexta.id });
    ver('no se puede aplicar dos veces en la misma cita', otraVez.status === 409, otraVez.status);
    tc = await tarjetaDe(tokCarlos);
    ver('la tarjeta vuelve a 0 sellos', tc.tarjeta.sellos === 0 && tc.tarjeta.disponibles === 0 && tc.tarjeta.canjes === 1, JSON.stringify(tc.tarjeta));
    await admin('PATCH', `/api/appointments/${sexta.id}/status`, { status: 'atendida', payment_method: 'efectivo' });
    tc = await tarjetaDe(tokCarlos);
    ver('el corte del beneficio, ya atendido, NO suma sello', tc.tarjeta.sellos === 0, tc.tarjeta.sellos);
    const septima = await cita(cliCarlos.id, dia(1), 'atendida');
    tc = await tarjetaDe(tokCarlos);
    ver('el corte siguiente sí vuelve a sumar', tc.tarjeta.sellos === 1, tc.tarjeta.sellos);

    const repK = (await kevin('GET', '/api/fidelizacion/canjes')).d;
    ver('Kevin ve su beneficio entregado: $10.000', repK.por_barbero.length === 1 && repK.por_barbero[0].monto === 10000, JSON.stringify(repK.por_barbero));
    const repG = (await gabriel('GET', '/api/fidelizacion/canjes')).d;
    ver('Gabriel no ve los de Kevin', repG.canjes.length === 0);
    const repA = (await admin('GET', '/api/fidelizacion/canjes')).d;
    ver('el admin ve el total por barbero', repA.por_barbero[0].barbero === 'Kevin' && repA.por_barbero[0].monto === 10000);
    const caja = (await admin('GET', `/api/dashboard/today?date=${HOY}`)).d;
    ver('la caja de la agenda no se modificó (sigue sumando los cortes atendidos)', caja.total_sales === 20000, String(caja.total_sales));

    console.log('\n=== 5. AJUSTES (SOLO ADMIN) ===');
    const cfgBarbero = await kevin('PUT', '/api/fidelizacion/config', { meta: 1 });
    ver('un barbero no puede cambiar las reglas', cfgBarbero.status === 403);
    const cfg = await admin('PUT', '/api/fidelizacion/config', { tipo: 'descuento', porcentaje: 30 });
    ver('el admin cambia a 30% de descuento', cfg.d.success && cfg.d.programa === 'Junta 5 cortes y el 6º va con 30% de descuento', cfg.d.programa);
    const resBarbero = await kevin('GET', '/api/fidelizacion/resumen');
    ver('un barbero no ve el resumen del local', resBarbero.status === 403);

    console.log('\n=== 6. REFERIDOS: GANA EL QUE INVITA ===');
    const codigo = tc.tarjeta.codigo;
    const ana = await publico('POST', '/api/public/fidelizacion/inscribir', { nombre: 'Ana', telefono: '922223333', ref: codigo });
    ver('Ana se inscribe con el código de Carlos', ana.d.success && ana.d.referido, JSON.stringify(ana.d));
    tc = await tarjetaDe(tokCarlos);
    ver('Carlos todavía no gana: Ana no ha venido', tc.tarjeta.sellos === 1 && tc.tarjeta.referidos.invitados === 1 && tc.tarjeta.referidos.efectivos === 0, JSON.stringify(tc.tarjeta.referidos));
    const cliAna = (await admin('POST', '/api/clients', { name: 'Ana', phone: '922223333', email: '' })).d;
    await cita(cliAna.id, HOY, 'atendida');
    tc = await tarjetaDe(tokCarlos);
    ver('cuando Ana hace su primer corte, Carlos gana 1 sello', tc.tarjeta.sellos === 2 && tc.tarjeta.referidos.efectivos === 1, JSON.stringify(tc.tarjeta));
    const ta = await tarjetaDe(ana.d.token);
    ver('Ana tiene su propio sello', ta.tarjeta.sellos === 1, ta.tarjeta.sellos);

    // Pedro ya era cliente antes: no cuenta como amigo nuevo
    const cliPedro = (await admin('POST', '/api/clients', { name: 'Pedro', phone: '933334444', email: '' })).d;
    await cita(cliPedro.id, dia(-30), 'atendida');
    const pedro = await publico('POST', '/api/public/fidelizacion/inscribir', { nombre: 'Pedro', telefono: '933334444', ref: codigo });
    await cita(cliPedro.id, HOY, 'atendida');
    tc = await tarjetaDe(tokCarlos);
    ver('un cliente que ya venía NO cuenta como referido', pedro.d.success && tc.tarjeta.sellos === 2 && tc.tarjeta.referidos.invitados === 2 && tc.tarjeta.referidos.efectivos === 1,
        JSON.stringify(tc.tarjeta.referidos));
    const raro = await publico('POST', '/api/public/fidelizacion/inscribir', { nombre: 'Luis', telefono: '944445555', ref: 'NOEXISTE99' });
    ver('un código inexistente no rompe la inscripción', raro.d.success && !raro.d.referido);

    console.log('\n=== 7. DESHACER UN BENEFICIO (SOLO ADMIN) ===');
    const idCanje = repA.canjes[0].id;
    ver('un barbero no puede deshacerlo', (await kevin('DELETE', '/api/fidelizacion/canjes/' + idCanje)).status === 403);
    const desh = await admin('DELETE', '/api/fidelizacion/canjes/' + idCanje);
    tc = await tarjetaDe(tokCarlos);
    // 6 días con corte (el del beneficio cae el mismo día que el 5º) + 1 referido = 7: un beneficio y 2 sellos
    ver('al deshacerlo, Carlos recupera su beneficio', desh.d.success && tc.tarjeta.disponibles === 1 && tc.tarjeta.sellos === 2, JSON.stringify(tc.tarjeta));

    console.log('\n=== 8. RESUMEN DEL LOCAL ===');
    const res = (await admin('GET', '/api/fidelizacion/resumen')).d;
    ver('cuenta 4 inscritos', res.numeros.inscritos === 4, res.numeros.inscritos);
    ver('cuenta los referidos (2 invitados, 1 vino)', res.numeros.referidos_invitados === 2 && res.numeros.referidos_efectivos === 1, JSON.stringify(res.numeros));
    ver('trae el enlace para el afiche del mesón', /\/tarjetakos$/.test(res.enlace_inscripcion), res.enlace_inscripcion);

    console.log('\n=== 9. RECORDATORIOS POR CORREO ===');
    const prev = (await admin('POST', '/api/fidelizacion/avisos', {})).d;
    ver('Carlos (aceptó avisos y tiene beneficio) está en la lista', prev.pendientes.length === 1 && prev.pendientes[0].tipo === 'beneficio', JSON.stringify(prev.pendientes));
    ver('Ana no, porque no dejó correo', !prev.pendientes.some(p => p.nombre === 'Ana'));
    await vaciarBuzon();
    const env1 = (await admin('POST', '/api/fidelizacion/avisos', { enviar: true })).d;
    await esperar(200);
    correos = await buzon();
    ver('se envía el aviso', env1.enviados === 1 && correos.length === 1 && /6º va con 30% de descuento|30% de descuento/.test(correos[0].subject), JSON.stringify(correos.map(c => c.subject)));
    ver('el correo trae para dejar de recibir avisos', correos[0].html.includes('?avisos=no'));
    const env2 = (await admin('POST', '/api/fidelizacion/avisos', { enviar: true })).d;
    ver('el mismo aviso no se manda dos veces', env2.enviados === 0, JSON.stringify(env2));
    await publico('POST', `/api/public/fidelizacion/tarjeta/${tokCarlos}/avisos`, { acepta: false });
    tc = await tarjetaDe(tokCarlos);
    ver('el cliente puede apagar los avisos desde su tarjeta', tc.tarjeta.acepta_avisos === false);

    console.log('\n=== 10. CADA BARBERO ELIGE SU PREMIO ===');
    const premioK = await kevin('PUT', `/api/fidelizacion/premios/${b1.id}`, { tipo: 'producto', texto: 'Cera para el pelo', valor: '8.000' });
    ver('Kevin pone de premio una cera de $8.000', premioK.d && premioK.d.success && premioK.d.premio === 'Cera para el pelo', JSON.stringify(premioK.d));
    ver('Kevin no puede cambiar el premio de Gabriel', (await kevin('PUT', `/api/fidelizacion/premios/${b2.id}`, { tipo: 'gratis' })).status === 403);
    const sinValor = await gabriel('PUT', `/api/fidelizacion/premios/${b2.id}`, { tipo: 'producto', texto: 'Gorro' });
    ver('un producto sin valor no se acepta (hay que saber cuánto paga)', sinValor.status === 400);
    const premioG = await admin('PUT', `/api/fidelizacion/premios/${b2.id}`, { tipo: 'descuento', porcentaje: 20 });
    ver('el admin puede poner el premio de Gabriel', premioG.d && premioG.d.success);
    const lista = (await kevin('GET', '/api/fidelizacion/premios')).d;
    ver('la lista muestra el premio de cada uno', lista.premios.some(p => p.barbero === 'Kevin' && p.descripcion === 'Cera para el pelo')
        && lista.premios.some(p => p.barbero === 'Gabriel' && p.descripcion === '20% de descuento en el corte'), JSON.stringify(lista.premios));
    tc = await tarjetaDe(tokCarlos);
    ver('la tarjeta de Carlos (que es de Kevin) muestra el premio de Kevin', tc.tarjeta.programa === 'Junta 5 cortes con Kevin y con el 6º te llevas: Cera para el pelo'
        && tc.tarjeta.premio === 'Cera para el pelo', tc.tarjeta.programa);

    // Carlos tiene su beneficio listo: lo usa con Kevin, que regala la cera
    const conKevin = await cita(cliCarlos.id, HOY, 'confirmada');
    const fichaK = (await kevin('GET', '/api/fidelizacion/tarjetas/' + idCarlos)).d;
    const ofrecida = fichaK.citas_para_beneficio.find(c => c.id === conKevin.id);
    ver('la ficha muestra que en esa cita va la cera', ofrecida && ofrecida.premio === 'Cera para el pelo' && ofrecida.monto === 8000 && ofrecida.cobrar === 10000,
        JSON.stringify(ofrecida));
    const canjeK = (await kevin('POST', '/api/fidelizacion/canjear', { tarjeta_id: idCarlos, cita_id: conKevin.id })).d;
    ver('con producto: el cliente paga su corte completo y Kevin paga la cera ($8.000)', canjeK.success && canjeK.cobrar === 10000 && canjeK.monto === 8000, JSON.stringify(canjeK));
    const repK2 = (await kevin('GET', '/api/fidelizacion/canjes')).d;
    ver('queda a nombre de Kevin con el detalle del premio', repK2.por_barbero[0].monto === 8000 && repK2.canjes[0].premio === 'Cera para el pelo', JSON.stringify(repK2));

    console.log('\n=== 11. TARJETA DE LA BARBERÍA, QR DE CADA BARBERO Y PASO A UN BARBERO ===');
    const b3 = (await admin('POST', '/api/barbers', { name: 'Leo', specialty: 'F', schedule: '', contract_type: String(porcentaje.id), username: 'leo', password: 'clave123' })).d;
    const leo = llamar((await login('leo', 'clave123')).token);
    const inscribir = async (datos, diasAtras) => {
        const r = (await publico('POST', '/api/public/fidelizacion/inscribir', datos)).d;
        if (diasAtras) await sql(f, `UPDATE fid_tarjetas SET creada = ? WHERE token = ?`, [dia(-diasAtras), r.token]);
        return r;
    };
    const idDe = async (q) => (await admin('GET', '/api/fidelizacion/buscar?q=' + encodeURIComponent(q))).d.tarjetas[0].id;

    // a) De la barbería: cortes repartidos, ninguno llega a 3 con el mismo barbero
    const sofia = await inscribir({ nombre: 'Sofía', telefono: '966667777' }, 30);
    const cliSofia = (await admin('POST', '/api/clients', { name: 'Sofía', phone: '966667777', email: '' })).d;
    await cita(cliSofia.id, dia(-25), 'atendida', b1.id);
    await cita(cliSofia.id, dia(-20), 'atendida', b2.id);
    await cita(cliSofia.id, dia(-15), 'atendida', b3.id);
    await cita(cliSofia.id, dia(-10), 'atendida', b1.id);
    await cita(cliSofia.id, dia(-5), 'atendida', b2.id);
    let ts = await tarjetaDe(sofia.token);
    ver('con 5 cortes repartidos entre 3 barberos sigue siendo de la barbería y completa', ts.tarjeta.tipo === 'local' && ts.tarjeta.disponibles === 1, JSON.stringify(ts.tarjeta));
    ver('su premio es el del local (30% de descuento)', ts.tarjeta.premio === '30% de descuento en el corte', ts.tarjeta.premio);
    const idSofia = await idDe('sof');
    const fichaS = (await admin('GET', '/api/fidelizacion/tarjetas/' + idSofia)).d;
    ver('la ficha muestra que lleva 2 cortes con un mismo barbero (le falta 1 para pasar)', fichaS.tarjeta.camino && fichaS.tarjeta.camino.cortes === 2, JSON.stringify(fichaS.tarjeta.camino));
    ver('y el admin recibe la lista de barberos para cambiar el tipo', Array.isArray(fichaS.barberos) && fichaS.barberos.length === 3);
    ver('al barbero no se le manda esa lista', (await kevin('GET', '/api/fidelizacion/tarjetas/' + idSofia)).d.barberos === undefined);
    const conLeo = await cita(cliSofia.id, HOY, 'confirmada', b3.id);
    ver('Gabriel no puede aplicarlo en una cita de Leo', (await gabriel('POST', '/api/fidelizacion/canjear', { tarjeta_id: idSofia, cita_id: conLeo.id })).status === 403);
    const okL = (await leo('POST', '/api/fidelizacion/canjear', { tarjeta_id: idSofia, cita_id: conLeo.id })).d;
    ver('Leo lo aplica: 30% de descuento ($3.000) y lo paga el local', okL.success && okL.paga === 'local' && okL.monto === 3000 && okL.cobrar === 7000, JSON.stringify(okL));
    const repL = (await leo('GET', '/api/fidelizacion/canjes')).d;
    ver('en "Premios entregados" de Leo aparece a cargo del local, no de él', repL.canjes.length === 1 && repL.canjes[0].paga === 'local'
        && repL.por_barbero.length === 1 && repL.por_barbero[0].barbero === 'El local' && repL.por_barbero[0].monto === 3000, JSON.stringify(repL.por_barbero));
    const repA2 = (await admin('GET', '/api/fidelizacion/canjes')).d;
    const fila = (n) => repA2.por_barbero.find(x => x.barbero === n);
    ver('el admin ve por separado lo que paga Kevin ($8.000) y lo que paga el local ($3.000)', fila('Kevin') && fila('Kevin').monto === 8000
        && fila('El local') && fila('El local').monto === 3000, JSON.stringify(repA2.por_barbero));

    // b) Pasa sola a un barbero al cumplir 3 cortes con él, sin perder sellos
    const tomas = await inscribir({ nombre: 'Tomás', telefono: '977778888' }, 30);
    const cliTomas = (await admin('POST', '/api/clients', { name: 'Tomás', phone: '977778888', email: '' })).d;
    await cita(cliTomas.id, dia(-20), 'atendida', b1.id);
    await cita(cliTomas.id, dia(-15), 'atendida', b2.id);
    await cita(cliTomas.id, dia(-10), 'atendida', b1.id);
    let tt = await tarjetaDe(tomas.token);
    ver('con 2 cortes con Kevin sigue siendo de la barbería', tt.tarjeta.tipo === 'local' && tt.tarjeta.sellos === 3, JSON.stringify(tt.tarjeta));
    await cita(cliTomas.id, dia(-5), 'atendida', b1.id);
    tt = await tarjetaDe(tomas.token);
    ver('al 3er corte con Kevin pasa a ser de Kevin y conserva sus 4 sellos (incluido el de Gabriel)', tt.tarjeta.tipo === 'barbero' && tt.tarjeta.barbero === 'Kevin'
        && tt.tarjeta.sellos === 4 && tt.tarjeta.premio === 'Cera para el pelo', JSON.stringify(tt.tarjeta));
    await cita(cliTomas.id, dia(-2), 'atendida', b2.id);
    tt = await tarjetaDe(tomas.token);
    ver('desde ahí, un corte con Gabriel ya no suma', tt.tarjeta.sellos === 4, tt.tarjeta.sellos);
    await cita(cliTomas.id, dia(-1), 'atendida', b1.id);
    const idTomas = await idDe('tom');
    const conG = await cita(cliTomas.id, HOY, 'confirmada', b2.id);
    const malG = await gabriel('POST', '/api/fidelizacion/canjear', { tarjeta_id: idTomas, cita_id: conG.id });
    ver('completa con Kevin y NO lo puede usar con Gabriel', malG.status === 400 && /Kevin/.test(malG.d.error), JSON.stringify(malG.d));
    ver('la ficha no ofrece la cita con Gabriel', !(await admin('GET', '/api/fidelizacion/tarjetas/' + idTomas)).d.citas_para_beneficio.some(c => c.id === conG.id));
    const conK = await cita(cliTomas.id, HOY, 'confirmada', b1.id);
    const okK = (await kevin('POST', '/api/fidelizacion/canjear', { tarjeta_id: idTomas, cita_id: conK.id })).d;
    ver('con Kevin sí: la cera, y la paga Kevin', okK.success && okK.premio === 'Cera para el pelo' && okK.paga === 'barbero' && okK.monto === 8000, JSON.stringify(okK));

    // c) QR personal de un barbero: kosbarberstudio.cl/tarjetakos/gabriel
    const listaQr = (await gabriel('GET', '/api/fidelizacion/premios')).d.premios;
    const qrG = listaQr.find(p => p.barbero === 'Gabriel');
    ver('el QR de cada barbero lleva su nombre (/tarjetakos/gabriel)', qrG && /\/tarjetakos\/gabriel$/.test(qrG.enlace), qrG && qrG.enlace);
    ver('esa página abre la inscripción', (await fetch(BASE + '/tarjetakos/gabriel')).status === 200);
    const progPorNombre = (await publico('GET', '/api/public/fidelizacion/programa?barbero=gabriel')).d;
    ver('y muestra la tarjeta con Gabriel', progPorNombre.barbero === 'Gabriel', JSON.stringify(progPorNombre));
    const otroKevin = (await admin('POST', '/api/barbers', { name: 'Kevin Rojas', specialty: 'F', schedule: '', contract_type: String(porcentaje.id), username: 'kevinr', password: 'clave123' })).d;
    const listaQr2 = (await admin('GET', '/api/fidelizacion/premios')).d.premios;
    ver('si llega otro Kevin, el QR del primero no cambia y el nuevo usa su nombre completo',
        listaQr2.find(p => p.barber_id === b1.id).slug === 'kevin' && listaQr2.find(p => p.barber_id === otroKevin.id).slug === 'kevin-rojas',
        JSON.stringify(listaQr2.map(p => p.slug)));
    await admin('DELETE', `/api/barbers/${otroKevin.id}`);
    const progG = (await publico('GET', `/api/public/fidelizacion/programa?barbero=${b2.id}`)).d;
    ver('el QR de Gabriel muestra su tarjeta y su premio', progG.barbero === 'Gabriel' && progG.programa === 'Junta 5 cortes con Gabriel y el 6º va con 20% de descuento', JSON.stringify(progG));
    const vale = await inscribir({ nombre: 'Valentina', telefono: '921213434', barbero: 'gabriel' }, 10);
    ver('se inscribe con el QR de Gabriel', vale.success && vale.con_barbero, JSON.stringify(vale));
    const cliVale = (await admin('POST', '/api/clients', { name: 'Valentina', phone: '921213434', email: '' })).d;
    await cita(cliVale.id, dia(-8), 'atendida', b1.id);
    await cita(cliVale.id, dia(-6), 'atendida', b2.id);
    let tv = await tarjetaDe(vale.token);
    ver('su tarjeta es con Gabriel desde el principio y solo suman sus cortes', tv.tarjeta.tipo === 'barbero' && tv.tarjeta.barbero === 'Gabriel'
        && tv.tarjeta.sellos === 1 && tv.tarjeta.premio === '20% de descuento en el corte', JSON.stringify(tv.tarjeta));
    const uriel = await inscribir({ nombre: 'Uriel', telefono: '923234545', barbero: b2.id, ref: tv.tarjeta.codigo }, 3);
    ver('un invitado parte con tarjeta de la barbería, aunque venga con el QR de un barbero', uriel.success && uriel.referido && !uriel.con_barbero
        && (await tarjetaDe(uriel.token)).tarjeta.tipo === 'local');
    const ivan = await inscribir({ nombre: 'Iván', telefono: '924245656', barbero: 99999 });
    ver('un QR con un barbero que no existe da tarjeta de la barbería', ivan.success && (await tarjetaDe(ivan.token)).tarjeta.tipo === 'local');
    const cliUriel = (await admin('POST', '/api/clients', { name: 'Uriel', phone: '923234545', email: '' })).d;
    await cita(cliUriel.id, dia(-1), 'atendida', b1.id);
    tv = await tarjetaDe(vale.token);
    ver('si el amigo se corta con otro barbero, el sello no va a la tarjeta de Gabriel', tv.tarjeta.sellos === 1 && tv.tarjeta.referidos.invitados === 1
        && tv.tarjeta.referidos.efectivos === 0, JSON.stringify(tv.tarjeta));

    // d) Solo el admin cambia el tipo; el cambio vale desde hoy
    const idVale = await idDe('valen');
    ver('un barbero no puede cambiar el tipo de una tarjeta', (await gabriel('PUT', `/api/fidelizacion/tarjetas/${idVale}/tipo`, { tipo: 'local' })).status === 403);
    const aLocal = (await admin('PUT', `/api/fidelizacion/tarjetas/${idVale}/tipo`, { tipo: 'local' })).d;
    ver('el admin la deja "de la barbería, fija" y los sellos de antes se mantienen', aLocal.success && aLocal.tarjeta.tipo === 'local'
        && !aLocal.tarjeta.automatica && aLocal.tarjeta.sellos === 1 && aLocal.tarjeta.paga === 'local', JSON.stringify(aLocal.tarjeta));
    for (const d of [1, 2, 3]) await cita(cliVale.id, dia(d), 'atendida', b1.id);
    tv = await tarjetaDe(vale.token);
    ver('fija: aunque sume 3 cortes con Kevin, no pasa a Kevin', tv.tarjeta.tipo === 'local' && tv.tarjeta.sellos === 4, JSON.stringify(tv.tarjeta));
    ver('no acepta un barbero que no existe', (await admin('PUT', `/api/fidelizacion/tarjetas/${idVale}/tipo`, { tipo: 'barbero', barber_id: 99999 })).status === 400);
    const aKevin = (await admin('PUT', `/api/fidelizacion/tarjetas/${idVale}/tipo`, { tipo: 'barbero', barber_id: b1.id })).d;
    ver('el admin la asigna a Kevin: su premio y lo paga él', aKevin.success && aKevin.tarjeta.barbero === 'Kevin' && aKevin.tarjeta.premio === 'Cera para el pelo'
        && aKevin.tarjeta.paga === 'barbero' && aKevin.tarjeta.origen === 'admin' && aKevin.tarjeta.sellos === 4, JSON.stringify(aKevin.tarjeta));

    console.log('\n=== 12. RECORDATORIO QUE APRENDE CADA CUÁNTO VIENE ===');
    const inscribirCon = async (nombre, tel) => {
        const r = (await publico('POST', '/api/public/fidelizacion/inscribir', { nombre, telefono: tel, correo: `${nombre.toLowerCase()}@correo.cl`, acepta_avisos: true })).d;
        await sql(f, `UPDATE fid_tarjetas SET creada = ? WHERE token = ?`, [dia(-60), r.token]);
        return (await admin('POST', '/api/clients', { name: nombre, phone: tel, email: '' })).d;
    };
    const marta = await inscribirCon('Marta', '988889999');      // cada 14 días, hace 17: le toca
    for (const d of [-45, -31, -17]) await cita(marta.id, dia(d), 'atendida');
    const pablo = await inscribirCon('Pablo', '999990000');      // cada 14 días, hace 12: todavía no
    for (const d of [-40, -26, -12]) await cita(pablo.id, dia(d), 'atendida');
    const rita = await inscribirCon('Rita', '912121212');        // un solo corte hace 35 días: usa los 30 fijos
    await cita(rita.id, dia(-35), 'atendida');
    const nico = await inscribirCon('Nico', '913131313');        // le toca, pero ya tiene hora tomada
    for (const d of [-45, -31, -17]) await cita(nico.id, dia(d), 'atendida');
    await cita(nico.id, dia(2), 'confirmada');
    const prev2 = (await admin('POST', '/api/fidelizacion/avisos', {})).d.pendientes;
    const de = (n) => prev2.find(p => p.nombre === n);
    ver('Marta (viene cada 14 días y lleva 17) recibe el recordatorio', de('Marta') && de('Marta').tipo === 'vuelve', JSON.stringify(prev2));
    ver('Pablo (lleva 12 de sus 14) todavía no', !de('Pablo'));
    ver('Rita (sin historial) usa los 30 días fijos', de('Rita') && de('Rita').tipo === 'vuelve');
    ver('Nico no, porque ya tiene hora tomada', !de('Nico'));
    const idMarta = (await admin('GET', '/api/fidelizacion/buscar?q=marta')).d.tarjetas[0];
    ver('la ficha muestra cada cuánto viene', idMarta.frecuencia === 14, String(idMarta.frecuencia));
    await vaciarBuzon();
    await admin('POST', '/api/fidelizacion/avisos', { enviar: true });
    await esperar(200);
    const aMarta = (await buzon()).find(c => c.to === 'marta@correo.cl');
    ver('el correo es juguetón y sabe su frecuencia', aMarta && /y ese pelo/.test(aMarta.subject) && aMarta.html.includes('Sueles venir cada 14 días y ya van 17')
        && aMarta.html.includes('RESERVAR MI HORA'), aMarta && aMarta.subject);

    console.log('\n=== 13. FALTAS Y LISTA NEGRA ===');
    const falta = async (clientId, fecha, barbero = b1.id) => {
        const c = await cita(clientId, fecha, 'confirmada', barbero);
        await admin('PATCH', `/api/appointments/${c.id}/status`, { status: 'no asistio' });
    };
    // Bruno: un corte, falta (pierde el sello), falta sin sellos (solo el strike), y vuelve a sumar
    const bruno = (await publico('POST', '/api/public/fidelizacion/inscribir', { nombre: 'Bruno', telefono: '961616161' })).d;
    await sql(f, `UPDATE fid_tarjetas SET creada = ? WHERE token = ?`, [dia(-30), bruno.token]);
    const cliBruno = (await admin('POST', '/api/clients', { name: 'Bruno', phone: '961616161', email: '' })).d;
    await cita(cliBruno.id, dia(-20), 'atendida');
    await falta(cliBruno.id, dia(-18));
    let tb = (await tarjetaDe(bruno.token)).tarjeta;
    ver('faltar a una cita descuenta 1 sello', tb.sellos === 0 && tb.faltas === 1 && tb.faltas_descontadas === 1, JSON.stringify(tb));
    await falta(cliBruno.id, dia(-16));
    tb = (await tarjetaDe(bruno.token)).tarjeta;
    ver('sin sellos, la falta no deja la tarjeta en negativo (solo cuenta el strike)', tb.sellos === 0 && tb.faltas === 2 && tb.faltas_descontadas === 1, JSON.stringify(tb));
    await cita(cliBruno.id, dia(-14), 'atendida');
    tb = (await tarjetaDe(bruno.token)).tarjeta;
    ver('el corte siguiente vuelve a sumar desde 1 (la falta antigua no se cobra después)', tb.sellos === 1, JSON.stringify(tb));
    const strikesBruno = (await admin('GET', '/api/clients')).d.find(c => c.id === cliBruno.id).no_show_count;
    ver('y en la agenda lleva sus 2 strikes', strikesBruno === 2, String(strikesBruno));

    // Diego: completa la tarjeta y falta: pierde el premio listo
    const diego = (await publico('POST', '/api/public/fidelizacion/inscribir', { nombre: 'Diego', telefono: '962626262', correo: 'diego.soto@gmail.com' })).d;
    await sql(f, `UPDATE fid_tarjetas SET creada = ? WHERE token = ?`, [dia(-40), diego.token]);
    const cliDiego = (await admin('POST', '/api/clients', { name: 'Diego', phone: '962626262', email: 'diego.soto@gmail.com' })).d;
    for (const d of [-35, -30, -25, -20, -15]) await cita(cliDiego.id, dia(d), 'atendida', b3.id);
    let td = (await tarjetaDe(diego.token)).tarjeta;
    ver('Diego completa su tarjeta', td.disponibles === 1, JSON.stringify(td));
    await falta(cliDiego.id, dia(-10), b3.id);
    td = (await tarjetaDe(diego.token)).tarjeta;
    ver('si falta con el premio listo, baja a 4 de 5 y pierde el premio hasta su próximo corte', td.disponibles === 0 && td.sellos === 4, JSON.stringify(td));

    // Con la 3ª falta cae en la lista negra de la agenda: la tarjeta se anula
    await falta(cliDiego.id, dia(-8), b3.id);
    await falta(cliDiego.id, dia(-6), b3.id);
    const anulada = await publico('GET', '/api/public/fidelizacion/tarjeta/' + diego.token);
    ver('al caer en lista negra, su tarjeta queda anulada', anulada.status === 410 && anulada.d.anulada, JSON.stringify(anulada.d));
    const idDiego = (await admin('GET', '/api/fidelizacion/buscar?q=diego')).d.tarjetas[0];
    ver('en el panel aparece anulada, sin sellos ni premio', idDiego.anulada && idDiego.sellos === 0 && idDiego.disponibles === 0 && idDiego.bloqueo.anulada, JSON.stringify(idDiego));
    const otraVezDiego = await publico('POST', '/api/public/fidelizacion/inscribir', { nombre: 'Diego S', telefono: '+56962626262' });
    ver('no puede sacar otra tarjeta con su teléfono', otraVezDiego.status === 403 && otraVezDiego.d.bloqueada, JSON.stringify(otraVezDiego.d));
    const conSuCorreo = await publico('POST', '/api/public/fidelizacion/inscribir', { nombre: 'Diego S', telefono: '963636363', correo: 'diegosoto+1@gmail.com' });
    ver('ni con otro teléfono y su mismo correo (aunque lo disfrace)', conSuCorreo.status === 403, JSON.stringify(conSuCorreo.d));
    await admin('PATCH', `/api/clients/${cliDiego.id}/toggle-block`);
    ver('aunque lo desbloqueen en la agenda, la tarjeta sigue anulada', (await publico('GET', '/api/public/fidelizacion/tarjeta/' + diego.token)).status === 410);
    ver('un barbero no puede volver a permitirla', (await kevin('PUT', `/api/fidelizacion/tarjetas/${idDiego.id}/permitir`, { permitir: true })).status === 403);
    const permitida = (await admin('PUT', `/api/fidelizacion/tarjetas/${idDiego.id}/permitir`, { permitir: true })).d;
    ver('el admin la vuelve a permitir y parte de cero', permitida.success && !permitida.tarjeta.anulada && permitida.tarjeta.sellos === 0
        && permitida.tarjeta.faltas === 0, JSON.stringify(permitida.tarjeta));
    await cita(cliDiego.id, dia(1), 'atendida', b3.id);
    td = (await tarjetaDe(diego.token)).tarjeta;
    ver('y sus cortes nuevos vuelven a sumar', td && td.sellos === 1, JSON.stringify(td));
    await admin('PATCH', `/api/clients/${cliDiego.id}/toggle-block`, { motivo: 'Otra vez' });
    ver('si lo vuelven a bloquear en la agenda, la tarjeta se anula de nuevo', (await publico('GET', '/api/public/fidelizacion/tarjeta/' + diego.token)).status === 410);
    const avisosDiego = (await admin('POST', '/api/fidelizacion/avisos', {})).d.pendientes.filter(p => p.nombre === 'Diego');
    ver('una tarjeta anulada no recibe recordatorios', avisosDiego.length === 0);

    console.log('\n=== 14. SEGURIDAD Y LIMPIEZA ===');
    ver('sin sesión no se ve la lista de clientes', (await publico('GET', '/api/fidelizacion/buscar')).status === 401);
    ver('un barbero no puede borrar tarjetas', (await kevin('DELETE', '/api/fidelizacion/tarjetas/' + idCarlos)).status === 403);
    await admin('PUT', '/api/fidelizacion/config', { activo: false });
    const cerrada = await publico('POST', '/api/public/fidelizacion/inscribir', { nombre: 'Mario', telefono: '955556666' });
    ver('con inscripciones cerradas no se puede sacar tarjeta', cerrada.status === 403);
    await admin('PUT', '/api/fidelizacion/config', { activo: true });
    const idLuis = (await admin('GET', '/api/fidelizacion/buscar?q=luis')).d.tarjetas[0].id;
    const borrar = await admin('DELETE', '/api/fidelizacion/tarjetas/' + idLuis);
    ver('el admin puede borrar una tarjeta', borrar.d.success, JSON.stringify(borrar.d));

    // La base de la agenda no tiene NADA de la tarjeta: todo está en fidelizacion.sqlite
    const agenda = new sqlite3.Database(path.join(CARPETA_SRC, 'barberia.sqlite'));
    const tablas = (await sql(agenda, `SELECT name FROM sqlite_master WHERE type = 'table'`)).map(t => t.name);
    ver('la base de la agenda no tiene tablas de la tarjeta', !tablas.some(t => t.startsWith('fid_')), tablas.join(','));
    const tablasFid = (await sql(f, `SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'fid_%'`)).map(t => t.name);
    ver('la tarjeta tiene su propia base', tablasFid.length === 6, tablasFid.join(','));
    agenda.close(); f.close();

    console.log(`\n  ${mal === 0 ? 'TODO CORRECTO' : 'HAY FALLAS'}  (${ok} bien, ${mal} mal)`);
    process.exit(mal === 0 ? 0 : 1);
})().catch(e => { console.error('ERROR EN LA PRUEBA:', e); console.log(`  (${ok} bien, ${mal + 1} mal)`); process.exit(1); });
