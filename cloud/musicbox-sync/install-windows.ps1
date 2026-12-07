param([Parameter(Mandatory=$true)][string]$Config)
$ErrorActionPreference = 'Stop'
# Refuse to reset/re-enable the interactive task while a boot service exists.
if (Get-Service -Name 'MusicBoxSync' -ErrorAction SilentlyContinue) {
    throw 'MusicBoxSync is registered. Use the reviewed service rollback instead of reinstalling this task.'
}
$resolvedConfig = Get-Item -LiteralPath $Config
if ($resolvedConfig.PSIsContainer -or ($resolvedConfig.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw "La configurazione deve essere un file locale, non un collegamento."
}
$root = $resolvedConfig.DirectoryName
$expected = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'MusicBox\Sync')).TrimEnd('\')
if (-not ($root.Equals($expected,[StringComparison]::OrdinalIgnoreCase) -or
          $root.StartsWith($expected+'\',[StringComparison]::OrdinalIgnoreCase))) {
    throw "Metti la configurazione nella cartella locale MusicBox\Sync."
}
for ($dir = $resolvedConfig.Directory; $dir; $dir = $dir.Parent) {
    if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "La configurazione non puo trovarsi in una cartella collegata."
    }
    if ($dir.FullName.Equals($expected,[StringComparison]::OrdinalIgnoreCase)) { break }
}
$node = (Get-Command node.exe).Source
$files = 'worker.mjs','spotify-public.mjs','runner.mjs','notify-windows.ps1'
if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'discovery.mjs') -PathType Leaf) { $files += 'discovery.mjs' }
foreach ($name in $files) {
    $target = Join-Path $root $name
    if (Test-Path -LiteralPath $target) {
        $existing = Get-Item -LiteralPath $target
        if ($existing.PSIsContainer -or ($existing.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Destinazione non valida: $name"
        }
    }
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $target
}
$runner = Join-Path $root 'runner.mjs'
$launcher = Join-Path $root 'launch-hidden.vbs'
if (Test-Path -LiteralPath $launcher) {
    $existing = Get-Item -LiteralPath $launcher
    if ($existing.PSIsContainer -or ($existing.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Avvio Music Box non valido."
    }
}
$command='"'+$node+'" "'+$runner+'" "'+$resolvedConfig.FullName+'"'
'Set sh=CreateObject("WScript.Shell")',('WScript.Quit sh.Run("'+($command.Replace('"','""'))+'",0,True)') | Set-Content -LiteralPath $launcher -Encoding Unicode
$user=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$action=New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\wscript.exe" -Argument ('//B //Nologo "'+$launcher+'"') -WorkingDirectory $root
$trigger=New-ScheduledTaskTrigger -AtLogOn -User $user
# Before sign-in, there is no Interactive token. S4U cannot use the network.
# Do not store a password, impersonate a service account, or grant elevation.
$principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 2) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'Music Box Sync' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName 'Music Box Sync'
