# K-OS Barber Studio — sistema de agenda y administración

Sistema de reservas en línea y panel de administración de **K-OS Barber Studio**, una
barbería real en Chile con clientes reales. Está en producción desde fines de
septiembre de 2026. Cualquier error afecta citas y plata de verdad.

- Página de reservas (clientes): https://kosbarberstudio.cl/agenda  (también `/`)
- Panel (barberos y administración): https://kosbarberstudio.cl/administracion

---

## Con quién trabajas

**Alejandro** es el dueño del proyecto (lo desarrolla para la barbería, que es su
cliente). **No sabe programar.** Esto define cómo se trabaja con él:

- **Lenguaje simple.** Explica qué cambió y por qué en palabras normales, sin jerga.
  Si un término técnico es inevitable, explícalo en la misma frase.
- **Haz solo lo que pidió.** Casi siempre termina con "no toques nada más" o "no
  arruines nada". Si ves otro problema, avísale y ofrécelo; no lo arregles por tu
  cuenta. Excepción: un error que rompe algo en producción se arregla y se explica.
- **Pregunta cuando es plata.** Repartos, comisiones, cobros: si hay dos formas
  razonables de hacerlo, pregúntale antes de elegir.
- **Estética seria y premium.** Nada de emojis en la interfaz: solo íconos SVG.
  Los colores y estilos deben combinar con lo que ya existe.
- **Todos los barberos usan iPhone.** Prueba pensando en Safari de iOS.
- **Sé honesto con los errores**, incluidos los tuyos. Si una prueba falla, investiga
  antes de darla por buena o por mala.

### Al terminar CADA cambio, entrégale siempre, en este orden

1. Qué cambió, en dos o tres frases simples.
2. Qué probaste y el resultado (una tabla corta va bien).
3. **Qué archivos se subirían** y si hay que reiniciar el sistema (solo si cambió `server.js`).
4. **Pídele autorización para subirlo** y espera. Desde octubre de 2026 la subida al
   servidor la haces tú (respaldo incluido), siguiendo "Subir al servidor" más abajo.
   Alejandro ya no escribe comandos, pero **nada se sube sin que él lo autorice
   claramente en el chat para ESE cambio** ("sí, súbelo", "autorizo"). Una autorización
   no sirve para el cambio siguiente. Si no hay respuesta clara, no se sube.
5. Después de subir, avísale: carpeta del respaldo, qué se subió, la revisión de que
   el sistema quedó funcionando, y cómo volver atrás si hiciera falta.

---

## Cómo está hecho

Node.js + Express + SQLite. HTML, CSS y JavaScript sin frameworks. Todo en pocos
archivos grandes, a propósito: es fácil de subir con `scp`.

```
src/server.js           Todo el servidor: rutas, base de datos, correos, cálculos de plata
src/config.example.js   Plantilla de configuración (SIN claves). Ver "Configuración".
src/config.js           Claves reales. NO está en GitHub. Solo en el servidor y en cada PC.
src/barberia.sqlite     Base de datos. NO está en GitHub. La real vive SOLO en el servidor.
src/revisar-*.js        Diagnósticos de solo lectura (cuentas de usuario, por qué un día no acepta reservas)
public/admin.html       Panel completo (~450 KB): todas las pestañas, estilos y lógica
public/index.html       Página de reservas de los clientes (~50 KB)
public/sw.js, manifest.json, icono-*.png   App instalable (PWA) para los barberos
public/assets/img/      Logos
pruebas/                Pruebas automáticas contra el servidor real (ver "Pruebas")
start.js                Arranca src/server.js
```

**Cuidado:** `admin.html` e `index.html` son archivos completamente distintos. Ya pasó
una vez que el panel se guardó encima de `index.html`. Si alguna vez pesan lo mismo,
algo está mal: la página de clientes pesa unos 50 KB y el panel unos 450 KB.

### Perfiles del panel

- **superadmin**: Alejandro. Ve todo, maneja la membresía (el cobro mensual del
  sistema a la barbería) y puede bloquear el sistema si la barbería no paga.
