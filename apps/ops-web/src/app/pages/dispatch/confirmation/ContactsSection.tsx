import { useState } from 'react';

import { Button } from '../../../../components/ui/button/Button';
import { ConfirmationDialog } from '../../../../components/ui/confirmation/ConfirmationDialog';
import { Field } from '../../../../components/ui/field/Field';
import { Input } from '../../../../components/ui/input/Input';
import { Section } from './Section';
import { ReadState, type ReadQuery } from '../../../../components/ui/read-state/ReadState';
import { Select } from '../../../../components/ui/select/Select';
import { useApiClient } from '../../../../platform/api/api-client';
import {
  addOrderContact,
  confirmOrderContact,
  endOrderContact,
} from '../../../../platform/dispatch/confirmation-commands';
import {
  CONTACT_PURPOSES,
  CONTACT_SOURCES,
  type ContactListView,
  type OrderContactView,
} from '../../../../platform/dispatch/confirmation-shape';
import { ActDialog } from '../../manifests/ManifestActDialogs';
import { CALL_WORDS } from '../../../../platform/problem/dispatch-copy';
import { CONTACT_PURPOSE_WORDS } from '../dispatch-presentation';

const SOURCE_WORDS: Readonly<Record<(typeof CONTACT_SOURCES)[number], string>> = {
  RECIPIENT: 'The recipient',
  VENDOR: 'The sender (a registered vendor)',
  INDIVIDUAL_SENDER: 'The sender (an individual)',
  OPS: 'The office',
};

/**
 * The other people who can be reached about a parcel: another line, someone who helps with directions, a receiver the recipient named. **Kept apart from the recipient's own number**, which is never replaced
 * by one of these; each is the recipient's for a delivery day only once it is confirmed for that day, and ended contacts stay in the history. The numbers are the authorised record's.
 */
