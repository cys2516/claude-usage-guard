import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionRateLimit, Timer } from 'claude-code'

import type { Resume } from '../types'

// 경고 뒤 막는 도구: 사용량을 크게 쓰는 새 작업을 띄우는 것들.
const HEAVY_TOOLS = new Set([
  'Agent',
  'Task',
  'Workflow',
  'mcp__ccd_session__start_session',
])

// 에이전트가 결과를 돌려주는 도구. 막으면 하던 일을 보고하지 못하므로 언제나 열어 둔다.
const HANDBACK_TOOLS = new Set(['SubagentHandback', 'StructuredOutput'])

// 이 시간 안에 에이전트(서브에이전트·워크플로)가 도구를 썼으면, 메인 턴이 쉬고 있어도 작업 중으로 본다.
const AGENT_ACTIVE_MS = 2 * 60_000

// 재시작 예약. 대화와 함께 남아서 mod를 다시 불러오거나 세션을 이어 열어도 유지된다.
const resume = atom({ plugin: 'usage-guard', key: 'resume' } as const, null as Resume | null)

// 이 세션에서 고른 추가 사용량 차단 기준. 그리는 쪽이 읽어 두므로, 고르면 다시 그려진다.
const blockChoice = atom({ plugin: 'usage-guard', key: 'blockChoice' } as const, null as number | null)

const CHECK_EVERY_MS = 60_000

type Level = 'ok' | 'warn' | 'stop'

const RANK: Record<Level, number> = { ok: 0, warn: 1, stop: 2 }

const LABEL: Record<string, string> = {
  five_hour: '5시간',
  seven_day: '주간',
  spend_limit: '지출 한도',
}

// /usage-guard 표에 늘 나오는 창. 수치를 아직 못 받았어도 기준은 보이게 한다.
const BASE_KINDS = ['five_hour', 'seven_day']

const LEVEL_ICON: Record<Level, string> = { ok: '🟢', warn: '🟡', stop: '🔴' }

const BAR_CELLS = 10

const num = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback

const label = (kind: string): string => {
  const known = LABEL[kind]
  if (known !== undefined) return known
  if (kind.startsWith('seven_day_')) return `주간(${kind.slice('seven_day_'.length)})`

  return kind
}

const resetMs = (limit: SessionRateLimit): number | undefined => {
  if (limit.resetsAt === undefined) return undefined
  const ms = new Date(limit.resetsAt).getTime()

  return Number.isNaN(ms) ? undefined : ms
}

const clockText = (ms: number): string => {
  const at = new Date(ms)
  const hh = String(at.getHours()).padStart(2, '0')
  const mm = String(at.getMinutes()).padStart(2, '0')

  return `${at.getMonth() + 1}/${at.getDate()} ${hh}:${mm}`
}

const resetText = (limit: SessionRateLimit): string => {
  const ms = resetMs(limit)

  return ms === undefined ? '' : ` (초기화 ${clockText(ms)})`
}

// "2시간 13분 뒤"처럼 남은 시간.
const untilText = (ms: number, now: number): string => {
  const left = Math.ceil((ms - now) / 60_000)
  if (left <= 0) return '곧'
  const days = Math.floor(left / 1440)
  const hours = Math.floor((left % 1440) / 60)
  const mins = left % 60
  if (days > 0) return hours > 0 ? `${days}일 ${hours}시간 뒤` : `${days}일 뒤`
  if (hours > 0) return mins > 0 ? `${hours}시간 ${mins}분 뒤` : `${hours}시간 뒤`

  return `${mins}분 뒤`
}

// 10칸 막대. 다 차 보이는 것은 실제로 100%일 때뿐이도록 내림한다.
const bar = (percent: number): string => {
  const filled = Math.min(BAR_CELLS, Math.max(0, Math.floor((percent / 100) * BAR_CELLS)))

  return '█'.repeat(filled) + '░'.repeat(BAR_CELLS - filled)
}

// 창(kind)마다 이미 알린 단계. 창이 초기화되어 비율이 내려가면 다시 'ok'.
// 모듈 변수라 mod를 다시 불러오면 비워진다(다음 측정 때 다시 채워진다).
const reached = new Map<string, Level>()
// 창마다 마지막으로 받은 수치. 화면 표시에만 쓴다.
const lastLimits = new Map<string, SessionRateLimit>()
let checker: Timer | undefined
let isFiring = false

function stopChecker(): void {
  checker?.cancel()
  checker = undefined
}

function setResume($: EngineInterface, value: Resume | null): Promise<Resume | null> {
  return update($, resume, () => value, { lasts: 'transcript' })
}

