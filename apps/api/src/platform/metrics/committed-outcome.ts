/**
 * What an act that is counted learns while it runs and tells only once it has committed (SLICE-002, Batch 12, Part E; OBSERVABILITY_AND_RECOVERY.md section 2.2).
 *
 * **A committed outcome is counted once, after the transaction that made it.** The work of an act runs inside `OperationRunner.mutate`, whose coordinator may run it again (a policy restart), whose transaction may be
 * rolled back after the work has written (an audit event that could not be written, a deadline), and whose retry under an `Idempotency-Key` is answered from the store and writes nothing. A count made inside the work would
 * count an attempt that was taken back, twice, or a replay. So the work only **notes** what it did (`made`, once it has written something new), and the service **reads** the note after `mutate` has returned (`committed`):
 * a throw, a rollback and a replay never reach the reading line, and an attempt that begins again forgets what the one before knew (`begin`, the first statement of the work).
 *
 * It holds no identifier and counts nothing itself: what it carries is the closed class of the outcome (a result, a check, an actor) that the recording function turns into a label.
 */
export interface CommittedOutcome<T> {
  /** The first statement of the work: an attempt that begins again knows nothing of the one before. */
  begin(): void;
  /** The work has written something new and says what it came to. Not called for a replay, a refusal that wrote nothing, or an act that changed nothing. */
  made(outcome: T): void;
  /** After the transaction has committed: what the attempt that committed made, or nothing for a replay or an act that wrote nothing new. */
  committed(): T | undefined;
}

export function committedOutcome<T>(): CommittedOutcome<T> {
  let held: { readonly outcome: T } | undefined;
  return {
    begin: () => {
      held = undefined;
    },
    made: (outcome) => {
      held = { outcome };
    },
    committed: () => held?.outcome,
  };
}
