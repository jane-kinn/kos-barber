// Para las pruebas: verifica un correo igual que un cliente real.
// Pide el código, lo lee del buzón de prueba (los correos se atrapan, no salen)
// y lo escribe. Devuelve el token que la página guarda en el celular.
module.exports = async function tokenDeCorreo(base, correo, cabeceras = {}) {
    const buzon = base.replace(/:(\d+)$/, (m, puerto) => ':' + (Number(puerto) + 1000));
    const pedir = await fetch(base + '/api/public/correo/codigo', {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...cabeceras }, body: JSON.stringify({ email: correo })
    });
    const pedido = await pedir.json();
    if (!pedido.success) throw new Error('No se pudo pedir el código: ' + JSON.stringify(pedido));
    let codigo = null;
    for (let i = 0; i < 20 && !codigo; i++) {
        await new Promise(r => setTimeout(r, 100));
        const correos = await (await fetch(buzon)).json();
        const suyo = correos.filter(c => c.to === pedido.correo && /^\d{6} es tu código/.test(c.subject)).pop();
        if (suyo) codigo = suyo.subject.slice(0, 6);
    }
    if (!codigo) throw new Error('No llegó el código a ' + pedido.correo);
    const verif = await (await fetch(base + '/api/public/correo/verificar', {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...cabeceras }, body: JSON.stringify({ email: correo, codigo })
    })).json();
    if (!verif.success) throw new Error('No se pudo verificar: ' + JSON.stringify(verif));
    return verif.token;
};
