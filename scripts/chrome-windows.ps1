# Abre Chrome/Edge con depuración remota y un perfil dedicado.
$candidates = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
)
$exe = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $exe) {
  Write-Error "No encontré Chrome ni Edge instalado."
  exit 1
}
$profile = Join-Path $env:LOCALAPPDATA "olb-profile"
& $exe --remote-debugging-port=9222 --remote-allow-origins=* "--user-data-dir=$profile"