// 1분마다 시각만 본다. 긴 타이머 하나보다 PC 절전·복귀에 덜 흔들린다.
async function tick($: EngineInterface): Promise<void> {
  if (isFiring) return
  isFiring = true
  try {
    const pending = await read($, resume)
    if (pending === null) {
      stopChecker()

      return
    }
    if ((await $.clock.now()) < pending.at) return

    stopChecker()
    await setResume($, null)
    reached.clear()
    lastLimits.clear()
    $.ui.status(undefined)
    $.ui.toast('▶ usage-guard: 사용량이 초기화되어 작업을 다시 시작합니다')

    await $.prompt.submit({
      text: `[usage-guard] ${pending.reason} 사용량 창이 초기화되었다. 멈추기 전에 남긴 재개 문서(와 메모리·git 상태)를 확인하고 남은 작업을 이어가라. 이어갈 작업이 없거나 사용자가 이미 다른 지시를 했다면 아무것도 시작하지 말고 그 사실만 한 줄로 알려라.`,
    })
  } finally {
    isFiring = false
  }
}

function armChecker($: EngineInterface): void {
  if (checker !== undefined) return
  checker = $.clock.every(CHECK_EVERY_MS, () => {
    void tick($).catch(() => undefined)
  })
}

// 지금 사용량. 받지 못하면 마지막으로 측정된 값만 쓴다.
async function freshLimits($: EngineInterface): Promise<SessionRateLimit[]> {
  try {
    const usage = await $.session.usage()

    return Array.isArray(usage?.rateLimits) ? usage.rateLimits : []
  } catch {
    return []
  }
}

type Guard = {
  warnAt: (kind: string) => number | undefined
  levelOf: (limit: SessionRateLimit) => Level
  worst: () => Level
  isPaused: () => boolean
  hardStop: () => number
  setHardStop: (value: number) => void
  blockHeavy: boolean
  autoResume: boolean
  resumeDelayMinutes: number
}

const stopText = (value: number): string => (value > 0 ? `${value}%` : '끔')

const blockLabel = (value: number): string => {
  if (value === 99) return '99% (권장)'
  if (value === 100) return '100%'
  if (value <= 0) return '꺼짐'

  return `${value}% (직접 정한 값)`
}

// ── 추가 사용량 차단: 두 선택지의 차이와 위험 ─────────────────────
// 글 출력과 앱 화면이 같은 말을 쓴다.
const BLOCK_INTRO =
  '추가 사용량(extra usage)이 켜진 계정은 한도 100%에 닿아도 멈추지 않고 유료로 계속 씁니다. 고른 비율에 닿으면 진행 중인 턴을 끊고 모든 도구를 막습니다.'

const BLOCK_OPTIONS = [
  {
    value: 99,
    title: '99% · 권장',
    gain: '한도 1% 전에 막아 추가 사용량이 나가지 않습니다.',
    risk: '대신 한도의 마지막 1%는 쓰지 못하고 남습니다. 응답 하나가 1% 넘게 쓰는 드문 경우에만 조금 나갈 수 있습니다.',
    isRisky: false,
  },
  {
    value: 100,
    title: '100%',
    gain: '한도를 끝까지 쓰고 막습니다.',
    risk: '위험: 사용량은 응답을 받은 뒤에야 알 수 있어서, 한도를 넘긴 마지막 응답 하나만큼은 유료 추가 사용량으로 나갈 수 있습니다. 추가 사용량을 꺼 둔 계정이면 이 위험은 없습니다.',
    isRisky: true,
  },
] as const

// 추가 사용량 차단 기준을 바꾸고 설정에 저장한다. 실패하면 까닭을, 성공하면 undefined.
async function chooseBlock($: EngineInterface, g: Guard, value: number): Promise<string | undefined> {
  if (g.hardStop() !== value) {
    try {
      const rows = await $.config.list()
      const row =
        rows.find(r => r.key === 'usage-guard.hardStopPercent') ??
        rows.find(r => r.key.startsWith('usage-guard') && r.key.endsWith('.hardStopPercent'))
      if (row === undefined) return '설정 항목(hardStopPercent)을 찾지 못했습니다'
      if (row.isLocked) return '관리 설정이 이 값을 잠가 두었습니다'
      const result = (await $.config.set({ key: row.key, value })) as { deny?: string } | undefined
      if (typeof result?.deny === 'string') return result.deny
    } catch (error) {
      return String(error)
    }
    g.setHardStop(value)
  }
  await update($, blockChoice, () => value)
  await refreshStatus($, g).catch(() => undefined)

  return undefined
}

// ── 상태 표시줄 ────────────────────────────────────────────────
// 알릴 것이 있을 때만 보인다: 경고·추가 사용량 차단, 감시 꺼짐, 재시작 예약.
async function refreshStatus($: EngineInterface, g: Guard): Promise<void> {
  const pending = await read($, resume)
  const over = [...lastLimits.values()]
    .map(limit => ({ limit, level: g.levelOf(limit) }))
    .filter(({ level }) => level !== 'ok')
    .map(({ limit, level }) =>
      level === 'stop'
        ? `${label(limit.kind)} ${limit.percentUsed}% (차단 ${stopText(g.hardStop())})`
        : `${label(limit.kind)} ${limit.percentUsed}% (기준 ${g.warnAt(limit.kind)}%)`,
    )
  const resumePart = pending === null ? [] : [`⏰ ${clockText(pending.at)} 재시작 예약`]

  let parts: string[] = []
  if (g.isPaused()) {
    parts = ['⏸ usage-guard 꺼짐', ...over]
  } else {
    const level = g.worst()
    if (level === 'stop') {
      parts = ['⛔ 추가 사용량 차단', ...over, '모든 도구 막힘', ...resumePart, '/usage-guard off 로 풀기']
    } else if (level === 'warn') {
      parts = ['⚠ 사용량 경고', ...over, ...(g.blockHeavy ? ['큰 작업 막힘'] : []), ...resumePart]
    } else if (pending !== null) {
      parts = [`usage-guard ${resumePart[0]}`]
    }
  }

  $.ui.status(parts.length > 0 ? parts.join(' · ') : undefined)
}

