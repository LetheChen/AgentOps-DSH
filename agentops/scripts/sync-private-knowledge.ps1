[CmdletBinding()]
param(
  [ValidateSet('Push', 'Pull')]
  [string]$Direction = 'Push',

  [string]$PrivateRepo = 'E:\GitHub\AgentOps-Knowledge-Base',

  [string]$MainRepoRoot = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($MainRepoRoot)) {
  $MainRepoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
}
$MainRepoRoot = (Resolve-Path -LiteralPath $MainRepoRoot).Path
$PrivateRepo = (Resolve-Path -LiteralPath $PrivateRepo).Path

$privateDirs = @(
  '业务资产\智能审批',
  '运维管理\项目部署档案'
)

function Copy-Tree {
  param([string]$Source, [string]$Destination)
  if (-not (Test-Path -LiteralPath $Source -PathType Container)) { return 0 }
  New-Item -ItemType Directory -Path $Destination -Force | Out-Null
  $count = 0
  Get-ChildItem -LiteralPath $Source -Recurse -File -Force | ForEach-Object {
    $relative = $_.FullName.Substring($Source.Length).TrimStart('\')
    $target = Join-Path $Destination $relative
    $targetDir = Split-Path -Parent $target
    New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
    Copy-Item -LiteralPath $_.FullName -Destination $target -Force
    $count++
  }
  return $count
}

$total = 0
foreach ($relative in $privateDirs) {
  $mainPath = Join-Path $MainRepoRoot (Join-Path 'packages\agentops\knowledge-base' $relative)
  $privatePath = Join-Path $PrivateRepo $relative
  if ($Direction -eq 'Push') {
    $copied = Copy-Tree -Source $mainPath -Destination $privatePath
    Write-Output "[kb-private] push $relative -> $privatePath ($copied file(s))"
  } else {
    $copied = Copy-Tree -Source $privatePath -Destination $mainPath
    Write-Output "[kb-private] pull $relative -> $mainPath ($copied file(s))"
  }
  $total += $copied
}
Write-Output "[kb-private] complete direction=$Direction files=$total"
