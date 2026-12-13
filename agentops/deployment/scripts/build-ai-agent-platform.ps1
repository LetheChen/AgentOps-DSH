[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$ProjectRoot,

  [Parameter(Mandatory = $true)]
  [string]$Output
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$project = (Resolve-Path -LiteralPath $ProjectRoot).Path
$dockerfile = Join-Path $project 'docker\Dockerfile'
$outputPath = [System.IO.Path]::GetFullPath($Output)
$outputDir = Split-Path -Parent $outputPath

if (-not (Test-Path -LiteralPath $project -PathType Container)) {
  throw "Project root not found: $project"
}
if (-not (Test-Path -LiteralPath $dockerfile -PathType Leaf)) {
  throw "Dockerfile not found: $dockerfile"
}

New-Item -ItemType Directory -Path $outputDir -Force | Out-Null

Push-Location -LiteralPath $project
try {
  Write-Output "[ai-platform-build] docker build -f $dockerfile -t ai-agent-platform:latest $project"
  & docker build -f $dockerfile -t ai-agent-platform:latest $project
  if ($LASTEXITCODE -ne 0) { throw "docker build failed with exit code $LASTEXITCODE" }

  Write-Output "[ai-platform-build] docker save -o $outputPath ai-agent-platform:latest"
  & docker save -o $outputPath ai-agent-platform:latest
  if ($LASTEXITCODE -ne 0) { throw "docker save failed with exit code $LASTEXITCODE" }

  $info = Get-Item -LiteralPath $outputPath
  $hash = (Get-FileHash -LiteralPath $outputPath -Algorithm SHA256).Hash.ToLowerInvariant()
  Write-Output "[ai-platform-build] complete bytes=$($info.Length) sha256=$hash path=$outputPath"
} finally {
  Pop-Location
}