- **admin**: el dueño de la barbería. Ve todo menos la membresía.
- **barber**: cada barbero. Ve solo lo suyo.

Se entra con usuario, correo o teléfono, sin importar mayúsculas.

### Pestañas del panel

Resumen, Agenda, Disponibilidad (bloquear horas, horario, bloqueos fijos como el
almuerzo), Clientes, Servicios, Barberos, Caja (ventas del día y cuenta corriente de
los que arriendan silla), Finanzas, Gastos, Reportes, Membresía, Mi perfil, Instalar
app (solo en celular).

### Tablas de la base

appointments, clients, barbers, services, categories, modalities, users, sessions,
settings, ledger (cuenta corriente), arriendo_omitido, consumables, expenses,
membership, membership_payments.

---

## Reglas del código que NO se deben romper

Cada una costó un error real en producción para descubrirla.

**Hora de Chile.** La primera línea útil de `server.js` es
`process.env.TZ = 'America/Santiago'`. Sin ella el servidor (que está en UTC) corta la
caja del día y cobra la membresía con un día de diferencia.

**Rutas públicas y la credencial.** El panel tiene un envoltorio de `fetch` que NO
manda la credencial a `/api/public/*`, EXCEPTO a `/api/public/booked-times`. El
servidor solo entrega el número de cada cita/bloqueo a quien va identificado; sin
eso, liberar una hora bloqueada no funciona. No se debe entregar ese número al público.

**Plata.** El total de una cita sale de `SQL_MONTO`:
`COALESCE(total_cobrado, suma de los precios de sus servicios)`.
- `total_cobrado` se usa para montos escritos a mano (Ingreso Extra).
- `sin_comision = 1` marca un cobro que va completo al barbero: el local no le cobra
  porcentaje. Se respeta en la caja del panel (`renderCaja`) y en el servidor
  (`shop_profit` de `/api/dashboard/today`). Si agregas otro cálculo de comisión,
  tiene que respetarlo también.
- Un "monto extra" se reconoce por no tener servicios y sí tener `total_cobrado`.
  No cuenta como corte.
- Si un barbero crea una cita como "atendida", el servidor la deja como "confirmada"
  (para que nadie se registre ventas solo). Es a propósito.

**Arriendo de silla.** `generarArriendos()` crea un cobro semanal por barbero que
arrienda. Sigue desde el último período ya resuelto (cobrado o quitado a mano),
nunca desde el principio: así cambiar el día de pago no duplica semanas ni revive las
borradas. Cada barbero puede tener su día, su monto y su fecha de inicio; si están
vacíos usa los del local. Las semanas quitadas a mano quedan en `arriendo_omitido`
y se pueden devolver.

**Correos** (Resend). `enviarCorreosDeReserva()` tiene tres tipos:
`nueva` (reserva por la web, con botón para confirmar), `agendada` (desde el panel,
sin botón) y `reagendada` (cambió el día o la hora; muestra la hora vieja tachada).
Solo avisan las citas `pendiente` o `confirmada`; nunca los bloqueos ni los cortes ya
atendidos. Editar una nota no manda correo.

**Datos que escribe la gente.** Todo texto que viene del servidor se muestra con
`escaparHTML()`. Los teléfonos se guardan como `+569 1234 5678` (`telefonoChile`),
los nombres con mayúscula inicial (`nombrePropio`) y los correos limpios
(`correoLimpio` en el servidor, `limpiarCorreo` en las páginas: quita espacios
invisibles de WhatsApp, `mailto:`, "Nombre <correo>", comas finales).

**Estilos que engañan:**
- Hay una regla general `button:hover` que pinta de azul cualquier botón. Para un
  botón con colores propios, la regla tiene que ser más específica
  (por ejemplo `.header-title .mi-boton:hover:not(:disabled)`).
- El tema del superadmin usa `:where(...)` (especificidad cero) a propósito, para no
  pisar los estilos propios de cada botón.
