import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { useNavigate } from 'react-router';

import { Alert } from '../../../components/ui/alert/Alert';
import { Button } from '../../../components/ui/button/Button';
import { DescriptionList } from '../../../components/ui/description-list/DescriptionList';
import { Field } from '../../../components/ui/field/Field';
import { focusFirstInvalid } from '../../../components/ui/form/use-submission';
import { Input } from '../../../components/ui/input/Input';
import { Link } from '../../../components/ui/link/Link';
import { Select } from '../../../components/ui/select/Select';
import {
  announceTaskDone,
  TaskForm,
  TaskFormSection,
} from '../../../components/ui/templates/TaskForm';
import { useConfirmedCommand } from '../../../platform/api/use-confirmed-command';
import { useActiveHub } from '../../../platform/hub/active-hub';
import { copyFor, type Problem } from '../../../platform/problem/problem-copy';
import type { NewRider } from '../../../platform/rider/rider-commands';
import type { RiderView } from '../../../platform/rider/rider-shape';
import { useRiderOnboardingActs } from '../../../platform/rider/use-rider-queries';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import { hubNameOf } from '../staff/staff-presentation';
import { RIDER_ONBOARDING_WORDS, ROSTER_CRUMB } from './rider-presentation';
import './riders.css';

const OPERATION = 'createRiderIdentity';
const WORDS = RIDER_ONBOARDING_WORDS.form;

/** The longest a name is kept on one line, and the longest a phone number can be written with the spaces people put in it. */
const NAME_LIMIT = 200;
const PHONE_LIMIT = 32;

type FieldKey = 'full_name' | 'phone' | 'primary_hub_id';
type FieldErrors = Partial<Record<FieldKey, string>>;

/** Where the API says a field was refused (`violations[].pointer`), by field. */
const POINTERS: Readonly<Record<string, FieldKey>> = {
  '/full_name': 'full_name',
  '/phone': 'phone',
  '/primary_hub_id': 'primary_hub_id',
};

/**
 * The words of a field's refusal, by the rule the API names (`violations[].rule`): a phone **already in use** (`duplicate`) and one the fixtures keep (`reserved`) are told apart from
 * one that is not a number, and **a phone already held is said to be in use and no more**: never by whom.
 */
function wordsFor(field: FieldKey, rule?: string, code = 'VALIDATION_FAILED'): string {
  const context =
    field === 'phone' && (rule === 'duplicate' || rule === 'reserved') ? `phone-${rule}` : field;
  return copyFor({ operation: OPERATION, context, code }) ?? '';
}

/** An international number as a person writes it: spaces, hyphens, dots and brackets are allowed on the way in and not on the wire (`+`, then 8 to 15 digits). */
const INTERNATIONAL = /^\+[1-9]\d{7,14}$/;
const phoneOf = (typed: string): string => typed.replace(/[\s\-().]/g, '');

interface Values {
  readonly fullName: string;
  readonly phone: string;
  readonly hubId: string;
}

/** What is wrong with the form before anything is sent: only what the server would refuse for certain, each in the words of its field. */
function problemsWith(values: Values): FieldErrors {
  const found: FieldErrors = {};
  if (values.fullName.trim() === '') found.full_name = wordsFor('full_name');
  if (!INTERNATIONAL.test(phoneOf(values.phone))) found.phone = wordsFor('phone');
  if (values.hubId === '') found.primary_hub_id = wordsFor('primary_hub_id');
  return found;
}

/** The fields a refusal is about, in the words of each field, from where the API said it was refused, the rule it names, and its code. */
function refusedFields(problem: Problem | undefined): FieldErrors {
  if (problem === undefined) return {};
  const found: FieldErrors = {};
  if (problem.code === 'HUB_SCOPE_VIOLATION') {
    found.primary_hub_id = wordsFor('primary_hub_id', undefined, 'HUB_SCOPE_VIOLATION');
  }
  for (const violation of problem.violations ?? []) {
    const field = POINTERS[violation.pointer];
    if (field !== undefined && found[field] === undefined) {
      found[field] = wordsFor(field, violation.rule);
    }
  }
  return found;
}

/** The request for what was typed: the name, the phone as the wire takes it, and the hub. **Nothing else can be sent**: the type is the contract's body. */
const requestOf = (values: Values): NewRider => ({
  full_name: values.fullName.trim(),
  phone: phoneOf(values.phone),
  primary_hub_id: values.hubId,
});

