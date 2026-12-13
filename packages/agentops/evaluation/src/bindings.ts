/** Declarative default bindings for bundled Agent evaluation standards. @module @agentops/dsh-evaluation/bindings */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parse } from 'yaml'

import { loadStandards } from './standards.ts'
import type { SqliteEvaluationStore } from './store.ts'
import type { CreateEvaluationBindingInput } from './types.ts'

/**
 * Add absent bindings from the optional seed beside the standards directory.
 * Existing operator bindings are never replaced.
 * @param store - evaluation store that owns binding persistence.
 * @param standardsDir - directory whose sibling `bindings.yaml` is read.
 */
export function seedEvaluationBindings(store: SqliteEvaluationStore, standardsDir: string): void {
  const path = join(dirname(standardsDir), 'bindings.yaml')
  const bindings = loadBindingSeed(path)
  if (bindings.length === 0) return
  const standards = loadStandards(standardsDir)
  for (const [index, binding] of bindings.entries()) {
    const standard = standards.find(item => item.id === binding.standardId && item.version === binding.standardVersion)
    if (standard === undefined) throw new Error(`evaluation binding ${index} references missing standard ${binding.standardId}@${binding.standardVersion}`)
    if (store.getBinding(binding.subjectKind, binding.subjectId, binding.scopeKey) !== null) continue
    store.upsertBinding(binding)
  }
}

/**
 * Read and validate one binding seed file.
 * @param path - YAML file containing a binding array.
 * @returns validated bindings, or an empty array when the optional file is absent.
 */
export function loadBindingSeed(path: string): CreateEvaluationBindingInput[] {
  let source: string
  try { source = readFileSync(path, 'utf8') } catch (error) {
    if (isMissingFile(error)) return []
    throw new Error(`cannot read evaluation binding seed ${path}: ${error instanceof Error ? error.message : String(error)}`)
  }
  let raw: unknown
  try { raw = parse(source) } catch (error) {
    throw new Error(`invalid evaluation binding seed ${path}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!Array.isArray(raw)) throw new Error(`invalid evaluation binding seed ${path}: expected an array`)
  return raw.map((value, index) => parseBinding(value, `${path}[${index}]`))
}

function parseBinding(value: unknown, context: string): CreateEvaluationBindingInput {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${context}: expected an object`)
  const record = value as Readonly<Record<string, unknown>>
  const subjectKind = record.subjectKind
  const subjectId = nonEmptyString(record.subjectId)
  const scopeKey = nonEmptyString(record.scopeKey)
  const standardId = nonEmptyString(record.standardId)
  const standardVersion = record.standardVersion
  if ((subjectKind !== 'agent' && subjectKind !== 'workflow') || subjectId === undefined || standardId === undefined
    || typeof standardVersion !== 'number' || !Number.isSafeInteger(standardVersion) || standardVersion < 1) {
    throw new Error(`${context}: subjectKind, subjectId, standardId and a positive integer standardVersion are required`)
  }
  return {
    subjectKind,
    subjectId,
    ...(scopeKey === undefined ? {} : { scopeKey }),
    standardId,
    standardVersion,
  }
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}
