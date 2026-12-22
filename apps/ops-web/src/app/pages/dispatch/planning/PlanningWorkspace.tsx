import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';

import { Button } from '../../../../components/ui/button/Button';
import { ButtonLink } from '../../../../components/ui/button/ButtonLink';
import { DatePicker } from '../../../../components/ui/date-picker/DatePicker';
import type { DataTableHandle } from '../../../../components/ui/data-table/DataTable';
import { AlertDialog } from '../../../../components/ui/dialog/AlertDialog';
import { EmptyStateV2 } from '../../../../components/ui/empty-state/EmptyStateV2';
import { Field } from '../../../../components/ui/field/Field';
import { focusFirstInvalid } from '../../../../components/ui/form/use-submission';
import { FreshnessLine } from '../../../../components/ui/page-header/PageHeader';
import { Select } from '../../../../components/ui/select/Select';
import { Textarea } from '../../../../components/ui/textarea/Textarea';
import { Alert } from '../../../../components/ui/alert/Alert';
import { Builder } from '../../../../components/ui/templates/Builder';
import { CommandOutcomeNotice } from '../../../../components/ui/reason-confirmation/command-outcome';
import { useApiClient } from '../../../../platform/api/api-client';
import { useConfirmedCommand } from '../../../../platform/api/use-confirmed-command';
import {
  isWholeDay,
  planningAddressOf,
  planningPathOf,
} from '../../../../platform/dispatch/planning-address';
import {
  createDeliveryRun,
  reviewedParcelsOf,
  RunCreationFailure,
  type NewDeliveryRun,
} from '../../../../platform/dispatch/planning-commands';
import {
  changedPositionsOf,
  MAX_PRIORITY_REASON,
  MAX_RUN_PARCELS,
  type CreatedRunView,
  type CreationRefusal,
} from '../../../../platform/dispatch/planning-shape';
import { usePoolPages, useRuns } from '../../../../platform/dispatch/use-planning-queries';
import { useActiveHub } from '../../../../platform/hub/active-hub';
import { cannotText } from '../../../../platform/problem/capability-words';
import { problemOf } from '../../../../platform/problem/problem-copy';
import { useSignedInSession } from '../../../../platform/session/use-permissions';
import { formatInstant, todayText } from '../../../../platform/time/format-time';
import { HeldPanel } from './HeldPanel';
import { LoadList, type LoadListHandle, type ParcelMark } from './LoadList';
import { PoolSearch } from './PoolSearch';
import {
  isComplete,
  orderIdsOf,
  parcelCount,
  scopeKeyOf,
  usePlanningScope,
  useUnsavedDrafts,
  visitOf,
} from './planning-drafts';
import {
  creationRuleWords,
  PARCEL_CHANGE_WORDS,
  parcelsText,
  PLANNING_WORDS,
  visitChangeText,
  visitsText,
} from './planning-presentation';
import { RunStrip } from './RunStrip';
import { VisitTable, visitRowsOf } from './VisitTable';
import { changedVisitsOf, currentRowsOf } from './visit-changes';
import './planning-pages.css';

const NO_HUBS: readonly { readonly id: string; readonly display_name: string }[] = [];

/** The browser's own warning for a reload or a closed tab while a choice that was not saved is held: the drafts live in the application's memory, which a reload empties. */
function useWarnBeforeUnload(unsaved: boolean): void {
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
    };
  }, [unsaved]);
}

/** What holds the save back: its words, and the visit the officer is taken to (a visit that changed, or one that is not whole). */
interface Blocker {
  readonly text: string;
  readonly visit?: string;
}

interface Refusal {
  /** The draft the answer was for. */
  readonly draftId: string;
  /** The order of the list that was sent: a refused parcel is named by its place in it. */
  readonly ids: readonly string[];
  readonly failure: CreationRefusal;
}

/**
 * The planning workspace (SLICE-002, E3; Round 6 §6.1; surfaces/ops-portal.md, rows R9 and R10): **two panes under a strip of the day's runs**. The pool of one hub for one day, by zone, its parcels
 * grouped into the server's visits and chosen whole; and the load being proposed, which is nothing until it is saved. `/ready-pool` is the pool with the choice beside it, and `/delivery-runs/new` is the
 * same workspace with the save: one workspace, two entrances, and the drafts are shared between them (in the application's memory, isolated by session, hub and day).
 *
 * **What it does not decide.** Eligibility is the server's (the pool is its list, each parcel is judged again when the run is saved, and a refusal is drawn on the parcel it names with the rest of the choice
 * kept); the priority is a recommendation and a departure from it asks its reason; no capacity of a rider is judged (a run holds at most 64 parcels, a technical limit); no delivery time is offered or
 * promised; nothing is reserved but by a save, and **saving and releasing are separate acts**: the run is saved with no rider, and the rider and the release for calls are the run's page's.
 */
