import type { TermsNoticeView } from '../../../platform/hub-orders/orders-shape';
import { ORDERS_WORDS as WORDS } from '../../../platform/problem/orders-copy';

const K = WORDS.terms.told;

/**
 * What became of each notice an approval wrote (Run K), one line for each, in the words of the record: who it was for, over what, and what happened to it (waiting, sent, delivered, not sent and why, could not be sent).
 * A notice that is held or fails never undoes the decision, and the page says so only by showing it. No number, text or code is ever drawn.
 */
export function NoticeLines({ notices }: { readonly notices: readonly TermsNoticeView[] }) {
  return (
    <ul className="orders-told">
      {notices.map((notice) => (
        <li key={`${notice.audience}-${notice.channel ?? 'none'}`}>
          {K.line(
            K.who(notice.audience, notice.channel),
            K.outcome[notice.outcome],
            notice.held_reason === null ? null : K.why[notice.held_reason],
          )}
        </li>
      ))}
    </ul>
  );
}
