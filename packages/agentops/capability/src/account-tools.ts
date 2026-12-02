/**
 * Account-host tools.
 *
 * A capability instance stores a web login URL and account as non-secret
 * configuration, while the password remains in the capability store's sealed
 * credential. The model selects an authorized instance and page elements; it
 * never receives the account or password. Browser interaction is delegated to
 * the same Session's Chrome DevTools MCP tools so browser ownership and the
 * Session operation queue remain authoritative.
 *
 * @module @agentops/dsh-capability/account-tools
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { ToolCallId } from '@deepseek-ai/dsh-llm'

import { CapabilityError } from './errors.ts'
import type { CapabilityRuntime } from './types.ts'

/** Tool names registered by this plugin. */
export const TOOL_NAMES = ['web_login_fill'] as const

/** Services required by the account-host tool. */
export const inject = ['tools', 'capabilityRuntime']

/** Preset-scoped account-host configuration. */
export interface AccountToolsConfig {
  readonly agentPreset: string
  /** Optional fixed instance; omission resolves the only bound instance. */
  readonly instanceId?: string
  readonly only?: readonly string[]
}

const BROWSER_PREFIX = 'mcp__chrome-devtools-mcp__'

interface BrowserCallResult {
  readonly ok: boolean
  readonly text: string
}