/** What the officer is about to create, before it is sent, and what approval does and does not do. A review, not a second form. */
function Review({
  values,
  hubs,
}: {
  readonly values: Values;
  readonly hubs: readonly { readonly id: string; readonly display_name: string }[];
}) {
  return (
    <>
      <DescriptionList
        items={[
          { label: WORDS.fullName, value: values.fullName.trim() },
          { label: WORDS.phone, value: phoneOf(values.phone) },
          { label: WORDS.hub, value: hubNameOf(values.hubId, hubs) },
        ]}
      />
      <p>{WORDS.reviewWaits}</p>
      <p>{WORDS.reviewApprover}</p>
    </>
  );
}

function NewRiderForm({ onCreated }: { readonly onCreated: (rider: RiderView) => void }) {
  const acts = useRiderOnboardingActs();
  const me = useSignedInSession();
  const hubs = me?.session.authorized_hubs ?? [];
  const activeHub = useActiveHub();
  const [values, setValues] = useState<Values>({
    fullName: '',
    phone: '',
    // A person who acts in one hub places a rider in it; anyone else starts with the hub they chose in the switcher of the top bar, and chooses when they chose All hubs.
    hubId: hubs.length === 1 ? (hubs[0]?.id ?? '') : (activeHub ?? ''),
  });
  /** What the form began with: the hub the session starts on is not something the person entered. Leaving asks first once any field differs from it. */
  const [initialValues] = useState(values);
  const unsaved = (Object.keys(values) as (keyof Values)[]).some(
    (field) => values[field] !== initialValues[field],
  );
  const [invalid, setInvalid] = useState<FieldErrors>({});
  const [attempts, setAttempts] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  const command = useConfirmedCommand<NewRider, RiderView>({
    send: (body, key) => acts.create(body, key),
    onDone: onCreated,
    // Sending it again cannot add a second rider: it is sent under the same key, which the server answers with the first rider.
    retryable: true,
    // A refusal is about what was typed, so the fields are drawn again, with the marks the refusal names.
    onRefused: () => {
      setReviewing(false);
    },
    operation: OPERATION,
  });

  const fromServer = command.phase === 'refused' ? refusedFields(command.problem) : {};
  const errorOf = (field: FieldKey): { error?: string } => {
    const text = invalid[field] ?? fromServer[field];
    return text === undefined ? {} : { error: text };
  };
  const belongsToAField = Object.keys(fromServer).length > 0;
  const locked = command.locked;
  const readsRoster = me?.holds('dispatch.read') === true;

  useEffect(() => {
    if (attempts > 0) focusFirstInvalid(form.current);
  }, [attempts]);
  useEffect(() => {
    if (command.phase === 'refused') focusFirstInvalid(form.current);
    if (command.phase === 'unknown') {
      form.current?.querySelector<HTMLElement>('[data-recovery]')?.focus();
    }
  }, [command.phase]);

  /** A change of anything is a new command: the next send is under a new key (`useConfirmedCommand`), and the refusal of the last one is taken off. */
  function change(patch: Partial<Values>, field: FieldKey): void {
    setValues((current) => ({ ...current, ...patch }));
    setInvalid((current) => ({ ...current, [field]: undefined }));
    command.dismiss();
  }

  function send(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (locked) return;
    if (!reviewing) {
      const found = problemsWith(values);
      setInvalid(found);
      if (Object.keys(found).length > 0) {
        setAttempts((count) => count + 1);
        return;
      }
      setReviewing(true);
      return;
    }
    void command.submit(requestOf(values));
  }

  return (
    <TaskForm
      header={{
        title: WORDS.title,
        description: WORDS.description,
        // The way up is offered to a session that can read the roster it leads to.
        ...(readsRoster ? { breadcrumb: [ROSTER_CRUMB] } : {}),
      }}
      formRef={form}
      onSubmit={send}
      busy={command.phase === 'sending'}
      dirty={unsaved}
      review={{
        active: reviewing,
        title: WORDS.reviewTitle,
        backLabel: WORDS.back,
        onBack: () => {
          setReviewing(false);
        },
        children: <Review values={values} hubs={hubs} />,
      }}
      alerts={
        <>
          {command.phase === 'unknown' ? (
            <Alert variant="danger" announce>
              <p>{copyFor({ operation: OPERATION, context: 'unknown-outcome' })}</p>
            </Alert>
          ) : null}
          {command.phase === 'refused' && command.problem !== undefined && !belongsToAField ? (
            <Alert variant="danger" announce>
              <p>{command.problem.message}</p>
              {command.problem.reference === undefined ? null : (
                <p>Reference: {command.problem.reference}</p>
              )}
            </Alert>
          ) : null}
        </>
      }
      actions={
        command.phase === 'unknown' ? (
          <>
            {command.canRetry ? (
              <Button
                key="retry"
                type="button"
                data-recovery
                onClick={() => {
                  void command.retry();
                }}
              >
                {WORDS.tryAgain}
              </Button>
            ) : null}
            {/* A new form could add the rider twice: the way to look is the roster's awaiting-approval view, which says whether the first was made. */}
            {readsRoster ? (
              <Link to="/admin/riders?status=PENDING_APPROVAL">{WORDS.lookAtWaiting}</Link>
            ) : null}
          </>
        ) : (
          <>
            <Button key="submit" type="submit" loading={command.phase === 'sending'}>
              {reviewing ? WORDS.submit : WORDS.review}
            </Button>
            <Link to={readsRoster ? '/admin/riders' : '/'}>{WORDS.cancel}</Link>
          </>
        )
      }
    >
      <TaskFormSection title={WORDS.riderSection}>
        <Field label={WORDS.fullName} required {...errorOf('full_name')}>
          <Input
            name="full_name"
            value={values.fullName}
            maxLength={NAME_LIMIT}
            autoComplete="off"
            readOnly={locked}
            onChange={(event) => {
              change({ fullName: event.target.value }, 'full_name');
            }}
          />
        </Field>
        <Field label={WORDS.phone} required help={WORDS.phoneHelp} {...errorOf('phone')}>
          <Input
            name="phone"
            value={values.phone}
            maxLength={PHONE_LIMIT}
            inputMode="tel"
            autoComplete="off"
            readOnly={locked}
            onChange={(event) => {
              change({ phone: event.target.value }, 'phone');
            }}
          />
        </Field>
      </TaskFormSection>

      <TaskFormSection title={WORDS.hubSection}>
        <Field
          label={WORDS.hub}
          required
          help={hubs.length === 0 ? WORDS.noHub : WORDS.hubHelp}
          {...errorOf('primary_hub_id')}
        >
          <Select
            name="primary_hub_id"
            value={values.hubId}
            disabled={locked || hubs.length === 0}
            onChange={(event) => {
              change({ hubId: event.target.value }, 'primary_hub_id');
            }}
          >
            <option value="">{WORDS.chooseHub}</option>
            {hubs.map((hub) => (
              <option key={hub.id} value={hub.id}>
                {hub.display_name}
              </option>
            ))}
          </Select>
        </Field>
      </TaskFormSection>
    </TaskForm>
  );
}