export function ContactsSection({
  orderId,
  contacts,
  canWork,
  onChanged,
  speaker,
}: {
  readonly orderId: string;
  readonly contacts: ReadQuery<ContactListView>;
  readonly canWork: boolean;
  readonly onChanged: () => unknown;
  /**
   * **Who agreed, chosen where the number is read** (the independent review of PR #158, finding 2): while the call asks who agreed, each receiver the recipient named that is still active has an action beside its
   * number that chooses it by its contact identifier, so that two receivers whose names and endings read alike are told apart by what the officer reads. Nothing is chosen by a label or a position.
   */
  readonly speaker?: {
    readonly asks: boolean;
    readonly chosen: string | null;
    readonly choose: (contactId: string) => void;
  };
}) {
  const client = useApiClient();
  const [adding, setAdding] = useState(false);
  const [acting, setActing] = useState<{
    readonly act: 'confirm' | 'end';
    readonly contact: OrderContactView;
  } | null>(null);
  const [purpose, setPurpose] = useState<(typeof CONTACT_PURPOSES)[number] | ''>('');
  const [source, setSource] = useState<(typeof CONTACT_SOURCES)[number] | ''>('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [errors, setErrors] = useState<{ purpose?: string; source?: string; phone?: string }>({});

  return (
    <Section
      title="Other contacts"
      {...(canWork
        ? {
            action: (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setAdding(true);
                }}
              >
                Add a contact
              </Button>
            ),
          }
        : {})}
    >
      <ReadState<ContactListView>
        query={contacts}
        operation="listOrderContacts"
        permission="dispatch.read"
        capability="see the calls to recipients"
        loadingLabel="Loading the contacts…"
        isEmpty={(list) => list.items.length === 0}
        empty={<p>No other contact is recorded for this parcel.</p>}
      >
        {(list) => (
          <ul className="dispatch-contacts">
            {list.items.map((contact) => (
              <li key={contact.id}>
                <strong>{CONTACT_PURPOSE_WORDS[contact.purpose]}</strong>
                {contact.name === null ? '' : `: ${contact.name}`}, {contact.phone} (
                {SOURCE_WORDS[contact.source]}){contact.state === 'ENDED' ? ', ended' : ''}
                {contact.state === 'ACTIVE' && contact.reconfirmed_for_date
                  ? `, confirmed for ${list.delivery_date}`
                  : ''}
                {canWork &&
                contact.state === 'ACTIVE' &&
                contact.purpose === 'DESIGNATED_RECEIVER' &&
                speaker?.asks === true ? (
                  <span className="dispatch-actions">
                    <Button
                      type="button"
                      variant="secondary"
                      aria-pressed={speaker.chosen === contact.id}
                      aria-label={CALL_WORDS.agreed.selectReceiverFor(
                        contact.name ?? CALL_WORDS.agreed.receiverUnnamed,
                        contact.phone,
                      )}
                      onClick={() => {
                        speaker.choose(contact.id);
                      }}
                    >
                      {CALL_WORDS.agreed.selectReceiver}
                    </Button>
                    {speaker.chosen === contact.id ? (
                      <strong>{CALL_WORDS.agreed.receiverSelected}</strong>
                    ) : null}
                  </span>
                ) : null}
                {canWork && contact.state === 'ACTIVE' ? (
                  <span className="dispatch-actions">
                    {contact.reconfirmed_for_date ? null : (
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => {
                          setActing({ act: 'confirm', contact });
                        }}
                      >
                        Confirm for this day
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        setActing({ act: 'end', contact });
                      }}
                    >
                      End this contact
                    </Button>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </ReadState>
      {adding ? (
        <ActDialog<
          {
            readonly purpose: (typeof CONTACT_PURPOSES)[number];
            readonly source: (typeof CONTACT_SOURCES)[number];
            readonly name: string;
            readonly phone: string;
          },
          OrderContactView
        >
          open
          title="Add a contact for this parcel?"
          consequence={
            <p>The recipient’s own number is not changed. This is another person or line.</p>
          }
          confirmLabel="Add the contact"
          operation="addOrderContact"
          retryable
          build={() => {
            const next: typeof errors = {};
            if (purpose === '') next.purpose = 'Choose what this contact is for.';
            if (source === '') next.source = 'Choose who gave it.';
            if (phone.trim() === '') next.phone = 'Enter the number.';
            setErrors(next);
            if (purpose === '' || source === '' || phone.trim() === '') return undefined;
            return { purpose, source, name: name.trim(), phone: phone.trim() };
          }}
          send={(command, key) =>
            addOrderContact(
              client,
              orderId,
              {
                purpose: command.purpose,
                source: command.source,
                phone: command.phone,
                ...(command.name === '' ? {} : { name: command.name }),
              },
              key,
            )
          }
          onDone={() => {
            setAdding(false);
            setPurpose('');
            setSource('');
            setName('');
            setPhone('');
            void onChanged();
          }}
          onCancel={() => {
            setAdding(false);
          }}
          onReload={onChanged}
        >
          <Field
            label="What it is for"
            required
            {...(errors.purpose === undefined ? {} : { error: errors.purpose })}
          >
            <Select
              name="purpose"
              value={purpose}
              onChange={(event) => {
                setPurpose(event.target.value as typeof purpose);
              }}
            >
              <option value="">Choose</option>
              {CONTACT_PURPOSES.map((each) => (
                <option key={each} value={each}>
                  {CONTACT_PURPOSE_WORDS[each]}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Who gave it"
            required
            {...(errors.source === undefined ? {} : { error: errors.source })}
          >
            <Select
              name="source"
              value={source}
              onChange={(event) => {
                setSource(event.target.value as typeof source);
              }}
            >
              <option value="">Choose</option>
              {CONTACT_SOURCES.map((each) => (
                <option key={each} value={each}>
                  {SOURCE_WORDS[each]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Name">
            <Input
              name="name"
              value={name}
              maxLength={120}
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
          </Field>
          <Field
            label="Number"
            required
            {...(errors.phone === undefined ? {} : { error: errors.phone })}
          >
            <Input
              name="phone"
              inputMode="tel"
              autoComplete="off"
              value={phone}
              maxLength={32}
              onChange={(event) => {
                setPhone(event.target.value);
              }}
            />
          </Field>
        </ActDialog>
      ) : null}
      {acting === null ? null : (
        <ConfirmationDialog<OrderContactView>
          open
          title={
            acting.act === 'confirm' ? 'Confirm this contact for the day?' : 'End this contact?'
          }
          consequence={
            <p>
              {acting.act === 'confirm'
                ? 'Use it only once the recipient has said this person may be reached or may receive the parcel on this day.'
                : 'It stays in the history, and is no longer one the rider may call.'}
            </p>
          }
          confirmLabel={acting.act === 'confirm' ? 'Confirm the contact' : 'End the contact'}
          confirmVariant={acting.act === 'confirm' ? 'primary' : 'danger'}
          operation={acting.act === 'confirm' ? 'confirmOrderContact' : 'endOrderContact'}
          retryable
          send={() =>
            acting.act === 'confirm'
              ? confirmOrderContact(client, orderId, acting.contact.id)
              : endOrderContact(client, orderId, acting.contact.id)
          }
          onDone={() => {
            setActing(null);
            void onChanged();
          }}
          onCancel={() => {
            setActing(null);
          }}
          onReload={onChanged}
        />
      )}
    </Section>
  );
}
