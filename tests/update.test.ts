import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

// /usage-guard update 시험. git은 흉내 낸다: 진짜 폴더나 네트워크에 닿지 않는다.

const T0 = Date.parse('2026-12-16T03:00:00Z')

type Shown = { text?: string; context?: string[]; isTextDisplayOnly?: boolean }

type FakeRepo = {
  head: string
  versions: Record<string, string>
  afterPull?: string
  log?: string
  dirty?: string
  isRepo?: boolean
  gitMissing?: boolean
  pullError?: string
}

const setup = async ($: Engine, on: On, repo: FakeRepo, reload: 'ok' | 'missing' | 'fails' = 'ok') => {
  on('command.register', () => ({ value: { command: 'usage-guard' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: { startedAt: T0, context: {}, rateLimits: [] } }) as never)
  on('ui.status', () => ({ value: undefined }) as never)
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined } as never
  })
  const clock = mock.clock(on, { now: T0 })

  let head = repo.head
  const gitCalls: string[][] = []
  const envs: unknown[] = []
  on('process.run', (_, e) => {
    gitCalls.push(e.argv.slice(3))
    envs.push(e.init?.env)
    if (repo.gitMissing === true) throw new Error('spawn git ENOENT')
    const ok = (stdout = '') => ({ value: { exitCode: 0, stdout, stderr: '' } }) as never
    const fail = (stderr: string, exitCode = 1) => ({ value: { exitCode, stdout: '', stderr } }) as never
    const args = e.argv.slice(3)
    switch (args[0]) {
      case 'rev-parse':
        if (args[1] === '--is-inside-work-tree') {
          return repo.isRepo === false ? fail('fatal: not a git repository', 128) : ok('true\r\n')
        }

        return ok(`${head}\r\n`)
      case 'status':
        return ok(repo.dirty ?? '')
      case 'show':
        return ok(JSON.stringify({ version: repo.versions[head] }))
      case 'pull':
        if (repo.pullError !== undefined) return fail(repo.pullError)
        head = repo.afterPull ?? head

        return ok('Fast-forward\n')
      case 'log':
        return ok(repo.log ?? '')
      default:
        return fail(`unexpected git ${args.join(' ')}`)
    }
  })

  on('command.list', () =>
    ({
      value: reload === 'missing' ? [] : [{ name: 'reload-plugins', description: '', source: 'builtin' }],
    }) as never,
  )
  const ran: string[] = []
  on('command.run', (_, e) => {
    ran.push(e.command)
    if (reload === 'fails') throw new Error('refused')

    return { text: '' } as never
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const update = async (): Promise<Shown> =>
    (await $.command.run({ command: 'usage-guard', args: 'update' } as never)) as Shown
  const settle = async (): Promise<void> => {
    // 다시 불러오기는 명령이 끝나고 1초 뒤에 돈다.
    await clock.advance(2_000)
    for (let i = 0; i < 50; i += 1) await Promise.resolve()
  }

  return { update, settle, gitCalls, envs, ran, toasts }
}

const NEWER: FakeRepo = {
  head: 'aaa1111',
  afterPull: 'bbb2222',
  versions: { aaa1111: '0.4.1', bbb2222: '0.5.0' },
  log: 'bbb2222 usage-guard 0.5.0: /usage-guard update\nccc3333 README: 업데이트 안내\n',
}

test('update pulls the new version, lists the commits and reloads', async ($, on) => {
  const { update, settle, gitCalls, envs, ran } = await setup($, on, NEWER)
  const shown = await update()
  await settle()
  console.log(`\n---- /usage-guard update ----\n${shown.text}\n`)

  expect(shown.isTextDisplayOnly).toBe(true)
  expect(shown.context).toBeUndefined()
  expect(shown.text).toContain('usage-guard 업데이트: 0.4.1 → 0.5.0')
  expect(shown.text).toContain('받은 커밋 2개')
  expect(shown.text).toContain('- `bbb2222` usage-guard 0.5.0: /usage-guard update')
  expect(shown.text).toContain('곧 다시 불러옵니다')
  expect(gitCalls).toContainEqual(['pull', '--ff-only'])
  expect(envs.every(env => JSON.stringify(env) === JSON.stringify({ GIT_TERMINAL_PROMPT: '0' }))).toBe(true)
  expect(ran).toEqual(['reload-plugins'])
})

test('already up to date says so and does not reload', async ($, on) => {
  const { update, settle, ran } = await setup($, on, { head: 'aaa1111', versions: { aaa1111: '0.5.0' } })
  const shown = await update()
  await settle()

  expect(shown.text).toContain('이미 최신입니다')
  expect(shown.text).toContain('0.5.0')
  expect(ran).toEqual([])
})

test('a folder with its own edits is left alone', async ($, on) => {
  const { update, gitCalls, ran } = await setup($, on, {
    ...NEWER,
    dirty: ' M hooks/register.ts\n M README.md\n',
  })
  const shown = await update()

  expect(shown.text).toContain('직접 고친 파일')
  expect(shown.text).toContain('- `hooks/register.ts`')
  expect(gitCalls.some(args => args[0] === 'pull')).toBe(false)
  expect(ran).toEqual([])
})

test('a folder that is not a git clone points to the README', async ($, on) => {
  const { update, gitCalls } = await setup($, on, { ...NEWER, isRepo: false })
  const shown = await update()

  expect(shown.text).toContain('git으로 받은 것이 아닙니다')
  expect(shown.text).toContain('4. 업데이트와 제거')
  expect(gitCalls.some(args => args[0] === 'pull')).toBe(false)
})

test('without git it says to install git', async ($, on) => {
  const { update } = await setup($, on, { ...NEWER, gitMissing: true })
  const shown = await update()

  expect(shown.text).toContain('git을 실행하지 못했습니다')
})

test('a failed pull shows what git said', async ($, on) => {
  const { update, ran } = await setup($, on, {
    ...NEWER,
    pullError: 'fatal: Not possible to fast-forward, aborting.',
  })
  const shown = await update()

  expect(shown.text).toContain('GitHub에서 받지 못했습니다')
  expect(shown.text).toContain('Not possible to fast-forward')
  expect(ran).toEqual([])
})

test('when reload-plugins cannot be run it asks the person to type it', async ($, on) => {
  const { update, settle, ran } = await setup($, on, NEWER, 'missing')
  const shown = await update()
  await settle()

  expect(shown.text).toContain('`/reload-plugins`를 입력하면 새 버전이 적용됩니다')
  expect(ran).toEqual([])
})

test('a refused reload ends in a toast', async ($, on) => {
  const { update, settle, toasts } = await setup($, on, NEWER, 'fails')
  await update()
  await settle()

  expect(toasts).toContain('usage-guard: 다시 불러오지 못했습니다. /reload-plugins 를 입력하세요')
})
