/** 사용량 창이 초기화된 뒤 작업을 다시 시작하라고 알릴 예약. */
export type Resume = {
  /** 알릴 시각(밀리초, epoch). */
  at: number
  /** 어느 창 때문에 멈췄는지, 사람이 읽을 말. */
  reason: string
}

declare module 'claude-code' {
  interface PluginState {
    'usage-guard': { resume: Resume | null }
  }
}
