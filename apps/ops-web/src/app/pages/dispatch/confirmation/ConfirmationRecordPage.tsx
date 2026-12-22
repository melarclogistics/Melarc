import { Link, useParams, useSearchParams } from 'react-router';

import { useQueueContinuity } from '../../../../platform/pickup/queue-continuity-context';
import { uuidOf } from '../../../../platform/staff/staff-shape';
import { NotFoundPage } from '../../NotFoundPage';
import '../dispatch-pages.css';
import { ConfirmationRecordBody } from './ConfirmationRecordBody';

/**
 * The way back to the queue, above the record. Given the parcel it is on, it names the queue the officer left for it (the view, the run and the hub in the address) and says it is a return, so that the
 * queue brings them to the page they were on (`platform/pickup/queue-continuity.ts`); a parcel reached any other way (a search, the menu, a typed address) has no place to go back to, and the link is the plain queue.
 */
function BackToQueue({ orderId }: { readonly orderId: string }) {
  const continuity = useQueueContinuity('confirmation');
  const [params] = useSearchParams();
  const back = continuity.backTo(orderId);
  // A parcel opened from a delivery run (`?run=`) goes back to that run, where its call is one of the blockers the officer was working down.
  const run = uuidOf(params.get('run') ?? undefined);
  return (
    <p className="dispatch-back">
      {run === undefined ? null : (
        <>
          <Link to={`/delivery-runs/${run}`}>Back to the delivery run</Link>
          {' · '}
        </>
      )}
      <Link
        to={{ pathname: '/pre-dispatch-confirmation', search: back?.search ?? '' }}
        {...(back === undefined ? {} : { state: back.state })}
      >
        Back to recipient confirmation
      </Link>
    </p>
  );
}

/**
 * `/pre-dispatch-confirmation/{orderId}` (SLICE-002, E2; R2): one parcel's call on a page of its own, which is where a narrow screen opens a row of the queue and where the search takes an officer. The
 * way back is the queue, with the view, the run and the place it was left at.
 */
export function ConfirmationRecordPage() {
  const { orderId } = useParams();
  const id = uuidOf(orderId);
  if (id === undefined) return <NotFoundPage />;
  return (
    <>
      <title>Call · Melarc Ops Portal</title>
      <BackToQueue orderId={id} />
      <ConfirmationRecordBody orderId={id} />
    </>
  );
}
