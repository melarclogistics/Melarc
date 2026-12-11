import { useRef, useState } from 'react';

import { Alert } from '../../../components/ui/alert/Alert';
import { Button } from '../../../components/ui/button/Button';
import { DescriptionList } from '../../../components/ui/description-list/DescriptionList';
import { Field } from '../../../components/ui/field/Field';
import { Input } from '../../../components/ui/input/Input';
import { Panel } from '../../../components/ui/panel/Panel';
import { ReadState } from '../../../components/ui/read-state/ReadState';
import { Skeleton } from '../../../components/ui/skeleton/Skeleton';
import { Textarea } from '../../../components/ui/textarea/Textarea';
import { useApiClient } from '../../../platform/api/api-client';
import { copyFor, type Problem } from '../../../platform/problem/problem-copy';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import {
  correctVendorContact,
  useVendorOrganization,
  type VendorOrganizationRecord,
} from '../../../platform/vendor/vendor-organization-api';
import type {
  VendorOrganizationStatus,
  VendorOrganizationView,
} from '../../../platform/vendor/vendor-organization-shape';
import { ActDialog } from '../manifests/ManifestActDialogs';
import { EMAIL_LIMIT, isEmail, isPhone, PHONE_LIMIT, phoneOf } from './vendor-contact-input';

const REASON_LIMIT = 1000;
const OPERATION = 'correctVendorContact';

/**
 * What the business contact is for and what correcting it does, in one place (SLICE-008, D-08-15 (4)). **Drafts for the Product Owner to approve.** They say what the contact is used for, that the vendor's setup and
 * recovery links are another place, and that the vendor is not told; and why no act is offered where the server would refuse it.
 */
export const CONTACT_WORDS = {
  what: 'Ops uses the business phone and email to reach the vendor, and a booking starts from the phone. They are not where the vendor’s setup and recovery links go.',
  changes:
    'This changes where notices to the vendor are sent and the phone a new booking starts from. It does not change where the vendor’s setup and recovery links go, and the vendor is not told.',
  notApproved: 'The business contact can be corrected once the vendor’s application is approved.',
  rejected: 'A rejected vendor’s business contact cannot be changed.',
  terminated: 'A terminated vendor’s business contact cannot be changed.',
} as const;

/**
 * What stands in the way of a correction, said above the act, by where the vendor stands: an application still waiting is corrected once it is approved (the approver judges it as written), and a rejection and a
 * termination are final. An active vendor and a suspended one (whose notices still go to its contact) have nothing in the way.
 */
function standingWords(standing: VendorOrganizationStatus): string | undefined {
  switch (standing) {
    case 'ACTIVE':
    case 'SUSPENDED':
      return undefined;
    case 'CREATED_BY_OPS':
    case 'PENDING_SENIOR_OPS_REVIEW':
      return CONTACT_WORDS.notApproved;
    case 'REJECTED':
      return CONTACT_WORDS.rejected;
    case 'TERMINATED':
      return CONTACT_WORDS.terminated;
  }
}

/** What the form sends: each contact it names is a value to set or `null` to remove, and the contact it does not name stays. */
interface ContactCommand {
  readonly contact_phone?: string | null;
  readonly contact_email?: string | null;
  readonly reason: string;
}

/** What the form says is wrong, by field. */
interface Invalid {
  readonly phone?: string | undefined;
  readonly email?: string | undefined;
  readonly reason?: string | undefined;
}

const wordsFor = (context: string, code = 'VALIDATION_FAILED'): string =>
  copyFor({ operation: OPERATION, context, code }) ?? '';

/**
 * A vendor's business contact on its record (surfaces/ops-portal.md section 7; SLICE-008, D-08-15 (4)), for a holder of `vendor.contact.correct` (a Senior Ops at the vendor's hub, a Platform Admin at any hub): the phone and
 * the email as the server states them, and the act that corrects them with a reason, on the version just read. **It is shown to the holders of the key alone** and offered while the vendor is active or suspended: for a vendor
 * whose application waits, one rejected and one ended the words say why there is no act. The form sends only what changed (an emptied field is a contact removed), refuses before it sends what the server would refuse for
 * certain (nothing changed, no contact left, a phone or an address that is not one, no reason), and shows a refusal the server names at its field. The vendor's sign-in recovery channel is not here and cannot be reached from here.
 */
