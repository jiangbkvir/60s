interface HotCacheStatement {
  bind(...values: unknown[]): HotCacheStatement
  first<T = unknown>(): Promise<T | null>
  run(): Promise<unknown>
}

interface HotCacheDatabase {
  prepare(query: string): HotCacheStatement
}

export interface RuntimeEnv {
  sixty_hot_cache?: HotCacheDatabase
}

let runtimeEnv: RuntimeEnv | undefined

export function setRuntimeEnv(env: unknown) {
  runtimeEnv = env && typeof env === 'object' ? (env as RuntimeEnv) : undefined
}

export function getRuntimeEnv() {
  return runtimeEnv
}
