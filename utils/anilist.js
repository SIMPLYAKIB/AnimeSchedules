import Bottleneck from 'bottleneck'
import { sleep } from './util.js'

const queryObjects = /* js */`
id,
idMal,
format,
episodes`

class AnilistClient {

    limiter = new Bottleneck({
        reservoir: 90,
        reservoirRefreshAmount: 90,
        reservoirRefreshInterval: 60 * 1_000,
        maxConcurrent: 10,
        minTime: 100
    })

    rateLimitPromise = null

    constructor() {
        console.log('Initializing Anilist Client')
        this.limiter.on('failed', async (error) => {
            console.log(`AniList Rate Limit: ${error.statusText || error.status}`)

            if (error.status === 500) return 1

            if (!error.statusText) {
                if (!this.rateLimitPromise) this.rateLimitPromise = sleep(61 * 1_000).then(() => {
                    this.rateLimitPromise = null
                })
                return 61 * 1_000
            }
            const time = (Number((error.headers.get('retry-after') || 60)) + 1) * 1_000
            if (!this.rateLimitPromise) this.rateLimitPromise = sleep(time).then(() => {
                this.rateLimitPromise = null
            })
            return time
        })
    }

    /**
     * Searches for media by AniList or MAL IDs.
     * @param {Object} variables - The search parameters.
     */
    async searchIDS(variables) {
        console.log(`Searching for IDs ${JSON.stringify(variables)}`)
        const query = /* js */`
            query($id: [Int], $idMal: [Int], $page: Int, $perPage: Int) {
              Page(page: $page, perPage: $perPage) {
                pageInfo {
                  hasNextPage
                },
                media(id_in: $id, idMal_in: $idMal, type: ANIME) {
                  ${queryObjects}
                }
              }
            }`
        return await this.alRequest(query, variables)
    }

    /**
     * Fetches all paged media matching the given AniList or MAL IDs.
     * @param {Object} variables - The search parameters.
     */
    async searchAllIDS(variables) {
        console.log(`Searching for (ALL) IDs ${JSON.stringify(variables)}`)
        let fetchedIDS = []
        let currentPage = 1

        while (true) {
            const res = await this.searchIDS({
                ...variables,
                page: currentPage,
                perPage: 50,
                ...(variables?.id && variables?.id?.length !== 0 ? { id: [...new Set(variables.id)] } : { idMal: [...new Set(variables.idMal)] })
            })
            if (res?.data?.Page.media) fetchedIDS = fetchedIDS.concat(res.data.Page.media)
            if (!res?.data?.Page.pageInfo.hasNextPage) break
            currentPage++
        }
        return {
            data: {
                Page: {
                    pageInfo: {
                        hasNextPage: false
                    },
                    media: fetchedIDS
                }
            }
        }
    }

    /**
     * @param {string} query
     * @param {Record<string, any>} variables
     */
    alRequest(query, variables) {
        const options = {
            method: 'POST',
            credentials: 'omit',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json'
            },
            body: JSON.stringify({
                query: query.replace(/\s/g, '').replaceAll('&nbsp;', ' '),
                variables: {
                    page: 1,
                    perPage: 50,
                    ...variables
                }
            })
        }
        return this.handleRequest(options)
    }

    handleRequest = this.limiter.wrap(async opts => {
        await this.rateLimitPromise
        let res = {}
        try {
            res = await fetch('https://graphql.anilist.co', opts)
        } catch (e) {
            if (!res || res.status !== 404) throw e
        }
        if (!res.ok && (res.status === 429 || res.status === 500)) {
            throw res
        }
        let json = null
        try {
            json = await res.json()
        } catch (error) {
            if (res.ok) console.log(`(AniList) Failed getting json from query: ${error.status || 429} - ${error?.message}`)
        }
        if (!res.ok && res.status !== 404) {
            if (json) {
                for (const error of json?.errors || []) {
                    console.log(`(AniList) Error occurred with json: ${error.status || 429} - ${error?.message}`)
                }
            } else {
                console.log(`(AniList) Unknown error occurred query: ${res.status || 429} - ${res?.message}`)
            }
        }
        return json
    })
}

export const anilistClient = new AnilistClient()
