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

// 재시작 예약. 대화와 함께 남아서 mod를 다시 불러오거나 세션을 이어 열어도 유지된다.
const resume = atom({ plugin: 'usage-guard', key: 'resume' } as const, null as Resume | null)

const CHECK_EVERY_MS = 60_000

type Level = 'ok' | 'warn' | 'stop'

const RANK: Record<Level, number> = { ok: 0, warn: 1, stop: 2 }

const LABEL: Record<string, string> = {
  five_hour: '5시간',
  seven_day: '주간',
}

const num = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback

const label = (kind: string): string => LABEL[kind] ?? kind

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

// 창(kind)마다 이미 알린 단계. 창이 초기화되어 비율이 내려가면 다시 'ok'.
// 모듈 변수라 mod를 다시 불러오면 비워진다(다음 측정 때 다시 채워진다).
const reached = new Map<string, Level>()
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
    $.ui.status(undefined)
    $.ui.toast('usage-guard: 사용량이 초기화되어 작업을 다시 시작합니다')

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

export const register: Register = (on, options) => {
  const fiveHour = num(options.fiveHourPercent, 90)
  const weekly = num(options.weeklyPercent, 95)
  const hardStop = num(options.hardStopPercent, 98)
  const blockHeavy = options.blockHeavyTools !== false
  const autoResume = options.autoResume !== false
  const resumeDelayMs = Math.max(0, num(options.resumeDelayMinutes, 3)) * 60_000

  let mainTurnId: string | undefined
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

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'usage-guard',
      description:
        '사용량 감시 상태 보기. "off"는 이 세션에서 감시와 재시작 예약을 멈추고, "on"은 다시 켜고, "cancel"은 재시작 예약만 지운다',
    })
    // 다시 불러왔거나 이어 연 세션에 예약이 남아 있으면 이어서 지켜본다.
    if ((await read($, resume)) !== null) armChecker($)

    return next(e)
  })

  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) mainTurnId = e.turnId

    return next(e)
  })

  on('turn.complete', ($, e, next) => {
    mainTurnId = undefined

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    const crossed: { limit: SessionRateLimit; level: Level }[] = []
    const shown: string[] = []

    for (const limit of e.rateLimits) {
      if (warnAt(limit.kind) === undefined) continue
      const level = levelOf(limit)
      const before = reached.get(limit.kind) ?? 'ok'
      reached.set(limit.kind, level)
      if (level !== 'ok') shown.push(`${label(limit.kind)} ${limit.percentUsed}%`)
      if (RANK[level] > RANK[before]) crossed.push({ limit, level })
    }

    $.ui.status(shown.length > 0 ? `⚠ 사용량 ${shown.join(' · ')}` : undefined)

    if (isPaused || crossed.length === 0) return next(e)

    // 작업 중(메인 턴 진행 중)에 멈춘 경우에만 초기화 뒤 재시작을 예약한다.
    // 여러 창이 걸렸으면 가장 늦게 초기화되는 창에 맞춘다.
    let resumeAt: number | undefined
    let resumeReason = ''
    if (autoResume && mainTurnId !== undefined) {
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
          ? `${name} 사용량 ${limit.percentUsed}% — 강제 중지 기준 ${hardStop}% 도달${resetText(limit)}`
          : `${name} 사용량 ${limit.percentUsed}% — 기준 ${warn}% 도달${resetText(limit)}`

      $.ui.toast(head)
      void $.ui.notify(head, { title: '사용량 경고' }).catch(() => undefined)

      const body =
        level === 'stop'
          ? `${head}. usage-guard가 진행 중인 턴을 끊었고, 이제 모든 도구 호출을 막는다. 사용자가 "/usage-guard off"로 풀기 전에는 작업을 이어가지 말고, 무엇을 했고 무엇이 남았는지 짧게 알린 뒤 멈춰라.${resumeNote}`
          : `${head}. 새 작업을 시작하지 말고, 사용자 CLAUDE.md의 "정리" 절차(커밋 또는 되돌리기, 재개 문서, 필요하면 메모리 갱신, 멈춘 이유와 재개 방법 안내)를 마친 뒤 멈춰라.${blockHeavy ? ' 에이전트·워크플로·새 세션은 이제 막혀 있다.' : ''} 사용자가 "더 작업하라"고 하면 그 요청에 한해 이어가도 된다. 이 알림이 왔으니 get_usage로 따로 확인할 필요는 없다.${resumeNote}`

      await $.session.append({
        message: { type: 'user', content: [{ type: 'text', text: `[usage-guard] ${body}` }] },
      })
    }

    if (crossed.some(c => c.level === 'stop') && mainTurnId !== undefined) {
      const turnId = mainTurnId
      mainTurnId = undefined
      await $.turn.abort({ turnId }).catch(() => undefined)
    }

    return next(e)
  })

  on('tool.call', ($, e, next) => {
    const level = worst()
    if (level === 'stop') {
      return {
        deny: 'usage-guard: 사용량이 강제 중지 기준에 닿아 도구 호출을 막았습니다. 작업을 멈추고 사용자에게 알리세요. 사용자는 "/usage-guard off"로 풀 수 있습니다.',
      }
    }
    if (level === 'warn' && blockHeavy && HEAVY_TOOLS.has(e.tool)) {
      return {
        deny: 'usage-guard: 사용량이 경고 기준을 넘어 새 에이전트·워크플로·세션을 막았습니다. 정리하고 멈추세요. 사용자는 "/usage-guard off"로 풀 수 있습니다.',
      }
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'usage-guard' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg === 'off') {
      isPaused = true
      stopChecker()
      await setResume($, null)

      return { text: 'usage-guard: 이 세션에서 감시와 재시작 예약을 멈췄습니다. 다시 켜려면 /usage-guard on' }
    }
    if (arg === 'on') {
      isPaused = false

      return { text: 'usage-guard: 감시를 다시 켰습니다.' }
    }
    if (arg === 'cancel') {
      stopChecker()
      await setResume($, null)

      return { text: 'usage-guard: 재시작 예약을 지웠습니다.' }
    }
    const parts = [...reached.entries()].map(([kind, level]) => `${label(kind)}: ${level}`)
    const pending = await read($, resume)

    return {
      text: [
        `usage-guard ${isPaused ? '(멈춤)' : '(켜짐)'} — 경고 5시간 ${fiveHour}% · 주간 ${weekly}% · 강제 중지 ${hardStop > 0 ? `${hardStop}%` : '끔'} · 큰 작업 막기 ${blockHeavy ? '켬' : '끔'} · 자동 재시작 ${autoResume ? '켬' : '끔'}`,
        parts.length > 0 ? `현재: ${parts.join(', ')}` : '아직 사용량 수치를 받지 못했습니다.',
        pending === null ? '재시작 예약: 없음' : `재시작 예약: ${clockText(pending.at)} (${pending.reason} 초기화 뒤)`,
      ].join('\n'),
      isTextDisplayOnly: true,
    }
  })
}