// ── /usage-guard 화면 ──────────────────────────────────────────
function stateLine(g: Guard): string {
  if (g.isPaused()) return '⏸ **꺼짐** — 이 세션에서는 경고·차단·재시작 예약을 하지 않습니다'
  const level = g.worst()
  if (level === 'stop') return '🔴 **추가 사용량 차단** — 모든 도구 호출을 막고 있습니다'
  if (level === 'warn') {
    return g.blockHeavy
      ? '🟡 **경고** — 에이전트·워크플로·새 세션을 막고 있습니다'
      : '🟡 **경고** — 정리하고 멈추라고 알린 상태입니다'
  }

  return '🟢 **켜짐** — 정상, 막는 것 없음'
}

// 엔진이 출력 앞에 "usage-guard:"를 붙이므로 제목은 따로 쓰지 않고, 첫 줄은 마크다운 기호로 시작하지 않는다.
async function statusView($: EngineInterface, g: Guard, headline?: string): Promise<string> {
  const now = await $.clock.now().catch(() => Date.now())
  const byKind = new Map<string, SessionRateLimit>()
  for (const limit of lastLimits.values()) byKind.set(limit.kind, limit)
  for (const limit of await freshLimits($)) {
    if (g.warnAt(limit.kind) !== undefined) byKind.set(limit.kind, limit)
  }
  const kinds = [...new Set([...BASE_KINDS, ...byKind.keys()])]

  const rows = kinds.map(kind => {
    const limit = byKind.get(kind)
    const thresholds = `${g.warnAt(kind)}%`
    if (limit === undefined) return `| ⚪ ${label(kind)} | 수치 없음 | ${thresholds} | — |`
    const ms = resetMs(limit)
    const reset = ms === undefined ? '—' : `${clockText(ms)} · ${untilText(ms, now)}`

    return `| ${LEVEL_ICON[g.levelOf(limit)]} ${label(kind)} | \`${bar(limit.percentUsed)}\` **${limit.percentUsed}%** | ${thresholds} | ${reset} |`
  })

  const pending = await read($, resume)
  const resumeLine =
    pending !== null
      ? `⏰ ${clockText(pending.at)} (${untilText(pending.at, now)}) — ${pending.reason} 창이 초기화되면 "재개 문서를 보고 이어가라" 프롬프트를 보냅니다`
      : g.autoResume
        ? '없음'
        : '없음 (자동 재시작 꺼짐)'

  return [
    ...(headline === undefined ? [] : [headline, '']),
    stateLine(g),
    '',
    '| 창 | 사용량 | 경고 | 초기화 |',
    '|:--|:--|:--|:--|',
    ...rows,
    '',
    ...(byKind.size === 0
      ? ['_아직 사용량 수치를 받지 못했습니다. 응답을 한 번 받은 뒤 다시 보세요. API 키·게이트웨이로 쓰면 수치가 없습니다._', '']
      : []),
    `**추가 사용량 차단 · 지금 ${blockLabel(g.hardStop())}**`,
    '',
    BLOCK_INTRO,
    '',
    ...BLOCK_OPTIONS.map(option => `- **${option.title}**: ${option.gain} ${option.risk}`),
    '- **바꾸기**: `/usage-guard block 99` 또는 `/usage-guard block 100`',
    '',
    `- **재시작 예약**: ${resumeLine}`,
    `- **설정**: 큰 작업 막기 ${g.blockHeavy ? '켬' : '끔'} · 자동 재시작 ${g.autoResume ? `켬 (초기화 ${g.resumeDelayMinutes}분 뒤)` : '끔'}`,
    '- **명령**: `/usage-guard off` 감시 끄기 · `/usage-guard on` 다시 켜기 · `/usage-guard cancel` 재시작 예약만 지우기 · `/usage-guard block 99|100` 차단 기준 고르기 · `/usage-guard update` 새 버전 받기',
  ].join('\n')
}

// ── /usage-guard update: 설치된 폴더(git clone)에서 새 버전을 받는다 ───────────────────

type GitResult = { exitCode: number; stdout: string; stderr: string }

// git이 로그인 창을 띄우고 멈추지 않게 GIT_TERMINAL_PROMPT=0 으로 돌린다.
async function git($: EngineInterface, root: string, args: string[], timeoutMs = 30_000): Promise<GitResult> {
  const result = await $.process.run(['git', '-C', root, ...args], {
    env: { GIT_TERMINAL_PROMPT: '0' },
    timeoutMs,
  })
  // 앞 공백은 남긴다: `git status --porcelain`의 첫 칸(' M')이 뜻을 가진다.
  const clean = (text: string): string => text.replace(/\r/g, '').trimEnd()

  return { exitCode: result.exitCode, stdout: clean(result.stdout), stderr: clean(result.stderr) }
}

