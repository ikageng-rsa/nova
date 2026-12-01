# Registers a Scheduled Task that starts serve-forever.ps1 when you log on to Windows.
# Run once from PowerShell:  powershell -ExecutionPolicy Bypass -File scripts\register-serve-task.ps1
# Remove it with:            Unregister-ScheduledTask -TaskName 'Nova join service' -Confirm:$false
$script = Join-Path $PSScriptRoot 'serve-forever.ps1'
# conhost --headless runs it without a window
$action = New-ScheduledTaskAction -Execute 'conhost.exe' `
  -Argument "--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$script`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'Nova join service' -Action $action -Trigger $trigger -Settings $settings `
  -Description 'Keeps the Nova Teams join service (port 7777) running for n8n.' -Force | Out-Null
Write-Output "Registered 'Nova join service'. Start it now with: Start-ScheduledTask -TaskName 'Nova join service'"
