// noinspection JSUnresolvedReference,NpmUsedModulesInstalled

import fs from 'fs'
import {
    ALL_SCHEDULE_PATH,
    buildAllScheduleData,
    DATA_DIR,
    prepareDubScheduleFromAnimeSchedule,
    prepareSubScheduleFromAniList,
    writeScheduleIfChanged
} from './utils/schedules.js'

fs.mkdirSync(DATA_DIR, { recursive: true })

// Changes to show in the commit description.
const changes = []

// 1. Prepare Sub, Dub, and combined All datasets in memory first without touching disk.
const subResult = await prepareSubScheduleFromAniList(3)
const dubResult = await prepareDubScheduleFromAnimeSchedule()
changes.push(...subResult.notes, ...dubResult.notes)

const preparedAll = buildAllScheduleData({
    sub: subResult.schedule,
    dub: dubResult.schedule
})

// 2. Compare each file against disk (ignoring LastUpdated) and rewrite only if missing or changed.
for (const { label, schedulePath, schedule } of [subResult, dubResult]) {
    const updated = writeScheduleIfChanged(schedulePath, schedule)
    if (updated) {
        console.log(`(${label}) Updated ${schedulePath} with ${schedule.length} anime entries and new LastUpdated timestamp.`)
        changes.push(`(${label}) Updated schedule (${schedule.length} anime)`)
    } else {
        console.log(`(${label}) No changes for ${schedulePath}; leaving file and LastUpdated unchanged.`)
    }
}

const allUpdated = writeScheduleIfChanged(ALL_SCHEDULE_PATH, preparedAll)
if (allUpdated) {
    console.log(`Updated ${ALL_SCHEDULE_PATH} with ${preparedAll.length} anime entries and new LastUpdated timestamp.`)
    changes.push(`(All) Updated combined schedule (${preparedAll.length} anime)`)
} else {
    console.log(`No changes for ${ALL_SCHEDULE_PATH}; leaving file and LastUpdated unchanged.`)
}

fs.writeFileSync('changes.txt', changes.join('\n'))
