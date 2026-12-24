/** `agentopsEvaluation` dictionaries for the evaluation panel. */

import type {} from '@deepseek-ai/dsh-client-ui-slots'

import { de } from './de.js'
import { en } from './en.js'
import { es } from './es.js'
import { fr } from './fr.js'
import { ja } from './ja.js'
import { pt } from './pt.js'
import { ru } from './ru.js'
import { zh, type EvaluationKey } from './zh.js'

/** Dictionary namespace owned by the evaluation panel. */
export const EVALUATION_NS = 'agentopsEvaluation'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Evaluation dashboard copy. */
    agentopsEvaluation: EvaluationKey
  }
}

export { de, en, es, fr, ja, pt, ru, zh }
export type { EvaluationKey }
