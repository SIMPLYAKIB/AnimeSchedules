// noinspection JSUnresolvedReference,NpmUsedModulesInstalled

import Bottleneck from 'bottleneck'
import Fs from 'fs'
import Path from 'path'

export const DataDir = './data'
export const AllSchedulePath = Path.join(DataDir, 'all.json')
export const ScheduleTypes = ['Sub', 'Dub']

const MappingsUrl = 'https://raw.githubusercontent.com/SIMPLYAKIB/AnimeMappings/main/data/mappings.json'
const AniListGqlUrl = 'https://graphql.anilist.co'
const AnimeScheduleApiUrl = 'https://animeschedule.net/api/v3'
const UserAgent = 'AnimeSchedulesBot/1.0 (https://github.com/SIMPLYAKIB/AnimeSchedules)'

// ============================
// General Date / JSON Helpers
// ============================

export function GetSchedulePath(Type) {
    return Path.join(DataDir, `${Type.toLowerCase()}.json`)
}

function Delay(Ms) {
    return new Promise(Resolve => setTimeout(Resolve, Ms))
}

function Past(EpisodeDate, Weeks = 0, Skip) {
    if (EpisodeDate < new Date() || Skip) {
        return new Date(EpisodeDate.getTime() + ((7 * 24 * 60 * 60 * 1_000) * Weeks)).toISOString().slice(0, -5) + 'Z'
    }
    return EpisodeDate.toISOString().slice(0, -5) + 'Z'
}

function ToSeconds(Value) {
    if (Value === null || Value === undefined) return null
    const Milliseconds = new Date(Value).getTime()
    return Number.isFinite(Milliseconds) ? Math.floor(Milliseconds / 1_000) : null
}

function WeeksDifference(Date1, Date2) {
    return Math.round((new Date(Date2) - new Date(Date1)) / (1_000 * 60 * 60 * 24 * 7))
}

function DaysAgo(Date1, Date2 = new Date()) {
    return Math.floor((Date2 - Date1) / (1_000 * 60 * 60 * 24))
}

