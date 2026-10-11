#!/usr/bin/env bash
# =====================================================================
#  SUBIR AL SERVIDOR
#  ---------------------------------------------------------------
#  Lo corre GitHub Actions (.github/workflows/subir-al-servidor.yml),
#  nunca a mano. Sigue "Subir al servidor" del CLAUDE.md al pie de la
#  letra:  revisar -> respaldo -> subir -> reiniciar (si cambió
#  server.js) -> comprobar -> registro.  Si la comprobación falla,
#  devuelve solo los archivos subidos (nunca la base de datos).
#
#  Recibe:
#    MODO        revisar | subir | volver_atras
#    ARCHIVOS    rutas separadas por espacio, ej: "public/admin.html src/server.js"
#    RESPALDO    solo para volver_atras: carpeta de ~/respaldos, ej: 2026-10-09_153012
#    SERVIDOR    usuario@ip
#    SSH_OPTS    opciones de ssh (llave y huella ya verificadas por el paso anterior)
#    URL_PUBLICA https://kosbarberstudio.cl
#
#  Todas las rutas del servidor son relativas a la carpeta de inicio (~),
#  igual que en el CLAUDE.md: kos-barber/... y respaldos/...
# =====================================================================
set -euo pipefail
set -f   # sin comodines: los nombres de archivo se usan tal cual

MODO="${MODO:-revisar}"
ARCHIVOS="${ARCHIVOS:-}"
RESPALDO="${RESPALDO:-}"
URL_PUBLICA="${URL_PUBLICA:-https://kosbarberstudio.cl}"
: "${SERVIDOR:?falta SERVIDOR}"
read -r -a OPCIONES <<< "${SSH_OPTS:-}"
COMMIT="$(git rev-parse --short HEAD)"
RAMA="${GITHUB_REF:-}"
EJECUCION="${GITHUB_SERVER_URL:-}/${GITHUB_REPOSITORY:-}/actions/runs/${GITHUB_RUN_ID:-local}"
RESUMEN="${GITHUB_STEP_SUMMARY:-/dev/null}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

remoto() { ssh "${OPCIONES[@]}" "$SERVIDOR" "$@"; }
bajar()  { scp -q "${OPCIONES[@]}" "$SERVIDOR:$1" "$2"; }
mandar() { scp -q "${OPCIONES[@]}" "$1" "$SERVIDOR:$2"; }
info()   { echo "$*"; echo "$*" >> "$RESUMEN"; }
parar()  { info ""; info "**DETENIDO:** $*"; exit 1; }

# ---------------------------------------------------------------------
#  Revisiones
# ---------------------------------------------------------------------