- `.tab-content.active` NO lleva `animation-fill-mode: forwards`: con eso las
  ventanas emergentes dejaban de verse en el celular.
- Las ventanas emergentes se abren con `abrirVentana()` y se cierran con `cerrarVentana()`.

**Caracteres invisibles.** Al escribir expresiones regulares con `\u200b`, `\u00a0`,
etc., escríbelas como texto escapado, nunca con el carácter real pegado. Ya pasó que
el archivo quedó con caracteres invisibles y el servidor no arrancó.

---

## Configuración

`src/config.js` no está en GitHub porque tiene las claves reales (Resend, contraseña
inicial del superadmin, token de WhatsApp). Para trabajar en un equipo nuevo:

```
cp src/config.example.js src/config.js        (Linux / Mac)
copy src\config.example.js src\config.js      (Windows)
```

El `config.js` del servidor ya existe y **nunca se sobreescribe**.

## Correr el sistema en un equipo

```
npm install
node start.js          (o iniciar.bat en Windows)
```

Panel en http://localhost:3000/administracion. Si `sqlite3` no se instala, prueba
`npm install --build-from-source`.

## Pruebas

```
node pruebas/correr.js            todas (unos 150 controles, ~1 minuto)
node pruebas/correr.js correos    solo una: pruebas, horas, nuevas, cuenta, dias, correos, extra
```

Cada prueba levanta el `server.js` real en una carpeta temporal con una base nueva y
una configuración de prueba, y le hace las mismas peticiones que haría el panel. No
toca `src/barberia.sqlite` ni `src/config.js`. Los correos se atrapan (no salen).

**Corre todas antes de entregar cualquier cambio.** Si agregas una función nueva,
agrega su prueba. Si una prueba vieja choca con un cambio pedido a propósito, cambia
la prueba y explícaselo a Alejandro; nunca la borres para que pase.

Lo visual (que un botón se vea, colores, celular vs computador) se revisa abriendo
la página en un navegador, en tamaño celular (390 px de ancho) y computador.

---

## Subir al servidor

Servidor: DigitalOcean, `root@165.22.184.191`, carpeta `~/kos-barber/` (con `public/`
y `src/` igual que aquí), corriendo con pm2 detrás de nginx y Cloudflare.
La base de datos real (`src/barberia.sqlite`) y el `config.js` real viven solo ahí.

### Quién sube y cuándo

- **Sube Claude**, solo después de que Alejandro lo autorice claramente para ese cambio.
- Antes de pedir la autorización: todas las pruebas en verde, revisión en el navegador
  (celular 390 px y computador), y el cambio guardado y subido a GitHub.
- Excepción: si una subida deja el sistema caído o con errores, se **vuelve atrás de
  inmediato** (ver "Volver atrás") y se le explica. No se espera autorización para eso,
  porque hay citas y plata en juego.

### El acceso

- Claude entra con una llave SSH propia (no con la contraseña de root). La llave está
  guardada en la configuración del entorno de Claude, en la variable `KOS_SSH_KEY_B64`
  (la llave privada en base64). **Nunca** se muestra, se copia al chat, se guarda en un
  archivo del proyecto ni se sube a GitHub. Al empezar se escribe en `~/.ssh/kos_deploy`
  con permisos 600, y nada más.
- La huella del servidor (entregada por Alejandro el 7 de octubre de 2026) es:
  `SHA256:y0haQ/rkCq6F5WajOMf1Z2/XQrOrjBnU92RrZeeplBA` (ED25519, `root@kronos-server`).
  Antes de la primera conexión de cada sesión se compara con `ssh-keyscan` y se guarda
  en `~/.ssh/known_hosts`. Si no coincide, o si algún día SSH avisa que la huella
  cambió, **no se sigue**: se le avisa a Alejandro.
- Alejandro puede quitarle el acceso cuando quiera borrando la línea `claude-kos-deploy`
  de `~/.ssh/authorized_keys` en el servidor.

### Pasos de cada subida (en este orden, sin saltarse ninguno)

