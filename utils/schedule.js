// noinspection JSUnresolvedReference,NpmUsedModulesInstalled

import Bottleneck from 'bottleneck'
import {
    calculateWeeksToFetch,
    cadence,
    daysAgo,
    delay,
    fixTime,
    getWeeksInYear,
    mediaTypeMap,
    omitNullish,
    past,
    saveJSON,
    toSeconds,
    weeksDifference
} from './util.js'
import fs from 'fs'
import path from 'path'

export const DATA_DIR = './data'
export const ALL_SCHEDULE_PATH = path.join(DATA_DIR, 'all.json')
export const SCHEDULE_TYPES = ['raw', 'sub', 'dub']

// Temporary: frozen API weeks still contain these incorrect dub episodes.
const currentWeekOnlyDubEpisodes = [
    { route: 'beyblade-x', id: 165159, episode: 101 },
    { route: 'yu-gi-oh-go-rush', id: 142842, episode: 68 }
]

const typeLabels = {
    raw: 'Raw',
    sub: 'Sub',
    dub: 'Dub'
}

export function getSchedulePath(type) {
    return path.join(DATA_DIR, `${type}.json`)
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
    return entries.filter(entry => entry && typeof entry === 'object' && 'id' in entry && entry.schedule && typeof entry.schedule === 'object')
}

/**
 * Compares new schedule entries against existing file contents (ignoring { lastUpdated }).
 * If the file is missing, empty, or differs in any way, empties the file first
 * and writes the new entries with a fresh { lastUpdated } Unix timestamp at the end.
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
    saveJSON(filePath, [...scheduleEntries, { lastUpdated: nowUnixSeconds() }], true)
    return true
}

// AnimeSchedule rate limiter kept safely under 120 requests/minute.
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

// Query AnimeSchedule API v3 with rate limiting, Retry-After handling, and exponential backoff.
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
                return fetch(`https://animeschedule.net/api/v3/${endpoint}`, {
                    method: 'GET',
                    headers: {
                        Authorization: `Bearer ${opts.token}`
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

            // Proactively pause if the API reports zero remaining requests in the current window.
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

// Reuse anime route details across raw, sub, and dub within the same run and deduplicate in-flight requests.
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
    // The API uses year 0001 when no delay exists. A missing until date may mean suspension.
    if (!from || from < 60 * 60 * 24 * 365 || (!entry.delayedIndefinitely && (!until || until <= from))) return null
    return String(from)
}

function formatEpisodeNode(node) {
    const formatted = {
        episode: node.episode
    }
    if (node.delayedIndefinitely) {
        formatted.delayedIndefinitely = true
    } else {
        formatted.airingAt = node.airingAt
        if (node.delayed) formatted.delayed = true
    }
    return omitNullish(formatted)
}

/**
 * Builds simplified schedule entries in the format:
 * { id, schedule: { [airType]: [{ episode, airingAt }] } }
 */
