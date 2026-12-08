$envFile = Join-Path $PSScriptRoot "..\docker\postgres.env"
if (-not (Test-Path -LiteralPath $envFile)) {
  throw "Missing docker\postgres.env. Copy docker\postgres.env.example and set a local password first."
}

$settings = @{}
Get-Content -LiteralPath $envFile | ForEach-Object {
  if ($_ -match '^\s*([^#=]+)=(.*)$') {
    $settings[$matches[1].Trim()] = $matches[2].Trim()
  }
}

foreach ($key in @("POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB")) {
  if (-not $settings[$key]) {
    throw "docker\postgres.env must define $key."
  }
}

$user = [Uri]::EscapeDataString($settings["POSTGRES_USER"])
$password = [Uri]::EscapeDataString($settings["POSTGRES_PASSWORD"])
$database = [Uri]::EscapeDataString($settings["POSTGRES_DB"])
$connectionString = "postgresql://${user}:${password}@localhost:5432/${database}?schema=public"

$env:DATABASE_URL = $connectionString
$env:DATABASE_URL_UNPOOLED = $connectionString
$env:COPY_TARGET_DATABASE = $settings["POSTGRES_DB"]
$env:COPY_TARGET_ROLE = $settings["POSTGRES_USER"]
Write-Host "DATABASE_URL and DATABASE_URL_UNPOOLED now target local Docker PostgreSQL in this PowerShell session."
