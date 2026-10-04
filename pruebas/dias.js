// Día de cobro y monto propios de cada barbero, contra el servidor DE VERDAD.
const BASE = 'http://127.0.0.1:4074';
let ok = 0, mal = 0;
const ver = (n, c, extra = '') => { if (c) { ok++; console.log('  OK    ' + n); } else { mal++; console.log('  FALLA ' + n + '  ' + extra); } };
const j = async (r) => { try { return await r.json(); } catch { return null; } };
const NOMBRE = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const diaDe = (f) => new Date(f + 'T12:00:00').getDay();
const hace = (d) => { const x = new Date(); x.setDate(x.getDate() - d); return x.toISOString().slice(0, 10); };

(async () => {
    const s = await j(await fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'superadmin', password: require(process.env.KOS_CONFIG).SUPERADMIN_PASSWORD }) }));
    const cab = { 'Content-Type': 'application/json', Authorization: `Bearer ${s.token}` };
    const api = (m, r, c) => fetch(BASE + r, { method: m, headers: cab, body: c ? JSON.stringify(c) : undefined });
    const arriendosDe = async (id) => ((await j(await api('GET', `/api/ledger?barber_id=${id}`))) || [])
        .filter(m => m.period).map(m => m.period).sort();

    const mods = await j(await api('GET', '/api/modalities'));
    const arr = (mods || []).find(m => Number(m.shop_cut) === 0);
    await api('PUT', '/api/settings', { arriendo_semanal: 120000, arriendo_dia: 1, arriendo_desde: hace(56) });

    console.log('\n=== 1. UN BARBERO QUE PAGA LOS SÁBADOS ===');
    const b1 = await j(await api('POST', '/api/barbers', { name: 'Sabatino', specialty: 'F', schedule: '',
        contract_type: String(arr.id), username: 'sabatino', password: 'clave123',
        arriendo_desde: hace(35), arriendo_dia: 6 }));
    let p1 = await arriendosDe(b1.id);
    ver('se le generan cobros', p1.length >= 4, 'cobros: ' + p1.length);
    ver('TODOS caen en sábado', p1.every(f => diaDe(f) === 6), p1.map(f => `${f}=${NOMBRE[diaDe(f)]}`).join(' '));

    console.log('\n=== 2. OTRO BARBERO, LOS LUNES, AL MISMO TIEMPO ===');
    const b2 = await j(await api('POST', '/api/barbers', { name: 'Lunero', specialty: 'F', schedule: '',
        contract_type: String(arr.id), username: 'lunero', password: 'clave123',
        arriendo_desde: hace(35), arriendo_dia: 1 }));
    const p2 = await arriendosDe(b2.id);
    ver('TODOS caen en lunes', p2.length >= 4 && p2.every(f => diaDe(f) === 1), p2.map(f => `${f}=${NOMBRE[diaDe(f)]}`).join(' '));
    ver('el del sábado no se contagió', (await arriendosDe(b1.id)).every(f => diaDe(f) === 6));

    console.log('\n=== 3. CAMBIA DE SÁBADO A JUEVES ===');
    const antes = await arriendosDe(b1.id);
    const ultimoAntes = antes[antes.length - 1];
    await api('PUT', `/api/barbers/${b1.id}`, { name: 'Sabatino', specialty: 'F', schedule: '',
        contract_type: String(arr.id), username: 'sabatino', arriendo_dia: 4 });
    const despues = await arriendosDe(b1.id);
    ver('NO se perdió ningún cobro anterior', antes.every(f => despues.includes(f)),
        `antes ${antes.length}, después ${despues.length}`);
    const nuevos = despues.filter(f => !antes.includes(f));
    ver('los cobros nuevos caen en jueves', nuevos.every(f => diaDe(f) === 4),
        nuevos.map(f => `${f}=${NOMBRE[diaDe(f)]}`).join(' ') || '(ninguno todavía)');
    ver('ningún cobro nuevo a menos de 7 días del anterior',
        nuevos.every(f => (new Date(f) - new Date(ultimoAntes)) / 86400000 >= 7),
        `último antes ${ultimoAntes}, nuevos ${nuevos.join(',')}`);
    const repetidos = despues.filter((f, i) => despues.indexOf(f) !== i);
    ver('no hay cobros repetidos', repetidos.length === 0, repetidos.join(','));

    console.log('\n=== 4. Y SIGUE COBRANDO LOS JUEVES ===');
    await api('GET', `/api/ledger?barber_id=${b1.id}`);
    await api('GET', `/api/ledger?barber_id=${b1.id}`);
    const d3 = await arriendosDe(b1.id);
    ver('revisar de nuevo no agrega nada de más', d3.length === despues.length, `${despues.length} -> ${d3.length}`);

    console.log('\n=== 5. MONTO DISTINTO PARA UN BARBERO ===');
    const b3 = await j(await api('POST', '/api/barbers', { name: 'Caro', specialty: 'F', schedule: '',
        contract_type: String(arr.id), username: 'caro', password: 'clave123',
        arriendo_desde: hace(21), arriendo_dia: 1, arriendo_monto: 90000 }));
    const movs3 = ((await j(await api('GET', `/api/ledger?barber_id=${b3.id}`))) || []).filter(m => m.period);
    ver('se le cobra su propio monto', movs3.length > 0 && movs3.every(m => m.amount === 90000),
        JSON.stringify(movs3.map(m => m.amount)));
    const movs2 = ((await j(await api('GET', `/api/ledger?barber_id=${b2.id}`))) || []).filter(m => m.period);
    ver('a los demás se les sigue cobrando el del local', movs2.every(m => m.amount === 120000),
        JSON.stringify(movs2.map(m => m.amount)));

    console.log('\n=== 6. VOLVER A "USAR EL DEL LOCAL" ===');
    await api('PUT', `/api/barbers/${b3.id}`, { name: 'Caro', specialty: 'F', schedule: '',
        contract_type: String(arr.id), username: 'caro', arriendo_dia: '', arriendo_monto: '' });
    const bs = await j(await api('GET', '/api/barbers'));
    const g = (bs || []).find(x => x.id === b3.id);
    ver('el día propio queda vacío', g.arriendo_dia === null, String(g.arriendo_dia));
    ver('el monto propio queda vacío', g.arriendo_monto === null, String(g.arriendo_monto));
    const movs3b = ((await j(await api('GET', `/api/ledger?barber_id=${b3.id}`))) || []).filter(m => m.period);
    ver('los cobros viejos de $90.000 NO se tocaron',
        movs3b.filter(m => m.amount === 90000).length === movs3.length,
        JSON.stringify(movs3b.map(m => m.amount)));

    console.log('\n=== 7. BORRAR UNA SEMANA Y DESPUÉS CAMBIAR EL DÍA ===');
    const b4 = await j(await api('POST', '/api/barbers', { name: 'Mixto', specialty: 'F', schedule: '',
        contract_type: String(arr.id), username: 'mixto', password: 'clave123',
        arriendo_desde: hace(21), arriendo_dia: 1 }));
    let movs4 = ((await j(await api('GET', `/api/ledger?barber_id=${b4.id}`))) || []).filter(m => m.period);
    for (const m of movs4) await api('DELETE', `/api/ledger/${m.id}`);   // se borran TODAS
    const vacio = ((await j(await api('GET', `/api/ledger?barber_id=${b4.id}`))) || []).filter(m => m.period);
    ver('quedó sin cobros de arriendo', vacio.length === 0, 'quedan ' + vacio.length);
    await api('PUT', `/api/barbers/${b4.id}`, { name: 'Mixto', specialty: 'F', schedule: '',
        contract_type: String(arr.id), username: 'mixto', arriendo_dia: 5 });
    const tras = ((await j(await api('GET', `/api/ledger?barber_id=${b4.id}`))) || []).filter(m => m.period);
    ver('cambiar el día NO resucita las semanas borradas', tras.length === 0,
        'aparecieron: ' + tras.map(m => m.period).join(','));

    console.log('\n=== 8. VALIDACIONES ===');
    const r1 = await api('PUT', `/api/barbers/${b2.id}`, { name: 'Lunero', specialty: 'F', schedule: '',
        contract_type: String(arr.id), username: 'lunero', arriendo_dia: 9 });
    ver('rechaza un día de cobro inventado', r1.status === 400, 'status ' + r1.status);
    const r2 = await api('PUT', `/api/barbers/${b2.id}`, { name: 'Lunero', specialty: 'F', schedule: '',
        contract_type: String(arr.id), username: 'lunero', arriendo_monto: -5000 });
    ver('rechaza un monto negativo', r2.status === 400, 'status ' + r2.status);
    const bs2 = await j(await api('GET', '/api/barbers'));
    const g2 = (bs2 || []).find(x => x.id === b2.id);
    ver('tras el rechazo el barbero quedó intacto', g2.arriendo_dia === 1, String(g2.arriendo_dia));

    console.log('\n=== 9. NADA DE ESTO SE VE DESDE FUERA ===');
    const cat = await j(await fetch(`${BASE}/api/public/catalogo`));
    const bp = (cat && cat.barbers) || [];
    ver('el catálogo público no lleva día ni monto de arriendo',
        bp.length > 0 && !bp.some(x => 'arriendo_dia' in x || 'arriendo_monto' in x), JSON.stringify(bp[0]));

    console.log(`\n  ${mal === 0 ? 'TODO CORRECTO' : 'HAY FALLAS'}  (${ok} bien, ${mal} mal)`);
    process.exit(mal === 0 ? 0 : 1);
})();
