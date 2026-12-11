# Reglas de puntuación — OLB Autofill

Estas reglas son obligatorias para cualquier relleno, backfill o envío a la API.

1. **Máximo 100%.** Ningún ejercicio puede tener un `score` superior a su máximo real.
   El `score` enviado nunca puede ser mayor que el número de preguntas puntuables
   (`scorable: true`) de la entrada `Exercise` de su propia página.
2. **No fusionar páginas.** No se suman respuestas de páginas distintas bajo el mismo
   `exerciseId` para calcular el `score`. Si el mismo ID aparece en varias páginas,
   se envía solo la entrada de la página de la actividad y se valida contra el CSV.
3. **Validación obligatoria.** Después de cualquier backfill o envío por API:

   ```bash
   cp <csv-de-my-progress> cache/progress.csv
   node src/check-progress.js
   ```

   El script debe terminar con código 0 y mostrar `Violaciones >100%: 0`.
   Si hay cualquier `Score` o `Completion` >100%, el trabajo no está terminado:
   se corrige con un nuevo intento que use solo las respuestas de su página y el
   máximo real, y se vuelve a validar.

## Caso que originó la regla

9A *Exercise 4b* mostraba **250%** porque se envió `score: 5` sobre un máximo real
de 2 (se fusionaron respuestas de las páginas 91 y 92). Se corrigió con un intento
`score: 2` y las 2 respuestas de la página 91 (`quiz_id 6 = B`, `quiz_id 7 = E`).
El CSV quedó en **100%**.

## Herramientas

- `src/check-progress.js` — valida el CSV; exit 1 si algo supera 100%.
- `src/backfill.js` — backfill por API; no debe usarse para calcular `score`
  fusionando páginas.
- `src/auto.js` — relleno por UI; no envía `score` manual.
