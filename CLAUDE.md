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
   servidor la haces tú con la receta de GitHub (respaldo incluido), siguiendo
   "Subir al servidor" más abajo.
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

src/fidelizacion.js     Tarjeta de fidelización. Ver su sección más abajo.
src/fidelizacion.sqlite Su propia base. NO está en GitHub. Vive solo en el servidor.
public/fidelizacion/    Sus páginas: cliente.html, panel.html y qrcode.js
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
almuerzo; el barbero la ve como "Mi Disponibilidad"), Tarjetas de Fidelidad (el barbero:
"Mi Tarjeta de Fidelidad"), Clientes, Servicios, Barberos, Caja (ventas del día y cuenta corriente de
los que arriendan silla), Finanzas, Gastos, Reportes, Membresía, Mi perfil, Instalar
app (solo en celular).

### Tablas de la base

appointments, clients, barbers, services, categories, modalities, users, sessions,
settings, ledger (cuenta corriente), arriendo_omitido, consumables, expenses,
membership, membership_payments, lista_negra, correo_codigos, correos_verificados.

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

**Lista negra estricta** (octubre 2026). Bloquear a un cliente deja en `lista_negra` su
**teléfono** (últimos 8 dígitos, `claveTelefono`) y su **correo** (`claveCorreo`:
minúsculas, sin "+algo", y en Gmail sin puntos). Al reservar por la web basta con que
coincida UNO de los dos; si coincide uno y el otro es nuevo, el nuevo también queda
bloqueado ("contagio"). Se bloquea por 3 inasistencias (`sincronizarListaNegra`), por el
admin (pestaña Clientes, con motivo) o por un barbero desde una cita suya
(`/api/appointments/:id/bloquear-cliente`, con motivo, y puede cancelar sus horas que
vienen). **Solo el admin desbloquea**; si un dato también es de otro cliente bloqueado,
sigue bloqueado y se le avisa. El mensaje al cliente nunca dice el motivo.

**Correo verificado antes de reservar** (octubre 2026). La reserva web exige
`email_token`: el cliente pide un código de 6 números (`/api/public/correo/codigo`, vence
en 10 min, máx. 5 por hora y 1 cada 45 s por correo, 20 por hora por conexión) y lo escribe
en la página (`/api/public/correo/verificar`, máx. 5 intentos). El celular recuerda el
correo verificado 90 días (`kos_correos_verificados` en localStorage). Se rechazan los
correos temporales (`DOMINIOS_DESECHABLES`). Un bloqueado no recibe código. Sin clave de
Resend (PC de pruebas) no se exige. Las reservas desde el panel no piden código.

**Caracteres invisibles.** Al escribir expresiones regulares con `\u200b`, `\u00a0`,
etc., escríbelas como texto escapado, nunca con el carácter real pegado. Ya pasó que
el archivo quedó con caracteres invisibles y el servidor no arrancó.

---

## Tarjeta de fidelización (octubre 2026; dejó de ser prueba piloto el 11 de octubre)

Tarjeta de sellos para los clientes, inspirada en XB Wallet pero gratis (sin Apple ni
Google Wallet: es una página que el cliente guarda en la pantalla de inicio).

- `kosbarberstudio.cl/tarjetakos`: inscripción con el QR general del local.
  `/tarjetakos/kevin`: QR personal de cada barbero (el nombre del enlace es estable: el
  primer nombre es del barbero más antiguo que lo tiene; a otro con el mismo nombre se le
  pone el nombre completo). `/tarjetakos/t/<token>`: el enlace personal de cada cliente.
- El equipo la maneja dentro de la administración: pestaña **Tarjetas de Fidelidad**
  (admin) / **Mi Tarjeta de Fidelidad** (barbero). Es `public/fidelizacion/panel.html`
  incrustado en `admin.html` (servido en `/administracion/tarjetas`, misma sesión).
  Pestañas: Clientes, Premios, Premios entregados, Resumen y Ajustes.
- Las direcciones de la prueba piloto (`/pruebapiloto`, `/pruebapiloto/t/...`) llevan solas
  a las nuevas, para que nadie pierda su tarjeta guardada (acordado con Alejandro). El
  panel viejo `/pruebapiloto/panel` ya no existe.

**Separada de la agenda a propósito**, para poder borrarla limpio si no se sigue:
- Todo está en `src/fidelizacion.js`, `public/fidelizacion/` y su propia base
  `src/fidelizacion.sqlite`. De la base de la agenda **solo lee** clientes y citas;
  nunca escribe ahí.
