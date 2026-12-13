# Copied into a short, read-only stage and run under its disposable local user.
param([Parameter(Mandatory)] [string] $ExpectedSid)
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
    if ($item.Name -match '^(GITHUB_|ACTIONS_|RUNNER_|VDT_|NODE_|OPENAI_|ANTHROPIC_)') {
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
  $process = Start-Process -FilePath $installer -ArgumentList @('/S', "/D=$installed") -WorkingDirectory $private `
    -RedirectStandardOutput "$log.out" -RedirectStandardError "$log.err" -PassThru
  if (!$process.WaitForExit(120000) -or $process.ExitCode -ne 0) { throw 'NSIS did not complete successfully.' }
  $process = $null
  $result.phase = 'installed-identity'
  $build = Get-Content -Raw -LiteralPath (Join-Path $installed 'build-info.json') | ConvertFrom-Json
  $addon = Join-Path $installed 'runtime/windows-storage.node'
  if ($build.sourceCommit -cne $receipt.sourceCommit -or $build.version -cne $receipt.version -or
      $build.platform -cne 'win32' -or $build.architecture -cne 'x64' -or $build.dirty -ne $false -or
      (Get-FileHash -Algorithm SHA256 -LiteralPath $exe).Hash -ine $receipt.applicationSha256 -or
      (Get-FileHash -Algorithm SHA256 -LiteralPath $addon).Hash -ine $receipt.addonSha256) {
    throw 'The installed runtime differs from the verified build.'
  }
  foreach ($attempt in 1, 2) {
    $result.phase = "launch-$attempt"
    $process = Start-Process -FilePath $exe -WorkingDirectory $installed -PassThru `
      -RedirectStandardOutput "$log-$attempt.out" -RedirectStandardError "$log-$attempt.err"
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $result.phase = "window-$attempt"
    do {
      Start-Sleep -Milliseconds 500
      $process.Refresh()
      if ($process.HasExited -or $timer.Elapsed.TotalSeconds -ge 90) { throw 'Application did not become ready.' }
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
  $result.phase = 'completed'
} finally {
  if ($process -and !$process.HasExited) { $process.Kill($true); $process.WaitForExit() }
  $result | ConvertTo-Json -Compress
}
