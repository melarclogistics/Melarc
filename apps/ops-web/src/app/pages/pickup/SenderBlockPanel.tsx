import { useRef, useState } from 'react';

import { Alert } from '../../../components/ui/alert/Alert';
import { Button } from '../../../components/ui/button/Button';
import { DescriptionList } from '../../../components/ui/description-list/DescriptionList';
import { Field } from '../../../components/ui/field/Field';
import { Panel } from '../../../components/ui/panel/Panel';
import { ReadState } from '../../../components/ui/read-state/ReadState';
import { Select } from '../../../components/ui/select/Select';
import { Skeleton } from '../../../components/ui/skeleton/Skeleton';
import { Textarea } from '../../../components/ui/textarea/Textarea';
import { useApiClient } from '../../../platform/api/api-client';
import {
  blockSender,
  BLOCK_SCOPES,
  liftSenderBlock,
  useSenderBlocks,
  type BlockScope,
  type SenderBlockRequest,
  type SenderBlockView,
} from '../../../platform/pickup/sender-block-api';
import { copyFor, type Problem } from '../../../platform/problem/problem-copy';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import { formatInstant } from '../../../platform/time/format-time';
import {
  GROUNDS_WORDS,
  SUSPENSION_GROUNDS,
  type SuspensionGrounds,
} from '../../../platform/vendor/vendor-standing-api';
import { ActDialog } from '../manifests/ManifestActDialogs';
import { hubNameOf } from '../staff/staff-presentation';

const REASON_LIMIT = 1000;

/**
 * What a block on a walk-in sender does and does not do, in one place (SLICE-008, D-08-09). **Drafts for the Product Owner to approve.** They say that a block stops a new booking, that it changes no pickup already
 * booked, and that the sender is not told.
 */
export const SENDER_BLOCK_WORDS = {
  what: 'A block stops new bookings for this sender. It changes no pickup already booked, and the sender is not told.',
  none: 'This sender is not blocked from booking pickups.',
} as const;

interface Invalid {
  readonly scope?: string | undefined;
  readonly grounds?: string | undefined;
  readonly reason?: string | undefined;
}

const wordsFor = (operation: string, context: string, code = 'VALIDATION_FAILED'): string =>
  copyFor({ operation, context, code }) ?? '';

/**
 * The block on the sender of a walk-in's pickup request (surfaces/ops-portal.md section 7; SLICE-008, D-08-09), for a reader of vendors: whether the sender is blocked, **where the block applies** (one hub, or every hub),
 * on what grounds and why, and since when, with a lifted block kept on the record. A holder of `vendor.sender_block.create` blocks the sender (**the reach is chosen by the person and never inferred**: the page cannot tell
 * the tier of a session, so the server judges the choice and a refusal says so in words that name nobody) and a holder of `vendor.sender_block.lift` lifts a block, each with a reason, under a key of its own so that a lost
 * answer sent again does it once. **A block stops a new booking and nothing already booked**, and the sender is not told. The page decides nothing: what is offered is a hint, and the server checks the key, the reach and
 * the state.
 */
