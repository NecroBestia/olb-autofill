#!/usr/bin/env bash
# Genera un paquete limpio para compartir: dist/olb-autofill.zip
# Excluye cache/, node_modules/, .opencode/ y la configuración personal.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
DIST="$ROOT/dist"
STAGE="$DIST/stage/olb-autofill"
OUT="$DIST/olb-autofill.zip"

rm -rf "$DIST"
mkdir -p "$STAGE"

cp -r "$ROOT/src" "$ROOT/scripts" "$STAGE/"
cp "$ROOT/package.json" "$ROOT/README.md" "$ROOT/RULES.md" "$ROOT/AGENTS.md" \
   "$ROOT/olb.config.example.json" "$ROOT/.gitignore" "$STAGE/"

if command -v zip >/dev/null 2>&1; then
  (cd "$DIST/stage" && zip -qr "$OUT" olb-autofill)
elif command -v nix >/dev/null 2>&1; then
  (cd "$DIST/stage" && nix shell nixpkgs#zip -c zip -qr "$OUT" olb-autofill)
else
  (cd "$DIST/stage" && tar -czf "${OUT%.zip}.tar.gz" olb-autofill)
  OUT="${OUT%.zip}.tar.gz"
fi

rm -rf "$DIST/stage"
echo "paquete: $OUT"
