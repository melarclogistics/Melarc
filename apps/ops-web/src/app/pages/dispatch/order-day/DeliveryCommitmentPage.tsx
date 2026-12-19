import { useParams } from 'react-router';

import { Link } from '../../../../components/ui/link/Link';
import { useSignedInSession } from '../../../../platform/session/use-permissions';
import { uuidOf } from '../../../../platform/staff/staff-shape';
import { NotFoundPage } from '../../NotFoundPage';
import { orderPath } from '../../orders/orders-presentation';
import '../dispatch-pages.css';
import { DeliveryCommitmentBody } from './DeliveryCommitmentBody';
import { identityTitle, useOrderIdentity } from './order-identity';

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
  return <OrderDays orderId={orderId} />;
}

/**
 * The page of one order, **named by the order's own read** (B10-08): the code is in the title of the tab and the header, from `getOrder` for the identifier of the address and from nothing else, and a session
 * that may not read the order is told that the code is not shown to it.
 */
function OrderDays({ orderId }: { readonly orderId: string }) {
  const identity = useOrderIdentity(orderId);
  const code = identityTitle(identity);
  return (
    <>
      <title>
        {code === undefined
          ? 'The days promised · Melarc Ops Portal'
          : `The days promised · ${code} · Melarc Ops Portal`}
      </title>
      <WayBack orderId={orderId} />
      <DeliveryCommitmentBody orderId={orderId} identity={identity} />
    </>
  );
}
