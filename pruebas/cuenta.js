// Borrar cobros falsos de la cuenta corriente, contra el servidor DE VERDAD.
const BASE = 'http://127.0.0.1:4073';
let ok = 0, mal = 0;
const ver = (n, c, extra = '') => { if (c) { ok++; console.log('  OK    ' + n); } else { mal++; console.log('  FALLA ' + n + '  ' + extra); } };
const j = async (r) => { try { return await r.json(); } catch { return null; } };

(async () => {
    const s = await j(await fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'superadmin', password: require(process.env.KOS_CONFIG).SUPERADMIN_PASSWORD }) }));
    const cab = { 'Content-Type': 'application/json', Authorization: `Bearer ${s.token}` };
    const api = (m, ruta, cuerpo) => fetch(BASE + ruta, { method: m, headers: cab, body: cuerpo ? JSON.stringify(cuerpo) : undefined });

    // Modalidad de arriendo (shop_cut = 0)
    const mods = await j(await api('GET', '/api/modalities'));
    const arr = (mods || []).find(m => Number(m.shop_cut) === 0);
    ver('existe una modalidad de arriendo de silla', !!arr, JSON.stringify(mods));

    // Que el local cobre arriendo desde hace 5 semanas
    const hace = (dias) => { const d = new Date(); d.setDate(d.getDate() - dias); return d.toISOString().slice(0, 10); };
    await api('PUT', '/api/settings', { arriendo_semanal: 120000, arriendo_dia: 1, arriendo_desde: hace(35) });

    console.log('\n=== 1. BARBERO ANTIGUO: se le cobran las semanas del local ===');
    const b1 = await j(await api('POST', '/api/barbers', { name: 'Kevin Prueba', specialty: 'F', schedule: '',
        contract_type: String(arr.id), username: 'kevinprueba', password: 'clave123', arriendo_desde: hace(35) }));
    ver('se crea el barbero', b1 && b1.success, JSON.stringify(b1));
    let movs = await j(await api('GET', `/api/ledger?barber_id=${b1.id}`));
    const arriendos = (movs || []).filter(m => m.period);
    ver('se le generaron varias semanas de arriendo', arriendos.length >= 5, 'semanas: ' + arriendos.length);

    console.log('\n=== 2. BORRAR UNA SEMANA FALSA ===');
    const victima = arriendos[arriendos.length - 1];   // la más antigua
    const del = await j(await api('DELETE', `/api/ledger/${victima.id}`));
    ver('el servidor la borra', del && del.success && del.era_arriendo === true, JSON.stringify(del));

    movs = await j(await api('GET', `/api/ledger?barber_id=${b1.id}`));   // esto vuelve a generar arriendos
    ver('NO vuelve a aparecer sola', !(movs || []).some(m => m.period === victima.period), 'sigue ahí');

    // y una segunda vez, por si acaso
    movs = await j(await api('GET', `/api/ledger?barber_id=${b1.id}`));
    ver('sigue sin volver a la segunda revisión', !(movs || []).some(m => m.period === victima.period));

    const omit = await j(await api('GET', `/api/ledger/omitidos?barber_id=${b1.id}`));
    ver('queda anotada como quitada a mano', (omit || []).some(o => o.period === victima.period), JSON.stringify(omit));

    console.log('\n=== 3. EL SALDO BAJA ===');
    const saldos = await j(await api('GET', '/api/ledger/saldos'));
    const esperado = (arriendos.length - 1) * 120000;
    ver('el saldo descuenta la semana borrada', saldos[b1.id] && saldos[b1.id].saldo === esperado,
        `saldo ${saldos[b1.id] && saldos[b1.id].saldo} esperado ${esperado}`);

    console.log('\n=== 4. DEVOLVER UNA SEMANA BORRADA POR ERROR ===');
    const rest = await j(await api('POST', '/api/ledger/omitidos/restaurar', { barber_id: b1.id, period: victima.period }));
    ver('el servidor la devuelve', rest && rest.success, JSON.stringify(rest));
    movs = await j(await api('GET', `/api/ledger?barber_id=${b1.id}`));
    ver('el cobro vuelve a la cuenta', (movs || []).some(m => m.period === victima.period));
    const omit2 = await j(await api('GET', `/api/ledger/omitidos?barber_id=${b1.id}`));
    ver('ya no figura como quitada', !(omit2 || []).some(o => o.period === victima.period));

    console.log('\n=== 5. BARBERO NUEVO: sin semanas anteriores ===');
    const b2 = await j(await api('POST', '/api/barbers', { name: 'Nuevo Prueba', specialty: 'F', schedule: '',
        contract_type: String(arr.id), username: 'nuevoprueba', password: 'clave123' }));
    ver('se crea el barbero nuevo', b2 && b2.success, JSON.stringify(b2));
    const movs2 = await j(await api('GET', `/api/ledger?barber_id=${b2.id}`));
    const arr2 = (movs2 || []).filter(m => m.period);
    ver('solo se le cobra la semana actual', arr2.length === 1, 'semanas: ' + arr2.length);

    console.log('\n=== 6. CAMBIAR LA FECHA DESDE LA FICHA ===');
    await api('PUT', `/api/barbers/${b2.id}`, { name: 'Nuevo Prueba', specialty: 'F', schedule: '',
        contract_type: String(arr.id), username: 'nuevoprueba', arriendo_desde: hace(21) });
    const movs3 = await j(await api('GET', `/api/ledger?barber_id=${b2.id}`));
    // A propósito: retroceder la fecha NO debe inventar cobros pasados. Esa era
    // justamente la molestia (aparecían deudas que nadie registró).
    ver('retroceder la fecha NO crea cobros pasados por sorpresa',
        (movs3 || []).filter(m => m.period).length === 1,
        'semanas: ' + (movs3 || []).filter(m => m.period).length);

    const bs = await j(await api('GET', '/api/barbers'));
    const guardado = (bs || []).find(x => x.id === b2.id);
    ver('la fecha queda guardada en la ficha', guardado && guardado.arriendo_desde === hace(21), JSON.stringify(guardado && guardado.arriendo_desde));

    // una fecha inválida no debe romper el arriendo
    await api('PUT', `/api/barbers/${b2.id}`, { name: 'Nuevo Prueba', specialty: 'F', schedule: '',
        contract_type: String(arr.id), username: 'nuevoprueba', arriendo_desde: 'cualquier cosa' });
    const bs2 = await j(await api('GET', '/api/barbers'));
    const g2 = (bs2 || []).find(x => x.id === b2.id);
    ver('una fecha mal escrita NO borra la que estaba', g2 && g2.arriendo_desde === hace(21), String(g2 && g2.arriendo_desde));

    console.log('\n=== 7. PERMISOS ===');
    const sb = await j(await fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'kevinprueba', password: 'clave123' }) }));
    const cabB = { 'Content-Type': 'application/json', Authorization: `Bearer ${sb.token}` };
    const movsB = await j(await fetch(`${BASE}/api/ledger?barber_id=${b1.id}`, { headers: cabB }));
    const alguno = (movsB || [])[0];
    const rB = await fetch(`${BASE}/api/ledger/${alguno.id}`, { method: 'DELETE', headers: cabB });
    ver('un barbero NO puede borrar su propia deuda', rB.status === 403, 'status ' + rB.status);
    const rB2 = await fetch(`${BASE}/api/ledger/omitidos?barber_id=${b1.id}`, { headers: cabB });
    ver('un barbero NO puede ver las semanas quitadas', rB2.status === 403, 'status ' + rB2.status);
    const rB3 = await fetch(`${BASE}/api/ledger/omitidos/restaurar`, { method: 'POST', headers: cabB,
        body: JSON.stringify({ barber_id: b1.id, period: victima.period }) });
    ver('un barbero NO puede devolver semanas', rB3.status === 403, 'status ' + rB3.status);

    console.log('\n=== 8. LA PÁGINA PÚBLICA NO VE ESTO ===');
    const sinSesion = await fetch(`${BASE}/api/barbers`);
    ver('la lista de barberos exige sesión', sinSesion.status === 401, 'status ' + sinSesion.status);
    const cat = await j(await fetch(`${BASE}/api/public/catalogo`));
    const bs3 = (cat && cat.barbers) || [];
    ver('el catálogo público no lleva la fecha de arriendo',
        bs3.length > 0 && !bs3.some(x => 'arriendo_desde' in x), JSON.stringify(bs3[0]));
    ver('el catálogo público tampoco lleva la modalidad',
        !bs3.some(x => 'contract_type' in x), JSON.stringify(bs3[0]));

    console.log(`\n  ${mal === 0 ? 'TODO CORRECTO' : 'HAY FALLAS'}  (${ok} bien, ${mal} mal)`);
    process.exit(mal === 0 ? 0 : 1);
})();
