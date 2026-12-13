import assert from 'node:assert/strict'
import test from 'node:test'

import { ReleaseApi } from '../src/release-api.ts'
import type { DeploymentService } from '../src/service.ts'
import { DeploymentError } from '../src/types.ts'

function fakeService(overrides: Partial<DeploymentService> = {}): DeploymentService {
  return {
    async plan(request: { instanceId: string }) {
      return {
        instanceId: request.instanceId,
        mode: 'update' as const,
        manifest: { schemaVersion: 1 as const, releaseId: 'release-1', gitSha: null, dirty: null, builtAt: '', builder: 'test', imageName: 'app:latest', artifactFiles: [] },
        manifestDigest: 'digest-a',
        steps: ['artifact-verified'],
      }
    },
    async release() {
      return {
        instanceId: 'deploy-app',
        releaseUid: 'uid-1',
        releaseId: 'release-1',
        state: 'healthy' as const,
        manifest: { schemaVersion: 1 as const, releaseId: 'release-1', gitSha: null, dirty: null, builtAt: '', builder: 'test', imageName: 'app:latest', artifactFiles: [] },
        backupTag: null,
        backupImageId: null,
        imageId: 'sha256:new',
        steps: ['health-check-passed'],
      }
    },
    async status() {
      return { current: null, previousHealthy: null, liveImageId: null, journal: [] }
    },
    ...overrides,
  } as unknown as DeploymentService
}

void test('plan returns a token and release consumes it once', async () => {
  const api = new ReleaseApi(fakeService())
  const planned = await api.handle('plan', { deployment_instance_id: 'deploy-app' }, true)
  assert.equal(planned.status, 200)
  const body = planned.body as { approval_token: string; manifest_digest: string }
  assert.equal(body.manifest_digest, 'digest-a')

  const released = await api.handle('release', { deployment_instance_id: 'deploy-app', approval_token: body.approval_token }, true)
  assert.equal(released.status, 200)

  const again = await api.handle('release', { deployment_instance_id: 'deploy-app', approval_token: body.approval_token }, true)
  assert.equal(again.status, 403)
})

void test('release refuses an unknown token', async () => {
  const api = new ReleaseApi(fakeService())
  const result = await api.handle('release', { deployment_instance_id: 'deploy-app', approval_token: 'nope' }, true)
  assert.equal(result.status, 403)
})

void test('release refuses a token issued for another instance', async () => {
  const api = new ReleaseApi(fakeService())
  const planned = await api.handle('plan', { deployment_instance_id: 'deploy-a' }, true)
  const token = (planned.body as { approval_token: string }).approval_token
  const result = await api.handle('release', { deployment_instance_id: 'deploy-b', approval_token: token }, true)
  assert.equal(result.status, 403)
})

void test('release refuses when the manifest digest changed after approval', async () => {
  let calls = 0
  const service = fakeService({
    async plan(request: { instanceId: string }) {
      calls += 1
      return {
        instanceId: request.instanceId,
        mode: 'update' as const,
        manifest: { schemaVersion: 1 as const, releaseId: 'release-1', gitSha: null, dirty: null, builtAt: '', builder: 'test', imageName: 'app:latest', artifactFiles: [] },
        manifestDigest: calls === 1 ? 'digest-a' : 'digest-b',
        steps: ['artifact-verified'],
      }
    },
  })
  const api = new ReleaseApi(service)
  const planned = await api.handle('plan', { deployment_instance_id: 'deploy-app' }, true)
  const token = (planned.body as { approval_token: string }).approval_token
  const result = await api.handle('release', { deployment_instance_id: 'deploy-app', approval_token: token }, true)
  assert.equal(result.status, 400)
  assert.equal((result.body as { error: { code: string } }).error.code, 'DEPLOYMENT_MANIFEST_INVALID')
})

void test('non-owner requests are rejected', async () => {
  const api = new ReleaseApi(fakeService())
  const result = await api.handle('plan', { deployment_instance_id: 'deploy-app' }, false)
  assert.equal(result.status, 403)
})

void test('unknown action is a 404', async () => {
  const api = new ReleaseApi(fakeService())
  const result = await api.handle('delete', {}, true)
  assert.equal(result.status, 404)
})

void test('deployment errors keep their code', async () => {
  const api = new ReleaseApi(fakeService({
    async plan() { throw new DeploymentError('DEPLOYMENT_SCRIPT_MISMATCH', 'hash mismatch') },
  }))
  const result = await api.handle('plan', { deployment_instance_id: 'deploy-app' }, true)
  assert.equal(result.status, 400)
  assert.equal((result.body as { error: { code: string } }).error.code, 'DEPLOYMENT_SCRIPT_MISMATCH')
})
