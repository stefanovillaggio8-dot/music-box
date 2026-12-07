Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '../cloud/musicbox-sync/boot-service-transition.ps1')
function Assert($truth,[string]$message){if(-not $truth){throw $message}}
function New-Ops {
    @{
        LegacyState={ [pscustomobject]@{Enabled=$script:legacyEnabled;Running=$script:legacyRunning} }
        LegacyAlive={ $script:legacyRunning }
        Prepare={ $script:events.Add('prepare'); if($script:prepareFails){throw 'prepare denied'} }
        DisableLegacy={ $script:events.Add('legacy-disable'); $script:legacyEnabled=$false }
        QuiesceLegacy={ $script:events.Add('legacy-stop'); if(-not $script:legacyOrphan){$script:legacyRunning=$false} }
        StartServiceManual={
            if($script:legacyRunning -or $script:legacyEnabled){throw 'overlap'}
            $script:events.Add('service-start'); $script:serviceRunning=$true
        }
        VerifyService={
            $script:events.Add('service-verify')
            if($script:verifyFails){throw 'bad heartbeat'}
        }
        DisableService={ $script:events.Add('service-disable') }
        QuiesceService={ $script:events.Add('service-stop'); if(-not $script:serviceOrphan){$script:serviceRunning=$false} }
        ServiceAlive={ $script:serviceRunning }
        RestoreLegacy={param($OldState)
            if($script:serviceRunning){throw 'overlap'}
            $script:events.Add('legacy-restore')
            $script:legacyEnabled=$OldState.Enabled
            $script:legacyRunning=$OldState.Running
        }
    }
}
function Reset-Fixture {
    $script:legacyEnabled=$true; $script:legacyRunning=$true; $script:serviceRunning=$false
    $script:events=[Collections.Generic.List[string]]::new()
    $script:prepareFails=$false; $script:legacyOrphan=$false; $script:verifyFails=$false; $script:serviceOrphan=$false
}
function Failed([scriptblock]$Do) {try {& $Do; return $false} catch {return $true}}
Reset-Fixture
Invoke-MusicBoxServiceCutover (New-Ops)
Assert (($events -join ',') -ceq 'prepare,legacy-disable,legacy-stop,service-start,service-verify') 'Cutover order'
Assert ($serviceRunning -and -not $legacyEnabled -and -not $legacyRunning) 'One worker after cutover'
Reset-Fixture; $prepareFails=$true
Assert (Failed {Invoke-MusicBoxServiceCutover (New-Ops)}) 'Preparation failure not rejected'
Assert (($events -join ',') -ceq 'prepare') 'Preparation failure mutated the legacy task'
Reset-Fixture; $legacyOrphan=$true
Assert (Failed {Invoke-MusicBoxServiceCutover (New-Ops)}) 'Orphan failure ignored'
Assert (-not ($events.Contains('service-start'))) 'Service started alongside orphan'
Reset-Fixture; $verifyFails=$true
Assert (Failed {Invoke-MusicBoxServiceCutover (New-Ops)}) 'Failed verification ignored'
Assert (($events -join ',') -ceq 'prepare,legacy-disable,legacy-stop,service-start,service-verify,service-disable,service-stop,legacy-restore') 'Rollback order'
Assert ($legacyEnabled -and $legacyRunning -and -not $serviceRunning) 'Failed to recover legacy'
Reset-Fixture; $verifyFails=$true; $serviceOrphan=$true
Assert (Failed {Invoke-MusicBoxServiceCutover (New-Ops)}) 'Service orphan not rejected'
Assert (-not $legacyEnabled -and -not $legacyRunning -and $serviceRunning) 'Failed service was not isolated from legacy'
Reset-Fixture; $legacyEnabled=$false; $legacyRunning=$false; $serviceRunning=$true
Invoke-MusicBoxServiceRollback (New-Ops) ([pscustomobject]@{Enabled=$true;Running=$true})
Assert (($events -join ',') -ceq 'service-disable,service-stop,legacy-restore') 'Explicit rollback order'
Reset-Fixture; $legacyEnabled=$false; $legacyRunning=$false; $serviceRunning=$true; $serviceOrphan=$true
Assert (Failed {Invoke-MusicBoxServiceRollback (New-Ops) ([pscustomobject]@{Enabled=$true;Running=$true})}) 'Explicit rollback with orphan not denied'
Assert (-not $legacyEnabled -and -not $legacyRunning) 'Explicit rollback started legacy before service quiesced'
'PASS: seven fake-adapter cutover and rollback interlock scenarios'