async function versionAt($: EngineInterface, root: string, rev: string): Promise<string> {
  const shown = await git($, root, ['show', `${rev}:.claude-plugin/plugin.json`]).catch(() => undefined)
  if (shown === undefined || shown.exitCode !== 0) return '?'
  try {
    const version: unknown = JSON.parse(shown.stdout).version

    return typeof version === 'string' ? version : '?'
  } catch {
    return '?'
  }
}

const firstLines = (text: string, count = 3): string =>
  text
    .split('\n')
    .filter(line => line.trim() !== '')
    .slice(0, count)
    .join(' / ')

// 받은 뒤 다시 불러오기는 사람이 `/reload-plugins`로 한다. mod가 대신 실행하게 해 보았으나
// 데스크톱 앱은 플러그인이 부른 /reload-plugins를 "원격 연결에서는 쓸 수 없다"며 거절했다(0.5.0).

async function updateFromGit($: EngineInterface): Promise<string> {
  const root = $.plugin.root
  const failed = (why: string, ...more: string[]): string =>
    [`❗ **업데이트하지 못했습니다** — ${why}`, '', ...more].join('\n')

  const inside = await git($, root, ['rev-parse', '--is-inside-work-tree']).catch(() => undefined)
  if (inside === undefined) {
    return failed('git을 실행하지 못했습니다.', 'git이 설치되어 있고 PATH에 있는지 확인하세요.')
  }
  if (inside.exitCode !== 0 || inside.stdout !== 'true') {
    return failed(
      '이 폴더는 git으로 받은 것이 아닙니다.',
      `- 폴더: \`${root}\``,
      '- README의 "4. 업데이트와 제거"를 따라 한 번 git으로 받아 두면, 그다음부터 이 명령을 쓸 수 있습니다.',
    )
  }

  // 직접 고친 파일이 있으면 덮어쓰지 않도록 멈춘다. git이 모르는 새 파일은 막지 않는다.
  const status = await git($, root, ['status', '--porcelain', '--untracked-files=no'])
  if (status.exitCode !== 0) return failed('폴더 상태를 읽지 못했습니다.', firstLines(status.stderr))
  if (status.stdout !== '') {
    const files = status.stdout.split('\n').map(line => line.slice(3))
    const shown = files.slice(0, 5).map(file => `- \`${file}\``)
    if (files.length > 5) shown.push(`- 외 ${files.length - 5}개`)

    return failed(
      '이 폴더에 직접 고친 파일이 있습니다.',
      ...shown,
      '',
      `덮어쓰지 않으려고 멈췄습니다. \`${root}\`에서 고친 내용을 되돌리거나 커밋한 뒤 다시 실행하세요.`,
    )
  }

  const before = await git($, root, ['rev-parse', '--short', 'HEAD'])
  const oldVersion = await versionAt($, root, 'HEAD')
  const pulled = await git($, root, ['pull', '--ff-only'], 120_000).catch(() => undefined)
  if (pulled === undefined) return failed('받는 데 너무 오래 걸려 멈췄습니다.', '네트워크를 확인한 뒤 다시 실행하세요.')
  if (pulled.exitCode !== 0) return failed('GitHub에서 받지 못했습니다.', firstLines(pulled.stderr || pulled.stdout))

  const after = await git($, root, ['rev-parse', '--short', 'HEAD'])
  if (after.stdout === before.stdout) {
    return `✅ **이미 최신입니다** — ${oldVersion} · \`${after.stdout}\``
  }

  const newVersion = await versionAt($, root, 'HEAD')
  const log = await git($, root, ['log', '--format=%h %s', `${before.stdout}..${after.stdout}`])
  const commits = log.stdout.split('\n').filter(line => line !== '')
  const listed = commits.slice(0, 10).map(line => {
    const space = line.indexOf(' ')

    return `- \`${line.slice(0, space)}\` ${line.slice(space + 1)}`
  })
  if (commits.length > 10) listed.push(`- 외 ${commits.length - 10}개`)

  return [
    `⬆ **usage-guard 업데이트: ${oldVersion} → ${newVersion}**`,
    '',
    `받은 커밋 ${commits.length}개:`,
    ...listed,
    '',
    '👉 **`/reload-plugins`를 입력하면 새 버전이 적용됩니다.** 다시 불러오면 이 세션의 `/usage-guard off` 상태는 풀립니다.',
  ].join('\n')
}

// ── /usage-guard 출력을 앱이 그리는 색 막대로 ───────────────────
// 명령의 글(마크다운 표)은 그대로 저장되고, 화면에서는 표 대신 테마 색 막대를 그린다.
// 글이 이 형식이 아니면(예전 버전의 줄 등) 엔진이 글을 그대로 그린다.

type DrawnRow = {
  label: string
  level: Level | 'none'
  percent: number | undefined
  detail: string
}