export function SenderBlockPanel({
  senderId,
  hubId,
}: {
  readonly senderId: string;
  /** The hub of the request: where a block of one hub applies. */
  readonly hubId: string;
}) {
  const client = useApiClient();
  const me = useSignedInSession();
  const reads = me?.holds('vendor.read') === true;
  const mayBlock = me?.holds('vendor.sender_block.create') === true;
  const mayLift = me?.holds('vendor.sender_block.lift') === true;
  const query = useSenderBlocks(senderId, reads);
  const [act, setAct] = useState<
    | { readonly kind: 'block' }
    | { readonly kind: 'lift'; readonly block: SenderBlockView }
    | undefined
  >(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [scope, setScope] = useState<BlockScope | ''>('');
  const [grounds, setGrounds] = useState<SuspensionGrounds | ''>('');
  const [reason, setReason] = useState('');
  const [invalid, setInvalid] = useState<Invalid>({});
  const noticeBox = useRef<HTMLDivElement>(null);
  if (me === undefined || !reads) return null;

  const hubs = me.session.authorized_hubs;
  const hubName = hubNameOf(hubId, hubs);
  const whereOf = (block: SenderBlockView): string =>
    block.scope === 'PLATFORM_WIDE' ? 'Every hub' : `${hubNameOf(block.hub_id, hubs)} only`;
  const reachOf = (block: SenderBlockView): string =>
    block.scope === 'PLATFORM_WIDE' ? 'every hub' : hubNameOf(block.hub_id, hubs);

  const close = (): void => {
    setAct(undefined);
    setScope('');
    setGrounds('');
    setReason('');
    setInvalid({});
  };
  const finish = (message: string): void => {
    close();
    setNotice(message);
    void query.refetch();
    queueMicrotask(() => noticeBox.current?.focus());
  };

  return (
    <Panel
      title="Sender block"
      headingLevel={2}
      {...(mayBlock
        ? {
            action: (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setNotice(undefined);
                  setAct({ kind: 'block' });
                }}
              >
                Block this sender
              </Button>
            ),
          }
        : {})}
    >
      {notice === undefined ? null : (
        <div ref={noticeBox} tabIndex={-1}>
          <Alert variant="success">
            <p>{notice}</p>
          </Alert>
        </div>
      )}
      <p>{SENDER_BLOCK_WORDS.what}</p>
      <ReadState<readonly SenderBlockView[]>
        query={query}
        isEmpty={() => false}
        empty={null}
        loadingLabel="Loading the blocks of this sender…"
        skeleton={<Skeleton lines={2} />}
        permission="vendor.read"
        capability="see vendor accounts"
        operation="listAdHocSenderBlocks"
      >
        {(blocks) => (
          <>
            {blocks.some((block) => block.standing === 'ACTIVE') ? null : (
              <p>{SENDER_BLOCK_WORDS.none}</p>
            )}
            {blocks.toReversed().map((block) => (
              <div key={block.id} className="pickup-sender-block">
                <DescriptionList
                  items={[
                    {
                      label: 'Standing',
                      value: block.standing === 'ACTIVE' ? 'Blocked' : 'Lifted',
                    },
                    { label: 'Where', value: whereOf(block) },
                    { label: 'Grounds', value: GROUNDS_WORDS[block.grounds] },
                    { label: 'Reason', value: block.reason },
                    { label: 'Blocked on', value: formatInstant(block.created_at) ?? undefined },
                    ...(block.lifted_at === null
                      ? []
                      : [
                          {
                            label: 'Lifted on',
                            value: formatInstant(block.lifted_at) ?? undefined,
                          },
                          { label: 'Why it was lifted', value: block.lift_reason ?? undefined },
                        ]),
                  ]}
                />
                {block.standing === 'ACTIVE' && mayLift ? (
                  <Button
                    type="button"
                    variant="secondary"
                    aria-label={`Lift the block in ${reachOf(block)}`}
                    onClick={() => {
                      setNotice(undefined);
                      setAct({ kind: 'lift', block });
                    }}
                  >
                    Lift the block
                  </Button>
                ) : null}
              </div>
            ))}
          </>
        )}
      </ReadState>
      {act?.kind === 'block' ? (
        <ActDialog<SenderBlockRequest, SenderBlockView>
          open
          title="Block this sender?"
          consequence={<p>{SENDER_BLOCK_WORDS.what}</p>}
          confirmLabel="Block the sender"
          operation="blockAdHocSender"
          retryable
          build={() => {
            const found: { scope?: string; grounds?: string; reason?: string } = {};
            if (scope === '') found.scope = wordsFor('blockAdHocSender', 'scope');
            if (grounds === '') found.grounds = wordsFor('blockAdHocSender', 'grounds');
            if (reason.trim() === '') {
              found.reason = wordsFor('blockAdHocSender', 'reason', 'REASON_REQUIRED');
            }
            setInvalid(found);
            if (Object.keys(found).length > 0 || scope === '' || grounds === '') return undefined;
            return scope === 'HUB_LOCAL'
              ? { scope, hub_id: hubId, grounds, reason: reason.trim() }
              : { scope, grounds, reason: reason.trim() };
          }}
          send={(command, key) => blockSender(client, senderId, command, key)}
          onDone={() => {
            finish('The sender is blocked.');
          }}
          onCancel={close}
          onReload={() => {
            close();
            return query.refetch();
          }}
          onRefused={(problem: Problem) => {
            const found: { scope?: string; grounds?: string; reason?: string } = {};
            for (const violation of problem.violations ?? []) {
              if (violation.pointer === '/reason') {
                found.reason = wordsFor('blockAdHocSender', 'reason');
              } else if (violation.pointer === '/grounds') {
                found.grounds = wordsFor('blockAdHocSender', 'grounds');
              } else if (violation.pointer === '/scope' || violation.pointer === '/hub_id') {
                found.scope = wordsFor('blockAdHocSender', 'scope');
              }
            }
            if (Object.keys(found).length > 0) setInvalid(found);
          }}
        >
          <Field
            label="Where it applies"
            required
            {...(invalid.scope === undefined ? {} : { error: invalid.scope })}
          >
            <Select
              name="scope"
              value={scope}
              onChange={(event) => {
                setScope(BLOCK_SCOPES.find((each) => each === event.target.value) ?? '');
                setInvalid((current) => ({ ...current, scope: undefined }));
              }}
            >
              <option value="">Choose where it applies</option>
              <option value="HUB_LOCAL">{`Only in ${hubName}`}</option>
              <option value="PLATFORM_WIDE">In every hub</option>
            </Select>
          </Field>
          <Field
            label="Grounds"
            required
            {...(invalid.grounds === undefined ? {} : { error: invalid.grounds })}
          >
            <Select
              name="grounds"
              value={grounds}
              onChange={(event) => {
                setGrounds(SUSPENSION_GROUNDS.find((each) => each === event.target.value) ?? '');
                setInvalid((current) => ({ ...current, grounds: undefined }));
              }}
            >
              <option value="">Choose the grounds</option>
              {SUSPENSION_GROUNDS.map((each) => (
                <option key={each} value={each}>
                  {GROUNDS_WORDS[each]}
                </option>
              ))}
            </Select>
          </Field>
          <ReasonField
            value={reason}
            error={invalid.reason}
            onChange={(value) => {
              setReason(value);
              setInvalid((current) => ({ ...current, reason: undefined }));
            }}
          />
        </ActDialog>
      ) : null}
      {act?.kind === 'lift' ? (
        <ActDialog<{ readonly reason: string }, SenderBlockView>
          open
          title="Lift the block?"
          consequence={
            <p>{`The sender may book pickups again in ${reachOf(act.block)}. The block stays on the record.`}</p>
          }
          confirmLabel="Lift the block"
          operation="liftAdHocSenderBlock"
          retryable
          build={() => {
            if (reason.trim() === '') {
              setInvalid({ reason: wordsFor('liftAdHocSenderBlock', 'reason', 'REASON_REQUIRED') });
              return undefined;
            }
            setInvalid({});
            return { reason: reason.trim() };
          }}
          send={(command, key) =>
            liftSenderBlock(client, senderId, act.block.id, command.reason, key)
          }
          onDone={() => {
            finish('The block is lifted.');
          }}
          onCancel={close}
          onReload={() => {
            close();
            return query.refetch();
          }}
          onRefused={(problem: Problem) => {
            if (problem.violations?.some((violation) => violation.pointer === '/reason')) {
              setInvalid({ reason: wordsFor('liftAdHocSenderBlock', 'reason') });
            }
          }}
        >
          <ReasonField
            value={reason}
            error={invalid.reason}
            onChange={(value) => {
              setReason(value);
              setInvalid({});
            }}
          />
        </ActDialog>
      ) : null}
    </Panel>
  );
}

function ReasonField({
  value,
  error,
  onChange,
}: {
  readonly value: string;
  readonly error: string | undefined;
  readonly onChange: (value: string) => void;
}) {
  return (
    <Field
      label="Reason"
      required
      help="One line. Leave out any email address or phone number."
      {...(error === undefined ? {} : { error })}
    >
      <Textarea
        name="reason"
        value={value}
        maxLength={REASON_LIMIT}
        autoComplete="off"
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </Field>
  );
}
