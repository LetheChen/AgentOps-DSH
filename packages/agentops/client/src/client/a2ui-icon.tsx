/**
 * Glyph shared by the generative-UI page and its navigation entries.
 *
 * @module @agentops/dsh-client/a2ui-icon
 */

import type { ReactElement } from 'react'
import type { IconProps } from '@deepseek-ai/dsh-client-ui-primitives'

/**
 * Render the generative-UI board glyph.
 * @param props - square icon size and optional layout class.
 * @returns the board SVG.
 */
export function A2uiPanelIcon({ size = 16, className }: IconProps): ReactElement {
  return (
    <svg width={size} height={size} className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" focusable="false">
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <path d="M14 17.5h7M17.5 14v7" strokeLinecap="round" />
    </svg>
  )
}
