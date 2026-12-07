# Read-only readiness report. Never installs, stops, or alters a task/service.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
$elevated = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$legacy = Get-ScheduledTask -TaskName 'Music Box Sync' -TaskPath '\' -ErrorAction SilentlyContinue
$installed = Get-Service -Name 'MusicBoxSync' -ErrorAction SilentlyContinue
[PSCustomObject]@{
    Elevated = $elevated
    LegacyTask = if ($legacy) { $legacy.State.ToString() } else { 'Not registered' }
    LegacyLogonType = if ($legacy) { $legacy.Principal.LogonType.ToString() } else { $null }
    BootService = if ($installed) { $installed.Status.ToString() } else { 'Not registered' }
    CurrentPublisherAllowsRestrictedRunner = $false
    ReadyToInstall = $false
    Blocker = 'Il publisher e il runner 6.793 non supportano una credenziale di pubblicazione circoscritta al servizio e ai suoi job.'
}
