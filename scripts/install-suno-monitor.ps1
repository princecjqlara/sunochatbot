# Run as the current Windows user, without elevating or saving a password.
$ErrorActionPreference = 'Stop'
$taskName = 'Suno-Storage-Monitor'
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$script = (Resolve-Path (Join-Path $PSScriptRoot 'monitor-suno-storage.mjs')).Path
$root = Split-Path $PSScriptRoot -Parent
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) { throw 'Suno monitor task already exists' }
& $node --no-warnings --experimental-strip-types $script --check
if ($LASTEXITCODE -ne 0) { throw 'Monitor probe failed' }
# Windows Script Host runs the console process without flashing a console every minute.
$launcher = (Resolve-Path (Join-Path $PSScriptRoot 'run-suno-monitor.vbs')).Path
$action = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\wscript.exe') -Argument ('//B //NoLogo "' + $launcher + '" "' + $node + '" "' + $script + '"') -WorkingDirectory $root
$start = New-ScheduledTaskTrigger -Once -At (Get-Date).AddSeconds(15) -RepetitionInterval (New-TimeSpan -Minutes 1)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Seconds 50)
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $start -Settings $settings -Principal $principal -Description 'Refresh Suno storage measurements when hosted monitoring is stale. No chatbot actions.'
