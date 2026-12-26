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

type Answer = { product_id: string; account: string };
/** The final answer for lines marked as booked to a wrong account: a decision on each, then their marks in one write.
 *  Safe to press again after an error anywhere: a line that already has this answer is not decided twice (only the last
 *  one, when a rule goes with it), and the marks are written for every line.
 *  `seen`: the decisions on the screen. A line that got another one since then is somebody else's, and is left alone.
 *  `unmarked`: every decision is saved, the marks are not. */
export async function correctEach<L extends { id: string }>(
  lines: L[], answer: Answer, rule: boolean, seen: ReadonlyMap<string, { id: number }>,
  decidedNow: (ids: string[]) => Promise<ReadonlyMap<string, Answer & { id: number }>>,
  one: (line: L, last: boolean) => Promise<unknown>, mark: (lines: L[]) => Promise<unknown>,
): Promise<Saved & { unmarked?: boolean }> {
  let mine = lines, unmarked = false;
  try {
    const now = await decidedNow(lines.map(l => l.id));
    const has = (l: L) => { const d = now.get(l.id); return d?.product_id === answer.product_id && d.account === answer.account; };
    mine = lines.filter(l => has(l) || now.get(l.id)?.id === seen.get(l.id)?.id);
    const r = await decideEach(mine.filter(l => !has(l) || (rule && l === mine.at(-1))), async () => [], one);
    if (r.left) return { ...r, skipped: lines.length - mine.length };
    unmarked = true;
    if (mine.length) await mark(mine);
    return { saved: mine.length, skipped: lines.length - mine.length, left: 0 };
  } catch (e) {
    return { saved: 0, skipped: lines.length - mine.length, left: mine.length, error: (e as Error).message, unmarked };
  }
}
