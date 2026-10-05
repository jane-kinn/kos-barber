// Atrapa los correos en vez de enviarlos. El buzon queda en el puerto del
// servidor + 1000, para que dos pruebas seguidas no se pisen el buzon.
const Module = require('module');
const http = require('http');
const buzon = [];

// Lo que el servidor anota sobre los correos, para revisarlo desde las pruebas
const registro = [];
for (const tipo of ['log', 'error']) {
    const original = console[tipo];
    console[tipo] = (...a) => {
        const linea = a.join(' ');
        if (/correo/i.test(linea)) registro.push(linea);
        original.apply(console, a);
    };
}

const cargarOriginal = Module._load;
Module._load = function (pedido) {
    if (pedido === 'resend') {
        return {
            Resend: class {
                constructor() {
                    this.emails = {
                        // Igual que Resend de verdad: si rechaza el correo NO lanza
                        // un error, lo devuelve en la respuesta. Una dirección que
                        // contenga "rechazado" simula ese caso.
                        send: async (m) => {
                            if (/rechazado/.test(String(m.to))) {
                                return { data: null, error: { name: 'validation_error', message: 'Invalid `to` field.' } };
                            }
                            buzon.push({ to: m.to, subject: m.subject, html: m.html });
                            return { data: { id: 'prueba' }, error: null };
                        }
                    };
                }
            }
        };
    }
    return cargarOriginal.apply(this, arguments);
};

http.createServer((req, res) => {
    if (req.method === 'DELETE') { buzon.length = 0; registro.length = 0; }
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/registro') return res.end(JSON.stringify(registro));
    res.end(JSON.stringify(req.method === 'DELETE' ? { ok: true } : buzon));
}).listen(Number(process.env.PORT || 4071) + 1000);
