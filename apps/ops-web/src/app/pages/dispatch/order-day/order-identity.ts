import { useOrder } from '../../../../platform/hub-orders/use-orders-queries';
import { COMMITMENT_WORDS } from '../../../../platform/problem/commitment-copy';
import { useSignedInSession } from '../../../../platform/session/use-permissions';

/**
 * Which order a page of the two order screens is about, **as the order's own read says it** (B10-08): the code of an order is taken from `getOrder` for the identifier in the address, and from nothing else. Never
 * from the address, a link, the state of a route or a prop that came from one of them: a label is not an identity, and two orders can have codes one character apart and one recipient's name.
 *
 * The read is the one of the order's page (`pricing.read`, which the seeded bundles of every officer who may decide a place or a day hold). **No broader permission is forced**: a session that does not hold it is
 * told plainly that the code is not shown to it and the page works as it did, and a read that fails says so and leaves the page as it was. The read judges that the answer is for the identifier asked
 * (`useOrder`), so that an answer for another order names nobody.
 */
export type OrderIdentity =
  /** The code the order's own read gave. */
  | { readonly kind: 'code'; readonly code: string }
  /** The read is on its way. */
  | { readonly kind: 'reading' }
  /** The session may not read the order: no code is shown to it. */
  | { readonly kind: 'withheld' }
  /** The read failed, or its answer was not this order's. */
  | { readonly kind: 'unread' };

/** The identity of the order whose identifier a page holds. */
export function useOrderIdentity(orderId: string): OrderIdentity {
  const me = useSignedInSession();
  const mayRead = me?.holds('pricing.read') === true;
  const order = useOrder(orderId, mayRead);
  if (!mayRead) return { kind: 'withheld' };
  if (order.data !== undefined) return { kind: 'code', code: order.data.order.code };
  if (order.isError) return { kind: 'unread' };
  return { kind: 'reading' };
}

const WORDS = COMMITMENT_WORDS.identity;

/** The sentence at the head of a page that says which order it is, or nothing while the read is on its way. */
export function identitySentence(identity: OrderIdentity): string | undefined {
  switch (identity.kind) {
    case 'code':
      return WORDS.sentence(identity.code);
    case 'withheld':
      return WORDS.withheld;
    case 'unread':
      return WORDS.unread;
    case 'reading':
      return undefined;
  }
}

/** The line of a question that names the order it is about: the code, or why there is none. */
export function identityQuestion(identity: OrderIdentity): string {
  switch (identity.kind) {
    case 'code':
      return WORDS.question(identity.code);
    case 'withheld':
      return WORDS.withheld;
    case 'unread':
      return WORDS.unread;
    case 'reading':
      return WORDS.reading;
  }
}

/** The code for the title of the tab, only where it is known. */
export function identityTitle(identity: OrderIdentity): string | undefined {
  return identity.kind === 'code' ? identity.code : undefined;
}
