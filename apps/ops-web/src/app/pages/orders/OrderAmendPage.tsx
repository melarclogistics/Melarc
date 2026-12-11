import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';

import { PageHeading } from '../../../components/PageHeading';
import { Alert } from '../../../components/ui/alert/Alert';
import { Button } from '../../../components/ui/button/Button';
import { ButtonLink } from '../../../components/ui/button/ButtonLink';
import { useUploadGate } from '../../../components/ui/evidence-upload/UploadGate';
import { focusFirstInvalid } from '../../../components/ui/form/use-submission';
import { HubFloor } from '../../../components/ui/hub-floor/HubFloor';
import { PageHeader } from '../../../components/ui/page-header/PageHeader';
import { drawnData, ReadState } from '../../../components/ui/read-state/ReadState';
import { Skeleton } from '../../../components/ui/skeleton/Skeleton';
import { TaskForm } from '../../../components/ui/templates/TaskForm';
import { useApiClient } from '../../../platform/api/api-client';
import {
  amendPatchOf,
  amendSaveBodyOf,
  isEmptyPatch,
  mergeLatest,
  problemsWith,
  valuesOf,
  type FieldConflicts,
  type MergeField,
  type OrderField,
  type OrderFieldErrors,
  type OrderFormValues,
} from '../../../platform/hub-orders/order-form-model';
import {
  amendOrder,
  previewOrderAmendment,
  readDestinationZones,
} from '../../../platform/hub-orders/orders-commands';
import { useOrder, type OrderRecordView } from '../../../platform/hub-orders/use-orders-queries';
import { ORDERS_WORDS as WORDS } from '../../../platform/problem/orders-copy';
import { copyFor } from '../../../platform/problem/problem-copy';
import { UUID } from '../staff/WithProfile';
import { OrderFields } from './OrderFields';
import { FlowActions, FlowAlerts, movedRule } from './OrderFlowParts';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import { OrderLayout } from './OrderLayout';
import { ParcelPhotoOpener } from './ParcelPhotoOpener';
import { OrderPrice } from './OrderPrice';
import { errorsOf, refusedFields } from './order-refusal-fields';
import { typedLineOf } from './order-typed';
import { orderPath, ordersPath, TO_MAKE_CRUMB } from './orders-presentation';
import { useOrderFlow } from './use-order-flow';
import './orders-pages.css';

const F = WORDS.form;
const C = F.changedByColleague;

/** What each field is called where a conflict names it: the words of the form's own labels. */
const FIELD_LABEL: Record<MergeField, string> = {
  name: F.fields.name,
  phone: F.fields.phone,
  address: F.fields.address,
  landmark: F.fields.landmark,
  sizeClass: F.fields.size,
  destination: F.fields.destination,
  carrierCost: F.fields.carrierCost,
  waybillEvidenceId: F.fields.waybill,
  declaredValue: F.fields.declaredValue,
  highValue: F.fields.highValue,
  evidenceIds: F.fields.evidence,
  serialized: F.fields.serialized,
  serial: F.fields.serial,
  requestedDate: F.fields.requestedDate,
  payer: F.fields.payer,
  splitBasis: F.fields.splitBasis,
  splitAmount: F.fields.splitAmount,
  splitPercentage: F.fields.splitPercentage,
};

/** A value in a conflict, in the words the form uses where it has them (the destination), and as written otherwise. */
function shownValue(field: MergeField, text: string): string {
  if (text === '') return C.empty;
  if (
    field === 'destination' &&
    (text === 'DOORSTEP' || text === 'STATION_DROP' || text === 'CARRIER')
  ) {
    return F.destinations[text].label;
  }
  return text;
}

/**
 * The fields two officers changed differently (Run H, item 2): both values side by side and a choice for each, which the officer makes on purpose. Nothing can be saved while one stands.
 */