export function VendorContactPanel({ organizationId }: { readonly organizationId: string }) {
  const client = useApiClient();
  const me = useSignedInSession();
  const may = me?.holds('vendor.contact.correct') === true;
  const query = useVendorOrganization(organizationId, may);
  const [acting, setActing] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [reason, setReason] = useState('');
  const [invalid, setInvalid] = useState<Invalid>({});
  const noticeBox = useRef<HTMLDivElement>(null);

  // The panel is for the holders of the key; a reader of the vendor's record who does not hold it is shown none of it.
  if (!may) return null;

  const close = (): void => {
    setActing(false);
    setReason('');
    setInvalid({});
  };
  const finish = (): void => {
    close();
    setNotice('The business contact is corrected.');
    void query.refetch();
    queueMicrotask(() => noticeBox.current?.focus());
  };
  const begin = (organization: VendorOrganizationView): void => {
    setNotice(undefined);
    setPhone(organization.contact_phone ?? '');
    setEmail(organization.contact_email ?? '');
    setReason('');
    setInvalid({});
    setActing(true);
  };

  return (
    <Panel title="Business contact" headingLevel={2}>
      {notice === undefined ? null : (
        <div ref={noticeBox} tabIndex={-1}>
          <Alert variant="success">
            <p>{notice}</p>
          </Alert>
        </div>
      )}
      <p>{CONTACT_WORDS.what}</p>
      <ReadState<VendorOrganizationRecord>
        query={query}
        isEmpty={() => false}
        empty={null}
        loadingLabel="Loading the business contact…"
        skeleton={<Skeleton lines={2} />}
        permission="vendor.read"
        capability="see vendor accounts"
        operation="getVendorOrganization"
      >
        {(record) => {
          const { organization } = record;
          const standing = organization.operational_status;
          const blocked = standingWords(standing);
          const correctable = standing === 'ACTIVE' || standing === 'SUSPENDED';
          return (
            <>
              <DescriptionList
                missingText="Not set"
                items={[
                  { label: 'Business phone', value: organization.contact_phone ?? undefined },
                  { label: 'Business email', value: organization.contact_email ?? undefined },
                ]}
              />
              {blocked === undefined ? null : <p>{blocked}</p>}
              {correctable ? (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    begin(organization);
                  }}
                >
                  Correct the business contact
                </Button>
              ) : null}
              {acting ? (
                <ActDialog<ContactCommand, VendorOrganizationView>
                  open
                  title="Correct the business contact?"
                  consequence={<p>{CONTACT_WORDS.changes}</p>}
                  confirmLabel="Save the contact"
                  operation={OPERATION}
                  retryable={false}
                  build={() => {
                    const typedPhone = phoneOf(phone);
                    const typedEmail = email.trim();
                    const phoneChanged = typedPhone !== (organization.contact_phone ?? '');
                    const emailChanged = typedEmail !== (organization.contact_email ?? '');
                    const found: { phone?: string; email?: string; reason?: string } = {};
                    if (typedPhone !== '' && !isPhone(phone))
                      found.phone = wordsFor('contact_phone');
                    if (typedEmail !== '' && !isEmail(email))
                      found.email = wordsFor('contact_email');
                    if (found.phone === undefined && found.email === undefined) {
                      if (!phoneChanged && !emailChanged) found.phone = wordsFor('unchanged');
                      else if (typedPhone === '' && typedEmail === '') {
                        found[phoneChanged ? 'phone' : 'email'] = wordsFor('needs_one');
                      }
                    }
                    if (reason.trim() === '') {
                      found.reason = wordsFor('reason', 'REASON_REQUIRED');
                    }
                    setInvalid(found);
                    if (Object.keys(found).length > 0) return undefined;
                    return {
                      ...(phoneChanged
                        ? { contact_phone: typedPhone === '' ? null : typedPhone }
                        : {}),
                      ...(emailChanged
                        ? { contact_email: typedEmail === '' ? null : typedEmail }
                        : {}),
                      reason: reason.trim(),
                    };
                  }}
                  send={(command) =>
                    correctVendorContact(client, organizationId, record.etag, command)
                  }
                  onDone={finish}
                  onCancel={close}
                  onReload={() => {
                    close();
                    return query.refetch();
                  }}
                  onRefused={(problem: Problem) => {
                    const found: { phone?: string; email?: string; reason?: string } = {};
                    if (problem.code === 'REASON_REQUIRED') {
                      found.reason = wordsFor('reason', 'REASON_REQUIRED');
                    }
                    for (const violation of problem.violations ?? []) {
                      if (violation.pointer === '/reason') {
                        found.reason = wordsFor('reason');
                      } else if (violation.pointer === '/contact_phone') {
                        found.phone = wordsFor(refusedContext(violation.rule, 'contact_phone'));
                      } else if (violation.pointer === '/contact_email') {
                        found.email = wordsFor(refusedContext(violation.rule, 'contact_email'));
                      }
                    }
                    if (Object.keys(found).length > 0) setInvalid(found);
                  }}
                >
                  <Field
                    label="Business phone"
                    help="With the country code, for example +233 24 000 0000. Leave it empty to remove it."
                    {...(invalid.phone === undefined ? {} : { error: invalid.phone })}
                  >
                    <Input
                      name="contact_phone"
                      value={phone}
                      maxLength={PHONE_LIMIT}
                      inputMode="tel"
                      autoComplete="off"
                      onChange={(event) => {
                        setPhone(event.target.value);
                        setInvalid((current) => ({ ...current, phone: undefined }));
                      }}
                    />
                  </Field>
                  <Field
                    label="Business email"
                    help="Leave it empty to remove it."
                    {...(invalid.email === undefined ? {} : { error: invalid.email })}
                  >
                    <Input
                      name="contact_email"
                      value={email}
                      maxLength={EMAIL_LIMIT}
                      inputMode="email"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      onChange={(event) => {
                        setEmail(event.target.value);
                        setInvalid((current) => ({ ...current, email: undefined }));
                      }}
                    />
                  </Field>
                  <Field
                    label="Reason"
                    required
                    help="One line. Leave out any email address or phone number."
                    {...(invalid.reason === undefined ? {} : { error: invalid.reason })}
                  >
                    <Textarea
                      name="reason"
                      value={reason}
                      maxLength={REASON_LIMIT}
                      autoComplete="off"
                      onChange={(event) => {
                        setReason(event.target.value);
                        setInvalid((current) => ({ ...current, reason: undefined }));
                      }}
                    />
                  </Field>
                </ActDialog>
              ) : null}
            </>
          );
        }}
      </ReadState>
    </Panel>
  );
}

/** The words a refusal of a field is told in: the two rules the server holds that belong to no one field (a correction that changes nothing, one that leaves no contact), else the field's own. */
function refusedContext(rule: string, field: 'contact_phone' | 'contact_email'): string {
  if (rule === 'unchanged') return 'unchanged';
  if (rule === 'required') return 'needs_one';
  return field;
}
