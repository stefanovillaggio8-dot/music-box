# Read-only readiness report. Never installs, stops, or alters a task/service.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
$elevated = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$legacy = Get-ScheduledTask -TaskName 'Music Box Sync' -TaskPath '\' -ErrorAction SilentlyContinue
$installed = Get-Service -Name 'MusicBoxSync' -ErrorAction SilentlyContinue
function Has-ScopedContract([string]$Url) {
    try {
        $health = Invoke-RestMethod -Uri $Url -Method Get -MaximumRedirection 0 -TimeoutSec 6
        return $health.ok -eq $true -and $health.scopedRunnerContract -ceq 'musicbox-lease-upload-v1'
    } catch { return $false }
}
$queue = Has-ScopedContract 'https://musicbox-sync.stefanovillaggio8.workers.dev/health'
$publisher = Has-ScopedContract 'https://musicbox-dal-telefono.stefanovillaggio8.workers.dev/health'
[PSCustomObject]@{
    Elevated = $elevated
    LegacyTask = if ($legacy) { $legacy.State.ToString() } else { 'Not registered' }
    LegacyLogonType = if ($legacy) { $legacy.Principal.LogonType.ToString() } else { $null }
    BootService = if ($installed) { $installed.Status.ToString() } else { 'Not registered' }
    QueueAdvertisesScopedContract = $queue
    PublisherAdvertisesScopedContract = $publisher
    RunningWithLegacyDisabled = [bool]($installed -and $installed.Status.ToString() -eq 'Running' -and $legacy -and $legacy.State.ToString() -eq 'Disabled')
    ReadyToInstall = $false
    Blocker = if (-not ($queue -and $publisher)) { 'Contratto server circoscritto al job non disponibile; servizio bloccato.' } elseif ($installed -and $installed.Status.ToString() -eq 'Running' -and $legacy -and $legacy.State.ToString() -eq 'Disabled') { 'Nessun blocco rilevato per il servizio attivo. Avvio prima del PIN non attestato da questo controllo.' } else { 'Per una nuova installazione verificare contratto, ACL e passaggio controllato.' }
}