const DRAWN_BAR_CELLS = 20

const ICON_LEVEL: Record<string, Level | 'none'> = { '🟢': 'ok', '🟡': 'warn', '🔴': 'stop', '⚪': 'none' }

// 테마 이름이라 사용자의 밝은·어두운 테마를 따라간다.
const LEVEL_COLOR: Record<Level, string> = { ok: 'success', warn: 'warning', stop: 'error' }

// 한글처럼 넓은 글자는 두 칸으로 센다.
const cellWidth = (text: string): number =>
  [...text].reduce((sum, ch) => sum + ((ch.codePointAt(0) ?? 0) >= 0x1100 ? 2 : 1), 0)

function parseView(
  text: string,
): { head: string; rows: DrawnRow[]; middle: string; hasBlock: boolean; tail: string } | undefined {
  const lines = text.split('\n')
  const first = lines.findIndex(line => line.startsWith('| 창 |'))
  if (first < 0) return undefined

  const rows: DrawnRow[] = []
  let end = first + 2
  for (; end < lines.length && lines[end].startsWith('|'); end += 1) {
    const cells = lines[end].split('|').slice(1, -1).map(cell => cell.trim())
    if (cells.length !== 4) return undefined
    const [name, usage, thresholds, reset] = cells
    const space = name.indexOf(' ')
    const level = space < 0 ? undefined : ICON_LEVEL[name.slice(0, space)]
    if (level === undefined) return undefined
    const match = /\*\*([\d.]+)%\*\*/.exec(usage)
    const warn = thresholds.split(' / ')[0]
    const [clock, until] = reset.split(' · ')
    const parts = [`경고 ${warn}`]
    if (reset !== '—') parts.push(until === undefined ? `${clock} 초기화` : `${clock} 초기화 (${until})`)
    rows.push({
      label: name.slice(space + 1),
      level,
      percent: match === null ? undefined : Number(match[1]),
      detail: parts.join(' · '),
    })
  }
  if (rows.length === 0) return undefined

  // 추가 사용량 차단 절은 글 대신 고를 수 있는 카드로 따로 그린다.
  const rest = lines.slice(end)
  const blockStart = rest.findIndex(line => line.startsWith('**추가 사용량 차단'))
  const blockEnd = rest.findIndex(line => line.startsWith('- **바꾸기**'))
  const hasBlock = blockStart >= 0 && blockEnd > blockStart

  return {
    head: lines.slice(0, first).join('\n').trim(),
    rows,
    middle: hasBlock ? rest.slice(0, blockStart).join('\n').trim() : '',
    hasBlock,
    tail: (hasBlock ? rest.slice(blockEnd + 1) : rest).join('\n').trim(),
  }
}

