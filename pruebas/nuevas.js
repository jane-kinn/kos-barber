const B='http://127.0.0.1:4072'; const C=require(process.env.KOS_CONFIG);
// Cada reserva web exige el correo verificado con el código, como un cliente real
const tok=(correo)=>require('./verificar-correo')(B, correo);
let ok=0, mal=0;
// Las reservas públicas tienen que ser a futuro: se calcula el próximo día de la
// semana pedido (0 = domingo ... 6 = sábado), siempre desde mañana en adelante.
// Antes la fecha estaba escrita fija y la prueba empezó a fallar cuando ese día pasó.
function proximoDia(diaSemana) {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  while (d.getDay() !== diaSemana) d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const LUNES = proximoDia(1), SABADO = proximoDia(6);
const chk=(n,c,d='')=>{ if(c){ok++;console.log('  OK    '+n);} else {mal++;console.log('  FALLA '+n+(d?' -> '+d:''));} };
const api=async(m,r,b,t)=>{const h={'Content-Type':'application/json'};if(t)h.Authorization='Bearer '+t;
 const x=await fetch(B+r,{method:m,headers:h,body:b?JSON.stringify(b):undefined});
 let d=null; try{d=await x.json()}catch(e){}
 return {s:x.status,d,h:x.headers,raw:x}};
(async()=>{
 const T=(await api('POST','/api/login',{username:'superadmin',password:C.SUPERADMIN_PASSWORD})).d.token;
 const m1=await api('POST','/api/modalities',{name:'P',shop_cut:40},T);
 const cat=await api('POST','/api/categories',{name:'Cortes'},T);
 const s1=await api('POST','/api/services',{category_id:cat.d.id,name:'Corte',duration:60,price:12000},T);
 const s2=await api('POST','/api/services',{category_id:cat.d.id,name:'Barba',duration:60,price:8000},T);
 const b1=await api('POST','/api/barbers',{name:'Kevin',contract_type:String(m1.d.id),username:'kv',password:'clave-kv',
   allowed_services:String(s1.d.id)},T);

 console.log('\n=== 1. SERVICIOS PERMITIDOS POR BARBERO ===');
 const cat1=await api('GET','/api/public/catalogo');
 const bb=(cat1.d.barbers||[])[0];
 chk('el catálogo público entrega allowed_services', bb && bb.allowed_services===String(s1.d.id), 'llegó: '+(bb&&bb.allowed_services));
 chk('no entrega datos internos del barbero', bb && !('email' in bb) && !('contract_type' in bb));

 console.log('\n=== 2. CATÁLOGO LIVIANO ===');
 const rc=await fetch(B+'/api/public/catalogo');
 const txt=await rc.text();
 chk('una sola petición trae todo', txt.includes('"barbers"')&&txt.includes('"services"')&&txt.includes('"categories"'));
 chk('el catálogo NO lleva fotos dentro', !txt.includes('data:image'), 'tamaño '+txt.length+' bytes');
 chk('viene la marca de si hay foto', txt.includes('tiene_foto'));
 const ri=await fetch(B+'/api/public/imagen/barbero/'+b1.d.id);
 chk('la foto se pide aparte (404 si no hay)', ri.status===404||ri.status===200, 'status '+ri.status);

 console.log('\n=== 3. BLOQUEOS FIJOS ===');
 const hor={dias:[1,2,3,4,5,6],inicio:'10:00',ultima:'19:00',bloque:60,
   fijos:[{nombre:'Almuerzo',inicio:'13:00',fin:'14:00',dias:[1,2,3,4,5]}]};
 const g=await api('PUT','/api/barbers/'+b1.d.id+'/horario',hor,T);
 chk('se guarda el bloqueo fijo', g.s===200 && g.d.horario.fijos.length===1, JSON.stringify(g.d).slice(0,80));
 const cat2=await api('GET','/api/public/catalogo');
 const bb2=(cat2.d.barbers||[])[0];
 chk('el bloqueo viaja a la página pública', bb2.horario.fijos && bb2.horario.fijos[0].nombre==='Almuerzo');
 // el próximo lunes a las 13:00 -> debe rechazarse
 const r1=await api('POST','/api/public/appointments',{barber_id:b1.d.id,service_ids:String(s1.d.id),
   date:LUNES,time:'13:00',duration:60,client_name:'Test',client_phone:'+56911112222',client_email:'t@t.cl',email_token:await tok('t@t.cl')});
 chk('la web NO deja reservar dentro del almuerzo', r1.s===400, 'status '+r1.s+' '+JSON.stringify(r1.d).slice(0,70));
 const r2=await api('POST','/api/public/appointments',{barber_id:b1.d.id,service_ids:String(s1.d.id),
   date:LUNES,time:'15:00',duration:60,client_name:'Test2',client_phone:'+56922223333',client_email:'t2@t.cl',email_token:await tok('t2@t.cl')});
 chk('sí deja reservar fuera del almuerzo', r2.s===200, 'status '+r2.s+' '+JSON.stringify(r2.d).slice(0,70));
 // el sábado no está en los días del bloqueo
 const r3=await api('POST','/api/public/appointments',{barber_id:b1.d.id,service_ids:String(s1.d.id),
   date:SABADO,time:'13:00',duration:60,client_name:'Test3',client_phone:'+56933334444',client_email:'t3@t.cl',email_token:await tok('t3@t.cl')});
 chk('el sábado (sin bloqueo) sí se puede a las 13:00', r3.s===200, 'status '+r3.s+' '+JSON.stringify(r3.d).slice(0,70));
 const malo=await api('PUT','/api/barbers/'+b1.d.id+'/horario',{...hor,
   fijos:[{nombre:'X',inicio:'14:00',fin:'13:00',dias:[1]}]},T);
 chk('rechaza un bloqueo con horas al revés', malo.s===200 && malo.d.horario.fijos.length===0, JSON.stringify(malo.d).slice(0,80));
 console.log('\nRESULTADO: '+ok+' bien, '+mal+' mal');
 process.exit(mal?1:0);
})();
