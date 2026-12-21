/** Only send status. Command text, output and timing functions stay on the host.
 * @param {import("@agex-ts/world").ScheduleStatusSnapshot} snapshot
 * @param {string | null} issue
 * @param {(spec: import("@agex-ts/world").ScheduleSpec) => boolean} canDelegate */
export function scheduleView(snapshot, issue, canDelegate) {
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
            canDelegate: canDelegate(spec),
            state,
            nextDue,
            hold,
            running: running && { due: running.due, started: running.started },
            last: last && { state: last.state, due: last.due, finished: last.finished, exit: last.exit },
        })),
        errors: Array.from(snapshot.errors.values(), ({ name, path, revision }) => ({ name, path, revision })),
    };
}
