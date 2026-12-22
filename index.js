// noinspection JSUnresolvedReference,NpmUsedModulesInstalled

import fs from 'fs'
import { fetchRawSchedule } from './raw-schedule.js'
import { fetchSubSchedule } from './sub-schedule.js'
import { fetchDubSchedule } from './dub-schedule.js'
import {
    ALL_SCHEDULE_PATH,
    buildAllScheduleData,
    DATA_DIR,
    prepareScheduleByType,
    rebuildAllSchedule,
    SCHEDULE_TYPES,
    writeScheduleIfChanged
} from './utils/schedule.js'

fs.mkdirSync(DATA_DIR, { recursive: true })

// Changes to show in the commit description.
const changes = []

const runAll = process.argv.includes('update-all')

if (runAll) {
    // 1. Prepare all 4 datasets first without modifying any files on disk.
    const prepared = {}
    for (const type of SCHEDULE_TYPES) {
        const result = await prepareScheduleByType(type)
        prepared[type] = result
        changes.push(...result.notes)
    }
    const preparedAll = buildAllScheduleData({
        raw: prepared.raw.schedule,
        sub: prepared.sub.schedule,
        dub: prepared.dub.schedule
    })

    // 2. Compare each of the 4 against disk (ignoring lastUpdated) and empty+rewrite only if missing or changed.
    for (const type of SCHEDULE_TYPES) {
        const { label, schedulePath, schedule } = prepared[type]
        const updated = writeScheduleIfChanged(schedulePath, schedule)
        if (updated) {
            console.log(`(${label}) Updated ${schedulePath} with ${schedule.length} anime entries and new lastUpdated timestamp.`)
            changes.push(`(${label}) Updated schedule (${schedule.length} anime)`)
        } else {
            console.log(`(${label}) No changes for ${schedulePath}; leaving file and lastUpdated unchanged.`)
        }
    }

    const allUpdated = writeScheduleIfChanged(ALL_SCHEDULE_PATH, preparedAll)
    if (allUpdated) {
        console.log(`Updated ${ALL_SCHEDULE_PATH} with ${preparedAll.length} anime entries and new lastUpdated timestamp.`)
        changes.push(`(All) Updated combined schedule (${preparedAll.length} anime)`)
    } else {
        console.log(`No changes for ${ALL_SCHEDULE_PATH}; leaving file and lastUpdated unchanged.`)
    }
} else {
    if (process.argv.includes('update-raw')) {
        const rawChanges = await fetchRawSchedule()
        changes.push(...rawChanges)
    }

    if (process.argv.includes('update-sub')) {
        const subChanges = await fetchSubSchedule()
        changes.push(...subChanges)
    }

    if (process.argv.includes('update-dub')) {
        const dubChanges = await fetchDubSchedule()
        changes.push(...dubChanges)
    }

    if (process.argv.includes('rebuild-all')) {
        const changed = rebuildAllSchedule()
        if (changed) changes.push('(All) Rebuilt combined schedule')
    }
}

fs.writeFileSync('changes.txt', changes.join('\n'))
