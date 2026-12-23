import { test } from 'node:test'
import assert from 'node:assert/strict'

import { extractDocumentReferences } from '../src/references.ts'
import { KnowledgeService } from '../src/service.ts'
import { SqliteKnowledgeRepository } from '../src/sqlite.ts'
import { WikiService } from '../src/wiki-service.ts'

const NOW = '2026-11-20T00:00:00.000Z'

void test('extractDocumentReferences resolves wiki links, titles and ids', () => {
  const targets = [
    { documentId: 'crm-user-create', title: 'CRM 用户创建' },
    { documentId: 'crm-user-password-reset', title: 'CRM 用户密码重置' },
    { documentId: 'approval-guide', title: 'OA业务需求申请代审规范' },
    { documentId: 'zhihui-guide', title: 'OA知会节点处置规范' },
  ]
  const text = '参考 [[概念/CRM 用户创建]]、[[approval-guide|代审规范]]、`crm-user-password-reset` 与《OA 知会节点处置规范》。'
  assert.deepEqual(extractDocumentReferences(text, 'source', targets), [
    'approval-guide',
    'crm-user-create',
    'crm-user-password-reset',
    'zhihui-guide',
  ])
})

void test('memory nodes carry content references and retrieval counts', () => {
  const repo = new SqliteKnowledgeRepository(':memory:')
  const service = KnowledgeService.open(repo)
  service.addSpace({ id: 'ops', name: '运维手册', description: '运维', visibility: 'shared', readers: [] })
  service.addSpace({ id: 'smart_query', name: '业务资产', description: '业务', visibility: 'shared', readers: [] })
  service.addDocument({
    id: 'crm-user-create',
    spaceId: 'ops',
    title: 'CRM 用户创建',
    tags: ['CRM'],
    mime: 'text/markdown',
    text: '# CRM 用户创建\n\n创建账号并发送账号开通邮件。',
    contentHash: 'hash-create',
    parser: 'test@1',
    now: NOW,
  })
  service.addDocument({
    id: 'crm-user-password-reset',
    spaceId: 'ops',
    title: 'CRM 用户密码重置',
    tags: ['CRM'],
    mime: 'text/markdown',
    text: '# CRM 用户密码重置\n\n检索热点词出现在本文，执行图形验证码识别。 ',
    contentHash: 'hash-reset',
    parser: 'test@1',
    now: NOW,
  })
  service.addDocument({
    id: 'approval-guide',
    spaceId: 'smart_query',
    categoryPath: '智能审批',
    title: 'OA业务需求申请代审规范',
    tags: ['智能审批'],
    mime: 'text/markdown',
    text: '# OA业务需求申请代审规范\n\n参考《CRM 用户密码重置》与 `crm-user-create`。',
    contentHash: 'hash-approval',
    parser: 'test@1',
    now: NOW,
  })

  assert.ok(service.search('检索热点词', ['ops', 'smart_query']).length > 0)
  const nodes = new WikiService(service, repo).memoryNodes(['ops', 'smart_query'])
  const approval = nodes.find(node => node.documentId === 'approval-guide')
  const reset = nodes.find(node => node.documentId === 'crm-user-password-reset')
  assert.deepEqual(approval?.references, ['crm-user-create', 'crm-user-password-reset'])
  assert.equal(reset?.retrievalCount, 1)
  assert.equal(nodes.find(node => node.documentId === 'crm-user-create')?.retrievalCount, 0)
  repo.close()
})
