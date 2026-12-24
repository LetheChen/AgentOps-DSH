[CmdletBinding()]
param(
  [string]$ProjectRoot = 'E:\GitHub\AgentOps-DSH',
  [string]$Output = 'E:\GitHub\AgentOps-DSH\output\migration\agentops-dsh_latest.tar',
  [string]$ImageName = 'agentops-dsh:latest'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$project = (Resolve-Path -LiteralPath $ProjectRoot).Path
$dockerfile = Join-Path $project 'packages\agentops\deploy\Dockerfile'
$outputPath = [IO.Path]::GetFullPath($Output)
$outputDir = Split-Path -Parent $outputPath
$manifestPath = Join-Path $outputDir 'agentops-dsh-release-manifest.json'
$manifestDigestPath = Join-Path $outputDir 'agentops-dsh-release-manifest.sha256'
if (-not (Test-Path -LiteralPath $dockerfile -PathType Leaf)) { throw "Dockerfile not found: $dockerfile" }
New-Item -ItemType Directory -Path $outputDir -Force | Out-Null

$bundleFiles = [ordered]@{
  'docker-compose.yml' = 'packages\agentops\deploy\docker-compose.yml'
  'agentops.patch.yml' = 'packages\agentops\deploy\agentops.patch.yml'
  'bootstrap.mjs' = 'packages\agentops\deploy\bootstrap.mjs'
  'healthcheck.mjs' = 'packages\agentops\deploy\healthcheck.mjs'
  'deploy-agentops-dsh.sh' = 'agentops\deployment\scripts\deploy-agentops-dsh.sh'
}

function Add-ArtifactFile {
  param(
    [System.Collections.Generic.List[object]]$Files,
    [string]$RelativePath,
    [string]$Path
  )
  $info = Get-Item -LiteralPath $Path
  $hash = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
  $Files.Add([ordered]@{
    path = $RelativePath
    bytes = $info.Length
    sha256 = $hash
  })
}

Push-Location -LiteralPath $project
try {
  $commit = (& git rev-parse HEAD).Trim()
  if ($LASTEXITCODE -ne 0) { throw 'git rev-parse HEAD failed' }
  Write-Output "[agentops-build] docker build -f $dockerfile -t $ImageName $project"
  & docker build -f $dockerfile --build-arg "GIT_COMMIT=$commit" -t $ImageName $project
  if ($LASTEXITCODE -ne 0) { throw "docker build failed with exit code $LASTEXITCODE" }
  Write-Output "[agentops-build] docker save -o $outputPath $ImageName"
  & docker save -o $outputPath $ImageName
  if ($LASTEXITCODE -ne 0) { throw "docker save failed with exit code $LASTEXITCODE" }

  foreach ($entry in $bundleFiles.GetEnumerator()) {
    $source = Join-Path $project $entry.Value
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "Bundle file not found: $source" }
    Copy-Item -LiteralPath $source -Destination (Join-Path $outputDir $entry.Key) -Force
  }

  $artifactFiles = [System.Collections.Generic.List[object]]::new()
  Add-ArtifactFile -Files $artifactFiles -RelativePath 'agentops-dsh_latest.tar' -Path $outputPath
  foreach ($name in $bundleFiles.Keys) {
    Add-ArtifactFile -Files $artifactFiles -RelativePath $name -Path (Join-Path $outputDir $name)
  }

  $shortCommit = $commit.Substring(0, [Math]::Min(8, $commit.Length))
  $manifest = [ordered]@{
    schemaVersion = 1
    releaseId = "build-$([DateTime]::UtcNow.ToString('yyyyMMddHHmmss'))-$shortCommit"
    gitSha = $commit
    dirty = $null
    builtAt = [DateTime]::UtcNow.ToString('o')
    builder = 'agentops-dsh'
    imageName = $ImageName
    artifactFiles = @($artifactFiles)
  }
  $manifestText = ($manifest | ConvertTo-Json -Depth 8) + "`r`n"
  [IO.File]::WriteAllText($manifestPath, $manifestText, [Text.UTF8Encoding]::new($false))
  $manifestHash = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash.ToLowerInvariant()
  [IO.File]::WriteAllText($manifestDigestPath, "$manifestHash  agentops-dsh-release-manifest.json`r`n", [Text.UTF8Encoding]::new($false))
  Write-Output "[agentops-build] complete image=$outputPath bundle=$($bundleFiles.Count) files manifest=$manifestPath"
} finally { Pop-Location }
