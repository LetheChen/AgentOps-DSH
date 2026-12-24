[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$ProjectRoot,

  [Parameter(Mandatory = $true)]
  [string]$Output,

  [string]$ImageName = 'process-prediction:latest'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$project = (Resolve-Path -LiteralPath $ProjectRoot).Path
$dockerfile = Join-Path $project 'docker\Dockerfile'
$outputPath = [IO.Path]::GetFullPath($Output)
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
  Write-Output "[process-prediction-build] docker build -f $dockerfile -t $ImageName $project"
  & docker build -f $dockerfile -t $ImageName $project
  if ($LASTEXITCODE -ne 0) { throw "docker build failed with exit code $LASTEXITCODE" }

  Write-Output "[process-prediction-build] docker save -o $outputPath $ImageName"
  & docker save -o $outputPath $ImageName
  if ($LASTEXITCODE -ne 0) { throw "docker save failed with exit code $LASTEXITCODE" }

  $info = Get-Item -LiteralPath $outputPath
  $hash = (Get-FileHash -LiteralPath $outputPath -Algorithm SHA256).Hash.ToLowerInvariant()
  Write-Output "[process-prediction-build] complete bytes=$($info.Length) sha256=$hash path=$outputPath"
} finally {
  Pop-Location
}