export const register: Register = (on, options) => {
  const fiveHour = num(options.fiveHourPercent, 90)
  const weekly = num(options.weeklyPercent, 98)
  let hardStop = num(options.hardStopPercent, 99)
  const blockHeavy = options.blockHeavyTools !== false
  const autoResume = options.autoResume !== false
  const resumeDelayMinutes = Math.max(0, num(options.resumeDelayMinutes, 3))
  const resumeDelayMs = resumeDelayMinutes * 60_000

  let mainTurnId: string | undefined
  let lastAgentCallAt: number | undefined
  let isPaused = false

  const warnAt = (kind: string): number | undefined => {
    if (kind === 'five_hour') return fiveHour
    if (kind.startsWith('seven_day')) return weekly

    return undefined
  }

  const levelOf = (limit: SessionRateLimit): Level => {
    const warn = warnAt(limit.kind)
    if (warn === undefined) return 'ok'
    if (hardStop > 0 && limit.percentUsed >= hardStop) return 'stop'
    if (limit.percentUsed >= warn) return 'warn'

    return 'ok'
  }

  const worst = (): Level => {
    if (isPaused) return 'ok'
    const levels = [...reached.values()]
    if (levels.includes('stop')) return 'stop'
    if (levels.includes('warn')) return 'warn'

    return 'ok'
  }

  const guard: Guard = {
    warnAt,
    levelOf,
    worst,
    isPaused: () => isPaused,
    hardStop: () => hardStop,
    setHardStop: (value: number) => {
      hardStop = value
      // 기준을 올려 막을 까닭이 없어진 창은 바로 풀어 준다. 내려서 새로 걸리는 창은 다음 측정이 알린다.
      for (const [kind, limit] of lastLimits) {
        const level = levelOf(limit)
        if (RANK[level] < RANK[reached.get(kind) ?? 'ok']) reached.set(kind, level)
      }
    },
    blockHeavy,
    autoResume,
    resumeDelayMinutes,
  }

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'usage-guard',
      description:
        '사용량 감시 상태 보기. "off"는 이 세션에서 감시와 재시작 예약을 멈추고, "on"은 다시 켜고, "cancel"은 재시작 예약만 지운다. "block 99"·"block 100"은 추가 사용량 차단 기준을 고르고, "update"는 설치된 폴더에서 git으로 새 버전을 받는다',
    })
    // 다시 불러왔거나 이어 연 세션에 예약이 남아 있으면 이어서 지켜본다.
    if ((await read($, resume)) !== null) {
      armChecker($)
      await refreshStatus($, guard).catch(() => undefined)
    }

    return next(e)
  })

  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) mainTurnId = e.turnId

    return next(e)
  })

  on('turn.complete', ($, e, next) => {
    // 서브에이전트의 턴이 끝난 것이면 메인 턴은 아직 진행 중이다.
    if (e.agentId === undefined) mainTurnId = undefined

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    const crossed: { limit: SessionRateLimit; level: Level }[] = []

    for (const limit of e.rateLimits) {
      if (warnAt(limit.kind) === undefined) continue
      const level = levelOf(limit)
      const before = reached.get(limit.kind) ?? 'ok'
      reached.set(limit.kind, level)
      lastLimits.set(limit.kind, limit)
      if (RANK[level] > RANK[before]) crossed.push({ limit, level })
    }

    if (isPaused || crossed.length === 0) {
      await refreshStatus($, guard).catch(() => undefined)

      return next(e)
    }

    // 작업 중에 멈춘 경우에만 초기화 뒤 재시작을 예약한다. 메인 턴이 진행 중이거나,
    // 메인은 쉬어도 백그라운드 에이전트·워크플로가 방금까지 돌고 있었으면 작업 중이다.
    // 여러 창이 걸렸으면 가장 늦게 초기화되는 창에 맞춘다.
    const now = await $.clock.now().catch(() => Date.now())
    const agentsBusy = lastAgentCallAt !== undefined && now - lastAgentCallAt < AGENT_ACTIVE_MS
    const isWorking = mainTurnId !== undefined || agentsBusy
    let resumeAt: number | undefined
    let resumeReason = ''
    if (autoResume && isWorking) {
      const pending = await read($, resume)
      resumeAt = pending?.at
      resumeReason = pending?.reason ?? ''
      for (const { limit } of crossed) {
        const ms = resetMs(limit)
        if (ms === undefined) continue
        const at = ms + resumeDelayMs
        if (resumeAt === undefined || at > resumeAt) {
          resumeAt = at
          resumeReason = `${label(limit.kind)}`
        }
      }
      if (resumeAt !== undefined) {
        await setResume($, { at: resumeAt, reason: resumeReason })
        armChecker($)
      }
    }
    const resumeNote =
      resumeAt === undefined
        ? ''
        : ` 사용량이 초기화되면 usage-guard가 ${clockText(resumeAt)}쯤 "재개 문서를 보고 이어가라"는 프롬프트를 자동으로 보낸다. 그러니 재개 문서에 다음 단계를 바로 실행할 수 있게 분명히 적어라.`

    for (const { limit, level } of crossed) {
      const name = label(limit.kind)
      const warn = warnAt(limit.kind)
      const head =
        level === 'stop'
          ? `${name} 사용량 ${limit.percentUsed}% — 추가 사용량 차단 기준 ${hardStop}% 도달${resetText(limit)}`
          : `${name} 사용량 ${limit.percentUsed}% — 기준 ${warn}% 도달${resetText(limit)}`

      // 사람에게 보이는 알림: 무엇이 막혔는지까지 한 줄로.
      const shownText =
        level === 'stop'
          ? `⛔ ${head} · 모든 도구를 막습니다 (/usage-guard off 로 풀기)`
          : `⚠ ${head}${blockHeavy ? ' · 에이전트·워크플로·새 세션을 막습니다' : ''}`

      $.ui.toast(shownText)
      void $.ui
        .notify(shownText, { title: level === 'stop' ? 'usage-guard · 추가 사용량 차단' : 'usage-guard · 사용량 경고' })
        .catch(() => undefined)

      const body =
        level === 'stop'
          ? `${head}. usage-guard가 진행 중인 턴을 끊었고, 이제 모든 도구 호출을 막는다. 사용자가 "/usage-guard off"로 풀기 전에는 작업을 이어가지 말고, 무엇을 했고 무엇이 남았는지 짧게 알린 뒤 멈춰라.${resumeNote}`
          : `${head}. 새 작업을 시작하지 말고, 사용자 CLAUDE.md의 "정리" 절차(커밋 또는 되돌리기, 재개 문서, 필요하면 메모리 갱신, 멈춘 이유와 재개 방법 안내)를 마친 뒤 멈춰라.${blockHeavy ? ' 에이전트·워크플로·새 세션은 이제 막혀 있다. 이미 돌고 있는 에이전트·워크플로도 도구가 막혀, 지금까지 한 것을 보고하고 곧 끝난다. 그 결과가 오면 받아서 재개 문서에 남겨라.' : ''} 사용자가 "더 작업하라"고 하면 그 요청에 한해 이어가도 된다. 이 알림이 왔으니 get_usage로 따로 확인할 필요는 없다.${resumeNote}`

      await $.session.append({
        message: { type: 'user', content: [{ type: 'text', text: `[usage-guard] ${body}` }] },
      })
    }

    if (crossed.some(c => c.level === 'stop') && mainTurnId !== undefined) {
      const turnId = mainTurnId
      mainTurnId = undefined
      await $.turn.abort({ turnId }).catch(() => undefined)
    }

    await refreshStatus($, guard).catch(() => undefined)

    return next(e)
  })

  // 워크플로 스크립트의 agent()는 도구 호출 없이 에이전트를 띄우므로 여기서 막는다.
  // 메인 세션이 쉬는 동안에도 남은 단계가 새 에이전트를 계속 띄우지 못하게 한다.
  on('agent.spawn', async ($, e, next) => {
    if (e.workflow === undefined) return next(e)
    lastAgentCallAt = await $.clock.now().catch(() => Date.now())
    const level = worst()
    if (level === 'stop' || (level === 'warn' && blockHeavy)) {
      return {
        deny: 'usage-guard: 사용량이 경고 기준을 넘어 워크플로가 새 에이전트를 띄우지 못하게 막았습니다. 사용자는 "/usage-guard off"로 풀 수 있습니다.',
      }
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    const isAgent = e.agentId !== undefined
    if (isAgent) lastAgentCallAt = await $.clock.now().catch(() => Date.now())

    const level = worst()
    // 결과를 돌려주는 도구는 막지 않는다. 막으면 에이전트가 한 일을 잃는다.
    if (isAgent && level !== 'ok' && HANDBACK_TOOLS.has(e.tool)) return next(e)
    if (level === 'stop') {
      return {
        deny: 'usage-guard: 사용량이 추가 사용량 차단 기준에 닿아 도구 호출을 막았습니다. 작업을 멈추고 사용자에게 알리세요. 사용자는 "/usage-guard off"로 풀 수 있습니다.',
      }
    }
    if (level === 'warn' && blockHeavy && HEAVY_TOOLS.has(e.tool)) {
      return {
        deny: 'usage-guard: 사용량이 경고 기준을 넘어 새 에이전트·워크플로·세션을 막았습니다. 정리하고 멈추세요. 사용자는 "/usage-guard off"로 풀 수 있습니다.',
      }
    }
    // 이미 돌고 있는 에이전트·워크플로가 경고 뒤에도 사용량을 계속 쓰지 않게 한다.
    if (level === 'warn' && blockHeavy && isAgent) {
      return {
        deny: 'usage-guard: 사용량이 경고 기준을 넘었습니다. 더 작업하지 말고, 지금까지 한 것과 남은 것을 결과로 보고한 뒤 끝내세요.',
      }
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'usage-guard' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()

    // update는 상태 표 대신 받은 결과만 보여 준다. 모델에게는 아무것도 전하지 않는다.
    if (arg === 'update') {
      const text = await updateFromGit($).catch(
        (error: unknown) =>
          `❗ **업데이트하지 못했습니다** — ${error instanceof Error ? error.message : String(error)}`,
      )

      return { text, isTextDisplayOnly: true }
    }

    let headline: string | undefined
    // off·on·cancel 뒤에 모델이 읽는 말. 화면 표가 바뀌어도 모델에게 가는 말은 예전 그대로 둔다.
    let modelNote: string | undefined

    if (arg === 'off') {
      isPaused = true
      stopChecker()
      const pending = await read($, resume)
      await setResume($, null)
      modelNote = 'usage-guard: 이 세션에서 감시와 재시작 예약을 멈췄습니다. 다시 켜려면 /usage-guard on'
      headline = `⏸ 이 세션에서 감시를 껐습니다.${pending === null ? '' : ` ${clockText(pending.at)} 재시작 예약도 지웠습니다.`} 다시 켜려면 \`/usage-guard on\``
    } else if (arg === 'on') {
      const wasPaused = isPaused
      isPaused = false
      modelNote = 'usage-guard: 감시를 다시 켰습니다.'
      headline = wasPaused ? '▶ 감시를 다시 켰습니다.' : '▶ 감시는 이미 켜져 있습니다.'
    } else if (arg === 'cancel') {
      stopChecker()
      const pending = await read($, resume)
      await setResume($, null)
      modelNote = 'usage-guard: 재시작 예약을 지웠습니다.'
      headline =
        pending === null ? '지울 재시작 예약이 없습니다.' : `🗑 ${clockText(pending.at)} 재시작 예약을 지웠습니다.`
    } else if (arg === 'block' || arg.startsWith('block ')) {
      const value = Number(arg.slice('block'.length).trim())
      if (value === 99 || value === 100) {
        const deny = await chooseBlock($, guard, value)
        if (deny === undefined) {
          modelNote = `usage-guard: 추가 사용량 차단 기준을 ${value}%로 바꿨습니다.`
          headline = `🛡 추가 사용량 차단을 ${blockLabel(value)}로 바꿨습니다.`
        } else {
          headline = `❗ 추가 사용량 차단을 바꾸지 못했습니다: ${deny}`
        }
      } else {
        headline = '❓ `/usage-guard block 99` 또는 `/usage-guard block 100`으로 쓰세요.'
      }
    } else if (arg !== '') {
      headline = `❓ \`${arg}\`는 모르는 인자입니다. \`off\` · \`on\` · \`cancel\` · \`block 99|100\` · \`update\` 중 하나를 쓰세요.`
    }

    if (headline !== undefined) await refreshStatus($, guard).catch(() => undefined)

    // 화면을 그리다 실패해도 off·on·cancel 결과는 알린다.
    const text = await statusView($, guard, headline).catch(
      () => headline ?? 'usage-guard: 상태를 읽지 못했습니다.',
    )

    return {
      text,
      ...(modelNote === undefined ? {} : { context: [modelNote] }),
      isTextDisplayOnly: true,
    }
  })

  on('ui.render', { component: 'CommandOutput', props: { command: 'usage-guard' } }, async ($, e, next) => {
    if (e.props.isErrored) return next(e)
    const view = parseView(e.props.text)
    if (view === undefined) return next(e)

    const { Box, Button, Markdown, Text } = $.ui.resolve(e)
    const labelWidth = Math.max(...view.rows.map(row => cellWidth(row.label)))

    const rows = view.rows.map(row => {
      const percent = row.percent
      const filled =
        percent === undefined
          ? 0
          : Math.min(DRAWN_BAR_CELLS, Math.max(0, Math.floor((percent / 100) * DRAWN_BAR_CELLS)))
      const color = row.level === 'none' ? 'subtle' : LEVEL_COLOR[row.level]

      return h(
        Box,
        { flexDirection: 'row', gap: 2 },
        h(Box, { width: labelWidth }, h(Text, null, row.label)),
        h(
          Text,
          { mono: true },
          h(Text, { color }, '━'.repeat(filled)),
          h(Text, { color: 'subtle' }, '━'.repeat(DRAWN_BAR_CELLS - filled)),
        ),
        h(
          Box,
          { width: 5 },
          percent === undefined
            ? h(Text, { dimColor: true }, '—')
            : h(
                Text,
                {
                  tabular: true,
                  bold: row.level === 'warn' || row.level === 'stop',
                  ...(row.level === 'warn' || row.level === 'stop' ? { color } : {}),
                },
                `${percent}%`,
              ),
        ),
        h(Text, { dimColor: true }, percent === undefined ? `수치 없음 · ${row.detail}` : row.detail),
      )
    })

    // 추가 사용량 차단 카드: 지금 값, 두 선택지의 차이와 위험, 고르는 버튼.
    const card: unknown[] = []
    if (view.hasBlock) {
      await read($, blockChoice) // 고르면 다시 그리도록 읽어 둔다.
      const chosen = guard.hardStop()
      const choices = BLOCK_OPTIONS.map(option => {
        const isChosen = option.value === chosen

        return h(
          Box,
          { flexDirection: 'row', gap: 2 },
          h(
            Box,
            { minWidth: 16 },
            h(Button, {
              key: `block-${option.value}`,
              label: isChosen ? `✓ ${option.title}` : option.title,
              variant: isChosen ? 'primary' : 'secondary',
              onPress: async () => {
                const deny = await chooseBlock($, guard, option.value)
                $.ui.toast(
                  deny === undefined
                    ? `usage-guard: 추가 사용량 차단을 ${option.value}%로 바꿨습니다`
                    : `usage-guard: 바꾸지 못했습니다 — ${deny}`,
                )
              },
            }),
          ),
          h(
            Box,
            { flexDirection: 'column', flexShrink: 1 },
            h(Text, null, option.gain),
            h(Text, option.isRisky ? { color: 'warning' } : { dimColor: true }, option.risk),
          ),
        )
      })
      const warns = [guard.warnAt('five_hour'), guard.warnAt('seven_day')]
      const isTooClose = chosen > 0 && warns.some(warn => warn !== undefined && warn >= chosen)
      card.push(
        h(
          Box,
          { flexDirection: 'column', borderStyle: 'round', borderDimColor: true, paddingX: 1, gap: 1 },
          h(
            Box,
            { flexDirection: 'row', gap: 1 },
            h(Text, { bold: true }, '추가 사용량 차단'),
            h(Text, { dimColor: true }, `· 지금 ${blockLabel(chosen)}`),
          ),
          h(Text, { dimColor: true }, BLOCK_INTRO),
          ...choices,
          ...(chosen === 99 || chosen === 100
            ? []
            : [
                h(
                  Text,
                  { dimColor: true },
                  chosen <= 0 ? '지금은 꺼져 있습니다. 위에서 고르면 켜집니다.' : `지금은 직접 정한 ${chosen}%입니다. 위에서 고르면 바뀝니다.`,
                ),
              ]),
          ...(isTooClose ? [h(Text, { color: 'warning' }, '경고 기준이 차단 기준보다 낮아야 정리할 여유가 생깁니다.')] : []),
        ),
      )
    }

    return h(
      Box,
      { flexDirection: 'column', gap: 1 },
      ...(view.head === '' ? [] : [h(Markdown, { text: view.head })]),
      h(Box, { flexDirection: 'column' }, ...rows),
      ...(view.middle === '' ? [] : [h(Markdown, { text: view.middle })]),
      ...card,
      ...(view.tail === '' ? [] : [h(Markdown, { text: view.tail })]),
    )
  })
}
