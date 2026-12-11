# olb — relleno del libro English File 5e Intermediate

Automatiza el e-book **English File 5e Intermediate (bid `OUPISBE`)** en Oxford
Learner's Bookshelf, usando el navegador que tú ya tienes abierto y logueado.
No inicia sesión, no pide credenciales y no envía nada fuera de tu cuenta.

Funciona en Linux, macOS y Windows con Node 20 o superior.

> **Qué no se comparte:** el contenido del libro (imágenes, answer keys, `.vtt`)
> es material con copyright de Oxford. Este paquete solo trae código. Las
> respuestas las lee el propio visor del libro que tengas licenciado.

---

## 1. Requisitos

- Node.js 20 o superior (`node --version`).
- Google Chrome, Microsoft Edge o Chromium.
- Una cuenta con el libro **English File 5e Intermediate** abierto en
  Oxford Learner's Bookshelf.

## 2. Instalar

```bash
cd olb-autofill
npm install
```

## 3. Abrir el navegador con depuración remota

El programa se conecta al navegador por el puerto 9222. Tiene que ser un perfil
**dedicado**: Chrome 136+ bloquea la depuración sobre el perfil por defecto.

### Windows (PowerShell)

```powershell
powershell -ExecutionPolicy Bypass -File scripts\chrome-windows.ps1
```

o a mano:

```powershell
& "$env:ProgramFiles\Google\Chrome\Application\chrome.exe" `
  --remote-debugging-port=9222 --remote-allow-origins=* `
  "--user-data-dir=$env:LOCALAPPDATA\olb-profile"
```

### macOS

```bash
bash scripts/chrome-macos.sh
```

o a mano:

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --remote-debugging-port=9222 --remote-allow-origins='*' \
  --user-data-dir="$HOME/Library/Application Support/olb-profile"
```

### Linux

```bash
bash scripts/chrome-linux.sh
```

**La primera vez** esa ventana abre sin sesión: entra a
<https://www.oxfordlearnersbookshelf.com>, inicia sesión y abre el libro.
Deja esa ventana abierta. Las siguientes veces el perfil ya conserva la sesión.

## 4. Comprobar que todo está listo

```bash
node src/cli.js doctor
```

Debe terminar con `Todo listo`. Si algo falla, el propio comando dice qué paso
falta (navegador, pestaña, visor o cuenta).

## 5. Uso

```bash
node src/cli.js status              # página actual y estado del visor
node src/cli.js page 58             # escanea la página y genera una imagen anotada
node src/cli.js areas 58            # áreas de ejercicio y su estado
node src/cli.js auto --dry 58-67    # simula sin escribir
node src/cli.js auto 58-67          # rellena y envía cada ejercicio
node src/cli.js save                # Save & close
```

El rango son **páginas del visor**. La página de contenido es el visor + 1.

`auto` hace, por página: lee las respuestas correctas del visor, escribe los
huecos, marca las opciones, entra en Focus, pulsa **Submit** de cada ejercicio,
verifica el resultado y sale. Nunca pulsa *Delete answers* ni *See answers*.

### Si faltan los ids de cuenta

Solo hacen falta para el envío por API de los ejercicios que el visor deja en
solo lectura (`backfill`). Primero prueba:

```bash
node src/cli.js discover --write
```

Si no encuentra todo, captura una petición real:

```bash
node src/cli.js sniff --write
```

y, mientras escucha, pulsa **Submit** en cualquier ejercicio del navegador.
Eso escribe `olb.config.json` y `cache/token.txt`.

### Ejercicios de solo lectura (backfill)

```bash
node src/backfill.js --dry --pages=18-27
node src/backfill.js --pages=18-27
```

### Transcripciones (opcional)

El visor entrega los subtítulos al reproducir. Captúralos así:

```bash
node src/cli.js assets vtt --seconds=600
```

Mientras corre, reproduce los audios/vídeos en el navegador. Quedan en
`cache/vtt/`. Luego:

```bash
node src/cli.js vtt
node src/cli.js transcript 2-13
```

No hace falta el paquete `.asar` del libro.

## 6. Reglas de puntuación (obligatorias)

1. Ningún envío puede superar el 100% de su ejercicio.
2. No se fusionan respuestas de páginas distintas para calcular el `score`.
3. Tras cualquier backfill, exporta *My Progress* a `cache/progress.csv` y ejecuta:

```bash
node src/check-progress.js
```

Debe terminar con código 0 y `Violaciones >100%: 0`.

## 7. Problemas frecuentes

| Síntoma | Causa / solución |
|---|---|
| `no se pudo conectar a http://127.0.0.1:9222` | El navegador no está abierto con la bandera, o se cerró. Relánzalo con el script. |
| `no hay pestaña de Bookshelf` | Abre el libro en la ventana con depuración. |
| `el visor no abre (¿sesión caída?)` | Vuelve a iniciar sesión en esa ventana. |
| `faltan ids de cuenta` | `discover --write` o `sniff --write` (ver arriba). |
| `No se encontró playwright-core` | Falta `npm install`. |
| `HALT.json existe` | Se detectó 401/403/429 o una redirección de verificación. Revisa el archivo, espera y no reintentes en bucle. |

## 8. Uso por agentes

El repo incluye `AGENTS.md` con las reglas duras y el contrato de comandos.

```bash
node src/cli.js doctor --json
node src/cli.js run --dry 18-27 --json
node src/cli.js run 18-27 --json
```

- `--json` en `doctor`, `status`, `areas`, `audit` y `run`.
- Códigos de salida: `0` ok, `1` error, `2` HALT, `3` lock ocupado, `4` faltan ids.
- `cache/olb.lock` impide dos ejecuciones simultáneas.
- `run` encadena auto → backfill (`--with-backfill`) → resumen; con `--json`,
  la salida de los hijos va a stderr para no romper el JSON.

## 9. Aviso

La cuenta es real. El programa navega con ritmo humano y se detiene ante
señales de verificación, pero el uso es responsabilidad de quien lo ejecuta.
No lo compartas con contenido del libro ni lo uses para saltarte licencias.
