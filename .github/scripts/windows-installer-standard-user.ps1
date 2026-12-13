param(
  [Parameter(Mandatory)] [string] $Candidate,
  [Parameter(Mandatory)] [string] $Evidence,
  [switch] $CheckProviders
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:RUNNER_OS -ne 'Windows' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64' -or
    [Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture -ne 'X64') {
  throw 'The installer smoke requires an isolated native Windows x64 GitHub runner.'
}
$Evidence = (New-Item -ItemType Directory -Path $Evidence).FullName
$verification = @($Candidate)
if ($CheckProviders) { $verification += '--provider-candidate' }
$receipt = & node ./scripts/verify-windows-installer-download.mjs @verification
if ($LASTEXITCODE -or !$receipt) { throw 'Could not verify the downloaded installer.' }
$identity = $receipt | ConvertFrom-Json
$receipt | Set-Content -LiteralPath (Join-Path $Evidence 'identity.json')
$name = 'vdtins' + [guid]::NewGuid().ToString('N').Substring(0, 10)
$stage = Join-Path 'C:\' $name
$private = Join-Path $stage 'private'
$account = "$env:COMPUTERNAME\$name"
$password = ConvertTo-SecureString ("Aa9!" + [guid]::NewGuid().ToString('N')) -AsPlainText -Force
$owned = $false
$user = $null
$worker = $null
try {
  New-Item -ItemType Directory -Path $stage | Out-Null
  $owned = $true
  $user = New-LocalUser -Name $name -Password $password
  Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $account
  & icacls $stage /inheritance:r /grant:r "$($account):(OI)(CI)(RX)" '*S-1-5-18:(OI)(CI)(F)' '*S-1-5-32-544:(OI)(CI)(F)' | Out-Null
  if ($LASTEXITCODE) { throw 'Could not restrict access to the verified installer.' }
  New-Item -ItemType Directory -Path $private | Out-Null
  & icacls $private /inheritance:r /grant:r "$($account):(OI)(CI)(F)" '*S-1-5-18:(OI)(CI)(F)' '*S-1-5-32-544:(OI)(CI)(F)' | Out-Null
  if ($LASTEXITCODE) { throw 'Could not protect the smoke profile parent.' }
  & icacls $private /setowner $account | Out-Null
  if ($LASTEXITCODE) { throw 'Could not set smoke profile owner.' }

  Copy-Item -LiteralPath (Join-Path $Candidate $identity.fileName) -Destination (Join-Path $stage 'setup.exe')
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'windows-installer-probe.ps1') -Destination $stage
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'windows-installer-identity.ps1') -Destination $stage
  $receipt | Set-Content -LiteralPath (Join-Path $stage 'identity.json')
  $arguments = @('-NoProfile', '-NonInteractive', '-File', (Join-Path $stage 'windows-installer-probe.ps1'), $user.SID.Value)
  $deadline = 420000
  if ($CheckProviders) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'windows-installed-providers.ps1') -Destination $stage
    Copy-Item -LiteralPath ./scripts/verify-windows-installed-providers.mjs -Destination $stage
    $arguments += '-CheckProviders'
    $deadline = 1500000
  } else {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'windows-provider-fixture.cs') -Destination $stage
    Copy-Item -LiteralPath ./scripts/windows-provider-fixture.mjs -Destination $stage
    Copy-Item -LiteralPath ./scripts/verify-windows-installed-chat.mjs -Destination $stage
  }
  $worker = Start-Process -FilePath (Join-Path $PSHOME 'pwsh.exe') -ArgumentList $arguments -WorkingDirectory $private `
    -Credential ([pscredential]::new($account, $password)) -LoadUserProfile -PassThru `
    -RedirectStandardOutput (Join-Path $Evidence 'installation.json') -RedirectStandardError (Join-Path $stage 'worker.stderr')
  if (!$worker.WaitForExit($deadline)) {
    $worker.Kill($true)
    $worker.WaitForExit()
    throw 'Windows installer smoke exceeded its deadline.'
  }
  $worker.WaitForExit()
  $report = Get-Content -Raw -LiteralPath (Join-Path $Evidence 'installation.json') | ConvertFrom-Json
  if ($worker.ExitCode -ne 0) {
    if ($report.phase -cmatch '^[a-z0-9-]{1,48}$' -and $report.errorClass -cmatch '^[A-Za-z0-9]{1,80}$') {
      throw "Windows installer smoke failed at $($report.phase), probe line $([int]$report.failureLine), $($report.errorClass). See installation.json."
    }
    throw 'Windows installer smoke failed without a complete probe report.'
  }
  if ($report.phase -ne 'completed' -or $report.launches -ne 2) { throw 'Incomplete Windows installer evidence.' }
  if ($CheckProviders -and ($report.providers.phase -cne 'completed' -or $report.providers.inference -isnot [bool] -or
      !$report.providers.inference -or !$report.ollamaStopped)) { throw 'Incomplete Windows connection evidence.' }
  if (!$CheckProviders) {
    $fixture = $report.cliFixture
    if ($fixture.phase -cne 'completed' -or $fixture.synthetic -isnot [bool] -or !$fixture.synthetic -or
        $fixture.liveInference -isnot [bool] -or $fixture.liveInference -or $fixture.uiCovered -isnot [bool] -or
        $fixture.uiCovered) { throw 'Missing offline chat evidence.' }
    foreach ($entry in @($fixture.claude, $fixture.codex)) {
      if ($entry.phase -cne 'completed' -or !$entry.reopened -or !$entry.replayIdempotent -or
          $entry.rootValue -ne 646 -or $entry.reserve -ne 40 -or $entry.revisions -ne 2) {
        throw 'Incomplete offline CLI scenario.'
      }
    }
  }
} finally {
  try {
    if ($worker -and !$worker.HasExited) { $worker.Kill($true); $worker.WaitForExit() }
    if ($worker) { $worker.Dispose() }
    if ($owned) { Remove-Item -LiteralPath $stage -Recurse -Force }
  } finally {
    try {
      if ($user) {
        $sid = $user.SID.Value
        try {
          for ($wait = 0; $wait -lt 20; $wait++) {
            $profileToRemove = Get-CimInstance Win32_UserProfile -Filter "SID='$sid'"
            if (!$profileToRemove.Loaded) { break }
            Start-Sleep -Milliseconds 500
          }
          if ($profileToRemove) { Remove-CimInstance -InputObject $profileToRemove }
        } finally {
          Remove-LocalUser -SID $user.SID
        }
      }
    } finally {
      $retained = [ordered]@{
        retainedStage = $owned -and (Test-Path -LiteralPath $stage)
        retainedAccount = [bool]$user -and [bool](Get-LocalUser -SID $user.SID -ErrorAction SilentlyContinue)
        retainedProfile = [bool]$user -and [bool](Get-CimInstance Win32_UserProfile -Filter "SID='$sid'")
      }
      $retained | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Evidence 'cleanup.json')
      if ($retained.Values -contains $true) { throw 'Windows installer smoke cleanup was incomplete.' }
    }
  }
}
