// noinspection JSUnresolvedReference,NpmUsedModulesInstalled

import { fetchScheduleByType } from './utils/schedule.js'

export async function fetchDubSchedule() {
    return fetchScheduleByType('dub')
}
