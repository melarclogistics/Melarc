import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { Alert } from '../../../../components/ui/alert/Alert';
import { Button } from '../../../../components/ui/button/Button';
import { EmptyState } from '../../../../components/ui/empty-state/EmptyState';
import { ReadState } from '../../../../components/ui/read-state/ReadState';
import { RecordPage } from '../../../../components/ui/templates/RecordPage';
import type { LocationChangesRead } from '../../../../platform/dispatch/location-commands';
import {
  waitingRequestOf,
  type LocationAnswer,
  type LocationChangeView,
  type LocationDecidedView,
} from '../../../../platform/dispatch/location-shape';
import {
  useAfterLocationDecision,
  useLocationChanges,
} from '../../../../platform/dispatch/use-location-queries';
import { cannotText } from '../../../../platform/problem/capability-words';
import { LOCATION_WORDS, type LocationNextPage } from '../../../../platform/problem/location-copy';
import type { Problem } from '../../../../platform/problem/problem-copy';
import { useSignedInSession } from '../../../../platform/session/use-permissions';
import { CALL_SENTENCE, sentenceOf } from '../dispatch-presentation';
import { Section } from '../confirmation/Section';
import { AcceptDialog, DeclineDialog } from './LocationDecisionDialogs';
import { headerSentence, readsAgainAfter } from './location-presentation';
import { LocationRequestSection } from './LocationRequestSection';
import { identitySentence, type OrderIdentity } from './order-identity';
import './location-change.css';

/** What the page tells above the requests after something happened: what was decided, or that the requests changed under the officer's hand. */
type Notice =
  | { readonly kind: 'done'; readonly answer: LocationAnswer; readonly state: string | null }
  | { readonly kind: 'changed' };

/** The question that is open: which act, about which request. */
interface Question {
  readonly act: 'accept' | 'decline';
  readonly requestId: string;
}

function NoticeLine({ notice }: { readonly notice: Notice }) {
  if (notice.kind === 'changed') {
    return (
      <Alert variant="danger" announce>
        <p>{LOCATION_WORDS.changed}</p>
      </Alert>
    );
  }
  return (
    <Alert variant="success" announce>
      <p>{LOCATION_WORDS.done[notice.answer]}</p>
      {notice.state === null ? null : (
        <p>{LOCATION_WORDS.done.call(CALL_SENTENCE[notice.state] ?? sentenceOf(notice.state))}</p>
      )}
    </Alert>
  );
}

/**
 * The requests to change one order's place (SLICE-002, E5, R7), in the record page's frame: a header that says in a sentence where the requests stand, a main column with the request that waits first and the
 * others after it in the order the API gave them, and a side note of what the page shows and what it does not. **It reads what was recorded and decides nothing**: the read carries no service area, no corridor day,
 * no price and no check of the route, and the page builds none; the system checks them when an officer accepts, and says what stops it.
 *
 * The acts are offered to a session that holds the key of the calls, and only on the newest request that waits. Each takes the `ETag` of the list as it is read, a decision refused for a reason says what to do
 * next, a stale one reads the list again and keeps what the officer wrote, and a decision that was made tells every read that shows the parcel that it moved.
 */
