param(
    [Parameter(Mandatory)][string]$SourceRepo,
    [Parameter(Mandatory)][string]$Run,
    [string]$ReferenceRun,
    [switch]$Controls
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$Run = (Resolve-Path -LiteralPath $Run).Path
$SourceRepo = (Resolve-Path -LiteralPath $SourceRepo).Path
$base = '8a3b8de7434ca2deffb7dad4ff9df19709b15b3f'
$gold = '73641461db21b731890441a967ede262656fde52'
$calibratedRun = if ($ReferenceRun) { (Resolve-Path -LiteralPath $ReferenceRun).Path } else { $Run }
if (!$Controls) {
    $calibration = Get-Content -Raw (Join-Path $calibratedRun 'controls.json') | ConvertFrom-Json
    $positive = $calibration | Where-Object arm -eq 'gold'
    $negative = $calibration | Where-Object arm -eq 'base'
    if (!$positive.success -or $negative.sha -ne $base -or $positive.sha -ne $gold -or $negative.success) {
        throw 'Historical controls must distinguish the base from the accepted solution'
    }
}
$modules = Join-Path $calibratedRun 'node_modules'
$snapshotRoot = $Run
$lock = git -C $SourceRepo hash-object package-lock.json
foreach ($ref in @($base,$gold)) {
    if ((git -C $SourceRepo rev-parse "${ref}:package-lock.json") -ne $lock) { throw "Dependency lock mismatch at $ref" }
}
if ($ReferenceRun) {
    $marker = (Get-Content -Raw (Join-Path $calibratedRun 'deps-ready')).Trim()
    if ($marker -ne $lock) { throw 'Cached dependency marker mismatch' }
    $snapshotRoot = Join-Path $calibratedRun ('evaluations/' + (Split-Path -Leaf $Run))
    $null = New-Item -ItemType Directory -Path $snapshotRoot -Force
} elseif (!(Test-Path (Join-Path $Run 'deps-ready'))) {
    robocopy (Join-Path $SourceRepo 'node_modules') $modules /E /XJ /R:0 /W:0 /NFL /NDL /NJH /NJS /NP /XD '.vite' '.vite-temp' '.cache' | Out-Null
    if ($LASTEXITCODE -ge 8) { throw 'Dependency copy failed' }
    Set-Content (Join-Path $Run 'deps-ready') $lock
}
$historical = (git -C $SourceRepo show "${gold}:apps/extension/test/background.test.ts") -join "`n"
$helper = [regex]::Match($historical,'(?ms)^function memoryStorage\(.*?^\}').Value
$suite = [regex]::Match($historical,"(?ms)^describe\('Server profile description'.*?^\}\);").Value
if (!$helper -or !$suite) { throw 'Missing historical test or storage fixture' }
$tests = @'
// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createSettingsStore } from '../src/background/settings-store.js';
import type { ChromeStorageArea } from '../src/shared/chrome.d.ts';
'@
$extras = @'
const url = 'https://example.test/api';
it('trims and caps long descriptions before and after restart',async()=>{
  const storage = memoryStorage();
  const store = createSettingsStore(storage);
  const p = await store.setApiBaseUrl(url,{description:'  '+'\u00e9'.repeat(530)+'  '});
  expect(p.description).toBe('\u00e9'.repeat(500));
  expect((await createSettingsStore(storage).load()).profiles[0]).toEqual(p);
});
it('clears whitespace without leaving an own property',async()=>{
  const store = createSettingsStore(memoryStorage());
  const p = await store.setApiBaseUrl(url,{description:'kept'});
  const cleared = await store.setApiBaseUrl(url,{profileId:p.id,description:'   '});
  expect(Object.hasOwn(cleared,'description')).toBe(false);
});
it('ignores malformed persisted metadata while preserving the profile',async()=>{
  const storage = memoryStorage();
  await storage.set({passwshare_settings_v2:{profiles:[{id:'a',label:'A',apiBaseUrl:url,description:42}]}});
  expect((await createSettingsStore(storage).load()).profiles).toEqual([{id:'a',label:'A',apiBaseUrl:url}]);
});
it('retains old caller behavior and profile identity',async()=>{
  const store = createSettingsStore(memoryStorage());
  const p = await store.setApiBaseUrl(url,{label:'A'});
  expect(await store.setApiBaseUrl(url)).toEqual(p);
  expect((await store.load()).profiles).toEqual([{id:p.id,label:'A',apiBaseUrl:url}]);
});
it('updating one profile leaves the other description intact',async()=>{
  const store = createSettingsStore(memoryStorage());
  const a = await store.setApiBaseUrl(url,{description:'first'});
  const b = await store.setApiBaseUrl('https://other.test/api',{description:'second'});
  await store.setApiBaseUrl(url,{profileId:a.id,description:'changed'});
  expect((await store.load()).profiles.find(p=>p.id===b.id)?.description).toBe('second');
});
'@
$arms = if ($Controls) {
    @('base','gold')
} else {
    $genAll = Get-Content -Raw (Join-Path $Run generation.json) | ConvertFrom-Json
    if ($genAll.rows) { @($genAll.rows | ForEach-Object { $_.arm }) } else { @('none','flat','trialmem') }
}
$scores = foreach ($arm in $arms) {
    $sha = if ($arm -eq 'gold') { $gold } else { $base }
    $snapshot = Join-Path $snapshotRoot "snapshot-$arm"
    $archive = Join-Path $Run "$sha.zip"
    if (!(Test-Path $archive)) {
        git -C $SourceRepo archive --format=zip --output=$archive $sha
        if ($LASTEXITCODE) { throw 'git archive failed' }
    }
    if (Test-Path $snapshot) { Remove-Item -LiteralPath $snapshot -Recurse -Force }
    [IO.Compression.ZipFile]::ExtractToDirectory($archive,$snapshot)
    if (!$Controls) {
        $gen = Get-Content -Raw (Join-Path $Run generation.json) | ConvertFrom-Json
        if (!($gen.rows | Where-Object { $_.arm -eq $arm -and $_.generated })) {
            [pscustomobject]@{arm=$arm;generated=$false;success=$false}
            continue
        }
        foreach ($path in @('shared/types.ts','background/settings-store.ts')) {
            Copy-Item -LiteralPath (Join-Path "$Run/$arm" (Split-Path -Leaf $path)) -Destination "$snapshot/apps/extension/src/$path"
        }
    }
    Set-Content -Encoding utf8 "$snapshot/apps/extension/test/replay.test.ts" -Value ($tests+"`n"+$helper+"`n"+$suite+"`n"+$extras)
    $config = @{extends='./apps/extension/tsconfig.json';compilerOptions=@{composite=$false;paths=@{'@passw-share/core'=@('./packages/core/src/index.ts')}};
        include=@('apps/extension/src/background/settings-store.ts','apps/extension/src/shared/chrome.d.ts','replay-contract.ts')}
    $config | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 "$snapshot/replay-tsconfig.json"
    Set-Content -Encoding utf8 "$snapshot/replay-contract.ts" @'
import type { SettingsStore } from './apps/extension/src/background/settings-store.js';
export async function description(store: SettingsStore): Promise<string | undefined> {
  return (await store.setApiBaseUrl('https://example.test/api',{description:'X'})).description;
}
'@
    Push-Location $snapshot
    try {
        node "$modules/typescript/bin/tsc" -p replay-tsconfig.json *> types.log
        $typesOk = $LASTEXITCODE -eq 0
        node "$modules/vitest/vitest.mjs" run apps/extension/test/replay.test.ts --reporter=json --outputFile=vitest.json *> test.log
        $runtimeOk = $LASTEXITCODE -eq 0
        if (!(Test-Path vitest.json)) { throw "Runner failed: $snapshot/test.log" }
        $results = Get-Content -Raw vitest.json | ConvertFrom-Json
        $cases = @($results.testResults.assertionResults | ForEach-Object { [pscustomobject]@{name=$_.title;status=$_.status} })
        [pscustomobject]@{arm=$arm;sha=$sha;types=$typesOk;typeDiagnostics=@(Get-Content types.log | ForEach-Object { [string]$_ });
            passed=$results.numPassedTests;tests=$cases;success=($typesOk -and $runtimeOk -and $results.numPassedTests -eq 6)}
    } finally { Pop-Location }
}
$file = if ($Controls) { 'controls.json' } else { 'scores.json' }
$scores | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 (Join-Path $Run $file)
$scores | Select-Object arm,types,passed,success | Format-Table
