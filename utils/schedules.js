// noinspection JSUnresolvedReference,NpmUsedModulesInstalled

import Bottleneck from 'bottleneck'
import fs from 'fs'
import path from 'path'

export const DATA_DIR = './data'
export const ALL_SCHEDULE_PATH = path.join(DATA_DIR, 'all.json')
export const SCHEDULE_TYPES = ['sub', 'dub']

const MAPPINGS_URL = 'https://raw.githubusercontent.com/SIMPLYAKIB/AnimeMappings/main/data/mappings.json'
const ANILIST_GQL_URL = 'https://graphql.anilist.co'
const ANIMESCHEDULE_API_URL = 'https://animeschedule.net/api/v3'
const USER_AGENT = 'AnimeSchedulesBot/1.0 (https://github.com/SIMPLYAKIB/AnimeSchedules)'

// Temporary: frozen API weeks still contain these incorrect dub episodes.
const currentWeekOnlyDubEpisodes = [
    { route: 'beyblade-x', id: 165159, episode: 101 },
    { route: 'yu-gi-oh-go-rush', id: 142842, episode: 68 }
]

const typeLabels = {
    sub: 'Sub',
    dub: 'Dub'
}

const aniListQueryFields = /* js */`
id,
idMal,
format,
episodes`

// ============================
// General Date / JSON Helpers
// ============================

export function getSchedulePath(type) {
    return path.join(DATA_DIR, `${type}.json`)
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms))
}

function past(episodeDate, weeks = 0, skip) {
    if (episodeDate < new Date() || skip) {
        return new Date(episodeDate.getTime() + ((7 * 24 * 60 * 60 * 1_000) * weeks)).toISOString().slice(0, -5) + 'Z'
    }
    return episodeDate.toISOString().slice(0, -5) + 'Z'
}

function toSeconds(value) {
    if (value === null || value === undefined) return null
    const milliseconds = new Date(value).getTime()
    return Number.isFinite(milliseconds) ? Math.floor(milliseconds / 1_000) : null
}

function weeksDifference(date1, date2) {
    return Math.round((new Date(date2) - new Date(date1)) / (1_000 * 60 * 60 * 24 * 7))
}

function daysAgo(date1, date2 = new Date()) {
    return Math.floor((date2 - date1) / (1_000 * 60 * 60 * 24))
}

function fixTime(delayedDate, episodeDate, modify) {
    const delayed = new Date(delayedDate)
    const episodeAt = new Date(episodeDate)
    if (modify) delayed.setDate(delayed.getDate() + (episodeAt.getDay() - delayed.getDay()))
    delayed.setUTCHours(episodeAt.getUTCHours())
    delayed.setUTCMinutes(episodeAt.getUTCMinutes())
    delayed.setUTCSeconds(episodeAt.getUTCSeconds())
    return past(delayed, 0, false)
}

function mediaTypeMap(mediaType) {
    if (!mediaType) return null
    switch (mediaType.toUpperCase()?.replace('-', '_')?.replace('_CHINESE', '')) {
        case 'TV': return 'TV'
        case 'TV_SHORT': return 'TV_SHORT'
        case 'MOVIE': return 'MOVIE'
        case 'SPECIAL': return 'SPECIAL'
        case 'OVA': return 'OVA'
        case 'ONA': return 'ONA'
        case 'MUSIC': return 'MUSIC'
        default: return null
    }
}

function getCurrentYearAndWeek() {
    const now = new Date()
    const target = new Date(now.valueOf())
    const dayNumber = (now.getDay() + 6) % 7
    target.setDate(target.getDate() - dayNumber + 3)
    const year = target.getFullYear()

    const firstThursday = new Date(year, 0, 4)
    const week = Math.ceil((target - (firstThursday.getTime() - ((firstThursday.getDay() + 6) % 7) * 24 * 60 * 60 * 1_000)) / (7 * 24 * 60 * 60 * 1_000))
    return { year, week }
}

function getWeeksInYear(year) {
    return ((new Date(year, 0, 1).getDay() === 4) || (new Date(year, 11, 31).getDay() === 4)) ? 53 : 52
}

function calculateWeeksToFetch() {
    const { year, week } = getCurrentYearAndWeek()
    const weeksInCurrentYear = getWeeksInYear(year)
    const totalToFetch = 4
    const endWeekRaw = week + (totalToFetch - 1)
    if (endWeekRaw <= weeksInCurrentYear) {
        return { startYear: year, startWeek: week, endYear: year, endWeek: endWeekRaw }
    }
    const nextYear = year + 1
    const endWeekNextYear = endWeekRaw - weeksInCurrentYear
    const weeksInNextYear = getWeeksInYear(nextYear)
    return { startYear: year, startWeek: week, endYear: nextYear, endWeek: Math.min(endWeekNextYear, weeksInNextYear) }
}