export function LocationChangeBody({
  orderId,
  identity,
}: {
  readonly orderId: string;
  /** Which order this is, from the order's own read: the header and each question say it. */
  readonly identity: OrderIdentity;
}) {
  const me = useSignedInSession();
  const list = useLocationChanges(orderId, me !== undefined);
  const afterDecision = useAfterLocationDecision(orderId);
  const [question, setQuestion] = useState<Question | undefined>(undefined);
  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  // The request the officer has just decided: its acts are not offered again before the list that says so is read.
  const [decidedNow, setDecidedNow] = useState<string | undefined>(undefined);
  const noticeBox = useRef<HTMLDivElement>(null);
  const latestEtag = useRef<string | undefined>(undefined);
  const items = list.data?.items;
  const waiting = items === undefined ? undefined : waitingRequestOf(items);

  // The version a decision names is the one of the list as it is read at the moment the officer confirms.
  useLayoutEffect(() => {
    latestEtag.current = list.data?.etag;
  });
  // What was decided takes the focus: the question's own opener is gone, because its request is no longer one that waits.
  useEffect(() => {
    if (notice?.kind === 'done') noticeBox.current?.focus();
  }, [notice]);
  // A question stays only while its request is still the newest that waits: when the requests were read again and it is not, the question is closed and the officer is told. This follows the list while it is
  // drawn (React's way for state that is a function of other state), and the guard makes it happen once.
  if (question !== undefined && items !== undefined && waiting?.id !== question.requestId) {
    setQuestion(undefined);
    setNotice({ kind: 'changed' });
  }

  if (me === undefined) return null;
  const canWork = me.holds('dispatch.recipient_confirmation.work');
  // The rider's own call is seen on the parcel's call page: a link to it only for a session that may open it, so that none leads anyone to a refusal.
  const callPath = me.holds('dispatch.read') ? `/pre-dispatch-confirmation/${orderId}` : undefined;
  const mayOpen = (page: LocationNextPage): boolean => {
    switch (page) {
      case 'order':
        return me.holds('pricing.read');
      case 'terms-changes':
        return me.holds('pricing.correction.create');
      case 'held-parcels':
        return me.holds('dispatch.read');
    }
  };

  const decided = (result: LocationDecidedView): void => {
    setQuestion(undefined);
    setDecidedNow(result.request.id);
    setNotice({
      kind: 'done',
      answer: result.request.decision === 'DECLINED' ? 'DECLINE' : 'ACCEPT',
      state: result.confirmation_state,
    });
    afterDecision();
  };
  const refused = (problem: Problem): void => {
    // A stale decision, one made already and a conflict nobody has words for are read again, as their words say; a rule of the order changes nothing and reads nothing.
    if (readsAgainAfter(problem)) void list.refetch();
  };
  const reload = () => list.refetch();
  const cancel = (): void => {
    setQuestion(undefined);
  };
  const open = (act: Question['act'], request: LocationChangeView): void => {
    setNotice(undefined);
    setQuestion({ act, requestId: request.id });
  };

  /** The acts on the newest request that waits: none for one the officer has just decided (the list that says so is not read yet), and a sentence, not the acts, for a session that may not decide. */
  const actsOf = (request: LocationChangeView) => {
    if (request.id === decidedNow) return null;
    if (!canWork) {
      return (
        <p className="location-acts__cannot">
          {cannotText('dispatch.recipient_confirmation.work')}
        </p>
      );
    }
    return (
      <div className="location-acts">
        <Button
          type="button"
          onClick={() => {
            open('accept', request);
          }}
        >
          {LOCATION_WORDS.acts.accept}
        </Button>
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            open('decline', request);
          }}
        >
          {LOCATION_WORDS.acts.decline}
        </Button>
      </div>
    );
  };

  const dialogProps = (requestId: string) => ({
    orderId,
    identity,
    requestId,
    etag: () => latestEtag.current,
    mayOpen,
    onDone: decided,
    onCancel: cancel,
    onReload: reload,
    onRefused: refused,
  });

  return (
    <ReadState<LocationChangesRead>
      query={list}
      operation="listDeliveryLocationChanges"
      permission="dispatch.read"
      capability="see the calls to recipients"
      loadingLabel={LOCATION_WORDS.loading}
      isEmpty={() => false}
      empty={null}
    >
      {(view) => {
        const requests = view.items;
        const newest = waitingRequestOf(requests);
        const others = requests.filter((request) => request !== newest);
        return (
          <>
            <RecordPage
              header={{
                code: LOCATION_WORDS.title,
                titleKind: 'name',
                sentence: [identitySentence(identity), headerSentence(requests, newest)]
                  .filter((part) => part !== undefined)
                  .join(' '),
              }}
              acts={{
                secondary: (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      void list.refetch();
                    }}
                  >
                    {LOCATION_WORDS.readAgain}
                  </Button>
                ),
              }}
              {...(notice === undefined
                ? {}
                : {
                    notice: (
                      <div className="location-notice" ref={noticeBox} tabIndex={-1}>
                        <NoticeLine notice={notice} />
                      </div>
                    ),
                  })}
              main={
                <>
                  {requests.length === 0 ? (
                    <EmptyState kind="none" heading={LOCATION_WORDS.empty.heading}>
                      {LOCATION_WORDS.empty.text}
                    </EmptyState>
                  ) : null}
                  {newest === undefined ? null : (
                    <LocationRequestSection
                      request={newest}
                      waiting
                      acts={actsOf(newest)}
                      {...(callPath === undefined ? {} : { callPath })}
                    />
                  )}
                  {others.map((request, index) => (
                    <LocationRequestSection
                      key={`${String(index)}:${request.id}`}
                      request={request}
                      waiting={false}
                      {...(callPath === undefined ? {} : { callPath })}
                    />
                  ))}
                </>
              }
              side={
                <Section title={LOCATION_WORDS.side.heading}>
                  <p>{LOCATION_WORDS.side.shows}</p>
                  <p>{LOCATION_WORDS.side.doesNot}</p>
                </Section>
              }
            />
            {question?.act === 'accept' ? (
              <AcceptDialog {...dialogProps(question.requestId)} />
            ) : null}
            {question?.act === 'decline' ? (
              <DeclineDialog {...dialogProps(question.requestId)} />
            ) : null}
          </>
        );
      }}
    </ReadState>
  );
}