- La conecta una sola línea (con `try/catch`) al final de `server.js`. Si se borra
  `fidelizacion.js`, la agenda sigue funcionando y esa línea solo anota un aviso.
- Para quitarla: borrar esa línea de `server.js`, `src/fidelizacion.js`,
  `public/fidelizacion/` y `src/fidelizacion.sqlite`, sacar la prueba
  `fidelizacion` de `pruebas/correr.js` y la pestaña `tab-fidelidad` de `admin.html`.
- No toques `admin.html` ni `index.html` por la tarjeta sin que Alejandro lo pida.

**Reglas acordadas con Alejandro (no cambiarlas sin preguntarle; varias son plata):**
- 5 cortes y el 6º con premio (la cantidad se cambia en Ajustes).
- **Cada barbero elige y cambia su propio premio** (pestaña Premios): corte gratis, % de
  descuento o un producto con su valor. El admin puede cambiar el de cualquiera. Si un
  barbero no eligió, da el "premio del local" de Ajustes (y lo paga él igual).
- **Dos tipos de tarjeta, según el QR con que se inscribe el cliente** (el cliente no elige;
  acordado el 11 de octubre de 2026, reemplazó al selector global de "modo"):
  - **De la barbería** (QR general `/tarjetakos`, y SIEMPRE la de un invitado con código,
    aunque venga con el QR de un barbero, para no amarrarlo a uno que quizás no le
    acomode): los sellos se juntan con cualquier barbero; el premio es el del local
    (Ajustes: gratis, % o producto con valor) y **lo paga el local**.
  - **Pasa sola a un barbero**: cuando el cliente cumple 3 cortes (días distintos, se
    cambia en Ajustes) con un mismo barbero, la tarjeta pasa a ser de ese barbero
    **con los sellos que ya tenía**. Desde el día siguiente solo suman los cortes con él.
  - **De un barbero** (su QR personal `/tarjetakos/kevin`, en la pestaña Premios; también
    acepta el formato viejo `?barbero=ID` de los QR de la prueba piloto):
    solo suman los cortes con él, el premio es el suyo, **lo paga él** y solo se usa en
    un corte con él. La tarjeta muestra "Tarjeta con Kevin".
  - **Solo el admin cambia el tipo** de una tarjeta (ficha del cliente): automática, de la
    barbería fija (nunca pasa a un barbero) o con un barbero. Vale desde ese día: cada
    corte se cuenta con la regla que tenía la tarjeta ese día, así no se pierden sellos.
    Se guarda en `fid_tarjetas.periodos` (JSON con cada tipo y desde cuándo).
  - Las tarjetas que existían antes de este cambio quedaron con todo lo anterior contado
    como "de la barbería", y la regla de pasar a un barbero corre desde el día en que se
    subió el cambio.
- Los sellos se cuentan solos, nunca se guardan: una cita **atendida** con al menos un
  servicio del listado = 1 sello, desde el día de la inscripción, máximo 1 por día. Los
  montos extra no cuentan. El cliente se reconoce por su teléfono (últimos 8 dígitos).
- **Faltar a una cita** ("no asistió") descuenta 1 sello, aunque le quite el premio listo
  (acordado con Alejandro). Sin sellos, solo queda el strike de la agenda: nunca baja de
  cero ni se cobra después. Todo se recorre en orden de fecha.
- **Lista negra = tarjeta anulada.** Si el teléfono o el correo de la tarjeta está en la
  lista negra de la agenda, la tarjeta se anula (`fid_bloqueos`, por teléfono): no suma,
  no usa premios, no recibe avisos y no se puede sacar otra, aunque después lo
  desbloqueen en la agenda. Solo el admin la vuelve a permitir desde la ficha (parte de
  cero desde ese día) o la anula a mano. Si lo vuelven a bloquear después, se anula de nuevo.
  Los premios ya entregados siguen en el reporte.
- La cita donde se usa el beneficio **no suma sello**, y el beneficio no se puede usar
  en el corte que completa la tarjeta (es para el siguiente).
- **Quién paga el premio** queda anotado en cada canje (`fid_canjes.paga`): el barbero de la
  tarjeta, o el local en las tarjetas de la barbería (los canjes antiguos, sin ese dato,
  los pagó el barbero). Gratis: se paga el corte; descuento: la diferencia; producto: su
  valor declarado (el cliente paga su corte normal). La caja de la agenda NO se modifica:
  "Premios entregados" muestra cuánto paga cada barbero y cuánto el local en el mes, y lo
  del barbero se le descuenta a mano.
- Un barbero solo aplica el beneficio en sus propias citas de hoy; el admin, en las de
  los últimos 7 días, y es el único que puede deshacerlo, borrar tarjetas y cambiar Ajustes.
