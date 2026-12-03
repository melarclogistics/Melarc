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
import { useApiClient } from '../../../platform/api/api-client';
import { useConfirmedCommand } from '../../../platform/api/use-confirmed-command';
import { useActiveHub } from '../../../platform/hub/active-hub';
import { copyFor, type Problem } from '../../../platform/problem/problem-copy';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import { createVendorOrganization } from '../../../platform/vendor/vendor-organization-api';
import type {
  NewVendorOrganization,
  VendorOrganizationView,
} from '../../../platform/vendor/vendor-organization-shape';
import { hubNameOf } from '../staff/staff-presentation';
import { registeredKindsSentence } from './vendor-presentation';
import './vendors.css';

const OPERATION = 'createVendorOrganization';

/** The longest an email address can be (RFC 5321), and the longest a phone number can be written with the spaces people put in it. */
const EMAIL_LIMIT = 320;
const PHONE_LIMIT = 32;
const NAME_LIMIT = 200;

type FieldKey =
  | 'responsible_hub_id'
  | 'legal_name'
  | 'trading_name'
  | 'contact_phone'
  | 'contact_email'
  | 'setup_phone'
  | 'setup_email';

type FieldErrors = Partial<Record<FieldKey, string>>;

/** Where the API says a field was refused (`violations[].pointer`), by field. */
const POINTERS: Readonly<Record<string, FieldKey>> = {
  '/responsible_hub_id': 'responsible_hub_id',
  '/legal_name': 'legal_name',
  '/trading_name': 'trading_name',
  '/contact_phone': 'contact_phone',
  '/contact_email': 'contact_email',
  '/recovery_phone': 'setup_phone',
  '/recovery_email': 'setup_email',
};

const wordsFor = (context: string, code = 'VALIDATION_FAILED'): string =>
  copyFor({ operation: OPERATION, context, code }) ?? '';

/** An international number as a person writes it: spaces, hyphens, dots and brackets are allowed on the way in and not on the wire (the contract's shape: `+`, then 8 to 15 digits). */
const INTERNATIONAL = /^\+[1-9]\d{7,14}$/;
const phoneOf = (typed: string): string => typed.replace(/[\s\-().]/g, '');
const isPhone = (typed: string): boolean => INTERNATIONAL.test(phoneOf(typed));

/** An address as an address: something before its `@`, no blank in it, at most 320 characters. The server judges the rest and is shown at the field. */
function isEmail(typed: string): boolean {
  const text = typed.trim();
  return (
    text.length >= 3 && text.length <= EMAIL_LIMIT && text.indexOf('@') > 0 && !/\s/.test(text)
  );
}

interface Values {
  readonly hubId: string;
  readonly legalName: string;
  readonly tradingName: string;
  readonly contactPhone: string;
  readonly contactEmail: string;
  readonly recoveryPhone: string;
  readonly recoveryEmail: string;
}

/**
 * What is wrong with the form before anything is sent: only what the server would refuse for certain, each in the words of its field. **Each pair says what is missing, as a pair**: a
 * business contact is a phone or an email, and so is the setup link's place, and the one pair does not stand in for the other.
 */
function problemsWith(values: Values): FieldErrors {
  const found: FieldErrors = {};
  if (values.hubId === '') found.responsible_hub_id = wordsFor('responsible_hub_id');
  if (values.legalName.trim() === '') found.legal_name = wordsFor('legal_name');

  const contactPhone = values.contactPhone.trim() !== '';
  const contactEmail = values.contactEmail.trim() !== '';
  if (!contactPhone && !contactEmail) found.contact_phone = wordsFor('business_contact');
  else {
    if (contactPhone && !isPhone(values.contactPhone))
      found.contact_phone = wordsFor('contact_phone');
    if (contactEmail && !isEmail(values.contactEmail))
      found.contact_email = wordsFor('contact_email');
  }

  const recoveryPhone = values.recoveryPhone.trim() !== '';
  const recoveryEmail = values.recoveryEmail.trim() !== '';
  if (!recoveryPhone && !recoveryEmail) found.setup_phone = wordsFor('setup_link');
  else {
    if (recoveryPhone && !isPhone(values.recoveryPhone)) {
      found.setup_phone = wordsFor('setup_phone');
    }
    if (recoveryEmail && !isEmail(values.recoveryEmail)) {
      found.setup_email = wordsFor('setup_email');
    }
  }
  return found;
}

