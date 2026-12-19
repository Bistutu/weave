function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function workspaceRevisionsURL(sinceRevision?: number): string {
  const base = '/api/agent/v1/revisions?changes=1&ids=1'
  return isRevision(sinceRevision) ? `${base}&sinceRevision=${sinceRevision}` : base
}

export interface EventStreamLike {
  onmessage: ((event: { data: string }) => void) | null
  onerror: ((event: unknown) => void) | null
  onopen: ((event: unknown) => void) | null
  close(): void
}

export interface WorkspaceEventStreamOptions {
  resolveURL: (path: string) => string
  getRevision: () => number | undefined
  onNotice: (data: unknown) => void
  onFallback: () => void
  createSource?: (url: string) => EventStreamLike
  delays?: readonly number[]
}

export function connectWorkspaceEvents(options: WorkspaceEventStreamOptions) {
  const createSource = options.createSource ?? ((url: string) => new EventSource(url) as unknown as EventStreamLike)
  const delays = options.delays ?? [600, 1500, 3000]
  let source: EventStreamLike | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let closed = false
  let attempt = 0

  function open() {
    if (closed) return
    const url = options.resolveURL(workspaceRevisionsURL(options.getRevision()))
    const current = source = createSource(url)
    current.onopen = () => {
      if (source === current) attempt = 0
    }
    current.onmessage = ({ data }: { data: string }) => {
      if (source !== current || closed) return
      try { options.onNotice(JSON.parse(data)) }
      catch { options.onFallback() }
    }
    current.onerror = () => {
      if (source !== current || closed) return
      current.close()
      source = undefined
      const delay = delays[Math.min(attempt++, delays.length - 1)]
      timer = setTimeout(open, delay)
    }
  }

  open()
  return {
    close() {
      closed = true
      clearTimeout(timer)
      source?.close()
      source = undefined
    },
  }
}
