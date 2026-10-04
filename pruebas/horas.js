// Comprueba, contra el servidor DE VERDAD, que el número de cada hora ocupada
// solo se entrega a quien va identificado. Es lo que permite liberar un bloqueo.
const BASE = 'http://127.0.0.1:4071';
const j = async (r) => { try { return await r.json(); } catch { return null; } };
let ok = 0, mal = 0;
const ver = (nombre, cond, extra = '') => {
    if (cond) { ok++; console.log(`   OK   ${nombre}`); }
    else { mal++; console.log(`   FALLA ${nombre} ${extra}`); }
};

(async () => {
    const login = await fetch(`${BASE}/api/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'superadmin', password: require(process.env.KOS_CONFIG).SUPERADMIN_PASSWORD })
    });
    const s = await j(login);
    if (!s || !s.token) { console.log('No se pudo iniciar sesión:', JSON.stringify(s)); process.exit(1); }
    const cab = { 'Content-Type': 'application/json', Authorization: `Bearer ${s.token}` };

    const barberos = await j(await fetch(`${BASE}/api/barbers`, { headers: cab }));
    const bid = barberos[0].id;
    const fecha = '2027-03-10';

    // 1) Crear un bloqueo
    const creado = await j(await fetch(`${BASE}/api/appointments`, {
        method: 'POST', headers: cab,
        body: JSON.stringify({ barber_id: bid, client_id: null, service_ids: '', date: fecha,
                               time: '11:00', duration: 60, status: 'bloqueado', notes: 'Almuerzo' })
    }));
    ver('se crea el bloqueo', creado && creado.success, JSON.stringify(creado));

    const url = `${BASE}/api/public/booked-times?barber_id=${bid}&date=${fecha}`;

    // 2) Sin credencial: NO debe venir el número (seguridad)
    const publico = await j(await fetch(url));
    const p0 = (publico || [])[0] || {};
    ver('al público NO se le entrega el número', p0.id === undefined, JSON.stringify(p0));
    ver('al público sí se le dice que está bloqueado', p0.status === 'bloqueado', JSON.stringify(p0));

    // 3) Con credencial: SÍ debe venir el número (para poder liberarlo)
    const equipo = await j(await fetch(url, { headers: cab }));
    const e0 = (equipo || [])[0] || {};
    ver('al equipo SÍ se le entrega el número', typeof e0.id === 'number', JSON.stringify(e0));

    // 4) Liberar con ese número
    const borrado = await j(await fetch(`${BASE}/api/appointments/${e0.id}`, { method: 'DELETE', headers: cab }));
    ver('se libera la hora', borrado && borrado.success, JSON.stringify(borrado));
    const despues = await j(await fetch(url, { headers: cab }));
    ver('la hora quedó libre', (despues || []).length === 0, JSON.stringify(despues));

    // 5) Con credencial inventada: NO debe entregar el número
    const falso = await j(await fetch(url, { headers: { Authorization: 'Bearer inventado' } }));
    ver('una credencial falsa no sirve', !(falso || []).some(x => x.id !== undefined), JSON.stringify(falso));

    console.log(`\n   ${mal === 0 ? 'TODO CORRECTO' : 'HAY FALLAS'}  (${ok} bien, ${mal} mal)`);
    process.exit(mal === 0 ? 0 : 1);
})();
