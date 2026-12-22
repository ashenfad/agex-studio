/** Only send status. Command text, output and timing functions stay on the host.
 * @param {import("@agex-ts/world").ScheduleStatusSnapshot} snapshot
 * @param {string | null} issue */
export function scheduleView(snapshot, issue) {
    return {
        commit: snapshot.commit,
        issue,
        schedules: Array.from(snapshot.schedules.values(), ({ spec, state, nextDue, hold, running, last }) => ({
            name: spec.name,
            path: spec.path,
            home: spec.home,
            revision: spec.revision,
            when: spec.when,
            tz: spec.tz,
            until: spec.until,
            paused: spec.paused,
            canWrite: spec.canWrite,
            state,
            nextDue,
            hold,
            running: running && { due: running.due, started: running.started },
            last: last && { state: last.state, due: last.due, finished: last.finished, exit: last.exit },
        })),
        errors: Array.from(snapshot.errors.values(), ({ name, path, revision }) => ({ name, path, revision })),
    };
}