function MediaTypeMap(MediaType) {
    if (!MediaType) return null
    switch (MediaType.toUpperCase()?.replace('-', '_')?.replace('_CHINESE', '')) {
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

function GetCurrentYearAndWeek() {
    const Now = new Date()
    const Target = new Date(Date.UTC(Now.getUTCFullYear(), Now.getUTCMonth(), Now.getUTCDate()))
    const DayNumber = (Target.getUTCDay() + 6) % 7
    Target.setUTCDate(Target.getUTCDate() - DayNumber + 3)
    const Year = Target.getUTCFullYear()

    const FirstThursday = new Date(Date.UTC(Year, 0, 4))
    const FirstWeekStart = FirstThursday.getTime() - ((FirstThursday.getUTCDay() + 6) % 7) * 24 * 60 * 60 * 1_000
    const Week = Math.ceil((Target.getTime() - FirstWeekStart) / (7 * 24 * 60 * 60 * 1_000))
    return { Year, Week }
}

function GetWeeksInYear(Year) {
    return ((new Date(Date.UTC(Year, 0, 1)).getUTCDay() === 4) || (new Date(Date.UTC(Year, 11, 31)).getUTCDay() === 4)) ? 53 : 52
}

function CalculateWeeksToFetch() {
    const { Year, Week } = GetCurrentYearAndWeek()
    const WeeksInCurrentYear = GetWeeksInYear(Year)
    const TotalToFetch = 4
    const EndWeekRaw = Week + (TotalToFetch - 1)
    if (EndWeekRaw <= WeeksInCurrentYear) {
        return { StartYear: Year, StartWeek: Week, EndYear: Year, EndWeek: EndWeekRaw }
    }
    const NextYear = Year + 1
    const EndWeekNextYear = EndWeekRaw - WeeksInCurrentYear
    const WeeksInNextYear = GetWeeksInYear(NextYear)
    return { StartYear: Year, StartWeek: Week, EndYear: NextYear, EndWeek: Math.min(EndWeekNextYear, WeeksInNextYear) }
}

function ReadScheduleFile(FilePath) {
    if (!Fs.existsSync(FilePath)) return []
    try {
        const Data = JSON.parse(Fs.readFileSync(FilePath, 'utf8'))
        return Array.isArray(Data) ? Data : []
    } catch {
        return []
    }
}

function NowUnixSeconds() {
    return Math.floor(Date.now() / 1_000)
}

function StripMetadata(Entries) {
    return Entries.filter(Entry => Entry && typeof Entry === 'object' && 'AniListId' in Entry && (Array.isArray(Entry.Sub) || Array.isArray(Entry.Dub)))
}

function AreEpisodesEqual(ListA, ListB) {
    if (ListA === ListB) return true
    if (!Array.isArray(ListA) || !Array.isArray(ListB) || ListA.length !== ListB.length) return false
    for (let Index = 0; Index < ListA.length; Index++) {
        if (ListA[Index]?.Episode !== ListB[Index]?.Episode || ListA[Index]?.AiringAt !== ListB[Index]?.AiringAt) {
            return false
        }
    }
    return true
}

function AreEntriesEqual(EntryA, EntryB) {
    if (!EntryA || !EntryB) return false
    if (EntryA.AniListId !== EntryB.AniListId) return false
    if ((EntryA.MyAnimeListId ?? null) !== (EntryB.MyAnimeListId ?? null)) return false
    const HasSubA = 'Sub' in EntryA
    const HasSubB = 'Sub' in EntryB
    const HasDubA = 'Dub' in EntryA
    const HasDubB = 'Dub' in EntryB
    if (HasSubA !== HasSubB || HasDubA !== HasDubB) return false
    if (HasSubA && !AreEpisodesEqual(EntryA.Sub, EntryB.Sub)) return false
    if (HasDubA && !AreEpisodesEqual(EntryA.Dub, EntryB.Dub)) return false
    return true
}

/**
 * Compares new schedule entries per AniListId against existing file contents (ignoring { LastUpdated } and key order).
 * Keeps unchanged entries as-is, updates only changed ones, and overwrites the file ONCE at the very end
 * only if something actually changed.
 */
export function WriteScheduleIfChanged(FilePath, ScheduleEntries) {
    const ExistingEntries = StripMetadata(ReadScheduleFile(FilePath))
    const ExistingById = new Map(ExistingEntries.map(Entry => [Entry.AniListId, Entry]))

    let HasChanges = ExistingEntries.length === 0 || ExistingEntries.length !== ScheduleEntries.length
    const MergedEntries = ScheduleEntries.map((NewEntry, Index) => {
        const ExistingEntry = ExistingById.get(NewEntry.AniListId)
        if (ExistingEntry && AreEntriesEqual(ExistingEntry, NewEntry)) {
            if (ExistingEntries[Index]?.AniListId !== NewEntry.AniListId) HasChanges = true
            return ExistingEntry
        }
        HasChanges = true
        return NewEntry
    })

    if (!HasChanges) {
        return false
    }

    const Output = JSON.stringify([...MergedEntries, { LastUpdated: NowUnixSeconds() }], null, 2)
    Fs.mkdirSync(Path.dirname(FilePath), { recursive: true })
    Fs.writeFileSync(FilePath, Output)
    return true
}

// ===========================================
// SIMPLYAKIB/AnimeMappings Loader (cached per run)
// ===========================================

let CachedMappingsPromise = null

export function LoadMappings() {
    if (!CachedMappingsPromise) {
        CachedMappingsPromise = (async () => {
            const AniListToMal = new Map()
            const MalToAniList = new Map()
            try {
                const Res = await fetch(MappingsUrl, {
                    redirect: 'follow',
                    headers: { 'User-Agent': UserAgent }
                })
                if (!Res.ok) {
                    console.warn(`(Mappings) Failed to fetch SIMPLYAKIB/AnimeMappings: HTTP ${Res.status}`)
                    return { AniListToMal, MalToAniList }
                }
                const List = await Res.json()
                if (Array.isArray(List)) {
                    for (const Row of List) {
                        const AniListId = Number(Row?.AniListId)
                        const MalId = Number(Row?.MyAnimeListId)
                        if (Number.isInteger(AniListId) && AniListId > 0 && Number.isInteger(MalId) && MalId > 0) {
                            if (!AniListToMal.has(AniListId)) AniListToMal.set(AniListId, MalId)
                            if (!MalToAniList.has(MalId)) MalToAniList.set(MalId, AniListId)
                        }
                    }
                }
                console.log(`(Mappings) Loaded ${AniListToMal.size} AniList <-> MyAnimeList mappings from SIMPLYAKIB/AnimeMappings.`)
            } catch (Err) {
                console.warn('(Mappings) Error loading SIMPLYAKIB/AnimeMappings:', Err?.message || Err)
            }
            return { AniListToMal, MalToAniList }
        })()
    }
    return CachedMappingsPromise
}

function ResolveMyAnimeListId(AniListId, DirectMalId, AniListToMal) {
    if (Number.isInteger(DirectMalId) && DirectMalId > 0) {
        return { Value: DirectMalId, Source: 'anilist' }
    }
    const Mapped = AniListToMal?.get(Number(AniListId))
    if (Number.isInteger(Mapped) && Mapped > 0) {
        return { Value: Mapped, Source: 'mapping' }
    }
    return { Value: null, Source: 'none' }
}

// =======================================
// AniList GraphQL Client (30 req/min cap)
// =======================================

class AniListClient {
    Limiter = new Bottleneck({
        reservoir: 25,
        reservoirRefreshAmount: 25,
        reservoirRefreshInterval: 60 * 1_000,
        maxConcurrent: 1,
        minTime: 2_200
    })

    RateLimitPromise = null

    constructor() {
        this.Limiter.on('failed', async (Err, JobInfo) => {
            if ((JobInfo?.retryCount ?? 0) >= 4) {
                console.error(`(AniList) Request failed after ${JobInfo.retryCount} retries: ${Err?.status || Err?.message}`)
                return
            }

            if (Err?.status === 500 || Err?.status === 502 || Err?.status === 503) {
                console.warn(`(AniList) Server error (${Err.status}), retrying in 5s...`)
                return 5_000
            }

            const RetryAfter = Number(Err?.headers?.get?.('retry-after'))
            const WaitSec = Number.isFinite(RetryAfter) && RetryAfter > 0 ? RetryAfter + 1 : 61
            const WaitMs = Math.min(WaitSec, 120) * 1_000
            console.warn(`(AniList) Rate limit (${Err?.status || 'network'}). Waiting ${Math.ceil(WaitMs / 1_000)}s...`)
            if (!this.RateLimitPromise) {
                this.RateLimitPromise = Delay(WaitMs).then(() => {
                    this.RateLimitPromise = null
                })
            }
            return WaitMs
        })
    }

    /**
     * Fetches upcoming airing schedules from AniList for the next `MonthsAhead` months.
     * Batches `BatchSize` aliased Pages per HTTP request (~6 calls for 3 months).
     */
    async FetchAiringSchedules(MonthsAhead = 3, BatchSize = 5) {
        const Start = Math.floor(Date.now() / 1_000)
        const End = Start + (MonthsAhead * 30 * 24 * 60 * 60)
        const AllItems = []
        let StartPage = 1
        let HttpRequests = 0
        const MaxPages = 100

        while (StartPage <= MaxPages) {
            const PageNumbers = []
            for (let Offset = 0; Offset < BatchSize && (StartPage + Offset) <= MaxPages; Offset++) {
                PageNumbers.push(StartPage + Offset)
            }

            const Aliases = PageNumbers.map(PageNum => `
              p${PageNum}: Page(page: ${PageNum}, perPage: 50) {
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

            const Query = `query($start: Int, $end: Int) { ${Aliases} }`
            const Res = await this.AlRequest(Query, { start: Start, end: End })
            HttpRequests++

            const Data = Res?.data || {}
            let Stop = false
            for (const PageNum of PageNumbers) {
                const PageData = Data[`p${PageNum}`]
                if (!PageData) {
                    Stop = true
                    break
                }
                const List = PageData.airingSchedules || []
                AllItems.push(...List)
                if (!PageData.pageInfo?.hasNextPage || List.length === 0) {
                    Stop = true
                    break
                }
            }

            console.log(`(AniList Sub) Batch ${HttpRequests} (pages ${PageNumbers[0]}-${PageNumbers[PageNumbers.length - 1]}): total ${AllItems.length} airing items`)
            if (Stop) break
            StartPage += BatchSize
        }

        return { Start, End, Requests: HttpRequests, Items: AllItems }
    }

    AlRequest(Query, Variables) {
        const Options = {
            method: 'POST',
            credentials: 'omit',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json',
                'User-Agent': UserAgent
            },
            body: JSON.stringify({
                query: Query.replace(/\s+/g, ' ').trim(),
                variables: {
                    page: 1,
                    perPage: 50,
                    ...Variables
                }
            })
        }
        return this.HandleRequest(Options)
    }

    HandleRequest = this.Limiter.wrap(async Opts => {
        await this.RateLimitPromise
        let Res = {}
        try {
            Res = await fetch(AniListGqlUrl, Opts)
        } catch (Err) {
            if (!Res || Res.status !== 404) throw Err
        }
        if (!Res.ok && (Res.status === 429 || Res.status === 500 || Res.status === 502 || Res.status === 503)) {
            throw Res
        }

        // Proactively pause when 5 or fewer tokens remain so batched calls never hit HTTP 429.
        const Remaining = Number(Res.headers?.get?.('x-ratelimit-remaining'))
        if (Number.isFinite(Remaining) && Remaining <= 5) {
            const Reset = Number(Res.headers?.get?.('x-ratelimit-reset'))
            const WaitMs = (Number.isFinite(Reset) && Reset * 1_000 > Date.now())
                ? Math.min((Reset * 1_000 - Date.now()) + 1_000, 65_000)
                : 61_000
            console.warn(`(AniList) Rate-limit bucket nearly empty (${Remaining} left). Pausing ${Math.ceil(WaitMs / 1_000)}s...`)
            if (!this.RateLimitPromise) {
                this.RateLimitPromise = Delay(WaitMs).then(() => {
                    this.RateLimitPromise = null
                })
            }
        }

        let Json = null
        try {
            Json = await Res.json()
        } catch (Err) {
            if (Res.ok) console.log(`(AniList) Failed getting json from query: ${Err.status || 429} - ${Err?.message}`)
        }
        if (!Res.ok && Res.status !== 404) {
            if (Json) {
                for (const ErrItem of Json?.errors || []) {
                    console.log(`(AniList) Error occurred with json: ${ErrItem.status || 429} - ${ErrItem?.message}`)
                }
            } else {
                console.log(`(AniList) Unknown error occurred query: ${Res.status || 429} - ${Res?.message}`)
            }
        }
        return Json
    })
}

let AniListClientInstance = null
function GetAniListClient() {
    if (!AniListClientInstance) {
        AniListClientInstance = new AniListClient()
    }
    return AniListClientInstance
}

// =======================================
// AnimeSchedule API v3 Client (for Dubs)
// =======================================

const AnimeScheduleLimiter = new Bottleneck({
    reservoir: 100,
    reservoirRefreshAmount: 100,
    reservoirRefreshInterval: 60 * 1_000,
    maxConcurrent: 5,
    minTime: 550
})

let AnimeSchedulePausePromise = null
const AnimeRouteCache = new Map()
const InFlightRouteRequests = new Map()

function ParseRetryWaitMs(Headers, Attempt) {
    const RetryAfter = Headers?.get('retry-after')
    if (RetryAfter) {
        const Seconds = Number(RetryAfter)
        if (Number.isFinite(Seconds) && Seconds > 0) return (Seconds + 1) * 1_000
        const DateMs = Date.parse(RetryAfter)
        if (Number.isFinite(DateMs) && DateMs > Date.now()) return (DateMs - Date.now()) + 1_000
    }
    const Reset = Number(Headers?.get('x-ratelimit-reset'))
    if (Number.isFinite(Reset) && Reset > 0) {
        const ResetMs = Reset > 1e12 ? Reset : Reset * 1_000
        if (ResetMs > Date.now()) return Math.min((ResetMs - Date.now()) + 1_000, 120_000)
    }
    return Math.min(15 * (2 ** Attempt), 120) * 1_000
}

function PauseAnimeSchedule(Ms) {
    if (!AnimeSchedulePausePromise) {
        AnimeSchedulePausePromise = Delay(Ms).then(() => {
            AnimeSchedulePausePromise = null
        })
    }
    return AnimeSchedulePausePromise
}

async function FetchAnimeScheduleApi(Opts, MaxRetries = 5) {
    const Endpoint = Opts.Type === 'anime'
        ? `anime/${Opts.Route}`
        : `timetables/${Opts.AirType}?year=${Opts.Year}&week=${Opts.Week}`
    const Label = Opts.Type === 'anime'
        ? `anime route for: ${Opts.Route}`
        : `${Opts.AirType} timetables for Year ${Opts.Year}, Week ${Opts.Week}`

    for (let Attempt = 0; Attempt <= MaxRetries; Attempt++) {
        try {
            const Res = await AnimeScheduleLimiter.schedule(async () => {
                if (AnimeSchedulePausePromise) await AnimeSchedulePausePromise
                return fetch(`${AnimeScheduleApiUrl}/${Endpoint}`, {
                    method: 'GET',
                    headers: {
                        Authorization: `Bearer ${Opts.Token}`,
                        'User-Agent': UserAgent
                    }
                })
            })

            if (Res.status === 404) return null

            if (Res.status === 429 || Res.status >= 500) {
                if (Attempt < MaxRetries) {
                    const WaitMs = ParseRetryWaitMs(Res.headers, Attempt)
                    console.warn(`Rate/server limit (${Res.status}) for ${Label}. Pausing ${Math.ceil(WaitMs / 1_000)}s (retry ${Attempt + 1}/${MaxRetries})...`)
                    await PauseAnimeSchedule(WaitMs)
                    continue
                }
                const Err = new Error(`Fetch error for ${Label} with ${Res.status} after ${MaxRetries} retries`)
                Err.NoRetry = true
                throw Err
            }

            if (!Res.ok) {
                const Err = new Error(`Fetch error for ${Label} with ${Res.status}`)
                Err.NoRetry = true
                throw Err
            }

            if (Res.headers.get('x-ratelimit-remaining') === '0') {
                const WaitMs = ParseRetryWaitMs(Res.headers, 0)
                console.warn(`AnimeSchedule rate-limit bucket empty. Pausing ${Math.ceil(WaitMs / 1_000)}s...`)
                PauseAnimeSchedule(WaitMs)
            }

            return await Res.json()
        } catch (Err) {
            if (Err?.NoRetry) throw Err
            if (Attempt < MaxRetries) {
                const WaitMs = Math.min(5 * (2 ** Attempt), 60) * 1_000
                console.warn(`Network error for ${Label}. Retrying in ${Math.ceil(WaitMs / 1_000)}s (${Attempt + 1}/${MaxRetries})...`, Err?.message || Err)
                await Delay(WaitMs)
                continue
            }
            throw new Error(`Error fetching ${Label}: ${Err?.message || Err}`)
        }
    }
}

async function GetAnimeRouteDetail(Entry, Token) {
    if (Entry.websites) {
        return { route: Entry.route, websites: Entry.websites }
    }
    if (AnimeRouteCache.has(Entry.route)) {
        return AnimeRouteCache.get(Entry.route)
    }
    if (InFlightRouteRequests.has(Entry.route)) {
        return InFlightRouteRequests.get(Entry.route)
    }
    const RequestPromise = FetchAnimeScheduleApi({ Type: 'anime', Route: Entry.route, Token })
        .then(Detail => {
            AnimeRouteCache.set(Entry.route, Detail)
            return Detail
        })
        .finally(() => {
            InFlightRouteRequests.delete(Entry.route)
        })
    InFlightRouteRequests.set(Entry.route, RequestPromise)
    return RequestPromise
}

// ================================
// Schedule Builders & Formatters
// ================================

function EpisodeRange(Entry) {
    if (Entry.episodeNumber === null || Entry.episodeNumber === undefined) return []
    const End = Number(Entry.episodeNumber)
    const Start = Number(Entry.subtractedEpisodeNumber) || End
    if (!Number.isInteger(Start) || !Number.isInteger(End) || Start < 1 || Start > End) return []
    return Array.from({ length: End - Start + 1 }, (_, Index) => Start + Index)
}

function DelayKey(Entry) {
    const From = ToSeconds(Entry.delayedFrom)
    const Until = ToSeconds(Entry.delayedUntil)
    if (!From || From < 60 * 60 * 24 * 365 || (!Entry.delayedIndefinitely && (!Until || Until <= From))) return null
    return String(From)
}

function FormatEpisodeNode(Node) {
    return {
        Episode: Node.Episode,
        AiringAt: Node.AiringAt
    }
}

export function BuildSchedule(AirType, Weeks, ResolvedEntries, CurrentRoutes = ResolvedEntries.map(Entry => Entry.route), SourceAirType = AirType, AniListToMal = new Map()) {
    const RowsByRoute = new Map()

    for (const WeekItem of Weeks) {
        for (const Entry of WeekItem.Entries || []) {
            if (!Entry.route || (Entry.airType && Entry.airType !== SourceAirType)) continue
            if (!RowsByRoute.has(Entry.route)) RowsByRoute.set(Entry.route, [])
            RowsByRoute.get(Entry.route).push(Entry)
        }
    }

    const MediaById = new Map()
    for (const Entry of ResolvedEntries) {
        const Media = Entry.Media
        if (!Media?.id) continue
        if (!MediaById.has(Media.id)) {
            const Format = Media.format || MediaTypeMap(Entry.mediaTypes?.[0]?.route)
            MediaById.set(Media.id, {
                Media: { ...Media, format: Format },
                Routes: new Set([Entry.route]),
                MalConflict: false,
                Explicit: new Map(),
                Total: 0,
                ZeroOffset: Media.zeroEpisode ? 1 : 0
            })
        } else {
            const ExistingGroup = MediaById.get(Media.id)
            if (!ExistingGroup.Routes.has(Entry.route)) {
                ExistingGroup.Routes.add(Entry.route)
                console.warn(`(${AirType === 'dub' ? 'Dub' : 'Sub'}) Multiple routes share AniListId ${Media.id}: ${[...ExistingGroup.Routes].join(', ')}`)
            }
            if (!ExistingGroup.MalConflict && ExistingGroup.Media.idMal != null && Media.idMal != null && ExistingGroup.Media.idMal !== Media.idMal) {
                console.warn(`(${AirType === 'dub' ? 'Dub' : 'Sub'}) MyAnimeListId mismatch for AniListId ${Media.id}: ${ExistingGroup.Media.idMal} vs ${Media.idMal}; setting MyAnimeListId to null.`)
                ExistingGroup.Media.idMal = null
                ExistingGroup.MalConflict = true
            } else if (!ExistingGroup.MalConflict && ExistingGroup.Media.idMal == null && Media.idMal != null) {
                ExistingGroup.Media.idMal = Media.idMal
            }
        }
        const Group = MediaById.get(Media.id)
        const Rows = [...(RowsByRoute.get(Entry.route) || [])]
        const ZeroOffset = Media.zeroEpisode ? 1 : 0
        if (!Rows.length) Rows.push(Entry)
        const RowEpisodes = Row => EpisodeRange(Row).map(Episode => Episode - ZeroOffset)
        const IsBeforeDelay = Row => ToSeconds(Row.episodeDate) !== null && ToSeconds(Row.episodeDate) < ToSeconds(Row.delayedFrom)
        const IndefiniteFirst = Math.min(...Rows.filter(Row => Row.delayedIndefinitely && !IsBeforeDelay(Row)).flatMap(RowEpisodes))
        const DelayedGroups = new Map()

        for (const Row of Rows) {
            const Key = DelayKey(Row)
            if (!Key || IsBeforeDelay(Row)) continue
            const First = RowEpisodes(Row)[0]
            if (First !== undefined) DelayedGroups.set(Key, Math.min(DelayedGroups.get(Key) ?? Infinity, First))
        }

        for (const Row of Rows) {
            const Episodes = RowEpisodes(Row)
            const DelayedIndefinitely = !!Row.delayedIndefinitely && Episodes[0] === IndefiniteFirst
            const Key = DelayKey(Row)
            const Delayed = !Row.delayedIndefinitely && Key !== null && Episodes[0] === DelayedGroups.get(Key) && ToSeconds(Row.delayedUntil) >= ToSeconds(Row.episodeDate)
            const DateValue = Delayed && ToSeconds(Row.delayedUntil) > ToSeconds(Row.episodeDate) ? Row.delayedUntil : Row.episodeDate
            const AiringAt = ToSeconds(DateValue)
            if (AiringAt === null && !DelayedIndefinitely) continue
            for (const Episode of Episodes) {
                if (Episode < 0) continue
                const Node = DelayedIndefinitely
                    ? { Episode, DelayedIndefinitely: true }
                    : { Episode, AiringAt, ...(Delayed ? { Delayed: true } : {}) }
                Group.Explicit.set(Episode, Node)
            }
        }
        Group.Total = Math.max(Group.Total, Number(Rows.findLast(Row => Number(Row.episodes) > 0)?.episodes) || Number(Entry.episodes) || 0)
    }

    const Now = Date.now() / 1_000
    const Result = []

    for (const { Media, MalConflict, Explicit, Total, ZeroOffset } of MediaById.values()) {
        const LastEpisode = Math.min(
            Number(Media.episodes) > 0 ? Number(Media.episodes) : Infinity,
            Total > 0 ? Total - ZeroOffset : Infinity
        )
        const Nodes = [...Explicit.values()].filter(Node => Node.Episode <= LastEpisode).sort((A, B) => A.Episode - B.Episode)
        if (!Nodes.length) continue

        const IndefiniteEpisode = Math.min(...Nodes.filter(Node => Node.DelayedIndefinitely).map(Node => Node.Episode))
        const FilteredNodes = Nodes
            .filter(Node => !Node.DelayedIndefinitely && Node.Episode < IndefiniteEpisode && Number.isFinite(Node.AiringAt) && Node.AiringAt > Now)
            .sort((A, B) => A.AiringAt - B.AiringAt || A.Episode - B.Episode)
            .map(Node => FormatEpisodeNode(Node))

        if (!FilteredNodes.length) continue
        const ScheduleKey = AirType === 'dub' ? 'Dub' : 'Sub'
        const MyAnimeListId = MalConflict ? null : ResolveMyAnimeListId(Media.id, Media.idMal, AniListToMal).Value
        Result.push({
            AniListId: Media.id,
            MyAnimeListId,
            [ScheduleKey]: FilteredNodes
        })
    }

    return Result.sort((A, B) => A.AniListId - B.AniListId)
}

/**
 * Merges Sub and Dub schedule arrays by AniListId, preserving MyAnimeListId
 * (setting it to null with a warning if Sub and Dub disagree)
 * and always keeping both Sub and Dub keys (null when unavailable).
 */
export function BuildAllScheduleData(EntriesByType = {}) {
    const Merged = new Map()

    for (const Type of ScheduleTypes) {
        const ScheduleKey = Type
        const Entries = Array.isArray(EntriesByType[Type])
            ? StripMetadata(EntriesByType[Type])
            : StripMetadata(ReadScheduleFile(GetSchedulePath(Type)))
        for (const Entry of Entries) {
            const Episodes = Entry?.[ScheduleKey]
            if (!Entry?.AniListId || !Array.isArray(Episodes) || Episodes.length === 0) continue
            if (!Merged.has(Entry.AniListId)) {
                Merged.set(Entry.AniListId, { MyAnimeListId: Entry.MyAnimeListId ?? null, MalConflict: false })
            }
            const Group = Merged.get(Entry.AniListId)
            if (!Group.MalConflict && Group.MyAnimeListId != null && Entry.MyAnimeListId != null && Group.MyAnimeListId !== Entry.MyAnimeListId) {
                console.warn(`(All) MyAnimeListId mismatch for AniListId ${Entry.AniListId}: ${Group.MyAnimeListId} vs ${Entry.MyAnimeListId}; setting MyAnimeListId to null.`)
                Group.MyAnimeListId = null
                Group.MalConflict = true
            } else if (!Group.MalConflict && Group.MyAnimeListId == null && Entry.MyAnimeListId != null) {
                Group.MyAnimeListId = Entry.MyAnimeListId
            }
            Group[ScheduleKey] = Episodes
        }
    }

    return [...Merged.entries()]
        .sort(([IdA], [IdB]) => IdA - IdB)
        .map(([AniListId, Groups]) => ({
            AniListId,
            MyAnimeListId: Groups.MyAnimeListId ?? null,
            Sub: Groups.Sub ?? null,
            Dub: Groups.Dub ?? null
        }))
}

// =======================================
// Sub Schedule (AniList 3 Months Ahead)
// =======================================

export async function PrepareSubScheduleFromAniList(MonthsAhead = 3) {
    const Label = 'Sub'
    const SchedulePath = GetSchedulePath(Label)
    const Client = GetAniListClient()

    Fs.mkdirSync(DataDir, { recursive: true })
    console.log(`Getting sub airing schedule from AniList (${MonthsAhead} months ahead)...`)

    const [{ Requests, Items }, { AniListToMal }] = await Promise.all([
        Client.FetchAiringSchedules(MonthsAhead),
        LoadMappings()
    ])

    const Grouped = new Map()
    let SkippedInvalid = 0
    let DuplicateExactSkipped = 0
    let DuplicateConflicts = 0
    let DirectMalCount = 0
    let MappedMalCount = 0
    let NullMalCount = 0
    let AdultAnimeCount = 0
    const FormatCounts = {}
    const CountryCounts = {}

    for (const Item of Items) {
        const Media = Item?.media
        const AniListId = Number(Media?.id)
        const Episode = Number(Item?.episode)
        const AiringAt = Number(Item?.airingAt)
        if (!Number.isInteger(AniListId) || AniListId <= 0 || !Number.isInteger(Episode) || Episode < 0 || !Number.isFinite(AiringAt) || AiringAt <= 0) {
            SkippedInvalid++
            continue
        }

        if (!Grouped.has(AniListId)) {
            const MalInfo = ResolveMyAnimeListId(AniListId, Media.idMal, AniListToMal)
            if (MalInfo.Source === 'anilist') DirectMalCount++
            else if (MalInfo.Source === 'mapping') MappedMalCount++
            else NullMalCount++

            if (Media.isAdult) AdultAnimeCount++
            const Fmt = Media.format || 'UNKNOWN'
            FormatCounts[Fmt] = (FormatCounts[Fmt] || 0) + 1
            const Country = Media.countryOfOrigin || 'UNKNOWN'
            CountryCounts[Country] = (CountryCounts[Country] || 0) + 1

            Grouped.set(AniListId, {
                AniListId,
                MyAnimeListId: MalInfo.Value,
                EpisodesByNumber: new Map()
            })
        }

        const Entry = Grouped.get(AniListId)
        const Existing = Entry.EpisodesByNumber.get(Episode)
        if (Existing !== undefined) {
            if (Existing === AiringAt) {
                DuplicateExactSkipped++
            } else {
                DuplicateConflicts++
                console.warn(`(Sub) Duplicate Episode ${Episode} for AniListId ${AniListId}: ${Existing} vs ${AiringAt}; keeping latest (${AiringAt})`)
                Entry.EpisodesByNumber.set(Episode, AiringAt)
            }
        } else {
            Entry.EpisodesByNumber.set(Episode, AiringAt)
        }
    }

    const Schedule = [...Grouped.values()]
        .map(Entry => ({
            AniListId: Entry.AniListId,
            MyAnimeListId: Entry.MyAnimeListId,
            Sub: [...Entry.EpisodesByNumber.entries()]
                .map(([Episode, AiringAt]) => ({ Episode, AiringAt }))
                .sort((A, B) => A.AiringAt - B.AiringAt || A.Episode - B.Episode)
        }))
        .sort((A, B) => A.AniListId - B.AniListId)

    if (Schedule.length === 0) {
        console.error(`(${Label}) Error: Fetched AniList schedule is empty, aborting to avoid overwriting ${SchedulePath} with empty data.`)
        process.exit(1)
    }

    console.log(`(Sub) AniList summary: ${Requests} requests, ${Items.length} raw items -> ${Schedule.length} unique anime`)
    console.log(`(Sub) MyAnimeListId sources: direct=${DirectMalCount}, mapping=${MappedMalCount}, null=${NullMalCount}`)
    console.log(`(Sub) Metadata: isAdult=${AdultAnimeCount}, skippedInvalid=${SkippedInvalid}, duplicateExact=${DuplicateExactSkipped}, duplicateConflicts=${DuplicateConflicts}`)
    console.log(`(Sub) Formats: ${JSON.stringify(FormatCounts)} | Countries: ${JSON.stringify(CountryCounts)}`)

    return { Label, SchedulePath, Schedule }
}

// ==============================================
// Dub Schedule (AnimeSchedule.net, no MAL-Dubs)
// ==============================================

export async function PrepareDubScheduleFromAnimeSchedule() {
    const AirType = 'dub'
    const Label = 'Dub'
    const SchedulePath = GetSchedulePath(Label)

    const BearerToken = process.env.ANIMESCHEDULE_TOKEN
    if (!BearerToken) {
        throw new Error('Error: ANIMESCHEDULE_TOKEN environment variable is not defined.')
    }

    Fs.mkdirSync(DataDir, { recursive: true })
    const { AniListToMal, MalToAniList } = await LoadMappings()

    let AiringLists = []
    const FetchedWeeks = []

    console.log('Getting dub airing schedule from AnimeSchedule (no MAL-Dubs filter)...')

    const { StartYear, StartWeek, EndYear, EndWeek } = CalculateWeeksToFetch()
    let Year = StartYear
    let Week = StartWeek
    for (let Previous = 0; Previous < 3; Previous++) {
        if (--Week < 1) Week = GetWeeksInYear(--Year)
    }

    while (Year < EndYear || (Year === EndYear && Week <= EndWeek)) {
        console.log(`Fetching dub timetables (Year ${Year}, Week ${Week})...`)
        const FetchedData = await FetchAnimeScheduleApi({ Type: 'timetables', AirType, Year, Week, Token: BearerToken })
        if (FetchedData) {
            FetchedWeeks.push({ Year, Week, Entries: structuredClone(FetchedData) })
            if (Year > StartYear || (Year === StartYear && Week >= StartWeek)) {
                const NewEntries = FetchedData.filter(Item => !AiringLists.some(Existing => Existing.route === Item.route))
                AiringLists = [...AiringLists, ...NewEntries]
            }
        }

        Week++
        if (Week > GetWeeksInYear(Year)) {
            Week = 1
            Year++
        }
    }

    AiringLists = AiringLists
        .filter(Item => !Item.airType || Item.airType === AirType)
        .sort((A, B) => A.title.localeCompare(B.title))
    console.log(`Retrieved ${AiringLists.length} current/future dub entries across ${new Set(AiringLists.map(Entry => Entry.route)).size} routes.`)

    const PreviousEntries = [...new Map(
        FetchedWeeks
            .filter(WeekItem => WeekItem.Year < StartYear || (WeekItem.Year === StartYear && WeekItem.Week < StartWeek))
            .flatMap(WeekItem => WeekItem.Entries)
            .map(Entry => [Entry.route, Entry])
    ).values()]

    const Airing = [
        ...AiringLists,
        ...PreviousEntries.filter(Entry => (!Entry.airType || Entry.airType === AirType)
            && !AiringLists.some(Current => Current.route === Entry.route))
    ]

    const AniListIdRegex = /(?:https?:\/\/)?(?:www\.)?anilist\.co\/anime\/(\d+)/
    const MalIdRegex = /(?:https?:\/\/)?(?:www\.)?myanimelist\.net\/anime\/(\d+)/
    const Order = []

    const ScheduleDetails = await Promise.all(Airing.map(Entry => GetAnimeRouteDetail(Entry, BearerToken)))
    let MappedFallbackCount = 0

    Airing.forEach((Entry, Index) => {
        const Detail = ScheduleDetails[Index]
        const AniListMatch = Detail?.websites?.aniList?.match(AniListIdRegex)
        const MalMatch = Detail?.websites?.mal?.match(MalIdRegex)
        const DirectAniListId = AniListMatch ? Number(AniListMatch[1]) : null
        const DirectMalId = MalMatch ? Number(MalMatch[1]) : null

        if (DirectAniListId && DirectMalId) {
            const Media = { id: DirectAniListId, idMal: DirectMalId, format: null, episodes: null }
            Order.push({ Route: Entry.route, Media })
            console.log(`(${Label}) Resolved route ${Entry.route} directly from AnimeSchedule (AniList ${DirectAniListId}, MAL ${DirectMalId})`)
            return
        }

        if (DirectAniListId) {
            const MappedMalId = AniListToMal.get(DirectAniListId) ?? null
            const Media = { id: DirectAniListId, idMal: MappedMalId, format: null, episodes: null }
            Order.push({ Route: Entry.route, Media })
            if (MappedMalId) MappedFallbackCount++
            console.log(`(${Label}) Resolved route ${Entry.route} via AnimeSchedule AniList ${DirectAniListId} (mapping MyAnimeListId: ${MappedMalId})`)
            return
        }

        if (DirectMalId) {
            const MappedAniListId = MalToAniList.get(DirectMalId)
            if (MappedAniListId) {
                const Media = { id: MappedAniListId, idMal: DirectMalId, format: null, episodes: null }
                Order.push({ Route: Entry.route, Media })
                MappedFallbackCount++
                console.log(`(${Label}) Resolved route ${Entry.route} via SIMPLYAKIB/AnimeMappings MAL ${DirectMalId} -> AniList ${MappedAniListId}`)
            } else {
                console.log(`(${Label}) Failed to resolve route ${Entry.route} via MAL ID ${DirectMalId}`)
            }
            return
        }

        console.log(`(${Label}) Failed to find an AniList/MAL URL for route ${Entry.route}`)
    })

    if (MappedFallbackCount > 0) {
        console.log(`(${Label}) Filled ${MappedFallbackCount} missing route mappings via SIMPLYAKIB/AnimeMappings.`)
    }

    for (const Entry of [...FetchedWeeks.flatMap(WeekItem => WeekItem.Entries), ...Airing]) {
        const OpenEndedDelay = new Date(Entry.delayedFrom).getUTCFullYear() > 1
            && new Date(Entry.delayedFrom) < new Date()
            && (Entry.delayedUntil == null || new Date(Entry.delayedUntil).getUTCFullYear() <= 1)
        if (OpenEndedDelay || (WeeksDifference(Entry.delayedFrom, Past(new Date(), 0, true)) <= 4
            && new Date(Entry.delayedFrom) > new Date(Entry.delayedUntil)
            && DaysAgo(new Date(Entry.delayedFrom)) >= -4)) Entry.delayedIndefinitely = true
    }

    const ResolvedEntries = Airing
        .map(Entry => ({ ...Entry, Media: Order.find(Item => Item.Route === Entry.route)?.Media }))
        .filter(Entry => Boolean(Entry.Media))

    const Schedule = BuildSchedule(AirType, FetchedWeeks, ResolvedEntries, AiringLists.map(Entry => Entry.route), AirType, AniListToMal)

    if (Schedule.length === 0) {
        throw new Error(`(${Label}) Fetched schedule is empty, aborting to avoid overwriting ${SchedulePath} with empty data.`)
    }

    return { Label, SchedulePath, Schedule }
}