interface AccountRuntime {
  readonly runtime: CapabilityRuntime
  readonly loginUrl: string
  readonly account: string
  readonly password: string
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function resolveAccountRuntime(ctx: Context, config: AccountToolsConfig, requestedInstance?: string): AccountRuntime {
  const runtime = ctx.capabilityRuntime.resolve(config.agentPreset, 'account-host', requestedInstance ?? config.instanceId)
  const loginUrl = text(runtime.config['login_url'])
  const account = text(runtime.config['username'])
  const password = runtime.secret ?? ''
  if (loginUrl === '') {
    throw new CapabilityError('CAPABILITY_CONFIG_INVALID', `account instance ${runtime.instanceId} has no login_url`)
  }
  if (account === '') {
    throw new CapabilityError('CAPABILITY_CONFIG_INVALID', `account instance ${runtime.instanceId} has no username`)
  }
  if (password === '') {
    throw new CapabilityError('CREDENTIAL_UNAVAILABLE', `account instance ${runtime.instanceId} has no password`)
  }
  return { runtime, loginUrl, account, password }
}

interface BrowserPage {
  readonly id: number
  readonly url: string
  readonly selected: boolean
}

function browserPages(text: string): BrowserPage[] {
  const pages: BrowserPage[] = []
  for (const line of text.split(/\r?\n/u)) {
    const match = /^(\d+): (.*?) \(([^()]+)\)(?: \[selected\])?(?: isolatedContext=.*)?$/u.exec(line)
    if (match === null) continue
    const id = Number(match[1])
    const url = match[3] ?? ''
    if (!Number.isInteger(id) || url === '') continue
    pages.push({ id, url, selected: line.includes(' [selected]') })
  }
  return pages
}

function loginPage(pages: readonly BrowserPage[], loginUrl: string): BrowserPage | undefined {
  const expected = new URL(loginUrl).origin
  const matches = pages.filter((page) => {
    try {
      return new URL(page.url).origin === expected
    } catch {
      return false
    }
  })
  return matches.find(page => page.selected) ?? (matches.length === 1 ? matches[0] : undefined)
}

function browserToolName(name: string): string {
  return `${BROWSER_PREFIX}${name}`
}

async function callBrowser(
  ctx: Context,
  exec: ToolRunContext,
  name: string,
  args: Readonly<Record<string, unknown>>,
): Promise<BrowserCallResult> {
  const agent = exec.agent
  if (agent === undefined) throw new CapabilityError('CAPABILITY_INSTANCE_UNAVAILABLE', '账号托管只能在 Agent Session 内使用')
  const toolName = browserToolName(name)
  if (ctx.tools.get(toolName, agent) === undefined) {
    throw new CapabilityError(
      'CAPABILITY_INSTANCE_UNAVAILABLE',
      '账号托管需要当前 Session 的 Chrome DevTools MCP 浏览器；请确认 @agentops/dsh-browser 已挂载',
    )
  }
  const batch = await ctx.tools.execute({
    calls: [{
      type: 'tool-call',
      id: ToolCallId(`account-host-${name}-${Date.now()}`),
      name: toolName,
      arguments: JSON.stringify(args),
    }],
    signal: exec.signal,
    agent,
    ...exec.toolSet === undefined ? {} : { toolSet: exec.toolSet },
  })
  const result = batch.results[0]?.result
  if (result === undefined) throw new Error(`browser tool ${toolName} returned no result`)
  const content = result.content
    .map(block => block.type === 'text' ? block.text : '')
    .filter(part => part !== '')
    .join('\n')
  if (result.isError) return { ok: false, text: content }
  return { ok: true, text: content }
}

/**
 * Create the account-host browser fill tool.
 * @param ctx - preset-scoped context supplying capability and browser tools.
 * @param config - preset binding and optional fixed instance.
 * @returns the model-facing tool definition.
 */
export function createWebLoginFillTool(ctx: Context, config: AccountToolsConfig): ToolDefinition {
  return defineTool({
    name: 'web_login_fill',
    description: '把加密保存的账号和密码填入当前已打开、与账号实例登录地址同源的浏览器登录页。'
      + '账号和密码由能力实例提供，不接受也不返回给模型。调用前必须由浏览器工具打开该登录页并取得最新页面快照；'
      + '本工具只填写当前页面，不导航、不点击登录。完成后由调用方检查页面并要求人工处理验证码或扫码。',
    parameters: {
      account: {
        type: 'string',
        description: '账号托管实例名称或 ID，例如 OA账号、CRM系统。绑定多个账号实例时必须指定。',
      },
      account_input_uid: {
        type: 'string',
        required: true,
        description: '登录页快照中账号输入框的 uid。',
      },
      password_input_uid: {
        type: 'string',
        required: true,
        description: '登录页快照中密码输入框的 uid。',
      },
      login_url: {
        type: 'string',
        required: true,
        description: '实例配置的登录地址；用于确认当前页面来源。调用前必须已经打开该地址。',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          login_url: { type: 'string', required: true },
          filled: { type: 'boolean', required: true },
          note: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.ok
          ? `已填写 ${value.login_url} 的登录表单；账号和密码未返回。${value.note}`
          : `账号托管代填失败：${value.note}`,
      }],
    },
    async execute(args, exec) {
      if (exec.agent === undefined) {
        return { ok: false, login_url: '', filled: false, note: '账号托管只能在 Agent Session 内使用' }
      }
      let account: AccountRuntime
      try {
        account = resolveAccountRuntime(ctx, config, text(args.account))
      } catch (error) {
        if (error instanceof CapabilityError && error.code === 'CAPABILITY_BINDING_AMBIGUOUS') {
          const candidates = ctx.capabilityRuntime.resolveSet(config.agentPreset, 'account-host').runtimes
          const names = candidates.map(candidate => candidate.name).join('、')
          return {
            ok: false,
            login_url: '',
            filled: false,
            note: `账号托管绑定了多个实例，请用 account 参数指定：${names}`,
          }
        }
        return { ok: false, login_url: '', filled: false, note: error instanceof Error ? error.message : String(error) }
      }
      const requestedUrl = text(args.login_url)
      if (requestedUrl !== account.loginUrl) {
        return {
          ok: false,
          login_url: account.loginUrl,
          filled: false,
          note: '传入的 login_url 与实例登录地址不一致；已拒绝跨站代填',
        }
      }
      try {
        const listed = await callBrowser(ctx, exec, 'list_pages', {})
        if (!listed.ok) {
          return { ok: false, login_url: account.loginUrl, filled: false, note: listed.text }
        }
        const page = loginPage(browserPages(listed.text), account.loginUrl)
        if (page === undefined) {
          return {
            ok: false,
            login_url: account.loginUrl,
            filled: false,
            note: '未找到与实例登录地址同源且唯一可选的浏览器页面；请先打开登录页并在多标签时选中它，再重试',
          }
        }
        const fill = await callBrowser(ctx, exec, 'fill_form', {
          pageId: page.id,
          includeSnapshot: false,
          elements: [
            { uid: args.account_input_uid, value: account.account },
            { uid: args.password_input_uid, value: account.password },
          ],
        })
        return {
          ok: fill.ok,
          login_url: account.loginUrl,
          filled: fill.ok,
          note: fill.ok
            ? '请检查页面状态；若出现验证码、扫码或二次验证，交给人工作业，不要猜测登录结果。'
            : fill.text,
        }
      } catch (error) {
        return {
          ok: false,
          login_url: account.loginUrl,
          filled: false,
          note: error instanceof Error ? error.message : String(error),
        }
      }
    },
    presentCall: () => ({ card: 'generic', title: 'Fill web login form', kind: 'edit' }),
    presentResult: (_args, result) => ({ card: 'generic', title: result.isError ? 'Login form fill failed' : 'Login form filled' }),
  })
}

/**
 * Register account-host tools for one Agent preset.
 * @param ctx - Agent-scoped context.
 * @param config - preset binding and optional fixed instance.
 */
export function apply(ctx: Context, config: AccountToolsConfig): void {
  const agentPreset = config.agentPreset.trim()
  if (agentPreset === '') {
    throw new Error('@agentops/dsh-capability/account-tools requires config.agentPreset; add it to the preset plugin row')
  }
  const tool = createWebLoginFillTool(ctx, { ...config, agentPreset })
  if (config.only === undefined || config.only.includes(tool.name)) ctx.tools.register(tool)
}
