ALTER TABLE "recipient_contact_version" DROP CONSTRAINT "recipient_contact_version_cause_closed";--> statement-breakpoint
ALTER TABLE "recipient_contact_version" ADD CONSTRAINT "recipient_contact_version_cause_closed" CHECK ("recipient_contact_version"."cause" IN ('OPENED', 'BACKFILL', 'RECIPIENT_CORRECTION', 'TERMS_CHANGE', 'PAYER_CORRECTION', 'COMMITMENT_REVISION'));
--> statement-breakpoint
-- SLICE-002, task C5 (the owner's Batch 5 instruction of 16 December 2026; D-02-38, D-02-42, R3 section 3.7, X42, X44, X110): the system's day-end acts on the drafts. Forward of 0216; nothing earlier
-- is edited. The generated part above only widens the closed list of the causes of a version of the call's facts by `COMMITMENT_REVISION` (the promised date moved).
--
--   1. THE REVISION OF A PROMISE. `melarc.append_delivery_commitment` is the one writer of the second and later rows of an order's promise: it supersedes the current row and writes the next, the
--      default date and the custody the promise counts from kept, the cause and the party recorded, and it ends with the reconciliation of the recipient's call (the rule of every writer of a
--      committed date). The guard of the commitment admits such a row only beside the supersession of the one before it, written by this transaction, as the system under the plan's capability.
--      B5 (the routine reschedule on the call, Ops's revision) and B9 reuse it.
--   2. THE DAY'S END. `melarc.expire_delivery_drafts` is the lane's one operation: it answers the `delivery_day_end` capability and nobody else; the capability's role holds the EXECUTE of that
--      function and no privilege on any table. For each undispatched draft whose day has ended (the hub's `delivery_operating_day_end` setting, judged again under the run's locks; a hub whose
--      end is unset or unusable is not judged and is told, and no midnight is invented) it withdraws the approval, hands the reports it holds to Senior Ops, cancels the draft with the system's
--      reason `DAY_END` (released stops; a parcel under an incident keeps its claim), and moves every ordinary parcel to the next eligible service day of its zone by a system revision of its
--      promise (original kept, attributed to Melarc). One event for each run. A run in another transaction's hands is left for the next check; a run that fails is counted and left whole.
--> statement-breakpoint
-- delivery_run_guard, restated from its last definition (0216)
CREATE OR REPLACE FUNCTION melarc.delivery_run_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  cancelling boolean := OLD.state = 'DRAFT' AND NEW.state = 'CANCELLED';
  reopening boolean := OLD.state = 'CANCELLED' AND NEW.state = 'DRAFT';
  dispatching boolean := OLD.state = 'DRAFT' AND NEW.state = 'DISPATCHED';
  recalling boolean := OLD.state = 'DISPATCHED' AND NEW.state = 'DRAFT';
  starting boolean := OLD.state = 'DISPATCHED' AND NEW.state = 'IN_PROGRESS';
  reason_needs_note boolean;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.code IS DISTINCT FROM OLD.code
     OR NEW.responsible_hub_id IS DISTINCT FROM OLD.responsible_hub_id
     OR NEW.service_date IS DISTINCT FROM OLD.service_date
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a delivery run keeps its identity, its hub and its service date' USING ERRCODE = '23514';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state AND NOT (cancelling OR reopening OR dispatching OR recalling OR starting) THEN
    RAISE EXCEPTION 'a delivery run does not change its state yet: each move arrives with the operation that makes it' USING ERRCODE = '23514';
  END IF;
  -- THE RECEIPT (task D2): a draft becomes dispatched by the receipt of its approved load and by nothing else, as the system under the plan's capability,
  -- beside the active receipt this transaction wrote for the run's rider, and nothing of the run changes with it but its dispatch time.
  IF dispatching THEN
    IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
       OR NEW.dispatched_at IS NULL OR NEW.assigned_rider_id IS NULL
       OR (pg_catalog.to_jsonb(NEW) - 'version' - 'state' - 'dispatched_at') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'state' - 'dispatched_at')
       OR NOT EXISTS (SELECT 1 FROM public.delivery_run_receipt AS x
                       WHERE x.delivery_run_id = NEW.id AND x.state = 'ACTIVE' AND x.rider_id = NEW.assigned_rider_id AND x.received_at = pg_catalog.transaction_timestamp()) THEN
      RAISE EXCEPTION 'a delivery run is dispatched by the receipt of its approved load and by nothing else' USING ERRCODE = '23514';
    END IF;
  END IF;
  -- THE RECALL (task D2 part 2; state-machines.md section 9.1, proposed): a dispatched run returns to draft by the completion of the recall of its load and by nothing else,
  -- as the system under the plan's capability, beside the recall this transaction completed, and nothing of the run changes with it but its dispatch time, which is cleared.
  IF recalling THEN
    IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
       OR NEW.dispatched_at IS NOT NULL
       OR (pg_catalog.to_jsonb(NEW) - 'version' - 'state' - 'dispatched_at') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'state' - 'dispatched_at')
       OR NOT EXISTS (SELECT 1 FROM public.delivery_run_recall AS c
                       WHERE c.delivery_run_id = NEW.id AND c.state = 'COMPLETED' AND c.completed_at = pg_catalog.transaction_timestamp()) THEN
      RAISE EXCEPTION 'a dispatched run returns to draft by the recall of its load and by nothing else' USING ERRCODE = '23514';
    END IF;
  END IF;
  -- THE START (task D3; state-machines.md section 9.1): a dispatched run is in progress by the start of its assigned rider and by nothing else, as the system under the plan's
  -- capability, at the moment of this transaction, beside the parcels of the run's active receipt that this transaction sent out, with no recall open and no dispute of the
  -- receipt open, and nothing of the run changes with it but its state and its start time.
  IF starting THEN
    IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
       OR NEW.started_at IS DISTINCT FROM pg_catalog.transaction_timestamp() OR OLD.started_at IS NOT NULL
       OR (pg_catalog.to_jsonb(NEW) - 'version' - 'state' - 'started_at') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'state' - 'started_at')
       OR NOT EXISTS (SELECT 1 FROM public.delivery_run_receipt_parcel AS x JOIN public.delivery_run_receipt AS y ON y.id = x.receipt_id
                       WHERE y.delivery_run_id = NEW.id AND y.state = 'ACTIVE' AND y.rider_id = NEW.assigned_rider_id AND x.departed_at = pg_catalog.transaction_timestamp())
       OR EXISTS (SELECT 1 FROM public.delivery_run_recall AS c WHERE c.delivery_run_id = NEW.id AND c.state = 'OPEN')
       OR EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS d WHERE d.delivery_run_id = NEW.id AND d.state = 'OPEN' AND d.receipt_id IS NOT NULL) THEN
      RAISE EXCEPTION 'a dispatched run starts by the start of its assigned rider and by nothing else' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF cancelling THEN
    IF NEW.assigned_rider_id IS DISTINCT FROM OLD.assigned_rider_id OR NEW.released_for_confirmation_at IS DISTINCT FROM OLD.released_for_confirmation_at THEN
      RAISE EXCEPTION 'a cancellation keeps the run as it was' USING ERRCODE = '23514';
    END IF;
    -- A cancelled run holds no parcel for delivery; it may still hold the claim of a parcel under an incident (a parcel not recovered by a recall, a parcel under a report), which only a
    -- recorded disposition releases.
    IF EXISTS (SELECT 1 FROM public.delivery_stop AS s
                WHERE s.delivery_run_id = NEW.id AND s.released_at IS NULL
                  AND NOT (s.state = 'SKIPPED' AND s.skip_snapshot ->> 'reason_code' IN ('NOT_RECOVERED', 'UNDER_REPORT'))) THEN
      RAISE EXCEPTION 'a cancelled delivery run holds no parcel' USING ERRCODE = '23514';
    END IF;
    -- THE END OF THE DAY (task C5; D-02-38, D-02-42, R3 section 3.7): the system cancels an undispatched draft whose day has ended, as the system under the plan's capability, and the reason is the
    -- day's own end, which the setting proves at this very instant: it is never a word of the catalogue and never a guessed midnight.
    IF melarc.principal_type() IS NOT DISTINCT FROM 'SYSTEM' AND melarc.task_capability() IS NOT DISTINCT FROM 'delivery_plan' AND current_user = 'melarc_owner'
       AND NEW.cancellation_snapshot ->> 'reason_code' = 'DAY_END' AND coalesce((NEW.cancellation_snapshot ->> 'system')::boolean, false) THEN
      IF melarc.day_has_ended(NEW.responsible_hub_id, NEW.service_date) IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'a draft is expired by the system only when the end of its day has been reached' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=day_not_ended';
      END IF;
    ELSE
      SELECT rc.requires_note INTO reason_needs_note FROM public.reason_code AS rc
       WHERE rc.domain = 'DELIVERY_RUN_CANCELLATION' AND rc.active AND rc.code = (NEW.cancellation_snapshot ->> 'reason_code');
      IF NOT FOUND THEN
        RAISE EXCEPTION 'a draft is cancelled for a reason of the catalogue' USING ERRCODE = '23514', DETAIL = 'reason=REASON_NOT_ACTIVE', HINT = 'rule=cancellation_reason';
      END IF;
      IF reason_needs_note AND pg_catalog.btrim(coalesce(NEW.cancellation_snapshot ->> 'note', '')) = '' THEN
        RAISE EXCEPTION 'the reason of the cancellation asks for a note' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED', HINT = 'rule=cancellation_reason';
      END IF;
    END IF;
  END IF;
  IF reopening THEN
    IF NEW.released_for_confirmation_at IS NOT NULL THEN
      RAISE EXCEPTION 'a reopened delivery run is released for its calls again' USING ERRCODE = '23514';
    END IF;
    IF NEW.assigned_rider_id IS NOT NULL AND NEW.assigned_rider_id IS DISTINCT FROM OLD.assigned_rider_id THEN
      RAISE EXCEPTION 'a reopened delivery run keeps its rider or has none' USING ERRCODE = '23514';
    END IF;
    IF NEW.service_date < (pg_catalog.transaction_timestamp() AT TIME ZONE 'Africa/Accra')::date THEN
      RAISE EXCEPTION 'a delivery run of a day that has passed is not reopened' USING ERRCODE = '23514', DETAIL = 'reason=SERVICE_DATE_NOT_PERMITTED', HINT = 'rule=past';
    END IF;
  END IF;
  IF OLD.state IN ('COMPLETED', 'CANCELLED') AND NOT reopening
     AND (pg_catalog.to_jsonb(NEW) - 'version') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version') THEN
    RAISE EXCEPTION 'a completed or cancelled delivery run is frozen' USING ERRCODE = '23514';
  END IF;
  IF OLD.state <> 'DRAFT' AND NOT reopening
     AND (NEW.assigned_rider_id IS DISTINCT FROM OLD.assigned_rider_id OR NEW.assigned_at IS DISTINCT FROM OLD.assigned_at) THEN
    RAISE EXCEPTION 'the rider of a delivery run is set while it is a draft' USING ERRCODE = '23514';
  END IF;
  IF OLD.released_for_confirmation_at IS NOT NULL AND NOT reopening
     AND (NEW.released_for_confirmation_at IS DISTINCT FROM OLD.released_for_confirmation_at
          OR NEW.released_for_confirmation_by IS DISTINCT FROM OLD.released_for_confirmation_by) THEN
    RAISE EXCEPTION 'the release of a delivery run is written once' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_run_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_run_guard() FROM PUBLIC;
