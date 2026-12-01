import { app } from './src/app.ts'
import { setRuntimeEnv } from './src/runtime.ts'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

interface CacheRule {
  name: string
  ttl: number
  stale: number
  patterns: RegExp[]
}

/**
 * 按数据变化频率分层缓存：
 * - 实时榜单 10 分钟
 * - 每天更新/变化较慢 1 小时
 * - 周更/低频内容 6 小时
 * - 历史/静态内容 1 天
 *
 * 随机、带用户输入且结果不稳定的接口不进入缓存。
 */
const CACHE_RULES: CacheRule[] = [
  {
    name: 'realtime',
    ttl: 10 * MINUTE,
    stale: 2 * HOUR,
    patterns: [
      /^\/v2\/(weibo|zhihu|douyin|bili|toutiao|rednote)\/?$/,
      /^\/v2\/baidu\/(hot|teleplay|tieba)\/?$/,
      /^\/v2\/it-news(\/rank)?\/?$/,
      /^\/v2\/ai-news\/?$/,
      /^\/v2\/hacker-news\/(new|top|best)\/?$/,
      /^\/v2\/maoyan\/(all|realtime)\/[a-z]+\/?$/,
      /^\/v2\/weather\/(realtime|forecast)\/?$/,
      /^\/v2\/(exchange-rate|gold-price)\/?$/,
      /^\/v2\/olympics\/?$/,
      /^\/v2\/lunar\/?$/,
    ],
  },
  {
    name: 'hourly',
    ttl: 1 * HOUR,
    stale: 6 * HOUR,
    patterns: [/^\/v2\/60s(\/rss)?\/?$/, /^\/v2\/ncm-rank(\/.+)?\/?$/],
  },
  {
    name: 'six-hour',
    ttl: 6 * HOUR,
    stale: 1 * DAY,
    patterns: [
      /^\/v2\/epic\/?$/,
      /^\/v2\/douban\/weekly\/[a-z_]+\/?$/,
      /^\/v2\/bing\/?$/,
    ],
  },
  {
    name: 'daily',
    ttl: 1 * DAY,
    stale: 3 * DAY,
    patterns: [
      /^\/v2\/today-in-history\/?$/,
      /^\/v2\/awesome-js\/?$/,
      /^\/v2\/olympics\/events\/?$/,
      /^\/v2\/fuel-price\/?$/,
    ],
  },
]

interface CachePayload {
  body: ArrayBuffer
  status: number
  headers: Headers
}

interface ExecutionCtx {
  waitUntil(promise: Promise<unknown>): void
}

const pending = new Map<string, Promise<CachePayload>>()

function getCacheRule(request: Request, url: URL): CacheRule | null {
  if (request.method !== 'GET' || url.pathname.startsWith('/__')) return null
  return CACHE_RULES.find((rule) => rule.patterns.some((pattern) => pattern.test(url.pathname))) || null
}

function buildResponse(payload: CachePayload, cacheState: string, rule: CacheRule) {
  const headers = new Headers(payload.headers)
  // 交给 Worker 内部缓存管理，避免 Cloudflare 用 zone 的 Browser Cache TTL 覆盖
  headers.set('cache-control', 'no-store')
  headers.set('x-60s-cache', cacheState)
  headers.set('x-60s-cache-tier', rule.name)
  headers.set('x-60s-cache-ttl', String(rule.ttl / 1000))
  return new Response(payload.body.slice(0), { status: payload.status, headers })
}

async function render(
  request: Request,
  env: unknown,
  ctx: ExecutionCtx,
  rule: CacheRule,
): Promise<CachePayload> {
  const response = await app.fetch(request, env as never, ctx as never)
  const body = await response.arrayBuffer()
  const headers = new Headers(response.headers)

  // 缓存对象保留到 stale 时间，TTL 由代码手动判断，便于实现 stale-while-revalidate
  headers.set('cache-control', `public, max-age=${rule.stale / 1000}`)
  headers.set('x-60s-cached-at', String(Date.now()))
  headers.set('x-60s-cache-tier', rule.name)
  headers.set('x-60s-cache-ttl', String(rule.ttl / 1000))

  return { body, status: response.status, headers }
}

function fill(
  key: Request,
  request: Request,
  env: unknown,
  ctx: ExecutionCtx,
  rule: CacheRule,
): Promise<CachePayload> {
  const running = pending.get(key.url)
  if (running) return running

  const task = (async () => {
    const payload = await render(request, env, ctx, rule)

    if (payload.status === 200) {
      const headers = new Headers(payload.headers)
      const toCache = new Response(payload.body.slice(0), { status: 200, headers })
      ctx.waitUntil(caches.default.put(key, toCache).catch(() => {}))
    }

    return payload
  })()

  pending.set(key.url, task)
  task.then(
    () => pending.delete(key.url),
    () => pending.delete(key.url),
  )

  return task
}

async function handle(request: Request, env: unknown, ctx: ExecutionCtx): Promise<Response> {
  setRuntimeEnv(env)

  const url = new URL(request.url)
  const rule = getCacheRule(request, url)

  if (typeof caches === 'undefined' || !rule) {
    return app.fetch(request, env as never, ctx as never)
  }

  const cache = caches.default
  const key = new Request(url.toString(), { method: 'GET' })

  try {
    const cached = await cache.match(key)

    if (cached) {
      const cachedAt = Number(cached.headers.get('x-60s-cached-at') || 0)
      const age = Date.now() - cachedAt
      const payload: CachePayload = {
        body: await cached.arrayBuffer(),
        status: cached.status,
        headers: new Headers(cached.headers),
      }

      if (age < rule.ttl) {
        return buildResponse(payload, 'HIT', rule)
      }

      if (age < rule.stale) {
        ctx.waitUntil(fill(key, request, env, ctx, rule).catch(() => {}))
        return buildResponse(payload, 'STALE', rule)
      }
    }

    return buildResponse(await fill(key, request, env, ctx, rule), 'MISS', rule)
  } catch {
    return app.fetch(request, env as never, ctx as never)
  }
}

export default { fetch: handle }
