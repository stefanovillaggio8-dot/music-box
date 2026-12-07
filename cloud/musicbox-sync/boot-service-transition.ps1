# State transitions are adapter-driven so failures can be exercised without touching Windows.
function Invoke-MusicBoxServiceCutover([hashtable]$Ops) {
    $old = & $Ops.LegacyState
    if (-not $old.Enabled) { throw 'Legacy task is not enabled; additional review required.' }
    & $Ops.Prepare
    try {
        & $Ops.DisableLegacy
        & $Ops.QuiesceLegacy
        if ((& $Ops.LegacyState).Enabled -or (& $Ops.LegacyAlive)) {
            throw 'Legacy converter still active; service not started.'
        }
        & $Ops.StartServiceManual
        & $Ops.VerifyService
    } catch {
        $failure = $_
        try {
            & $Ops.DisableService
            & $Ops.QuiesceService
            if (& $Ops.ServiceAlive) { throw 'Service still active; legacy left unchanged.' }
            & $Ops.RestoreLegacy $old
        } catch { throw 'Cutover failed and no automatic restart is safe. Run reviewed rollback.' }
        throw $failure
    }
}
function Invoke-MusicBoxServiceRollback([hashtable]$Ops, [object]$OldState) {
    & $Ops.DisableService
    & $Ops.QuiesceService
    if (& $Ops.ServiceAlive) { throw 'Service still active; legacy not restarted.' }
    & $Ops.RestoreLegacy $OldState
}
