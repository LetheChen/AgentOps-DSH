import { existsSync } from 'node:fs'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { mountSessionMcp } from '@deepseek-ai/dsh-experimental-browser-use-runtime/mcp'
import * as Provider from '../src/index.ts'

vi.mock('@deepseek-ai/dsh-experimental-browser-use-runtime/mcp', async importOriginal => ({
  ...await importOriginal<typeof import('@deepseek-ai/dsh-experimental-browser-use-runtime/mcp')>(),
  mountSessionMcp: vi.fn(),
}))
afterEach(() => vi.clearAllMocks())

it('resolves the installed DevTools CLI and explicitly selects isolated headed or headless launch', () => {
  Provider.apply(new Context(), Provider.Config({ mode: 'launch', executablePath: '/custom/chrome', toolCallTimeoutMs: 456 }))
  const options = vi.mocked(mountSessionMcp).mock.calls[0]![1]
  expect(existsSync(options.args[0]!)).toBe(true)
  expect(options).toMatchObject({ name: 'chrome-devtools-mcp', exclusive: false, command: process.execPath, toolCallTimeoutMs: 456 })
  expect(options.args.slice(1)).toEqual(['--no-usage-statistics', '--isolated', '--headless=true', '--executable-path', '/custom/chrome'])
  Provider.apply(new Context(), Provider.Config({ mode: 'launch', headless: false }))
  expect(vi.mocked(mountSessionMcp).mock.calls[1]![1].args.slice(1)).toEqual(['--no-usage-statistics', '--isolated', '--headless=false'])
  expect('default' in Provider).toBe(false)
})

it('forwards supplemental Chromium launch arguments through the upstream CLI', () => {
  Provider.apply(new Context(), Provider.Config({
    mode: 'launch',
    launchArgs: ['--disable-features=HttpsFirstBalancedModeAutoEnable', '--lang=zh-CN'],
  }))
  const options = vi.mocked(mountSessionMcp).mock.calls[0]![1]
  expect(options.args.slice(1)).toEqual([
    '--no-usage-statistics',
    '--isolated',
    '--headless=true',
    '--chrome-arg=--disable-features=HttpsFirstBalancedModeAutoEnable',
    '--chrome-arg=--lang=zh-CN',
  ])
})

it('enables the upstream screencast tools only when requested', () => {
  Provider.apply(new Context(), Provider.Config({ mode: 'launch', screencast: true }))
  expect(vi.mocked(mountSessionMcp).mock.calls[0]![1].args.slice(1)).toEqual([
    '--no-usage-statistics',
    '--isolated',
    '--headless=true',
    '--experimental-screencast',
  ])
  Provider.apply(new Context(), Provider.Config({ mode: 'launch', screencast: false }))
  expect(vi.mocked(mountSessionMcp).mock.calls[1]![1].args.filter(arg => arg === '--experimental-screencast')).toEqual([])
})

it('rejects empty Chromium launch arguments during configuration', () => {
  expect(() => Provider.Config({ mode: 'launch', launchArgs: [''] })).toThrow()
})

it.each([
  ['http://127.0.0.1:9222', '--browser-url'],
  ['wss://browser.example/devtools/browser/id', '--ws-endpoint'],
])('attaches to %s without passing launch flags', (endpoint, flag) => {
  Provider.apply(new Context(), Provider.Config({ mode: 'attach', endpoint }))
  const options = vi.mocked(mountSessionMcp).mock.calls[0]![1]
  expect(options.exclusive).toBe(true)
  expect(options.args.slice(1)).toEqual(['--no-usage-statistics', flag, endpoint])
})

it('rejects trailing endpoint garbage before mounting any browser resources', () => {
  expect(() => { Provider.apply(new Context(), Provider.Config({ mode: 'attach', endpoint: 'http://localhost trailing-junk' })) }).toThrow('browser endpoint')
  expect(mountSessionMcp).not.toHaveBeenCalled()
})
