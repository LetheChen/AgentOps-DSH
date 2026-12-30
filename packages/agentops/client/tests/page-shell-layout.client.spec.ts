import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const pageShell = readFileSync(
  resolve(import.meta.dirname, '../src/client/styles/page-shell.css'),
  'utf8',
)
const theme = readFileSync(
  resolve(import.meta.dirname, '../src/client/styles/theme.css'),
  'utf8',
)

function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? ''
}

describe('AgentOps shell surfaces', () => {
  it('keeps page headers from shrinking in the scrollable page column', () => {
    const header = rule(pageShell, '.ao-page-header')
    expect(header).toMatch(/flex:\s*0 0 auto/)
    expect(header).toMatch(/flex-wrap:\s*wrap/)
    expect(rule(pageShell, '.ao-page-actions')).toMatch(/flex:\s*0 0 auto/)
  })

  it('maps the dark AgentOps surface to the deep warm-gold palette', () => {
    const dark = theme.match(/\.agentops-surface\[data-theme="dark"\][\s\S]*?\{([^}]*)\}/)?.[1] ?? ''
    expect(dark).toMatch(/--color-bg-base:\s*#19150F/i)
    expect(dark).toMatch(/--color-bg-surface:\s*#262117/i)
    expect(theme).toMatch(/body\[data-ds-dark-theme\][\s\S]*?--dsw-static-neutral-bluish-950:\s*rgb\(24, 20, 14\)/)
  })
})
