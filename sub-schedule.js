// noinspection JSUnresolvedReference,NpmUsedModulesInstalled

import { fetchScheduleByType } from './utils/schedule.js'

export async function fetchSubSchedule() {
    return fetchScheduleByType('sub')
}
