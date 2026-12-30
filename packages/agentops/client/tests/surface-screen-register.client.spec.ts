// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'

import { A2uiPanelIcon } from '../src/client/a2ui-icon.js'
import { zh } from '../src/client/page-locales.js'
import {
  SURFACE_TAB_ID,
  SURFACE_TAB_KIND,
  surfaceTabDefinition,
} from '../src/client/surface-screen/definition.js'
import { registerSurfaceScreen } from '../src/client/surface-screen/register.js'

const t = makeTranslate(zh)

describe('generative-UI right-sidebar entry', () => {
  it('declares a localized guide entry for the screen', () => {
    const definition = surfaceTabDefinition(t)
    expect(definition).toMatchObject({
      id: SURFACE_TAB_ID,
      kind: SURFACE_TAB_KIND,
      keepMounted: true,
    })
    expect(definition.title('')).toBe(t('a2ui.guide.title'))
    expect(definition.guide).toHaveLength(1)
    expect(definition.guide?.[0]).toMatchObject({
      id: 'panel',
      order: 40,
      icon: A2uiPanelIcon,
    })
    expect(definition.guide?.[0]?.title()).toBe(t('a2ui.guide.title'))
    expect(definition.guide?.[0]?.description?.()).toBe(t('a2ui.guide.description'))
  })

  it('registers the guide-bearing definition with the sidebar registry', () => {
    const register = vi.fn((_definition: ReturnType<typeof surfaceTabDefinition>) => vi.fn())
    const slots = {
      inject: vi.fn((_name: string, factory: () => unknown) => factory()),
      register: vi.fn(() => vi.fn()),
    }
    const ctx = {
      get: (name: string) => {
        if (name === 'sidebarRightTabs') return { register }
        if (name === 'slots') return slots
        return undefined
      },
      effect: (callback: () => unknown) => callback(),
    } as never

    registerSurfaceScreen(ctx, t)

    expect(register).toHaveBeenCalledOnce()
    const definition = register.mock.calls[0]?.[0]
    const guideEntry = definition?.guide?.[0]
    expect(guideEntry?.id).toBe('panel')
    expect(guideEntry?.order).toBe(40)
    expect(typeof guideEntry?.title).toBe('function')
    expect(typeof guideEntry?.description).toBe('function')
    expect(guideEntry?.icon).toBe(A2uiPanelIcon)
    expect(slots.inject).toHaveBeenCalledWith('sidebar.right.pane.tab', expect.any(Function))
    expect(slots.register).toHaveBeenCalledWith({
      name: 'sidebar.right.pane.tab',
      key: SURFACE_TAB_ID,
    }, expect.any(Function))
  })
})
