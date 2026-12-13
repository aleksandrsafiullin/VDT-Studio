# Copied into a short, read-only stage and run under its disposable local user.
param([Parameter(Mandatory)] [string] $ExpectedSid, [switch] $CheckProviders)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$result = [ordered]@{
  phase = 'standard-user'
  os = [Runtime.InteropServices.RuntimeInformation]::OSDescription
  architecture = [Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
  launches = 0
  validationOnly = $true
  releaseReady = $false
}
$process = $null
try {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = [Security.Principal.WindowsPrincipal]::new($identity)
  if ($identity.User.Value -ne $ExpectedSid -or $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'A matching standard-user token is required.'
  }
  $receipt = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'identity.json') | ConvertFrom-Json
  $private = Join-Path $PSScriptRoot 'private'
  foreach ($item in @(Get-ChildItem Env:)) {
    if ($item.Name -match '^(GITHUB_|GH_|ACTIONS_|RUNNER_|VDT_|NODE_|OPENAI_|ANTHROPIC_|OLLAMA_|CLAUDE_|CODEX_)') {
      Remove-Item -LiteralPath "Env:$($item.Name)"
    }
  }
  $env:TEMP = $env:TMP = $private
  $env:USERPROFILE = [Environment]::GetFolderPath('UserProfile')
  $env:LOCALAPPDATA = [Environment]::GetFolderPath('LocalApplicationData')
  $env:APPDATA = [Environment]::GetFolderPath('ApplicationData')
  $env:VDT_DATA_DIR = Join-Path $private 'Проверка VDT'
  $env:NEXT_TELEMETRY_DISABLED = '1'
  $installer = Join-Path $PSScriptRoot 'setup.exe'
  $installed = Join-Path $private 'application'
  $exe = Join-Path $installed 'vdt-studio-desktop.exe'
  $log = Join-Path $private 'process'
  $result.phase = 'installer-hash'
  if ((Get-FileHash -Algorithm SHA256 -LiteralPath $installer).Hash -ine $receipt.installerSha256) {
    throw 'Installer changed during staging.'
  }
  $result.phase = 'install'
  $timer = [Diagnostics.Stopwatch]::StartNew()
  $process = Start-Process -FilePath $installer -ArgumentList @('/S', "/D=$installed") -WorkingDirectory $private `
    -RedirectStandardOutput "$log.out" -RedirectStandardError "$log.err" -PassThru
  if (!$process.WaitForExit(120000)) { throw 'NSIS timed out.' }
  $result.installMs = $timer.ElapsedMilliseconds
  $result.installerExitCode = $process.ExitCode
  if ($process.ExitCode -ne 0) { throw 'NSIS did not complete successfully.' }
  $process = $null
  $result.phase = 'installed-layout'
  $buildInfo = Join-Path $installed 'build-info.json'
  $addon = Join-Path $installed 'runtime/windows-storage.node'
  $result.requestedDirectory = Test-Path -LiteralPath $installed -PathType Container
  $result.defaultDirectory = Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'VDT Studio') -PathType Container
  $result.buildInfoPresent = Test-Path -LiteralPath $buildInfo -PathType Leaf
  $result.executablePresent = Test-Path -LiteralPath $exe -PathType Leaf
  $result.addonPresent = Test-Path -LiteralPath $addon -PathType Leaf
  if (!$result.buildInfoPresent -or !$result.executablePresent -or !$result.addonPresent) {
    throw 'The installer did not populate the requested directory.'
  }
  $result.phase = 'installed-build-info'
  $build = Get-Content -Raw -LiteralPath $buildInfo | ConvertFrom-Json
  $result.commitMatches = $build.sourceCommit -ceq $receipt.sourceCommit
  $result.versionMatches = $build.version -ceq $receipt.version
  $result.targetMatches = $build.platform -ceq 'win32' -and $build.architecture -ceq 'x64'
  $result.cleanSource = $build.dirty -is [bool] -and !$build.dirty
  if (!$result.commitMatches -or !$result.versionMatches -or !$result.targetMatches -or !$result.cleanSource) {
    throw 'The installed build information differs from the verified build.'
  }
  $result.phase = 'installed-executable-hash'
  if ($receipt.validationOnly -isnot [bool] -or !$receipt.validationOnly) { throw 'This smoke only accepts unsigned validation builds.' }
  $hashes = & (Join-Path $PSScriptRoot 'windows-installer-identity.ps1') -Executable $exe -StagedSha256 $receipt.applicationSha256
  $result.installedExeSha256 = $hashes.installedSha256
  $result.stagedExeSha256 = $hashes.stagedSha256
  $result.nsisMarkerOffset = $hashes.nsisMarkerOffset
  $result.phase = 'installed-addon-hash'
  $result.installedAddonSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $addon).Hash.ToLowerInvariant()
  if ($result.installedAddonSha256 -cne $receipt.addonSha256) { throw 'Installed storage add-on hash mismatch.' }
  foreach ($attempt in 1, 2) {
    $result.phase = "launch-$attempt"
    $process = Start-Process -FilePath $exe -WorkingDirectory $installed -PassThru `
      -RedirectStandardOutput "$log-$attempt.out" -RedirectStandardError "$log-$attempt.err"
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $result.phase = "window-$attempt"
    do {
      Start-Sleep -Milliseconds 500
      $process.Refresh()
      $result.windowSeen = $process.MainWindowHandle -ne [IntPtr]::Zero
      if ($process.HasExited) {
        $result.desktopExitCode = $process.ExitCode
        throw 'Desktop exited before startup.'
      }
      if ($timer.Elapsed.TotalSeconds -ge 90) { throw 'Application did not become ready.' }
      if ($process.MainWindowHandle -eq [IntPtr]::Zero) { continue }
      $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($process.Id)")
      $runtimes = @($children | Where-Object { $_.ExecutablePath -ieq (Join-Path $installed 'runtime/node.exe') })
      $webview = @($children | Where-Object Name -eq 'msedgewebview2.exe')
      $database = Get-Item -LiteralPath (Join-Path $env:VDT_DATA_DIR 'app.sqlite') -ErrorAction SilentlyContinue
      $result.webviewSeen = $webview.Count -gt 0
      $result.embeddedNodeCount = $runtimes.Count
      $result.databaseOpened = $database.Length -gt 0
      if ($webview.Count -and $runtimes.Count -eq 2 -and $database.Length -gt 0) { break }
    } while ($true)
    $result["windowReadyMs$attempt"] = $timer.ElapsedMilliseconds
    $result.phase = "session-$attempt"
    $listener = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 37541 -State Listen
    if ($listener.OwningProcess -ne $process.Id) { throw 'Unexpected desktop listener owner.' }
    $response = Invoke-WebRequest 'http://127.0.0.1:37541/api/support/build' -NoProxy -TimeoutSec 5 -SkipHttpErrorCheck -MaximumRedirection 0
    if ($response.StatusCode -ne 403) { throw 'Expected the desktop session guard to reject a request without a cookie.' }
    $result.phase = "close-$attempt"
    if (!$process.CloseMainWindow() -or !$process.WaitForExit(20000) -or $process.ExitCode -ne 0) {
      throw 'Desktop did not exit cleanly.'
    }
    $process = $null
    $result.phase = "child-cleanup-$attempt"
    $childIds = @($runtimes + $webview).ProcessId
    for ($wait = 0; $wait -lt 20; $wait++) {
      Start-Sleep -Milliseconds 500
      $remaining = @(Get-Process -Id $childIds -ErrorAction SilentlyContinue)
      if (!$remaining.Count) { break }
    }
    if ($remaining.Count) { throw 'A desktop child remained after shutdown.' }
    $result.launches++
  }
  if ($CheckProviders) {
    & (Join-Path $PSScriptRoot 'windows-installed-providers.ps1') -Installed $installed -Private $private -Report $result
  } else {
    # The pinned historical Ollama diagnostic predates packaged CLI support.
    # Run offline transport checks only against the current job's installer.
    $result.phase = 'fixture-compile'
    $bin = (New-Item -ItemType Directory -Path (Join-Path $private 'fixture-bin')).FullName
    $launcher = Join-Path $bin 'codex.exe'
    $compiler = Join-Path $env:SystemRoot 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    & $compiler /nologo /target:exe /platform:x64 "/out:$launcher" (Join-Path $PSScriptRoot 'windows-provider-fixture.cs') *> (Join-Path $private 'fixture-compile.log')
    if ($LASTEXITCODE) { throw 'Could not build offline CLI fixtures.' }
    Copy-Item -LiteralPath $launcher -Destination (Join-Path $bin 'claude.exe')
    $result.phase = 'offline-cli'
    $probe = & (Join-Path $installed 'runtime/node.exe') (Join-Path $PSScriptRoot 'verify-windows-installed-chat.mjs') $installed $private $receipt.sourceCommit
    $code = $LASTEXITCODE
    $result.cliFixture = $probe | ConvertFrom-Json
    if ($code -or $result.cliFixture.phase -cne 'completed') { throw 'Offline CLI chat smoke failed.' }
  }
  $result.phase = 'completed'
} catch {
  # Paths and process output can contain profile data. Only record safe diagnostics.
  $result.failureLine = $_.InvocationInfo.ScriptLineNumber
  $result.errorClass = $_.Exception.GetType().Name
  $result.hresult = $_.Exception.HResult
  throw
} finally {
  if ($process -and !$process.HasExited) { $process.Kill($true); $process.WaitForExit() }
  $result | ConvertTo-Json -Depth 6 -Compress
}