--> statement-breakpoint
-- delivery_commitment_guard, restated from its last definition (0115)
CREATE OR REPLACE FUNCTION melarc.delivery_commitment_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  held public."order"%ROWTYPE;
  before_row public.delivery_commitment%ROWTYPE;
  custody timestamp with time zone;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a commitment is never removed' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (pg_catalog.to_jsonb(NEW) - 'superseded_at' - 'default_date' - 'requested_date' - 'committed_date' - 'committed_window_start' - 'committed_window_end')
         IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'superseded_at' - 'default_date' - 'requested_date' - 'committed_date' - 'committed_window_start' - 'committed_window_end')
       OR (OLD.superseded_at IS NOT NULL AND NEW.superseded_at IS DISTINCT FROM OLD.superseded_at) THEN
      RAISE EXCEPTION 'a commitment is kept as it was: only its supersession is written, once' USING ERRCODE = '23514';
    END IF;
    -- The dates of the promise of an order that is NOT confirmed are rewritten by the amendment of that order, and by nothing else (the promise of a confirmed order is kept).
    IF NEW.default_date IS DISTINCT FROM OLD.default_date OR NEW.requested_date IS DISTINCT FROM OLD.requested_date OR NEW.committed_date IS DISTINCT FROM OLD.committed_date
       OR NEW.committed_window_start IS DISTINCT FROM OLD.committed_window_start OR NEW.committed_window_end IS DISTINCT FROM OLD.committed_window_end THEN
      SELECT * INTO held FROM public."order" AS o WHERE o.id = NEW.order_id;
      IF NOT FOUND OR held.locked_at IS NOT NULL OR NOT melarc.order_amended_here(NEW.order_id, NULL) THEN
        RAISE EXCEPTION 'the promise of an order is rewritten only by the amendment of an order that is not confirmed' USING ERRCODE = '23514';
      END IF;
      IF NEW.sequence <> 1 OR NEW.default_date IS DISTINCT FROM held.derived_delivery_date OR NEW.requested_date IS DISTINCT FROM held.requested_delivery_date
         OR NEW.committed_date IS DISTINCT FROM coalesce(held.requested_delivery_date, held.derived_delivery_date) THEN
        RAISE EXCEPTION 'the initial commitment is the order''s own dates: the default, what was asked, and what is promised' USING ERRCODE = '23514';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO held FROM public."order" AS o WHERE o.id = NEW.order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a commitment is of an order' USING ERRCODE = '23514';
  END IF;
  -- THE REVISION OF A PROMISE (SLICE-002, tasks C5 and B5; domain-model.md DeliveryCommitment): a new row after the one before it, which the same transaction superseded, and nothing of the
  -- original is changed: the platform's own function writes it as the system under the plan's capability (the rule of a rescheduling, the system's rollover, an officer's revision), the
  -- default date stays, the custody the promise counts from stays, and the cause and the party that asked are recorded.
  IF NEW.sequence > 1 THEN
    IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner' THEN
      RAISE EXCEPTION 'a promise is revised by the platform''s own function and by nothing else' USING ERRCODE = '23514';
    END IF;
    SELECT x.* INTO before_row FROM public.delivery_commitment AS x WHERE x.order_id = NEW.order_id AND x.sequence = NEW.sequence - 1;
    IF NOT FOUND OR before_row.superseded_at IS DISTINCT FROM pg_catalog.transaction_timestamp()
       OR NEW.superseded_at IS NOT NULL OR NEW.default_date IS DISTINCT FROM before_row.default_date THEN
      RAISE EXCEPTION 'a promise is revised beside the supersession of the one before it, and its default date stays' USING ERRCODE = '23514';
    END IF;
    IF NEW.change_reason_code IS NULL OR NEW.change_reason_code NOT IN ('CUSTOMER_DEFERRED', 'SENDER_SCHEDULED', 'CORRIDOR_SCHEDULE', 'MELARC_DELAY') OR NEW.requested_by_party IS NULL THEN
      RAISE EXCEPTION 'a revision of a promise says why and who asked' USING ERRCODE = '23514', DETAIL = 'reason=COMMITMENT_REASON_REQUIRED';
    END IF;
    NEW.responsible_hub_id := held.responsible_hub_id;
    NEW.sla_start_at := before_row.sla_start_at;
    NEW.created_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.sequence <> 1 OR NEW.superseded_at IS NOT NULL OR NEW.change_reason_code IS NOT NULL OR NEW.approved_by_staff_id IS NOT NULL THEN
    RAISE EXCEPTION 'only the initial commitment of an order is made so far: the revision of a promise is a task of its own' USING ERRCODE = '23514';
  END IF;
  IF NEW.default_date IS DISTINCT FROM held.derived_delivery_date OR NEW.requested_date IS DISTINCT FROM held.requested_delivery_date
     OR NEW.committed_date IS DISTINCT FROM coalesce(held.requested_delivery_date, held.derived_delivery_date) THEN
    RAISE EXCEPTION 'the initial commitment is the order''s own dates: the default, what was asked, and what is promised' USING ERRCODE = '23514';
  END IF;
  custody := melarc.pickup_custody_at(held.pickup_intake_id);
  IF custody IS NULL THEN
    RAISE EXCEPTION 'the moment custody passed cannot be read from the stop''s collection' USING ERRCODE = '23514', DETAIL = 'reason=COMMITMENT_SOURCE_UNRESOLVED';
  END IF;
  NEW.responsible_hub_id := held.responsible_hub_id;
  NEW.sla_start_at := custody;
  NEW.created_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_commitment_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_commitment_guard() FROM PUBLIC;
