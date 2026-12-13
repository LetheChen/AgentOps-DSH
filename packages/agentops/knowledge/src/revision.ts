/** Compare-and-swap revision publication for AgentOps knowledge documents. @module @agentops/dsh-knowledge/revision */

import type {} from '@deepseek-ai/cordis'

import type { KnowledgeService } from './service.ts'
import type { SqliteKnowledgeRepository } from './sqlite.ts'

/** Immutable result of appending a reviewed revision to an existing document. */
export interface KnowledgeRevisionPublication {
  readonly documentId: string
  readonly previousVersion: number
  readonly publishedVersion: number
  readonly pageRevision: number
  readonly contentHash: string
  readonly publishedAt: string
}

/** Input for appending reviewed content to an existing searchable document. */
export interface AppendKnowledgeRevisionInput {
  readonly documentId: string
  readonly expectedVersion: number
  readonly content: string
  readonly now?: string
}

/** Service Definition used by evaluation publication. */
export interface KnowledgeRevisionWriter {
  /**
   * Publish reviewed content as the next version of an existing document.
   * @param input - document identity, expected version, and reviewed content.
   * @returns the published revision metadata.
   */
  appendRevision(input: AppendKnowledgeRevisionInput): KnowledgeRevisionPublication
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Compare-and-swap writer for reviewed knowledge revisions. */
    knowledgeRevisionWriter: KnowledgeRevisionWriter
  }
}

/**
 * Build the revision writer over the live knowledge service and repository.
 * @param service - live searchable knowledge service.
 * @param repository - durable store used for the append-only operation audit.
 * @returns the revision writer mounted on the host context.
 */
export function createKnowledgeRevisionWriter(
  service: KnowledgeService,
  repository: SqliteKnowledgeRepository,
): KnowledgeRevisionWriter {
  return {
    appendRevision(input) {
      if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) {
        throw new Error('expectedVersion must be a positive integer')
      }
      if (input.content.trim() === '') throw new Error('revision content is empty')
      const publishedAt = input.now ?? new Date().toISOString()
      const meta = service.appendRevision({
        documentId: input.documentId,
        expectedVersion: input.expectedVersion,
        content: input.content,
        now: publishedAt,
      })
      repository.appendWikiOperation({
        action: 'evaluation.revision.publish',
        draftId: null,
        pageId: null,
        detail: {
          documentId: input.documentId,
          previousVersion: input.expectedVersion,
          publishedVersion: meta.currentVersion,
        },
        createdAt: publishedAt,
      })
      return {
        documentId: meta.id,
        previousVersion: input.expectedVersion,
        publishedVersion: meta.currentVersion,
        pageRevision: meta.currentVersion,
        contentHash: meta.contentHash,
        publishedAt,
      }
    },
  }
}
