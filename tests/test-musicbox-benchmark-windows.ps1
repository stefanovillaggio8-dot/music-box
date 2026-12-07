$ErrorActionPreference='Stop'
$testDir=Join-Path ([IO.Path]::GetTempPath()) ('MusicBoxBenchmarkTest-'+[Guid]::NewGuid().ToString('N'))
$null=New-Item -ItemType Directory -Path $testDir
$trace=Join-Path $testDir 'synthetic.csv'
$script=Join-Path $PSScriptRoot '..\cloud\musicbox-sync\benchmark-windows.ps1'
try {
    $rows=[Collections.Generic.List[string]]::new()
    $rows.Add('ProcessID,SwapChainAddress,MsBetweenPresents')
    for ($i=0; $i -lt 2002; $i++) {
      $row='8123,main,'+$(if($i -ge 1999){'40'}else{'10'})
      $rows.Add($row)
      if ($i -lt 30) { $rows.Add('8123,ui,1'); $rows.Add('3711, unrelated,2') }
    }
    $rows.ToArray() | Set-Content -LiteralPath $trace
    $report = & $script -ExistingCsv $trace -GamePid 8123 -Seconds 20 | ConvertFrom-Json
    if ($report.source -ne 'historical-trace' -or $report.condition -ne 'unknown' -or $report.intervals -ne 2001 -or [math]::Abs($report.fpsLow0_1-25) -gt .001) { throw 'Incorrect historical trace report' }
    foreach($case in @(@(3711,20),@(8123,30),@(11111,20))){
       $rejected=$false
       try { & $script -ExistingCsv $trace -GamePid $case[0] -Seconds $case[1] | Out-Null }
       catch {$rejected=$true}
       if (!$rejected){ throw 'Invalid trace accepted' }
    }
    Write-Output 'PASS: historical trace reads dominant swap chain; rejects insufficient, short and absent traces; never labels converter condition.'
} finally {
    # Two explicitly created test paths, not directory recursion.
    if(Test-Path -LiteralPath $trace){Remove-Item -LiteralPath $trace}
    Remove-Item -LiteralPath $testDir
}
