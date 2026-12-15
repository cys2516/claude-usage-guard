import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, SessionMeasureInput, SessionRateLimit } from 'claude-code'

const measure = (rateLimits: SessionRateLimit[]): SessionMeasureInput =>
  ({ context: {}, rateLimits, changed: ['rateLimits'] }) as unknown as SessionMeasureInput

const stubEngine = (on: On) => {
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('tool.call', () => ({ result: {} }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
}

test('below the threshold nothing is said or blocked', async ($, on) => {
  stubEngine(on)
  const session = mock.session(on)

  await $.session.measure(measure([{ kind: 'five_hour', percentUsed: 80 }]))
  const ran = await $.tool.call({ tool: 'Agent', description: 'x', prompt: 'y' } as never)

  expect(session.appended().length).toBe(0)
  expect((ran as { deny?: string }).deny).toBeUndefined()
})

test('at 90% the session gets one note and heavy tools are blocked', async ($, on) => {
  stubEngine(on)
  const session = mock.session(on)

  await $.session.measure(measure([{ kind: 'five_hour', percentUsed: 90.5 }]))
  await $.session.measure(measure([{ kind: 'five_hour', percentUsed: 91 }]))

  const rows = session.appended()
  expect(rows.length).toBe(1)
  expect(JSON.stringify(rows[0]?.message)).toContain('[usage-guard]')

  const agent = await $.tool.call({ tool: 'Agent', description: 'x', prompt: 'y' } as never)
  expect(JSON.stringify(agent)).toContain('usage-guard')

  const bash = await $.tool.call({ tool: 'Bash', command: 'git status' })
  expect(JSON.stringify(bash)).not.toContain('usage-guard')
})

test('weekly uses its own threshold', async ($, on) => {
  stubEngine(on)
  const session = mock.session(on)

  await $.session.measure(measure([{ kind: 'seven_day', percentUsed: 97 }]))
  expect(session.appended().length).toBe(0)
  await $.session.measure(measure([{ kind: 'seven_day', percentUsed: 98 }]))
  expect(session.appended().length).toBe(1)
})

test('at the hard stop every tool is blocked until /usage-guard off', async ($, on) => {
  stubEngine(on)
  on('command.register', () => ({ value: { command: 'usage-guard' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  await $.session.measure(measure([{ kind: 'five_hour', percentUsed: 99 }]))
  const bash = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(JSON.stringify(bash)).toContain('usage-guard')

  await $.command.run({ command: 'usage-guard', args: 'off' } as never)
  const again = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(JSON.stringify(again)).not.toContain('usage-guard')
})

test('a reset window re-arms the warning', async ($, on) => {
  stubEngine(on)
  const session = mock.session(on)

  await $.session.measure(measure([{ kind: 'five_hour', percentUsed: 92 }]))
  await $.session.measure(measure([{ kind: 'five_hour', percentUsed: 3 }]))
  await $.session.measure(measure([{ kind: 'five_hour', percentUsed: 90 }]))

  expect(session.appended().length).toBe(2)
})

const T0 = Date.parse('2026-12-04T00:00:00Z')

const startSession = async ($: Engine, on: On) => {
  on('command.register', () => ({ value: { command: 'usage-guard' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
}

test('stopped mid-turn, it resumes a few minutes after the window resets', async ($, on) => {
  stubEngine(on)
  const clock = mock.clock(on, { now: T0 })
  const prompts: string[] = []
  on('prompt.submit', (_, e) => {
    prompts.push(e.text)

    return { text: e.text }
  })
  await startSession($, on)

  await $.turn.start({ text: 'work', turnId: 't1' })
  await $.session.measure(
    measure([{ kind: 'five_hour', percentUsed: 90, resetsAt: '2026-12-04T01:00:00Z' }]),
  )

  await clock.advance(60 * 60_000)
  expect(prompts.length).toBe(0)

  await clock.advance(5 * 60_000)
  expect(prompts.length).toBe(1)
  expect(prompts[0]).toContain('재개 문서')

  const agent = await $.tool.call({ tool: 'Agent', description: 'x', prompt: 'y' } as never)
  expect(JSON.stringify(agent)).not.toContain('usage-guard')

  await clock.advance(60 * 60_000)
  expect(prompts.length).toBe(1)
})

test('crossed while idle, nothing is scheduled', async ($, on) => {
  stubEngine(on)
  const clock = mock.clock(on, { now: T0 })
  const prompts: string[] = []
  on('prompt.submit', (_, e) => {
    prompts.push(e.text)

    return { text: e.text }
  })
  await startSession($, on)

  await $.session.measure(
    measure([{ kind: 'five_hour', percentUsed: 90, resetsAt: '2026-12-04T01:00:00Z' }]),
  )
  await clock.advance(2 * 60 * 60_000)
  expect(prompts.length).toBe(0)
})

test('/usage-guard cancel drops the scheduled resume', async ($, on) => {
  stubEngine(on)
  const clock = mock.clock(on, { now: T0 })
  const prompts: string[] = []
  on('prompt.submit', (_, e) => {
    prompts.push(e.text)

    return { text: e.text }
  })
  await startSession($, on)

  await $.turn.start({ text: 'work', turnId: 't1' })
  await $.session.measure(
    measure([{ kind: 'five_hour', percentUsed: 91, resetsAt: '2026-12-04T01:00:00Z' }]),
  )
  await $.command.run({ command: 'usage-guard', args: 'cancel' } as never)
  await clock.advance(2 * 60 * 60_000)
  expect(prompts.length).toBe(0)
})

test('the later window decides when to resume', async ($, on) => {
  stubEngine(on)
  const clock = mock.clock(on, { now: T0 })
  const prompts: string[] = []
  on('prompt.submit', (_, e) => {
    prompts.push(e.text)

    return { text: e.text }
  })
  await startSession($, on)

  await $.turn.start({ text: 'work', turnId: 't1' })
  await $.session.measure(
    measure([
      { kind: 'five_hour', percentUsed: 92, resetsAt: '2026-12-04T01:00:00Z' },
      { kind: 'seven_day', percentUsed: 98, resetsAt: '2026-12-05T00:00:00Z' },
    ]),
  )
  await clock.advance(2 * 60 * 60_000)
  expect(prompts.length).toBe(0)
  await clock.advance(23 * 60 * 60_000)
  expect(prompts.length).toBe(1)
  expect(prompts[0]).toContain('주간')
})

test('the extra-usage block starts at 99% by default, not before', async ($, on) => {
  stubEngine(on)
  await startSession($, on)

  await $.session.measure(measure([{ kind: 'five_hour', percentUsed: 98.9 }]))
  const before = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(JSON.stringify(before)).not.toContain('usage-guard')

  await $.session.measure(measure([{ kind: 'five_hour', percentUsed: 99 }]))
  const after = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(JSON.stringify(after)).toContain('추가 사용량 차단')
})
