/** Parse and select conditional evaluation standards from a YAML directory. @module @agentops/dsh-evaluation/standards */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'

import type {
  EvaluationDimensionDefinition,
  EvaluationPreconditions,
  EvaluationRubricRule,
  EvaluationStandardDefinition,
  EvaluationStandardSummary,
  EvaluationStepDefinition,
  EvaluationVariantDefinition,
  SkillEvidencePolicy,
} from './types.js'

/** A standard source or graph is invalid. */
export class EvaluationStandardError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'EvaluationStandardError'
  }
}

/**
 * Load and validate every YAML standard in a directory.
 * @param directory - directory holding the standard YAML files.
 * @returns the parsed standards, empty when the directory does not exist.
 */
export function loadStandards(directory: string): EvaluationStandardDefinition[] {
  if (!existsSync(directory)) return []
  const standards = readdirSync(directory)
    .filter(name => name.endsWith('.yaml') || name.endsWith('.yml'))
    .sort()
    .map(name => parseEvaluationStandard(readFileSync(join(directory, name), 'utf8'), name))
  const ids = new Set<string>()
  for (const standard of standards) {
    if (ids.has(standard.id)) throw new EvaluationStandardError('duplicate_standard', `duplicate standard id: ${standard.id}`)
    ids.add(standard.id)
  }
  return standards
}

/**
 * Project a full standard into its catalogue summary.
 * @param standard - the standard to project.
 * @returns the catalogue summary of the standard.
 */
export function summarizeStandard(standard: EvaluationStandardDefinition): EvaluationStandardSummary {
  return {
    id: standard.id,
    version: standard.version,
    taskFamily: standard.taskFamily,
    ...(standard.name === undefined ? {} : { name: standard.name }),
    ...(standard.agentId === undefined ? {} : { agentId: standard.agentId }),
    ...(standard.appliesToAgents === undefined ? {} : { appliesToAgents: standard.appliesToAgents }),
    ...(standard.appliesToWorkflows === undefined ? {} : { appliesToWorkflows: standard.appliesToWorkflows }),
    ...(standard.description === undefined ? {} : { description: standard.description }),
    ...(standard.manual === undefined ? {} : { manualDocumentId: standard.manual.documentId }),
    variantCount: standard.variants.length,
    ...(standard.scoring === undefined ? {} : {
      totalPoints: standard.scoring.totalPoints,
      thresholds: {
        minimum: standard.scoring.minimum,
        target: standard.scoring.target,
        excellent: standard.scoring.excellent,
      },
    }),
  }
}

/**
 * Parse one YAML standard, rejecting ambiguous or malformed definitions.
 * @param source - the YAML text of one standard.
 * @param sourceName - label naming the source in error messages.
 * @returns the parsed standard definition.
 */
