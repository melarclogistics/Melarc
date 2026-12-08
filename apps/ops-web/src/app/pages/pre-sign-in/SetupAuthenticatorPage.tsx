import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router';

import { FormPage } from '../../../components/FormPage';
import { PageHeading } from '../../../components/PageHeading';
import { Button } from '../../../components/ui/button/Button';
import { Field } from '../../../components/ui/field/Field';
import { emptyField, fieldText, useSubmission } from '../../../components/ui/form/use-submission';
import { Link } from '../../../components/ui/link/Link';
import { PasswordInput } from '../../../components/ui/password-input/PasswordInput';
import { useApiClient } from '../../../platform/api/api-client';
import { answerOf, unexpectedResponse } from '../../../platform/api/api-response';
import { signInPasswordTooLong } from '../../../platform/auth/password-rule';
import { parseMfaFirstEnrolmentBegun } from '../../../platform/auth/pre-sign-in-shape';
import { useGrantToken, type GrantToken } from '../../../platform/auth/use-grant-token';
import { copyFor, problemOf } from '../../../platform/problem/problem-copy';
import { MAX_HOLD_MS } from '../../../platform/secrets/use-transient-secret';
import { RECOVERY_PATH, SETUP_MFA_PATH } from '../../../platform/session/paths';
import { GrantProblem } from './GrantProblem';
import { CheckingLink, LinkNotChecked } from './LinkCheckStatus';
import { NoReferrer } from './NoReferrer';
import { FocusedRegion, FormNotice, noticeOf, refusesField, type Notice } from './notice';
import { FIRST_ENROLLING_STATE, usePreSignInFlow } from './pre-sign-in-flow';
import { useLinkCheck } from './use-link-check';

const OPERATION = 'beginMfaFirstEnrolment';
const CHECK_OPERATION = 'checkMfaFirstEnrolmentLink';

const PASSWORD_EMPTY = 'Enter your password.';
const PASSWORD_TOO_LONG =
  copyFor({ operation: OPERATION, context: 'password', code: 'VALIDATION_FAILED' }) ??
  'A password has at most 128 characters.';
const NOT_CORRECT =
  copyFor({ operation: OPERATION, code: 'INVALID_CREDENTIALS' }) ?? 'The password is not correct.';

/**
 * `/setup/authenticator` (`checkMfaFirstEnrolmentLink`, `beginMfaFirstEnrolment`; D-09-22, the Product Owner's design of 8 December 2026). A staff member whose role signs in
 * without an authenticator begins a first one before a role that needs one is given to them, from the link an officer had sent to their work email **and their current
 * password**: the mailbox alone can already reset a password, so the link alone would let whoever reads it attach an authenticator to an account about to be given more.
 *
 * - **Opening the page redeems nothing.** The grant is read from the fragment once and taken out of the address (`useGrantToken`), and **the link is checked when the page
 *   opens**, as every link page's is: the form is drawn only for a link that can be used now, one that cannot shows the one error, and a check that got no answer says so.
 * - **The password is the person's current one**, typed into a field the browser's password manager fills (`current-password`), read from the form when it is sent, never
 *   trimmed, and not left in the field once the server has answered. A wrong password, and an account the sign-in has locked, are one refusal on the field, as at sign-in's
 *   first step; the link stays usable, and the person can try again.
 * - **The material of the authenticator** (its provisioning address and the continuation grant) is handed over in memory to `/setup/mfa`, which shows it once and proves a
 *   code as it does for everyone, and the history state says the authenticator is a first one (`FIRST_ENROLLING_STATE`), so that the pages after it say how this person
 *   signs in: as they do now, until a role needs a code.
 *
 * Its words were approved by the Product Owner on 8 December 2026.
 */
export function SetupAuthenticatorPage() {
  const { enrolment } = usePreSignInFlow();
  // A link that arrives is judged on its own: the material of an earlier authenticator, and the requests on their way for it, are let go of first.
  const grant = useGrantToken({ onArrival: enrolment.clear });
  return <SetupAuthenticatorOpening key={grant.opening} grant={grant} />;
}

