/** 사용량 창이 초기화된 뒤 작업을 다시 시작하라고 알릴 예약. */
export type Resume = {
  /** 알릴 시각(밀리초, epoch). */
  at: number
  /** 어느 창 때문에 멈췄는지, 사람이 읽을 말. */
  reason: string
}

declare module 'claude-code' {
  interface PluginState {
    'usage-guard': {
      resume: Resume | null
      /** 이 세션에서 고른 추가 사용량 차단 기준(%). 고르기 전에는 null. */
      blockChoice: number | null
    }
  }
}