# Solo se aceptan archivos de código. Nunca config.js, bases de datos,
# node_modules ni las pruebas.
validar_lista() {
    read -r -a LISTA <<< "$ARCHIVOS"
    [ "${#LISTA[@]}" -gt 0 ] || parar "no se indicó qué archivos."
    local f
    for f in "${LISTA[@]}"; do
        case "$f" in
            *..*|*config.js|*.sqlite*|*.db|node_modules/*|pruebas/*) parar "archivo no permitido: $f" ;;
        esac
        [[ "$f" =~ ^(public/[A-Za-z0-9._/-]+|src/server\.js|src/fidelizacion\.js|src/revisar-[a-z-]+\.js)$ ]] \
            || parar "archivo no permitido: $f"
    done
}

# admin.html (~450 KB) e index.html (~50 KB) no se pueden confundir:
# ya pasó una vez que el panel se guardó encima de la página de clientes.
tamano_ok() {
    local n; n=$(wc -c < "$2")
    case "$1" in
        public/admin.html) [ "$n" -ge 300000 ] && [ "$n" -le 900000 ] ;;
        public/index.html) [ "$n" -ge 20000 ] && [ "$n" -le 200000 ] ;;
        *) [ "$n" -gt 0 ] ;;
    esac
}

# Busca el archivo del servidor entre las versiones guardadas en GitHub:
# $3 = HEAD (solo la historia de esta rama) o --all (todas las ramas).
# Los archivos de texto se comparan también sin los saltos de línea de Windows,
# porque antes se subían desde el PC de Alejandro.
version_en_git() {
    local h hsin c b
    h=$(git hash-object "$2")
    case "$1" in
        *.html|*.js|*.json|*.css|*.txt|*.md) hsin=$(tr -d '\r' < "$2" | git hash-object --stdin) ;;
        *) hsin="$h" ;;
    esac
    for c in $(git log "$3" --format=%H -- "$1"); do
        b=$(git rev-parse -q --verify "$c:$1" 2>/dev/null) || continue
        if [ "$b" = "$h" ] || [ "$b" = "$hsin" ]; then echo "$c"; return 0; fi
    done
    return 0
}

# Compara cada archivo del servidor con GitHub. Deja en DISTINTOS los que:
#  - no coinciden con ninguna versión (alguien los cambió a mano),
#  - coinciden con una versión que está en OTRA rama y no en esta (subir lo de
#    esta rama borraría ese cambio que ya está funcionando), o
#  - pesan raro.
comparar_con_git() {
    DISTINTOS=""
    local f c
    info ""
    info "### Archivos del servidor comparados con GitHub"
    for f in "${LISTA[@]}"; do
        if remoto "test -f 'kos-barber/$f'"; then
            bajar "kos-barber/$f" "$TMP/servidor"
            c=$(version_en_git "$f" "$TMP/servidor" HEAD)
            if [ -n "$c" ]; then
                info "- $f: igual a la versión ${c:0:7} ($(git log -1 --format=%s "$c" | cut -c1-70))"
                if [ -f "$f" ] && [ "$(git hash-object "$f")" = "$(git rev-parse "$c:$f")" ]; then
                    info "  (ya es la misma versión que hay en esta rama)"
                fi
            else
                c=$(version_en_git "$f" "$TMP/servidor" --all)
                if [ -n "$c" ]; then
                    info "- $f: **es la versión ${c:0:7} ($(git log -1 --format=%s "$c" | cut -c1-70)), que está en otra rama ($(git branch -r --contains "$c" | head -1 | xargs)) y NO en esta. Subir lo de esta rama borraría ese cambio.**"
                else
                    info "- $f: **DISTINTO a todas las versiones guardadas en GitHub**"
                fi
                DISTINTOS="$DISTINTOS $f"
            fi
            if ! tamano_ok "$f" "$TMP/servidor"; then
                info "- $f: **tamaño raro en el servidor** ($(wc -c < "$TMP/servidor") bytes)"
                DISTINTOS="$DISTINTOS $f"
            fi
        else
            info "- $f: no existe en el servidor (sería nuevo)"
        fi
    done
}

# Todos los procesos de pm2 en "online"
pm2_ok() {
    remoto 'pm2 jlist' 2>/dev/null > "$TMP/pm2.json" || return 1
    node -e '
        const s = require("fs").readFileSync(process.argv[1], "utf8");
        const l = JSON.parse(s.slice(s.indexOf("[")));
        l.forEach(p => console.log(`  pm2: ${p.name} -> ${p.pm2_env.status} (reinicios: ${p.pm2_env.restart_time})`));
        process.exit(l.length && l.every(p => p.pm2_env.status === "online") ? 0 : 1);
    ' "$TMP/pm2.json" | tee -a "$RESUMEN"
}

# La agenda y el panel responden desde internet
web_ok() {
    local p c ok=0
    for p in /agenda /administracion; do
        c=$(curl -s -o /dev/null -w '%{http_code}' -L --max-time 25 "$URL_PUBLICA$p" || echo 000)
        info "- $URL_PUBLICA$p responde $c"
        [ "$c" = 200 ] || ok=1
    done
    return $ok
}

# El archivo en el servidor es idéntico al de GitHub
identico_en_servidor() {
    local f="$1" local_sum remoto_sum
    local_sum=$(sha256sum "$2" | cut -d' ' -f1)
    remoto_sum=$(remoto "sha256sum 'kos-barber/$f'" | cut -d' ' -f1)
    [ "$local_sum" = "$remoto_sum" ]
}

estado_general() {
    info ""
    info "### Estado del servidor"
    remoto 'bash -s' <<'EOF' | tee -a "$RESUMEN"
cd ~
echo '```'
pm2 status --no-color 2>&1 | head -20 || true
echo
echo "Espacio en disco: $(df -h ~ | tail -1 | awk '{print $4 " libres de " $2}')"
echo
echo "Últimos respaldos:"
ls -1t respaldos 2>/dev/null | grep -v registro.txt | head -5 || true
echo
echo "Últimas subidas registradas:"
tail -5 respaldos/registro.txt 2>/dev/null || echo "(todavía ninguna)"
echo '```'
EOF
}

# ---------------------------------------------------------------------
#  Acciones que cambian el servidor
# ---------------------------------------------------------------------

# Respaldo de public/ y src/ completos (base y config.js incluidos).
# Detiene el sistema unos segundos para que la base se copie entera, y lo
# vuelve a encender pase lo que pase.
hacer_respaldo() {
    info ""
    info "### Respaldo"
    CARPETA=$(remoto 'bash -s' <<'EOF'
set -euo pipefail
cd ~
R="respaldos/$(TZ=America/Santiago date +%Y-%m-%d_%H%M%S)"
mkdir -p "$R"
pm2 stop all > /dev/null 2>&1
trap 'pm2 start all > /dev/null 2>&1' EXIT
cp -a kos-barber/public kos-barber/src "$R/"
pm2 start all > /dev/null 2>&1
trap - EXIT
test -s "$R/src/barberia.sqlite" || { echo "el respaldo no tiene la base de datos" >&2; exit 1; }
test -s "$R/src/config.js"       || { echo "el respaldo no tiene config.js" >&2; exit 1; }
echo "${R#respaldos/}"
EOF
) || parar "el respaldo falló. No se subió nada."
    remoto "ls -la 'respaldos/$CARPETA/src/' | grep -E 'barberia.sqlite|config.js|server.js'" | sed 's/^/    /' | tee -a "$RESUMEN" || true
    sleep 3
    pm2_ok || parar "después del respaldo el sistema no quedó encendido (pm2). Revisar YA. No se subió nada."
    info "- Respaldo listo: respaldos/$CARPETA"
}

# Pone en el servidor los archivos de ORIGEN (carpeta local o del respaldo).
# Primero todos con nombre temporal y verificados; recién ahí se reemplazan.
poner_archivos() {
    local origen="$1" f
    for f in "${LISTA[@]}"; do
        remoto "mkdir -p \"\$(dirname 'kos-barber/$f')\""
        if [ "$origen" = "local" ]; then
            mandar "$f" "kos-barber/$f.nuevo"
            identico_en_servidor "$f.nuevo" "$f" || parar "la copia de $f llegó dañada. No se reemplazó nada."
        else
            remoto "cp -a 'respaldos/$origen/$f' 'kos-barber/$f.nuevo'"
        fi
    done
    for f in "${LISTA[@]}"; do
        remoto "mv 'kos-barber/$f.nuevo' 'kos-barber/$f'"
        info "- Reemplazado: $f"
    done
}

# El sistema carga server.js y fidelizacion.js al arrancar: si cambia cualquiera de los
# dos, hay que reiniciar para que tome la versión nueva.
cambia_servidor() { [[ " ${LISTA[*]} " == *" src/server.js "* || " ${LISTA[*]} " == *" src/fidelizacion.js "* ]]; }

reiniciar_si_hace_falta() {
    if cambia_servidor; then
        info ""
        info "### Reinicio (cambió el código del servidor)"
        remoto 'pm2 restart all > /dev/null'
        sleep 12
        remoto 'pm2 logs --lines 25 --nostream 2>&1' | tail -30 | sed 's/^/    /' | tee -a "$RESUMEN" || true
    fi
}

# "$1" = con_identico: además revisa que lo subido sea igual a GitHub
comprobar() {
    info ""
    info "### Comprobación"
    local bien=0 f
    pm2_ok || bien=1
    web_ok || bien=1
    if [ "${1:-}" = "con_identico" ]; then
        # Si se subió la tarjeta de fidelización, su página también tiene que responder
        if [[ " ${LISTA[*]} " == *" src/fidelizacion.js "* ]]; then
            local c
            c=$(curl -s -o /dev/null -w '%{http_code}' -L --max-time 25 "$URL_PUBLICA/tarjetakos" || echo 000)
            info "- $URL_PUBLICA/tarjetakos responde $c"
            [ "$c" = 200 ] || bien=1
        fi
        for f in "${LISTA[@]}"; do
            if identico_en_servidor "$f" "$f"; then info "- $f en el servidor es idéntico al de GitHub"
            else info "- $f en el servidor NO es idéntico al de GitHub"; bien=1; fi
        done
    fi
    return $bien
}

# Si la comprobación falla después de subir: devuelve SOLO esos archivos
# desde el respaldo recién hecho. La base de datos no se toca nunca.
deshacer() {
    info ""
    info "### Volviendo atrás automáticamente"
    local f
    for f in "${LISTA[@]}"; do
        if remoto "test -f 'respaldos/$CARPETA/$f'"; then
            remoto "cp -a 'respaldos/$CARPETA/$f' 'kos-barber/$f.nuevo' && mv 'kos-barber/$f.nuevo' 'kos-barber/$f'"
            info "- Devuelto: $f"
        else
            remoto "rm -f 'kos-barber/$f'"
            info "- Quitado (era nuevo): $f"
        fi
    done
    reiniciar_si_hace_falta
    sleep 3
    if comprobar; then info "- El sistema quedó como estaba antes de la subida."
    else info "- **ATENCIÓN: después de volver atrás el sistema todavía no responde bien. Revisar YA.**"; fi
}

registrar() {
    local linea
    linea="$(TZ=America/Santiago date '+%Y-%m-%d %H:%M') | $1 | respaldo $CARPETA | commit $COMMIT | $ARCHIVOS | $EJECUCION"
    remoto "echo '$linea' >> respaldos/registro.txt"
    info "- Registrado en respaldos/registro.txt"
}

# ---------------------------------------------------------------------
#  Modos
# ---------------------------------------------------------------------
info "## $MODO — commit $COMMIT"

case "$MODO" in
revisar)
    # Solo mira: no cambia nada en el servidor.
    if [ "$ARCHIVOS" = "diagnostico-correos" ]; then
        # Por qué no le llegan los correos a alguien: lo corre en el servidor
        # (en solo lectura) sin dejar nada guardado allá.
        info ""
        info "### Diagnóstico de correos (solo lectura)"
        remoto "cd kos-barber/src && node -" < .github/scripts/diagnostico-correos.js | tee -a "$RESUMEN"
        # Los registros públicos del dominio que miran Gmail, iCloud, etc. para
        # aceptar o rechazar un correo (se consultan desde GitHub, no del servidor)
        info ""
        info "#### Registros públicos del dominio (los que revisan los correos que reciben)"
        dominio="${URL_PUBLICA#https://}"
        for consulta in "$dominio TXT" "_dmarc.$dominio TXT" "resend._domainkey.$dominio TXT" "send.$dominio TXT" "send.$dominio MX"; do
            read -r nombre tipo <<< "$consulta"
            r=$(dig +short "$tipo" "$nombre" 2>/dev/null | cut -c1-140 | tr '\n' ' ')
            info "- $nombre ($tipo): ${r:-(no existe)}"
        done
        info ""
        info "Revisión terminada. No se cambió nada en el servidor."
        exit 0
    fi
    [ -n "$ARCHIVOS" ] || ARCHIVOS="public/admin.html public/index.html src/server.js"
    validar_lista
    estado_general
    comparar_con_git
    info ""
    info "### La página desde internet"
    web_ok || info "- (la página no respondió 200 desde GitHub)"
    info ""
    info "Revisión terminada. No se cambió nada en el servidor."
    ;;

subir)
    [ "$RAMA" = "refs/heads/main" ] || parar "solo se sube desde la rama principal (main). Esta es: ${RAMA:-desconocida}."
    validar_lista
    for f in "${LISTA[@]}"; do
        [ -f "$f" ] || parar "no existe en GitHub: $f"
        tamano_ok "$f" "$f" || parar "$f tiene un tamaño raro ($(wc -c < "$f") bytes). ¿Archivo equivocado?"
    done
    if [ -f public/admin.html ] && [ -f public/index.html ] \
       && [ "$(git hash-object public/admin.html)" = "$(git hash-object public/index.html)" ]; then
        parar "admin.html e index.html son el mismo archivo."
    fi
    estado_general
    comparar_con_git
    [ -z "$DISTINTOS" ] || parar "en el servidor hay archivos que no están en esta rama de GitHub o pesan raro:$DISTINTOS. No se pisa nada sin preguntarle a Alejandro."
    info ""
    info "### La página antes de subir"
    web_ok || parar "la página no responde bien desde GitHub ANTES de subir; así no se podría comprobar la subida. No se tocó nada."
    hacer_respaldo
    info ""
    info "### Subida"
    poner_archivos local
    reiniciar_si_hace_falta
    sleep 3
    if comprobar con_identico; then
        registrar "subida"
        info ""
        info "**SUBIDA CORRECTA.** Respaldo: respaldos/$CARPETA"
    else
        deshacer
        registrar "subida FALLIDA, se volvió atrás"
        parar "la comprobación falló y se volvió atrás. Respaldo: respaldos/$CARPETA"
    fi
    ;;

volver_atras)
    [[ "$RESPALDO" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{4,6}$ ]] || parar "carpeta de respaldo inválida: '$RESPALDO'"
    validar_lista
    remoto "test -d 'respaldos/$RESPALDO'" || parar "no existe respaldos/$RESPALDO en el servidor."
    for f in "${LISTA[@]}"; do
        remoto "test -s 'respaldos/$RESPALDO/$f'" || parar "el respaldo $RESPALDO no tiene $f."
    done
    estado_general
    # Antes de devolver nada, se respalda lo que hay ahora: así esto también se puede deshacer.
    hacer_respaldo
    info ""
    info "### Devolviendo archivos desde respaldos/$RESPALDO"
    poner_archivos "$RESPALDO"
    reiniciar_si_hace_falta
    sleep 3
    if comprobar; then
        registrar "volver atrás a $RESPALDO"
        info ""
        info "**LISTO.** Se devolvieron los archivos de $RESPALDO. Lo que había antes quedó en respaldos/$CARPETA"
    else
        registrar "volver atrás a $RESPALDO, con problemas"
        parar "se devolvieron los archivos pero la comprobación falló. Revisar YA. Lo que había antes quedó en respaldos/$CARPETA"
    fi
    ;;

*)
    parar "modo desconocido: $MODO"
    ;;
esac
