import type { UseQueryResult } from '@tanstack/react-query';
import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { useParams } from 'react-router';

import { Alert } from '../../../components/ui/alert/Alert';
import { Button } from '../../../components/ui/button/Button';
import { ButtonLink } from '../../../components/ui/button/ButtonLink';
import { ForbiddenState } from '../../../components/ui/forbidden-state/ForbiddenState';
import { Link } from '../../../components/ui/link/Link';
import type { BreadcrumbEntry } from '../../../components/ui/page-header/PageHeader';
import { ReasonConfirmationDialog } from '../../../components/ui/reason-confirmation/ReasonConfirmationDialog';
import { TaskForm, TaskFormSection, TaskFormWide } from '../../../components/ui/templates/TaskForm';
import { useApiClient } from '../../../platform/api/api-client';
import { enrolStaffMfa } from '../../../platform/staff/staff-commands';
import type { MfaEnrolOutcome, StaffIdentityView } from '../../../platform/staff/staff-shape';
import type { StaffRecord } from '../../../platform/staff/use-staff-queries';
import { formatInstant } from '../../../platform/time/format-time';
import { WithProfile } from './WithProfile';
import './staff-pages.css';

/** D-09-22: approved by the Product Owner on 8 December 2026. */
export const NOT_ELIGIBLE =
  'A link to set up an authenticator can be sent only to an active person in a role that signs in without one, who has a password and no authenticator.';

/** The pages above the act: the staff list, then the person, which is the way back to the profile. */
function wayUp(id: string, name: string | undefined): readonly BreadcrumbEntry[] {
  return [
    { label: 'Staff', to: '/admin/staff' },
    { label: name ?? 'The profile', to: `/admin/staff/${id}` },
  ];
}

/** What the act came to, in words. There is nothing in it that begins the person's enrolment: the link goes to the person it is for. */
function Done({
  identity,
  outcome,
}: {
  readonly identity: StaffIdentityView;
  readonly outcome: MfaEnrolOutcome;
}) {
  const box = useRef<HTMLDivElement>(null);
  // The button that was here is gone: a keyboard user lands on what replaced it.
  useEffect(() => {
    box.current?.focus();
  }, []);
  const until = outcome.grantExpiresAt === null ? undefined : formatInstant(outcome.grantExpiresAt);
  const where = identity.work_email;
  const link = outcome.coalesced
    ? `Nothing new was sent. A link to set up an authenticator was already on its way to ${where}.`
    : `A link to set up an authenticator is on its way to ${where}.`;
  return (
    <div className="staff-created" ref={box} tabIndex={-1}>
      <div className="staff-created__alert">
        <Alert variant="success">
          <h2 className="staff-created__heading">Link sent</h2>
          <p>{`${link}${until === undefined ? '' : ` It works until ${until}.`}`}</p>
        </Alert>
      </div>
      <p className="staff-action__text">
        {identity.full_name} needs their password to use it, and sets up the authenticator
        themselves. You will not see the link.
      </p>
      <div className="staff-action__buttons">
        <ButtonLink to={`/admin/staff/${identity.id}`}>Back to profile</ButtonLink>
      </div>
    </div>
  );
}

function Enrol({
  record,
  query,
  outcome,
  onDone,
}: {
  readonly record: StaffRecord;
  readonly query: UseQueryResult<StaffRecord>;
  readonly outcome: MfaEnrolOutcome | undefined;
  readonly onDone: (outcome: MfaEnrolOutcome) => void;
}) {
  const client = useApiClient();
  const [asking, setAsking] = useState(false);
  const { identity, etag } = record;
  const name = identity.full_name;

  if (outcome !== undefined) {
    return <Done identity={identity} outcome={outcome} />;
  }
  if (identity.mfa_first_enrolment_state === 'NOT_ELIGIBLE') {
    return (
      <>
        <ForbiddenState kind="unavailable-here" />
        <p className="staff-action__text">{NOT_ELIGIBLE}</p>
      </>
    );
  }

  function ask(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    setAsking(true);
  }

  return (
    <>
      <TaskForm
        onSubmit={ask}
        // The only thing entered on this page is in the question of the act (its reason and note, in its dialog): while the question is open, leaving asks first.
        dirty={asking}
        actions={
          <>
            <Button type="submit">Send link</Button>
            <Link to={`/admin/staff/${identity.id}`}>Cancel</Link>
          </>
        }
      >
        <TaskFormSection title="What happens">
          <TaskFormWide>
            <p className="staff-action__text">
              {`A link to set up an authenticator is sent to ${identity.work_email}. ${name} opens it, enters their password and sets up the authenticator. Nothing else changes: their role, their sessions and the way they sign in stay as they are until they are given a role that needs one. You will not see the link.`}
            </p>
          </TaskFormWide>
        </TaskFormSection>
      </TaskForm>

      <ReasonConfirmationDialog<MfaEnrolOutcome>
        open={asking}
        title={`Send ${name} a link to set up an authenticator?`}
        consequence={
          <p>
            A link that works once is sent to {identity.work_email}. Nothing else about {name}{' '}
            changes.
          </p>
        }
        confirmLabel="Send link"
        // The act does no harm (nothing about the person changes until they set the authenticator up themselves): it is drawn as an act, not as a warning.
        confirmVariant="primary"
        operation="enrolStaffMfa"
        version={etag}
        send={(command) =>
          enrolStaffMfa(client, identity.id, command.version ?? etag, {
            reasonCode: command.reasonCode,
            ...(command.note === undefined ? {} : { note: command.note }),
          })
        }
        onDone={(result) => {
          setAsking(false);
          onDone(result);
        }}
        onCancel={() => {
          setAsking(false);
        }}
        onReload={() => {
          setAsking(false);
          return query.refetch();
        }}
      />
    </>
  );
}

/**
 * Send a person the link to a first authenticator (D-09-22; surfaces/ops-portal.md section 7, `/admin/staff/{id}/mfa/enrol`): the act of a Senior Ops for a person of
 * its own hub, or of a Platform Admin for a person of any hub, before a role that needs an authenticator is given to someone who signs in without one. It is drawn by the
 * task form template, as the reset of an authenticator is (the reference this page adapts): what happens in a section of its own, and the act, with a way out, as the
 * form's actions; the reason is asked in the act's own dialog. The action is offered only when the record says the link may be sent (`mfa_first_enrolment_state`).
 *
 * **The page has no field that could show the link**, and nothing it reads carries one: the link goes to the work email of the person it is for, who needs their own
 * password to use it, and the officer who sends it must not be able to begin another person's enrolment. Its words were approved by the Product Owner on 8 December 2026.
 */
export function StaffMfaEnrolPage() {
  const { id = '' } = useParams();
  const [outcome, setOutcome] = useState<MfaEnrolOutcome | undefined>(undefined);
  return (
    <WithProfile
      id={id}
      heading={(identity) => ({
        title: 'Send authenticator link',
        documentTitle: 'Send authenticator link',
        breadcrumb: wayUp(id, identity?.full_name),
        ...(identity === undefined ? {} : { description: identity.full_name }),
      })}
      back={null}
    >
      {(record, query) => (
        <Enrol record={record} query={query} outcome={outcome} onDone={setOutcome} />
      )}
    </WithProfile>
  );
}
