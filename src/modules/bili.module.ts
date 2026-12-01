import { Common } from '../common.ts'
import { fetchJson, resolveHotList } from '../hot-source.ts'

import type { HotItem, HotSource } from '../hot-source.ts'
import type { RouterMiddleware } from '@oak/oak'

const biliHeaders = {
  'User-Agent': Common.chromeUA,
  Referer: 'https://www.bilibili.com/',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9',
}

class ServiceBili {
  handle(): RouterMiddleware<'/bili'> {
    return async (ctx) => {
      const { items: data, source, cached } = await resolveHotList('bili', this.#sources())

      if (!data.length) {
        ctx.response.status = 503
        ctx.response.body = Common.buildJson(null, 503, 'B站热搜暂时不可用，请稍后重试')
        return
      }

      ctx.response.headers.set('x-hot-source', source)
      ctx.response.headers.set('x-hot-cached', cached ? '1' : '0')

      switch (ctx.state.encoding) {
        case 'text':
          ctx.response.body = `B站实时热搜\n\n${data
            .map((e, i) => `${i + 1}. ${e.title}`)
            .slice(0, 20)
            .join('\n')}`
          break

        case 'markdown':
          ctx.response.body = `# B站实时热搜\n\n${data
            .slice(0, 20)
            .map((e, i) => `${i + 1}. [${e.title}](${e.link})`)
            .join('\n')}`
          break

        case 'json':
        default:
          ctx.response.body = Common.buildJson(data)
          break
      }
    }
  }

  #sources(): HotSource<HotItem>[] {
    return [
      { name: 'bilibili-wbi', fetch: () => this.#fromWbi() },
      { name: 'bilibili-app', fetch: () => this.#fromApp() },
      { name: 'bilibili-hotword', fetch: () => this.#fromHotword() },
      { name: '60s-mizhou', fetch: () => this.#fromSixtyMirror('https://60s.mizhoubaobei.top/v2/bili') },
      { name: '60s-cczo', fetch: () => this.#fromSixtyMirror('https://api.cczo.cc/60s/v2/bili') },
      { name: 'uapis', fetch: () => this.#fromUapis() },
    ]
  }

  async #fromWbi(): Promise<HotItem[]> {
    const api = 'https://api.bilibili.com/x/web-interface/wbi/search/square?limit=50'
    const payload = await fetchJson<BiliSquareResponse>(api, { headers: biliHeaders })

    if (payload.code !== 0) throw new Error(payload.message || `code ${payload.code}`)

    return (payload.data?.trending?.list ?? []).map((item) => ({
      title: item.keyword || item.show_name || '',
      link: this.#searchLink(item.keyword || item.show_name || ''),
    }))
  }

  async #fromApp(): Promise<HotItem[]> {
    const api = 'https://app.bilibili.com/x/v2/search/trending/ranking?limit=50'
    const payload = await fetchJson<BiliAppResponse>(api, { headers: biliHeaders })

    if (payload.code !== 0) throw new Error(payload.message || `code ${payload.code}`)

    return (payload.data?.list ?? [])
      .filter((item) => String(item.is_commercial ?? '0') === '0')
      .map((item) => ({
        title: item.keyword || item.show_name || '',
        link: this.#searchLink(item.keyword || item.show_name || ''),
      }))
  }

  async #fromHotword(): Promise<HotItem[]> {
    const api = 'https://s.search.bilibili.com/main/hotword'
    const payload = await fetchJson<BiliHotwordResponse>(api, { headers: biliHeaders })

    if (payload.code !== 0) throw new Error(payload.message || `code ${payload.code}`)

    return (payload.list ?? []).map((item) => ({
      title: item.keyword || item.show_name || '',
      link: this.#searchLink(item.keyword || item.show_name || ''),
    }))
  }

  async #fromSixtyMirror(api: string): Promise<HotItem[]> {
    const payload = await fetchJson<SixtyMirrorResponse>(api, { headers: { Accept: 'application/json' } })
    if (payload.code !== 200 || !Array.isArray(payload.data)) throw new Error(payload.message || 'invalid payload')

    return payload.data.map((item) => ({
      title: item.title,
      link: item.link,
      hot_value: item.hot_value,
    }))
  }

  async #fromUapis(): Promise<HotItem[]> {
    const api = 'https://uapis.cn/api/v1/misc/hotboard?type=bilibili'
    const payload = await fetchJson<UapisResponse>(api, { headers: { Accept: 'application/json' } })
    if (!Array.isArray(payload.list)) throw new Error('invalid payload')

    return payload.list.map((item) => ({
      title: item.title,
      link: item.url,
      hot_value: item.hot_value,
    }))
  }

  #searchLink(keyword: string) {
    return `https://search.bilibili.com/all?keyword=${encodeURIComponent(keyword)}`
  }
}

export const serviceBili = new ServiceBili()

interface BiliSquareResponse {
  code: number
  message?: string
  data?: {
    trending?: {
      list?: BiliKeywordItem[]
    }
  }
}

interface BiliAppResponse {
  code: number
  message?: string
  data?: {
    list?: BiliKeywordItem[]
  }
}

interface BiliHotwordResponse {
  code: number
  message?: string
  list?: BiliKeywordItem[]
}

interface BiliKeywordItem {
  keyword?: string
  show_name?: string
  is_commercial?: string | number
}

interface SixtyMirrorResponse {
  code: number
  message?: string
  data?: {
    title: string
    link: string
    hot_value?: string
  }[]
}

interface UapisResponse {
  list?: {
    title: string
    url: string
    hot_value?: string
  }[]
}
