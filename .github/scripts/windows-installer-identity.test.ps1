$ErrorActionPreference = 'Stop'
$check = Join-Path $PSScriptRoot 'windows-installer-identity.ps1'
$fixture = [IO.Path]::GetTempFileName()
try {
  $staged = '__TAURI_BUNDLE_TYPE_VAR_UNK'
  $bundle = '__TAURI_BUNDLE_TYPE_VAR_NSS'
  $prefix = [byte[]](0, 255, 17)
  $suffix = [byte[]](128, 0, 67)
  $original = [byte[]]($prefix + [Text.Encoding]::ASCII.GetBytes($staged) + $suffix)
  $digest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($original)).ToLowerInvariant()
  $packaged = [byte[]]($prefix + [Text.Encoding]::ASCII.GetBytes($bundle) + $suffix)
  [IO.File]::WriteAllBytes($fixture, $packaged)
  $before = (Get-FileHash -Algorithm SHA256 -LiteralPath $fixture).Hash.ToLowerInvariant()
  $receipt = & $check -Executable $fixture -StagedSha256 $digest
  if ($receipt.installedSha256 -cne $before -or $receipt.stagedSha256 -cne $digest -or
      $receipt.nsisMarkerOffset -ne $prefix.Length -or
      (Get-FileHash -Algorithm SHA256 -LiteralPath $fixture).Hash -ine $before) {
    throw 'NSIS identity check failed to preserve the exact installed bytes.'
  }
  $changed = $packaged.Clone()
  $changed[1] = 1
  foreach ($invalid in @($original, $changed, ($packaged + $packaged), ($packaged + $original), ($packaged + 1))) {
    [IO.File]::WriteAllBytes($fixture, [byte[]]$invalid)
    $rejected = $false
    try { & $check -Executable $fixture -StagedSha256 $digest | Out-Null }
    catch { $rejected = $true }
    if (!$rejected) { throw 'Accepted a non-NSIS or modified installer payload.' }
  }
} finally {
  Remove-Item -LiteralPath $fixture -Force
}
