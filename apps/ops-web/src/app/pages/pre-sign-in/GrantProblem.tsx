import { FormPage } from '../../../components/FormPage';
import { PageHeading } from '../../../components/PageHeading';
import { Link } from '../../../components/ui/link/Link';
import { GRANT_CANNOT_BE_USED } from '../../../platform/problem/problem-copy';
import { SIGN_IN_PATH } from '../../../platform/session/paths';
import { FocusedRegion } from './notice';

/** The sentence for a person who has already done what the link was for, by the step it was for. */
const FINISHED_WORDS = {
  password: 'If you have already set your password, sign in.',
  authenticator: 'If you have already set up your authenticator, sign in.',
} as const;

/**
 * The one error of a link page (ops-portal.md section 7): **one** page for an unknown, expired, consumed or superseded grant, a link that
 * carried none, and one the page has held for too long. It does not say which, it does not re-open the form, and it tells the person what to
 * do (the Product Owner's wording of 6 December 2026: open the original email again, and if that does not help, ask the administrator who
 * arranged the setup for a new link), and offers sign-in for a person who had already finished.
 *
 * `finished` is the step the link was for, which a person who opens the same email again after doing it has finished: setting the password
 * (`/setup/credential`) or setting up the authenticator (`/setup/mfa`). The sentence names it, because having a password alone does not say whether a
 * person has set up the authenticator (the Product Owner, 6 December 2026).
 *
 * `focus` is for the page a person is taken to by what they just did (the form was replaced by this): focus moves to it. A link that never
 * had a grant shows this at once, with focus where the browser put it.
 */
export function GrantProblem({
  focus,
  finished = 'password',
}: {
  readonly focus: boolean;
  readonly finished?: keyof typeof FINISHED_WORDS;
}) {
  const content = (
    <>
      <PageHeading>This link cannot be used</PageHeading>
      <FormPage>
        <p>{GRANT_CANNOT_BE_USED}</p>
        <p>{FINISHED_WORDS[finished]}</p>
        <p>
          <Link to={SIGN_IN_PATH}>Go to sign-in</Link>
        </p>
      </FormPage>
    </>
  );
  return (
    <>
      <title>Link cannot be used · Melarc Ops Portal</title>
      {focus ? <FocusedRegion>{content}</FocusedRegion> : content}
    </>
  );
}
