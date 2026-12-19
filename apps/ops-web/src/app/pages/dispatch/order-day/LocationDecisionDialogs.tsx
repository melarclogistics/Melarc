import { useEffect, useRef, useState, type ReactNode } from 'react';

import { Dialog } from '../../../../components/ui/dialog/Dialog';
import { Field } from '../../../../components/ui/field/Field';
import { focusFirstInvalid } from '../../../../components/ui/form/use-submission';
import { Link } from '../../../../components/ui/link/Link';
import {
  CommandOutcomeActions,
  CommandOutcomeNotice,
} from '../../../../components/ui/reason-confirmation/command-outcome';
import { Textarea } from '../../../../components/ui/textarea/Textarea';
import { useApiClient } from '../../../../platform/api/api-client';
import { useConfirmedCommand } from '../../../../platform/api/use-confirmed-command';
import {
  decideDeliveryLocationChange,
  type LocationDecisionBody,
} from '../../../../platform/dispatch/location-commands';
import {
  LOCATION_NOTE_MAX,
  type LocationDecidedView,
} from '../../../../platform/dispatch/location-shape';
import { LOCATION_WORDS, type LocationNextPage } from '../../../../platform/problem/location-copy';
import { copyFor, type Problem } from '../../../../platform/problem/problem-copy';
import { sentenceOf } from '../dispatch-presentation';
import { isKnownRule, nextActsOf } from './location-presentation';
import { identityQuestion, type OrderIdentity } from './order-identity';

/**
 * The two questions of the screen of an order's changed place (SLICE-002, E5, R7): accepting the place asked for and declining it. Each is an alert dialog over the confirmed command, so that a lost answer never
 * becomes a second act and a stale version never becomes a silent overwrite (COMPONENT_PATTERNS section 33.2): **the command is held as it was sent** (the request, the answer, the note, and the `ETag` of the list as it
 * was when the officer confirmed), a lost answer is sent again as it was under the same key, **the fields are locked while the outcome is not known** (a note changed then would not be what a retry sends), a refusal
 * keeps the dialog and says why in the table's words with its next act as a link where the session may open the page, and a conflict says the requests changed.
 */
const OPERATION = 'decideDeliveryLocationChange';

/** What an officer's decision is made of: the version of the list it was made about, and the body the contract takes. Held with the command, so that a retry is the same request. */
export interface DecisionCommand {
  readonly etag: string;
  readonly body: LocationDecisionBody;
}

/** Where each next act of a refusal goes. The order is named by its identifier alone. */
function pathOf(page: LocationNextPage, orderId: string): string {
  switch (page) {
    case 'order':
      return `/orders/${orderId}`;
    case 'terms-changes':
      return '/order-terms-changes';
    case 'held-parcels':
      return '/held-parcels';
  }
}

/**
 * What a refusal adds to its words: the pages that carry the next act, **only those the session may open**, and, for a rule the table has no words for, the rule in sentence case (never hidden). Nothing for
 * a refusal that has neither.
 */
