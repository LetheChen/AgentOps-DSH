# Run one queued image build on the Windows host, then exit.
#
# No background service: the Web panel enqueues a job and prints the exact
# command to run. This script executes the queue once and returns.
#
#   pwsh -File packages/agentops/deploy/run-host-build.ps1
#   pwsh -File packages/agentops/deploy/run-host-build.ps1 --check

[CmdletBinding()]
param(
  [switch]$Check
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$env:AGENTOPS_BUILD_QUEUE_DIR = if ($env:AGENTOPS_BUILD_QUEUE_DIR) { $env:AGENTOPS_BUILD_QUEUE_DIR } else { Join-Path $HOME '.dsh\agentops\build-queue' }
$env:AGENTOPS_BUILD_LOG_DIR = if ($env:AGENTOPS_BUILD_LOG_DIR) { $env:AGENTOPS_BUILD_LOG_DIR } else { Join-Path $HOME '.dsh\agentops\build-logs' }
$env:DSH_HOME = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME '.dsh' }

Set-Location $repoRoot
if ($Check) {
  node packages/agentops/deploy/host-build-agent.mjs --check
} else {
  node packages/agentops/deploy/host-build-agent.mjs
}
