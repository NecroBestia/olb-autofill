# AGENTS.md

Instrucciones para agentes que operen este repositorio. El objetivo es rellenar
el libro English File 5e Intermediate (`bid OUPISBE`) en el navegador ya
logueado, sin superar el 100% por ejercicio y sin tocar contenido protegido.

## Reglas duras

1. **Nunca** pulses *Delete answers*, *See answers* ni el submit global del
   libro. Solo se usa el *Submit* de cada ejercicio dentro de Focus (lo hace
   `auto`).
2. **Nunca** inventes respuestas. Si el visor no expone una respuesta, el
   ejercicio se omite; no se rellena "a ojo".
3. **Nunca** continúes si existe `cache/HALT.json` (401/403/429 o redirección a
   `id.oup.com`). Lee el archivo, informa y detente. No reintentes en bucle.
4. **Nunca** fusiones respuestas de páginas distintas bajo un mismo
   `exerciseId`: el score se dispara por encima de 100.
5. Tras cualquier `backfill`, ejecuta `node src/check-progress.js` y exige
   exit 0 con `Violaciones >100%: 0`.
6. No compartas `cache/`, `olb.config.json` ni `.opencode/`: tienen datos de la
   cuenta y material con copyright.

## Antes de actuar

```bash
node src/cli.js doctor --json
```

Si `ok` es `false`, no ejecutes nada más: informa del `checks[]` que falla.
Si faltan los ids de cuenta (`nivel: warn`, nombre `cuenta`), pide al humano que
ejecute `node src/cli.js discover --write` y, si no basta,
`node src/cli.js sniff --write` pulsando Submit una vez.

## Comandos y contrato

Todos aceptan `--json` cuando se indica. Los errores con `--json` salen como
`{"ok":false,"error":"...","exitCode":N}`.

| Comando | Salida JSON | Uso |
|---|---|---|
| `node src/cli.js doctor --json` | `{ok, checks:[{name,level,detail}]}` | diagnóstico |
| `node src/cli.js status --json` | `{ok, page, bid, cdpUrl}` | monitorizar |
| `node src/cli.js areas <n> --json` | `{ok, page, areas:[...]}` | inspeccionar |
| `node src/cli.js audit <a-b> --json` | `{ok, pages:[...], total:{fields,filled}}` | cobertura |
| `node src/cli.js run ... --json` | `{ok, pages, auto, backfill, exitCode}` | pasada completa |

Ejecución recomendada:

```bash
node src/cli.js run --dry 18-27 --json      # planifica, no escribe
node src/cli.js run 18-27 --json            # rellena, envía y guarda
```

`run` encadena `auto` → `backfill` (solo con `--with-backfill`) → resumen.
`auto` ya hace *Save & close* salvo `--no-save`.

## Códigos de salida

| Código | Significado | Acción |
|---|---|---|
| 0 | correcto | continuar |
| 1 | error de ejecución | leer el mensaje; no reintentar a ciegas |
| 2 | HALT | detenerse y escalar al humano |
| 3 | lock ocupado | hay otro proceso; esperar o pedir que lo cierre |
| 4 | faltan ids de cuenta | `discover` / `sniff` |

## Concurrencia

`cache/olb.lock` impide dos ejecuciones simultáneas. `run` lo toma una vez y
pasa `OLB_LOCK_HELD=1` a sus hijos. No borres el lock si el pid sigue vivo: si
el proceso murió, se limpia solo en el siguiente intento.

## Mapa mínimo

- `src/cli.js`: entrada y comandos.
- `src/doctor.js`: diagnóstico.
- `src/auto.js`: relleno por UI (SAQ/CBQ/MCQ) y verificación.
- `src/backfill.js`: envío por API de MCQ readonly.
- `src/run.js`: orquestación para agentes.
- `src/lock.js`: exclusión mutua.
- `src/config.js`, `olb.config.example.json`: configuración portable.
- `src/discover.js`: ids de cuenta (`discover`, `sniff`).
- `src/assets.js`: captura pasiva de `.vtt`.
- `RULES.md`: regla de puntuación (obligatoria).

## Qué no hacer

- No ejecutes `git clean`, no borres `cache/` durante una corrida y no edites
  `olb.config.json` a mano salvo que el humano lo pida.
- No añadas dependencias pesadas (Electron, navegadores de Playwright); el
  diseño usa el Chrome del usuario por CDP.
- No prometas resultados de puntuación sin `check-progress` ni verificación
  `*-answer-check-on-correct`.
