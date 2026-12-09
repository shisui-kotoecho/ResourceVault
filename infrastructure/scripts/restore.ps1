param(
  [Parameter(Mandatory = $true)][string]$BackupDir,
  [string]$KeyFile = $(if ($env:RV_BACKUP_KEY_FILE) { $env:RV_BACKUP_KEY_FILE } else { "" }),
  [switch]$Yes,
  [string]$PgContainer = $(if ($env:RV_PG_CONTAINER) { $env:RV_PG_CONTAINER } else { "resourcevault-postgres" }),
  [string]$PgUser = $(if ($env:POSTGRES_USER) { $env:POSTGRES_USER } else { "resourcevault" }),
  [string]$PgDb = $(if ($env:POSTGRES_DB) { $env:POSTGRES_DB } else { "resourcevault" }),
  [string]$StorageVolume = $(if ($env:RV_STORAGE_VOLUME) { $env:RV_STORAGE_VOLUME } else { "resourcevault_storage" })
)

$ErrorActionPreference = "Stop"

function Assert-SafeIdentifier([string]$Value, [string]$Name) {
  if ([string]::IsNullOrWhiteSpace($Value) -or ($Value -notmatch '^[A-Za-z0-9_.-]+$')) {
    throw "Invalid $Name '$Value': only alphanumeric characters, dots, underscores, and hyphens are allowed."
  }
}

Assert-SafeIdentifier $PgContainer "PgContainer"
Assert-SafeIdentifier $PgUser "PgUser"
Assert-SafeIdentifier $PgDb "PgDb"
Assert-SafeIdentifier $StorageVolume "StorageVolume"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$cryptoScript = Join-Path $scriptDir "backup-crypto.mjs"
$resolvedDir = (Resolve-Path -LiteralPath $BackupDir).Path
$checksumsPath = Join-Path $resolvedDir "checksums.sha256"

$encDumpPath = Join-Path $resolvedDir "postgres.dump.enc"
$encStoragePath = Join-Path $resolvedDir "storage.tar.gz.enc"
$plainDumpPath = Join-Path $resolvedDir "postgres.dump"
$plainStoragePath = Join-Path $resolvedDir "storage.tar.gz"

$isEncrypted = (Test-Path -LiteralPath $encDumpPath) -or (Test-Path -LiteralPath $encStoragePath)

if ($isEncrypted) {
  if (!(Test-Path -LiteralPath $encDumpPath) -or !(Test-Path -LiteralPath $encStoragePath)) {
    throw "Encrypted backup directory must contain both postgres.dump.enc and storage.tar.gz.enc"
  }
  if ([string]::IsNullOrWhiteSpace($KeyFile) -or !(Test-Path -LiteralPath $KeyFile)) {
    throw "Encrypted backup requires a valid -KeyFile <path> (or RV_BACKUP_KEY_FILE env var)."
  }
  $resolvedKeyFile = (Resolve-Path -LiteralPath $KeyFile).Path
  $expectedFiles = @("postgres.dump.enc", "storage.tar.gz.enc")
} else {
  if (!(Test-Path -LiteralPath $plainDumpPath) -or !(Test-Path -LiteralPath $plainStoragePath)) {
    throw "Backup directory must contain postgres.dump and storage.tar.gz (or encrypted .enc archives)"
  }
  $expectedFiles = @("postgres.dump", "storage.tar.gz")
}

if (!(Test-Path -LiteralPath $checksumsPath)) {
  throw "Missing checksums.sha256 in backup directory '$resolvedDir'; refusing to restore unverified backup."
}

Write-Host "[restore] Verifying SHA-256 checksums before decryption/restoration..."
$verifiedFiles = New-Object 'System.Collections.Generic.HashSet[string]'
$rawLines = Get-Content -LiteralPath $checksumsPath | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
if ($rawLines.Count -eq 0) {
  throw "checksums.sha256 is empty; refusing to restore."
}