export function parseEvaluationStandard(source: string, sourceName = '<input>'): EvaluationStandardDefinition {
  let raw: unknown
  try { raw = parse(source) } catch (error) {
    throw new EvaluationStandardError('invalid_yaml', `${sourceName}: invalid YAML: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isRecord(raw)) throw new EvaluationStandardError('invalid_standard', `${sourceName}: standard must be an object`)
  const id = stringField(raw, 'id', sourceName)
  const version = positiveIntegerField(raw, 'version', sourceName)
  const taskFamily = stringField(raw, 'taskFamily', sourceName)
  const name = optionalString(raw.name, 'name', sourceName)
  const agentId = optionalString(raw.agentId, 'agentId', sourceName)
  const appliesToAgents = raw.appliesToAgents === undefined ? undefined : stringArray(raw.appliesToAgents, 'appliesToAgents', sourceName)
  const appliesToWorkflows = raw.appliesToWorkflows === undefined ? undefined : stringArray(raw.appliesToWorkflows, 'appliesToWorkflows', sourceName)
  const description = optionalString(raw.description, 'description', sourceName)
  const skillKeywords = raw.skillKeywords === undefined ? undefined : stringArray(raw.skillKeywords, 'skillKeywords', sourceName)
  const skillEvidence = raw.skillEvidence === undefined ? undefined : parseSkillEvidencePolicyValue(raw.skillEvidence, `${sourceName}.skillEvidence`)
  const manual = raw.manual === undefined ? undefined : parseManual(raw.manual, sourceName)
  const scoring = raw.scoring === undefined ? undefined : parseScoring(raw.scoring, sourceName)
  if (!Array.isArray(raw.variants) || raw.variants.length === 0) {
    throw new EvaluationStandardError('invalid_standard', `${sourceName}: variants must be a non-empty array`)
  }
  const variants = raw.variants.map((value, index) => parseVariant(value, `${sourceName}.variants[${index}]`))
  const variantIds = new Set<string>()
  for (const variant of variants) {
    if (variantIds.has(variant.id)) throw new EvaluationStandardError('invalid_standard', `${sourceName}: duplicate variant ${variant.id}`)
    variantIds.add(variant.id)
  }
  if (variants.filter(variant => variant.default === true).length > 1) {
    throw new EvaluationStandardError('invalid_standard', `${sourceName}: at most one default variant is allowed`)
  }
  return {
    id,
    version,
    taskFamily,
    ...(name === undefined ? {} : { name }),
    ...(agentId === undefined ? {} : { agentId }),
    ...(appliesToAgents === undefined ? {} : { appliesToAgents }),
    ...(appliesToWorkflows === undefined ? {} : { appliesToWorkflows }),
    ...(skillKeywords === undefined ? {} : { skillKeywords }),
    ...(skillEvidence === undefined ? {} : { skillEvidence }),
    ...(description === undefined ? {} : { description }),
    ...(manual === undefined ? {} : { manual }),
    ...(scoring === undefined ? {} : { scoring }),
    variants,
  }
}

/**
 * Parse the declarative tool-to-action policy shared by standards in a directory.
 * @param source - the YAML text of one policy.
 * @param sourceName - label naming the source in error messages.
 * @returns the parsed skill evidence policy.
 */
export function parseSkillEvidencePolicy(source: string, sourceName = '<policy>'): SkillEvidencePolicy {
  let raw: unknown
  try { raw = parse(source) } catch (error) {
    throw new EvaluationStandardError('invalid_yaml', `${sourceName}: invalid YAML: ${error instanceof Error ? error.message : String(error)}`)
  }
  return parseSkillEvidencePolicyValue(raw, sourceName)
}

function parseSkillEvidencePolicyValue(raw: unknown, sourceName: string): SkillEvidencePolicy {
  if (!isRecord(raw)) throw new EvaluationStandardError('invalid_policy', `${sourceName}: policy must be an object`)
  const version = positiveIntegerField(raw, 'version', sourceName)
  if (!Array.isArray(raw.mappings)) {
    throw new EvaluationStandardError('invalid_policy', `${sourceName}.mappings: expected an array`)
  }
  const ignoredToolNames = raw.ignoredToolNames === undefined
    ? undefined
    : stringArray(raw.ignoredToolNames, 'ignoredToolNames', sourceName)
  const mappings = raw.mappings.map((item, index) => {
    const at = `${sourceName}.mappings[${index}]`
    if (!isRecord(item)) throw new EvaluationStandardError('invalid_policy', `${at}: expected an object`)
    const toolName = stringField(item, 'toolName', at)
    const actionId = stringField(item, 'actionId', at)
    const argumentContains = optionalString(item.argumentContains, 'argumentContains', at)
    const resultContains = optionalString(item.resultContains, 'resultContains', at)
    const contextContains = optionalString(item.contextContains, 'contextContains', at)
    return {
      toolName,
      actionId,
      ...(argumentContains === undefined ? {} : { argumentContains }),
      ...(resultContains === undefined ? {} : { resultContains }),
      ...(contextContains === undefined ? {} : { contextContains }),
    }
  })
  return {
    version,
    ...(ignoredToolNames === undefined ? {} : { ignoredToolNames }),
    mappings,
  }
}
/**
 * Select the one applicable variant. Missing or conflicting facts never select a shortcut.
 * @param standard - the standard whose variants are evaluated.
 * @param preconditions - trusted facts that decide the applicable variant.
 * @returns the single matching variant, or the default variant.
 */
export function selectVariant(
  standard: EvaluationStandardDefinition,
  preconditions: EvaluationPreconditions,
): EvaluationVariantDefinition {
  const matches = standard.variants.filter((variant) => {
    if (variant.when === undefined) return false
    return Object.entries(variant.when).every(([key, expected]) =>
      Object.prototype.hasOwnProperty.call(preconditions, key) && preconditions[key] === expected)
  })
  const match = matches[0]
  if (matches.length === 1 && match !== undefined) return match
  if (matches.length > 1) {
    throw new EvaluationStandardError(
      'variant_conflict',
      `standard ${standard.id}@${standard.version} matches multiple variants: ${matches.map(item => item.id).join(', ')}`,
    )
  }
  const fallback = standard.variants.find(variant => variant.default === true)
  if (fallback !== undefined) return fallback
  throw new EvaluationStandardError(
    'variant_missing',
    `standard ${standard.id}@${standard.version} has no variant for the supplied preconditions`,
  )
}

function parseVariant(value: unknown, context: string): EvaluationVariantDefinition {
  if (!isRecord(value)) throw new EvaluationStandardError('invalid_standard', `${context}: variant must be an object`)
  const id = stringField(value, 'id', context)
  const when = value.when === undefined ? undefined : parsePreconditions(value.when, `${context}.when`)
  const fallback = value.default === undefined ? false : booleanValue(value.default, `${context}.default`)
  const timeFactor = value.timeFactor === undefined ? undefined : positiveNumber(value.timeFactor, `${context}.timeFactor`)
  if (!Array.isArray(value.steps) || value.steps.length === 0) {
    throw new EvaluationStandardError('invalid_standard', `${context}: steps must be a non-empty array`)
  }
  const steps = value.steps.map((step, index) => parseStep(step, `${context}.steps[${index}]`))
  const actions = new Set<string>()
  for (const step of steps) {
    if (actions.has(step.actionId)) throw new EvaluationStandardError('invalid_standard', `${context}: duplicate action ${step.actionId}`)
    actions.add(step.actionId)
  }
  return {
    id,
    ...(when === undefined ? {} : { when }),
    ...(fallback ? { default: true } : {}),
    ...(timeFactor === undefined ? {} : { timeFactor }),
    steps,
  }
}

function parseStep(value: unknown, context: string): EvaluationStepDefinition {
  if (!isRecord(value)) throw new EvaluationStandardError('invalid_standard', `${context}: step must be an object`)
  const actionId = stringField(value, 'actionId', context)
  const label = optionalString(value.label, 'label', context)
  const required = value.required === undefined ? true : booleanValue(value.required, `${context}.required`)
  const baselineMs = value.baselineMs === undefined ? undefined : positiveNumber(value.baselineMs, `${context}.baselineMs`)
  const hardGate = value.hardGate === undefined ? false : booleanValue(value.hardGate, `${context}.hardGate`)
  const weight = value.weight === undefined ? undefined : positiveNumber(value.weight, `${context}.weight`)
  return {
    actionId,
    ...(label === undefined ? {} : { label }),
    ...(required ? {} : { required: false }),
    ...(baselineMs === undefined ? {} : { baselineMs }),
    ...(hardGate ? { hardGate: true } : {}),
    ...(weight === undefined ? {} : { weight }),
  }
}

function parseManual(value: unknown, context: string): { documentId: string; version?: number } {
  if (!isRecord(value)) throw new EvaluationStandardError('invalid_standard', `${context}.manual: expected an object`)
  const documentId = stringField(value, 'documentId', `${context}.manual`)
  const version = value.version === undefined ? undefined : positiveIntegerField(value, 'version', `${context}.manual`)
  return { documentId, ...(version === undefined ? {} : { version }) }
}

function parseScoring(value: unknown, context: string): NonNullable<EvaluationStandardDefinition['scoring']> {
  if (!isRecord(value)) throw new EvaluationStandardError('invalid_standard', `${context}.scoring: expected an object`)
  const totalPoints = positiveIntegerField(value, 'totalPoints', `${context}.scoring`)
  if (!Array.isArray(value.dimensions) || value.dimensions.length === 0) {
    throw new EvaluationStandardError('invalid_standard', `${context}.scoring.dimensions: expected a non-empty array`)
  }
  const dimensions = value.dimensions.map((item, index) => parseDimension(item, `${context}.scoring.dimensions[${index}]`))
  if (new Set(dimensions.map(item => item.id)).size !== dimensions.length) {
    throw new EvaluationStandardError('invalid_standard', `${context}.scoring.dimensions: duplicate dimension id`)
  }
  const weightedPoints = dimensions.reduce((sum, item) => sum + (item.maxPoints ?? item.weight), 0)
  if (Math.abs(weightedPoints - totalPoints) > 0.001) {
    throw new EvaluationStandardError('invalid_standard', `${context}.scoring: dimension points must add up to totalPoints`)
  }
  const rules = value.rules === undefined
    ? undefined
    : parseRules(value.rules, `${context}.scoring.rules`)
  if (rules !== undefined) {
    const ruleIds = new Set<string>()
    for (const rule of rules) {
      if (ruleIds.has(rule.id)) throw new EvaluationStandardError('invalid_standard', `${context}.scoring.rules: duplicate rule ${rule.id}`)
      ruleIds.add(rule.id)
    }
  }
  const minimum = scoreThreshold(value, 'minimum', context)
  const target = scoreThreshold(value, 'target', context)
  const excellent = scoreThreshold(value, 'excellent', context)
  const caps = value.caps === undefined ? undefined : parseCaps(value.caps, `${context}.scoring.caps`)
  if (!(minimum <= target && target <= excellent)) {
    throw new EvaluationStandardError('invalid_standard', `${context}.scoring thresholds must satisfy minimum <= target <= excellent`)
  }
  const calibration = value.calibration === undefined ? undefined : parseCalibration(value.calibration, `${context}.scoring.calibration`)
  return {
    totalPoints,
    dimensions,
    ...(rules === undefined ? {} : { rules }),
    minimum,
    target,
    excellent,
    ...(caps === undefined ? {} : { caps }),
    ...(calibration === undefined ? {} : { calibration }),
  }
}

function parseDimension(value: unknown, context: string): EvaluationDimensionDefinition {
  if (!isRecord(value)) throw new EvaluationStandardError('invalid_standard', `${context}: expected an object`)
  const id = stringField(value, 'id', context)
  if (id !== 'outcome' && id !== 'stepCompliance' && id !== 'evidence' && id !== 'redundancy' && id !== 'timeEfficiency') {
    throw new EvaluationStandardError('invalid_standard', `${context}.id: unknown scoring dimension ${id}`)
  }
  const label = optionalString(value.label, 'label', context)
  const weight = positiveNumber(value.weight, `${context}.weight`)
  const maxPoints = value.maxPoints === undefined ? undefined : positiveNumber(value.maxPoints, `${context}.maxPoints`)
  return { id, ...(label === undefined ? {} : { label }), weight, ...(maxPoints === undefined ? {} : { maxPoints }) }
}

function parseRules(value: unknown, context: string): EvaluationRubricRule[] {
  if (!Array.isArray(value)) throw new EvaluationStandardError('invalid_standard', `${context}: expected an array`)
  return value.map((item, index) => {
    const at = `${context}[${index}]`
    if (!isRecord(item)) throw new EvaluationStandardError('invalid_standard', `${at}: expected an object`)
    const id = stringField(item, 'id', at)
    const label = stringField(item, 'label', at)
    const dimension = stringField(item, 'dimension', at)
    if (dimension !== 'outcome' && dimension !== 'stepCompliance' && dimension !== 'evidence' && dimension !== 'redundancy' && dimension !== 'timeEfficiency') {
      throw new EvaluationStandardError('invalid_standard', `${at}.dimension: unknown dimension ${dimension}`)
    }
    const points = positiveNumber(item.points, `${at}.points`)
    const condition = stringField(item, 'condition', at)
    const effect = item.effect === undefined ? 'award' : item.effect
    if (effect !== 'award' && effect !== 'deduct') throw new EvaluationStandardError('invalid_standard', `${at}.effect: expected award or deduct`)
    const explanation = optionalString(item.explanation, 'explanation', at)
    return { id, label, dimension, points, condition, ...(effect === 'award' ? {} : { effect }), ...(explanation === undefined ? {} : { explanation }) }
  })
}

function parseCaps(value: unknown, context: string): NonNullable<NonNullable<EvaluationStandardDefinition['scoring']>['caps']> {
  if (!isRecord(value)) throw new EvaluationStandardError('invalid_standard', `${context}: expected an object`)
  const partial = value.partial === undefined ? undefined : scoreThreshold(value, 'partial', context)
  const failed = value.failed === undefined ? undefined : scoreThreshold(value, 'failed', context)
  const hardGateFailure = value.hardGateFailure === undefined ? undefined : scoreThreshold(value, 'hardGateFailure', context)
  return {
    ...(partial === undefined ? {} : { partial }),
    ...(failed === undefined ? {} : { failed }),
    ...(hardGateFailure === undefined ? {} : { hardGateFailure }),
  }
}
function parseCalibration(value: unknown, context: string): { minimumValidRuns: number; windowDays: number } {
  if (!isRecord(value)) throw new EvaluationStandardError('invalid_standard', `${context}: expected an object`)
  return {
    minimumValidRuns: positiveIntegerField(value, 'minimumValidRuns', context),
    windowDays: positiveIntegerField(value, 'windowDays', context),
  }
}

function scoreThreshold(value: Readonly<Record<string, unknown>>, key: string, context: string): number {
  const score = value[key]
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 100) {
    throw new EvaluationStandardError('invalid_standard', `${context}.scoring.${key}: expected a score from 0 to 100`)
  }
  return score
}

function stringArray(value: unknown, key: string, context: string): string[] {
  if (!Array.isArray(value)) {
    throw new EvaluationStandardError('invalid_standard', `${context}.${key}: expected a non-empty string array`)
  }
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new EvaluationStandardError('invalid_standard', `${context}.${key}: expected a non-empty string array`)
    }
    result.push(item.trim())
  }
  return result
}

function parsePreconditions(value: unknown, context: string): EvaluationPreconditions {
  if (!isRecord(value)) throw new EvaluationStandardError('invalid_standard', `${context}: when must be an object`)
  const result: Record<string, string | number | boolean | null> = {}
  for (const [key, item] of Object.entries(value)) {
    if (item === null || typeof item === 'string' || typeof item === 'boolean'
      || (typeof item === 'number' && Number.isFinite(item))) {
      result[key] = item
    } else {
      throw new EvaluationStandardError('invalid_standard', `${context}.${key}: expected a JSON scalar`)
    }
  }
  return result
}

function stringField(record: Readonly<Record<string, unknown>>, key: string, context: string): string {
  const value = record[key]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new EvaluationStandardError('invalid_standard', `${context}.${key}: expected a non-empty string`)
  }
  return value.trim()
}

function optionalString(value: unknown, key: string, context: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim() === '') {
    throw new EvaluationStandardError('invalid_standard', `${context}.${key}: expected a non-empty string`)
  }
  return value.trim()
}

function positiveIntegerField(record: Readonly<Record<string, unknown>>, key: string, context: string): number {
  const value = record[key]
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new EvaluationStandardError('invalid_standard', `${context}.${key}: expected a positive integer`)
  }
  return value
}

function positiveNumber(value: unknown, context: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new EvaluationStandardError('invalid_standard', `${context}: expected a positive finite number`)
  }
  return value
}

function booleanValue(value: unknown, context: string): boolean {
  if (typeof value !== 'boolean') throw new EvaluationStandardError('invalid_standard', `${context}: expected a boolean`)
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
