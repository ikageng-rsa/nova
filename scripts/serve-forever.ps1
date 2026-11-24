$ErrorActionPreference = 'Continue'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo
New-Item -ItemType Directory -Force (Join-Path $repo 'debug') | Out-Null
$log = Join-Path $repo 'debug\serve.log'

while ($true) {
  Add-Content -Path $log -Value "$(Get-Date -Format o) starting join service"
  cmd /c "npx tsx src/index.ts --serve >> `"$log`" 2>&1"
  Add-Content -Path $log -Value "$(Get-Date -Format o) join service exited with code $LASTEXITCODE; restarting in 15s"
  Start-Sleep -Seconds 15
}