function Conflicts({
  conflicts,
  onChoose,
}: {
  readonly conflicts: FieldConflicts;
  readonly onChoose: (field: MergeField, take: 'saved' | 'mine') => void;
}) {
  const fields = (Object.keys(conflicts) as MergeField[]).filter(
    (field) => conflicts[field] !== undefined,
  );
  if (fields.length === 0) return null;
  return (
    <Alert variant="danger" title={C.title} announce>
      <p>{C.intro}</p>
      <ul className="orders-conflicts">
        {fields.map((field) => {
          const conflict = conflicts[field];
          if (conflict === undefined) return null;
          const label = FIELD_LABEL[field];
          return (
            <li key={field} data-conflict={field}>
              <p>
                <strong>{label}</strong>
              </p>
              <p>{`${C.saved}: ${shownValue(field, conflict.saved)}`}</p>
              <p>{`${C.typed}: ${shownValue(field, conflict.typed)}`}</p>
              <p className="orders-conflicts__acts">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    onChoose(field, 'saved');
                  }}
                >
                  {C.keepSaved(label)}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    onChoose(field, 'mine');
                  }}
                >
                  {C.keepMine(label)}
                </Button>
              </p>
            </li>
          );
        })}
      </ul>
    </Alert>
  );
}

function AmendForm({
  record,
  readAt,
  reload,
}: {
  readonly record: OrderRecordView;
  /** When the record was last read successfully (0 while a read is on its way or the last one failed): a read that found the same version is still a read. */
  readonly readAt: number;
  readonly reload: () => Promise<OrderRecordView | undefined>;
}) {
  const client = useApiClient();
  const navigate = useNavigate();
  const { order } = record;
  const intakeId = order.pickup_intake_id ?? '';
  const me = useSignedInSession();
  // The parcel's photo is drawn where the order carries one and the officer may read it.
  const photoId =
    me?.holds('hub.read') === true
      ? (order.intake_parcel_photo_evidence_id ?? undefined)
      : undefined;
  // What the officer's changes are measured against: the order as the server held it when the form was opened, and again each time the order is read and found changed (`takeLatest`).
  const [initial, setInitial] = useState<OrderFormValues>(() => valuesOf(order));
  const [values, setValues] = useState<OrderFormValues>(initial);
  // The fields a colleague and the officer changed differently: kept as typed until the officer chooses (Run H, item 2).
  const [conflicts, setConflicts] = useState<FieldConflicts>({});
  const [colleagueChanged, setColleagueChanged] = useState(false);
  const mirror = useRef({ initial, values, conflicts, recipient: order.recipient });
  useEffect(() => {
    mirror.current = { ...mirror.current, initial, values, conflicts };
  });
  const [invalid, setInvalid] = useState<OrderFieldErrors>({});
  const [attempts, setAttempts] = useState(0);
  const [nothing, setNothing] = useState(false);
  // The code of the order once the change is saved: the page follows it to the order (below), not in the same breath.
  const [saved, setSaved] = useState<string | undefined>(undefined);
  const form = useRef<HTMLFormElement>(null);
  const version = useRef(record.etag);
  /**
   * The order as the latest successful read has it: its version, and what the officer's changes are measured against. A colleague's change to a field the officer did not touch is taken, a field only the officer
   * changed stays as typed, and a field both changed differently is a conflict the officer chooses on. The save always takes the version of this read **and** the values of it, never the version of one and the
   * values of another. It is idempotent: the same read applied twice changes nothing.
   */
  function takeLatest(read: OrderRecordView): void {
    version.current = read.etag;
    const saved = valuesOf(read.order);
    const { initial: before, values: typed, conflicts: standing } = mirror.current;
    mirror.current = { ...mirror.current, recipient: read.order.recipient };
    const merged = mergeLatest(before, typed, saved, standing);
    const same =
      JSON.stringify(before) === JSON.stringify(saved) &&
      JSON.stringify(typed) === JSON.stringify(merged.values);
    mirror.current = {
      ...mirror.current,
      initial: saved,
      values: merged.values,
      conflicts: merged.conflicts,
    };
    if (JSON.stringify(before) !== JSON.stringify(saved)) setInitial(saved);
    if (!same) {
      setValues(merged.values);
      setConflicts(merged.conflicts);
      if (JSON.stringify(before) !== JSON.stringify(saved)) setColleagueChanged(true);
    }
  }
  const gate = useUploadGate();

  const conflictsNow = (): FieldConflicts => mirror.current.conflicts;
  const flow = useOrderFlow(
    {
      operation: 'amendOrder',
      previewOperation: 'previewOrderAmendment',
      preview: (current) =>
        previewOrderAmendment(
          client,
          order.id,
          intakeId,
          amendPatchOf(mirror.current.initial, current, mirror.current.recipient),
        ),
      save: (command, key) =>
        amendOrder(
          client,
          order.id,
          amendSaveBodyOf(
            amendPatchOf(mirror.current.initial, command.values, mirror.current.recipient),
            command.values.reason,
            command.token,
            command.offDayPremiumConfirmed,
          ),
          command.version,
          key,
        ),
      zones: () => readDestinationZones(client, intakeId),
      version: () => version.current,
      reload: async () => {
        const read = await reload();
        if (read !== undefined) takeLatest(read);
      },
      onSaved: (done) => {
        setSaved(done.code);
      },
      // The price of a change is asked for once something was changed and what is entered can be priced: the reason is the save's, never the price's.
      complete: (current, zoneNeeded) =>
        !gate.busy &&
        Object.keys(conflictsNow()).length === 0 &&
        Object.keys(problemsWith(current, { zoneNeeded })).length === 0 &&
        !isEmptyPatch(amendPatchOf(mirror.current.initial, current, mirror.current.recipient)),
      keyOf: (current) =>
        JSON.stringify(amendPatchOf(mirror.current.initial, current, mirror.current.recipient)),
    },
    values,
  );
  // The version a save takes is the latest read of the order, whoever read it: the flow's own re-read (below) or the one the page's line asks for when a read failed and the page was kept (`ReadState`), which the flow
  // does not know of.
  useEffect(() => {
    // 0 is a read on its way or one that failed: nothing is taken from it (and a clock that does not move cannot hide a read that mended, since a read on its way is 0 in between).
    if (readAt === 0) return;
    takeLatest(record);
    flow.readSucceeded();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a read is taken once, when it arrives
  }, [record.etag, readAt]);
  const { command } = flow;
  const fromServer = refusedFields(
    command.phase === 'refused' ? command.problem : flow.checkProblem,
  );
  const tiedToAField = Object.keys(fromServer).length > 0;
  const locked = command.locked;
  const errors: OrderFieldErrors = errorsOf(fromServer, invalid);
  const terms = flow.price.kind === 'ready' ? flow.price.terms : undefined;

  useEffect(() => {
    // A form that was sent holds nothing unsaved: the guard against leaving is off once `saved` is set, and only then does the page go on to the order, with the word that it was changed.
    if (saved !== undefined) void navigate(orderPath(order.id), { state: { amended: saved } });
  }, [saved, navigate, order.id]);
  useEffect(() => {
    if (attempts > 0) focusFirstInvalid(form.current);
  }, [attempts]);
  useEffect(() => {
    // A save refused about a field leaves the error on the field and the focus on it; the price's own refusals take no focus, which is in the field being typed in.
    if (command.phase === 'refused' && tiedToAField) focusFirstInvalid(form.current);
  }, [command.phase, tiedToAField]);
  useEffect(() => {
    // A refusal that removes the save (the parcel has its order, no place is left) is told where the save was, and the focus, which was on the save, goes to it: it would be lost with the button (Run G1, Part 2, item 8).
    if (command.phase === 'conflict' && !movedRule(command.problem?.rule)) {
      form.current?.querySelector<HTMLElement>('[data-refusal]')?.focus();
    }
  }, [command.phase, command.problem?.rule]);
  useEffect(() => {
    if (command.phase === 'unknown')
      form.current?.querySelector<HTMLElement>('[data-recovery]')?.focus();
  }, [command.phase]);

  function change(patch: Partial<OrderFormValues>, ...fields: OrderField[]): void {
    setValues((current) => ({ ...current, ...patch }));
    setNothing(false);
    if (fields.length > 0) {
      setInvalid((current) => {
        const next: Partial<Record<OrderField, string>> = { ...current };
        for (const field of fields) next[field] = undefined;
        return next;
      });
    }
    flow.changed();
    if ('address' in patch || 'landmark' in patch) flow.clearCandidates();
  }

  function choose(field: MergeField, take: 'saved' | 'mine'): void {
    if (take === 'saved') {
      // The colleague's value is the order's now: it is what the baseline holds.
      setValues((current) => ({ ...current, [field]: initial[field] }));
    }
    const next: FieldConflicts = Object.fromEntries(
      Object.entries(mirror.current.conflicts).filter(([key]) => key !== field),
    );
    mirror.current = { ...mirror.current, conflicts: next };
    setConflicts(next);
    setNothing(false);
    flow.changed();
  }

  function send(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (command.locked || gate.busy) return;
    if (Object.keys(conflicts).length > 0) return;
    // The reason of a change is the save's: it is asked for when the officer saves, and the field says so.
    const found = problemsWith(values, {
      amendment: true,
      zoneNeeded: flow.candidates !== undefined,
    });
    setInvalid(found);
    if (Object.keys(found).length > 0) {
      setAttempts((count) => count + 1);
      return;
    }
    // Nothing was changed is told before anything is sent: the server would say the same.
    if (isEmptyPatch(amendPatchOf(initial, values, order.recipient))) {
      setNothing(true);
      return;
    }
    // The price is of what is entered: the one save sends the token of the price on the screen.
    if (flow.pressable) flow.save();
  }

  return (
    <TaskForm
      formRef={form}
      busy={command.phase === 'sending'}
      dirty={
        saved === undefined &&
        (!isEmptyPatch(amendPatchOf(initial, values, order.recipient)) ||
          Object.keys(conflicts).length > 0)
      }
      onSubmit={send}
      alerts={
        <>
          {flow.rereadFailed === undefined ? null : (
            <Alert variant="danger" announce>
              <p>{F.rereadFailed}</p>
              <p>
                <Button type="button" variant="secondary" onClick={flow.checkAgain}>
                  {F.rereadAgain}
                </Button>
              </p>
            </Alert>
          )}
          <Conflicts conflicts={conflicts} onChoose={choose} />
          {colleagueChanged && flow.rereadFailed === undefined ? (
            <p className="orders-note" role="status">
              {C.taken}
            </p>
          ) : null}
          {nothing ? (
            <Alert variant="danger" announce>
              <p>{F.errors.noChange}</p>
            </Alert>
          ) : null}
          <FlowAlerts flow={flow} tiedToAField={tiedToAField} />
        </>
      }
      actions={
        <FlowActions
          flow={flow}
          gate={gate}
          cancelTo={orderPath(order.id)}
          typed={typedLineOf(values, terms)}
          save={F.acts.saveChange}
          saveAt={F.acts.saveChangeAt}
          lookLabel={WORDS.record.acts.openOrder}
        />
      }
      header={{
        title: F.amendTitle(order.code),
        description: F.amendDescription,
        breadcrumb: [
          TO_MAKE_CRUMB,
          ...(order.pickup_intake_id === null
            ? []
            : [{ label: F.breadcrumbOrders, to: ordersPath(order.pickup_intake_id) }]),
          { label: order.code, to: orderPath(order.id) },
        ],
      }}
    >
      <OrderLayout
        photo={photoId === undefined ? null : <ParcelPhotoOpener evidenceId={photoId} />}
        price={
          <OrderPrice
            flow={flow}
            holds={order.locked_price?.amount_minor ?? order.calculated_total_minor}
          />
        }
      >
        <OrderFields
          values={values}
          errors={errors}
          locked={locked}
          intakeId={intakeId}
          candidates={flow.candidates}
          zonesWhy={flow.zonesWhy}
          gate={gate}
          amendment
          change={change}
        />
      </OrderLayout>
    </TaskForm>
  );
}

