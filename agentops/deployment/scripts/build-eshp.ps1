[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$ProjectRoot,

  [Parameter(Mandatory = $true)]
  [string]$Output,

  [string]$ImageName = 'eshp:latest'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$project = (Resolve-Path -LiteralPath $ProjectRoot).Path
$buildDir = Join-Path $project 'docker\build'
$dockerfile = Join-Path $buildDir 'Dockerfile'
$outputPath = [IO.Path]::GetFullPath($Output)
$outputDir = Split-Path -Parent $outputPath

if (-not (Test-Path -LiteralPath $project -PathType Container)) {
  throw "Project root not found: $project"
}
if (-not (Test-Path -LiteralPath $buildDir -PathType Container)) {
  throw "ESHP build directory not found: $buildDir"
}
if (-not (Test-Path -LiteralPath $dockerfile -PathType Leaf)) {
  throw "Dockerfile not found: $dockerfile"
}
if (-not (Test-Path -LiteralPath (Join-Path $buildDir 'wheels') -PathType Container)) {
  throw "Offline wheels directory not found: $buildDir\wheels"
}

$sourceItems = @('src', 'alembic', 'pyproject.toml', 'alembic.ini', 'README.md')
foreach ($item in $sourceItems) {
  $source = Join-Path $project $item
  if (-not (Test-Path -LiteralPath $source)) {
    throw "Required ESHP build input not found: $source"
  }
}

$buildPrefix = $buildDir.TrimEnd('\') + '\'
foreach ($dirName in @('src', 'alembic')) {
  $target = Join-Path $buildDir $dirName
  if (Test-Path -LiteralPath $target) {
    $resolvedTarget = (Resolve-Path -LiteralPath $target).Path
    if (-not $resolvedTarget.StartsWith($buildPrefix, [StringComparison]::OrdinalIgnoreCase)) {
      throw "Refusing to replace directory outside build context: $resolvedTarget"
    }
    Remove-Item -LiteralPath $resolvedTarget -Recurse -Force
  }
  Copy-Item -LiteralPath (Join-Path $project $dirName) -Destination $target -Recurse -Force
}

foreach ($fileName in @('pyproject.toml', 'alembic.ini', 'README.md')) {
  Copy-Item -LiteralPath (Join-Path $project $fileName) -Destination (Join-Path $buildDir $fileName) -Force
}

New-Item -ItemType Directory -Path $outputDir -Force | Out-Null

Push-Location -LiteralPath $buildDir
try {
  Write-Output "[eshp-build] docker build -f $dockerfile -t $ImageName $buildDir"
  & docker build -f $dockerfile -t $ImageName $buildDir
  if ($LASTEXITCODE -ne 0) { throw "docker build failed with exit code $LASTEXITCODE" }

  Write-Output "[eshp-build] docker save -o $outputPath $ImageName"
  & docker save -o $outputPath $ImageName
  if ($LASTEXITCODE -ne 0) { throw "docker save failed with exit code $LASTEXITCODE" }

  $info = Get-Item -LiteralPath $outputPath
  $hash = (Get-FileHash -LiteralPath $outputPath -Algorithm SHA256).Hash.ToLowerInvariant()
  Write-Output "[eshp-build] complete bytes=$($info.Length) sha256=$hash path=$outputPath"
} finally {
  Pop-Location
}
