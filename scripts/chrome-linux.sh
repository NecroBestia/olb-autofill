#!/usr/bin/env bash
# Abre Chrome/Chromium con depuración remota y un perfil dedicado.
set -e
for exe in google-chrome google-chrome-stable chromium chromium-browser microsoft-edge; do
  if command -v "$exe" >/dev/null 2>&1; then
    exec "$exe" \
      --remote-debugging-port=9222 \
      --remote-allow-origins='*' \
      --user-data-dir="$HOME/.cache/olb-profile"
  fi
done
echo "No encontré google-chrome, chromium ni microsoft-edge en PATH." >&2
exit 1
