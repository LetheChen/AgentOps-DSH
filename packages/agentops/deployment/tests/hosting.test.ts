import assert from 'node:assert/strict'
import test from 'node:test'

import { CapabilityStore } from '@agentops/dsh-capability'
import type { MasterKey } from '../../vault/src/crypto.ts'

import { HostingService, normalizeHostingDraft } from '../src/hosting.ts'
import { DeploymentError } from '../src/types.ts'

const KEY: MasterKey = { key: Buffer.alloc(32, 7), source: 'env' }

function buildConfig(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    instanceId: 'build-app',
    tenantKey: 'tenant-a',
    ownerDomain: 'operations',
    access: { presets: ['build_operator'] },
    localRoot: 'C:/app',
    cwd: '.',
    command: ['./build.sh'],
    timeoutMs: 10000,
    outputs: ['image/app.tar'],
    manifest: 'image/release-manifest.json',
    manifestDigest: 'image/release-manifest.sha256',
    imageName: 'app:latest',
  }
}

function deploymentConfig(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    instanceId: 'deploy-app',
    tenantKey: 'tenant-a',
    ownerDomain: 'operations',
    sshInstanceId: 'ssh-1',
    access: { presets: ['deploy_operator'], operations: ['plan', 'release', 'status', 'rollback'] },
    artifact: {
      localRoot: 'C:/app',
      bundleRoot: 'docker',
      updateFiles: ['image/app.tar'],
      firstInstallFiles: ['image/app.tar'],
      manifest: 'image/release-manifest.json',
      manifestDigest: 'image/release-manifest.sha256',
    },
    environment: { installedEnvFile: '/opt/app/.env', remotePermissions: '0600', cleanup: 'always' },
    remote: {
      workRoot: '/tmp/release',
      targetPath: '/opt/app',
      lockPath: '/tmp/release.lock',
      imageName: 'app:latest',
      backupTagPrefix: 'app:backup',
      containerName: 'app',
      composeFile: '/opt/app/docker-compose.yml',
      scriptPath: '/opt/app/deploy.sh',
      scriptVersion: 'v1',
      scriptSha256: 'a'.repeat(64),
      commandTimeoutMs: 10000,
      sudoMode: 'non-interactive',
      firstInstallCommand: ['sudo', '/opt/app/deploy.sh', '--image', '{workDir}/image/app.tar'],
      updateCommand: ['sudo', '/opt/app/deploy.sh', '--image', '{workDir}/image/app.tar'],
      rollbackCommand: ['sudo', '/opt/app/deploy.sh', '--rollback'],
    },
    migration: { mode: 'always', backupBeforeMigrate: true, backupRetentionDays: 7 },
    health: { timeoutMs: 10000, checks: [['curl', '-fsS', 'http://127.0.0.1/health']] },
  }
}

function sshInstance(capabilities: CapabilityStore): void {
  capabilities.saveInstance({
    instanceId: 'ssh-1',
    capabilityId: 'ssh',
    name: 'production',
    config: { host: '10.0.0.1', port: 22, username: 'ops', auth_type: 'password', host_key_sha256: 'SHA256:pin' },
    secret: 'secret',
  })
}

void test('normalizes a valid build draft without writing', () => {
  const result = normalizeHostingDraft({ kind: 'build', instanceId: 'build-app', name: 'APP build', config: buildConfig() })
  assert.equal(result.capabilityId, 'artifact-build')
  assert.deepEqual(result.warnings, [])
})

void test('rejects an invalid instance id', () => {
  assert.throws(
    () => normalizeHostingDraft({ kind: 'build', instanceId: '../escape', name: 'x', config: buildConfig() }),
    (error: unknown) => error instanceof DeploymentError && error.code === 'DEPLOYMENT_CONFIG_INVALID',
  )
})

void test('create refuses an unknown SSH instance before writing either row', () => {
  const capabilities = new CapabilityStore(':memory:', KEY)
  try {
    const service = new HostingService(capabilities, {} as never)
    assert.throws(
      () => service.create(
        { kind: 'build', instanceId: 'build-app', name: 'APP build', config: buildConfig() },
        { kind: 'deployment', instanceId: 'deploy-app', name: 'APP deploy', config: deploymentConfig() },
      ),
      (error: unknown) => error instanceof DeploymentError && error.code === 'DEPLOYMENT_SSH_AUTH_FAILED',
    )
    assert.equal(capabilities.getInstance('build-app'), null)
    assert.equal(capabilities.getInstance('deploy-app'), null)
  } finally {
    capabilities.close()
  }
})

void test('create writes both instances disabled and binds build_operator and deploy_operator', () => {
  const capabilities = new CapabilityStore(':memory:', KEY)
  try {
    sshInstance(capabilities)
    const service = new HostingService(capabilities, {} as never)
    const result = service.create(
      { kind: 'build', instanceId: 'build-app', name: 'APP build', config: buildConfig() },
      { kind: 'deployment', instanceId: 'deploy-app', name: 'APP deploy', config: deploymentConfig() },
    )
    assert.deepEqual(result.created, ['build-app', 'deploy-app'])
    assert.equal(capabilities.getInstance('build-app')?.status, 'disabled')
    assert.equal(capabilities.getInstance('deploy-app')?.status, 'disabled')
    assert.deepEqual(
      capabilities.listBindings('build_operator').map(row => `${row.capabilityId}:${row.instanceId}`),
      ['artifact-build:build-app'],
    )
    assert.deepEqual(
      capabilities.listBindings('deploy_operator').map(row => `${row.capabilityId}:${row.instanceId}`).sort(),
      ['deployment:deploy-app', 'ssh:ssh-1'],
    )
  } finally {
    capabilities.close()
  }
})

void test('enable refuses a missing instance', () => {
  const capabilities = new CapabilityStore(':memory:', KEY)
  try {
    const service = new HostingService(capabilities, {} as never)
    assert.throws(
      () =>{  service.enable('missing') },
      (error: unknown) => error instanceof DeploymentError && error.code === 'DEPLOYMENT_INSTANCE_NOT_FOUND',
    )
  } finally {
    capabilities.close()
  }
})
