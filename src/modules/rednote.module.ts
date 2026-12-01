import { Common } from '../common.ts'
import { fetchJson, resolveHotList } from '../hot-source.ts'

import type { HotItem, HotSource } from '../hot-source.ts'
import type { RouterMiddleware } from '@oak/oak'

const xhsApiUrl = 'https://edith.xiaohongshu.com/api/sns/v1/search/hot_list'

const xhsHeaders = {
  'User-Agent':
    'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.7(0x18000733) NetType/WIFI Language/zh_CN',
  referer: 'https://app.xhs.cn/',
  'xy-direction': '22',
  shield:
    'XYAAAAAQAAAAEAAABTAAAAUzUWEe4xG1IYD9/c+qCLOlKGmTtFa+lG434Oe+FTRagxxoaz6rUWSZ3+juJYz8RZqct+oNMyZQxLEBaBEL+H3i0RhOBVGrauzVSARchIWFYwbwkV',
  'xy-platform-info':
    'platform=iOS&version=8.7&build=8070515&deviceId=C323D3A5-6A27-4CE6-AA0E-51C9D4C26A24&bundle=com.xingin.discover',
  'xy-common-params':
    'app_id=ECFAAF02&build=8070515&channel=AppStore&deviceId=C323D3A5-6A27-4CE6-AA0E-51C9D4C26A24&device_fingerprint=20230920120211bd7b71a80778509cf4211099ea911000010d2f20f6050264&device_fingerprint1=20230920120211bd7b71a80778509cf4211099ea911000010d2f20f6050264&device_model=phone&fid=1695182528-0-0-63b29d709954a1bb8c8733eb2fb58f29&gid=7dc4f3d168c355f1a886c54a898c6ef21fe7b9a847359afc77fc24ad&identifier_flag=0&lang=zh-Hans&launch_id=716882697&platform=iOS&project_id=ECFAAF&sid=session.1695189743787849952190&t=1695190591&teenager=0&tz=Asia/Shanghai&uis=light&version=8.7',
}

class ServiceRednote {
  handle(): RouterMiddleware<'/rednote'> {
    return async (ctx) => {
      const { items: hotList, source, cached } = await resolveHotList('rednote', this.#sources())

      if (!hotList.length) {
        ctx.response.status = 503
        ctx.response.body = Common.buildJson(null, 503, '小红书热点暂时不可用，请稍后重试')
        return
      }

      ctx.response.headers.set('x-hot-source', source)
      ctx.response.headers.set('x-hot-cached', cached ? '1' : '0')

      switch (ctx.state.encoding) {
        case 'text': {
          ctx.response.body = `小红书实时热点\n\n${hotList
            .slice(0, 20)
            .map((e) => `${e.rank}. ${e.title} (${e.score})`)
            .join('\n')}`
          break
        }

        case 'markdown': {
          ctx.response.body = `# 小红书实时热点\n\n${hotList
            .slice(0, 20)
            .map((e) => `${e.rank}. [${e.title}](${e.link}) \`${e.score}\``)
            .join('\n')}`
          break
        }

        case 'json':
        default:
          ctx.response.body = Common.buildJson(hotList)
          break
      }
    }
  }

  #sources(): HotSource<RednoteItem>[] {
    return [
      { name: 'uapis', fetch: () => this.#fromUapis() },
      { name: 'solarhell', fetch: () => this.#fromSolarhell() },
      { name: 'xiaohongshu-app', fetch: () => this.#fromOfficial() },
    ]
  }

  async #fromOfficial(): Promise<RednoteItem[]> {
    const apiData = await fetchJson<RednoteRawResponse>(xhsApiUrl, { headers: xhsHeaders })
    const items = apiData?.data?.items

    if (!Array.isArray(items) || !items.length) throw new Error('empty hot list')

    return items.map((item, idx) => ({
      rank: idx + 1,
      title: item.title,
      score: item.score,
      word_type: item.word_type,
      work_type_icon: item.icon || '',
      link: `https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(item.title)}&type=51`,
    }))
  }

  async #fromUapis(): Promise<RednoteItem[]> {
    const api = 'https://uapis.cn/api/v1/misc/hotboard?type=xiaohongshu'
    const payload = await fetchJson<UapisResponse>(api, { headers: { Accept: 'application/json' } })
    if (!Array.isArray(payload.list)) throw new Error('invalid payload')

    return payload.list.map((item, idx) => ({
      rank: idx + 1,
      title: item.title,
      score: item.hot_value || '',
      hot_value: item.hot_value,
      word_type: '',
      work_type_icon: item.cover || '',
      link: item.url || this.#searchLink(item.title),
    }))
  }

  async #fromSolarhell(): Promise<RednoteItem[]> {
    const api = 'https://solarhell.github.io/hot-search-crawler/latest.json'
    const payload = await fetchJson<SolarhellResponse>(api, { headers: { Accept: 'application/json' } })
    const board = payload.boards?.find((item) => item.platform === 'xiaohongshu')

    if (!board?.ok || !Array.isArray(board.items) || !board.items.length) throw new Error('empty hot list')

    return board.items.map((item, idx) => {
      const score = formatHot(item.hot)
      return {
        rank: item.rank || idx + 1,
        title: item.title,
        score,
        hot_value: score,
        word_type: item.tag || '',
        work_type_icon: '',
        link: item.url || this.#searchLink(item.title),
      }
    })
  }

  #searchLink(keyword: string) {
    return `https://www.xiaohongshu.com/search_result?keyword=${encodeURIComponent(keyword)}&type=51`
  }
}

function formatHot(value?: number | string) {
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num) || num <= 0) return ''
  if (num >= 10000) return `${(num / 10000).toFixed(1).replace(/\.0$/, '')}万`
  return String(num)
}

export const serviceRednote = new ServiceRednote()

interface RednoteItem extends HotItem {
  title: string
  word_type: string
  score: string
  rank: number
  link: string
  hot_value?: string
  work_type_icon?: string
}

interface RednoteRawResponse {
  success: boolean
  msg: string
  data: {
    items: {
      word_type: string
      score: string
      rank_change: number
      title_img: string
      title: string
      id: string
      icon?: string
      type: string
    }[]
  }
  code: number
}

interface UapisResponse {
  list?: {
    title: string
    url?: string
    cover?: string
    hot_value?: string
  }[]
}

interface SolarhellResponse {
  boards?: {
    platform: string
    ok: boolean
    items?: {
      rank?: number
      title: string
      url?: string
      hot?: number | string
      tag?: string
    }[]
  }[]
}
