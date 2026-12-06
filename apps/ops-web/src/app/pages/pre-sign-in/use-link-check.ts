import { useCallback, useEffect, useState } from 'react';

import { copyFor, problemOf, type Problem } from '../../../platform/problem/problem-copy';
import { noticeOf, type Notice } from './notice';

/**
 * Where a link page stands with the question it asks when it opens: **can this link be used now?** (the Product Owner's order of 6 December
 * 2026: a link from a message is checked when its page opens, and the page that asks for a password or a code is not drawn for a link that
 * cannot be used).
 *
 * - `checking`: the question is on its way. The page draws neither its form nor the link's error.
 * - `usable`: the API said the link can be used now. The page draws its form. (The act that follows judges the link again, as ever.)
 * - `unusable`: the API gave the operation's one refusal. The page draws the link's one error and lets go of the link.
 * - `unconfirmed`: no answer that says either (the network, a wait, a fault). The link is still held; the page says so and offers `retry`.
 */
export type LinkCheck =
  | { readonly phase: 'checking' }
  | { readonly phase: 'usable' }
  | { readonly phase: 'unusable' }
  | { readonly phase: 'unconfirmed'; readonly notice: Notice; readonly retry: () => void };

export interface LinkCheckOptions {
  /** The link's token while the page holds it. Nothing is asked while it holds none, and the hook gives back `undefined`. */
  readonly token: string | undefined;
  /**
   * Sends the check for a token and resolves when the API answered that the link can be used now. It throws what `answerOf` throws for any
   * other answer. It is a stable function (a page makes it with `useCallback`), or the question would be asked again at every render.
   */
  readonly ask: (token: string, signal: AbortSignal) => Promise<void>;
  /** The `operationId` of the check, for the words of a failure. */
  readonly operation: string;
  /** The code of the operation's one refusal of a link that cannot be used (`SETUP_GRANT_INVALID`, `RECOVERY_TOKEN_INVALID`). */
  readonly refusal: string;
  /**
   * Called once, from the answer and not from a render, when the API says the link cannot be used: the page lets go of the link and shows its
   * one error. Stable, like `ask`, or the question would be asked again.
   */
  readonly onUnusable?: () => void;
}

interface Verdict {
  /** The token the verdict is for: a verdict of one link is never read for another that took its place on the page. */
  readonly token: string;
  readonly result: 'usable' | 'unusable' | Notice;
}

/** The words for a failure to check. A kind that shows nothing (an answer for a session that has gone) is still told as a check that got no answer. */
function unconfirmedNotice(problem: Problem, operation: string): Notice {
  const notice = noticeOf(problem, operation);
  if (notice.message !== '') return notice;
  return { message: copyFor({ operation, context: 'unknown-outcome' }) ?? '' };
}

/**
 * Asks, when a link page has its token, whether the link can be used, and says how the question stands. It reads nothing and spends nothing:
 * the check is a read of the API that changes nothing, so asking again, as a reload, a retry or a mail scanner's visit does, uses nobody's link.
 *
 * - **One question for the token held.** It is asked from an effect, called off (its request aborted, its verdict forgotten) when the token
 *   goes away, is replaced, or the page does. A late answer to a question that was called off changes nothing. Development's strict mode runs
 *   the effect, undoes it and runs it again, and the page is answered by the last question.
 * - **The token stays where the page keeps it** (`useGrantToken`). It is held here only as the key of the verdict it was asked for, and
 *   goes with the verdict; it is never returned, and never in a notice.
 */
export function useLinkCheck({
  token,
  ask,
  operation,
  refusal,
  onUnusable,
}: LinkCheckOptions): LinkCheck | undefined {
  const [verdict, setVerdict] = useState<Verdict | undefined>(undefined);
  const [round, setRound] = useState(0);
  const retry = useCallback(() => {
    setRound((current) => current + 1);
  }, []);

  useEffect(() => {
    if (token === undefined) return undefined;
    const controller = new AbortController();
    ask(token, controller.signal).then(
      () => {
        if (!controller.signal.aborted) setVerdict({ token, result: 'usable' });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const problem = problemOf(error, { operation });
        if (problem.code === refusal) {
          onUnusable?.();
          setVerdict({ token, result: 'unusable' });
          return;
        }
        setVerdict({ token, result: unconfirmedNotice(problem, operation) });
      },
    );
    return () => {
      controller.abort();
      setVerdict(undefined);
    };
  }, [token, round, ask, operation, refusal, onUnusable]);

  if (token === undefined) return undefined;
  if (verdict?.token !== token) return { phase: 'checking' };
  if (verdict.result === 'usable' || verdict.result === 'unusable') {
    return { phase: verdict.result };
  }
  return { phase: 'unconfirmed', notice: verdict.result, retry };
}
