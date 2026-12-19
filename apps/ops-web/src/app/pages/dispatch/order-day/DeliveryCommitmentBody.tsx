import { Panel } from '../../../../components/ui/panel/Panel';
import { ReadState } from '../../../../components/ui/read-state/ReadState';
import { RecordPage } from '../../../../components/ui/templates/RecordPage';
import type { CommitmentsRead } from '../../../../platform/dispatch/commitment-commands';
import {
  useCommitments,
  useReadAgainAfterRevision,
} from '../../../../platform/dispatch/use-commitment-queries';
import { useSignedInSession } from '../../../../platform/session/use-permissions';
import '../dispatch-pages.css';
import './commitment-pages.css';
import { standingSentence } from './commitment-presentation';
import { MoveDaySection } from './MoveDaySection';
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
export function DeliveryCommitmentBody({ orderId }: { readonly orderId: string }) {
  const me = useSignedInSession();
  const commitments = useCommitments(orderId, me !== undefined);
  const readAgainAfterMove = useReadAgainAfterRevision(orderId);
  if (me === undefined) return null;
  const canRevise = me.holds('delivery.commitment.revise');

  return (
    <ReadState<CommitmentsRead>
      query={commitments}
      operation="listDeliveryCommitments"
      permission="delivery.read"
      capability="see the days promised for a delivery"
      loadingLabel="Loading the days promised…"
      isEmpty={() => false}
      empty={null}
    >
      {(read) => {
        const inForce = read.items.at(-1);
        return (
          <RecordPage
            header={{
              code: 'The days promised',
              titleKind: 'name',
              sentence: standingSentence(read.items),
            }}
            main={
              inForce === undefined ? (
                <Panel title="Every promise">
                  <p>This order has no promise on record: there is no day to show or to move.</p>
                </Panel>
              ) : (
                <MoveDaySection
                  orderId={orderId}
                  version={read.etag}
                  inForce={inForce}
                  canRevise={canRevise}
                  onMoved={readAgainAfterMove}
                  onReload={() => commitments.refetch()}
                />
              )
            }
            side={<NotReadHere />}
            {...(inForce === undefined
              ? {}
              : {
                  activity: {
                    title: 'Every promise',
                    entries: read.items.map(promiseEntry),
                    currentLabel: 'In force',
                  },
                })}
          />
        );
      }}
    </ReadState>
  );
}
