// noinspection JSUnresolvedReference,NpmUsedModulesInstalled

import { fetchScheduleByType } from './utils/schedule.js'

export async function fetchRawSchedule() {
    return fetchScheduleByType('raw')
}