/** What stops an order being changed: its price is fixed, its arrival was taken back, or its parcel is gone. It is the record's own, read before the form is drawn. */
function whyNot(record: OrderRecordView): string | undefined {
  const { order } = record;
  if (order.commercial_state === 'REVERSED') return F.amendReversed;
  if (order.price_status === 'FROZEN') return F.amendNotAllowed;
  return undefined;
}

function Reading({ id }: { readonly id: string }) {
  const query = useOrder(id);
  // The form was drawn: an order whose price is fixed from then on was fixed **while it was being changed**, and the officer is taken to the order, where a recipient is corrected (Run H, item 2).
  const formShown = useRef(false);
  // A page that is kept after a read that failed again is a page that is drawn (`ReadState`): its own heading is there, and this one is not.
  const read = drawnData(query, { operation: 'getOrder' });
  return (
    <>
      <title>{`${read === undefined ? F.documentTitle : F.amendTitle(read.order.code)} · Melarc Ops Portal`}</title>
      <HubFloor>
        {read === undefined ? <PageHeader title={F.documentTitle} /> : null}
        <ReadState<OrderRecordView>
          query={query}
          isEmpty={() => false}
          empty={null}
          loadingLabel={WORDS.record.loading}
          skeleton={<Skeleton lines={4} />}
          permission="pricing.read"
          operation="getOrder"
        >
          {(record) => {
            const reason = whyNot(record);
            if (reason === undefined) formShown.current = true;
            else if (formShown.current && record.order.price_status === 'FROZEN') {
              return (
                <Navigate
                  to={orderPath(record.order.id)}
                  replace
                  state={{ frozenWhileEditing: record.order.code }}
                />
              );
            }
            return reason === undefined ? (
              <AmendForm
                record={record}
                readAt={query.isFetching || query.isRefetchError ? 0 : query.dataUpdatedAt}
                // A read that failed has no version: it rejects, and the cached record is never taken for a new one.
                reload={async () => (await query.refetch({ throwOnError: true })).data}
              />
            ) : (
              <>
                <PageHeader title={F.amendTitle(record.order.code)} />
                <p className="orders-note">{reason}</p>
                <div className="orders-saved__acts orders-saved__acts--after">
                  <ButtonLink to={orderPath(record.order.id)} variant="secondary" size="lg">
                    {WORDS.record.acts.openOrder}
                  </ButtonLink>
                </div>
              </>
            );
          }}
        </ReadState>
      </HubFloor>
    </>
  );
}

/**
 * Change an order (surfaces/ops-portal.md section 7, `/orders/{id}/amend`; S1.40; `previewOrderAmendment` then `amendOrder`, `hub.intake.itemize`; AC-SLICE-001-47 to 59): **an order is prepared before it is
 * confirmed.** While its price is not fixed, an officer corrects what was written down, with a reason, and the server works the price, the zone and the date out again from the corrected facts; the officer
 * checks them beside the price the order holds now before anything is saved. Only what the officer changed is sent (a member not named is kept), on the version of the order that was read, so that an order that
 * changed since is told and never overwritten. An order whose price is fixed is never edited here: who pays is a correction and a mistaken arrival is for a senior officer to take back.
 */
export function OrderAmendPage() {
  const { id = '' } = useParams();
  if (!UUID.test(id)) {
    return (
      <>
        <title>{`${WORDS.common.notFoundOrder} · Melarc Ops Portal`}</title>
        <PageHeading>{WORDS.common.notFoundOrder}</PageHeading>
        <p>{copyFor({ operation: 'getOrder', code: 'NOT_FOUND' }) ?? WORDS.common.notFoundOrder}</p>
      </>
    );
  }
  return <Reading key={id} id={id} />;
}