**1. Revisar que el servidor esté como se espera.** Comparar los archivos que se van a
reemplazar con la versión anterior en GitHub. Si el del servidor es distinto (alguien lo
cambió a mano), **parar** y preguntarle a Alejandro: no se pisa trabajo que no está en git.
Revisar también que `admin.html` pese unos 450 KB e `index.html` unos 50 KB, en el
servidor y en lo que se va a subir.

**2. Respaldo (siempre primero).** Una carpeta nueva por subida, con fecha Y hora, para
no pisar un respaldo anterior del mismo día:

```
ssh root@165.22.184.191 "pm2 stop all && R=~/respaldos/\$(TZ=America/Santiago date +%Y-%m-%d_%H%M) && mkdir -p \$R && cp -a ~/kos-barber/public ~/kos-barber/src \$R/ && pm2 start all && ls -la \$R/src/"
```

(La hora va con la de Chile, y el `\$` hace que la calcule el servidor, no este equipo.)
Detiene el sistema unos dos segundos para que la base se copie entera. Confirmar en la
salida que el respaldo tiene `barberia.sqlite` y `config.js` con tamaño mayor a cero, y
que pm2 volvió a quedar `online`. Si algo de eso falla, **no se sube nada**.

**3. Subir solo los archivos que cambiaron**, primero con nombre temporal y después
renombrándolo, para que nadie cargue un archivo a medio copiar:

```
scp public/admin.html root@165.22.184.191:~/kos-barber/public/admin.html.nuevo
ssh root@165.22.184.191 "mv ~/kos-barber/public/admin.html.nuevo ~/kos-barber/public/admin.html"
```

**Nunca** se sube `config.js`, una base de datos (`*.sqlite`), `node_modules` ni la
carpeta `pruebas/`.

**4. Reiniciar** (solo si cambió `server.js`):

```
ssh root@165.22.184.191 "pm2 restart all && pm2 logs --lines 20 --nostream"
```

**5. Revisar que quedó funcionando:** `pm2 status` en `online`, sin errores nuevos en los
registros, y que https://kosbarberstudio.cl/agenda y https://kosbarberstudio.cl/administracion
respondan. Revisar también que el archivo subido en el servidor sea idéntico al de GitHub.

**6. Dejar registro** en el servidor, en `~/respaldos/registro.txt`: fecha y hora, carpeta
del respaldo, commit de GitHub y archivos subidos. Así siempre se sabe qué versión está
corriendo.

### Volver atrás

Se devuelven **solo los archivos de código que se subieron**, nunca la base de datos:
la base del respaldo no tiene las citas y ventas que llegaron después, así que restaurarla
borraría datos reales. Ejemplo (cambiar la carpeta por la del respaldo de esa subida):

```
ssh root@165.22.184.191 "cp -a ~/respaldos/2026-10-07_1530/public/admin.html ~/kos-barber/public/ && cp -a ~/respaldos/2026-10-07_1530/src/server.js ~/kos-barber/src/ && pm2 restart all"
```

Restaurar `barberia.sqlite` desde un respaldo solo con autorización expresa de Alejandro,
y explicándole antes qué datos se perderían.

### Si Claude no puede conectarse

Si falta la llave o la red no deja pasar, se le dice a Alejandro y se le entregan los
mismos pasos como comandos para PowerShell, como antes (desde `C:\Users\ByThe\kos-barber`,
con `git pull` y `scp public\admin.html root@165.22.184.191:~/kos-barber/public/`).
Él entra con su contraseña.

---

## Pendientes conocidos (no hechos)

- Dos clientes que reservan la misma hora en el mismo segundo podrían quedar los dos.
  Es muy improbable y no se ha arreglado.
- Cambiar la contraseña del admin en producción si aún es la inicial.
- Opcional, conversado: que el calendario se abra tocando cualquier parte del campo
  de fecha (hoy se abre con el ícono del calendario, que es blanco y grande).
- Opcional: limitar a admin la casilla "completo al barbero" del Ingreso Extra
  (hoy la puede marcar cualquier perfil).
