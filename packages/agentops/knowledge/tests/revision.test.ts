import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { SqliteKnowledgeRepository } from '../src/sqlite.ts'
import { KnowledgeService } from '../src/service.ts'
import { createKnowledgeRevisionWriter } from '../src/revision.ts'
import { KnowledgeVersionConflictError } from '../src/store.ts'

void test('知识修订发布：CAS 追加新版本、保留历史并记录审计', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentops-kb-revision-'))
  const path = join(dir, 'knowledge.db')
  let repo: SqliteKnowledgeRepository | undefined
  try {
    repo = new SqliteKnowledgeRepository(path)
    const service = KnowledgeService.open(repo)
    service.addSpace({ id: 'ops', name: '运维', description: '', visibility: 'shared', readers: [] })
    service.addDocument({
      id: 'smart-ops-guide',
      spaceId: 'ops',
      title: '智能运维手册',
      mime: 'text/markdown',
      parser: 'markdown@1',
      contentHash: 'v1',
      now: '2026-12-10T00:00:00.000Z',
      text: '# 重置密码\n\n先登录，再重置密码。',
    })
    const writer = createKnowledgeRevisionWriter(service, repo)
    const publication = writer.appendRevision({
      documentId: 'smart-ops-guide',
      expectedVersion: 1,
      content: '## 评估修订\n\n复用已认证会话时跳过登录，并校验重置结果。',
      now: '2026-12-10T01:00:00.000Z',
    })
    assert.equal(publication.previousVersion, 1)
    assert.equal(publication.publishedVersion, 2)
    assert.equal(publication.pageRevision, 2)
    assert.equal(service.listDocuments()[0]?.currentVersion, 2)
    assert.equal(repo.listVersions('smart-ops-guide').length, 2)
    assert.ok(service.search('复用已认证会话', ['ops']).length > 0)
    const operations = repo.listWikiOperations()
    assert.ok(
      operations.some(operation => operation.action === 'evaluation.revision.publish'),
      JSON.stringify(operations),
    )
    assert.throws(
      () => writer.appendRevision({
        documentId: 'smart-ops-guide',
        expectedVersion: 1,
        content: '过期修订',
      }),
      (error: unknown) => error instanceof KnowledgeVersionConflictError && error.actualVersion === 2,
    )
    assert.equal(service.listDocuments()[0]?.currentVersion, 2)
  } finally {
    repo?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
