import { useId } from 'react';

import { Button } from '../../../../components/ui/button/Button';
import type { ReleaseOffer } from '../../../../platform/dispatch/run-release';

/**
 * What the run's page knows of the release, **worded and decided once** (SLICE-002, Batch 12, finding F): the answer of `releaseOfferOf` (may the run be released now, and is a release on its way), the
 * words of a hold (one table, `RELEASE_WORDS`) and the act that asks the question. The control at the head of the page and the control beside the blocker *The run has not been released for calls* are
 * both drawn from the same one, so that they cannot say two things.
 */
export interface ReleaseAct {
  readonly offer: ReleaseOffer;
  /** Why the release cannot be pressed, when it cannot: the same words wherever the control is drawn. */
  readonly words: string | undefined;
  /** Opens the one question (`ReleaseRunDialog`): it asks nothing of the API by itself. */
  readonly onRelease: () => void;
}

/**
 * **The control that releases a run for calls** (it is drawn in two places, from one `ReleaseAct`). Open: a button that opens the question. Held: the same button, shut, and (where `showWords`) the reason
 * beside it, in words. On its way: the same button, busy, that ignores a press. Nothing to release: nothing is drawn. The page's primary place says the reason in the line under the acts, which is the
 * record page's own place for it (`showWords` is off there), and the blocker's row says it under the button.
 */
export function ReleaseControl({
  act,
  variant,
  showWords = false,
}: {
  readonly act: ReleaseAct;
  readonly variant: 'primary' | 'secondary';
  readonly showWords?: boolean;
}) {
  const wordsId = useId();
  const { offer } = act;
  if (offer.kind === 'none') return null;
  const held = offer.kind === 'held';
  const said = held && showWords && act.words !== undefined;
  return (
    <>
      <Button
        type="button"
        variant={variant}
        disabled={held}
        loading={offer.kind === 'sending'}
        {...(said ? { 'aria-describedby': wordsId } : {})}
        onClick={act.onRelease}
      >
        Release for calls
      </Button>
      {said ? (
        <p id={wordsId} className="dispatch-run-hold">
          {act.words}
        </p>
      ) : null}
    </>
  );
}
