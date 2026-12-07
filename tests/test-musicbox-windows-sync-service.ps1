# Compiles the SCM host and exercises its real job object without registering
# services, elevating, accessing publisher credentials, or running the converter.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$source = Join-Path $root 'cloud\musicbox-sync\WindowsSyncService.cs'
$test = Join-Path $PSScriptRoot 'musicbox-windows-sync-service.test.cs'
$csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $csc -PathType Leaf)) { throw 'Compiler .NET Framework 4.x x64 not available.' }
$sandbox = Join-Path ([System.IO.Path]::GetTempPath()) ('MusicBoxServiceTest-' + [guid]::NewGuid().ToString('N'))
[void](New-Item -ItemType Directory -Path $sandbox)
try {
    $hostPath = Join-Path $sandbox 'MusicBoxSync.exe'
    $testPath = Join-Path $sandbox 'ServiceTest.exe'
    & $csc /nologo /target:exe /r:System.ServiceProcess.dll "/out:$hostPath" $source
    if ($LASTEXITCODE -ne 0) { throw 'Service compilation failed.' }
    & $csc /nologo /target:exe /r:System.ServiceProcess.dll /main:WindowsSyncServiceTest "/out:$testPath" $source $test
    if ($LASTEXITCODE -ne 0) { throw 'Service test compilation failed.' }
    & $testPath
    if ($LASTEXITCODE -ne 0) { throw 'Service job lifetime test failed.' }
} finally {
    foreach ($path in @($hostPath,$testPath)) {
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path }
    }
    Remove-Item -LiteralPath $sandbox
}
