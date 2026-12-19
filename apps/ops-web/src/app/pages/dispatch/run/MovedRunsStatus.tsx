import { Alert } from '../../../../components/ui/alert/Alert';
import { Button } from '../../../../components/ui/button/Button';
import { MOVE_WORDS } from '../../../../platform/problem/run-copy';
import { movedLinesOf, type MovedRuns } from './moved-runs';

/**
 * What the page says of the reads that follow a move to another draft (Batch 11, finding 07), under the notice that says the parcels were moved: that the runs are being read, that both were read again once
 * both have answered, and, for a read that failed, **that the refresh failed and the move did not** (`MOVE_WORDS`), with a retry that reads the run the parcels went to and does nothing else.
 */
export function MovedRunsStatus({
  moved,
  onReadOther,
}: {
  readonly moved: MovedRuns;
  readonly onReadOther: () => void;
}) {
  const lines = movedLinesOf(moved);
  return (
    <>
      {lines.status === undefined ? null : <p role="status">{lines.status}</p>}
      {lines.thisRunNotRead === undefined ? null : (
        <Alert variant="danger" announce>
          <p>{lines.thisRunNotRead}</p>
        </Alert>
      )}
      {lines.otherRunNotRead === undefined ? null : (
        <Alert
          variant="danger"
          announce
          action={
            <Button type="button" variant="secondary" onClick={onReadOther}>
              {MOVE_WORDS.readOtherAgain}
            </Button>
          }
        >
          <p>{lines.otherRunNotRead.words}</p>
          <p>{lines.otherRunNotRead.problem}</p>
        </Alert>
      )}
    </>
  );
}
