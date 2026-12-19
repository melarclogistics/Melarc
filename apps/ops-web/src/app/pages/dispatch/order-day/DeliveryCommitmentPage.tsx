import { useParams } from 'react-router';

import { Link } from '../../../../components/ui/link/Link';
import { useSignedInSession } from '../../../../platform/session/use-permissions';
import { uuidOf } from '../../../../platform/staff/staff-shape';
import { NotFoundPage } from '../../NotFoundPage';
import { orderPath } from '../../orders/orders-presentation';
import '../dispatch-pages.css';
import { DeliveryCommitmentBody } from './DeliveryCommitmentBody';

/**
 * The way back, above the record: **to the call of the parcel and to the order, each only for a session that may open it** (the call is read under the key that reads the calls, the order's page under the
 * one that reads its price), so that the page never leads anyone to a refusal. The page is reached by a direct link and from the call and the order, and has no menu entry of its own.
 */
function WayBack({ orderId }: { readonly orderId: string }) {
  const me = useSignedInSession();
  const toCall = me?.holds('dispatch.read') === true;
  const toOrder = me?.holds('pricing.read') === true;
  if (!toCall && !toOrder) return null;
  return (
    <p className="dispatch-back">
      {toCall ? <Link to={`/pre-dispatch-confirmation/${orderId}`}>Back to the call</Link> : null}
      {toCall && toOrder ? ' · ' : null}
      {toOrder ? <Link to={orderPath(orderId)}>Open the order</Link> : null}
    </p>
  );
}

/**
 * `/orders/{id}/delivery-commitment` (SLICE-002, E5; R8): the days an order has been promised for and, on a request, moving the day. A record page: the reference pattern is the call's own record (E2, R2),
 * with its act in a question before it is sent. **An address that is not an order's identifier is not found and asks the API for nothing**, and an identifier is read in lower case, as the API gives it.
 */
export function DeliveryCommitmentPage() {
  const { id } = useParams();
  const orderId = uuidOf(id)?.toLowerCase();
  if (orderId === undefined) return <NotFoundPage />;
  return (
    <>
      <title>The days promised · Melarc Ops Portal</title>
      <WayBack orderId={orderId} />
      <DeliveryCommitmentBody orderId={orderId} />
    </>
  );
}
