/**
 * Shared detection of failures caused by an unavailable tool or Skill dependency.
 *
 * A dependency failure belongs to the environment, not to the Agent's business
 * quality, so both the Skill evidence extractor and the run scorer classify the
 * same messages with the same pattern.
 *
 * @module @agentops/dsh-evaluation/dependency-failure
 */

/** Matches tool and Skill failures caused by an unavailable dependency. */
export const DEPENDENCY_FAILURE_PATTERN = new RegExp(
  '(skill[^\\n]*(unknown|no longer available|not found|unavailable|load|加载|不可用|失败)'
  + '|tool[^\\n]*(unavailable|not found|permission denied)'
  + '|权限[^\\n]*(拒绝|不足)'
  + '|依赖[^\\n]*(缺失|不可用|失败))',
  'i',
)

/**
 * Find the first message that reports an unavailable dependency.
 * @param messages - candidate failure messages.
 * @returns the first matching message, or undefined when none matches.
 */
export function findDependencyFailure(messages: readonly string[]): string | undefined {
  return messages.find(message => DEPENDENCY_FAILURE_PATTERN.test(message))
}