function omitNullish(value) {
    const present = item => item !== null && item !== undefined && (typeof item !== 'number' || Number.isFinite(item))
    if (Array.isArray(value)) return value.filter(present).map(omitNullish)
    if (value && typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value)
                .filter(([, item]) => present(item))
                .map(([key, item]) => [key, omitNullish(item)])
        )
    }
    return value
}

function saveJSON(filePath, data, prettyPrint = false) {
    const dir = path.dirname(filePath)
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true })
    }
    fs.writeFileSync(filePath, JSON.stringify(data, null, prettyPrint ? 2 : 0))
}

function readScheduleFile(filePath) {
    if (!fs.existsSync(filePath)) return []
    try {
        const data = JSON.parse(fs.readFileSync(filePath, 'utf8'))
        return Array.isArray(data) ? data : []
    } catch {
        return []
    }
}

function nowUnixSeconds() {
    return Math.floor(Date.now() / 1_000)
}

function stripMetadata(entries) {
    return entries.filter(entry => entry && typeof entry === 'object' && 'AniListId' in entry && (Array.isArray(entry.Sub) || Array.isArray(entry.Dub)))
}

/**
 * Compares new schedule entries against existing file contents (ignoring { LastUpdated }).
 * If the file is missing, empty, or differs in any way, empties the file first
 * and writes the new entries with a fresh { LastUpdated } Unix timestamp at the end.
 */
export function writeScheduleIfChanged(filePath, scheduleEntries) {
    const existingEntries = stripMetadata(readScheduleFile(filePath))
    const isEmpty = existingEntries.length === 0
    const hasChanges = isEmpty || JSON.stringify(scheduleEntries) !== JSON.stringify(existingEntries)

    if (!hasChanges) {
        return false
    }

    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, '')
    saveJSON(filePath, [...scheduleEntries, { LastUpdated: nowUnixSeconds() }], true)
    return true
}

// ===========================================
// SIMPLYAKIB/AnimeMappings Loader (cached per run)
// ===========================================

let cachedMappingsPromise = null

export function loadMappings() {
    if (!cachedMappingsPromise) {
        cachedMappingsPromise = (async () => {
            const aniListToMal = new Map()
            const malToAniList = new Map()
            try {
                const res = await fetch(MAPPINGS_URL, {
                    redirect: 'follow',
                    headers: { 'User-Agent': USER_AGENT }
                })
                if (!res.ok) {
                    console.warn(`(Mappings) Failed to fetch SIMPLYAKIB/AnimeMappings: HTTP ${res.status}`)
                    return { aniListToMal, malToAniList }
                }
                const list = await res.json()
                if (Array.isArray(list)) {
                    for (const row of list) {
                        const aniListId = Number(row?.AniListId)
                        const malId = Number(row?.MyAnimeListId)
                        if (Number.isInteger(aniListId) && aniListId > 0 && Number.isInteger(malId) && malId > 0) {
                            if (!aniListToMal.has(aniListId)) aniListToMal.set(aniListId, malId)
                            if (!malToAniList.has(malId)) malToAniList.set(malId, aniListId)
                        }
                    }
                }
                console.log(`(Mappings) Loaded ${aniListToMal.size} AniList <-> MyAnimeList mappings from SIMPLYAKIB/AnimeMappings.`)
            } catch (error) {
                console.warn('(Mappings) Error loading SIMPLYAKIB/AnimeMappings:', error?.message || error)
            }
            return { aniListToMal, malToAniList }
        })()
    }
    return cachedMappingsPromise
}

function resolveMyAnimeListId(aniListId, directMalId, aniListToMal) {
    if (Number.isInteger(directMalId) && directMalId > 0) {
        return { value: directMalId, source: 'anilist' }
    }
    const mapped = aniListToMal?.get(Number(aniListId))
    if (Number.isInteger(mapped) && mapped > 0) {
        return { value: mapped, source: 'mapping' }
    }
    return { value: null, source: 'none' }
}

// =======================================
// AniList GraphQL Client (30 req/min cap)
// =======================================

class AniListClient {
    limiter = new Bottleneck({
        reservoir: 25,
        reservoirRefreshAmount: 25,
        reservoirRefreshInterval: 60 * 1_000,
        maxConcurrent: 1,
        minTime: 2_200
    })

    rateLimitPromise = null

    constructor() {
        this.limiter.on('failed', async (error, jobInfo) => {
            if ((jobInfo?.retryCount ?? 0) >= 4) {
                console.error(`(AniList) Request failed after ${jobInfo.retryCount} retries: ${error?.status || error?.message}`)
                return
            }

            if (error?.status === 500 || error?.status === 502 || error?.status === 503) {
                console.warn(`(AniList) Server error (${error.status}), retrying in 5s...`)
                return 5_000
            }

            const retryAfter = Number(error?.headers?.get?.('retry-after'))
            const waitSec = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter + 1 : 61
            const waitMs = Math.min(waitSec, 120) * 1_000
            console.warn(`(AniList) Rate limit (${error?.status || 'network'}). Waiting ${Math.ceil(waitMs / 1_000)}s...`)
            if (!this.rateLimitPromise) {
                this.rateLimitPromise = delay(waitMs).then(() => {
                    this.rateLimitPromise = null
                })
            }
            return waitMs
        })
    }

