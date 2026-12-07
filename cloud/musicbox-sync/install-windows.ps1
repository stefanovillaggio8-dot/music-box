param([Parameter(Mandatory=$true)][string]$Config)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Resolve-Path -LiteralPath $Config).Path
if ($root -notlike "$env:LOCALAPPDATA\MusicBox\Sync*") { throw "Metti la configurazione nella cartella locale MusicBox\Sync." }
$node = (Get-Command node.exe).Source
$files = 'worker.mjs','runner.mjs'
foreach ($name in $files) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $root $name) }
$runner = Join-Path $root 'runner.mjs'
$launcher = Join-Path $root 'launch-hidden.vbs'
$command='"'+$node+'" "'+$runner+'" "'+(Resolve-Path -LiteralPath $Config).Path+'"'
'Set sh=CreateObject("WScript.Shell")',('WScript.Quit sh.Run("'+($command.Replace('"','""'))+'",0,True)') | Set-Content -LiteralPath $launcher -Encoding Unicode
$user=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$action=New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\wscript.exe" -Argument ('//B //Nologo "'+$launcher+'"') -WorkingDirectory $root
$trigger=New-ScheduledTaskTrigger -AtLogOn -User $user
$principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 2) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'Music Box Sync' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName 'Music Box Sync'
