/**
 * Right-Sidebar tab type declaration for the generative-UI screen.
 *
 * Stage one of the two-stage registration documented by
 * `@deepseek-ai/dsh-client-ui-sidebar-right`: this file says what the tab IS, the
 * body registers under the same `id` into the keyed `sidebar.right.pane.tab`
 * seat. A page type omits `patterns` — it is opened by kind, not by address.
 */

import type { ComponentType } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import type { IconProps } from '@deepseek-ai/dsh-client-ui-primitives'
import type {} from '../page-locales.js'
import { A2uiPanelIcon } from '../a2ui-icon.tsx'

/**
 * Structural copy of the registry's guide-entry definition.
 *
 * Importing the sidebar package's type would pull its sources into this
 * project's `rootDir`; the fields used here are stable parts of the registry
 * contract, and a mismatch fails at registration time in the browser.
 */
interface SidebarRightGuideEntry {
  readonly id: string
  readonly order: number
  readonly title: () => string
  readonly description?: () => string
  readonly icon?: ComponentType<IconProps>
}

/**
 * Structural copy of the registry's definition shape.
 *
 * Importing the package's type would pull its sources into this project's
 * `rootDir`; the type is stable enough (id/kind/title/keepMounted/guide) to
 * describe locally, and a mismatch fails at registration time in the browser.
 */
interface SidebarRightTabDefinition {
  readonly id: string
  readonly kind: string
  readonly keepMounted?: boolean
  readonly title: (address: string) => string
  readonly guide?: readonly SidebarRightGuideEntry[]
}

/** Kind passed to `openTab` when something wants the surface screen. */
export const SURFACE_TAB_KIND = 'agentops-surface'

/** Implementation identity: the key the body registers under. */
export const SURFACE_TAB_ID = '@agentops/dsh-client-surface-screen'

/**
 * The screen's tab definition. One page per pane, kept mounted while hidden so a
 * re-open does not refetch and flicker. The guide entry makes the screen
 * reachable from the native right-sidebar start page without new content.
 * @param t - namespace-bound page translations, read fresh on every guide render.
 * @returns the right-sidebar tab definition for the screen.
 */
export function surfaceTabDefinition(t: TranslateNS<'agentopsPage'>): SidebarRightTabDefinition {
  return {
    id: SURFACE_TAB_ID,
    kind: SURFACE_TAB_KIND,
    keepMounted: true,
    title: () => t('a2ui.guide.title'),
    guide: [{
      id: 'panel',
      order: 40,
      title: () => t('a2ui.guide.title'),
      description: () => t('a2ui.guide.description'),
      icon: A2uiPanelIcon,
    }],
  }
}