foreach ($line in $rawLines) {
  if ($line -notmatch '^([a-fA-F0-9]{64})\s+\*?([^\s/\\]+)$') {
    throw "Malformed or unsafe entry in checksums.sha256: '$line'"
  }
  $expectedHash = $matches[1].ToLower()
  $entryName = $matches[2]
  if ($expectedFiles -notcontains $entryName) {
    throw "Unexpected file '$entryName' in checksums.sha256."
  }
  $targetFile = Join-Path $resolvedDir $entryName
  $actualHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $targetFile).Hash.ToLower()
  if ($actualHash -ne $expectedHash) {
    throw "Checksum mismatch for ${entryName}: expected $expectedHash, got $actualHash"
  }
  [void]$verifiedFiles.Add($entryName)
}

foreach ($required in $expectedFiles) {
  if (-not $verifiedFiles.Contains($required)) {
    throw "checksums.sha256 is missing required entry '$required'."
  }
}

$decryptStageDir = $null
try {
  if ($isEncrypted) {
    $decryptStageDir = Join-Path ([System.IO.Path]::GetTempPath()) ("rv-restore-stage-" + [System.Guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $decryptStageDir | Out-Null

    Write-Host "[restore] Authenticating and decrypting AES-256-GCM backup archives before touching database..."
    $restoreDumpPath = Join-Path $decryptStageDir "postgres.dump"
    $restoreStorageDir = $decryptStageDir
    $restoreStoragePath = Join-Path $decryptStageDir "storage.tar.gz"

    & node $cryptoScript decrypt --key-file $resolvedKeyFile --input $encDumpPath --output $restoreDumpPath --label "postgres.dump"
    if ($LASTEXITCODE -ne 0) { throw "Failed to authenticate/decrypt postgres.dump.enc; target database was NOT modified." }

    & node $cryptoScript decrypt --key-file $resolvedKeyFile --input $encStoragePath --output $restoreStoragePath --label "storage.tar.gz"
    if ($LASTEXITCODE -ne 0) { throw "Failed to authenticate/decrypt storage.tar.gz.enc; target database was NOT modified." }
  } else {
    $restoreDumpPath = $plainDumpPath
    $restoreStorageDir = $resolvedDir
  }

  if (-not $Yes) {
    Write-Warning "This will overwrite database '$PgDb' and volume '$StorageVolume'. Stop the web container first (docker compose stop web) if it is running."
    $confirm = Read-Host "Type RESTORE to continue"
    if ($confirm -ne "RESTORE") {
      Write-Host "[restore] Aborted."
      exit 1
    }
  }

  Write-Host "[restore] Restoring PostgreSQL database '$PgDb'..."
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = "docker"
  $psi.Arguments = "exec -i $PgContainer pg_restore -U $PgUser -d $PgDb --clean --if-exists --no-owner --no-acl"
  $psi.UseShellExecute = $false
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true

  $proc = [System.Diagnostics.Process]::Start($psi)
  $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
  $stderrTask = $proc.StandardError.ReadToEndAsync()
  $fs = [System.IO.File]::OpenRead($restoreDumpPath)
  try {
    $fs.CopyTo($proc.StandardInput.BaseStream)
  } finally {
    $fs.Dispose()
    $proc.StandardInput.Close()
  }
  $proc.WaitForExit()
  $null = $stdoutTask.GetAwaiter().GetResult()
  $stderrText = $stderrTask.GetAwaiter().GetResult()
  if ($proc.ExitCode -ne 0) {
    throw "pg_restore failed with exit code $($proc.ExitCode): $stderrText"
  }

  Write-Host "[restore] Restoring persistent storage volume '$StorageVolume'..."
  & docker run --rm -v "${StorageVolume}:/target" -v "${restoreStorageDir}:/backup:ro" alpine:3.21 sh -c "rm -rf /target/* /target/.[!.]* /target/..?* 2>/dev/null || true; tar -xzf /backup/storage.tar.gz -C /target"
  if ($LASTEXITCODE -ne 0) { throw "Storage volume restore failed with exit code $LASTEXITCODE" }

  Write-Host "[restore] Complete. Start the web container ('docker compose start web') to verify migrations and health."
} finally {
  if ($decryptStageDir -and (Test-Path -LiteralPath $decryptStageDir)) {
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue -LiteralPath $decryptStageDir
  }
}
