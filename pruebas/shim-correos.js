// Atrapa los correos en vez de enviarlos. El buzon queda en el puerto del
// servidor + 1000, para que dos pruebas seguidas no se pisen el buzon.
const Module = require('module');
const http = require('http');
const buzon = [];

const cargarOriginal = Module._load;
Module._load = function (pedido) {
    if (pedido === 'resend') {
        return {
            Resend: class {
                constructor() {
                    this.emails = {
                        send: async (m) => {
                            buzon.push({ to: m.to, subject: m.subject, html: m.html });
                            return { id: 'prueba' };
                        }
                    };
                }
            }
        };
    }
    return cargarOriginal.apply(this, arguments);
};

http.createServer((req, res) => {
    if (req.method === 'DELETE') buzon.length = 0;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(req.method === 'DELETE' ? { ok: true } : buzon));
}).listen(Number(process.env.PORT || 4071) + 1000);
