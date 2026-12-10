/**
 * Brain v2.2: the Grants lane joined to the project. EarnKit runs the existing program search (`find`, lib/v5) in
 * process for the founder's builder and keeps the top programs that fit on the project (`brain_projects.grants`), so
 * Chief needs no grant tool and no `day` call repeats the search. Only facts the catalog holds are kept: the id, the
 * title, the money line, the closing date and the gap `find` names. Nothing here changes `find` or `track`.
 */
/** One program as kept: catalog facts only. `closes` is a date, or absent for a rolling program. */
export type GrantProgram = { id: string; name: string; money: string; closes?: string; gap?: string };
/**
 * What the project keeps of the search. `on`: the date of the last search that answered. `tried`: the date of the
 * last try. `off`: why the lane is skipped (`no_project`: the grant record holds no project to search for), and
 * `said`: the date the brief said so ('' until then).
 */
export type GrantsKept = { on?: string; tried?: string; programs?: GrantProgram[]; off?: 'no_project'; said?: string };
