import { useState } from 'react';

import { Panel } from '../../../../components/ui/panel/Panel';
import { ReadState } from '../../../../components/ui/read-state/ReadState';
import { RecordPage } from '../../../../components/ui/templates/RecordPage';
import type { CommitmentsRead } from '../../../../platform/dispatch/commitment-commands';
import type { RevisedView } from '../../../../platform/dispatch/commitment-shape';
import {
  useCommitments,
  useReadAgainAfterReplay,
  useReadAgainAfterRevision,
} from '../../../../platform/dispatch/use-commitment-queries';
import { COMMITMENT_WORDS } from '../../../../platform/problem/commitment-copy';
import { useSignedInSession } from '../../../../platform/session/use-permissions';
import '../dispatch-pages.css';
import './commitment-pages.css';
import { firstPromiseOf, standingSentence } from './commitment-presentation';
import { MoveDaySection } from './MoveDaySection';
import { ReplayNotice, ReplayPanel } from './MoveReplayed';
import { identitySentence, type OrderIdentity } from './order-identity';
import { promiseEntry } from './PromiseHistory';

/** What the read does not give, said where the officer would look for it: **no window, no extension and no consent of the Vendor are read here, and none is worked out from the days that are on the page.** */
function NotReadHere() {
  return (
    <Panel title="What this page does not show">
      <p className="commitment-note">
        The window the hub allows for moving a day, any extension and the Vendor’s agreement are not
        read here. Where a day is refused for the window, the refusal says so.
      </p>
      <p className="commitment-note">
        Melarc offers no delivery time: a day is all that is asked or promised.
      </p>
    </Panel>
  );
}

/**
 * The days an order is promised for (SLICE-002, E5, R8; a record page): **every promise the order has carried, oldest first, the one in force marked and the replaced ones kept and never edited**, who asked
 * and why told as a pair, and, for a session that holds the key and while a promise is in force, the one act of moving the day on a request. It shows what the API read gave and **works out nothing**: no window,
 * no remaining days, no price and no state; the date is the server's. The history is read under `delivery.read` and the act is behind a key of its own, so a session that holds only the read keeps the whole
 * history and is told what it may not do, and sends nothing.
 */
export function DeliveryCommitmentBody({
  orderId,
  identity,
}: {
  readonly orderId: string;
  /** Which order this is, from the order's own read: the header says it. */
  readonly identity: OrderIdentity;
}) {
  const me = useSignedInSession();
  const commitments = useCommitments(orderId, me !== undefined);
  const readAgainAfterMove = useReadAgainAfterRevision(orderId);
  const readAgainAfterReplay = useReadAgainAfterReplay(orderId);
  /**
   * A move that was done, sent again after a later move had replaced it (B10-04): what was recorded, and where the page is in reading the history **after** that answer. Until it has read it, the page states no day
   * and offers no move (it draws the notice and one way on, to read it again); once it has, it draws the history as read, with the notice above it.
   */
  const [replay, setReplay] = useState<
    { readonly recorded: RevisedView; readonly phase: 'reading' | 'failed' | 'read' } | undefined
  >(undefined);
  if (me === undefined) return null;
  const canRevise = me.holds('delivery.commitment.revise');

  /** Reads the history after the answer, and waits for it: the day the order is promised for is told from this read and never from the one the officer had before the move. */
  const readAfterReplay = (recorded: RevisedView): void => {
    setReplay({ recorded, phase: 'reading' });
    readAgainAfterReplay();
    void commitments.refetch().then((read) => {
      setReplay((current) =>
        current?.recorded === recorded
          ? { recorded, phase: read.isSuccess ? 'read' : 'failed' }
          : current,
      );
    });
  };

  return (
    <ReadState<CommitmentsRead>
      query={commitments}
      // A failed read after a replay is told by the page itself, with the one way on (reading again): one lost read is not told twice. Once the history is read, a later failure is the kit's line again.
      ownsRefreshFailure={replay !== undefined && replay.phase !== 'read'}
      operation="listDeliveryCommitments"
      permission="delivery.read"
      capability="see the days promised for a delivery"
      loadingLabel="Loading the days promised…"
      isEmpty={() => false}
      empty={null}
    >
      {(read) => {
        const inForce = read.items.at(-1);
        // What the page has in hand after a move that was replaced is the history of before: it states no day from it, draws no history and offers no move, until it has read the history again.
        const unread = replay !== undefined && replay.phase !== 'read';
        return (
          <RecordPage
            header={{
              code: 'The days promised',
              titleKind: 'name',
              sentence: [
                identitySentence(identity),
                unread ? COMMITMENT_WORDS.replay.standing : standingSentence(read.items),
              ]
                .filter((part) => part !== undefined)
                .join(' '),
            }}
            {...(replay === undefined
              ? {}
              : {
                  notice: (
                    <ReplayNotice
                      recorded={replay.recorded}
                      {...(replay.phase === 'read' && inForce !== undefined ? { inForce } : {})}
                    />
                  ),
                })}
            main={
              unread ? (
                <ReplayPanel
                  phase={replay.phase === 'failed' ? 'failed' : 'reading'}
                  onReadAgain={() => {
                    readAfterReplay(replay.recorded);
                  }}
                />
              ) : inForce === undefined ? (
                <Panel title="Every promise">
                  <p>This order has no promise on record: there is no day to show or to move.</p>
                </Panel>
              ) : (
                <MoveDaySection
                  orderId={orderId}
                  identity={identity}
                  version={read.etag}
                  inForce={inForce}
                  canRevise={canRevise}
                  onMoved={() => {
                    setReplay(undefined);
                    readAgainAfterMove();
                  }}
                  onReplaced={readAfterReplay}
                  onReload={() => commitments.refetch()}
                />
              )
            }
            side={<NotReadHere />}
            {...(inForce === undefined || unread
              ? {}
              : {
                  activity: {
                    title: 'Every promise',
                    entries: read.items.map((promise) =>
                      promiseEntry(promise, firstPromiseOf(read.items)),
                    ),
                    currentLabel: 'In force',
                  },
                })}
          />
        );
      }}
    </ReadState>
  );
}
