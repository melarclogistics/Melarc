import type { ActorType, AttemptOutcome } from '../../../../platform/dispatch/confirmation-shape';
import { CALL_WORDS } from '../../../../platform/problem/dispatch-copy';
import { OUTCOME_WORDS } from '../dispatch-presentation';

/**
 * The words of the last call of a parcel **as the queue tells it** (SLICE-002, Batch 12): the call's outcome and, in brackets, who made it. A queue item carries the outcome and no day, so a reschedule is told
 * in the words that are true whether the recipient asked for another day or the call reached them and agreed nothing (`CALL_WORDS.lastCall`, a draft for the Product Owner); every other outcome is told as the
 * record tells it. The call form's own choice, which asks for a day, keeps `OUTCOME_WORDS.reschedule`.
 */
const LAST_CALL_WORDS: Readonly<Record<AttemptOutcome, string>> = {
  ...OUTCOME_WORDS,
  reschedule: CALL_WORDS.lastCall.reschedule,
};

export const lastCallText = (outcome: AttemptOutcome, by: ActorType | null): string =>
  `${LAST_CALL_WORDS[outcome]}${by === null ? '' : by === 'RIDER' ? ' (rider)' : ' (office)'}`;
