// noinspection JSUnresolvedReference,NpmUsedModulesInstalled

import Fs from 'fs'
import {
    AllSchedulePath,
    BuildAllScheduleData,
    DataDir,
    PrepareDubScheduleFromAnimeSchedule,
    PrepareSubScheduleFromAniList,
    WriteScheduleIfChanged
} from './utils/schedules.js'

Fs.mkdirSync(DataDir, { recursive: true })

// 1. Fetch Sub first (AniList).
const SubResult = await PrepareSubScheduleFromAniList(3)

// 2. Fetch Dub second (AnimeSchedule.net). If it fails, keep the existing data/dub.json
//    and still update data/sub.json and data/all.json.
let DubResult = null
try {
    DubResult = await PrepareDubScheduleFromAnimeSchedule()
} catch (Err) {
    console.error(`(Dub) Failed to update dub schedule; keeping existing data/dub.json unchanged. ${Err?.message || Err}`)
}

const PreparedAll = BuildAllScheduleData({
    Sub: SubResult.Schedule,
    ...(DubResult ? { Dub: DubResult.Schedule } : {})
})

// 3. Compare each file against disk (ignoring LastUpdated) and overwrite once only if changed.
for (const Result of [SubResult, DubResult].filter(Boolean)) {
    const { Label, SchedulePath, Schedule } = Result
    const Updated = WriteScheduleIfChanged(SchedulePath, Schedule)
    if (Updated) {
        console.log(`(${Label}) Updated ${SchedulePath} with ${Schedule.length} anime entries and new LastUpdated timestamp.`)
    } else {
        console.log(`(${Label}) No changes for ${SchedulePath}; leaving file and LastUpdated unchanged.`)
    }
}

const AllUpdated = WriteScheduleIfChanged(AllSchedulePath, PreparedAll)
if (AllUpdated) {
    console.log(`Updated ${AllSchedulePath} with ${PreparedAll.length} anime entries and new LastUpdated timestamp.`)
} else {
    console.log(`No changes for ${AllSchedulePath}; leaving file and LastUpdated unchanged.`)
}
