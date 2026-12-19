import { useParams } from 'react-router';

import { Link } from '../../../../components/ui/link/Link';
import { LOCATION_WORDS } from '../../../../platform/problem/location-copy';
import { useSignedInSession } from '../../../../platform/session/use-permissions';
import { uuidOf } from '../../../../platform/staff/staff-shape';
import { NotFoundPage } from '../../NotFoundPage';
import { LocationChangeBody } from './LocationChangeBody';
import { identityTitle, useOrderIdentity } from './order-identity';
import './location-change.css';

/**
 * The way back, above the requests: the parcel's call, which the page itself needs the key of the calls' read to be here at all, and the order, **only for a session that may open it** (the order's page is
 * behind the key that reads its price). Nothing here names a recipient: the order is in the address by its identifier alone.
 */
function Ways({ orderId }: { readonly orderId: string }) {
  const me = useSignedInSession();
  return (
    <p className="location-back">
      <Link to={`/pre-dispatch-confirmation/${orderId}`}>{LOCATION_WORDS.backToCall}</Link>
      {me?.holds('pricing.read') === true ? (
        <>
          {' · '}
          <Link to={`/orders/${orderId}`}>{LOCATION_WORDS.openOrder}</Link>
        </>
      ) : null}
    </p>
  );
}

/**
 * `/orders/{id}/delivery-location-change` (SLICE-002, E5; R7): the requests to change where one order goes, a record page of what was recorded and what was decided of each, with the two acts of an officer who
 * holds the key of the calls on the newest request that waits. It is reached by direct link and from the call of the parcel and the order, and gives the way back to both. It adapts the record page
 * (`RecordPage`, PRODUCT_DESIGN_DIRECTION section 6.2) and the confirmation dialogs of the kit, and works out nothing: a service area, a price, a corridor day and a route are the server's.
 */
export function DeliveryLocationChangePage() {
  const { id } = useParams();
  const orderId = uuidOf(id);
  if (orderId === undefined) return <NotFoundPage />;
  return <OrderRequests orderId={orderId} />;
}

/**
 * The page of one order, **named by the order's own read** (B10-08): the code is in the title of the tab, in the header and in each question, from `getOrder` for the identifier of the address and from nothing
 * else; a session that may not read the order is told that the code is not shown to it, and the page works as it did.
 */
function OrderRequests({ orderId }: { readonly orderId: string }) {
  const identity = useOrderIdentity(orderId);
  const code = identityTitle(identity);
  return (
    <>
      <title>
        {code === undefined
          ? `${LOCATION_WORDS.title} · Melarc Ops Portal`
          : `${LOCATION_WORDS.title} · ${code} · Melarc Ops Portal`}
      </title>
      <Ways orderId={orderId} />
      <LocationChangeBody orderId={orderId} identity={identity} />
    </>
  );
}
