// noinspection JSUnresolvedReference,NpmUsedModulesInstalled

import {
    calculateWeeksToFetch,
    cadence,
    checkThreshold,
    daysAgo,
    delay,
    durationMap,
    fixTime,
    getWeeksInYear,
    loadJSON,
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
export const LAST_UPDATED_PATH = path.join(DATA_DIR, 'last-updated.json')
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

function readLastUpdated() {
    const defaults = { raw: null, sub: null, dub: null, all: null }
    if (!fs.existsSync(LAST_UPDATED_PATH)) return defaults
    try {
        const data = JSON.parse(fs.readFileSync(LAST_UPDATED_PATH, 'utf8'))
        if (data && typeof data === 'object' && !Array.isArray(data)) {
            return { ...defaults, ...data }
        }
        return defaults
    } catch {
        return defaults
    }
}

// Query AnimeSchedule API v3 for timetables (raw, sub, or dub) or anime route details.
async function fetchAnimeScheduleAPI(opts) {
    const endpoint = opts.type === 'anime'
        ? `anime/${opts.route}`
        : `timetables/${opts.airType}?year=${opts.year}&week=${opts.week}`
    const label = opts.type === 'anime'
        ? `anime route for: ${opts.route}`
        : `${opts.airType} timetables for Year ${opts.year}, Week ${opts.week}`

    try {
        const res = await fetch(`https://animeschedule.net/api/v3/${endpoint}`, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${opts.token}`
            }
        })
        if (!res.ok) {
            if (res.status === 404) return null
            console.error(`Fetch error for ${label} with ${res.status}`)
            process.exit(1)
        }
        return await res.json()
    } catch (error) {
        console.error(`Error fetching ${label}`, error)
        process.exit(1)
    }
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

function formatEpisodeNode(node, duration) {
    const formatted = {
        episode: node.episode,
        duration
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
 * { id, schedule: { [airType]: [{ episode, duration, airingAt }] } }
 */
export function buildSchedule(airType, weeks, resolvedEntries, customRoutes = [], currentRoutes = resolvedEntries.map(entry => entry.route)) {
    const rowsByRoute = new Map()
    const customRouteSet = new Set(customRoutes)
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
            const duration = media.duration ?? entry.lengthMin ?? durationMap[format]
            mediaById.set(media.id, {
                media: { ...media, format, duration },
                explicit: new Map(),
                predictionNodes: new Set(),
                total: 0,
                zeroOffset: media.zeroEpisode ? 1 : 0,
                predict: false,
                custom: false
            })
        }
        const group = mediaById.get(media.id)
        if (currentRoutes.includes(entry.route)) group.predict = true
        if (customRouteSet.has(entry.route)) group.custom = true
        const rows = customRouteSet.has(entry.route) ? [] : [...(rowsByRoute.get(entry.route) || [])]
        const zeroOffset = media.zeroEpisode ? 1 : 0
        if (!rows.length || customRouteSet.has(entry.route)) rows.push(entry)
        const rowEpisodes = row => episodeRange(row).map(episode => episode - zeroOffset)
        const isBeforeDelay = row => !customRouteSet.has(entry.route) && toSeconds(row.episodeDate) !== null && toSeconds(row.episodeDate) < toSeconds(row.delayedFrom)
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

    for (const { media, explicit, predictionNodes, total, zeroOffset, predict, custom } of mediaById.values()) {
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
        const canPredict = predict && (custom || new Set(nodes.filter(node => predictionNodes.has(node) && Number.isFinite(node.airingAt))
            .map(node => node.airingAt)).size >= 2)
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
            .map(node => formatEpisodeNode(node, media.duration))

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
 * Merges data/raw.json, data/sub.json, and data/dub.json into data/all.json grouped by AniList id.
 */
export function rebuildAllSchedule(updateManifest = true) {
    fs.mkdirSync(DATA_DIR, { recursive: true })
    const existingAll = readScheduleFile(ALL_SCHEDULE_PATH)
    const merged = new Map()

    for (const type of SCHEDULE_TYPES) {
        const entries = readScheduleFile(getSchedulePath(type))
        for (const entry of entries) {
            const episodes = entry?.schedule?.[type]
            if (!entry?.id || !Array.isArray(episodes) || episodes.length === 0) continue
            if (!merged.has(entry.id)) merged.set(entry.id, {})
            merged.get(entry.id)[type] = episodes
        }
    }

    const allSchedule = [...merged.entries()]
        .sort(([idA], [idB]) => idA - idB)
        .map(([id, groups]) => {
            const schedule = {}
            for (const type of SCHEDULE_TYPES) {
                if (groups[type]) schedule[type] = groups[type]
            }
            return { id, schedule }
        })

    const changed = JSON.stringify(allSchedule) !== JSON.stringify(existingAll)
    saveJSON(ALL_SCHEDULE_PATH, allSchedule, true)

    if (changed && updateManifest) {
        const lastUpdated = readLastUpdated()
        lastUpdated.all = past(new Date(), 0, true)
        saveJSON(LAST_UPDATED_PATH, lastUpdated, true)
    }

    console.log(`Rebuilt ${ALL_SCHEDULE_PATH} with ${allSchedule.length} anime entries${changed ? ' (updated).' : ' (no changes).'}`)
    return changed
}

/**
 * Fetches and writes data/{raw|sub|dub}.json from AnimeSchedule API v3,
 * then updates data/all.json and data/last-updated.json.
 */
export async function fetchScheduleByType(airType) {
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
    const existingSchedule = readScheduleFile(schedulePath)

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
        await delay(500)

        week++
        if (week > getWeeksInYear(year)) {
            week = 1
            year++
        }
    }

    // Preserve custom dub overrides exclusively for dub schedule.
    let customDubs = []
    let exactCustomDubs = []
    const customHistory = []
    if (airType === 'dub') {
        customDubs = loadJSON(path.join('./custom/custom-dubs.json'))
        exactCustomDubs = structuredClone(customDubs)
        if (customDubs?.length) {
            console.log(`Detected ${customDubs.length} custom dubs, handling...`)
            for (const dub of customDubs) {
                const episodeDate = new Date(dub.episodeDate)
                const delayedUntil = new Date(dub.delayedUntil)
                const releaseDate = delayedUntil >= episodeDate ? delayedUntil : episodeDate
                if (!dub.delayedIndefinitely && releaseDate < new Date()) {
                    customHistory.push(structuredClone(dub))
                    console.log(`Custom dub ${dub.route} has passed its release date ${releaseDate.toISOString()}, updating to reflect the next episode's air date.`)
                    dub.episodeDate = past(releaseDate, 1, true)
                    dub.episodeNumber = dub.episodeNumber + 1
                    delete dub.subtractedEpisodeNumber
                    dub.airingStatus = 'aired'
                    if (delayedUntil >= episodeDate) {
                        dub.delayedFrom = '0001-01-01T00:00:00Z'
                        dub.delayedUntil = '0001-01-01T00:00:00Z'
                        delete dub.delayedIndefinitely
                        delete dub.delayedText
                    }
                }
            }
        }
        customDubs = customDubs.filter(dub => {
            if (dub.episodes && dub.episodeNumber > dub.episodes) {
                console.log(`Removing ${dub.route} as it has exceeded the episode count (${dub.episodeNumber}/${dub.episodes}).`)
                return false
            }
            return true
        })
        const customSources = [...customDubs, ...customHistory]
        airingLists = [...airingLists.filter(entry => !customSources.some(dub => dub.route === entry.route)), ...customDubs]
    }

    const customSources = [...customDubs, ...customHistory]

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

    let airing = [
        ...airingLists,
        ...previousEntries.filter(entry => (!entry.airType || entry.airType === airType)
            && !airingLists.some(current => current.route === entry.route)
            && !customSources.some(dub => dub.route === entry.route)),
        ...customHistory.filter(entry => !airingLists.some(current => current.route === entry.route))
    ]

    const mediaID = /(?:https?:\/\/)?(?:www\.)?(?:myanimelist\.net\/anime\/|anilist\.co\/anime\/)(\d+)/
    const order = []

    const scheduleDetails = await Promise.all(airing.map(entry => entry.websites
        ? { route: entry.route, websites: entry.websites, dubEpisodeOverride: { overrideDate: entry.overrideDate } }
        : fetchAnimeScheduleAPI({ type: 'anime', route: entry.route, token: BEARER_TOKEN })))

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

    if (airType === 'dub' && customSources.length) {
        const customMedia = order.filter(entry => customSources.some(dub => dub.route === entry.route)).map(entry => entry.media)
        const overriddenRoutes = new Set(order.filter(entry => customMedia.some(media =>
            (media.id && media.id === entry.media.id) || (media.idMal && media.idMal === entry.media.idMal)
        )).map(entry => entry.route))
        airing = airing.filter(entry => customSources.includes(entry) || !overriddenRoutes.has(entry.route))
        for (const w of fetchedWeeks) w.entries = w.entries.filter(entry => !overriddenRoutes.has(entry.route))
    }

    const scheduleDetailsMap = new Map(scheduleDetails.filter(Boolean).map(detail => [detail.route, detail]))

    for (const entry of [...fetchedWeeks.flatMap(w => w.entries), ...airing]) {
        const detail = scheduleDetailsMap.get(entry.route)
        if (detail?.dubEpisodeOverride?.overrideDate) entry.overrideDate = detail.dubEpisodeOverride.overrideDate

        if (!customSources.includes(entry)) {
            const episodeDate = new Date(entry.episodeDate)
            episodeDate.setMinutes(Math.floor((episodeDate.getMinutes() + 1) / 5) * 5, 0)
            if (Number.isFinite(episodeDate.getTime())) entry.episodeDate = past(episodeDate, 0, true)
            if (entry.delayedFrom && toSeconds(entry.episodeDate) !== null) entry.delayedFrom = fixTime(entry.delayedFrom, entry.episodeDate)
            if (entry.delayedUntil && toSeconds(entry.episodeDate) !== null) entry.delayedUntil = fixTime(entry.delayedUntil, entry.episodeDate)
        }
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

    const customRoutes = customSources.map(dub => dub.route)
    const references = customHistory
        .filter(entry => customDubs.some(dub => dub.route === entry.route))
        .map(entry => ({
            ...entry,
            media: resolvedEntries.find(resolved => resolved.route === entry.route)?.media
        }))

    const schedule = buildSchedule(airType, fetchedWeeks, [...resolvedEntries, ...references], customRoutes, airingLists.map(entry => entry.route))

    // Retain existing indefinitely delayed entries if omitted from current fetch.
    for (const prev of existingSchedule) {
        const prevNodes = prev?.schedule?.[airType]
        if (!Array.isArray(prevNodes)) continue
        const hasSuspended = prevNodes.some(node => node.delayedIndefinitely)
        if (hasSuspended && !schedule.some(entry => entry.id === prev.id)) {
            schedule.push({ id: prev.id, schedule: { [airType]: prevNodes } })
        }
    }
    schedule.sort((a, b) => a.id - b.id)

    const scheduleWarning = checkThreshold(schedule, existingSchedule)
    if (scheduleWarning) changes.push(scheduleWarning)

    if (airType === 'dub' && JSON.stringify(customDubs) !== JSON.stringify(exactCustomDubs)) {
        console.log('Changes detected in custom dubs list... saved!')
        saveJSON(path.join('./custom/custom-dubs.json'), customDubs, true)
    }

    const scheduleChanged = JSON.stringify(schedule) !== JSON.stringify(existingSchedule)
    console.log(`(${label}) Saving ${schedule.length} anime entries to ${schedulePath}...`)
    saveJSON(schedulePath, schedule, true)

    if (scheduleChanged) {
        changes.push(`(${label}) Updated schedule (${schedule.length} anime)`)
    }

    const allChanged = rebuildAllSchedule(false)

    if (scheduleChanged || allChanged) {
        const lastUpdated = readLastUpdated()
        const updatedAt = past(new Date(), 0, true)
        if (scheduleChanged) lastUpdated[airType] = updatedAt
        if (allChanged) lastUpdated.all = updatedAt
        saveJSON(LAST_UPDATED_PATH, lastUpdated, true)
    }

    return changes
}
