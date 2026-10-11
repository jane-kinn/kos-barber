// Pruebas de integración contra el servidor REAL corriendo en el puerto 3999.
const BASE = 'http://127.0.0.1:4071';
const CFG = require(process.env.KOS_CONFIG);
let ok = 0, mal = 0;
// Las reservas públicas tienen que ser a futuro: se calcula el próximo día de la
// semana pedido (0 = domingo ... 6 = sábado), siempre desde mañana en adelante.
// Antes la fecha estaba escrita fija y la prueba empezó a fallar cuando ese día pasó.
function proximoDia(diaSemana) {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  while (d.getDay() !== diaSemana) d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const LUNES = proximoDia(1);
const fallos = [];

function check(nombre, condicion, detalle = '') {
  if (condicion) { ok++; console.log(`  OK    ${nombre}`); }
  else { mal++; fallos.push(nombre); console.log(`  FALLA ${nombre}${detalle ? ' -> ' + detalle : ''}`); }
}

async function api(metodo, ruta, cuerpo, token) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  const r = await fetch(BASE + ruta, { method: metodo, headers: h, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
  let d = null;
  try { d = await r.json(); } catch (e) { d = null; }
  return { status: r.status, d };
}

(async () => {
  console.log('\n=== 1. INGRESO Y SESIONES ===');
  const sup = await api('POST', '/api/login', { username: 'superadmin', password: CFG.SUPERADMIN_PASSWORD });
  check('superadmin entra', sup.status === 200 && !!sup.d.token, 'status ' + sup.status);
  const T = sup.d.token;
  check('el login informa el estado de la membresía', 'membresia' in sup.d);
  const malo = await api('POST', '/api/login', { username: 'superadmin', password: 'clave-mala' });
  check('clave incorrecta es rechazada', malo.status === 401);
  const sinSesion = await api('GET', '/api/clients');
  check('sin sesión no se entra', sinSesion.status === 401);

  console.log('\n=== 2. DATOS BASE ===');
  const mod1 = await api('POST', '/api/modalities', { name: 'Porcentaje 60/40', shop_cut: 40 }, T);
  const mod2 = await api('POST', '/api/modalities', { name: 'Arriendo de silla', shop_cut: 0 }, T);
  check('se crean modalidades', mod1.status === 200 && mod2.status === 200);
  const cat = await api('POST', '/api/categories', { name: 'Cortes' }, T);
  const srv = await api('POST', '/api/services', { category_id: cat.d.id, name: 'Corte', duration: 60, price: 12000 }, T);
  check('se crea un servicio', srv.status === 200 && !!srv.d.id);
  const bar = await api('POST', '/api/barbers', { name: 'Kevin', specialty: 'Fade', contract_type: String(mod1.d.id), username: 'kevin', password: 'clave-kevin', email: 'k@k.cl', phone: '+569' }, T);
  check('se crea un barbero', bar.status === 200 && !!bar.d.id);
  const bar2 = await api('POST', '/api/barbers', { name: 'Gabriel', specialty: 'Barba', contract_type: String(mod2.d.id), username: 'gabriel', password: 'clave-gabo' }, T);
  const cli = await api('POST', '/api/clients', { name: 'Juan Pérez', phone: '+56911', email: 'j@j.cl', notes: 'nota interna' }, T);
  check('se crea un cliente', cli.status === 200);

  const bLog = await api('POST', '/api/login', { username: 'kevin', password: 'clave-kevin' });
  check('el barbero entra', bLog.status === 200 && bLog.d.role === 'barber');
  const TB = bLog.d.token;

  console.log('\n=== 3. PERMISOS DEL BARBERO ===');
  const r1 = await api('PUT', '/api/clients/' + cli.d.id, { name: 'X', phone: '', email: '', notes: '' }, TB);
  check('NO puede editar la ficha de un cliente', r1.status === 403, 'status ' + r1.status);
  const r2 = await api('GET', '/api/clients', null, TB);
  const tieneNotas = Array.isArray(r2.d) && r2.d.some(c => 'notes' in c);
  check('NO ve las notas internas de los clientes', !tieneNotas);
  const r3 = await api('GET', '/api/settings', null, TB);
  check('NO ve el monto del arriendo', r3.status === 403, 'status ' + r3.status);
  const r4 = await api('GET', '/api/expenses', null, TB);
  check('NO ve los gastos del local', Array.isArray(r4.d) && r4.d.length === 0);
  const r5 = await api('PUT', '/api/barbers/' + bar2.d.id + '/horario', { dias: [1], inicio: '10:00', ultima: '19:00', bloque: 60 }, TB);
  check('NO puede cambiar el horario de otro barbero', r5.status === 403, 'status ' + r5.status);
  const r6 = await api('POST', '/api/appointments', { client_id: cli.d.id, service_ids: String(srv.d.id), date: '2026-09-28', time: '11:00', duration: 60, status: 'atendida' }, TB);
  const creada = r6.d && r6.d.id;
  const verCita = await api('GET', '/api/appointments', null, T);
  const laCita = (verCita.d || []).find(c => c.id === creada);
  check('NO puede crear una cita ya marcada como atendida', laCita && laCita.status !== 'atendida', 'quedó como ' + (laCita && laCita.status));
  const r7 = await api('GET', '/api/users/admins', null, TB);
  check('NO puede ver la lista de administradores', r7.status === 403);

  console.log('\n=== 4. DINERO ===');
  const c1 = await api('POST', '/api/appointments', { barber_id: bar.d.id, client_id: cli.d.id, service_ids: String(srv.d.id), date: '2026-09-28', time: '15:00', duration: 60, status: 'confirmada' }, T);
  await api('PATCH', '/api/appointments/' + c1.d.id + '/status', { status: 'atendida', payment_method: 'efectivo' }, T);
  const hoy1 = await api('GET', '/api/dashboard/today?date=2026-09-28', null, T);
  check('la venta suma en el resumen', hoy1.d.total_sales === 12000, 'dio ' + hoy1.d.total_sales);
  check('la ganancia del local es el 40%', hoy1.d.shop_profit === 4800, 'dio ' + hoy1.d.shop_profit);
  await api('PUT', '/api/services/' + srv.d.id, { category_id: cat.d.id, name: 'Corte', duration: 60, price: 30000 }, T);
  const hoy2 = await api('GET', '/api/dashboard/today?date=2026-09-28', null, T);
  check('subir el precio NO cambia una venta ya hecha', hoy2.d.total_sales === 12000, 'dio ' + hoy2.d.total_sales);
  await api('PUT', '/api/services/' + srv.d.id, { category_id: cat.d.id, name: 'Corte', duration: 60, price: 12000 }, T);

  const c2 = await api('POST', '/api/appointments', { barber_id: bar.d.id, client_id: cli.d.id, service_ids: `${srv.d.id},${srv.d.id}`, date: '2026-09-29', time: '15:00', duration: 120, status: 'confirmada' }, T);
  await api('PATCH', '/api/appointments/' + c2.d.id + '/status', { status: 'atendida', payment_method: 'efectivo' }, T);
  const hoy3 = await api('GET', '/api/dashboard/today?date=2026-09-29', null, T);
  check('el mismo servicio dos veces se cobra dos veces', hoy3.d.total_sales === 24000, 'dio ' + hoy3.d.total_sales);

  console.log('\n=== 5. RESERVA PÚBLICA ===');
  const basura = await api('POST', '/api/public/appointments', { barber_id: bar.d.id, service_ids: 'abc', date: LUNES, time: '11:00', duration: 60, client_name: 'Test', client_phone: '+56911112222', client_email: 't@t.cl' });
  check('rechaza servicios inválidos', basura.status === 400, 'status ' + basura.status);
  const sigueViva = await api('GET', '/api/appointments', null, T);
  check('la agenda sigue cargando después del intento', sigueViva.status === 200 && Array.isArray(sigueViva.d));

  const tokX = await require('./verificar-correo')(BASE, 'x@x.cl');
  const xss = await api('POST', '/api/public/appointments', { barber_id: bar.d.id, service_ids: String(srv.d.id), date: LUNES, time: '11:00', duration: 15, client_name: '<img src=x onerror=alert(1)>', client_phone: '+56922223333', client_email: 'x@x.cl', email_token: tokX });
  check('acepta la reserva legítima', xss.status === 200, JSON.stringify(xss.d).slice(0, 90));
  const clientes = await api('GET', '/api/clients', null, T);
  const guardado = (clientes.d || []).find(c => String(c.phone) === '+569 2222 3333');
  check('el nombre queda limpio, sin signos peligrosos', guardado && !/[<>]/.test(guardado.name), guardado && guardado.name);
  const citas = await api('GET', '/api/appointments', null, T);
  const webCita = (citas.d || []).find(c => c.date === LUNES && c.time === '11:00');
  check('la duración la pone el servidor, no el navegador', webCita && webCita.duration === 60, 'quedó ' + (webCita && webCita.duration));

  console.log('\n=== 6. MEMBRESÍA ===');
  await api('PUT', '/api/membership', { plan_name: 'Plan K-OS', amount: 35000, billing_day: 5, grace_days: 5, next_due: '2026-10-05' }, T);
  const m1 = await api('GET', '/api/membership', null, T);
  check('guarda el plan', m1.d.plan_name === 'Plan K-OS' && m1.d.amount === 35000);
  await api('PUT', '/api/membership', { amount: 40000 }, T);
  const m2 = await api('GET', '/api/membership', null, T);
  check('cambiar solo el monto NO borra el nombre del plan', m2.d.plan_name === 'Plan K-OS', 'quedó ' + m2.d.plan_name);
  check('cambiar solo el monto NO borra los días de gracia', m2.d.grace_days === 5, 'quedó ' + m2.d.grace_days);
  await api('POST', '/api/membership/estado', { accion: 'bloquear' }, T);
  const bloq = await api('GET', '/api/appointments', null, TB);
  check('suspendida: el barbero queda bloqueado', bloq.status === 403 && bloq.d.membresia_bloqueada === true, 'status ' + bloq.status);
  const supOk = await api('GET', '/api/appointments', null, T);
  check('suspendida: el superadmin SIGUE entrando', supOk.status === 200);
  const pub = await api('GET', '/api/public/membership');
  check('suspendida: la página pública queda fuera de servicio', pub.d.activo === false);
  const pago = await api('POST', '/api/membership/payments', { amount: 40000, method: 'transferencia', months: 1 }, T);
  check('registrar el pago levanta el bloqueo', pago.status === 200 && pago.d.blocked === false);
  check('el vencimiento cae en el día de cobro (5)', /-05$/.test(pago.d.next_due), 'quedó ' + pago.d.next_due);
  const trasPago = await api('GET', '/api/appointments', null, TB);
  check('tras el pago el barbero vuelve a entrar', trasPago.status === 200);

  console.log('\n=== 7. ARRIENDO DE SILLA ===');
  await api('PUT', '/api/settings', { arriendo_semanal: '120000', arriendo_dia: '1', arriendo_desde: '2026-09-21' }, T);
  const fechaMala = await api('PUT', '/api/settings', { arriendo_desde: 'no-es-fecha' }, T);
  check('rechaza una fecha de arriendo inválida', fechaMala.status === 400);
  const saldos = await api('GET', '/api/ledger/saldos', null, T);
  const conArriendo = Object.keys(saldos.d || {});
  check('solo se le cobra arriendo a quien arrienda', conArriendo.length === 1 && conArriendo[0] === String(bar2.d.id), 'cobrados: ' + conArriendo.join(','));

  console.log('\n=== 8. INASISTENCIAS ===');
  const c3 = await api('POST', '/api/appointments', { barber_id: bar.d.id, client_id: cli.d.id, service_ids: String(srv.d.id), date: '2026-09-30', time: '15:00', duration: 60, status: 'confirmada' }, T);
  for (let i = 0; i < 3; i++) await api('PATCH', '/api/appointments/' + c3.d.id + '/status', { status: 'no asistio' }, T);
  const cls = await api('GET', '/api/clients', null, T);
  const juan = (cls.d || []).find(c => c.id === cli.d.id);
  check('marcar 3 veces "no asistió" suma UNA sola falta', juan && juan.no_show_count === 1, 'quedó en ' + (juan && juan.no_show_count));

  console.log('\n=== 9. EDICIÓN PARCIAL DE CITAS ===');
  await api('PUT', '/api/appointments/' + c1.d.id, { status: 'confirmada' }, T);
  const todas = await api('GET', '/api/appointments', null, T);
  const editada = (todas.d || []).find(c => c.id === c1.d.id);
  check('editar solo el estado NO borra la fecha ni el barbero', editada && editada.date === '2026-09-28' && editada.barber_id === bar.d.id, JSON.stringify(editada && { d: editada.date, b: editada.barber_id }));

  console.log('\n' + '='.repeat(56));
  console.log(`RESULTADO: ${ok} bien, ${mal} mal`);
  if (mal) console.log('Fallaron: ' + fallos.join(' | '));
  console.log('='.repeat(56));
  process.exit(mal ? 1 : 0);
})().catch(e => { console.error('ERROR EN LAS PRUEBAS:', e); process.exit(2); });