- Referidos: gana **un sello el que invitó**, cuando su amigo es cliente nuevo (sin
  cortes atendidos antes de inscribirse) y hace su primer corte. El amigo no gana nada
  extra. Si la tarjeta del que invitó es de un barbero, el sello solo cuenta cuando el
  primer corte del amigo es con ese barbero (si no, lo pagaría un barbero que no ganó al
  cliente).
- Un teléfono = una tarjeta. Si alguien escribe un teléfono que ya tiene tarjeta, no se
  le muestra: se le reenvía al correo de ese cliente.
- Recordatorios por correo (Resend): parten **apagados**, se encienden en Ajustes, y
  solo van a quien marcó la casilla de avisos. Una vez al día desde las 11:00, uno por
  cliente, nunca el mismo dos veces, y cada correo trae para darse de baja.
- El "ya toca corte" **aprende cada cuánto viene cada cliente** (mediana de sus últimos
  intervalos entre cortes, entre 7 y 90 días) y avisa cuando lleva esa cantidad más un
  margen (3 días por defecto, Ajustes). Sin historial, usa los días fijos (30). No se
  manda si ya tiene una hora tomada. Tono juguetón ("¿y ese pelo?").
- **No se pide la ubicación del cliente.** Se conversó un aviso al pasar por afuera del
  local, pero una página web no puede saber dónde está el celular si no está abierta, y
  exigir la ubicación espantaría clientes y choca con la ley de datos personales. Lo
  equivalente de verdad es la tarjeta en Apple Wallet (cuenta de Apple pagada): queda
  como idea para cuando la barbería quiera pagarla.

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
node pruebas/correr.js            todas (unos 240 controles, ~1 minuto)
node pruebas/correr.js correos    solo una: pruebas, horas, nuevas, cuenta, dias, correos, extra, fidelizacion, seguridad
```

Cada prueba levanta el `server.js` real en una carpeta temporal con una base nueva y
una configuración de prueba, y le hace las mismas peticiones que haría el panel. No
toca `src/barberia.sqlite` ni `src/config.js`. Los correos se atrapan (no salen).
Las reservas web de las pruebas verifican el correo igual que un cliente, con
`pruebas/verificar-correo.js` (lee el código del buzón de prueba).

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
  inmediato** y se le explica. No se espera autorización para eso, porque hay citas y
  plata en juego. (La receta ya lo hace sola; ver abajo.)

### Cómo se sube: la receta de GitHub

Las sesiones de Claude en la nube no pueden conectarse por SSH (solo salen por web), así
que la subida la hace **GitHub Actions** con la receta
`.github/workflows/subir-al-servidor.yml`, que corre `.github/scripts/subir.sh`.
Claude la echa a andar con la herramienta de GitHub (`actions_run_trigger`, método
`run_workflow`, `workflow_id: subir-al-servidor.yml`, `ref: main`) y lee el resultado
(`actions_list` / `get_job_logs`). La receta **nunca** corre sola al guardar cambios.

Tiene tres modos (`modo`), más `archivos` (separados por espacio) y `respaldo`:

- **`revisar`**: solo mira. Estado de pm2, espacio en disco, últimos respaldos y subidas,
  y si los archivos del servidor coinciden con alguna versión de GitHub. No cambia nada.
  Úsalo antes de pedir autorización, para saber qué hay en el servidor.
- **`subir`**: solo desde la rama `main`. Hace, en orden y sin saltarse nada:
  1. Corre todas las pruebas automáticas. Si una falla, no sigue.
  2. Revisa la lista: solo acepta `public/...`, `src/server.js`, `src/fidelizacion.js` y
     `src/revisar-*.js`.
     **Nunca** `config.js`, bases de datos, `node_modules` ni `pruebas/`.
  3. Revisa tamaños: `admin.html` entre 300 y 900 KB, `index.html` entre 20 y 200 KB, y
     que no sean el mismo archivo.
  4. Compara cada archivo del servidor con las versiones de GitHub (también aceptando
     saltos de línea de Windows). **Para** sin tocar nada, y hay que preguntarle a
     Alejandro, si alguno no coincide con ninguna versión (alguien lo cambió a mano) o
     si es una versión que está en otra rama y no en `main` (subir lo de `main`
     borraría ese cambio que ya está funcionando).
  5. Revisa que la agenda y el panel respondan ANTES de subir; si no, para.
  6. Respaldo: detiene pm2 unos segundos, copia `public/` y `src/` completos a
     `~/respaldos/AAAA-MM-DD_HHMMSS` (hora de Chile), vuelve a encender pm2 pase lo que
     pase, y confirma que el respaldo trae `barberia.sqlite` y `config.js` y que pm2
     quedó `online`. Si algo falla, no sube nada.
  7. Sube cada archivo con nombre temporal (`.nuevo`), confirma que llegó idéntico, y
     recién ahí los reemplaza todos.
  8. Si cambió `src/server.js` o `src/fidelizacion.js`, reinicia pm2 y muestra los
     últimos registros (los dos se cargan al arrancar).
  9. Comprueba: pm2 `online`, https://kosbarberstudio.cl/agenda y `/administracion`
     responden (y `/tarjetakos` si se subió `src/fidelizacion.js`), y lo del servidor
     es idéntico a GitHub.
  10. Si la comprobación falla, **vuelve atrás sola**: devuelve solo los archivos subidos
      desde el respaldo recién hecho (nunca la base de datos), reinicia si hace falta y
      vuelve a comprobar.
  11. Deja registro en `~/respaldos/registro.txt` (fecha, respaldo, commit, archivos y
      enlace a la ejecución).
- **`volver_atras`**: devuelve los `archivos` indicados desde la carpeta `respaldo`
  (ej: `2026-10-09_153012`). Antes respalda lo que hay ahora, así que también se puede
  deshacer. Nunca devuelve la base de datos.

### Pasos de Claude en cada subida

1. Cambio terminado, probado y subido a GitHub en la rama de trabajo.
2. Correr `revisar` con los archivos que cambiaron, para ver qué hay en el servidor.
3. Pedirle autorización a Alejandro (qué cambió, qué archivos, si se reinicia).
4. Con la autorización: pasar el cambio a `main` y correr `subir` con esos archivos.
5. Leer el resultado completo y contárselo: carpeta del respaldo, qué se subió, la
   comprobación, y que para volver atrás basta con que lo pida (`volver_atras`).
6. Si la receta se detuvo o volvió atrás, explicarle por qué con palabras simples. No
   reintentar a ciegas.

### El acceso

- La llave SSH `claude-kos-deploy` está guardada como secreto de GitHub
  (`KOS_SSH_KEY_B64`, en Settings > Secrets and variables > Actions). Nadie la puede
  volver a ver, ni Claude. La receta la usa y la borra al terminar. **Nunca** se pide
  ni se pega en el chat.
- La huella del servidor (entregada por Alejandro el 7 de octubre de 2026) es
  `SHA256:y0haQ/rkCq6F5WajOMf1Z2/XQrOrjBnU92RrZeeplBA` (ED25519, `root@kronos-server`).
  La receta la compara antes de conectarse. Si no coincide, **no sigue**: avisar a
  Alejandro y no tocar la receta para "hacerla pasar".
- Alejandro puede quitar el acceso cuando quiera borrando la línea `claude-kos-deploy`
  de `~/.ssh/authorized_keys` en el servidor, o borrando el secreto en GitHub.

### Volver atrás a mano (regla)

Se devuelven **solo los archivos de código**, nunca la base de datos: la base del
respaldo no tiene las citas y ventas que llegaron después, así que restaurarla borraría
datos reales. Restaurar `barberia.sqlite` desde un respaldo solo con autorización
expresa de Alejandro, explicándole antes qué datos se perderían.

### Si la receta no funciona

Se le dice a Alejandro y se le entregan los pasos como comandos para PowerShell, como
antes (él entra con su contraseña), desde `C:\Users\ByThe\kos-barber`:

```
ssh root@165.22.184.191 "pm2 stop all && R=~/respaldos/\$(TZ=America/Santiago date +%Y-%m-%d_%H%M%S) && mkdir -p \$R && cp -a ~/kos-barber/public ~/kos-barber/src \$R/ ; pm2 start all && ls -la \$R/src/"
git pull
scp public\admin.html root@165.22.184.191:~/kos-barber/public/
ssh root@165.22.184.191 "pm2 restart all && pm2 logs --lines 20 --nostream"     (solo si cambió server.js)
```

---

## Pendientes conocidos (no hechos)

- Dos clientes que reservan la misma hora en el mismo segundo podrían quedar los dos.
  Es muy improbable y no se ha arreglado.
- Cambiar la contraseña del admin en producción si aún es la inicial.
- Opcional, conversado: que el calendario se abra tocando cualquier parte del campo
  de fecha (hoy se abre con el ícono del calendario, que es blanco y grande).
- Opcional: limitar a admin la casilla "completo al barbero" del Ingreso Extra
  (hoy la puede marcar cualquier perfil).
