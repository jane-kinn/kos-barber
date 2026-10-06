// Monto extra en la silla, contra el servidor DE VERDAD.
// Caso real: el cliente agenda un servicio de 15.000 y en la silla paga 3.000 más.
const BASE = 'http://127.0.0.1:4076';
let ok = 0, mal = 0;
const ver = (n, c, extra = '') => { if (c) { ok++; console.log('  OK    ' + n); } else { mal++; console.log('  FALLA ' + n + '  ' + extra); } };
const j = async (r) => { try { return await r.json(); } catch { return null; } };
const pesos = (n) => '$' + Number(n).toLocaleString('es-CL');

(async () => {
    const s = await j(await fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'superadmin', password: require(process.env.KOS_CONFIG).SUPERADMIN_PASSWORD }) }));
    const cab = { 'Content-Type': 'application/json', Authorization: `Bearer ${s.token}` };
    const api = (m, r, c) => fetch(BASE + r, { method: m, headers: cab, body: c ? JSON.stringify(c) : undefined });

    const mods = await j(await api('GET', '/api/modalities'));
    const porcentaje = mods.find(m => Number(m.shop_cut) > 0);   // 40% para el local
    const arriendo = mods.find(m => Number(m.shop_cut) === 0);
    await api('POST', '/api/categories', { name: 'Cortes' });
    const cats = await j(await api('GET', '/api/categories'));
    await api('POST', '/api/services', { category_id: cats[0].id, name: 'Corte', duration: 60, price: 15000 });
    const srvs = await j(await api('GET', '/api/services'));
    const srv = srvs[0];

    const b1 = await j(await api('POST', '/api/barbers', { name: 'Porcentual', specialty: 'F', schedule: '',
        contract_type: String(porcentaje.id), username: 'porcentual', password: 'clave123' }));
    const b2 = await j(await api('POST', '/api/barbers', { name: 'Arrendatario', specialty: 'F', schedule: '',
        contract_type: String(arriendo.id), username: 'arrendatario', password: 'clave123' }));
    const cli = await j(await api('POST', '/api/clients', { name: 'Cliente Prueba', phone: '912345678', email: '', notes: '' }));

    const hoy = new Date().toISOString().slice(0, 10);
    const crear = (datos) => j(api('POST', '/api/appointments', datos));
    const nueva = async (datos) => j(await api('POST', '/api/appointments', datos));
    const resumen = async () => j(await api('GET', `/api/dashboard/today?date=${hoy}`));
    const citas = async () => (await j(await api('GET', '/api/appointments'))) || [];

    console.log('\n=== 1. EL SERVICIO AGENDADO DE 15.000 ===');
    const cita = await nueva({ barber_id: b1.id, client_id: cli.id, service_ids: String(srv.id),
        date: hoy, time: '15:00', duration: 60, status: 'atendida', notes: '' });
    ver('se registra el servicio', cita && cita.success, JSON.stringify(cita));
    let r = await resumen();
    ver('vendido = 15.000', r.total_sales === 15000, pesos(r.total_sales));
    ver('comisión del local = 6.000 (40%)', Math.round(r.shop_profit) === 6000, pesos(r.shop_profit));

    console.log('\n=== 2. LOS 3.000 EXTRA, COMPLETOS AL BARBERO ===');
    const extra = await nueva({ barber_id: b1.id, client_id: cli.id, service_ids: '', total_cobrado: 3000,
        sin_comision: 1, date: hoy, time: '15:30', duration: 30, status: 'atendida',
        notes: 'EXTRA (completo al barbero): servicio chico en la silla' });
    ver('se registra el monto extra', extra && extra.success, JSON.stringify(extra));
    r = await resumen();
    ver('vendido = 18.000', r.total_sales === 18000, pesos(r.total_sales));
    ver('la comisión SIGUE siendo 6.000', Math.round(r.shop_profit) === 6000, pesos(r.shop_profit));
    const todas = await citas();
    const filaExtra = todas.find(a => a.id === extra.id);
    ver('el extra queda guardado en 3.000', Number(filaExtra.sum_price) === 3000, String(filaExtra.sum_price));
    ver('queda marcado como sin comisión', Number(filaExtra.sin_comision) === 1, String(filaExtra.sin_comision));
    ver('no tiene servicios asociados', !filaExtra.service_ids, JSON.stringify(filaExtra.service_ids));
    ver('la cita original NO se tocó', Number(todas.find(a => a.id === cita.id).sum_price) === 15000);
    console.log(`         -> al barbero le quedan ${pesos(18000 - 6000)} y al local ${pesos(6000)}`);

    console.log('\n=== 3. OTRO EXTRA, PERO CON COMISIÓN ===');
    const extra2 = await nueva({ barber_id: b1.id, client_id: cli.id, service_ids: '', total_cobrado: 5000,
        sin_comision: 0, date: hoy, time: '16:00', duration: 30, status: 'atendida',
        notes: 'EXTRA (con comisión): prueba' });
    ver('se registra', extra2 && extra2.success, JSON.stringify(extra2));
    r = await resumen();
    ver('vendido = 23.000', r.total_sales === 23000, pesos(r.total_sales));
    ver('comisión = 8.000 (6.000 + 40% de 5.000)', Math.round(r.shop_profit) === 8000, pesos(r.shop_profit));

    console.log('\n=== 4. BARBERO QUE ARRIENDA SILLA ===');
    const e3 = await nueva({ barber_id: b2.id, client_id: cli.id, service_ids: '', total_cobrado: 4000,
        sin_comision: 0, date: hoy, time: '16:30', duration: 30, status: 'atendida', notes: 'EXTRA' });
    ver('se registra', e3 && e3.success, JSON.stringify(e3));
    r = await resumen();
    ver('vendido = 27.000', r.total_sales === 27000, pesos(r.total_sales));
    ver('la comisión no sube: él no paga porcentaje', Math.round(r.shop_profit) === 8000, pesos(r.shop_profit));

    console.log('\n=== 5. LO QUE NO SE DEBE PODER ===');
    const malo1 = await api('POST', '/api/appointments', { barber_id: b1.id, client_id: cli.id, service_ids: '',
        date: hoy, time: '17:00', duration: 30, status: 'atendida', notes: 'sin nada' });
    ver('sin servicio y sin monto lo rechaza', malo1.status === 400, 'status ' + malo1.status);
    const malo2 = await api('POST', '/api/appointments', { barber_id: b1.id, client_id: cli.id, service_ids: '',
        total_cobrado: -500, date: hoy, time: '17:00', duration: 30, status: 'atendida', notes: 'negativo' });
    ver('un monto negativo lo rechaza', malo2.status === 400, 'status ' + malo2.status);
    const malo3 = await api('POST', '/api/appointments', { barber_id: b1.id, client_id: cli.id, service_ids: '',
        total_cobrado: 'mucha plata', date: hoy, time: '17:00', duration: 30, status: 'atendida', notes: 'texto' });
    ver('un monto escrito con letras lo rechaza', malo3.status === 400, 'status ' + malo3.status);
    r = await resumen();
    ver('tras los rechazos las cuentas no se movieron', r.total_sales === 27000 && Math.round(r.shop_profit) === 8000,
        `${pesos(r.total_sales)} / ${pesos(r.shop_profit)}`);

    console.log('\n=== 6. LAS CITAS NORMALES SIGUEN IGUAL ===');
    const normal = await nueva({ barber_id: b1.id, client_id: cli.id, service_ids: String(srv.id),
        date: hoy, time: '18:00', duration: 60, status: 'atendida', notes: '' });
    r = await resumen();
    ver('suma los 15.000 del servicio', r.total_sales === 42000, pesos(r.total_sales));
    ver('y su comisión de 6.000', Math.round(r.shop_profit) === 14000, pesos(r.shop_profit));
    const sinMarca = (await citas()).find(a => a.id === normal.id);
    ver('una cita normal nace sin la marca de sin comisión', Number(sinMarca.sin_comision) === 0, String(sinMarca.sin_comision));
    ver('y sin monto escrito a mano', sinMarca.total_cobrado === null || sinMarca.total_cobrado === undefined,
        String(sinMarca.total_cobrado));

    console.log('\n=== 7. UN BARBERO REGISTRANDO SU PROPIO EXTRA ===');
    const sb = await j(await fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'porcentual', password: 'clave123' }) }));
    const cabB = { 'Content-Type': 'application/json', Authorization: `Bearer ${sb.token}` };
    const propio = await j(await fetch(`${BASE}/api/appointments`, { method: 'POST', headers: cabB,
        body: JSON.stringify({ client_id: cli.id, service_ids: '', total_cobrado: 2000, sin_comision: 1,
            date: hoy, time: '18:30', duration: 30, status: 'atendida', notes: 'EXTRA' }) }));
    ver('puede registrarlo', propio && propio.success, JSON.stringify(propio));
    const fila = (await citas()).find(a => a.id === propio.id);
    ver('queda como confirmada, no atendida (regla que ya existía)', fila.status === 'confirmada', fila.status);
    r = await resumen();
    ver('por eso todavía no suma a la caja', r.total_sales === 42000, pesos(r.total_sales));

    console.log('\n=== 8. INGRESO EXTRA SIN SERVICIO DEL LISTADO (lo que manda el panel) ===');
    // Caso real: un cliente pidió solo arreglo de barba, que no está en el listado.
    const barba = await nueva({ barber_id: b1.id, client_id: cli.id, service_ids: '', total_cobrado: 5000,
        sin_comision: 0, date: hoy, time: '19:00', duration: 30, status: 'atendida',
        notes: 'EXTRA (con comisión): Arreglo de barba' });
    ver('se registra solo el otro cobro', barba && barba.success, JSON.stringify(barba));
    r = await resumen();
    ver('vendido = 47.000', r.total_sales === 47000, pesos(r.total_sales));
    ver('comisión = 16.000 (14.000 + 40% de 5.000)', Math.round(r.shop_profit) === 16000, pesos(r.shop_profit));
    const filaBarba = (await citas()).find(a => a.id === barba.id);
    ver('guarda de qué fue el cobro', String(filaBarba.notes).includes('Arreglo de barba'), filaBarba.notes);

    console.log('\n=== 9. SERVICIO + PROPINA COMPLETA AL BARBERO ===');
    const conServicio = await nueva({ barber_id: b1.id, client_id: cli.id, service_ids: String(srv.id),
        date: hoy, time: '19:30', duration: 30, status: 'atendida', notes: 'SOBRECUPO: Ingreso extra' });
    const propina = await nueva({ barber_id: b1.id, client_id: cli.id, service_ids: '', total_cobrado: 2000,
        sin_comision: 1, date: hoy, time: '19:30', duration: 30, status: 'atendida',
        notes: 'EXTRA (completo al barbero): Propina' });
    ver('se registran los dos', conServicio && conServicio.success && propina && propina.success);
    r = await resumen();
    ver('vendido = 64.000', r.total_sales === 64000, pesos(r.total_sales));
    ver('comisión = 22.000: solo sube por el servicio, no por la propina', Math.round(r.shop_profit) === 22000, pesos(r.shop_profit));

    console.log(`\n  ${mal === 0 ? 'TODO CORRECTO' : 'HAY FALLAS'}  (${ok} bien, ${mal} mal)`);
    process.exit(mal === 0 ? 0 : 1);
})();
