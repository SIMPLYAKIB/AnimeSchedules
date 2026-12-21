// noinspection JSUnresolvedReference,NpmUsedModulesInstalled

import fs from 'fs'
import { fetchRawSchedule } from './raw-schedule.js'
import { fetchSubSchedule } from './sub-schedule.js'
import { fetchDubSchedule } from './dub-schedule.js'
import { clearAllScheduleFiles, DATA_DIR, rebuildAllSchedule } from './utils/schedule.js'

fs.mkdirSync(DATA_DIR, { recursive: true })

// Changes to show in the commit description.
const changes = []

const runAll = process.argv.includes('update-all')

if (runAll) {
    clearAllScheduleFiles()
}

if (runAll || process.argv.includes('update-raw')) {
    const rawChanges = await fetchRawSchedule()
    changes.push(...rawChanges)
}

if (runAll || process.argv.includes('update-sub')) {
    const subChanges = await fetchSubSchedule()
    changes.push(...subChanges)
}

if (runAll || process.argv.includes('update-dub')) {
    const dubChanges = await fetchDubSchedule()
    changes.push(...dubChanges)
}

if (process.argv.includes('rebuild-all')) {
    const changed = rebuildAllSchedule()
    if (changed) changes.push('(All) Rebuilt combined schedule')
}

fs.writeFileSync('changes.txt', changes.join('\n'))