/** The fields a refusal is about, in the words of each field, from where the API said it was refused and from its code. */
function refusedFields(problem: Problem | undefined): FieldErrors {
  if (problem === undefined) return {};
  const found: FieldErrors = {};
  if (problem.code === 'HUB_SCOPE_VIOLATION') {
    found.responsible_hub_id = wordsFor('responsible_hub_id', 'HUB_SCOPE_VIOLATION');
  }
  for (const violation of problem.violations ?? []) {
    const field = POINTERS[violation.pointer];
    if (field !== undefined && found[field] === undefined) found[field] = wordsFor(field);
  }
  return found;
}

/** The request for what was typed. A field left empty is left out: the contract takes an empty one as a refusal, never as nothing. */
function requestOf(values: Values): NewVendorOrganization {
  const trading = values.tradingName.trim();
  const contactPhone = phoneOf(values.contactPhone);
  const contactEmail = values.contactEmail.trim();
  const recoveryPhone = phoneOf(values.recoveryPhone);
  const recoveryEmail = values.recoveryEmail.trim();
  return {
    responsible_hub_id: values.hubId,
    legal_name: values.legalName.trim(),
    ...(trading === '' ? {} : { trading_name: trading }),
    ...(contactPhone === '' ? {} : { contact_phone: contactPhone }),
    ...(contactEmail === '' ? {} : { contact_email: contactEmail }),
    ...(recoveryPhone === '' ? {} : { recovery_phone: recoveryPhone }),
    ...(recoveryEmail === '' ? {} : { recovery_email: recoveryEmail }),
  };
}

/**
 * What the officer is about to create, before it is sent. **The setup-link pair is told by its kind and never by its value**: the form it was typed in is the one place it is shown, and what the
 * server will do with it is the approver's choice of one kind of the two.
 */
function Review({
  values,
  hubs,
}: {
  readonly values: Values;
  readonly hubs: readonly { readonly id: string; readonly display_name: string }[];
}) {
  const trading = values.tradingName.trim();
  const contactPhone = values.contactPhone.trim() === '' ? undefined : phoneOf(values.contactPhone);
  const contactEmail = values.contactEmail.trim() === '' ? undefined : values.contactEmail.trim();
  return (
    <>
      <DescriptionList
        items={[
          { label: 'Legal name', value: values.legalName.trim() },
          ...(trading === '' ? [] : [{ label: 'Trading name', value: trading }]),
          { label: 'Hub', value: hubNameOf(values.hubId, hubs) },
          ...(contactPhone === undefined ? [] : [{ label: 'Business phone', value: contactPhone }]),
          ...(contactEmail === undefined ? [] : [{ label: 'Business email', value: contactEmail }]),
          {
            label: 'Setup link channels',
            value: registeredKindsSentence({
              has_recovery_phone: values.recoveryPhone.trim() !== '',
              has_recovery_email: values.recoveryEmail.trim() !== '',
            }),
          },
        ]}
      />
      <p>
        Adding the vendor makes an application that is waiting for an approver.{' '}
        <strong>Nothing is sent yet</strong>: approval queues a setup link for the channel the
        approver chooses. An approver other than you decides it, unless your account is allowed to
        decide what it made.
      </p>
    </>
  );
}

