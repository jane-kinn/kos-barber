/* =====================================================================
   K-OS Barber Studio — Service Worker
   ---------------------------------------------------------------------
   Es lo que permite instalar el panel como aplicación.

   REGLA IMPORTANTE: primero SIEMPRE se pide al servidor.
   La copia guardada solo se usa si el celular se quedó sin internet.
   Así nunca se ve una versión vieja del panel cuando subimos cambios.

   Los datos (/api/...) NUNCA se guardan: horas, clientes y dinero
   se piden en vivo siempre.
   ===================================================================== */

const VERSION = 'kos-panel-v1';

const ESENCIALES = [
    '/administracion',
    '/manifest.json',
    '/icono-192.png',
    '/icono-512.png'
];

// --- Instalación: se guarda una copia mínima para modo sin internet ---
self.addEventListener('install', (evento) => {
    self.skipWaiting();
    evento.waitUntil(
        caches.open(VERSION)
            .then(c => Promise.allSettled(ESENCIALES.map(u => c.add(u))))
            .catch(() => null)
    );
});

// --- Activación: se borran las copias de versiones anteriores ---
self.addEventListener('activate', (evento) => {
    evento.waitUntil(
        caches.keys()
            .then(claves => Promise.all(
                claves.filter(k => k !== VERSION).map(k => caches.delete(k))
            ))
            .then(() => self.clients.claim())
    );
});

// --- Cada petición del panel ---
self.addEventListener('fetch', (evento) => {
    const pedido = evento.request;

    // Solo lecturas normales
    if (pedido.method !== 'GET') return;

    let url;
    try { url = new URL(pedido.url); } catch (e) { return; }

    // Nada de otros dominios (fuentes de Google, etc.)
    if (url.origin !== self.location.origin) return;

    // Los datos del negocio jamás se guardan
    if (url.pathname.startsWith('/api')) return;

    evento.respondWith(
        fetch(pedido)
            .then(respuesta => {
                if (respuesta && respuesta.ok && respuesta.type === 'basic') {
                    const copia = respuesta.clone();
                    caches.open(VERSION).then(c => c.put(pedido, copia)).catch(() => null);
                }
                return respuesta;
            })
            .catch(() => caches.match(pedido).then(guardada => {
                if (guardada) return guardada;
                // Si se pedía una página y no hay internet, se muestra el panel guardado
                if (pedido.mode === 'navigate') return caches.match('/administracion');
                return new Response('Sin conexión', {
                    status: 503,
                    headers: { 'Content-Type': 'text/plain; charset=utf-8' }
                });
            }))
    );
});

// --- Permite que el panel fuerce la actualización del service worker ---
self.addEventListener('message', (evento) => {
    if (evento.data === 'actualizar-ya') self.skipWaiting();
});