    /**
     * Fetches upcoming airing schedules from AniList for the next `monthsAhead` months.
     * Batches `batchSize` aliased Pages per HTTP request (~6 calls for 3 months).
     */
    async fetchAiringSchedules(monthsAhead = 3, batchSize = 5) {
        const start = Math.floor(Date.now() / 1_000)
        const end = start + (monthsAhead * 30 * 24 * 60 * 60)
        const allItems = []
        let startPage = 1
        let httpRequests = 0
        const maxPages = 100

        while (startPage <= maxPages) {
            const pageNumbers = []
            for (let offset = 0; offset < batchSize && (startPage + offset) <= maxPages; offset++) {
                pageNumbers.push(startPage + offset)
            }

            const aliases = pageNumbers.map(pageNum => `
              p${pageNum}: Page(page: ${pageNum}, perPage: 50) {
                pageInfo {
                  currentPage
                  hasNextPage
                }
                airingSchedules(airingAt_greater: $start, airingAt_lesser: $end, sort: TIME) {
                  episode
                  airingAt
                  media {
                    id
                    idMal
                    format
                    status
                    isAdult
                    episodes
                    countryOfOrigin
                  }
                }
              }`).join('\n')

            const query = `query($start: Int, $end: Int) { ${aliases} }`
            const res = await this.alRequest(query, { start, end })
            httpRequests++

            const data = res?.data || {}
            let stop = false
            for (const pageNum of pageNumbers) {
                const pageData = data[`p${pageNum}`]
                if (!pageData) {
                    stop = true
                    break
                }
                const list = pageData.airingSchedules || []
                allItems.push(...list)
                if (!pageData.pageInfo?.hasNextPage || list.length === 0) {
                    stop = true
                    break
                }
            }

            console.log(`(AniList Sub) Batch ${httpRequests} (pages ${pageNumbers[0]}-${pageNumbers[pageNumbers.length - 1]}): total ${allItems.length} airing items`)
            if (stop) break
            startPage += batchSize
        }

        return { start, end, requests: httpRequests, items: allItems }
    }

    async searchIDS(variables) {
        const query = /* js */`
            query($id: [Int], $idMal: [Int], $page: Int, $perPage: Int) {
              Page(page: $page, perPage: $perPage) {
                pageInfo {
                  hasNextPage
                },
                media(id_in: $id, idMal_in: $idMal, type: ANIME) {
                  ${aniListQueryFields}
                }
              }
            }`
        return await this.alRequest(query, variables)
    }

    async searchAllIDS(variables) {
        let fetchedIDS = []
        let currentPage = 1

        while (true) {
            const res = await this.searchIDS({
                ...variables,
                page: currentPage,
                perPage: 50,
                ...(variables?.id && variables?.id?.length !== 0
                    ? { id: [...new Set(variables.id)] }
                    : { idMal: [...new Set(variables.idMal)] })
            })
            if (res?.data?.Page?.media) fetchedIDS = fetchedIDS.concat(res.data.Page.media)
            if (!res?.data?.Page?.pageInfo?.hasNextPage) break
            currentPage++
        }
        return {
            data: {
                Page: {
                    pageInfo: { hasNextPage: false },
                    media: fetchedIDS
                }
            }
        }
    }