function NewVendorForm({
  onCreated,
}: {
  readonly onCreated: (organization: VendorOrganizationView) => void;
}) {
  const client = useApiClient();
  const me = useSignedInSession();
  const hubs = me?.session.authorized_hubs ?? [];
  const activeHub = useActiveHub();
  const [values, setValues] = useState<Values>({
    // A person who acts in one hub places a vendor in it; anyone else starts with the hub they chose in the switcher of the top bar, and chooses when they chose All hubs.
    hubId: hubs.length === 1 ? (hubs[0]?.id ?? '') : (activeHub ?? ''),
    legalName: '',
    tradingName: '',
    contactPhone: '',
    contactEmail: '',
    recoveryPhone: '',
    recoveryEmail: '',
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

  const command = useConfirmedCommand<NewVendorOrganization, VendorOrganizationView>({
    send: (body, key) => createVendorOrganization(client, body, key),
    onDone: onCreated,
    // The form is not read again: there is no record to look at before the answer. Sending it again cannot add a second vendor, because it is sent under the same key.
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

  useEffect(() => {
    if (attempts > 0) focusFirstInvalid(form.current);
  }, [attempts]);
  useEffect(() => {
    if (command.phase === 'refused') focusFirstInvalid(form.current);
    if (command.phase === 'unknown') {
      form.current?.querySelector<HTMLElement>('[data-recovery]')?.focus();
    }
  }, [command.phase]);

  function change(patch: Partial<Values>, ...fields: FieldKey[]): void {
    setValues((current) => ({ ...current, ...patch }));
    setInvalid((current) => {
      const next: FieldErrors = { ...current };
      for (const field of fields) next[field] = undefined;
      return next;
    });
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
      // A short review comes before anything is sent: what will be made, and that nothing is sent until an approver approves.
      setReviewing(true);
      return;
    }
    void command.submit(requestOf(values));
  }

  return (
    <TaskForm
      header={{
        title: 'New vendor',
        description: 'The application waits for an approver before the vendor can sign in.',
        // The way up is offered to a session that can read the list it leads to.
        ...(me?.holds('vendor.read') === true
          ? { breadcrumb: [{ label: 'Vendors', to: '/admin/vendors' }] }
          : {}),
      }}
      formRef={form}
      onSubmit={send}
      busy={command.phase === 'sending'}
      dirty={unsaved}
      review={{
        active: reviewing,
        title: 'Check before you add the vendor',
        backLabel: 'Go back and change',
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
                Try again
              </Button>
            ) : null}
            {/* A second attempt as a new form could add the vendor twice: the way to look is the list of applications, which says whether the first was made. */}
            <Link to="/admin/vendors/approvals?view=all">Look at the applications</Link>
          </>
        ) : (
          <>
            <Button key="submit" type="submit" loading={command.phase === 'sending'}>
              {reviewing ? 'Add the vendor' : 'Review'}
            </Button>
            <Link to={me?.holds('vendor.read') === true ? '/admin/vendors' : '/'}>Cancel</Link>
          </>
        )
      }
    >
      <TaskFormSection title="The business">
        <Field label="Legal name" required {...errorOf('legal_name')}>
          <Input
            name="legal_name"
            value={values.legalName}
            maxLength={NAME_LIMIT}
            autoComplete="off"
            readOnly={locked}
            onChange={(event) => {
              change({ legalName: event.target.value }, 'legal_name');
            }}
          />
        </Field>
        <Field
          label="Trading name"
          help="Optional. The name the business trades under, where it has one."
          {...errorOf('trading_name')}
        >
          <Input
            name="trading_name"
            value={values.tradingName}
            maxLength={NAME_LIMIT}
            autoComplete="off"
            readOnly={locked}
            onChange={(event) => {
              change({ tradingName: event.target.value }, 'trading_name');
            }}
          />
        </Field>
        <Field
          label="Hub"
          required
          help={
            hubs.length === 0
              ? 'Your session lists no hub to place a vendor in.'
              : 'The hub that looks after this vendor.'
          }
          {...errorOf('responsible_hub_id')}
        >
          <Select
            name="responsible_hub_id"
            value={values.hubId}
            disabled={locked || hubs.length === 0}
            onChange={(event) => {
              change({ hubId: event.target.value }, 'responsible_hub_id');
            }}
          >
            <option value="">Choose a hub</option>
            {hubs.map((hub) => (
              <option key={hub.id} value={hub.id}>
                {hub.display_name}
              </option>
            ))}
          </Select>
        </Field>
      </TaskFormSection>

      <TaskFormSection
        title="Business contact"
        description="Give a phone, an email, or both. Ops uses them to reach the business, and a booking starts from the phone."
      >
        <Field
          label="Business phone"
          help="With the country code, for example +233 24 000 0000."
          {...errorOf('contact_phone')}
        >
          <Input
            name="contact_phone"
            value={values.contactPhone}
            maxLength={PHONE_LIMIT}
            inputMode="tel"
            autoComplete="off"
            readOnly={locked}
            onChange={(event) => {
              change({ contactPhone: event.target.value }, 'contact_phone');
            }}
          />
        </Field>
        <Field label="Business email" {...errorOf('contact_email')}>
          <Input
            name="contact_email"
            value={values.contactEmail}
            maxLength={EMAIL_LIMIT}
            inputMode="email"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            readOnly={locked}
            onChange={(event) => {
              change({ contactEmail: event.target.value }, 'contact_email');
            }}
          />
        </Field>
      </TaskFormSection>

      <TaskFormSection
        title="Setup link"
        description="Give a phone, an email, or both. The setup link, and any later recovery link, is sent only here: it is not a business contact, and it is not shown again."
      >
        <Field
          label="Setup link phone"
          help="With the country code, for example +233 24 000 0000."
          {...errorOf('setup_phone')}
        >
          <Input
            name="setup_phone"
            value={values.recoveryPhone}
            maxLength={PHONE_LIMIT}
            inputMode="tel"
            autoComplete="off"
            readOnly={locked}
            onChange={(event) => {
              change({ recoveryPhone: event.target.value }, 'setup_phone');
            }}
          />
        </Field>
        <Field label="Setup link email" {...errorOf('setup_email')}>
          <Input
            name="setup_email"
            value={values.recoveryEmail}
            maxLength={EMAIL_LIMIT}
            inputMode="email"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            readOnly={locked}
            onChange={(event) => {
              change({ recoveryEmail: event.target.value }, 'setup_email');
            }}
          />
        </Field>
      </TaskFormSection>
    </TaskForm>
  );
}

/**
 * New vendor (surfaces/ops-portal.md section 7, `/admin/vendors/new`; SLICE-008, Milestone A): the maker's half of the vendor's approval. It creates the organisation, its sign-in account and a
 * credential **with no secret**, as an application that waits for an approver (the task form template; the reference pattern is *Add a staff profile*). Three sections in the order the officer thinks
 * of them: the business, the business contact, and where the setup link goes; a short review comes before anything is sent. **The form has no password, no secret, no status and no link field**: the
 * vendor sets its own secret from a link that is queued only when an approver approves the application, to the kind of channel the approver chooses.
 *
 * **The setup-link pair is typed here once and read back by nothing**: the answer holds neither, and the page keeps the pair only in the form's own state, which is gone when the form is. A send
 * takes an `Idempotency-Key`, so a lost answer is sent again under the same key and cannot add the vendor twice; what was typed is kept whenever the send fails, is not answered or is refused.
 */
export function VendorNewPage() {
  const navigate = useNavigate();
  // "Add another" draws a new form: its own state, and its own key.
  const [round, setRound] = useState(0);
  return (
    <>
      <title>New vendor · Melarc Ops Portal</title>
      <NewVendorForm
        key={round}
        onCreated={(organization) => {
          // What was made, in the page's words and from the server's answer. It says nothing of the setup link, the address or the number it was given for.
          announceTaskDone({
            message: `${organization.legal_name} was added. Its application is waiting for an approver.`,
            open: () => {
              void navigate(`/admin/vendors/approvals/${organization.id}`);
            },
            another: {
              label: 'Add another',
              onClick: () => {
                setRound((count) => count + 1);
              },
            },
            id: organization.id,
          });
          setRound((count) => count + 1);
        }}
      />
    </>
  );
}
