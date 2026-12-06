import { FormPage } from '../../../components/FormPage';
import { PageHeading } from '../../../components/PageHeading';
import { Button } from '../../../components/ui/button/Button';
import { LoadingIndicator } from '../../../components/ui/loading/LoadingIndicator';
import { NoReferrer } from './NoReferrer';
import { FormNotice, type Notice } from './notice';

/**
 * What a link page shows while it asks whether its link can be used (the Product Owner's order of 6 December 2026): it names none of the
 * acts (no "set your password", no form, no field), so that a link that cannot be used never has the page it was meant for drawn for it,
 * not even for an instant. It says that it is looking, and nothing that sounds like an answer. The words are the Product Owner's.
 */
export function CheckingLink() {
  return (
    <>
      <NoReferrer />
      <title>Checking your link · Melarc Ops Portal</title>
      <PageHeading>Checking your link</PageHeading>
      <FormPage>
        <LoadingIndicator label="Checking your link…" />
      </FormPage>
    </>
  );
}

/**
 * What a link page shows when the question did not come to an answer: the link is still held, nothing was spent, and the person is not told the
 * link is bad, because nobody has said so. `retry` is there only for a failure that may pass (no answer, a fault, a wait): the person may ask again.
 * For a refusal (the `Origin` of the request) it is not, and the words say what to do instead, which is to open the link in the original email again.
 */
export function LinkNotChecked({
  notice,
  retry,
}: {
  readonly notice: Notice;
  readonly retry: (() => void) | undefined;
}) {
  return (
    <>
      <NoReferrer />
      <title>Your link could not be checked · Melarc Ops Portal</title>
      <PageHeading>We couldn’t check your link</PageHeading>
      <FormPage>
        <FormNotice notice={notice} />
        {retry === undefined ? null : (
          <div className="ui-form-page__actions">
            <Button type="button" onClick={retry}>
              Try again
            </Button>
          </div>
        )}
      </FormPage>
    </>
  );
}
