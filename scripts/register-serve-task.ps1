$script = Join-Path $PSScriptRoot 'serve-forever.ps1'
$action = New-ScheduledTaskAction -Execute 'conhost.exe' `
  -Argument "--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$script`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'Nova join service' -Action $action -Trigger $trigger -Settings $settings `
  -Description 'Keeps the Nova Teams join service (port 7777) running for n8n.' -Force | Out-Null
Write-Output "Registered 'Nova join service'. Start it now with: Start-ScheduledTask -TaskName 'Nova join service'"