--> statement-breakpoint
-- reconcile_recipient_confirmation, restated from its last definition (0200)
CREATE OR REPLACE FUNCTION melarc.reconcile_recipient_confirmation(p_order uuid, p_cause text)
RETURNS TABLE (final_version integer, confirmation_reset boolean, order_returned boolean, order_cleared boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  ord record;
  held public.recipient_confirmation%ROWTYPE;
  facts record;
  latest public.recipient_contact_version%ROWTYPE;
  place_moved boolean;
  now_state text;
  reset boolean := false;
  returned boolean := false;
  cleared boolean := false;
  version_after integer;
BEGIN
  IF p_cause IS NULL OR p_cause NOT IN ('BACKFILL', 'RECIPIENT_CORRECTION', 'TERMS_CHANGE', 'PAYER_CORRECTION', 'COMMITMENT_REVISION') THEN
    RAISE EXCEPTION 'a reconciliation names the change that called it' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'confirmation_reset', true);
  -- The order first, then its confirmation: the order in which the writers and the call take them.
  PERFORM 1 FROM public."order" AS o WHERE o.id = p_order FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no order to reconcile' USING ERRCODE = '42501';
  END IF;
  SELECT o.lane, o.fulfilment_state, o.commercial_state INTO ord FROM public."order" AS o WHERE o.id = p_order;
  SELECT c.* INTO held FROM public.recipient_confirmation AS c WHERE c.order_id = p_order FOR UPDATE;
  IF FOUND AND ord.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN
    now_state := held.state;
    SELECT f.* INTO facts FROM melarc.recipient_contact_facts(p_order) AS f;
    SELECT v.* INTO latest FROM public.recipient_contact_version AS v WHERE v.order_id = p_order ORDER BY v.generation DESC LIMIT 1;
    IF latest.id IS NULL OR facts.official_phone IS DISTINCT FROM latest.official_phone OR facts.destination IS DISTINCT FROM latest.destination
       OR facts.committed_date IS DISTINCT FROM latest.committed_date THEN
      place_moved := latest.id IS NULL OR facts.destination IS DISTINCT FROM latest.destination;
      INSERT INTO public.recipient_contact_version (id, order_id, responsible_hub_id, generation, official_phone, destination, committed_date, cause)
      VALUES (pg_catalog.uuidv7(), p_order, held.responsible_hub_id, coalesce(latest.generation, 0) + 1, facts.official_phone, facts.destination, facts.committed_date, p_cause);
      reset := held.state = 'CONFIRMED';
      IF reset THEN
        now_state := 'AWAITING_ATTEMPT';
      END IF;
      IF reset OR (place_moved AND held.refined_location_note IS NOT NULL) THEN
        UPDATE public.recipient_confirmation
           SET state = now_state, refined_location_note = CASE WHEN place_moved THEN NULL ELSE refined_location_note END
         WHERE order_id = p_order;
      END IF;
      IF place_moved THEN
        UPDATE public.delivery_stop SET refined_location_note = NULL WHERE order_id = p_order AND released_at IS NULL AND refined_location_note IS NOT NULL;
      END IF;
    END IF;
    IF ord.fulfilment_state = 'READY_FOR_DISPATCH' AND now_state <> 'CONFIRMED' THEN
      UPDATE public."order" SET fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' WHERE id = p_order;
      returned := true;
    ELSIF ord.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' AND ord.lane = 'DOORSTEP' AND now_state = 'CONFIRMED'
          AND ord.commercial_state IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE') THEN
      UPDATE public."order" SET fulfilment_state = 'READY_FOR_DISPATCH' WHERE id = p_order;
      cleared := true;
    END IF;
  END IF;
  SELECT o.version INTO version_after FROM public."order" AS o WHERE o.id = p_order;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT version_after, reset, returned, cleared;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.reconcile_recipient_confirmation(uuid, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.reconcile_recipient_confirmation(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.reconcile_recipient_confirmation(uuid, text) TO melarc_owner;
--> statement-breakpoint
-- The platform's own function writes the revision of a promise and the supersession of the one before it, as the system under the plan's capability.
CREATE POLICY "delivery_commitment_delivery_plan_revise" ON "delivery_commitment" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_commitment_delivery_plan_supersede" ON "delivery_commitment" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- WHETHER A HUB'S DAY HAS ENDED NOW, or nothing when the hub has set no end (or one that is not a time): the day's end is the hub's setting and never a guess.
CREATE FUNCTION melarc.day_has_ended(p_hub uuid, p_service_date date) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RETURN melarc.operating_day_ended_at(p_hub, p_service_date, pg_catalog.clock_timestamp());
EXCEPTION WHEN check_violation THEN
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.day_has_ended(uuid, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.day_has_ended(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.day_has_ended(uuid, date) TO melarc_owner;
--> statement-breakpoint
-- THE NEXT DAY A DESTINATION IS SERVED AFTER A DAY (D-02-38, the service calendar of the pricing domain, read from the same settings and never copied): the company works Monday to Saturday; a service
-- area is served on the days its `service_area_base_fee` names in force now; a destination in no service area is served on the company's calendar. A premium parcel is recovered the next operating
-- day (`p_operating_only`). Nothing is answered for an area the settings name no days for: the parcel is held for Ops and no day is invented. `pricing/delivery-date.ts` is the same rule, and
-- a test holds the two to each other.
CREATE FUNCTION melarc.next_service_day(p_hub uuid, p_service_area text, p_after date, p_operating_only boolean) RETURNS date
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  codes constant text[] := ARRAY['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
  held jsonb;
  served text[];
  candidate date;
  weekday text;
BEGIN
  IF p_after IS NULL THEN
    RAISE EXCEPTION 'the next service day is asked after a day' USING ERRCODE = '22023';
  END IF;
  IF NOT coalesce(p_operating_only, false) AND p_service_area IS NOT NULL THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
    SELECT h.value -> 'days' INTO held FROM public.hub_setting AS h
     WHERE h.hub_id = p_hub AND h.setting_key = 'service_area_base_fee' AND h.scope_ref = p_service_area AND h.effective_from <= pg_catalog.clock_timestamp()
     ORDER BY h.effective_from DESC, h.version DESC LIMIT 1;
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    IF held IS NULL OR pg_catalog.jsonb_typeof(held) <> 'array' THEN
      RETURN NULL;
    END IF;
    SELECT pg_catalog.array_agg(x.value) INTO served FROM pg_catalog.jsonb_array_elements_text(held) AS x(value);
  END IF;
  FOR ahead IN 1..14 LOOP
    candidate := p_after + ahead;
    weekday := codes[pg_catalog.date_part('isodow', candidate)::integer];
    IF served IS NOT NULL THEN
      IF weekday = ANY (served) THEN
        RETURN candidate;
      END IF;
    ELSIF weekday <> 'SUN' THEN
      RETURN candidate;
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.next_service_day(uuid, text, date, boolean) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.next_service_day(uuid, text, date, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.next_service_day(uuid, text, date, boolean) TO melarc_owner;
--> statement-breakpoint
-- THE REVISION OF A PROMISE (the one writer): the current commitment is superseded and the next one is written, nothing of the original is changed. Answers whether the recipient's call was reset by it.
CREATE FUNCTION melarc.append_delivery_commitment(p_order uuid, p_date date, p_reason text, p_party text, p_approved_by uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  hub uuid;
  held public.delivery_commitment%ROWTYPE;
  reset boolean := false;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.responsible_hub_id INTO hub FROM public."order" AS o WHERE o.id = p_order FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_order';
  END IF;
  SELECT x.* INTO held FROM public.delivery_commitment AS x WHERE x.order_id = p_order AND x.superseded_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the order holds no promise' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=no_commitment';
  END IF;
  IF p_date IS NULL OR pg_catalog.date_part('isodow', p_date) = 7 THEN
    RAISE EXCEPTION 'no delivery is promised for a Sunday or for no day' USING ERRCODE = '23514', DETAIL = 'reason=SERVICE_DATE_NOT_PERMITTED', HINT = 'rule=not_an_operating_day';
  END IF;
  IF p_date < melarc.accra_today() THEN
    RAISE EXCEPTION 'no delivery is promised for a day that has passed' USING ERRCODE = '23514', DETAIL = 'reason=SERVICE_DATE_NOT_PERMITTED', HINT = 'rule=past';
  END IF;
  IF p_date = held.committed_date THEN
    RAISE EXCEPTION 'the order is already promised for that day' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=no_change';
  END IF;
  UPDATE public.delivery_commitment SET superseded_at = pg_catalog.transaction_timestamp() WHERE id = held.id;
  INSERT INTO public.delivery_commitment (id, order_id, responsible_hub_id, sequence, default_date, requested_date, committed_date, committed_window_start, committed_window_end,
                                          change_reason_code, requested_by_party, approved_by_staff_id, sla_start_at)
  VALUES (pg_catalog.uuidv7(), p_order, hub, held.sequence + 1, held.default_date,
          CASE WHEN p_reason IN ('CUSTOMER_DEFERRED', 'SENDER_SCHEDULED') THEN p_date ELSE held.requested_date END,
          p_date, held.committed_window_start, held.committed_window_end, p_reason, p_party, p_approved_by, held.sla_start_at);
  SELECT r.confirmation_reset INTO reset FROM melarc.reconcile_recipient_confirmation(p_order, 'COMMITMENT_REVISION') AS r;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN coalesce(reset, false);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.append_delivery_commitment(uuid, date, text, text, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.append_delivery_commitment(uuid, date, text, text, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.append_delivery_commitment(uuid, date, text, text, uuid) TO melarc_owner;
--> statement-breakpoint
-- The one event of a run the day's end expired: the system's own act, with the parcels it moved to another day in its related identifiers and the counts of the rest.
CREATE POLICY "audit_event_insert_day_end" ON "audit_event" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
      AND event_code = 'dispatch.run.expired' AND object_type = 'DeliveryRun' AND actor_id IS NULL AND outcome = 'SUCCEEDED' AND enhanced = false
      AND note IS NULL AND reason_code IS NULL AND before_after IS NULL AND device_context IS NULL AND actor_bundle IS NULL AND vendor_organization_id IS NULL AND approval_id IS NULL
      AND EXISTS (SELECT 1 FROM "delivery_run" AS r
                   WHERE r.id = "audit_event"."object_id" AND r.responsible_hub_id = "audit_event"."responsible_hub_id" AND r.state = 'CANCELLED'
                     AND r.cancellation_snapshot ->> 'reason_code' = 'DAY_END')
    ELSE false
  END
);
--> statement-breakpoint
-- THE LANE'S ONE OPERATION (melarc.expire_delivery_drafts): see the header. It takes from one to two hundred runs a check (the rest wait for the next), and answers how many it expired, how many parcels
-- it moved to another day and how many it left for a decision that holds them, how many runs failed (each left whole), whether the check was full, and the hubs it could not judge.
CREATE FUNCTION melarc.expire_delivery_drafts(p_limit integer)
RETURNS TABLE (out_expired integer, out_rolled integer, out_kept integer, out_failed integer, out_more boolean, out_unjudged_hubs uuid[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  candidate record;
  run public.delivery_run%ROWTYPE;
  roll record;
  orders uuid[];
  reported uuid[];
  released uuid[];
  run_rolled uuid[];
  run_kept integer;
  run_reset integer;
  had_approval boolean;
  after_day date;
  next_day date;
  instant timestamptz;
  handled integer := 0;
  expired integer := 0;
  rolled integer := 0;
  kept integer := 0;
  failed integer := 0;
  more boolean := false;
  unjudged uuid[];
  correlation text := coalesce(nullif(pg_catalog.current_setting('melarc.correlation_id', true), ''), 'delivery-day-end');
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_day_end' THEN
    RAISE EXCEPTION 'the drafts whose day has ended are expired by the day-end lane, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
    RAISE EXCEPTION 'a check of the day-end lane takes from one to two hundred runs' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT pg_catalog.array_agg(DISTINCT r.responsible_hub_id) INTO unjudged FROM public.delivery_run AS r
   WHERE r.state = 'DRAFT' AND r.service_date <= melarc.accra_today() AND melarc.day_has_ended(r.responsible_hub_id, r.service_date) IS NULL;
  FOR candidate IN
    SELECT r.id FROM public.delivery_run AS r
     WHERE r.state = 'DRAFT' AND r.service_date <= melarc.accra_today() AND melarc.day_has_ended(r.responsible_hub_id, r.service_date) IS TRUE
     ORDER BY r.service_date, r.id LIMIT p_limit + 1
  LOOP
    IF handled >= p_limit THEN
      more := true;
      EXIT;
    END IF;
    handled := handled + 1;
    BEGIN
      -- The run first (a run in another transaction's hands, a request or another lane, is left for the next check), then its orders in identifier order, then its rider's lock.
      PERFORM 1 FROM public.delivery_run AS r WHERE r.id = candidate.id AND r.state = 'DRAFT' FOR UPDATE SKIP LOCKED;
      IF NOT FOUND THEN
        CONTINUE;
      END IF;
      SELECT pg_catalog.array_agg(s.order_id ORDER BY s.order_id) INTO orders FROM public.delivery_stop AS s WHERE s.delivery_run_id = candidate.id AND s.released_at IS NULL;
      PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (coalesce(orders, ARRAY[]::uuid[])) ORDER BY o.id FOR NO KEY UPDATE;
      SELECT r.* INTO run FROM public.delivery_run AS r WHERE r.id = candidate.id;
      IF run.assigned_rider_id IS NOT NULL THEN
        PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('melarc.delivery_approval.rider:' || run.assigned_rider_id::text, 0));
      END IF;
      -- Judged again under the locks: a receipt that won the lock, a day the hub moved, leaves the run alone.
      IF run.state <> 'DRAFT' OR melarc.day_has_ended(run.responsible_hub_id, run.service_date) IS DISTINCT FROM true THEN
        CONTINUE;
      END IF;
      instant := pg_catalog.clock_timestamp();
      had_approval := EXISTS (SELECT 1 FROM public.delivery_run_approval AS a WHERE a.delivery_run_id = run.id AND a.state = 'APPROVED');
      PERFORM melarc.end_load_approvals(ARRAY[run.id], 'DAY_ENDED');
      SELECT pg_catalog.array_agg(DISTINCT q.order_id) INTO reported FROM public.delivery_load_discrepancy AS q WHERE q.delivery_run_id = run.id AND q.state = 'OPEN' AND q.order_id IS NOT NULL;
      reported := coalesce(reported, ARRAY[]::uuid[]);
      -- A parcel a report names keeps its claim (the report stays open and goes to Senior Ops); a parcel held as not recovered already does.
      UPDATE public.delivery_stop
         SET state = 'SKIPPED', skip_snapshot = pg_catalog.jsonb_build_object('reason_code', 'UNDER_REPORT', 'system', true, 'skipped_at', instant)
       WHERE delivery_run_id = run.id AND state = 'PENDING' AND released_at IS NULL AND order_id = ANY (reported);
      UPDATE public.delivery_load_discrepancy SET escalated_at = instant, escalated_by = melarc.reserved_system_actor_id()
       WHERE delivery_run_id = run.id AND state = 'OPEN' AND escalated_at IS NULL;
      WITH off AS (
        UPDATE public.delivery_stop
           SET state = 'SKIPPED', released_at = instant,
               skip_snapshot = pg_catalog.jsonb_build_object('reason_code', 'RUN_CANCELLED', 'system', true, 'skipped_at', instant)
         WHERE delivery_run_id = run.id AND state = 'PENDING' AND released_at IS NULL
        RETURNING order_id)
      SELECT pg_catalog.array_agg(off.order_id ORDER BY off.order_id) INTO released FROM off;
      UPDATE public.delivery_run
         SET state = 'CANCELLED', cancelled_at = instant,
             cancellation_snapshot = pg_catalog.jsonb_build_object('reason_code', 'DAY_END', 'system', true, 'cancelled_at', instant)
       WHERE id = run.id;
      -- The ordinary parcels go to the next day their destination is served (a premium parcel: the next operating day, the premium unchanged), by a revision of the promise that keeps the original;
      -- a parcel held by a dispute, a hold or a vendor's suspension, or whose area is served on no day the settings name, is left for the decision that holds it.
      run_rolled := ARRAY[]::uuid[];
      run_kept := 0;
      run_reset := 0;
      FOR roll IN SELECT x.* FROM melarc.delivery_order_rows(coalesce(released, ARRAY[]::uuid[])) AS x ORDER BY x.order_id LOOP
        IF roll.parcel_held OR roll.dispute_held OR roll.vendor_held THEN
          run_kept := run_kept + 1;
          CONTINUE;
        END IF;
        after_day := greatest(run.service_date, coalesce(roll.held_through, run.service_date));
        next_day := melarc.next_service_day(run.responsible_hub_id, roll.service_area, after_day, coalesce(roll.off_day_premium, false));
        IF next_day IS NULL THEN
          run_kept := run_kept + 1;
          CONTINUE;
        END IF;
        IF melarc.append_delivery_commitment(roll.order_id, next_day, 'MELARC_DELAY', 'SYSTEM', NULL) THEN
          run_reset := run_reset + 1;
        END IF;
        run_rolled := run_rolled || roll.order_id;
      END LOOP;
      INSERT INTO public.audit_event (id, event_code, occurred_at, actor_type, actor_id, surface_context, responsible_hub_id, object_type, object_id,
                                      correlation_id, previous_state, resulting_state, related_ids, detail, outcome, enhanced, serialisation_version)
      VALUES (pg_catalog.uuidv7(), 'dispatch.run.expired', instant, 'SYSTEM', NULL, 'SYSTEM', run.responsible_hub_id, 'DeliveryRun', run.id,
              correlation, 'DRAFT', 'CANCELLED',
              pg_catalog.jsonb_build_object('order_ids', pg_catalog.to_jsonb(run_rolled)),
              pg_catalog.jsonb_build_object('service_date', run.service_date::text, 'stop_count', coalesce(pg_catalog.cardinality(released), 0), 'rolled_count', pg_catalog.cardinality(run_rolled),
                                            'kept_count', run_kept, 'approval_ended', had_approval, 'confirmations_reset', run_reset, 'incident_claims', pg_catalog.cardinality(reported)),
              'SUCCEEDED', false, 1);
      expired := expired + 1;
      rolled := rolled + pg_catalog.cardinality(run_rolled);
      kept := kept + run_kept;
    EXCEPTION WHEN OTHERS THEN
      failed := failed + 1;
    END;
  END LOOP;
  RETURN QUERY SELECT expired, rolled, kept, failed, more, coalesce(unjudged, ARRAY[]::uuid[]);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.expire_delivery_drafts(integer) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.expire_delivery_drafts(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.expire_delivery_drafts(integer) TO melarc_worker_cap_delivery_day_end;
