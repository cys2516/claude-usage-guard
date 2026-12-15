import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, SessionMeasureInput, SessionRateLimit } from 'claude-code'

// 화면(/usage-guard 표, 상태 표시줄, 토스트) 시험. 동작 시험은 usage-guard.test.ts 에 있다.

const measure = (rateLimits: SessionRateLimit[]): SessionMeasureInput =>
  ({ context: {}, rateLimits, changed: ['rateLimits'] }) as unknown as SessionMeasureInput

const T0 = Date.parse('2026-12-12T06:47:00Z')
const MIN = 60_000
const at = (ms: number): string => new Date(T0 + ms).toISOString()

type Shown = { text?: string; context?: string[]; isTextDisplayOnly?: boolean }

const setup = async ($: Engine, on: On, rateLimits: SessionRateLimit[] = []) => {
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('tool.call', () => ({ result: {} }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('command.register', () => ({ value: { command: 'usage-guard' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: { startedAt: T0, context: {}, rateLimits } }) as never)
  const statuses: (string | undefined)[] = []
  const toasts: string[] = []
  on('ui.status', (_, e) => {
    statuses.push(e.text)

    return { value: undefined } as never
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined } as never
  })
  const clock = mock.clock(on, { now: T0 })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const run = async (args = ''): Promise<Shown> =>
    (await $.command.run({ command: 'usage-guard', args } as never)) as Shown

  return { statuses, toasts, clock, run, lastStatus: () => statuses[statuses.length - 1] }
}

test('/usage-guard shows each window with a bar, its thresholds and when it resets', async ($, on) => {
  const { run } = await setup($, on, [
    { kind: 'five_hour', percentUsed: 72, resetsAt: at(133 * MIN) },
    { kind: 'seven_day', percentUsed: 23, resetsAt: at((2 * 24 + 15) * 60 * MIN) },
  ])

  const shown = await run()
  console.log(`\n----- /usage-guard (정상) -----\n${shown.text}\n`)

  expect(shown.text).toContain('🟢 **켜짐**')
  expect(shown.text).toContain('| 🟢 5시간 | `███████░░░` **72%** | 90% / 99% |')
  expect(shown.text).toContain('2시간 13분 뒤')
  expect(shown.text).toContain('| 🟢 주간 | `██░░░░░░░░` **23%** | 95% / 99% |')
  expect(shown.text).toContain('2일 15시간 뒤')
  expect(shown.isTextDisplayOnly).toBe(true)
  expect(shown.context).toBeUndefined()
})

test('before any reading the thresholds still show', async ($, on) => {
  const { run } = await setup($, on)

  const shown = await run()
  console.log(`\n----- /usage-guard (수치 없음) -----\n${shown.text}\n`)

  expect(shown.text).toContain('| ⚪ 5시간 | 수치 없음 | 90% / 99% | — |')
  expect(shown.text).toContain('| ⚪ 주간 | 수치 없음 | 95% / 99% | — |')
  expect(shown.text).toContain('아직 사용량 수치를 받지 못했습니다')
})

test('the status line says what is blocked, and clears when all is well', async ($, on) => {
  const { run, lastStatus } = await setup($, on)

  await $.session.measure(measure([{ kind: 'five_hour', percentUsed: 92 }]))
  expect(lastStatus()).toBe('⚠ 사용량 경고 · 5시간 92% (기준 90%) · 큰 작업 막힘')

  await $.session.measure(measure([{ kind: 'five_hour', percentUsed: 99 }]))
  expect(lastStatus()).toBe('⛔ 추가 사용량 차단 · 5시간 99% (차단 99%) · 모든 도구 막힘 · /usage-guard off 로 풀기')

  await run('off')
  expect(lastStatus()).toBe('⏸ usage-guard 꺼짐 · 5시간 99% (차단 99%)')

  await run('on')
  expect(lastStatus()).toContain('⛔ 추가 사용량 차단')

  await $.session.measure(measure([{ kind: 'five_hour', percentUsed: 3 }]))
  expect(lastStatus()).toBeUndefined()
})

test('off, on and cancel still leave the model the same words as before', async ($, on) => {
  const { run } = await setup($, on)

  const off = await run('off')
  console.log(`\n----- /usage-guard off -----\n${off.text}\n`)
  expect(off.text).toContain('⏸ **꺼짐**')
  expect(off.context).toEqual(['usage-guard: 이 세션에서 감시와 재시작 예약을 멈췄습니다. 다시 켜려면 /usage-guard on'])

  const onAgain = await run('on')
  expect(onAgain.text).toContain('▶ 감시를 다시 켰습니다.')
  expect(onAgain.context).toEqual(['usage-guard: 감시를 다시 켰습니다.'])

  const cancel = await run('cancel')
  expect(cancel.text).toContain('지울 재시작 예약이 없습니다.')
  expect(cancel.context).toEqual(['usage-guard: 재시작 예약을 지웠습니다.'])

  const typo = await run('of')
  expect(typo.text).toContain('모르는 인자')
  expect(typo.context).toBeUndefined()
})

test('a warning mid-turn shows the toast, the scheduled resume and the table', async ($, on) => {
  const { run, toasts, lastStatus } = await setup($, on, [
    { kind: 'five_hour', percentUsed: 91, resetsAt: at(60 * MIN) },
    { kind: 'seven_day', percentUsed: 41, resetsAt: at(3 * 24 * 60 * MIN) },
  ])

  await $.turn.start({ text: 'work', turnId: 't1' })
  await $.session.measure(measure([{ kind: 'five_hour', percentUsed: 91, resetsAt: at(60 * MIN) }]))

  expect(toasts[0]).toContain('⚠ 5시간 사용량 91% — 기준 90% 도달')
  expect(toasts[0]).toContain('에이전트·워크플로·새 세션을 막습니다')
  expect(lastStatus()).toContain('⚠ 사용량 경고 · 5시간 91% (기준 90%) · 큰 작업 막힘 · ⏰')

  const shown = await run()
  console.log(`\n----- 토스트 -----\n${toasts[0]}\n----- 상태 표시줄 -----\n${lastStatus()}\n----- /usage-guard (경고, 재시작 예약) -----\n${shown.text}\n`)
  expect(shown.text).toContain('🟡 **경고**')
  expect(shown.text).toContain('| 🟡 5시간 | `█████████░` **91%** |')
  expect(shown.text).toContain('**재시작 예약**: ⏰')
  expect(shown.text).toContain('1시간 3분 뒤')
})

// 그려진 나무에서 글만 줄 단위로 뽑아 미리 보기로 찍는다.
const preview = (node: unknown, depth = 0): string => {
  if (typeof node === 'string') return node
  if (node === null || typeof node !== 'object') return ''
  const el = node as { type?: string; props?: { text?: string; flexDirection?: string; color?: string; dimColor?: boolean }; children?: unknown[] }
  if (el.type === 'Markdown') return `${el.props?.text ?? ''}\n`
  const inner = (el.children ?? []).map(child => preview(child, depth + 1))
  if (el.type === 'Box' && el.props?.flexDirection === 'row') return `${inner.join('  ')}\n`
  if (el.type === 'Box') return inner.join(el.props?.flexDirection === 'column' ? '' : '')
  const text = inner.join('')
  return el.type === 'Text' && el.props?.color !== undefined && text !== '' ? `[${el.props.color}]${text}` : text
}

const mountOutput = ($: Engine, surface: 'terminal' | 'desktop' | 'vscode' | 'mobile', text: string) =>
  $.ui.mount({
    plugin: 'usage-guard',
    surface,
    component: 'CommandOutput',
    props: { command: 'usage-guard', args: '', text, isErrored: false } as never,
  })

test('the app draws each window as a colored line in place of the table', async ($, on) => {
  const { run } = await setup($, on, [
    { kind: 'five_hour', percentUsed: 91, resetsAt: at(60 * MIN) },
    { kind: 'seven_day', percentUsed: 41, resetsAt: at(3 * 24 * 60 * MIN) },
  ])
  await $.session.measure(measure([{ kind: 'five_hour', percentUsed: 91, resetsAt: at(60 * MIN) }]))
  const shown = await run()

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await mountOutput($, surface, shown.text ?? '')
    const tree = await ui.drawn()
    const json = JSON.stringify(tree)
    if (surface === 'desktop') console.log(`\n----- 그려진 화면 (desktop, [색]은 테마 색) -----\n${preview(tree)}`)

    expect(json).not.toContain('█')
    expect(json).toContain(`"${'━'.repeat(18)}"`)
    expect(json).toContain('"warning"')
    expect(json).toContain('"success"')
    expect(json).toContain('경고 90% · 차단 99%')
  }
})

test('rows without a reading draw an empty track', async ($, on) => {
  const { run } = await setup($, on)
  const shown = await run()

  const tree = await (await mountOutput($, 'desktop', shown.text ?? '')).drawn()
  const json = JSON.stringify(tree)
  expect(json).toContain(`"${'━'.repeat(20)}"`)
  expect(json).toContain('수치 없음 · 경고 90% · 차단 99%')
})

test('text in another shape is left for the engine to draw', async ($, on) => {
  await setup($, on)

  const tree = await (await mountOutput($, 'desktop', 'usage-guard (켜짐) — 경고 5시간 90%')).drawn()
  expect(JSON.stringify(tree)).not.toContain('━')
})