export function buildSchedule(airType, weeks, resolvedEntries, currentRoutes = resolvedEntries.map(entry => entry.route)) {
    const rowsByRoute = new Map()
    const dubOverrides = airType === 'dub' ? currentWeekOnlyDubEpisodes : []
    const { startYear, startWeek } = calculateWeeksToFetch()
    const currentWeekRows = new Set(weeks.filter(week => week.year === startYear && week.week === startWeek).flatMap(week => week.entries || []))
    const predictionRows = new Set(weeks.filter(week => week.year === undefined || week.year > startYear
        || (week.year === startYear && week.week >= startWeek)).flatMap(week => week.entries || []))

    for (const week of weeks) {
        for (const entry of week.entries || []) {
            if (!entry.route || (entry.airType && entry.airType !== airType)) continue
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
                predictionNodes: new Set(),
                total: 0,
                zeroOffset: media.zeroEpisode ? 1 : 0,
                predict: false
            })
        }
        const group = mediaById.get(media.id)
        if (currentRoutes.includes(entry.route)) group.predict = true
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
                if (predictionRows.has(row)) group.predictionNodes.add(node)
            }
        }
        group.total = Math.max(group.total, Number(rows.findLast(row => Number(row.episodes) > 0)?.episodes) || Number(entry.episodes) || 0)
    }

    const now = Date.now() / 1_000
    const currentIds = new Set(resolvedEntries.filter(entry => currentRoutes.includes(entry.route)).map(entry => entry.media.id))
    const result = []

    for (const { media, explicit, predictionNodes, total, zeroOffset, predict } of mediaById.values()) {
        const lastEpisode = Math.min(
            Number(media.episodes) > 0 ? Number(media.episodes) : Infinity,
            total > 0 ? total - zeroOffset : Infinity
        )
        const nodes = [...explicit.values()].filter(node => node.episode <= lastEpisode).sort((a, b) => a.episode - b.episode)
        if (!nodes.length) continue

        // Recover interior gaps supported by a repeating weekly slot in the fetched entries.
        const singles = nodes.filter(node => Number.isFinite(node.airingAt) && !node.delayed && !node.delayedIndefinitely
            && nodes.filter(other => other.airingAt === node.airingAt).length === 1)
        const missing = []
        const week = 7 * 24 * 60 * 60
        for (let index = 1; index < nodes.length; index++) {
            const before = nodes[index - 1]
            const after = nodes[index]
            if (after.episode - before.episode !== 2 || !singles.includes(before) || !singles.includes(after)) continue
            const episode = before.episode + 1
            if (dubOverrides.some(override => override.id === media.id && override.episode === episode)) continue
            const dates = new Set()
            for (const anchor of singles) {
                const nextWeek = singles.find(node => node.episode > anchor.episode && node.airingAt === anchor.airingAt + week)
                if (!nextWeek) continue
                const episodesPerWeek = nextWeek.episode - anchor.episode
                if ((episode - anchor.episode) % episodesPerWeek !== 0) continue
                dates.add(anchor.airingAt + (episode - anchor.episode) / episodesPerWeek * week)
            }
            const [airingAt] = dates
            if (dates.size === 1 && airingAt < now && airingAt > before.airingAt && airingAt < after.airingAt) {
                missing.push({ episode, airingAt })
            }
        }
        nodes.push(...missing)
        nodes.sort((a, b) => a.episode - b.episode)

        const latest = nodes[nodes.length - 1]
        const canPredict = predict && new Set(nodes.filter(node => predictionNodes.has(node) && Number.isFinite(node.airingAt))
            .map(node => node.airingAt)).size >= 2
        if (canPredict && total > 0 && lastEpisode > latest.episode && !nodes.some(node => node.delayedIndefinitely)) {
            const step = cadence(nodes)
            const weekAgo = nodes.findLast(node => node.airingAt === latest.airingAt - week && !node.delayed)
            const cycleSize = weekAgo ? latest.episode - weekAgo.episode : 0
            const cycle = nodes.filter(node => node.episode > latest.episode - cycleSize)
            const repeatsWeekly = cycleSize > 0 && cycle.length === cycleSize && cycle.every(node =>
                !node.delayed && nodes.some(previous => previous.episode === node.episode - cycleSize
                    && !previous.delayed && previous.airingAt === node.airingAt - week))
            for (let episode = latest.episode + 1; episode <= lastEpisode; episode++) {
                if (dubOverrides.some(override => override.id === media.id && override.episode === episode)) continue
                const prior = repeatsWeekly ? nodes.find(node => node.episode === episode - cycleSize) : null
                nodes.push({ episode, airingAt: prior ? prior.airingAt + week : latest.airingAt + step * (episode - latest.episode) })
            }
        }

        const filteredNodes = nodes
            .filter(node => node.delayedIndefinitely || (currentIds.has(media.id) && node.airingAt > now))
            .sort((a, b) => (a.airingAt ?? Infinity) - (b.airingAt ?? Infinity) || a.episode - b.episode)
            .map(node => formatEpisodeNode(node))

        if (!filteredNodes.length) continue
        result.push({
            id: media.id,
            schedule: {
                [airType]: filteredNodes
            }
        })
    }

    return omitNullish(result.sort((a, b) => a.id - b.id))
}

