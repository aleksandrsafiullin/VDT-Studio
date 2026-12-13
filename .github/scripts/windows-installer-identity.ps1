param(
  [Parameter(Mandatory)] [string] $Executable,
  [Parameter(Mandatory)] [string] $StagedSha256
)
$ErrorActionPreference = 'Stop'
if ($StagedSha256 -cnotmatch '^[a-f0-9]{64}$') { throw 'Invalid staged executable digest.' }
$file = Get-Item -LiteralPath $Executable
if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    $file.Length -le 0 -or $file.Length -gt 128MB) {
  throw 'Invalid installed executable.'
}

# The unsigned Tauri build changes exactly one bundle type marker for NSIS
# and restores the staged binary afterwards. Never modify the installed file.
$bytes = [IO.File]::ReadAllBytes($file.FullName)
$installedHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()
$nsis = '__TAURI_BUNDLE_TYPE_VAR_NSS'
$staged = '__TAURI_BUNDLE_TYPE_VAR_UNK'
# Latin-1 and ordinal matching preserve the byte offset even in arbitrary binary data.
$image = [Text.Encoding]::Latin1.GetString($bytes)
$offset = $image.IndexOf($nsis, [StringComparison]::Ordinal)
if ($offset -lt 0 -or $image.LastIndexOf($nsis, [StringComparison]::Ordinal) -ne $offset -or
    $image.Contains($staged, [StringComparison]::Ordinal)) {
  throw 'Expected exactly one Tauri NSIS marker and no unpatched marker.'
}
[Text.Encoding]::ASCII.GetBytes($staged).CopyTo($bytes, $offset)
$stagedHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()
if ($stagedHash -cne $StagedSha256) {
  throw 'Installed executable differs from the staged application beyond the Tauri NSIS marker.'
}
[pscustomobject]@{ installedSha256 = $installedHash; stagedSha256 = $stagedHash; nsisMarkerOffset = $offset }
