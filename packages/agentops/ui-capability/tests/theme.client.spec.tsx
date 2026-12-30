// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '../src/client')
const css = readFileSync(resolve(root, 'style.css'), 'utf8')

describe('capability shared theme contract', () => {
  it('maps capability pages to the shared AgentOps palette instead of a local dark palette', () => {
    expect(css).toMatch(/\.ao-capability-page,\s*\n\.ao-capability-logpanel\s*\{[\s\S]*--ao-cap-page:\s*var\(--color-bg-base/)
    expect(css).toMatch(/--ao-cap-surface:\s*var\(--color-bg-surface/)
    expect(css).toMatch(/--ao-cap-accent:\s*var\(--color-primary/)
    expect(css).toMatch(/--ao-cap-success:\s*var\(--state-success/)
    expect(css).toMatch(/--dsw-alias-text-primary:\s*var\(--ao-cap-text\)/)
    expect(css).toMatch(/--dsw-alias-bg-elevated:\s*var\(--ao-cap-surface\)/)
    expect(css).toMatch(/--dsw-alias-border-subtle:\s*var\(--ao-cap-border\)/)
    expect(css).toMatch(/body\[data-ds-dark-theme\][\s\S]*--ao-cap-page:\s*var\(--color-bg-base, #19150F\)/)
    expect(css).toMatch(/body\[data-ds-dark-theme\][\s\S]*--ao-cap-accent:\s*var\(--color-primary, #D9A84F\)/)
    expect(css).not.toContain('#6ea0ff')
    expect(css).not.toContain('#151517')
    expect(css).not.toContain('#232324')
  })

  it('keeps the four capability tabs and log/deployment surfaces on the shared tokens', () => {
    expect(css).toMatch(/\.ao-capability-tab\.active\s*\{[^}]*var\(--ao-cap-accent\)/)
    expect(css).toMatch(/\.ao-capability-logpanel \.ao-capability-section,[\s\S]*background:\s*var\(--ao-cap-surface\)/)
    expect(css).toMatch(/\.ao-deploy-release-result\.is-ok\s*\{[^}]*var\(--ao-cap-success\)/)
    expect(css).toMatch(/\.ao-capability-pill-warn\s*\{[^}]*var\(--ao-cap-warning\)/)
  })

  it('marks every capability page root with the shared theme scope', () => {
    for (const file of ['panel.tsx', 'audit-panel.tsx', 'deployment-panel.tsx', 'log-collection-panel.tsx']) {
      const source = readFileSync(resolve(root, file), 'utf8')
      expect(source).toContain('agentops-theme-scope')
    }
  })
})
