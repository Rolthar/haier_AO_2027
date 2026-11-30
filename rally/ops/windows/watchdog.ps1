<#
.SYNOPSIS
  Keeps the Rally Unity game running on the kiosk, and deploys or rolls back game builds.

.DESCRIPTION
  Run with no switches by the "Haier Rally watchdog" logon task (install-watchdog.ps1), as the
  kiosk user, in the desktop session. The station server cannot do this: it is a service in
  session 0 and cannot start desktop apps.

  The loop, every 500 ms:
    - Unity is not running (exited or crashed): start it again, so it is back within 2 s.
    - Unity's window has not responded for HangSeconds (10): kill it; the next pass restarts it.
    - The station's /health has said gameConnected = false (no /game request in the last 3 s)
      for SilentSeconds (30) in a row: kill it. The game polls every 500 ms in every state, so
      this means it is stuck. Skipped while the station is down.
    - More than 5 starts in 5 minutes: one start every 10 s, so a broken build does not spin.
    - Once a build has run for GoodAfterMinutes (10) with the game in touch with the station,
      it is recorded as the last good build.

  Builds live in  <Root>\builds\<name>\Rally.exe . In <Root>:
    current.txt    the build to run
    previous.txt   the one before it
    last-good.txt  the last build that ran well

    watchdog.ps1 -Deploy D:\Rally-1.4.0     copy a build in and switch to it
    watchdog.ps1 -Rollback                  switch to the last good build (or else the previous one)
    watchdog.ps1 -Status                    show the builds and whether Unity runs

  Deploy and Rollback stop Unity; the running watchdog starts the new build within 2 s.

  Windows PowerShell 5.1 (the one in Windows 11); no modules needed.
#>
[CmdletBinding(DefaultParameterSetName = 'Run')]
param(
  [Parameter(ParameterSetName = 'Deploy', Mandatory = $true)] [string] $Deploy,
  [Parameter(ParameterSetName = 'Rollback', Mandatory = $true)] [switch] $Rollback,
  [Parameter(ParameterSetName = 'Status', Mandatory = $true)] [switch] $Status,

  [string] $Root = 'C:\HaierStation\rally\unity',
  [string] $ExeName = 'Rally.exe',
  [string] $GameArgs = '-screen-fullscreen 1 -window-mode borderless',
  [string] $HealthUrl = 'http://127.0.0.1:8080/health',
  [int] $HangSeconds = 10,
  [int] $SilentSeconds = 30,
  [int] $StartupGraceSeconds = 30,
  [int] $GoodAfterMinutes = 10,
  [string] $LogFile = 'C:\ProgramData\HaierStation\rally\logs\watchdog.log'
)

$ErrorActionPreference = 'Stop'
$CurrentFile = Join-Path $Root 'current.txt'
$PreviousFile = Join-Path $Root 'previous.txt'
$LastGoodFile = Join-Path $Root 'last-good.txt'
$BuildsDir = Join-Path $Root 'builds'

function Write-Log([string] $Message) {
  $line = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss.fff'), $Message
  try {
    $dir = Split-Path $LogFile
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    # Keep the log small: start again past 5 MB.
    if ((Test-Path $LogFile) -and (Get-Item $LogFile).Length -gt 5MB) {
      Move-Item $LogFile "$LogFile.old" -Force
    }
    Add-Content -Path $LogFile -Value $line
  } catch { }
  Write-Host $line
}

function Get-BuildName([string] $File) {
  if (Test-Path $File) {
    $name = (Get-Content $File -Raw).Trim()
    if ($name) { return $name }
  }
  return $null
}

function Test-Build([string] $Name) {
  return [bool] $Name -and (Test-Path (Join-Path (Join-Path $BuildsDir $Name) $ExeName))
}

function Get-GameExe {
  $name = Get-BuildName $CurrentFile
  if (-not (Test-Build $name)) { return $null }
  return Join-Path (Join-Path $BuildsDir $name) $ExeName
}

function Get-GameProcess {
  $processName = [IO.Path]::GetFileNameWithoutExtension($ExeName)
  return @(Get-Process -Name $processName -ErrorAction SilentlyContinue)
}

function Stop-Game([string] $Why) {
  foreach ($p in Get-GameProcess) {
    Write-Log "stopping $($p.ProcessName) ($($p.Id)): $Why"
    try { $p.Kill(); $p.WaitForExit(5000) | Out-Null } catch { Write-Log "could not stop: $_" }
  }
}

function Set-Build([string] $Name) {
  $old = Get-BuildName $CurrentFile
  if ($old -and $old -ne $Name) { Set-Content -Path $PreviousFile -Value $old -Encoding ASCII }
  Set-Content -Path $CurrentFile -Value $Name -Encoding ASCII
  Write-Log "current build: $Name (previous: $old)"
}

# ---------------------------------------------------------------------------------------------
# One-shot commands

if ($PSCmdlet.ParameterSetName -eq 'Deploy') {
  $source = (Resolve-Path $Deploy).Path
  if (-not (Test-Path (Join-Path $source $ExeName))) { throw "$source has no $ExeName" }
  $name = '{0}-{1}' -f (Get-Date -Format 'yyyyMMdd-HHmm'), (Split-Path $source -Leaf)
  $target = Join-Path $BuildsDir $name
  New-Item -ItemType Directory -Path $target -Force | Out-Null
  # robocopy exit codes below 8 are success.
  robocopy $source $target /E /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "copy failed (robocopy $LASTEXITCODE)" }
  Set-Build $name
  Stop-Game 'deploying a new build'
  Write-Host "Deployed $name. The watchdog starts it within 2 s."
  exit 0
}

