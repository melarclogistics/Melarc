import { Alert } from '../../../../components/ui/alert/Alert';
import { Button } from '../../../../components/ui/button/Button';
import { LoadingIndicator } from '../../../../components/ui/loading/LoadingIndicator';
import { Panel } from '../../../../components/ui/panel/Panel';
import type { CommitmentView, RevisedView } from '../../../../platform/dispatch/commitment-shape';
import { COMMITMENT_WORDS } from '../../../../platform/problem/commitment-copy';
import { serviceDateText } from '../../pickup/pickup-presentation';

/**
 * A move whose answer was lost, sent again **after a later move had replaced it** (SLICE-002, E5, R8, B10-04): the first request succeeded, and the answer to its retry is that promise as it stands now, replaced.
 * The page tells exactly that, in the day the officer asked for as the API recorded it, and **never as the day the order is promised for**: that is told only from a history read after the answer
 * (`ReplayNotice` carries the day in force of such a read, or none). It never offers another move from here: the form comes back once the history is read.
 */
const WORDS = COMMITMENT_WORDS.replay;

/** What was recorded, and that a later move replaced it; and, once the history was read after the answer, the day the order is promised for now. */
export function ReplayNotice({
  recorded,
  inForce,
}: {
  readonly recorded: RevisedView;
  /** The promise in force of a history read after the answer, where there is one: the only place a current day is told from. */
  readonly inForce?: CommitmentView;
}) {
  return (
    <Alert variant="success" announce>
      <p className="commitment-note">
        {WORDS.recorded(serviceDateText(recorded.commitment.committed_date))}
      </p>
      <p className="commitment-note">{WORDS.replaced}</p>
      {inForce === undefined ? null : (
        <p className="commitment-note">{WORDS.current(serviceDateText(inForce.committed_date))}</p>
      )}
    </Alert>
  );
}

/**
 * What stands in the place of the form and of the history until the history is read after the answer: that it is being read, or that it could not be, **with the one way on that there is, to read it again**.
 * No day is stated, and no move can be made from here: the page that sends a move is not drawn, so that nothing can send another.
 */
export function ReplayPanel({
  phase,
  onReadAgain,
}: {
  readonly phase: 'reading' | 'failed';
  readonly onReadAgain: () => void;
}) {
  return (
    <Panel title="Move the day">
      {phase === 'reading' ? (
        <LoadingIndicator label={WORDS.reading} />
      ) : (
        <>
          <Alert variant="danger" announce>
            <p>{WORDS.failed}</p>
          </Alert>
          <p>
            <Button type="button" variant="secondary" onClick={onReadAgain}>
              {WORDS.readAgain}
            </Button>
          </p>
        </>
      )}
      <p className="commitment-note">{WORDS.held}</p>
    </Panel>
  );
}