    alRequest(query, variables) {
        const options = {
            method: 'POST',
            credentials: 'omit',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                'User-Agent': USER_AGENT
            },
            body: JSON.stringify({
                query: query.replace(/\s+/g, ' ').trim(),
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
            res = await fetch(ANILIST_GQL_URL, opts)
        } catch (e) {
            if (!res || res.status !== 404) throw e
        }
        if (!res.ok && (res.status === 429 || res.status === 500 || res.status === 502 || res.status === 503)) {
            throw res
        }

        // Proactively pause when 5 or fewer tokens remain so batched calls never hit HTTP 429.
        const remaining = Number(res.headers?.get?.('x-ratelimit-remaining'))
        if (Number.isFinite(remaining) && remaining <= 5) {
            const reset = Number(res.headers?.get?.('x-ratelimit-reset'))
            const waitMs = (Number.isFinite(reset) && reset * 1_000 > Date.now())
                ? Math.min((reset * 1_000 - Date.now()) + 1_000, 65_000)
                : 61_000
            console.warn(`(AniList) Rate-limit bucket nearly empty (${remaining} left). Pausing ${Math.ceil(waitMs / 1_000)}s...`)
            if (!this.rateLimitPromise) {
                this.rateLimitPromise = delay(waitMs).then(() => {
                    this.rateLimitPromise = null
                })
            }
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

let aniListClientInstance = null
function getAniListClient() {
    if (!aniListClientInstance) {
        aniListClientInstance = new AniListClient()
    }
    return aniListClientInstance
}

// =======================================
// AnimeSchedule API v3 Client (for Dubs)
// =======================================

const animeScheduleLimiter = new Bottleneck({
    reservoir: 100,
    reservoirRefreshAmount: 100,
    reservoirRefreshInterval: 60 * 1_000,
    maxConcurrent: 5,
    minTime: 550
})

let animeSchedulePausePromise = null
const animeRouteCache = new Map()
const inFlightRouteRequests = new Map()

function parseRetryWaitMs(headers, attempt) {
    const retryAfter = headers?.get('retry-after')
    if (retryAfter) {
        const seconds = Number(retryAfter)
        if (Number.isFinite(seconds) && seconds > 0) return (seconds + 1) * 1_000
        const dateMs = Date.parse(retryAfter)
        if (Number.isFinite(dateMs) && dateMs > Date.now()) return (dateMs - Date.now()) + 1_000
    }
    const reset = Number(headers?.get('x-ratelimit-reset'))
    if (Number.isFinite(reset) && reset > 0) {
        const resetMs = reset > 1e12 ? reset : reset * 1_000
        if (resetMs > Date.now()) return Math.min((resetMs - Date.now()) + 1_000, 120_000)
    }
    return Math.min(15 * (2 ** attempt), 120) * 1_000
}

function pauseAnimeSchedule(ms) {
    if (!animeSchedulePausePromise) {
        animeSchedulePausePromise = delay(ms).then(() => {
            animeSchedulePausePromise = null
        })
    }
    return animeSchedulePausePromise
}

async function fetchAnimeScheduleAPI(opts, maxRetries = 5) {
    const endpoint = opts.type === 'anime'
        ? `anime/${opts.route}`
        : `timetables/${opts.airType}?year=${opts.year}&week=${opts.week}`
    const label = opts.type === 'anime'
        ? `anime route for: ${opts.route}`
        : `${opts.airType} timetables for Year ${opts.year}, Week ${opts.week}`

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
            const res = await animeScheduleLimiter.schedule(async () => {
                if (animeSchedulePausePromise) await animeSchedulePausePromise
                return fetch(`${ANIMESCHEDULE_API_URL}/${endpoint}`, {
                    method: 'GET',
                    headers: {
                        Authorization: `Bearer ${opts.token}`,
                        'User-Agent': USER_AGENT
                    }
                })
            })

            if (res.status === 404) return null

            if (res.status === 429 || res.status >= 500) {
                if (attempt < maxRetries) {
                    const waitMs = parseRetryWaitMs(res.headers, attempt)
                    console.warn(`Rate/server limit (${res.status}) for ${label}. Pausing ${Math.ceil(waitMs / 1_000)}s (retry ${attempt + 1}/${maxRetries})...`)
                    await pauseAnimeSchedule(waitMs)
                    continue
                }
                console.error(`Fetch error for ${label} with ${res.status} after ${maxRetries} retries`)
                process.exit(1)
            }

            if (!res.ok) {
                console.error(`Fetch error for ${label} with ${res.status}`)
                process.exit(1)
            }

            if (res.headers.get('x-ratelimit-remaining') === '0') {
                const waitMs = parseRetryWaitMs(res.headers, 0)
                console.warn(`AnimeSchedule rate-limit bucket empty. Pausing ${Math.ceil(waitMs / 1_000)}s...`)
                pauseAnimeSchedule(waitMs)
            }

            return await res.json()
        } catch (error) {
            if (attempt < maxRetries) {
                const waitMs = Math.min(5 * (2 ** attempt), 60) * 1_000
                console.warn(`Network error for ${label}. Retrying in ${Math.ceil(waitMs / 1_000)}s (${attempt + 1}/${maxRetries})...`, error?.message || error)
                await delay(waitMs)
                continue
            }
            console.error(`Error fetching ${label}`, error)
            process.exit(1)
        }
    }
}

async function getAnimeRouteDetail(entry, token) {
    if (entry.websites) {
        return { route: entry.route, websites: entry.websites, dubEpisodeOverride: { overrideDate: entry.overrideDate } }
    }
    if (animeRouteCache.has(entry.route)) {
        return animeRouteCache.get(entry.route)
    }
    if (inFlightRouteRequests.has(entry.route)) {
        return inFlightRouteRequests.get(entry.route)
    }
    const promise = fetchAnimeScheduleAPI({ type: 'anime', route: entry.route, token })
        .then(detail => {
            animeRouteCache.set(entry.route, detail)
            return detail
        })
        .finally(() => {
            inFlightRouteRequests.delete(entry.route)
        })
    inFlightRouteRequests.set(entry.route, promise)
    return promise
}

// ================================
// Schedule Builders & Formatters
// ================================

function episodeRange(entry) {
    if (entry.episodeNumber === null || entry.episodeNumber === undefined) return []
    const end = Number(entry.episodeNumber)
    const start = Number(entry.subtractedEpisodeNumber) || end
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || start > end) return []
    return Array.from({ length: end - start + 1 }, (_, index) => start + index)
}

function delayKey(entry) {
    const from = toSeconds(entry.delayedFrom)
    const until = toSeconds(entry.delayedUntil)
    if (!from || from < 60 * 60 * 24 * 365 || (!entry.delayedIndefinitely && (!until || until <= from))) return null
    return String(from)
}

function formatEpisodeNode(node) {
    return {
        Episode: node.episode,
        AiringAt: node.airingAt
    }
}

export function buildSchedule(airType, weeks, resolvedEntries, currentRoutes = resolvedEntries.map(entry => entry.route), sourceAirType = airType, aniListToMal = new Map()) {
    const rowsByRoute = new Map()
    const dubOverrides = airType === 'dub' ? currentWeekOnlyDubEpisodes : []
    const { startYear, startWeek } = calculateWeeksToFetch()
    const currentWeekRows = new Set(weeks.filter(week => week.year === startYear && week.week === startWeek).flatMap(week => week.entries || []))

    for (const week of weeks) {
        for (const entry of week.entries || []) {
            if (!entry.route || (entry.airType && entry.airType !== sourceAirType)) continue
            if (!rowsByRoute.has(entry.route)) rowsByRoute.set(entry.route, [])
            rowsByRoute.get(entry.route).push(entry)
        }
    }

    const mediaById = new Map()
    for (const entry of resolvedEntries) {
        const media = entry.media
        if (!media?.id) continue
        if (!mediaById.has(media.id)) {
            const format = media.format || mediaTypeMap(entry.mediaTypes?.[0]?.route)
            mediaById.set(media.id, {
                media: { ...media, format },
                explicit: new Map(),
                total: 0,
                zeroOffset: media.zeroEpisode ? 1 : 0
            })
        }
        const group = mediaById.get(media.id)
        const rows = [...(rowsByRoute.get(entry.route) || [])]
        const zeroOffset = media.zeroEpisode ? 1 : 0
        if (!rows.length) rows.push(entry)
        const rowEpisodes = row => episodeRange(row).map(episode => episode - zeroOffset)
        const isBeforeDelay = row => toSeconds(row.episodeDate) !== null && toSeconds(row.episodeDate) < toSeconds(row.delayedFrom)
        const indefiniteFirst = Math.min(...rows.filter(row => row.delayedIndefinitely && !isBeforeDelay(row)).flatMap(rowEpisodes))
        const delayedGroups = new Map()

        for (const row of rows) {
            const key = delayKey(row)
            if (!key || isBeforeDelay(row)) continue
            const first = rowEpisodes(row)[0]
            if (first !== undefined) delayedGroups.set(key, Math.min(delayedGroups.get(key) ?? Infinity, first))
        }

        for (const row of rows) {
            const episodes = rowEpisodes(row)
            const delayedIndefinitely = !!row.delayedIndefinitely && episodes[0] === indefiniteFirst
            const key = delayKey(row)
            const delayed = !row.delayedIndefinitely && key !== null && episodes[0] === delayedGroups.get(key) && toSeconds(row.delayedUntil) >= toSeconds(row.episodeDate)
            const date = delayed && toSeconds(row.delayedUntil) > toSeconds(row.episodeDate) ? row.delayedUntil : row.episodeDate
            const airingAt = toSeconds(date)
            if (airingAt === null && !delayedIndefinitely) continue
            for (const episode of episodes) {
                if (episode < 0) continue
                if (!currentWeekRows.has(row) && dubOverrides.some(override => override.id === media.id && override.episode === episode)) continue
                const node = delayedIndefinitely
                    ? { episode, delayedIndefinitely: true }
                    : { episode, airingAt, ...(delayed ? { delayed: true } : {}) }
                group.explicit.set(episode, node)
            }
        }
        group.total = Math.max(group.total, Number(rows.findLast(row => Number(row.episodes) > 0)?.episodes) || Number(entry.episodes) || 0)
    }

    const now = Date.now() / 1_000
    const currentIds = new Set(resolvedEntries.filter(entry => currentRoutes.includes(entry.route)).map(entry => entry.media.id))
    const result = []

    for (const { media, explicit, total, zeroOffset } of mediaById.values()) {
        const lastEpisode = Math.min(
            Number(media.episodes) > 0 ? Number(media.episodes) : Infinity,
            total > 0 ? total - zeroOffset : Infinity
        )
        const nodes = [...explicit.values()].filter(node => node.episode <= lastEpisode).sort((a, b) => a.episode - b.episode)
        if (!nodes.length) continue

        const filteredNodes = nodes
            .filter(node => !node.delayedIndefinitely && currentIds.has(media.id) && Number.isFinite(node.airingAt) && node.airingAt > now)
            .sort((a, b) => a.airingAt - b.airingAt || a.episode - b.episode)
            .map(node => formatEpisodeNode(node))

        if (!filteredNodes.length) continue
        const scheduleKey = typeLabels[airType]
        const malInfo = resolveMyAnimeListId(media.id, media.idMal, aniListToMal)
        result.push({
            AniListId: media.id,
            MyAnimeListId: malInfo.value,
            [scheduleKey]: filteredNodes
        })
    }

    return result.sort((a, b) => a.AniListId - b.AniListId)
}

/**
 * Merges Sub and Dub schedule arrays by AniListId, preserving MyAnimeListId
 * and always keeping both Sub and Dub keys (null when unavailable).
 */
export function buildAllScheduleData(entriesByType = {}) {
    const merged = new Map()

    for (const type of SCHEDULE_TYPES) {
        const scheduleKey = typeLabels[type]
        const entries = Array.isArray(entriesByType[type])
            ? stripMetadata(entriesByType[type])
            : stripMetadata(readScheduleFile(getSchedulePath(type)))
        for (const entry of entries) {
            const episodes = entry?.[scheduleKey]
            if (!entry?.AniListId || !Array.isArray(episodes) || episodes.length === 0) continue
            if (!merged.has(entry.AniListId)) {
                merged.set(entry.AniListId, { MyAnimeListId: entry.MyAnimeListId ?? null })
            }
            const group = merged.get(entry.AniListId)
            if (group.MyAnimeListId == null && entry.MyAnimeListId != null) {
                group.MyAnimeListId = entry.MyAnimeListId
            }
            group[scheduleKey] = episodes
        }
    }

    return [...merged.entries()]
        .sort(([idA], [idB]) => idA - idB)
        .map(([AniListId, groups]) => ({
            AniListId,
            MyAnimeListId: groups.MyAnimeListId ?? null,
            Sub: groups.Sub ?? null,
            Dub: groups.Dub ?? null
        }))
}

// =======================================
// Sub Schedule (AniList 3 Months Ahead)
// =======================================

export async function prepareSubScheduleFromAniList(monthsAhead = 3) {
    const label = typeLabels.sub
    const schedulePath = getSchedulePath('sub')
    const aniListClient = getAniListClient()

    fs.mkdirSync(DATA_DIR, { recursive: true })
    console.log(`Getting sub airing schedule from AniList (${monthsAhead} months ahead)...`)

    const [{ requests, items }, { aniListToMal }] = await Promise.all([
        aniListClient.fetchAiringSchedules(monthsAhead),
        loadMappings()
    ])

    const grouped = new Map()
    let skippedInvalid = 0
    let duplicateExactSkipped = 0
    let duplicateConflicts = 0
    let directMalCount = 0
    let mappedMalCount = 0
    let nullMalCount = 0
    let adultAnimeCount = 0
    const formatCounts = {}
    const countryCounts = {}

    for (const item of items) {
        const media = item?.media
        const aniListId = Number(media?.id)
        const episode = Number(item?.episode)
        const airingAt = Number(item?.airingAt)
        if (!Number.isInteger(aniListId) || aniListId <= 0 || !Number.isInteger(episode) || episode < 0 || !Number.isFinite(airingAt) || airingAt <= 0) {
            skippedInvalid++
            continue
        }

        if (!grouped.has(aniListId)) {
            const malInfo = resolveMyAnimeListId(aniListId, media.idMal, aniListToMal)
            if (malInfo.source === 'anilist') directMalCount++
            else if (malInfo.source === 'mapping') mappedMalCount++
            else nullMalCount++

            if (media.isAdult) adultAnimeCount++
            const fmt = media.format || 'UNKNOWN'
            formatCounts[fmt] = (formatCounts[fmt] || 0) + 1
            const country = media.countryOfOrigin || 'UNKNOWN'
            countryCounts[country] = (countryCounts[country] || 0) + 1

            grouped.set(aniListId, {
                AniListId: aniListId,
                MyAnimeListId: malInfo.value,
                episodesByNumber: new Map()
            })
        }

        const entry = grouped.get(aniListId)
        const existing = entry.episodesByNumber.get(episode)
        if (existing !== undefined) {
            if (existing === airingAt) {
                duplicateExactSkipped++
            } else {
                duplicateConflicts++
                const chosen = Math.max(existing, airingAt)
                console.warn(`(Sub) Duplicate Episode ${episode} for AniListId ${aniListId}: ${existing} vs ${airingAt}; keeping ${chosen}`)
                entry.episodesByNumber.set(episode, chosen)
            }
        } else {
            entry.episodesByNumber.set(episode, airingAt)
        }
    }

    const schedule = [...grouped.values()]
        .map(entry => ({
            AniListId: entry.AniListId,
            MyAnimeListId: entry.MyAnimeListId,
            Sub: [...entry.episodesByNumber.entries()]
                .map(([Episode, AiringAt]) => ({ Episode, AiringAt }))
                .sort((a, b) => a.AiringAt - b.AiringAt || a.Episode - b.Episode)
        }))
        .sort((a, b) => a.AniListId - b.AniListId)

    if (schedule.length === 0) {
        console.error(`(${label}) Error: Fetched AniList schedule is empty, aborting to avoid overwriting ${schedulePath} with empty data.`)
        process.exit(1)
    }

    console.log(`(Sub) AniList summary: ${requests} requests, ${items.length} raw items -> ${schedule.length} unique anime`)
    console.log(`(Sub) MyAnimeListId sources: direct=${directMalCount}, mapping=${mappedMalCount}, null=${nullMalCount}`)
    console.log(`(Sub) Metadata: isAdult=${adultAnimeCount}, skippedInvalid=${skippedInvalid}, duplicateExact=${duplicateExactSkipped}, duplicateConflicts=${duplicateConflicts}`)
    console.log(`(Sub) Formats: ${JSON.stringify(formatCounts)} | Countries: ${JSON.stringify(countryCounts)}`)

    const notes = [
        `(Sub) Fetched from AniList (${schedule.length} anime, ${requests} requests, ${mappedMalCount} MyAnimeListId filled from mapping)`
    ]
    return { label, schedulePath, schedule, notes }
}

// ==============================================
// Dub Schedule (AnimeSchedule.net, no MAL-Dubs)
// ==============================================

export async function prepareDubScheduleFromAnimeSchedule() {
    const airType = 'dub'
    const label = typeLabels.dub
    const changes = []
    const schedulePath = getSchedulePath(airType)
    const aniListClient = getAniListClient()

    const BEARER_TOKEN = process.env.ANIMESCHEDULE_TOKEN
    if (!BEARER_TOKEN) {
        console.error('Error: ANIMESCHEDULE_TOKEN environment variable is not defined.')
        process.exit(1)
    }

    fs.mkdirSync(DATA_DIR, { recursive: true })
    const { aniListToMal, malToAniList } = await loadMappings()

    let airingLists = []
    const fetchedWeeks = []

    console.log('Getting dub airing schedule from AnimeSchedule (no MAL-Dubs filter)...')

    const { startYear, startWeek, endYear, endWeek } = calculateWeeksToFetch()
    let year = startYear
    let week = startWeek
    for (let previous = 0; previous < 3; previous++) {
        if (--week < 1) week = getWeeksInYear(--year)
    }

    while (year < endYear || (year === endYear && week <= endWeek)) {
        console.log(`Fetching dub timetables (Year ${year}, Week ${week})...`)
        let fetchedData = await fetchAnimeScheduleAPI({ type: 'timetables', airType, year, week, token: BEARER_TOKEN })
        if (fetchedData && (year !== startYear || week !== startWeek)) {
            fetchedData = fetchedData.filter(entry => !currentWeekOnlyDubEpisodes.some(override => override.route === entry.route && override.episode === entry.episodeNumber))
        }
        if (fetchedData) {
            fetchedWeeks.push({ year, week, entries: structuredClone(fetchedData) })
            if (year > startYear || (year === startYear && week >= startWeek)) {
                const newEntries = fetchedData.filter(item => !airingLists.some(existing => existing.route === item.route))
                airingLists = [...airingLists, ...newEntries]
            }
        }

        week++
        if (week > getWeeksInYear(year)) {
            week = 1
            year++
        }
    }

    airingLists = airingLists
        .filter(item => !item.airType || item.airType === airType)
        .sort((a, b) => a.title.localeCompare(b.title))
    console.log(`Retrieved ${airingLists.length} current/future dub entries across ${new Set(airingLists.map(entry => entry.route)).size} routes.`)

    const previousEntries = [...new Map(
        fetchedWeeks
            .filter(w => w.year < startYear || (w.year === startYear && w.week < startWeek))
            .flatMap(w => w.entries)
            .map(entry => [entry.route, entry])
    ).values()]

    const airing = [
        ...airingLists,
        ...previousEntries.filter(entry => (!entry.airType || entry.airType === airType)
            && !airingLists.some(current => current.route === entry.route))
    ]

    const mediaID = /(?:https?:\/\/)?(?:www\.)?(?:myanimelist\.net\/anime\/|anilist\.co\/anime\/)(\d+)/
    const order = []

    const scheduleDetails = await Promise.all(airing.map(entry => getAnimeRouteDetail(entry, BEARER_TOKEN)))

    const aniListIds = []
    const malIds = []
    const idLookup = []

    airing.forEach((entry, index) => {
        const detail = scheduleDetails[index]
        const url = detail?.websites?.aniList || detail?.websites?.mal
        const match = url?.match(mediaID)
        if (!match) {
            changes.push(`(${label}) No AniList/MAL URL found for ${entry.route}, cannot resolve.`)
            console.log(`(${label}) Failed to find an AniList/MAL URL for route ${entry.route}`)
            return
        }
        const isAniList = !!detail?.websites?.aniList
        idLookup.push({ route: entry.route, id: Number(match[1]), isAniList })
        if (isAniList) aniListIds.push(Number(match[1]))
        else malIds.push(Number(match[1]))
    })

    const [aniListResults, malResults] = await Promise.all([
        aniListIds.length ? aniListClient.searchAllIDS({ id: aniListIds, perPage: aniListIds.length }) : null,
        malIds.length ? aniListClient.searchAllIDS({ idMal: malIds, perPage: malIds.length }) : null
    ])

    const resolvedMedia = omitNullish([...(aniListResults?.data?.Page?.media || []), ...(malResults?.data?.Page?.media || [])])
    let mappedFallbackCount = 0

    for (const { route, id, isAniList } of idLookup) {
        let media = resolvedMedia.find(item => isAniList ? Number(item.id) === id : Number(item.idMal) === id)
        if (media) {
            order.push({ route, media })
            console.log(`(${label}) Resolved route ${route} via ${isAniList ? 'AniList' : 'MAL'} ID ${id}`)
            continue
        }

        // Fill missing ID resolution using SIMPLYAKIB/AnimeMappings.
        if (isAniList) {
            const mappedMalId = aniListToMal.get(id) ?? null
            media = { id, idMal: mappedMalId, format: null, episodes: null }
            order.push({ route, media })
            mappedFallbackCount++
            console.log(`(${label}) Fallback resolved route ${route} via direct AniList ID ${id} (mapping MyAnimeListId: ${mappedMalId})`)
        } else {
            const mappedAniListId = malToAniList.get(id)
            if (mappedAniListId) {
                media = { id: mappedAniListId, idMal: id, format: null, episodes: null }
                order.push({ route, media })
                mappedFallbackCount++
                console.log(`(${label}) Fallback resolved route ${route} via SIMPLYAKIB/AnimeMappings MAL ${id} -> AniList ${mappedAniListId}`)
            } else {
                changes.push(`(${label}) Failed to resolve route ${route} via MAL ID ${id}.`)
                console.log(`(${label}) Failed to resolve route ${route} via MAL ID ${id}`)
            }
        }
    }

    if (mappedFallbackCount > 0) {
        console.log(`(${label}) Filled ${mappedFallbackCount} missing route mappings via SIMPLYAKIB/AnimeMappings.`)
    }

    const scheduleDetailsMap = new Map(scheduleDetails.filter(Boolean).map(detail => [detail.route, detail]))

    for (const entry of [...fetchedWeeks.flatMap(w => w.entries), ...airing]) {
        const detail = scheduleDetailsMap.get(entry.route)
        if (detail?.dubEpisodeOverride?.overrideDate) entry.overrideDate = detail.dubEpisodeOverride.overrideDate

        const episodeDate = new Date(entry.episodeDate)
        episodeDate.setMinutes(Math.floor((episodeDate.getMinutes() + 1) / 5) * 5, 0)
        if (Number.isFinite(episodeDate.getTime())) entry.episodeDate = past(episodeDate, 0, true)
        if (entry.delayedFrom && toSeconds(entry.episodeDate) !== null) entry.delayedFrom = fixTime(entry.delayedFrom, entry.episodeDate)
        if (entry.delayedUntil && toSeconds(entry.episodeDate) !== null) entry.delayedUntil = fixTime(entry.delayedUntil, entry.episodeDate)
        entry.unaired = ((entry.episodeNumber <= 1 || (entry.subtractedEpisodeNumber <= 1 && entry.episodeNumber > 1)) && Math.floor(new Date(entry.episodeDate).getTime()) > Math.floor(Date.now()))
        const openEndedDelay = new Date(entry.delayedFrom).getUTCFullYear() > 1
            && new Date(entry.delayedFrom) < new Date()
            && (entry.delayedUntil == null || new Date(entry.delayedUntil).getUTCFullYear() <= 1)
        if (openEndedDelay || (weeksDifference(entry.delayedFrom, past(new Date(), 0, true)) <= 4
            && new Date(entry.delayedFrom) > new Date(entry.delayedUntil)
            && daysAgo(new Date(entry.delayedFrom)) >= -4)) entry.delayedIndefinitely = true
    }

    const resolvedEntries = airing
        .map(entry => ({ ...entry, media: order.find(item => item.route === entry.route)?.media }))
        .filter(entry => Boolean(entry.media))

    const schedule = buildSchedule(airType, fetchedWeeks, resolvedEntries, airingLists.map(entry => entry.route), airType, aniListToMal)

    if (schedule.length === 0) {
        console.error(`(${label}) Error: Fetched schedule is empty, aborting to avoid overwriting ${schedulePath} with empty data.`)
        process.exit(1)
    }

    return { label, schedulePath, schedule, notes: changes }
}
