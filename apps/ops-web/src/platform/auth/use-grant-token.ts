import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, type Location } from 'react-router';

import {
  MAX_HOLD_MS,
  useTransientSecret,
  type SecretStatus,
} from '../secrets/use-transient-secret';
import { arrivalsAfter, tokenFromHash, type Arrivals } from './grant-fragment';

export interface GrantToken {
  /**
   * `held`: `token` is there. `none`: the link carried none, or it has been used up or taken away. `expired`: it was held and the time a page
   * may hold a secret ended. A page shows the one error of a grant that cannot be used for `none` and `expired` alike.
   */
  readonly status: SecretStatus;
  /** The grant, only while it is held. */
  readonly token: string | undefined;
  /**
   * The fragment is still in the address: it has not been read and removed yet, which happens in the first effect after the page appears. A page
   * shows nothing of its own while this is true, or the first render of every good link would say the link cannot be used.
   */
  readonly reading: boolean;
  /**
   * Which opening of a link this is: 0 until a link arrives, and one more for every fragment that arrives after, **whether it can be read or not**
   * and whether or not it is the link the page held before (the same link opened again is a new opening). The page's own removal of the fragment from
   * the address is not an arrival. A tab that is given a second link at the same path keeps its page mounted, so a page keys what it keeps for
   * a link (a refusal, a success screen, an error beside a field, a request on its way) by this, and a new opening starts it afresh.
   */
  readonly opening: number;
  /**
   * The grant has done its work, or been refused: it is gone at once. **It lets go only while this is still the opening that holds the grant**:
   * the late answer of a page that a newer link has replaced lets go of nothing, so it cannot take the newer link away.
   */
  readonly clear: () => void;
}

export interface GrantTokenOptions {
  /**
   * Called when a link arrives, before it is read: for the page to let go of what it keeps beside the token for an earlier link (the material
   * of an authenticator, and the requests that were on their way for it), which an incoming link takes precedence over. Called once for every
   * fragment that arrives, an unreadable one included, and never for the page's own removal of the fragment. The latest function given is the
   * one called.
   */
  readonly onArrival?: () => void;
}

/** The page's own path is what the grant belongs to: the page rewriting its address (removing the fragment) is not the person leaving it. */
const pathOf = (location: Location): string => location.pathname;

/**
 * The grant of a link, read **once** from the URL fragment and kept in memory (GBT-W16; SECURITY_DESIGN section 13.9a; surfaces/ops-portal.md
 * section 7, "the three link pages"). The page that calls this is one that a message links to: `/setup/credential`, `/setup/mfa` and `/recovery/complete`.
 *
 * - **Read once, removed at once.** On the first render that sees a fragment the token is taken from it and the fragment is removed from the
 *   address by *replacing* the history entry, whatever the fragment held, so the Back button has no address with a token in it. It is
 *   removed in the same effect that reads it, before anything else the page does.
 * - **Opening the page redeems nothing.** This only reads. Nothing is sent from here; the page sends the token when the person acts.
 * - **Every link that arrives is a fresh attempt** (the review of 6 December 2026). A tab that is given a second link at the same path keeps its
 *   page mounted (the path has not changed, only the fragment), so the page would otherwise carry the first link into the second. A fragment that
 *   appears in the address, **whether it can be read or not**, counts as a new `opening`, lets the page know (`onArrival`), and **replaces what was held**: a
 *   readable one holds its token in place of the earlier one, and one that cannot be read lets go of the earlier token and holds nothing. The
 *   page's own removal of the fragment, which follows, is none of these.
 * - **In memory, as a transient secret** (`useTransientSecret`): never in the query cache, a storage, the address, the history state, the
 *   title, a log, or an attribute. It is gone at completion (`clear`), after the longest a page may hold a secret, when the person goes to
 *   another page, when the session changes and when the page is hidden. A reload finds no fragment and therefore no token: "a reload after
 *   that may need the message reopened".
 * - **Development's strict mode** runs an effect, undoes it and runs it again. The fragment is read from the render's own location, which
 *   both runs share, and the transient secret drops what it holds when an effect is undone, so the second run holds the token again; the
 *   token is not kept in a ref or in state of this hook that the undo would not reach. The count of openings is adjusted while rendering, as the
 *   fragment appears and goes (`arrivalsAfter`, which keeps nothing of its text), so it does not count an arrival twice, and the location's key, which
 *   every navigation to a fragment shares, is not what it goes by.
 *
 * It is not for the page to put the token anywhere: it is read here, passed to the request that redeems it, and cleared.
 */
export function useGrantToken({ onArrival }: GrantTokenOptions = {}): GrantToken {
  const secret = useTransientSecret<string>({ scope: pathOf });
  const { begin, hold, clear: clearSecret } = secret;
  const { hash, pathname, search } = useLocation();
  const navigate = useNavigate();

  // A fragment that appears in the address is a link that has just arrived (`arrivalsAfter`): the count moves while this render is made (derived state), so
  // the page is drawn once, for the new opening, and never for an instant as the old. It is the fragment's own coming and going that is counted, and not the
  // location's key: a link followed by its address in a browser is a navigation to a fragment, with no history state, and all of those share one key.
  const [arrivals, setArrivals] = useState<Arrivals>({ present: false, count: 0 });
  const seen = arrivalsAfter(arrivals, hash);
  if (seen !== arrivals) setArrivals(seen);
  const opening = seen.count;

  /** The opening that holds the grant now, for a late `clear` to be judged by: it moves in the effect that takes the fragment. */
  const holding = useRef(opening);
  const arrived = useRef(onArrival);
  useEffect(() => {
    arrived.current = onArrival;
  });

  useEffect(() => {
    if (hash === '') return;
    const token = tokenFromHash(hash);
    holding.current = opening;
    arrived.current?.();
    // Whatever the fragment held, it is not left in the address; a malformed one is as much a thing to remove as a good one.
    void navigate({ pathname, search }, { replace: true });
    if (token !== undefined) hold(begin(), token, MAX_HOLD_MS);
    // A link that cannot be read is still a new link: the one the page held before is not this one, and is let go of.
    else clearSecret();
  }, [hash, pathname, search, navigate, begin, hold, clearSecret, opening]);

  const clear = useCallback(() => {
    if (holding.current === opening) clearSecret();
  }, [opening, clearSecret]);

  return { status: secret.status, token: secret.value, reading: hash !== '', opening, clear };
}