if ($PSCmdlet.ParameterSetName -eq 'Rollback') {
  $current = Get-BuildName $CurrentFile
  $target = Get-BuildName $LastGoodFile
  if (-not $target -or $target -eq $current) { $target = Get-BuildName $PreviousFile }
  if (-not $target) { throw 'There is no earlier build to roll back to.' }
  if ($target -eq $current) { throw "The build to roll back to ($target) is the one running now." }
  if (-not (Test-Build $target)) { throw "The build to roll back to ($target) is missing." }
  Set-Build $target
  Stop-Game 'rolling back'
  Write-Host "Rolled back to $target. The watchdog starts it within 2 s."
  exit 0
}

if ($PSCmdlet.ParameterSetName -eq 'Status') {
  Write-Host "Current:   $(Get-BuildName $CurrentFile)"
  Write-Host "Previous:  $(Get-BuildName $PreviousFile)"
  Write-Host "Last good: $(Get-BuildName $LastGoodFile)"
  Write-Host 'Builds:'
  if (Test-Path $BuildsDir) { Get-ChildItem $BuildsDir -Directory | ForEach-Object { Write-Host "  $($_.Name)" } }
  $running = Get-GameProcess
  if ($running.Count -gt 0) { Write-Host "Unity running: pid $($running[0].Id)" } else { Write-Host 'Unity is not running.' }
  try {
    $h = Invoke-RestMethod -Uri $HealthUrl -TimeoutSec 2
    Write-Host "Station: $($h.state), game connected: $($h.health.gameConnected)"
  } catch { Write-Host 'Station: not answering' }
  exit 0
}

# ---------------------------------------------------------------------------------------------
# The watchdog loop

# Only one watchdog per session.
$mutex = New-Object System.Threading.Mutex($false, 'Local\HaierRallyWatchdog')
if (-not $mutex.WaitOne(0)) { Write-Log 'another watchdog is running; exiting'; exit 0 }

Write-Log "watchdog started (root $Root)"
$restarts = New-Object System.Collections.Generic.List[datetime]
$startedAt = [datetime]::MinValue
$notRespondingSince = $null
$silentSince = $null
$markedGood = $false

while ($true) {
  try {
    $procs = Get-GameProcess
    if ($procs.Count -eq 0) {
      $now = Get-Date
      $recent = @($restarts | Where-Object { $_ -gt $now.AddMinutes(-5) })
      $restarts = New-Object System.Collections.Generic.List[datetime]
      foreach ($r in $recent) { $restarts.Add($r) }
      if ($restarts.Count -ge 5 -and $now -lt $startedAt.AddSeconds(10)) {
        # Crash loop: one start every 10 s. watchdog.ps1 -Rollback is the way out.
        Start-Sleep -Milliseconds 500
        continue
      }
      $exe = Get-GameExe
      if (-not $exe) {
        Write-Log "no game build to start: check $CurrentFile"
        Start-Sleep -Seconds 5
        continue
      }
      Write-Log "starting $exe"
      Start-Process -FilePath $exe -ArgumentList $GameArgs -WorkingDirectory (Split-Path $exe) | Out-Null
      $startedAt = Get-Date
      $restarts.Add($startedAt)
      $notRespondingSince = $null
      $silentSince = $null
      $markedGood = $false
    } else {
      $p = $procs[0]
      $p.Refresh()
      $now = Get-Date
      $inGrace = $now -lt $startedAt.AddSeconds($StartupGraceSeconds)

      # 1. The window has stopped responding (a frozen main thread).
      if (-not $p.Responding -and -not $inGrace) {
        if (-not $notRespondingSince) { $notRespondingSince = $now }
        elseif ($now -gt $notRespondingSince.AddSeconds($HangSeconds)) {
          Stop-Game "not responding for $HangSeconds s"
          $notRespondingSince = $null
          continue
        }
      } else { $notRespondingSince = $null }

      # 2. The station has not heard from the game (it polls every 500 ms in every state).
      $health = $null
      try { $health = Invoke-RestMethod -Uri $HealthUrl -TimeoutSec 1 } catch { $health = $null }
      if ($health -and $health.health.gameConnected -eq $false -and -not $inGrace) {
        if (-not $silentSince) { $silentSince = $now }
        elseif ($now -gt $silentSince.AddSeconds($SilentSeconds)) {
          Stop-Game "no contact with the station for $SilentSeconds s"
          $silentSince = $null
          continue
        }
      } else { $silentSince = $null }

      # 3. A build that has run well for a while is the one to roll back to.
      if (-not $markedGood -and $health -and $health.health.gameConnected -and
          $now -gt $startedAt.AddMinutes($GoodAfterMinutes)) {
        $current = Get-BuildName $CurrentFile
        if ($current -and $current -ne (Get-BuildName $LastGoodFile)) {
          Set-Content -Path $LastGoodFile -Value $current -Encoding ASCII
          Write-Log "last good build: $current"
        }
        $markedGood = $true
      }
    }
  } catch {
    Write-Log "watchdog error: $_"
  }
  Start-Sleep -Milliseconds 500
}
