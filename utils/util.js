import path from 'path'
import fs from 'fs'

/**
 * @param {number} t Delay in milliseconds.
 * @return {Promise<void>} Resolves after the delay.
 */
export const sleep = t => new Promise(resolve => setTimeout(resolve, t).unref?.())

/**
 * @param {Date} episodeDate The date to compare and correct
 * @param {number} weeks The number of weeks past the episodeDate
 * @param {boolean} skip Add the specified number of weeks regardless of the episodeDate having past
 * @returns {String} The corrected Date as an ISOString
 */
export function past(episodeDate, weeks = 0, skip) {
    if (episodeDate < new Date() || skip) return new Date(episodeDate.getTime() + ((7 * 24 * 60 * 60 * 1_000) * weeks)).toISOString().slice(0, -5) + 'Z'
    return episodeDate.toISOString().slice(0, -5) + 'Z'
}

/**
 * @param {string|number|Date|null|undefined} value Any value accepted by the Date constructor.
 * @return {number|null} Whole seconds since the Unix epoch, or null if the value is missing or invalid.
 */
export function toSeconds(value) {
    if (value === null || value === undefined) return null
    const milliseconds = new Date(value).getTime()
    return Number.isFinite(milliseconds) ? Math.floor(milliseconds / 1_000) : null
}

/**
 * Estimates the typical time between episodes using the median interval.
 * @param {Array<{airingAt: number, episode: number}>} nodes Airing entries sorted by episode, with airingAt in seconds.
 * @return {number} Median seconds per episode, or one week (604800) if no valid intervals exist.
 */
export function cadence(nodes) {
    const intervals = []
    for (let index = 1; index < nodes.length; index++) {
        const current = nodes[index]
        const previous = nodes[index - 1]
        const elapsed = current.airingAt - previous.airingAt
        if (elapsed > 0 && current.episode > previous.episode) intervals.push(elapsed / (current.episode - previous.episode))
    }
    if (!intervals.length) return 7 * 24 * 60 * 60
    intervals.sort((a, b) => a - b)
    return Math.round(intervals[Math.floor((intervals.length - 1) / 2)])
}

/**
 * @param {String} date1 The first date to compare
 * @param {String} date2 The second date to compare
 * @returns {number} The number of weeks difference between the two dates rounded to the nearest integer.
 */
export function weeksDifference(date1, date2) {
    return Math.round((new Date(date2) - new Date(date1)) / (1_000 * 60 * 60 * 24 * 7))
}

export function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms))
}

export function mediaTypeMap(mediaType) {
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

export function getCurrentYearAndWeek() {
    const now = new Date()
    const target = new Date(now.valueOf())
    const dayNumber = (now.getDay() + 6) % 7
    target.setDate(target.getDate() - dayNumber + 3)
    const year = target.getFullYear()

    const firstThursday = new Date(year, 0, 4)
    const week = Math.ceil((target - (firstThursday.getTime() - ((firstThursday.getDay() + 6) % 7) * 24 * 60 * 60 * 1_000)) / (7 * 24 * 60 * 60 * 1_000))
    return { year, week }
}

export function getWeeksInYear(year) {
    return ((new Date(year, 0, 1).getDay() === 4) || (new Date(year, 11, 31).getDay() === 4)) ? 53 : 52
}

export function calculateWeeksToFetch() {
    const { year, week } = getCurrentYearAndWeek()
    const weeksInCurrentYear = getWeeksInYear(year)
    const totalToFetch = 4
    const endWeekRaw = week + (totalToFetch - 1)
    if (endWeekRaw <= weeksInCurrentYear) {
        return { startYear: year, startWeek: week, endYear: year, endWeek: endWeekRaw }
    } else {
        const nextYear = year + 1
        const endWeekNextYear = endWeekRaw - weeksInCurrentYear
        const weeksInNextYear = getWeeksInYear(nextYear)
        return { startYear: year, startWeek: week, endYear: nextYear, endWeek: Math.min(endWeekNextYear, weeksInNextYear) }
    }
}

/**
 * @param {Date} date1 The date to be compared to date2 (or today)
 * @param {Date} [date2=new Date()] The most recent date to be compared (leave empty for today's date).
 * @returns {number} The number of days difference between the specified date and today.
 */
export function daysAgo(date1, date2 = new Date()) {
    return Math.floor((date2 - date1) / (1_000 * 60 * 60 * 24))
}

export function fixTime(delayedDate, episodeDate, modify) {
    const delayed = new Date(delayedDate)
    const episodeAt = new Date(episodeDate)
    if (modify) delayed.setDate(delayed.getDate() + (episodeAt.getDay() - delayed.getDay()))
    delayed.setUTCHours(episodeAt.getUTCHours())
    delayed.setUTCMinutes(episodeAt.getUTCMinutes())
    delayed.setUTCSeconds(episodeAt.getUTCSeconds())
    return past(delayed, 0, false)
}

/** Remove absent values throughout JSON data while retaining false, zero and empty strings. */
export function omitNullish(value) {
    const present = item => item !== null && item !== undefined && (typeof item !== 'number' || Number.isFinite(item))
    if (Array.isArray(value)) return value.filter(present).map(omitNullish)
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).filter(([, item]) => present(item)).map(([key, item]) => [key, omitNullish(item)]))
    }
    return value
}

function ensureDirectoryExists(filePath) {
    const dir = path.dirname(filePath)
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true })
    }
}

export function saveJSON(filePath, data, prettyPrint = false) {
    ensureDirectoryExists(filePath)
    fs.writeFileSync(filePath, JSON.stringify(data, null, prettyPrint ? 2 : 0))
}