/**
 * Builds the combined all-schedule entries from raw, sub, and dub arrays.
 * Always keeps raw, sub, and dub keys on every entry:
 * - if sub is missing and raw exists, sub gets an exact copy of raw
 * - if raw is missing and sub exists, raw gets an exact copy of sub
 * - otherwise any missing field (including dub) stays null
 */
export function buildAllScheduleData(entriesByType = {}) {
    const merged = new Map()

    for (const type of SCHEDULE_TYPES) {
        const entries = Array.isArray(entriesByType[type])
            ? stripMetadata(entriesByType[type])
            : stripMetadata(readScheduleFile(getSchedulePath(type)))
        for (const entry of entries) {
            const episodes = entry?.schedule?.[type]
            if (!entry?.id || !Array.isArray(episodes) || episodes.length === 0) continue
            if (!merged.has(entry.id)) merged.set(entry.id, {})
            merged.get(entry.id)[type] = episodes
        }
    }

    return [...merged.entries()]
        .sort(([idA], [idB]) => idA - idB)
        .map(([id, groups]) => {
            const raw = groups.raw ?? (groups.sub ? structuredClone(groups.sub) : null)
            const sub = groups.sub ?? (groups.raw ? structuredClone(groups.raw) : null)
            const dub = groups.dub ?? null
            return {
                id,
                schedule: { raw, sub, dub }
            }
        })
}

/**
 * Merges data/raw.json, data/sub.json, and data/dub.json (or provided prepared arrays)
 * into data/all.json grouped by AniList id, writing only when missing/empty or changed.
 */
export function rebuildAllSchedule(entriesByType = {}) {
    fs.mkdirSync(DATA_DIR, { recursive: true })
    const allSchedule = buildAllScheduleData(entriesByType)

    const updated = writeScheduleIfChanged(ALL_SCHEDULE_PATH, allSchedule)
    if (updated) {
        console.log(`Updated ${ALL_SCHEDULE_PATH} with ${allSchedule.length} anime entries and new lastUpdated timestamp.`)
    } else {
        console.log(`No changes for ${ALL_SCHEDULE_PATH}; leaving file and lastUpdated unchanged.`)
    }
    return updated
}

/**
 * Fetches and prepares schedule entries for one airType (raw | sub | dub)
 * without modifying any file on disk yet.
 */
