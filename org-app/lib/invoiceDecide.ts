// One decision on several lines of an invoice (card 5b9650c3), with the inv_decide() of sql/57, line by line.
export type Saved = { saved: number; skipped: number; left: number; error?: string };

/** Saves the lines one after the other and stops at the first error; `left` tells how many did not go. The person's own
 *  line comes last in `lines`: its button is there until everything is saved, and the rule is made only then.
 *  Never at the same time: the database marks an invoice decided when its last line is, and two parallel writes would
 *  each still see the other's line open.
 *  A line that somebody has decided since the screen was read is skipped, except `again`, the one being changed. */
export async function decideEach<L extends { id: string }>(
  lines: L[], decidedNow: (ids: string[]) => Promise<Iterable<string>>, one: (line: L, last: boolean) => Promise<unknown>, again?: string,
): Promise<Saved> {
  let todo = lines, saved = 0;
  try {
    const taken = new Set(await decidedNow(lines.map(l => l.id)));
    todo = lines.filter(l => l.id === again || !taken.has(l.id));
    for (const l of todo) { await one(l, l === todo.at(-1)); saved++; }
    return { saved, skipped: lines.length - todo.length, left: 0 };
  } catch (e) {
    return { saved, skipped: lines.length - todo.length, left: todo.length - saved, error: (e as Error).message };
  }
}
