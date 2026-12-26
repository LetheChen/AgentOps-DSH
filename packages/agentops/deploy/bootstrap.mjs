#!/usr/bin/env node
/**
 * Container bootstrap: make the AgentOps packages resolvable inside the DSH
 * profile, then hand over to `dsh web`.
 *
 * The preset layer references tools by package name (`@agentops/dsh-task/tools`)
 * because file paths never start inside a preset. That means the profile needs
 * real `node_modules/@agentops/*` entries, which is exactly what this does —
 * one symlink per package, created once per container start.
 */

import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync } from 'node:fs'
import { homedir, networkInterfaces } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { seedAgentOps } from './seed-agentops.mjs'

const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh')
const logFile = process.env.AGENTOPS_LOG_FILE?.trim() || join(dshHome, 'logs', 'agentops-dsh.log')
const logDir = dirname(logFile)
const profileDir = join(dshHome, 'profiles', 'web')
const packagesDir = resolve('/app/packages/agentops')
const cliEntry = resolve('/app/apps/cli/lib/bin.js')
const linkRoot = join(profileDir, 'node_modules', '@agentops')

function defaultRouteInterface() {
  try {
    const lines = readFileSync('/proc/net/route', 'utf8').trim().split('\n').slice(1)
    for (const line of lines) {
      const columns = line.trim().split(/\s+/)
      if (columns[1] !== '00000000') continue
      const flags = Number.parseInt(columns[3] ?? '', 16)
      if (Number.isFinite(flags) && (flags & 2) !== 0) return columns[0]
    }
  } catch {
    // Non-Linux platforms or restricted procfs fall back to the first non-loopback IPv4.
  }
  return undefined
}

/** Select the concrete container address DSH may bind without exposing a wildcard. */
function bindHost() {
  const configured = process.env.AGENTOPS_BIND_HOST?.trim()
  if (configured !== undefined && configured !== '') return configured
  const interfaces = networkInterfaces()
  const preferred = defaultRouteInterface()
  if (preferred !== undefined) {
    for (const address of interfaces[preferred] ?? []) {
      if (address.family === 'IPv4' && !address.internal) return address.address
    }
  }
  for (const addresses of Object.values(interfaces)) {
    for (const address of addresses ?? []) {
      if (address.family === 'IPv4' && !address.internal) return address.address
    }
  }
  return '127.0.0.1'
}

/** Admit explicit public authorities without granting wildcard host access. */
function trustedHostArgs() {
  const value = process.env.AGENTOPS_TRUSTED_HOSTS?.trim()
  if (value === undefined || value === '') return []
  const hosts = value.split(',').map(host => host.trim()).filter(host => host !== '')
  return hosts.flatMap(host => ['--trusted-host', host])
}

const PACKAGES = ['browser', 'host', 'knowledge', 'dag', 'task', 'evaluation', 'vault', 'capability', 'channel-gateway',
  'log-collection',
  'deployment',
  'ui-capability',
  'security',
  'db',
  'workflow-catalog',
  'client',
  'bundle',
]

function run(command, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const stdio = options.stdio ?? ['inherit', 'pipe', 'pipe']
    const child = spawn(command, args, { ...options, stdio })
    if (stdio !== 'ignore') {
      child.stdout?.on('data', chunk => {
        appendFileSync(logFile, chunk)
        process.stdout.write(chunk)
      })
      child.stderr?.on('data', chunk => {
        appendFileSync(logFile, chunk)
        process.stderr.write(chunk)
      })
    }
    child.on('exit', code => code === 0 ? resolvePromise() : reject(new Error(`${command} exited ${code}`)))
    child.on('error', reject)
  })
}

async function main() {
  mkdirSync(logDir, { recursive: true })
  // 1) Let DSH create a complete profile first; an empty directory would be invalid.
  await run(process.execPath, [cliEntry, '--profile', 'web', '--dump-config'], { stdio: 'ignore' }).catch(() => {
    // dump-config can fail without printing anything harmful; the real boot below is authoritative.
  })

  // 2) Link local packages so preset rows resolve by name.
  mkdirSync(linkRoot, { recursive: true })
  for (const name of PACKAGES) {
    const target = join(packagesDir, name)
    const link = join(linkRoot, `dsh-${name}`)
    if (!existsSync(target)) continue
    const existing = lstatSync(link, { throwIfNoEntry: false })
    if (existing !== undefined) {
      // A profile copied from another checkout carries a real directory, not a
      // link. Resolve it to this image's package so the runtime never boots an
      // older copy of the same package name.
      const linkedTarget = existing.isSymbolicLink() ? readlinkSync(link) : ''
      if (linkedTarget === target) continue
      rmSync(link, { recursive: true, force: true })
    }
    symlinkSync(target, link, 'dir')
  }

  // 3) Seed the migrated Agent and workflow catalogues without overwriting local edits.
  const seeded = seedAgentOps({ dshHome })
  console.log(`assets: copied ${seeded.copied.length}, skipped ${seeded.skipped.length}`)

  // 4) Start the host with both deployment rows and generated Agent presets.
  await run(process.execPath, [
    cliEntry, '--profile', 'web',
    '--patch', '/etc/agentops/agentops.patch.yml',
    '--patch', '/app/packages/agentops/browser/cordis.patch.yml',
    '--patch', '/app/packages/agentops/bundle/presets/agents.generated.patch.yml',
    '--patch', '/app/packages/agentops/bundle/cordis.patch.yml',
    '--host', bindHost(), '--port', '3080',
    ...trustedHostArgs(),
    '--no-open',
  ])
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