function RefusalAside({
  problem,
  orderId,
  mayOpen,
}: {
  readonly problem: Problem;
  readonly orderId: string;
  readonly mayOpen: (page: LocationNextPage) => boolean;
}) {
  const acts = nextActsOf(problem.rule).filter((act) => mayOpen(act.page));
  const unknown =
    problem.rule !== undefined && !isKnownRule(problem.rule)
      ? LOCATION_WORDS.otherRule(sentenceOf(problem.rule))
      : undefined;
  if (acts.length === 0 && unknown === undefined) return null;
  return (
    <>
      {unknown === undefined ? null : <p>{unknown}</p>}
      {acts.length === 0 ? null : (
        <ul className="location-refusal-links">
          {acts.map((act) => (
            <li key={`${act.page}:${act.label}`}>
              <Link to={pathOf(act.page, orderId)}>{act.label}</Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

interface DecisionDialogProps {
  readonly orderId: string;
  /** Which order the question is about, from the order's own read: the question says it, so that no decision is made about an order nobody named. */
  readonly identity: OrderIdentity;
  readonly title: string;
  readonly consequence: ReactNode;
  readonly confirmLabel: string;
  /** The command the form describes, or nothing when the form is not ready (and has said why). It is called once, when the officer confirms. */
  readonly build: () => DecisionCommand | undefined;
  readonly onDone: (decided: LocationDecidedView) => void;
  readonly onCancel: () => void;
  readonly onReload: () => unknown;
  /** The act was refused or came to nothing: told as the refusal arrives. */
  readonly onRefused: (problem: Problem) => void;
  readonly mayOpen: (page: LocationNextPage) => boolean;
  /** The fields, which are told whether they are locked. */
  readonly children?: (state: { readonly locked: boolean }) => ReactNode;
}

/** The dialog of one decision, over `useConfirmedCommand`. It is drawn only while it is open (its caller draws it or not), and starts clean each time. */
function DecisionDialog({
  orderId,
  identity,
  title,
  consequence,
  confirmLabel,
  build,
  onDone,
  onCancel,
  onReload,
  onRefused,
  mayOpen,
  children,
}: DecisionDialogProps) {
  const client = useApiClient();
  const form = useRef<HTMLFormElement>(null);
  const [attempts, setAttempts] = useState(0);
  const command = useConfirmedCommand<DecisionCommand, LocationDecidedView>({
    send: (held, key) => decideDeliveryLocationChange(client, orderId, held.etag, held.body, key),
    onDone,
    onReload,
    onRefused,
    // The operation takes an `Idempotency-Key`: a lost answer is sent again under the same key and does the act once.
    retryable: true,
    operation: OPERATION,
  });

  useEffect(() => {
    if (attempts > 0) focusFirstInvalid(form.current);
  }, [attempts]);
  useEffect(() => {
    if (command.phase === 'refused') focusFirstInvalid(form.current);
    // The way out of a state the officer must resolve is where a keyboard user should land.
    if (command.phase === 'unknown' || command.phase === 'conflict') {
      form.current?.querySelector<HTMLElement>('[data-recovery]')?.focus();
    }
  }, [command.phase]);

  return (
    <Dialog
      open
      role="alertdialog"
      title={title}
      description={
        <>
          <p>{identityQuestion(identity)}</p>
          {consequence}
        </>
      }
      {...(command.locked ? {} : { onRequestClose: onCancel })}
    >
      <form
        ref={form}
        noValidate
        aria-busy={command.phase === 'sending' ? true : undefined}
        onSubmit={(event) => {
          event.preventDefault();
          // Its submit stays inside the dialog: one drawn where a form holds it must never be heard by that form.
          event.stopPropagation();
          if (command.locked) return;
          const built = build();
          if (built === undefined) {
            setAttempts((count) => count + 1);
            return;
          }
          void command.submit(built);
        }}
      >
        {children?.({ locked: command.locked })}
        <CommandOutcomeNotice command={command} />
        {command.problem === undefined ? null : (
          <RefusalAside problem={command.problem} orderId={orderId} mayOpen={mayOpen} />
        )}
        <CommandOutcomeActions
          command={command}
          cancelLabel="Cancel"
          onCancel={onCancel}
          confirmLabel={confirmLabel}
          confirmVariant="primary"
        />
      </form>
    </Dialog>
  );
}

interface DialogProps {
  readonly orderId: string;
  readonly identity: OrderIdentity;
  readonly requestId: string;
  /** The version of the list as it is read now: asked when the officer confirms, so that a list read again in the meantime is the version the decision is about. */
  readonly etag: () => string | undefined;
  readonly mayOpen: (page: LocationNextPage) => boolean;
  readonly onDone: (decided: LocationDecidedView) => void;
  readonly onCancel: () => void;
  readonly onReload: () => unknown;
  readonly onRefused: (problem: Problem) => void;
}

/** *Accept this place*: the place is applied only where the system can take it, and the dialog says so before it asks. The body carries the request and the answer and nothing else. */
export function AcceptDialog({ etag, requestId, ...rest }: DialogProps) {
  return (
    <DecisionDialog
      {...rest}
      title={LOCATION_WORDS.accept.title}
      consequence={<p>{LOCATION_WORDS.accept.consequence}</p>}
      confirmLabel={LOCATION_WORDS.accept.confirm}
      build={() => {
        const version = etag();
        return version === undefined
          ? undefined
          : { etag: version, body: { request_id: requestId, decision: 'ACCEPT' } };
      }}
    />
  );
}

/** What is wrong with the note of a decline as it was typed, or nothing. The contract takes 1 to 500 characters of one line; the server screens the rest (a number, an address). */
function noteProblem(note: string): string | undefined {
  if (note === '') return LOCATION_WORDS.decline.empty;
  if (/\p{Cc}/u.test(note)) return LOCATION_WORDS.decline.oneLine;
  if (Array.from(note).length > LOCATION_NOTE_MAX) return LOCATION_WORDS.decline.tooLong;
  return undefined;
}

/** What a refusal of the note says, in the words of the table, when the server named the note. */
function serverNoteError(problem: Problem): string | undefined {
  if (problem.violations?.some((violation) => violation.pointer === '/note') === true) {
    return copyFor({ operation: OPERATION, context: 'note', code: 'VALIDATION_FAILED' });
  }
  if (problem.code === 'REASON_REQUIRED') {
    return copyFor({ operation: OPERATION, context: 'note', code: 'REASON_REQUIRED' });
  }
  return undefined;
}

/**
 * *Decline this place*: **a decline needs a note**, which is trimmed and is one to 500 characters; the dialog refuses an empty one before anything is sent. A stale decision leaves the dialog open and the note where it was: it
 * closes only when its request is no longer the newest that waits, and then what was written was about a request that is no longer the one to decide.
 */
export function DeclineDialog({ etag, requestId, onRefused, ...rest }: DialogProps) {
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  return (
    <DecisionDialog
      {...rest}
      title={LOCATION_WORDS.decline.title}
      consequence={<p>{LOCATION_WORDS.decline.consequence}</p>}
      confirmLabel={LOCATION_WORDS.decline.confirm}
      onRefused={(problem) => {
        const named = serverNoteError(problem);
        if (named !== undefined) setError(named);
        onRefused(problem);
      }}
      build={() => {
        const trimmed = note.trim();
        const wrong = noteProblem(trimmed);
        setError(wrong);
        const version = etag();
        if (wrong !== undefined || version === undefined) return undefined;
        return {
          etag: version,
          body: { request_id: requestId, decision: 'DECLINE', note: trimmed },
        };
      }}
    >
      {({ locked }) => (
        <Field
          label={LOCATION_WORDS.decline.noteLabel}
          required
          help={LOCATION_WORDS.decline.noteHelp}
          {...(error === undefined ? {} : { error })}
        >
          <Textarea
            name="note"
            rows={3}
            value={note}
            readOnly={locked}
            onChange={(event) => {
              setNote(event.target.value);
              setError(undefined);
            }}
          />
        </Field>
      )}
    </DecisionDialog>
  );
}