export function PlanningWorkspace({ mode }: { readonly mode: 'pool' | 'build' }) {
  const client = useApiClient();
  const me = useSignedInSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const hubs = me?.session.authorized_hubs ?? NO_HUBS;
  const switcherHubId = useActiveHub();
  const onlyHubId = hubs.length === 1 ? hubs[0]?.id : undefined;
  // **What the page that led here was looking at** (Batch 12, finding F): the pool's day, and the hub the officer named in it, are in the address, read strictly once, when this page is first drawn
  // (`planning-address.ts`), and they are the first values of the page's own choices below. The page's own default stands where the address says nothing it can use, and it never says what the address held.
  const [sentFor] = useState(() => planningAddressOf(params));
  const [pickedHub, setPickedHub] = useState<string | undefined>(sentFor.hubId);
  // A run is for one hub: the switcher's, the only hub of the session, or the one the officer names here when the switcher is on *All hubs* and the session reaches several (**a hub the session does not
  // list is no hub**, wherever it came from).
  const hubId =
    switcherHubId ??
    onlyHubId ??
    (hubs.some((hub) => hub.id === pickedHub) ? pickedHub : undefined);
  const hubName = hubs.find((hub) => hub.id === hubId)?.display_name;
  const [dayInput, setDayInput] = useState<string | null>(() => sentFor.day ?? todayText());
  const day = isWholeDay(dayInput) ? dayInput : undefined;
  const canBuild = me?.holds('dispatch.run.create') === true;

  const key = scopeKeyOf(hubId, day ?? '');
  const { state, active, drafts } = usePlanningScope(me?.session.id ?? '', hubId, day ?? '');
  const unsaved = useUnsavedDrafts();
  useWarnBeforeUnload(unsaved);

  const pool = usePoolPages({
    hubId,
    serviceDate: day,
    zoneId: active.zoneId,
    locality: active.locality,
    enabled: me !== undefined,
  });
  const runs = useRuns({
    ...(hubId === undefined ? {} : { hubId }),
    ...(day === undefined ? {} : { serviceDate: day }),
    pageSize: 100,
    enabled: me !== undefined && hubId !== undefined && day !== undefined,
  });
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = pool;
  const items = useMemo(() => pool.data?.pages.flatMap((page) => page.items) ?? [], [pool.data]);
  const itemIds = useMemo(() => new Set(items.map((item) => item.order_id)), [items]);
  const rows = useMemo(() => visitRowsOf(items), [items]);
  const fullyRead = pool.isSuccess && !pool.isFetching && !hasNextPage;
  const readMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  // What this read covers: what a parcel's absence from it can prove (`visit-changes.ts`).
  const read = useMemo(
    () => ({ complete: fullyRead, zoneId: active.zoneId, locality: active.locality }),
    [fullyRead, active.zoneId, active.locality],
  );

  // The zones read so far are kept for the filters, and each visit chosen gets the parcels of it that a later page showed: **a visit chosen is whole** across pages.
  useEffect(() => {
    if (items.length === 0) return;
    drafts.rememberPool(key, items);
    drafts.addMembers(key, items);
  }, [drafts, key, items, active.id]);
  // **What the pool said is kept with the draft** (Batch 11, finding 05): this read changes what the draft knows of the parcels it speaks for and leaves the rest as it was, so that a visit told as changed
  // stays told through a read for another zone, a page not read or a place. It is asked after a read (even of nothing: a whole read that lists nothing proves every parcel gone) and after the visits change.
  useEffect(() => {
    drafts.noteRead(key, items, read);
  }, [drafts, key, items, read, active.id, active.visits]);
  const incomplete = active.visits.filter((visit) => !isComplete(visit));
  const readable = incomplete.some(
    (visit) => active.zoneId === undefined || visit.zone_id === active.zoneId,
  );
  useEffect(() => {
    if (readable) readMore();
  }, [readable, readMore, items.length]);

  // **What the pool says of each visit chosen** (B9-05; Batch 11, finding 05), from the rows actually read, from what the draft knew of its parcels before this read (`active.seen`: what a read that does not
  // speak of a parcel leaves as it was) and from what this session saved, and nothing else (`visit-changes.ts`): a parcel in another visit, a size other than the one the visit was chosen with, a parcel that
  // joined it, **a parcel corrected in place (its address, its landmark, its zone, its day, its size)**, a parcel on a run saved here, a parcel gone from a pool that was read whole with no filter that could
  // hide it. A visit that changed is told where it is drawn and is never merged: the officer chooses it again as it is now, or takes it out. It is worked out again when the visits, the rows, what the draft
  // knew or what was read change, and not when the officer types. **What the page cannot see is the server's**: the save sends the revision of each parcel as it was chosen, and a visit whose parcel the API
  // refused as changed (`parcel_changed`) is told as changed by its word (`active.revised`), however the pool reads (`visit-changes.ts`).
  const changed = useMemo(
    () =>
      changedVisitsOf(active.visits, {
        rows: items,
        read,
        taken: state.taken,
        seen: active.seen,
        revised: active.revised,
      }),
    [active.visits, active.seen, active.revised, items, read, state.taken],
  );
  const tableRows = useMemo(
    () =>
      changed.size === 0
        ? rows
        : visitRowsOf(
            items,
            new Map(
              [...changed].map(
                ([visitKey, entry]) => [visitKey, entry.changes.map(visitChangeText)] as const,
              ),
            ),
          ),
    [changed, items, rows],
  );

  // The place the officer was at in a draft is given back once its pool has been read, whatever page or filter it was left at.
  const scrollTo = useRef<number | undefined>(undefined);
  const settled = !pool.isFetching && (pool.isSuccess || pool.isError);
  useEffect(() => {
    if (!settled || scrollTo.current === undefined) return;
    const top = scrollTo.current;
    scrollTo.current = undefined;
    window.scrollTo(0, top);
  }, [settled, active.id]);

  const poolTable = useRef<DataTableHandle>(null);
  // The officer asked for the next page with the button. While it reads, the button stays and keeps the focus; when the last page has been read the button goes, and the focus goes to the rows.
  const moreAsked = useRef(false);
  useEffect(() => {
    if (!moreAsked.current || isFetchingNextPage) return;
    moreAsked.current = false;
    if (!hasNextPage) poolTable.current?.focusResults();
  }, [isFetchingNextPage, hasNextPage]);
  const form = useRef<HTMLFormElement>(null);
  const loadList = useRef<LoadListHandle>(null);
  const [discarding, setDiscarding] = useState<string | undefined>(undefined);
  const [letGo, setLetGo] = useState(0);
  const [attempts, setAttempts] = useState(0);
  const [refusal, setRefusal] = useState<Refusal | undefined>(undefined);
  const [made, setMade] = useState<string | undefined>(undefined);
  /** The words the save was refused in when it was tried and could not go (B9-05): told as an alert until what held it back is gone. */
  const [triedWith, setTriedWith] = useState<string | undefined>(undefined);
  const sent = useRef<{
    readonly key: string;
    readonly draftId: string;
    readonly ids: readonly string[];
  }>({
    key: '',
    draftId: '',
    ids: [],
  });

  const command = useConfirmedCommand<NewDeliveryRun, CreatedRunView>({
    send: async (body, idempotencyKey) => {
      try {
        return await createDeliveryRun(client, body, idempotencyKey);
      } catch (error) {
        if (error instanceof RunCreationFailure) {
          setRefusal({
            draftId: sent.current.draftId,
            ids: body.order_ids,
            failure: error.refusal,
          });
          // **A parcel changed after the officer chose it** (`parcel_changed`): nothing was saved. The API's word is kept with the draft for the parcels it named, by their places in the list that was sent, and the
          // pool is read again, so that the officer sees the parcels as they are now. Nothing is sent again by itself: the officer looks, and chooses the visits again.
          const changedIds = changedPositionsOf(error.refusal).flatMap((place) => {
            const id = body.order_ids[place];
            return id === undefined ? [] : [id];
          });
          if (changedIds.length > 0) {
            drafts.noteRevised(sent.current.key, sent.current.draftId, changedIds);
            void pool.refetch();
          }
        }
        throw error;
      }
    },
    // Only a save reserves: the draft is a run now, and the parcels it held are marked as taken in the other drafts.
    onDone: (created) => {
      drafts.saved(sent.current.key, sent.current.draftId, sent.current.ids, created.run.code);
      setRefusal(undefined);
      setMade(created.run.id);
    },
    // The pool is read again: what the officer chose may have been taken, and what the server says is what the pool is.
    onReload: () => pool.refetch(),
    retryable: true,
    operation: 'createDeliveryRun',
  });
  useEffect(() => {
    if (made !== undefined) void navigate(`/delivery-runs/${made}`, { state: { created: true } });
  }, [made, navigate]);

  const refused = command.phase === 'refused' || command.phase === 'conflict';
  const problem = refused ? command.problem : undefined;
  const dateError = problem?.code === 'SERVICE_DATE_NOT_PERMITTED' ? problem.message : undefined;
  const serverAskedReason =
    problem?.code === 'REASON_REQUIRED' ||
    problem?.violations?.some((violation) => violation.pointer === '/priority_reason') === true;
  useEffect(() => {
    if (attempts > 0) focusFirstInvalid(form.current);
  }, [attempts]);
  useEffect(() => {
    if (command.phase === 'refused') focusFirstInvalid(form.current);
    if (command.phase === 'unknown' || command.phase === 'conflict') {
      form.current?.querySelector<HTMLElement>('[data-recovery]')?.focus();
    }
  }, [command.phase]);

  if (me === undefined) return null;
  const locked = command.locked;
  const picked = new Map(
    active.visits.flatMap((visit) =>
      visit.parcels.map((parcel) => [parcel.order_id, parcel] as const),
    ),
  );
  const chosenKeys = active.visits.map((visit) => visit.key);
  const parcels = parcelCount(active);
  const overLimit = parcels > MAX_RUN_PARCELS;

  /** What is said under a parcel of a visit that changed: which parcel it is. */
  const parcelNotes = new Map<string, string>();
  for (const { changes } of changed.values()) {
    for (const change of changes) {
      if (change.kind === 'taken') {
        for (const parcel of change.parcels) {
          parcelNotes.set(parcel.orderId, PARCEL_CHANGE_WORDS.taken(parcel.run));
        }
      } else if (change.kind === 'gone') {
        for (const id of change.orderIds) parcelNotes.set(id, PARCEL_CHANGE_WORDS.gone);
      } else if (change.kind === 'moved') {
        for (const id of change.orderIds) parcelNotes.set(id, PARCEL_CHANGE_WORDS.moved);
      } else if (change.kind === 'revised') {
        for (const id of change.orderIds) {
          if (!parcelNotes.has(id)) parcelNotes.set(id, PARCEL_CHANGE_WORDS.revised);
        }
      } else if (change.kind === 'facts') {
        for (const parcel of change.parcels) {
          // A parcel already told as gone, taken or in another visit is told so; the facts are in the visit's own sentence.
          if (!parcelNotes.has(parcel.orderId)) {
            parcelNotes.set(
              parcel.orderId,
              PARCEL_CHANGE_WORDS.facts(parcel.changes.map((each) => each.fact)),
            );
          }
        }
      }
    }
  }
  const staleOf = (orderId: string): string | undefined => parcelNotes.get(orderId);

  /**
   * Why the save is not open now, in the order of what the officer waits for and then does (B9-05): the pool is being read, or its read failed (what was chosen cannot be checked against it), a visit
   * changed, a visit is not whole. It is the one rule of the button and of the submit: **the button is only the sign of it**, and Enter in a field of the form comes to the same place.
   */
  const blocker: Blocker | undefined = (() => {
    if (mode !== 'build' || active.visits.length === 0) return undefined;
    const words = PLANNING_WORDS.build.blocked;
    if (pool.isFetching) return { text: words.reading };
    if (pool.isError) return { text: words.failed };
    const [firstChanged] = changed;
    if (firstChanged !== undefined) {
      const [visitKey, entry] = firstChanged;
      const held = active.visits.find((visit) => visit.key === visitKey);
      return {
        text: words.changed(changed.size, {
          name: held?.parcels[0]?.recipient_name ?? 'this recipient',
          told: entry.changes.map(visitChangeText),
        }),
        visit: visitKey,
      };
    }
    const [firstIncomplete] = incomplete;
    if (firstIncomplete !== undefined) {
      return { text: words.incomplete, visit: firstIncomplete.key };
    }
    return undefined;
  })();
  // The refusal that was told is the one that still holds the save back, and no other (it goes when what held the save back goes).
  if (triedWith !== undefined && blocker?.text !== triedWith) setTriedWith(undefined);

  /** What the last refusal named, for the parcels of this draft: by the place each had in the list that was sent. */
  const marks = new Map<string, ParcelMark>();
  if (refusal?.draftId === active.id) {
    for (const conflict of refusal.failure.parcels) {
      const id = refusal.ids[conflict.position];
      if (id !== undefined && !marks.has(id)) {
        marks.set(id, { text: creationRuleWords(conflict.rule), runId: conflict.delivery_run_id });
      }
    }
  }

  // The reason a departure from the priority order asks for: said **by the server** where it asks, and hinted from the pool read so far where a parcel of a higher priority of a zone is left behind.
  const chosenIds = new Set(picked.keys());
  const departs = active.visits.some((visit) => {
    const lowest = Math.max(...visit.parcels.map((parcel) => parcel.priority_level));
    return items.some(
      (order) =>
        order.zone.id === visit.zone_id &&
        !chosenIds.has(order.order_id) &&
        order.priority.level < lowest,
    );
  });
  const needsReason = departs || serverAskedReason;
  const reasonError =
    problem?.code === 'REASON_REQUIRED' && active.reason.trim() === ''
      ? problem.message
      : undefined;

  const hasSuggestions = active.visits.some((visit) =>
    visit.parcels.some((parcel) => parcel.suggested_position !== null),
  );

  function choose(keys: readonly string[]): void {
    const wanted = new Set(keys);
    for (const visit of active.visits) {
      if (!wanted.has(visit.key)) drafts.dropVisit(key, visit.key);
    }
    for (const visitKey of keys) {
      if (active.visits.some((visit) => visit.key === visitKey)) continue;
      const row = rows.find((candidate) => candidate.key === visitKey);
      const visit = row === undefined ? undefined : visitOf(row.orders);
      if (visit !== undefined) drafts.pickVisit(key, visit);
    }
    // What the server said of a parcel stays with the parcel until the next save: the choice around it may change.
    command.dismiss();
  }

  /**
   * The officer chooses a visit that changed again, as the pool has it now (B9-05): it takes the place of the held one and **nothing else in the draft moves** (the other visits, their order, the
   * reason). Where the pool has no such visit the way forward is to take it out, and there is nothing to choose.
   */
  function chooseAgain(visitKey: string): void {
    const held = active.visits.find((visit) => visit.key === visitKey);
    const visit = held === undefined ? undefined : visitOf(currentRowsOf(held, items));
    if (visit === undefined) return;
    drafts.replaceVisit(key, visitKey, visit);
    command.dismiss();
  }

  /** A search result is chosen as its visit is: whole. A visit chosen already stays as it was chosen, unless it changed: choosing it again from here is choosing it again as it is now. */
  function chooseOrder(orderId: string): void {
    const order = items.find((candidate) => candidate.order_id === orderId);
    const row =
      order === undefined ? undefined : rows.find((candidate) => candidate.key === order.visit_key);
    const visit = row === undefined ? undefined : visitOf(row.orders);
    if (visit === undefined) return;
    if (changed.has(visit.key)) chooseAgain(visit.key);
    else drafts.pickVisit(key, visit);
  }

  function switchTo(id: string): void {
    drafts.rememberScroll(key, active.id, window.scrollY);
    scrollTo.current = drafts.scrollOf(key, id);
    drafts.switchTo(key, id);
    command.dismiss();
  }

  function submit(event: { preventDefault: () => void }): void {
    event.preventDefault();
    if (mode !== 'build' || locked) return;
    if (day === undefined || hubId === undefined || active.visits.length === 0 || overLimit) {
      setAttempts((count) => count + 1);
      return;
    }
    // The same rule as the button, here where the form is submitted (Enter in a field, a button that was forced): a visit that changed is not saved, a visit that is not whole is not saved and nothing is
    // saved while the pool is being read or its read failed. The officer is told in words and taken to the visit. The server's own check at the save is the last word and is not touched.
    if (blocker !== undefined) {
      setTriedWith(blocker.text);
      if (blocker.visit !== undefined) loadList.current?.focusVisit(blocker.visit);
      return;
    }
    const reason = active.reason.trim();
    if (needsReason && reason === '' && departs) {
      setAttempts((count) => count + 1);
      return;
    }
    // **What is sent is the orders, the day and what the officer reviewed**: the revision the pool gave each parcel when it was chosen (`reviewed`: the facts as chosen, never the latest read's). The server
    // judges eligibility again under its locks and refuses the whole save for a parcel that is no longer as it was (`parcel_changed`), which the block above cannot see for what the pool does not carry (a number
    // corrected on a parcel of its own visit): the officer is told, and chooses the visits again.
    const ids = orderIdsOf(active);
    sent.current = { key, draftId: active.id, ids };
    setRefusal(undefined);
    void command.submit({
      order_ids: [...ids],
      service_date: day,
      reviewed: reviewedParcelsOf(active.visits.flatMap((visit) => visit.parcels)),
      ...(reason === '' ? {} : { priority_reason: reason }),
    });
  }

  const zoneOptions = [...state.zones].toSorted((a, b) => a[1].localeCompare(b[1]));
  const filtering = active.zoneId !== undefined || active.locality !== undefined;
  const poolError =
    pool.isError && items.length === 0
      ? (() => {
          const failure = problemOf(pool.error, { operation: 'listReadyPool' });
          return {
            message:
              failure.reference === undefined
                ? failure.message
                : `${failure.message} Reference: ${failure.reference}`,
            ...(failure.kind === 'unavailable' || failure.kind === 'rate-limited'
              ? { onRetry: () => void pool.refetch() }
              : {}),
          };
        })()
      : undefined;
  const poolStatus: 'ready' | 'loading' | 'error' = pool.isPending
    ? 'loading'
    : poolError !== undefined
      ? 'error'
      : 'ready';

  const summary =
    active.visits.length === 0
      ? 'Nothing chosen yet'
      : `${visitsText(active.visits.length)} and ${parcelsText(parcels)} chosen (proposed, not saved)`;
  const title = mode === 'pool' ? PLANNING_WORDS.pool.title : PLANNING_WORDS.build.title;

  const setup = (
    <div className="planning-setup">
      <div className="planning-fields">
        {switcherHubId === undefined && onlyHubId === undefined ? (
          <Field label="Hub of the run" help="A run is for one hub, and its pool is that hub’s.">
            <Select
              name="hub"
              value={hubId ?? ''}
              disabled={locked}
              onChange={(event) => {
                setPickedHub(event.target.value === '' ? undefined : event.target.value);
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
        ) : (
          <p className="planning-support">{hubName === undefined ? '' : `Hub: ${hubName}`}</p>
        )}
        <Field
          label="Service date"
          help="The day the run is worked. Melarc delivers from Monday to Saturday."
          {...(dateError === undefined
            ? day === undefined
              ? { error: 'Choose a whole day.' }
              : {}
            : { error: dateError })}
        >
          <DatePicker
            value={dayInput}
            isDisabled={locked}
            minValue={todayText()}
            onChange={(next) => {
              setDayInput(next);
              command.dismiss();
            }}
          />
        </Field>
      </div>
      {hubId === undefined || day === undefined ? null : (
        <RunStrip
          drafts={state.drafts}
          activeId={active.id}
          runs={runs}
          locked={locked}
          letGo={letGo}
          onSwitch={switchTo}
          onNew={() => {
            drafts.rememberScroll(key, active.id, window.scrollY);
            scrollTo.current = 0;
            drafts.newDraft(key);
          }}
          onDiscard={(id) => {
            const draft = state.drafts.find((candidate) => candidate.id === id);
            if (draft === undefined || draft.visits.length === 0) drafts.discard(key, id);
            else setDiscarding(id);
          }}
        />
      )}
    </div>
  );

  const alerts = (
    <>
      {/* A refusal told at its field (the day, the reason) is not told twice. */}
      {made === undefined && dateError === undefined && reasonError === undefined ? (
        <CommandOutcomeNotice command={command} />
      ) : null}
      {command.phase === 'unknown' ? (
        <p>
          {command.canRetry ? (
            <Button
              type="button"
              onClick={() => {
                void command.retry();
              }}
            >
              Try again
            </Button>
          ) : null}{' '}
          <Button
            type="button"
            variant="secondary"
            data-recovery
            onClick={() => {
              command.checkRecord();
              void runs.refetch();
            }}
          >
            Read the day’s runs
          </Button>
        </p>
      ) : null}
      {mode === 'build' && !canBuild ? (
        <Alert variant="danger">{cannotText('dispatch.run.create')}</Alert>
      ) : null}
    </>
  );

  const toolbar = (
    <>
      <FreshnessLine
        freshness={{
          state: pool.isFetching ? 'refreshing' : pool.isError ? 'failed' : 'idle',
          ...(pool.dataUpdatedAt > 0
            ? { updatedAt: formatInstant(new Date(pool.dataUpdatedAt).toISOString()) ?? '' }
            : {}),
          onRefresh: () => {
            void pool.refetch();
          },
        }}
      />
      <div className="planning-fields">
        <Field label="Zone">
          <Select
            name="zone"
            value={active.zoneId ?? ''}
            onChange={(event) => {
              drafts.setFilters(key, {
                ...(event.target.value === '' ? {} : { zoneId: event.target.value }),
              });
            }}
          >
            <option value="">All zones</option>
            {zoneOptions.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Place within the zone">
          <Select
            name="locality"
            value={active.locality ?? ''}
            onChange={(event) => {
              drafts.setFilters(key, {
                ...(active.zoneId === undefined ? {} : { zoneId: active.zoneId }),
                ...(event.target.value === '' ? {} : { locality: event.target.value }),
              });
            }}
          >
            <option value="">Every place</option>
            {state.localities.map((locality) => (
              <option key={locality} value={locality}>
                {locality}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <PoolSearch
        hubId={hubId}
        inPool={(orderId) => itemIds.has(orderId)}
        poolDay={day ?? ''}
        fullyRead={fullyRead}
        loadingMore={isFetchingNextPage}
        readMore={readMore}
        onChoose={chooseOrder}
        locked={locked || !canBuild}
      />
    </>
  );

  const emptyState = filtering ? (
    <EmptyStateV2
      variant="filtered-empty"
      title="No parcel matches"
      headingLevel={3}
      action={
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            drafts.setFilters(key, {});
          }}
        >
          Show every zone
        </Button>
      }
    >
      {PLANNING_WORDS.pool.nothingHere}
    </EmptyStateV2>
  ) : (
    <EmptyStateV2 variant="empty" title="The pool is empty" headingLevel={3}>
      {PLANNING_WORDS.pool.nothing}
    </EmptyStateV2>
  );

  const panes =
    hubId === undefined || day === undefined
      ? undefined
      : {
          pool: {
            title: 'The pool',
            description: PLANNING_WORDS.pool.description,
            toolbar,
            children: (
              <>
                <VisitTable
                  tableRef={poolTable}
                  rows={tableRows}
                  chosen={canBuild ? chosenKeys : []}
                  onChoose={choose}
                  status={poolStatus}
                  {...(poolError === undefined ? {} : { error: poolError })}
                  emptyState={emptyState}
                  locked={locked}
                  selectable={canBuild}
                  footer={
                    hasNextPage ? (
                      <Button
                        type="button"
                        variant="secondary"
                        loading={isFetchingNextPage}
                        onClick={() => {
                          // The button is drawn only while there is a next page, so a press that is not ignored (nothing is being read) is a read.
                          moreAsked.current = !isFetchingNextPage;
                          readMore();
                        }}
                      >
                        {isFetchingNextPage ? 'Reading more of the pool…' : 'Show more of the pool'}
                      </Button>
                    ) : undefined
                  }
                />
                <HeldPanel hubId={hubId} enabled />
              </>
            ),
          },
          run: {
            title: mode === 'pool' ? 'Your choice' : 'The run to save',
            summary,
            children: (
              <>
                {triedWith !== undefined ? (
                  <Alert variant="danger" announce>
                    {triedWith}
                  </Alert>
                ) : null}
                {overLimit ? (
                  <Alert variant="danger">
                    {`A run holds at most ${String(MAX_RUN_PARCELS)} parcels. Take a visit out, or save the rest as another run.`}
                  </Alert>
                ) : null}
                <LoadList
                  ref={loadList}
                  draft={active}
                  marks={marks}
                  staleOf={staleOf}
                  changes={changed}
                  onChooseAgain={chooseAgain}
                  progressOf={(visitKey) => {
                    const visit = active.visits.find((candidate) => candidate.key === visitKey);
                    if (visit === undefined) return undefined;
                    // A visit of another zone than the one the pool is narrowed to is not read at all (`readable`), whatever pages are left: the officer is told what to do, and not that it is being read.
                    if (active.zoneId !== undefined && visit.zone_id !== active.zoneId) {
                      return 'Show every zone to read the rest of this visit.';
                    }
                    if (hasNextPage || isFetchingNextPage) {
                      return `Reading the other ${String(visit.size - visit.parcels.length)} of this visit from the pool…`;
                    }
                    return 'Some parcels of this visit are no longer in the pool.';
                  }}
                  locked={locked}
                  onMove={(visitKey, by) => {
                    drafts.moveVisit(key, visitKey, by);
                  }}
                  onDrop={(visitKey) => {
                    drafts.dropVisit(key, visitKey);
                    command.dismiss();
                  }}
                />
                {hasSuggestions ? (
                  <p>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={locked}
                      onClick={() => {
                        drafts.followSuggestions(key);
                      }}
                    >
                      Use the suggested order
                    </Button>
                    <span className="planning-support">
                      {' '}
                      Your own order stays as it is until you ask.
                    </span>
                  </p>
                ) : null}
                {needsReason ? (
                  <Field
                    label="Why is a higher-priority parcel of a zone left out?"
                    help="Priority is a recommendation. Say why this run goes against it."
                    required={departs}
                    {...(reasonError === undefined ? {} : { error: reasonError })}
                  >
                    <Textarea
                      name="priority_reason"
                      rows={3}
                      maxLength={MAX_PRIORITY_REASON}
                      value={active.reason}
                      disabled={locked}
                      onChange={(event) => {
                        drafts.setReason(key, event.target.value);
                      }}
                    />
                  </Field>
                ) : null}
                {mode === 'build' ? (
                  <p className="planning-note">
                    {PLANNING_WORDS.build.saveNote} The rider’s pickups are shown on the saved run
                    once a rider is assigned: nothing reads them before the run is saved.
                  </p>
                ) : null}
                {mode === 'build' ? (
                  <p className="planning-support" role="status">
                    {triedWith === undefined ? (blocker?.text ?? '') : ''}
                  </p>
                ) : null}
              </>
            ),
            actions:
              mode === 'build' ? (
                <>
                  <Button
                    type="submit"
                    loading={command.phase === 'sending'}
                    disabled={
                      locked ||
                      !canBuild ||
                      active.visits.length === 0 ||
                      overLimit ||
                      blocker !== undefined
                    }
                  >
                    Save as a draft run
                  </Button>
                  <ButtonLink
                    to={planningPathOf('/ready-pool', { day, hubId })}
                    variant="secondary"
                  >
                    Back to the ready pool
                  </ButtonLink>
                </>
              ) : canBuild ? (
                active.visits.length === 0 ? (
                  <span className="planning-support">Choose visits to review and save a run.</span>
                ) : (
                  // The day and the hub the pool was read for go with the officer (`planning-address.ts`), so that the builder opens on them and the draft of that day is the first thing in it.
                  <ButtonLink to={planningPathOf('/delivery-runs/new', { day, hubId })}>
                    Review and save this run
                  </ButtonLink>
                )
              ) : (
                <span className="planning-support">{cannotText('dispatch.run.create')}</span>
              ),
          },
        };

  return (
    <>
      <title>{`${title} · Melarc Ops Portal`}</title>
      <Builder
        header={{
          title,
          description:
            mode === 'pool' ? PLANNING_WORDS.pool.description : PLANNING_WORDS.build.description,
        }}
        alerts={alerts}
        setup={setup}
        {...(panes === undefined
          ? {
              note:
                hubId === undefined
                  ? PLANNING_WORDS.pool.noHub
                  : 'Choose a whole day to read its pool.',
            }
          : { panes })}
        busy={locked}
        onSubmit={submit}
        formRef={form}
        outside={
          <AlertDialog
            open={discarding !== undefined}
            title={`Discard ${state.drafts.find((draft) => draft.id === discarding)?.label ?? 'this run'}?`}
            confirmLabel="Discard the choice"
            cancelLabel="Keep it"
            onConfirm={() => {
              if (discarding !== undefined) drafts.discard(key, discarding);
              setLetGo((count) => count + 1);
              setDiscarding(undefined);
            }}
            onCancel={() => {
              setDiscarding(undefined);
            }}
          >
            What was chosen for it is not saved, and is lost.
          </AlertDialog>
        }
      />
    </>
  );
}