/**
 * New rider (surfaces/ops-portal.md, *Rider onboarding routes*, `/admin/riders/new`; SLICE-009, S9.9): the maker's half of a rider's approval, on the task form template (the reference
 * pattern adapted is *New vendor*, `/admin/vendors/new`). Two sections in the order the officer thinks of them, the rider (the full name and the phone, asked for as an international
 * number) and the hub (the session's hubs, the one preselected when there is only one), then a short review before anything is sent. **The form has no PIN, no handset, no status and no
 * approver field**, and its request is the contract's body and nothing else: the rider is made waiting for approval, and approval issues nothing.
 *
 * A send takes an `Idempotency-Key`, so a lost answer is sent again under the same key and adds one rider; what was typed is kept whenever the send fails, is not answered or is refused, and
 * a change of anything makes the next send a new command under a new key. A phone already held is told at the phone as in use, and never by whom. Success is a toast with *Open* (the
 * record) and *Add another*, and the form is cleared.
 */
export function RiderNewPage() {
  const navigate = useNavigate();
  // "Add another" draws a new form: its own state, and its own key.
  const [round, setRound] = useState(0);
  return (
    <>
      <title>New rider · Melarc Ops Portal</title>
      <NewRiderForm
        key={round}
        onCreated={(rider) => {
          announceTaskDone({
            message: WORDS.added(rider.full_name),
            open: () => {
              void navigate(`/admin/riders/${rider.id}`);
            },
            another: {
              label: WORDS.another,
              onClick: () => {
                setRound((count) => count + 1);
              },
            },
            id: rider.id,
          });
          setRound((count) => count + 1);
        }}
      />
    </>
  );
}
