# Prepare an inactive, per-user scheduler. Enable it only after the target release is deployed.
$ErrorActionPreference = 'Stop'
$name = 'Suno-Studio-Heartbeat'
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$script = (Resolve-Path (Join-Path $PSScriptRoot 'studio-heartbeat.mjs')).Path
$launcher = (Resolve-Path (Join-Path $PSScriptRoot 'run-suno-monitor.vbs')).Path
$root = Split-Path $PSScriptRoot -Parent
if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) { throw 'Studio heartbeat already installed' }
& $node $script --check
if ($LASTEXITCODE -ne 0) { throw 'Check the local heartbeat settings' }
$action = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\wscript.exe') -Argument ('//B //NoLogo "' + $launcher + '" "' + $node + '" "' + $script + '"') -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
$settings = New-ScheduledTaskSettingsSet -Disable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Seconds 55)
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Poll the deployed Suno Studio queue once per minute while signed in. Requires the API release and explicit enablement.'
