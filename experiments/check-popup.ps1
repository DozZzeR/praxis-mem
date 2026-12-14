param([Parameter(Mandatory)][string]$SourceRepo)
$ErrorActionPreference = 'Stop'
$commits = @('e71e7f5e5e4cbb1c440a8dbd315d9519ffe9d3fd', '73641461db21b731890441a967ede262656fde52')
$run = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('trialmem-popup-' + [guid]::NewGuid()))
Write-Output "Snapshots and test results: $run"
$lock = git -C $SourceRepo hash-object package-lock.json
if ($LASTEXITCODE) { throw 'Cannot read local dependency lock' }
foreach ($sha in $commits) {
    $expected = git -C $SourceRepo rev-parse ("${sha}:package-lock.json")
    if ($LASTEXITCODE -or $lock -ne $expected) { throw "Dependency lock mismatch at $sha" }
}
# Reuse the installed dependencies in an isolated copy so Vite can write its own caches.
$modules = Join-Path $run 'node_modules'
robocopy (Join-Path $SourceRepo 'node_modules') $modules /E /XJ /R:0 /W:0 /NFL /NDL /NJH /NJS /NP /XD '.vite' '.vite-temp' '.cache' | Out-Null
if ($LASTEXITCODE -ge 8) { throw 'Cannot copy installed test dependencies' }
foreach ($sha in $commits) {
    $archive = Join-Path $run "$sha.zip"
    $snapshot = Join-Path $run $sha
    git -C $SourceRepo archive --format=zip --output=$archive $sha
    if ($LASTEXITCODE) { throw "Cannot archive $sha" }
    Expand-Archive -LiteralPath $archive -DestinationPath $snapshot
    Push-Location $snapshot
    try {
        node (Join-Path $modules 'vitest/vitest.mjs') run apps/extension/test/popup.test.tsx -t 'offers the connect code only when adding a server' --reporter=json --outputFile=result.json
        if ($LASTEXITCODE) { throw "Vitest failed at $sha" }
        $result = Get-Content -Raw result.json | ConvertFrom-Json
        if ($result.numPassedTests -ne 1) { throw "Expected one matching test at $sha" }
        Write-Output "$sha passed: $($result.numPassedTests)"
    } finally { Pop-Location }
}
