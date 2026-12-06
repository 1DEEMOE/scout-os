<#
.SYNOPSIS
  One-command owner workflow for Nodwright discovery on Windows (development validation only).
.DESCRIPTION
  Checks prerequisites, extracts ONE bounding box of Overture Places with DuckDB, records release and provenance, validates the file,
  verifies the schema, runs the discovery scan and writes a review package under -OutDir. Reads no Nodwright database, sends nothing,
  stores no credentials. Run from anywhere; it locates the repository itself.
.EXAMPLE
  .\scripts\apex-discovery.ps1 -Profile .\docs\apex\examples\ascend-auto-glass.profile.json -Inspect -Search "auto,car,taxi,truck,rental,dealer,collision,glass"
  .\scripts\apex-discovery.ps1 -Profile .\my-profile.json            # after choosing exact labels
#>
param(
  [Parameter(Mandatory = $true)][string]$Profile,
  [string]$Release = "2026-11-18.0",
  [string]$OutDir = "apex-runs",
  [switch]$Inspect,
  [string]$Search = "",
  [switch]$FetchTaxonomy,
  [string]$InputFile = ""
)
$ErrorActionPreference = "Stop"
function Need([string]$cmd, [string]$hint) {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { Write-Host "MISSING PREREQUISITE: $cmd. $hint" -ForegroundColor Red; exit 1 }
}
Need "node" "Install Node 22 LTS: winget install OpenJS.NodeJS.LTS (then reopen this window)."
Need "pnpm" "Install pnpm: npm install -g pnpm"
if ($InputFile -eq "") { Need "duckdb" "Install DuckDB CLI: winget install DuckDB.cli (then reopen this window)." }
$root = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $root
if (-not (Test-Path (Join-Path $root "node_modules"))) { Write-Host "Installing dependencies (one time)..."; pnpm install --frozen-lockfile; if ($LASTEXITCODE -ne 0) { exit 1 } }
$profilePath = (Resolve-Path $Profile).Path
$a = @("exec", "tsx", "packages/core/scripts/discovery-run.ts", "--profile", $profilePath, "--release", $Release, "--out-dir", $OutDir)
if ($Inspect) { $a += "--inspect" }
if ($Search -ne "") { $a += @("--search", $Search) }
if ($FetchTaxonomy) { $a += "--fetch-taxonomy" }
if ($InputFile -ne "") { $a += @("--input", (Resolve-Path $InputFile).Path) }
& pnpm @a
exit $LASTEXITCODE
