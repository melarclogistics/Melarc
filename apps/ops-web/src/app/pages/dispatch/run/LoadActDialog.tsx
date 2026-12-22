import { useEffect, useRef, useState, type ReactNode } from 'react';

import { Alert } from '../../../../components/ui/alert/Alert';
import type { ButtonVariant } from '../../../../components/ui/button/Button';
import { Dialog } from '../../../../components/ui/dialog/Dialog';
import { focusFirstInvalid } from '../../../../components/ui/form/use-submission';
import {
  CommandOutcomeActions,
  CommandOutcomeNotice,
} from '../../../../components/ui/reason-confirmation/command-outcome';
import { useConfirmedCommand } from '../../../../platform/api/use-confirmed-command';
import type { Problem } from '../../../../platform/problem/problem-copy';
import { LOAD_CHANGED_WORDS, sameLoadFacts, type LoadFacts } from './run-presentation';

export interface LoadActDialogProps<Command extends object, Result> {
  readonly title: string;
  readonly consequence: ReactNode;
  readonly confirmLabel: string;
  readonly confirmVariant?: ButtonVariant;
  /** The `operationId`, so that a failure is worded for it. */
  readonly operation: string;
  /** The act takes an `Idempotency-Key`, so a lost answer can be tried again under the same key. */
  readonly retryable: boolean;
  /** What the question was opened on, as it was then: the load the officer was shown. The page keeps it from the moment it opens the question and never replaces it. */
  readonly openedOn: LoadFacts;
  /** The load as the page reads it now. When it is no longer the one the question was opened on, the question cannot be answered. */
  readonly now: LoadFacts;
  /**
   * The command the form describes, or nothing when the form is not ready (and has said why). **It holds everything the request is made of**: the run, the approval, the token and the version the question was
   * opened on (taken from the record it was opened on, never from what the page reads now) and what the officer wrote, so that `send` reads nothing but the command and a retry is the same act under the same key.
   */
  readonly build: () => Command | undefined;
  readonly send: (command: Command, idempotencyKey: string) => Promise<Result>;
  readonly onDone: (result: Result) => void;
  readonly onCancel: () => void;
  readonly onReload: () => unknown;
  /** The act was refused or came to nothing: the form may want to say where. Not called for a screen that has gone. */
  readonly onRefused?: (problem: Problem) => void;
  /** More words under a refusal, for what the words of the table cannot carry (the checks a refused receipt lists). */
  readonly aside?: (problem: Problem) => ReactNode;
  /** The fields of the act. */
  readonly children?: ReactNode;
}

/**
 * A dialog of one act about the load (SLICE-002, B9-04): the question, its consequence, the fields and the two buttons, over the confirmed command, **answerable only while the load is the one it was opened on**.
 * It is the dialog of `ActDialog` (`ManifestActDialogs.tsx`, which has no way to say that an act cannot be confirmed) with one more rule: while it is open, when the load as the page reads it is no longer what
 * it was opened on (another approval, a moved token or version, a day that ended, a receipt that stands), it says so, **its confirm is off**, and an outcome nobody knows is no longer offered to be sent again,
 * only the record to be looked at. The officer closes the question and opens it again: the load is then the one they are shown, and what they said about the other (the rider's word) is not carried over. The API
 * stays the judge of every act: this stops an answer from being sent about a load the officer did not see, and opens no way round the server.
 */
export function LoadActDialog<Command extends object, Result>({
  title,
  consequence,
  confirmLabel,
  confirmVariant = 'primary',
  operation,
  retryable,
  openedOn,
  now,
  build,
  send,
  onDone,
  onCancel,
  onReload,
  onRefused,
  aside,
  children,
}: LoadActDialogProps<Command, Result>) {
  const form = useRef<HTMLFormElement>(null);
  const [attempts, setAttempts] = useState(0);
  const changed = !sameLoadFacts(openedOn, now);
  const command = useConfirmedCommand<Command, Result>({
    send,
    onDone,
    onReload,
    // Told as the refusal arrives, in the turn that sets the phase: what the dialog marks on a field is drawn with it, and the focus below finds it.
    ...(onRefused === undefined ? {} : { onRefused }),
    // An act of a load that is no longer there is not sent again to settle a doubt: the record is what the officer is offered.
    retryable: retryable && !changed,
    operation,
  });

  useEffect(() => {
    if (attempts > 0) focusFirstInvalid(form.current);
  }, [attempts]);
  useEffect(() => {
    if (command.phase === 'refused') focusFirstInvalid(form.current);
    if (command.phase === 'unknown' || command.phase === 'conflict') {
      form.current?.querySelector<HTMLElement>('[data-recovery]')?.focus();
    }
  }, [command.phase]);
  const problem = command.problem;

  return (
    <Dialog
      open
      role="alertdialog"
      title={title}
      description={consequence}
      {...(command.locked ? {} : { onRequestClose: onCancel })}
    >
      <form
        ref={form}
        noValidate
        aria-busy={command.phase === 'sending' ? true : undefined}
        onSubmit={(event) => {
          event.preventDefault();
          // Its submit stays inside the dialog (as `ActDialog`'s does): one drawn where a form holds it must never be heard by that form.
          event.stopPropagation();
          if (command.locked || changed) return;
          const built = build();
          if (built === undefined) {
            setAttempts((count) => count + 1);
            return;
          }
          void command.submit(built);
        }}
      >
        {children}
        {changed ? (
          <Alert variant="danger" announce>
            <p>{LOAD_CHANGED_WORDS}</p>
          </Alert>
        ) : null}
        <CommandOutcomeNotice command={command} />
        {problem === undefined || aside === undefined ? null : aside(problem)}
        <CommandOutcomeActions
          command={command}
          cancelLabel="Cancel"
          onCancel={onCancel}
          confirmLabel={confirmLabel}
          confirmVariant={confirmVariant}
          confirmDisabled={changed}
        />
      </form>
    </Dialog>
  );
}
