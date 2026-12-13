# Runs in the disposable standard user's worker, after both installed launches.
param(
  [Parameter(Mandatory)] [string] $Installed,
  [Parameter(Mandatory)] [string] $Private,
  [Parameter(Mandatory)] [System.Collections.IDictionary] $Report
)
$ErrorActionPreference = 'Stop'
$Report.phase = 'provider-files'
$node = Join-Path $Installed 'runtime/node.exe'
$expected = @{
  'runtime/node.exe' = '1c331340fa6cac5e4294725959070a143fa0507195a78ad77eed7943f719aac9'
  'windows-runtime.cjs' = 'fc4ec8bee5c30cd698343da4f7acda3acaaa740acdac3ffbbcf4c6445d300813'
  'sidecars/vdt-local-runtime.mjs' = '05dc67f1f11329729e4596f6cc24602875f50b4b2703126dac86114756d3a5f6'
}
foreach ($file in $expected.Keys) {
  if ((Get-FileHash -LiteralPath (Join-Path $Installed $file) -Algorithm SHA256).Hash -ine $expected[$file]) {
    throw 'Installed provider runtime differs from the reviewed installer.'
  }
}
$Report.sidecarSha256 = $expected['sidecars/vdt-local-runtime.mjs']
if (Get-NetTCPConnection -State Listen -LocalPort 11434 -ErrorAction SilentlyContinue) { throw 'Ollama port occupied.' }
$Report.phase = 'ollama-download'
$zip = Join-Path $Private 'ollama.zip'
$folder = (New-Item -ItemType Directory -Path (Join-Path $Private 'ollama')).FullName
& "$env:SystemRoot\System32\curl.exe" -q --fail --silent --location --proto '=https' --max-time 420 --max-filesize 1770695005 --output $zip `
  'https://github.com/ollama/ollama/releases/download/v0.40.22/ollama-windows-amd64.zip'
if ($LASTEXITCODE) { throw 'Ollama download failed.' }
$Report.phase = 'ollama-hash'
$Report.ollamaZipSha256 = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
if ($Report.ollamaZipSha256 -cne '8c07d3b7cdc20d8d5a5e129b44f2001e1bd55a06623c448ddcfa91673103f0a8') {
  throw 'Ollama archive checksum mismatch.'
}
$Report.phase = 'ollama-extract'
$archive = [IO.Compression.ZipFile]::OpenRead($zip)
try {
  $size = ($archive.Entries | Measure-Object -Property Length -Sum).Sum
  if ($size -ne 2428098063 -or $archive.Entries.Count -ne 80) { throw 'Unexpected Ollama archive size.' }
} finally { $archive.Dispose() }
& "$env:SystemRoot\System32\tar.exe" -xf $zip -C $folder
if ($LASTEXITCODE) { throw 'Ollama extraction failed.' }
Remove-Item -LiteralPath $zip
$Report.phase = 'ollama-start'
$env:OLLAMA_HOST = '127.0.0.1:11434'
$env:OLLAMA_NO_CLOUD = '1'
$env:OLLAMA_MODELS = (New-Item -ItemType Directory -Path (Join-Path $Private 'models')).FullName
$server = Start-Process -FilePath (Join-Path $folder 'ollama.exe') -ArgumentList 'serve' -WorkingDirectory $folder -PassThru `
  -RedirectStandardOutput (Join-Path $Private 'ollama.out') -RedirectStandardError (Join-Path $Private 'ollama.err')
try {
  for ($attempt = 0; $attempt -lt 40; $attempt++) {
    if ($server.HasExited) { throw 'Ollama exited during startup.' }
    $listener = @(Get-NetTCPConnection -State Listen -LocalPort 11434 -ErrorAction SilentlyContinue)
    if ($listener.Count) { break }
    Start-Sleep -Milliseconds 500
  }
  if ($listener.Count -ne 1 -or $listener[0].LocalAddress -ne '127.0.0.1' -or $listener[0].OwningProcess -ne $server.Id) {
    throw 'Expected the owned loopback listener.'
  }
  $Report.phase = 'provider-probe'
  $probe = & $node (Join-Path $PSScriptRoot 'verify-windows-installed-providers.mjs') $Installed
  $code = $LASTEXITCODE
  $Report.providers = $probe | ConvertFrom-Json
  if ($code -or $server.HasExited -or !$Report.providers.inference) { throw 'Installed runtime connection test failed.' }
} finally {
  if (!$server.HasExited) { $server.Kill($true) }
  $server.WaitForExit()
  $server.Dispose()
  $Report.ollamaStopped = !(Get-NetTCPConnection -State Listen -LocalPort 11434 -ErrorAction SilentlyContinue)
  if (!$Report.ollamaStopped) { throw 'The local model server failed to stop.' }
}
