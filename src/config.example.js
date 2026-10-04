// =====================================================================
//  PLANTILLA DE CONFIGURACIÓN — config.example.js
//  ---------------------------------------------------------------
//  Este archivo SÍ está en GitHub y NO tiene claves reales.
//  Para usar el sistema se copia como config.js y se completan las claves:
//
//      copy src\config.example.js src\config.js      (Windows)
//      cp src/config.example.js src/config.js          (Linux / Mac)
//
//  El config.js de verdad NUNCA se sube a GitHub (está en .gitignore).
//  El del servidor ya existe en ~/kos-barber/src/config.js y no se toca.
// =====================================================================

module.exports = {

    // --- NOMBRE DEL LOCAL (aparece en los correos) ---
    NOMBRE_LOCAL: 'K-OS Barber Studio',

    // --- CLAVE DE LA API DE RESEND (para enviar correos) ---
    // Pega aquí la clave NUEVA que generes en resend.com
    RESEND_API_KEY: 'PEGA_AQUI_TU_CLAVE_DE_RESEND',

    // --- CORREO DESDE EL QUE SE ENVÍAN LAS RESERVAS ---
    CORREO_REMITENTE: 'K-OS Barber Studio <reservas@kosbarberstudio.cl>',

    // --- DIRECCIÓN PÚBLICA DEL SITIO ---
    // Es la dirección a la que apunta el botón "Confirmar mi cita" del correo.
    // En internet:            'https://kosbarberstudio.cl'
    // Probando en tu equipo:  'http://localhost:3000'
    URL_PUBLICA: 'https://kosbarberstudio.cl',

    // --- CLAVE DEL SUPERADMIN ---
    // Solo se usa la PRIMERA vez, cuando el usuario aún no existe.
    // Después de eso se cambia desde el panel y este valor se ignora.
    SUPERADMIN_PASSWORD: 'cambia-esta-clave',

    // --- TOKEN DEL WEBHOOK DE WHATSAPP ---
    WHATSAPP_VERIFY_TOKEN: 'cambia-este-token',

    // --- PUERTO DEL SERVIDOR ---
    PORT: 3000,

    // =================================================================
    //  HORARIO DE ATENCIÓN
    // =================================================================

    // Días que abre el local. 0=Domingo, 1=Lunes ... 6=Sábado
    // Actualmente: lunes a sábado.
    DIAS_ABIERTOS: [1, 2, 3, 4, 5, 6],

    // Primera hora a la que se puede agendar
    PRIMERA_HORA: '10:00',

    // Última hora a la que se puede AGENDAR (no es la hora de cierre).
    // Con '19:00' significa que la última cita puede comenzar a las 19:00.
    ULTIMA_HORA: '19:00',

    // Minutos mínimos de antelación para reservar desde la web
    ANTELACION_MINIMA_MIN: 90,

    // Minutos los cuales salta la encuesta a los barberos
    MINUTOS_ANTES_DE_CERRAR: 10,

    // Máximo de reservas que un mismo cliente puede tomar en un día
    MAX_RESERVAS_POR_DIA: 2,

    // Cantidad de inasistencias antes de bloquear a un cliente
    STRIKES_PARA_BLOQUEO: 3
};
