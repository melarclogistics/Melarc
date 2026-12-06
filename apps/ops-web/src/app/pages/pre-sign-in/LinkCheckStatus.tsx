import { FormPage } from '../../../components/FormPage';
import { PageHeading } from '../../../components/PageHeading';
import { Button } from '../../../components/ui/button/Button';
import { LoadingIndicator } from '../../../components/ui/loading/LoadingIndicator';
import { NoReferrer } from './NoReferrer';
import { FormNotice, type Notice } from './notice';

/**
 * What a link page shows while it asks whether its link can be used (the Product Owner's order of 6 December 2026): it names none of the
 * acts (no "set your password", no form, no field), so that a link that cannot be used never has the page it was meant for drawn for it,
 * not even for an instant. It says that it is looking, and nothing that sounds like an answer.
 */
export function CheckingLink() {
  return (
    <>
      <NoReferrer />
      <title>Checking your link · Melarc Ops Portal</title>
      <PageHeading>Checking your link</PageHeading>
      <FormPage>
        <LoadingIndicator label="Checking that your link can be used…" />
      </FormPage>
    </>
  );
}

/**
 * What a link page shows when the question did not come to an answer (no connection, a wait, a fault): the link is still held, nothing was
 * spent, and the person is not told the link is bad, because nobody has said so. They may ask again.
 */
export function LinkNotChecked({
  notice,
  retry,
}: {
  readonly notice: Notice;
  readonly retry: () => void;
}) {
  return (
    <>
      <NoReferrer />
      <title>Your link could not be checked · Melarc Ops Portal</title>
      <PageHeading>We could not check your link</PageHeading>
      <FormPage>
        <FormNotice notice={notice} />
        <div className="ui-form-page__actions">
          <Button type="button" onClick={retry}>
            Try again
          </Button>
        </div>
      </FormPage>
    </>
  );
}
