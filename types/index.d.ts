export type DoneItem = { text: string; isDone: boolean }
export type Brief = { goal: string; bar: string; done: DoneItem[] }
export type Signals = { todo: number; debug: number; emptyCatch: number }
export type TaskStatus = 'pending' | 'in_progress' | 'completed'
export type Task = { id?: string; text: string; status: TaskStatus }
export type TestState = 'none' | 'pass' | 'fail' | 'stale'
export type RouterMode = 'off' | 'suggest' | 'auto'
export type AgentRun = 'running' | 'completed' | 'failed' | 'stopped'
export type AgentCard = { id: string; title: string; type: string; model: string; status: AgentRun; startedAt: number; endedAt?: number; tokens: number; steps: string[]; stepCount: number; color: number; prompt?: string }
export type LiveEntry = {
  id: string
  title: string
  state: 'writing' | 'running' | 'done' | 'failed'
  code: string
  format: 'source' | 'diff'
  hidden: number
  path?: string
  language?: string
  startLine?: number
  output?: string
  agentId?: string
}
export type RoutePick = { name: string; model: string; effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max' }

declare module 'claude-code' {
  interface PluginState {
    stpx: {
      brief: Brief | null
      tasks: Task[]
      tests: TestState
      signals: Signals
      isAutopilot: boolean
      isOwnership: boolean
      isDetailed: boolean
      isBarHidden: boolean
      router: RouterMode
      pick: RoutePick | null
      agents: AgentCard[]
      created: string[]
      openAgent: string | null
      menuAgent: string | null
      answeredBy: string
      speed: number
      writing: LiveEntry[]
      activity: LiveEntry[]
      paneView: 'live' | 'agents'
      isPaneOffered: boolean
    }
  }
}