export async function prepareScheduleByType(airType) {
    if (!SCHEDULE_TYPES.includes(airType)) {
        throw new Error(`Unsupported schedule type: ${airType}`)
    }

    const label = typeLabels[airType]
    const changes = []
    const schedulePath = getSchedulePath(airType)
    const { anilistClient } = await import('./anilist.js')
    const malDubs = airType === 'dub' ? (await import('./animedubs.js')).malDubs : null

    const BEARER_TOKEN = process.env.ANIMESCHEDULE_TOKEN
    if (!BEARER_TOKEN) {
        console.error('Error: ANIMESCHEDULE_TOKEN environment variable is not defined.')
        process.exit(1)
    }

    if (malDubs && !malDubs.dubLists) {
        await malDubs.getMALDubs()
    }

    fs.mkdirSync(DATA_DIR, { recursive: true })

    let airingLists = []
    const fetchedWeeks = []

    console.log(`Getting ${airType} airing schedule from AnimeSchedule...`)

    const { startYear, startWeek, endYear, endWeek } = calculateWeeksToFetch()
    let year = startYear
    let week = startWeek
    for (let previous = 0; previous < 3; previous++) {
        if (--week < 1) week = getWeeksInYear(--year)
    }

    while (year < endYear || (year === endYear && week <= endWeek)) {
        console.log(`Fetching ${airType} timetables for Year ${year}, Week ${week}...`)
        let fetchedData = await fetchAnimeScheduleAPI({ type: 'timetables', airType, year, week, token: BEARER_TOKEN })
        if (airType === 'dub' && fetchedData && (year !== startYear || week !== startWeek)) {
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

    // Strictly keep only entries matching the requested airType (raw / sub / dub).
    airingLists = airingLists
        .filter(item => !item.airType || item.airType === airType)
        .sort((a, b) => a.title.localeCompare(b.title))
    console.log(`Retrieved ${airingLists.length} current/future ${airType} entries across ${new Set(airingLists.map(entry => entry.route)).size} routes.`)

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

    const cachedBefore = airing.filter(entry => animeRouteCache.has(entry.route)).length
    if (cachedBefore > 0) {
        console.log(`(${label}) Reusing cached route details for ${cachedBefore}/${airing.length} anime routes.`)
    }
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
        idLookup.push({ route: entry.route, id: match[1], isAniList: !!detail?.websites?.aniList })
        if (detail?.websites?.aniList) aniListIds.push(Number(match[1]))
        else malIds.push(Number(match[1]))
    })

    const [aniListResults, malResults] = await Promise.all([
        aniListIds.length ? anilistClient.searchAllIDS({ id: aniListIds, perPage: aniListIds.length }) : null,
        malIds.length ? anilistClient.searchAllIDS({ idMal: malIds, perPage: malIds.length }) : null
    ])

    const resolvedMedia = omitNullish([...(aniListResults?.data?.Page?.media || []), ...(malResults?.data?.Page?.media || [])])
    for (const { route, id, isAniList } of idLookup) {
        const media = resolvedMedia.find(item => isAniList ? String(item.id) === String(id) : String(item.idMal) === String(id))
        if (media) {
            order.push({ route, media })
            console.log(`(${label}) Resolved route ${route} via ${isAniList ? 'AniList' : 'MAL'} ID ${id}`)
        } else {
            changes.push(`(${label}) Failed to resolve route ${route} via ID ${id}.`)
            console.log(`(${label}) Failed to resolve route ${route} via ID ${id}`)
        }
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

    let resolvedEntries = airing
        .map(entry => ({ ...entry, media: order.find(item => item.route === entry.route)?.media }))
        .filter(entry => Boolean(entry.media))

    if (airType === 'dub' && malDubs) {
        resolvedEntries = resolvedEntries.filter(entry => {
            if (malDubs.isDubMedia(entry)) return true
            console.error(`Found unexpected media ID ${entry.media?.id} on the dub schedule without a planned dub.`)
            return false
        })
    }

    const schedule = buildSchedule(airType, fetchedWeeks, resolvedEntries, airingLists.map(entry => entry.route))

    if (schedule.length === 0) {
        console.error(`(${label}) Error: Fetched schedule is empty, aborting to avoid overwriting ${schedulePath} with empty data.`)
        process.exit(1)
    }

    return { label, schedulePath, schedule, notes: changes }
}

/**
 * Fetches data/{raw|sub|dub}.json from AnimeSchedule API v3 and writes it
 * (with { lastUpdated } at the end) only if missing/empty or changed, then updates data/all.json.
 */
export async function fetchScheduleByType(airType) {
    const { label, schedulePath, schedule, notes } = await prepareScheduleByType(airType)
    const changes = [...notes]

    const updated = writeScheduleIfChanged(schedulePath, schedule)
    if (updated) {
        console.log(`(${label}) Updated ${schedulePath} with ${schedule.length} anime entries and new lastUpdated timestamp.`)
        changes.push(`(${label}) Updated schedule (${schedule.length} anime)`)
    } else {
        console.log(`(${label}) No changes for ${schedulePath}; leaving file and lastUpdated unchanged.`)
    }

    const allUpdated = rebuildAllSchedule()
    if (allUpdated) {
        changes.push('(All) Updated combined schedule')
    }

    return changes
}
