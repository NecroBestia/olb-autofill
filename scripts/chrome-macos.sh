#!/usr/bin/env bash
# Abre Chrome/Edge con depuración remota y un perfil dedicado.
set -e
for exe in \
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" \
  "/Applications/Chromium.app/Contents/MacOS/Chromium"
do
  if [ -x "$exe" ]; then
    exec "$exe" \
      --remote-debugging-port=9222 \
      --remote-allow-origins='*' \
      --user-data-dir="$HOME/Library/Application Support/olb-profile"
  fi
done
echo "No encontré Chrome, Edge ni Chromium en /Applications." >&2
exit 1
