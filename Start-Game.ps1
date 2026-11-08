# Run from this project's folder; dependencies stay local.
param([switch]$Dev)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$manager = Get-Command pnpm.cmd -ErrorAction SilentlyContinue
if (-not $manager) {
    $runtime = Get-AppxPackage -Name 'OpenAI.CodexPrimaryRuntime*' | Sort-Object Version -Descending | Select-Object -First 1
    if ($runtime) {
        $runtimeBin = Join-Path $runtime.InstallLocation 'dependencies\node\bin'
        $managerPath = Join-Path $runtime.InstallLocation 'dependencies\bin\fallback\pnpm.cmd'
        if (Test-Path -LiteralPath $managerPath) {
            $env:PATH = "$runtimeBin;$env:PATH"
            $manager = Get-Item -LiteralPath $managerPath
        }
    }
}
if (-not $manager) { throw 'pnpm не найден. Запустите pnpm preview в терминале Codex или установите Node.js и pnpm.' }
$managerPath = if ($manager.Source) {$manager.Source} else {$manager.FullName}
if (-not (Test-Path -LiteralPath 'node_modules')) { & $managerPath install; if ($LASTEXITCODE) {exit $LASTEXITCODE} }
if ($Dev) { & $managerPath dev; exit $LASTEXITCODE }
if (-not (Test-Path -LiteralPath 'dist/index.html')) { & $managerPath build; if ($LASTEXITCODE) {exit $LASTEXITCODE} }
& $managerPath preview
