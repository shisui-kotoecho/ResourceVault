param(
  [string]$BackupRoot = ".\backups",
  [string]$KeyFile = $(if ($env:RV_BACKUP_KEY_FILE) { $env:RV_BACKUP_KEY_FILE } else { "" }),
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
$isEncrypted = -not [string]::IsNullOrWhiteSpace($KeyFile)

if ($isEncrypted) {
  if (!(Test-Path -LiteralPath $KeyFile)) {
    throw "Backup encryption key file not found: '$KeyFile'. Generate one with: node infrastructure/scripts/backup-crypto.mjs generate-key <path-outside-backups>"
  }
  $resolvedKeyFile = (Resolve-Path -LiteralPath $KeyFile).Path
}

$timestamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddTHHmmssZ")
New-Item -ItemType Directory -Force -Path $BackupRoot | Out-Null
$resolvedRoot = (Resolve-Path -LiteralPath $BackupRoot).Path

# Never overwrite an existing backup directory
$candidateDir = Join-Path $resolvedRoot "resourcevault-$timestamp"
if (Test-Path -LiteralPath $candidateDir) {
  $suffix = [System.Guid]::NewGuid().ToString("N").Substring(0, 6)
  $candidateDir = Join-Path $resolvedRoot "resourcevault-$timestamp-$suffix"
}

if ($isEncrypted) {
  # Verify key file is strictly outside both BackupRoot and the backup directory
  $rootWithSep = $resolvedRoot.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
  if ($resolvedKeyFile.StartsWith($rootWithSep, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "Security violation: KeyFile '$resolvedKeyFile' must NOT be stored inside BackupRoot '$resolvedRoot'."
  }
}

New-Item -ItemType Directory -Path $candidateDir | Out-Null
$resolvedOut = (Resolve-Path -LiteralPath $candidateDir).Path

# When encrypting, stage plaintext dumps in an ephemeral temp directory outside the backup directory
$workDir = if ($isEncrypted) {
  $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("rv-backup-stage-" + [System.Guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  $tmp
} else {
  $resolvedOut
}

try {
  Write-Host "[backup] Dumping PostgreSQL database '$PgDb' from container '$PgContainer'..."
  $dumpPath = Join-Path $workDir "postgres.dump"
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = "docker"
  $psi.Arguments = "exec $PgContainer pg_dump -U $PgUser -d $PgDb --format=custom --no-owner --no-acl"
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true

  $proc = [System.Diagnostics.Process]::Start($psi)
  $stderrTask = $proc.StandardError.ReadToEndAsync()
  $fs = [System.IO.File]::Open($dumpPath, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
  try {
    $proc.StandardOutput.BaseStream.CopyTo($fs)
  } finally {
    $fs.Dispose()
  }
  $proc.WaitForExit()
  $stderrText = $stderrTask.GetAwaiter().GetResult()
  if ($proc.ExitCode -ne 0) {
    Remove-Item -Force -ErrorAction SilentlyContinue $dumpPath
    throw "pg_dump failed with exit code $($proc.ExitCode): $stderrText"
  }

  Write-Host "[backup] Archiving persistent storage volume '$StorageVolume'..."
  $storageArchive = Join-Path $workDir "storage.tar.gz"
  & docker run --rm -v "${StorageVolume}:/source:ro" -v "${workDir}:/backup" alpine:3.21 tar -czf /backup/storage.tar.gz -C /source .
  if ($LASTEXITCODE -ne 0) { throw "Storage volume archive failed with exit code $LASTEXITCODE" }

  if ($isEncrypted) {
    Write-Host "[backup] Encrypting backup archives at rest (AES-256-GCM + HKDF-SHA256)..."
    $encDumpPath = Join-Path $resolvedOut "postgres.dump.enc"
    $encStoragePath = Join-Path $resolvedOut "storage.tar.gz.enc"

    & node $cryptoScript encrypt --key-file $resolvedKeyFile --input $dumpPath --output $encDumpPath --label "postgres.dump"
    if ($LASTEXITCODE -ne 0) { throw "Failed to encrypt postgres.dump" }

    & node $cryptoScript encrypt --key-file $resolvedKeyFile --input $storageArchive --output $encStoragePath --label "storage.tar.gz"
    if ($LASTEXITCODE -ne 0) { throw "Failed to encrypt storage.tar.gz" }

    Write-Host "[backup] Writing SHA-256 checksums and encrypted manifest..."
    $dumpHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $encDumpPath).Hash.ToLower()
    $storageHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $encStoragePath).Hash.ToLower()
    @("$dumpHash  postgres.dump.enc", "$storageHash  storage.tar.gz.enc") | Set-Content -Encoding Ascii (Join-Path $resolvedOut "checksums.sha256")

    $manifest = [ordered]@{
      service       = "resourcevault"
      createdAt     = $timestamp
      database      = $PgDb
      storageVolume = $StorageVolume
      encrypted     = $true
      cipher        = "aes-256-gcm-chunked-v1"
      files         = @("postgres.dump.enc", "storage.tar.gz.enc", "checksums.sha256")
    }
    $manifest | ConvertTo-Json -Depth 3 | Set-Content -Encoding UTF8 (Join-Path $resolvedOut "manifest.json")
  } else {
    Write-Warning "[backup] Creating UNENCRYPTED backup. Pass -KeyFile <path> (or set RV_BACKUP_KEY_FILE) for AES-256-GCM encryption at rest."
    Write-Host "[backup] Writing SHA-256 checksums and manifest..."
    $dumpHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $dumpPath).Hash.ToLower()
    $storageHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $storageArchive).Hash.ToLower()
    @("$dumpHash  postgres.dump", "$storageHash  storage.tar.gz") | Set-Content -Encoding Ascii (Join-Path $resolvedOut "checksums.sha256")

    $manifest = [ordered]@{
      service       = "resourcevault"
      createdAt     = $timestamp
      database      = $PgDb
      storageVolume = $StorageVolume
      encrypted     = $false
      files         = @("postgres.dump", "storage.tar.gz", "checksums.sha256")
    }
    $manifest | ConvertTo-Json -Depth 3 | Set-Content -Encoding UTF8 (Join-Path $resolvedOut "manifest.json")
  }

  Write-Host "[backup] Complete: $resolvedOut"
} finally {
  if ($isEncrypted -and (Test-Path -LiteralPath $workDir)) {
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue -LiteralPath $workDir
  }
}