/** One opening of a link: everything the page keeps for it is in here, and a new opening begins it afresh. */
function SetupAuthenticatorOpening({ grant }: { readonly grant: GrantToken }) {
  const client = useApiClient();
  const navigate = useNavigate();
  const { enrolment } = usePreSignInFlow();
  const [refused, setRefused] = useState(false);
  const [passwordError, setPasswordError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  // On the way to the authenticator. Using the link up empties it, and a page that finds none would call the link bad.
  const [leaving, setLeaving] = useState(false);

  const ask = useCallback(
    async (token: string, signal: AbortSignal) => {
      const answer = answerOf(
        await client.POST('/auth/staff/setup/authenticator/check', {
          body: { setup_token: token },
          signal,
        }),
      );
      if (answer.status !== 204) throw unexpectedResponse(answer.status);
    },
    [client],
  );
  const { clear: clearGrant } = grant;
  const onUnusable = useCallback(() => {
    clearGrant();
    setRefused(true);
  }, [clearGrant]);
  const check = useLinkCheck({
    token: grant.token,
    ask,
    operation: CHECK_OPERATION,
    refusal: 'SETUP_GRANT_INVALID',
    onUnusable,
  });

  const submission = useSubmission(async (form) => {
    const token = grant.token;
    if (token === undefined) return 'failed';
    const password = fieldText(form, 'password');
    setNotice(undefined);
    const fault =
      password === ''
        ? PASSWORD_EMPTY
        : signInPasswordTooLong(password)
          ? PASSWORD_TOO_LONG
          : undefined;
    setPasswordError(fault);
    if (fault !== undefined) return 'invalid';

    // A flow is begun before the request is sent: the material of the authenticator is held only if the flow is still current when it arrives.
    const flow = enrolment.begin();
    try {
      const answer = answerOf(
        await client.POST('/auth/staff/setup/authenticator/begin', {
          body: { setup_token: token, password },
          signal: flow.signal,
        }),
      );
      emptyField(form, 'password');
      // The flow was called off while the request was on its way (the person left, or another link arrived): the answer is for a screen that has gone.
      if (!flow.current()) return 'failed';
      const next = parseMfaFirstEnrolmentBegun(answer.data);
      if (next === undefined) throw unexpectedResponse(answer.status);
      if (!enrolment.hold(flow, next, MAX_HOLD_MS)) return 'failed';
      setLeaving(true);
      grant.clear();
      void navigate(SETUP_MFA_PATH, { replace: true, state: FIRST_ENROLLING_STATE });
      return 'accepted';
    } catch (error) {
      if (!flow.current()) {
        emptyField(form, 'password');
        return 'failed';
      }
      const problem = problemOf(error, { operation: OPERATION });
      if (problem.kind === 'stale' || problem.kind === 'session-ended') return 'failed';

      const field = emptyField(form, 'password');
      if (problem.code === 'SETUP_GRANT_INVALID') {
        grant.clear();
        setRefused(true);
        return 'failed';
      }
      if (problem.code === 'INVALID_CREDENTIALS') {
        setPasswordError(NOT_CORRECT);
        field?.focus();
        return 'invalid';
      }
      if (problem.kind === 'invalid' && refusesField(problem, '/password')) {
        setPasswordError(PASSWORD_TOO_LONG);
        return 'invalid';
      }
      setNotice(noticeOf(problem, OPERATION));
      field?.focus();
      return 'failed';
    }
  });

  if (leaving) return null;
  // The fragment is still in the address: it is being read, and the page has nothing to say yet.
  if (grant.reading) return <NoReferrer />;

  if (refused || grant.status !== 'held') {
    return (
      <>
        <NoReferrer />
        <GrantProblem focus={refused} finished="authenticator" />
      </>
    );
  }

  // The link has not been judged yet, or could not be: no form, and not the link's error either, until somebody has said which it is.
  if (check?.phase === 'unconfirmed') {
    return <LinkNotChecked notice={check.notice} retry={check.retry} />;
  }
  if (check?.phase !== 'usable') return <CheckingLink />;

  const form = (
    <>
      <PageHeading>Set up your authenticator</PageHeading>
      <FormPage>
        {notice === undefined ? null : <FormNotice notice={notice} />}
        <p>
          You have been asked to set up an authenticator. Enter your password to begin. Nothing
          starts until you do.
        </p>
        <form {...submission.formProps}>
          <Field label="Password" required error={passwordError}>
            <PasswordInput name="password" autoComplete="current-password" />
          </Field>
          <div className="ui-form-page__actions">
            <Button type="submit" loading={submission.pending}>
              Begin set-up
            </Button>
          </div>
        </form>
        <p>
          <Link to={RECOVERY_PATH}>Forgot your password?</Link>
        </p>
      </FormPage>
    </>
  );
  return (
    <>
      <NoReferrer />
      <title>Set up your authenticator · Melarc Ops Portal</title>
      {/* The button the person pressed to ask again is gone: focus goes to the page that took its place, as it does for an outcome. */}
      {check.retried ? <FocusedRegion>{form}</FocusedRegion> : form}
    </>
  );
}
