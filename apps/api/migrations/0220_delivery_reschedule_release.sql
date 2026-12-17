-- SLICE-002, the corrections of Batch 5 (the Product Owner's review of 16 December 2026), forward from 0219.
-- A1: a promise that moves takes its parcel off the draft planned for the old day in the same transaction (the stop kept as history with the system's reason RESCHEDULED), the run is locked
-- before its orders by every writer that can release a stop, and the day-end lane judges each parcel again under its locks: it rolls only a parcel still promised for the run's day and not
-- held for the recipient's word, and records that Melarc owes the delay (the system acts; the party is MELARC). Time slots: no writer takes a window or a strict time any more, and a later
-- promise carries none forward (the columns and the history stay).
--> statement-breakpoint
-- THE RUN OF THE DRAFT THAT HOLDS A PARCEL, LOCKED: asked before the order's lock by a writer that may release the parcel's stop (the order of locks of every change of a run: the run,
-- then its orders). Answers null where the parcel stands on no draft.
CREATE FUNCTION melarc.lock_run_of_order(p_order uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  found_run uuid;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT s.delivery_run_id INTO found_run FROM public.delivery_stop AS s JOIN public.delivery_run AS r ON r.id = s.delivery_run_id
   WHERE s.order_id = p_order AND s.released_at IS NULL AND r.state = 'DRAFT' LIMIT 1;
  IF found_run IS NOT NULL THEN
    PERFORM 1 FROM public.delivery_run AS r WHERE r.id = found_run FOR UPDATE;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN found_run;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.lock_run_of_order(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.lock_run_of_order(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.lock_run_of_order(uuid) TO melarc_owner;
--> statement-breakpoint
-- WHETHER THE CALLER MADE A CALL, asked by the events of a call written after it in the same transaction: a rider whose own call moved the parcel off its draft no longer reads the parcel, and its
-- own event of that call is still its own. It answers true or false and nothing of the call.
CREATE FUNCTION melarc.call_made_by_rider(p_attempt text, p_order uuid, p_hub uuid, p_reschedule_only boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  rider uuid := melarc.current_rider_id();
  answer boolean;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  answer := rider IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.recipient_contact_attempt AS a
     WHERE a.id::text = p_attempt AND a.order_id = p_order AND a.responsible_hub_id = p_hub AND a.checkpoint = 'PRE_DISPATCH'
       AND a.performed_by_actor_type = 'RIDER' AND a.performed_by = rider AND (NOT coalesce(p_reschedule_only, false) OR a.pre_dispatch_outcome = 'reschedule'));
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN answer;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.call_made_by_rider(text, uuid, uuid, boolean) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.call_made_by_rider(text, uuid, uuid, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.call_made_by_rider(text, uuid, uuid, boolean) TO melarc_api_runtime;
--> statement-breakpoint
-- THE RECORD AFTER A CALL, to the caller that made it: the state and the version of the facts in force, and nothing else (no number, no place, no card). Asked where the caller no longer reads the
-- parcel after its own call (its date moved by rule, so it left the draft the rider held).
CREATE FUNCTION melarc.call_record_after(p_attempt uuid) RETURNS TABLE (out_state text, out_contact_version uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  kind text := melarc.principal_type();
  caller uuid := CASE melarc.principal_type() WHEN 'RIDER' THEN melarc.current_rider_id() ELSE melarc.current_principal_id() END;
  found_state text;
  found_order uuid;
  found_version uuid;
BEGIN
  IF kind IS DISTINCT FROM 'STAFF' AND kind IS DISTINCT FROM 'RIDER' THEN
    RAISE EXCEPTION 'the record after a call is its caller''s' USING ERRCODE = '42501';
  END IF;
  -- The record and the caller's attempt are read as the call, the version of the facts as the planning (each the capability its policy names).
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  SELECT c.state, a.order_id INTO found_state, found_order
    FROM public.recipient_contact_attempt AS a JOIN public.recipient_confirmation AS c ON c.order_id = a.order_id
   WHERE a.id = p_attempt AND a.performed_by = caller;
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT v.id INTO found_version FROM public.recipient_contact_version AS v WHERE v.order_id = found_order ORDER BY v.generation DESC LIMIT 1;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF found_order IS NOT NULL THEN
    RETURN QUERY SELECT found_state, found_version;
  END IF;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.call_record_after(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.call_record_after(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.call_record_after(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE RIDER'S EVENTS OF A CALL, restated: the same arms as 0194 and 0219, judged by the definer above instead of a read the rider may no longer have.
DROP POLICY "audit_event_insert_recipient_call" ON "audit_event";
--> statement-breakpoint
CREATE POLICY "audit_event_insert_recipient_call" ON "audit_event" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'RIDER' THEN actor_type = 'RIDER' AND actor_id = melarc.current_principal_id() AND surface_context = 'RIDER_ANDROID'
      AND coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.recipient_confirmation.work'
      AND event_code IN ('dispatch.confirmation.attempted', 'dispatch.confirmation.confirmed')
      AND object_type = 'Order' AND outcome = 'SUCCEEDED' AND enhanced = false
      AND note IS NULL AND before_after IS NULL AND device_context IS NULL AND actor_bundle IS NULL AND vendor_organization_id IS NULL AND approval_id IS NULL
      AND correlation_id = current_setting('melarc.correlation_id', true)
      AND melarc.call_made_by_rider("audit_event"."related_ids" ->> 'recipient_contact_attempt_id', "audit_event"."object_id", "audit_event"."responsible_hub_id", false)
    ELSE false
  END
);
--> statement-breakpoint
DROP POLICY "audit_event_insert_recipient_reschedule" ON "audit_event";
--> statement-breakpoint
CREATE POLICY "audit_event_insert_recipient_reschedule" ON "audit_event" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'RIDER' THEN actor_type = 'RIDER' AND actor_id = melarc.current_principal_id() AND surface_context = 'RIDER_ANDROID'
      AND coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.recipient_confirmation.work'
      AND event_code IN ('dispatch.commitment.revised', 'dispatch.confirmation.reset')
      AND object_type = 'Order' AND outcome = 'SUCCEEDED' AND enhanced = false
      AND note IS NULL AND before_after IS NULL AND device_context IS NULL AND actor_bundle IS NULL AND vendor_organization_id IS NULL AND approval_id IS NULL
      AND correlation_id = current_setting('melarc.correlation_id', true)
      AND melarc.call_made_by_rider("audit_event"."related_ids" ->> 'recipient_contact_attempt_id', "audit_event"."object_id", "audit_event"."responsible_hub_id", true)
    ELSE false
  END
);
--> statement-breakpoint
-- THE ONE WRITER OF A LATER PROMISE, restated from 0217: it takes the parcel off the draft of the old day, and carries no window forward.
CREATE OR REPLACE FUNCTION melarc.append_delivery_commitment(p_order uuid, p_date date, p_reason text, p_party text, p_approved_by uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  hub uuid;
  held public.delivery_commitment%ROWTYPE;
  reset boolean := false;
  stale record;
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
          p_date, NULL, NULL, p_reason, p_party, p_approved_by, held.sla_start_at);
  -- THE STOP OF THE OLD DAY (A1): a parcel that stands on a draft planned for another day is taken off it in this transaction, its history kept with the system's reason; nobody puts it on
  -- another run by itself. The writer that may move a day locked that run before the order (melarc.lock_run_of_order), and the lane releases the stops of its run before it asks for the day.
  SELECT s.id, r.service_date INTO stale FROM public.delivery_stop AS s JOIN public.delivery_run AS r ON r.id = s.delivery_run_id
   WHERE s.order_id = p_order AND s.released_at IS NULL AND s.state = 'PENDING' AND r.state = 'DRAFT';
  IF FOUND AND stale.service_date IS DISTINCT FROM p_date THEN
    UPDATE public.delivery_stop
       SET state = 'SKIPPED', released_at = pg_catalog.clock_timestamp(),
           skip_snapshot = pg_catalog.jsonb_build_object('reason_code', 'RESCHEDULED', 'system', true, 'skipped_at', pg_catalog.clock_timestamp(), 'committed_date', p_date, 'change_reason_code', p_reason)
     WHERE id = stale.id;
  END IF;
  SELECT r.confirmation_reset INTO reset FROM melarc.reconcile_recipient_confirmation(p_order, 'COMMITMENT_REVISION') AS r;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN coalesce(reset, false);
END
$$;
--> statement-breakpoint
-- THE GUARD OF A STOP, restated from 0216 with the release of a moved promise.
CREATE OR REPLACE FUNCTION melarc.delivery_stop_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  skip text := NEW.skip_snapshot ->> 'reason_code';
  reason_needs_note boolean;
  reason_needs_contact boolean;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.delivery_run_id IS DISTINCT FROM OLD.delivery_run_id
     OR NEW.order_id IS DISTINCT FROM OLD.order_id
     OR NEW.responsible_hub_id IS DISTINCT FROM OLD.responsible_hub_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a delivery stop keeps its run, its order and its hub' USING ERRCODE = '23514';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    IF NOT (OLD.state = 'PENDING' AND NEW.state = 'SKIPPED') THEN
      RAISE EXCEPTION 'a delivery stop does not change its state yet: each move arrives with the operation that makes it' USING ERRCODE = '23514';
    END IF;
    IF skip = 'NOT_RECOVERED' THEN
      -- THE RECALL (task D2 part 2; state-machines.md section 12.1, proposed): a parcel the hub did not verify back, held by a Senior Ops as not recovered, is skipped with its
      -- claim KEPT, beside the receipt parcel this transaction marked and its live hold, as the system under the plan's capability; nothing releases it but the hold's disposition.
      IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
         OR OLD.released_at IS NOT NULL OR NEW.released_at IS NOT NULL
         OR NOT EXISTS (SELECT 1 FROM public.delivery_run_receipt_parcel AS x WHERE x.stop_id = NEW.id AND x.not_recovered_at = pg_catalog.transaction_timestamp())
         OR NOT EXISTS (SELECT 1 FROM public.parcel_hold AS h WHERE h.order_id = NEW.order_id AND h.released_at IS NULL) THEN
        RAISE EXCEPTION 'a parcel not recovered keeps its claim and its hold: it is skipped by the completion of a recall and by nothing else' USING ERRCODE = '23514';
      END IF;
    ELSIF skip = 'UNDER_REPORT' THEN
      -- THE CANCELLATION OF A DRAFT (task A2 of the repairs; R3 section 3.7 decision 6): a parcel a report names stays claimed when its draft is cancelled, as the system under the plan's
      -- capability, beside the open report that names it; only the report's resolution releases it.
      IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
         OR OLD.released_at IS NOT NULL OR NEW.released_at IS NOT NULL
         OR NOT EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS d
                         WHERE d.delivery_run_id = NEW.delivery_run_id AND d.state = 'OPEN' AND d.order_id = NEW.order_id) THEN
        RAISE EXCEPTION 'a parcel under a report keeps its claim when its draft is cancelled, and by nothing else' USING ERRCODE = '23514';
      END IF;
    ELSIF skip = 'LOAD_DISCREPANCY' THEN
      -- THE RESOLUTION OF A REPORT (task D2 part 2): a missing or damaged parcel is taken off the load, claim released, beside the resolution this transaction wrote and the hold it names.
      IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
         OR OLD.released_at IS NOT NULL OR NEW.released_at IS NULL
         OR NOT EXISTS (SELECT 1 FROM public.delivery_run AS r WHERE r.id = NEW.delivery_run_id AND r.state = 'DRAFT')
         OR NOT EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS d
                         WHERE d.id::text = (NEW.skip_snapshot ->> 'discrepancy_id') AND d.delivery_run_id = NEW.delivery_run_id AND d.order_id = NEW.order_id
                           AND d.state = 'RESOLVED' AND d.resolution IN ('REMOVED_AND_HELD', 'ISOLATED_FOR_SENIOR') AND d.resolved_at = pg_catalog.transaction_timestamp()
                           AND d.parcel_hold_id IS NOT NULL) THEN
        RAISE EXCEPTION 'a parcel is taken off the load by the resolution of its report and by nothing else' USING ERRCODE = '23514';
      END IF;
    ELSIF skip = 'RESCHEDULED' THEN
      -- A PROMISE THAT MOVED (A1): the parcel is taken off the draft of the old day beside the supersession this transaction wrote, as the system under the plan's capability.
      IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
         OR OLD.released_at IS NOT NULL OR NEW.released_at IS NULL
         OR NOT EXISTS (SELECT 1 FROM public.delivery_commitment AS x WHERE x.order_id = NEW.order_id AND x.superseded_at = pg_catalog.transaction_timestamp())
         OR NOT EXISTS (SELECT 1 FROM public.delivery_run AS r JOIN public.delivery_commitment AS c ON c.order_id = NEW.order_id AND c.superseded_at IS NULL
                         WHERE r.id = NEW.delivery_run_id AND r.state = 'DRAFT' AND c.committed_date IS DISTINCT FROM r.service_date) THEN
        RAISE EXCEPTION 'a parcel is taken off the draft of an old day by the change of its promise and by nothing else' USING ERRCODE = '23514';
      END IF;
    ELSE
    IF OLD.released_at IS NOT NULL OR NEW.released_at IS NULL THEN
      RAISE EXCEPTION 'a delivery stop taken off releases its claim in the same change' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.delivery_run AS r WHERE r.id = NEW.delivery_run_id AND r.state = 'DRAFT') THEN
      RAISE EXCEPTION 'a delivery stop is taken off a draft run' USING ERRCODE = '23514';
    END IF;
    IF skip = 'STOP_REMOVED' AND NEW.skip_snapshot ->> 'moved_to_run_id' IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.delivery_run AS r
                      WHERE r.id = (NEW.skip_snapshot ->> 'moved_to_run_id')::uuid AND r.id <> NEW.delivery_run_id
                        AND r.responsible_hub_id = NEW.responsible_hub_id AND r.state = 'DRAFT') THEN
        RAISE EXCEPTION 'a parcel moves to another draft of its hub' USING ERRCODE = '23514';
      END IF;
    ELSIF skip = 'STOP_REMOVED' THEN
      SELECT rc.requires_note, rc.requires_contact_attempt INTO reason_needs_note, reason_needs_contact FROM public.reason_code AS rc
       WHERE rc.domain = 'DELIVERY_STOP_REMOVAL' AND rc.active AND rc.code = (NEW.skip_snapshot -> 'removal' ->> 'reason_code');
      IF NOT FOUND THEN
        RAISE EXCEPTION 'a parcel is taken off for a reason of the catalogue' USING ERRCODE = '23514', DETAIL = 'reason=REASON_NOT_ACTIVE', HINT = 'rule=removal_reason';
      END IF;
      IF reason_needs_note AND pg_catalog.btrim(coalesce(NEW.skip_snapshot ->> 'note', '')) = '' THEN
        RAISE EXCEPTION 'the reason of the removal asks for a note' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED', HINT = 'rule=removal_reason';
      END IF;
      -- Only a reason that rests on a failed contact gives the parcel its callback (task B6).
      IF coalesce((NEW.skip_snapshot ->> 'failed_contact')::boolean, false) AND NOT reason_needs_contact THEN
        RAISE EXCEPTION 'a parcel is taken off for failed contact by a reason that rests on it' USING ERRCODE = '23514';
      END IF;
    ELSIF skip IS DISTINCT FROM 'RUN_CANCELLED' THEN
      RAISE EXCEPTION 'a delivery stop is skipped for a removal, a move or its run''s cancellation' USING ERRCODE = '23514';
    END IF;
    END IF;
  ELSIF NEW.skip_snapshot IS DISTINCT FROM OLD.skip_snapshot THEN
    RAISE EXCEPTION 'the reason a delivery stop was skipped is written once' USING ERRCODE = '23514';
  END IF;
  IF OLD.released_at IS NOT NULL AND NEW.released_at IS DISTINCT FROM OLD.released_at THEN
    RAISE EXCEPTION 'the release of the claim of a delivery stop is never changed or cleared' USING ERRCODE = '23514';
  END IF;
  IF NEW.refined_location_note IS DISTINCT FROM OLD.refined_location_note
     AND NOT EXISTS (SELECT 1 FROM public.recipient_confirmation AS c
                      WHERE c.order_id = NEW.order_id AND c.refined_location_note IS NOT DISTINCT FROM NEW.refined_location_note) THEN
    RAISE EXCEPTION 'a delivery stop carries the landmark its order''s call captured' USING ERRCODE = '23514';
  END IF;
  IF NEW.sequence IS DISTINCT FROM OLD.sequence
     AND NOT EXISTS (SELECT 1 FROM public.delivery_run AS r
                      WHERE r.id = NEW.delivery_run_id
                        AND (r.state = 'DRAFT'
                             OR (r.state = 'DISPATCHED' AND coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') = 'dispatch.run.execute'))) THEN
    RAISE EXCEPTION 'the sequence of a delivery run is set while it is a draft' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- THE DAY-END LANE, restated from 0217: each parcel judged again under its locks; a delay is Melarc's, the system the actor.
CREATE OR REPLACE FUNCTION melarc.expire_delivery_drafts(p_limit integer)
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
  run_preserved integer;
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
      run_preserved := 0;
      FOR roll IN SELECT x.* FROM melarc.delivery_order_rows(coalesce(released, ARRAY[]::uuid[])) AS x ORDER BY x.order_id LOOP
        IF roll.parcel_held OR roll.dispute_held OR roll.vendor_held THEN
          run_kept := run_kept + 1;
          CONTINUE;
        END IF;
        -- A1: judged again here, under the locks. A day already agreed for later (or a stop of a day the parcel is no longer promised for) is left as it is; a parcel held for the recipient's
        -- word (no answer, a correction not agreed, a refusal, an escalation) is held, not moved: the holding area decides it.
        IF roll.committed_date IS DISTINCT FROM run.service_date THEN
          run_preserved := run_preserved + 1;
          CONTINUE;
        END IF;
        IF roll.confirmation_state IN ('ATTEMPTED_NO_ANSWER', 'DETAILS_CORRECTION_REQUIRED', 'REFUSED', 'ESCALATED') THEN
          run_kept := run_kept + 1;
          CONTINUE;
        END IF;
        -- The next day served after the run's day, and never one that has passed or ended (a lane that catches up after several days lands on a day still to come).
        after_day := greatest(run.service_date, coalesce(roll.held_through, run.service_date), melarc.accra_today() - 1);
        next_day := melarc.next_service_day(run.responsible_hub_id, roll.service_area, after_day, coalesce(roll.off_day_premium, false));
        WHILE next_day IS NOT NULL AND melarc.day_has_ended(run.responsible_hub_id, next_day) IS TRUE LOOP
          next_day := melarc.next_service_day(run.responsible_hub_id, roll.service_area, next_day, coalesce(roll.off_day_premium, false));
        END LOOP;
        IF next_day IS NULL THEN
          run_kept := run_kept + 1;
          CONTINUE;
        END IF;
        IF melarc.append_delivery_commitment(roll.order_id, next_day, 'MELARC_DELAY', 'MELARC', NULL) THEN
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
                                            'kept_count', run_kept, 'preserved_count', run_preserved, 'approval_ended', had_approval, 'confirmations_reset', run_reset, 'incident_claims', pg_catalog.cardinality(reported)),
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
-- AN OFFICER'S REVISION, restated from 0219: the run of the parcel's draft is locked before the order.
CREATE OR REPLACE FUNCTION melarc.revise_delivery_commitment(p_order uuid, p_date date, p_reason text, p_party text, p_expected uuid)
RETURNS TABLE (out_commitment uuid, out_previous date, out_sequence integer, out_reset boolean, out_hub uuid, out_original date, out_returned boolean, out_cleared boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  hub uuid;
  held public.delivery_commitment%ROWTYPE;
  original date;
  verdict text;
  reset boolean;
  fresh uuid;
  state_before text;
  state_after text;
  owner_party text;
  run_of_stop uuid;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' THEN
    RAISE EXCEPTION 'a promise is revised by an officer' USING ERRCODE = '42501';
  END IF;
  IF coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'delivery.commitment.revise' THEN
    RAISE EXCEPTION 'a promise is revised under its own key' USING ERRCODE = '42501';
  END IF;
  owner_party := CASE p_reason WHEN 'CUSTOMER_DEFERRED' THEN 'RECIPIENT' WHEN 'SENDER_SCHEDULED' THEN 'SENDER' ELSE 'MELARC' END;
  IF p_reason IS NULL OR p_reason NOT IN ('CUSTOMER_DEFERRED', 'SENDER_SCHEDULED', 'CORRIDOR_SCHEDULE', 'MELARC_DELAY')
     OR p_party IS NULL OR p_party NOT IN ('SENDER', 'RECIPIENT', 'MELARC')
     OR p_party <> owner_party THEN
    RAISE EXCEPTION 'a promise is revised for a reason of the list, asked by the party that reason belongs to' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=reason_party';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.responsible_hub_id INTO hub FROM public."order" AS o WHERE o.id = p_order AND o.lane = 'DOORSTEP';
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF hub IS NULL OR NOT (melarc.hub_scope_mode() = 'ALL' OR hub = ANY (melarc.authorized_hub_ids())) THEN
    RAISE EXCEPTION 'no such order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_order';
  END IF;
  -- The run of the draft that holds the parcel first (every change of a run locks the run before its orders), then the order, then its promise: the version the officer read is judged under all.
  run_of_stop := melarc.lock_run_of_order(p_order);
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  PERFORM 1 FROM public."order" AS o WHERE o.id = p_order FOR NO KEY UPDATE;
  IF EXISTS (SELECT 1 FROM public.delivery_stop AS s JOIN public.delivery_run AS r ON r.id = s.delivery_run_id
              WHERE s.order_id = p_order AND s.released_at IS NULL AND r.state = 'DRAFT' AND r.id IS DISTINCT FROM run_of_stop) THEN
    RAISE EXCEPTION 'the parcel was moved while it was read: read it again' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=stop_moved';
  END IF;
  SELECT x.* INTO held FROM public.delivery_commitment AS x WHERE x.order_id = p_order AND x.superseded_at IS NULL FOR UPDATE;
  SELECT x.committed_date INTO original FROM public.delivery_commitment AS x WHERE x.order_id = p_order AND x.sequence = 1;
  SELECT o.fulfilment_state INTO state_before FROM public."order" AS o WHERE o.id = p_order;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF held.id IS NULL THEN
    RAISE EXCEPTION 'the order holds no promise' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=no_commitment';
  END IF;
  IF p_expected IS NULL OR held.id <> p_expected THEN
    RAISE EXCEPTION 'the promise has changed: read it again' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=etag_mismatch';
  END IF;
  verdict := melarc.reschedule_judgement(p_order, p_date);
  IF verdict IN ('not_an_operating_day', 'past') THEN
    RAISE EXCEPTION 'no delivery is promised for that day' USING ERRCODE = '23514', DETAIL = 'reason=SERVICE_DATE_NOT_PERMITTED', HINT = 'rule=' || verdict;
  ELSIF verdict = 'no_order' THEN
    RAISE EXCEPTION 'no such order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_order';
  ELSIF verdict IS NOT NULL THEN
    RAISE EXCEPTION 'the promise cannot be revised to that day' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=' || verdict;
  END IF;
  reset := melarc.append_delivery_commitment(p_order, p_date, p_reason, p_party, melarc.current_principal_id());
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT x.id INTO fresh FROM public.delivery_commitment AS x WHERE x.order_id = p_order AND x.superseded_at IS NULL;
  SELECT o.fulfilment_state INTO state_after FROM public."order" AS o WHERE o.id = p_order;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT fresh, held.committed_date, held.sequence + 1, coalesce(reset, false), hub, original,
                      state_before = 'READY_FOR_DISPATCH' AND state_after = 'AWAITING_RECIPIENT_CONFIRMATION',
                      state_before = 'AWAITING_RECIPIENT_CONFIRMATION' AND state_after = 'READY_FOR_DISPATCH';
END
$$;
--> statement-breakpoint
-- THE CALL, restated from 0219: no time slot is taken, and a reschedule locks the parcel's draft run before the order.
CREATE OR REPLACE FUNCTION melarc.record_recipient_call(
  p_order uuid,
  p_outcome text,
  p_reason_code text,
  p_note text,
  p_refined_location_note text,
  p_requested_location jsonb,
  p_contact_version uuid,
  p_requested_date date,
  p_window_start time,
  p_window_end time,
  p_window_strict boolean,
  p_conversation uuid
)
RETURNS TABLE (
  attempt_id uuid,
  previous_state text,
  confirmation_state text,
  order_state text,
  request_id uuid,
  number_dialled text,
  actor_type text,
  reason_label text,
  reason_attribution text,
  hub_id uuid,
  superseded boolean,
  delivery_run uuid,
  takeover boolean,
  restored_stop_id uuid,
  restoration text,
  order_returned boolean,
  rescheduled_to date
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  caller text := melarc.principal_type();
  actor text;
  rescheduled date;
  actor_id uuid;
  held public.recipient_confirmation%ROWTYPE;
  stop_id uuid;
  run_state text;
  reason public.reason_code%ROWTYPE;
  facts record;
  next_state text;
  landmark text := nullif(pg_catalog.btrim(coalesce(p_refined_location_note, '')), '');
  note_text text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  request uuid;
  attempt uuid := pg_catalog.gen_random_uuid();
  fulfilment text;
  made_about public.recipient_contact_version%ROWTYPE;
  stale boolean := false;
  today date := (pg_catalog.transaction_timestamp() AT TIME ZONE 'Africa/Accra')::date;
  run_id uuid;
  restore_run uuid;
  taken boolean := false;
  first_call record;
  visit uuid[];
  target record;
  outcome_of_restoration text;
  restored uuid;
  returned boolean := false;
  holding integer;
  run_open boolean;
  run_day date;
  run_hub uuid;
BEGIN
  -- Who may call: staff, or a rider, under the key of the call.
  IF coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.recipient_confirmation.work'
     OR caller IS NULL OR caller NOT IN ('STAFF', 'RIDER') THEN
    RAISE EXCEPTION 'a recipient call is recorded by staff or by the rider who holds it, under the key of the call' USING ERRCODE = '42501';
  END IF;
  IF caller = 'STAFF' THEN
    actor := 'OPS';
    actor_id := melarc.current_principal_id();
  ELSE
    actor := 'RIDER';
    actor_id := melarc.current_rider_id();
  END IF;
  IF actor_id IS NULL OR p_order IS NULL THEN
    RAISE EXCEPTION 'a recipient call is recorded by a known caller, for one order' USING ERRCODE = '42501';
  END IF;

  -- What was said, before anything is read: one of the four outcomes; a reason exactly where the call failed; a place exactly where it was given.
  IF p_outcome IS NULL OR p_outcome NOT IN ('confirmed', 'reschedule', 'address_correction', 'unreachable') THEN
    RAISE EXCEPTION 'a call ends in one of its four outcomes' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=outcome';
  END IF;
  IF p_outcome = 'unreachable' AND nullif(pg_catalog.btrim(coalesce(p_reason_code, '')), '') IS NULL THEN
    RAISE EXCEPTION 'a call that did not reach the recipient says why' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED', HINT = 'rule=reason_required';
  END IF;
  IF p_outcome <> 'unreachable' AND p_reason_code IS NOT NULL THEN
    RAISE EXCEPTION 'a call that reached the recipient carries no reason' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=reason_not_carried';
  END IF;
  IF p_outcome = 'address_correction' AND (p_requested_location IS NULL OR pg_catalog.jsonb_typeof(p_requested_location) IS DISTINCT FROM 'object'
     OR nullif(pg_catalog.btrim(coalesce(p_requested_location ->> 'address', '')), '') IS NULL) THEN
    RAISE EXCEPTION 'an address correction gives the place the recipient asked for' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=corrected_address_required';
  END IF;
  IF p_outcome <> 'address_correction' AND p_requested_location IS NOT NULL THEN
    RAISE EXCEPTION 'only an address correction gives a place' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=corrected_address_not_carried';
  END IF;
  -- A requested day and window belong to a reschedule; a window is whole and in order, and its strictness is said; no day that has passed.
  -- NO TIME SLOTS (the Product Owner, 16 December 2026): Melarc delivers on its route. A call names a day and nothing of the hour; a caller that sends one is told, never left to think it was taken.
  IF p_window_start IS NOT NULL OR p_window_end IS NOT NULL OR p_window_strict IS NOT NULL THEN
    RAISE EXCEPTION 'no time of day is offered or taken' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=time_slot_not_offered';
  END IF;
  IF p_outcome <> 'reschedule' AND p_requested_date IS NOT NULL THEN
    RAISE EXCEPTION 'only a reschedule asks for a day or a window' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=requested_not_carried';
  END IF;
  IF (p_window_start IS NULL) <> (p_window_end IS NULL) OR (p_window_start IS NULL) <> (p_window_strict IS NULL) OR p_window_start >= p_window_end THEN
    RAISE EXCEPTION 'a window has its start, its end after it, and whether it is strict' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=window';
  END IF;
  IF p_requested_date < today THEN
    RAISE EXCEPTION 'a day asked for has not passed' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=requested_date_past';
  END IF;
  IF p_contact_version IS NULL THEN
    RAISE EXCEPTION 'a call names the version of the facts it was made about' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=contact_version_required';
  END IF;

  -- As the caller: whether it has this call at all (the confirmation's policies hold the key, the hub and, for a rider, the call), asked before
  -- anything is locked.
  IF NOT EXISTS (SELECT 1 FROM public.recipient_confirmation AS c WHERE c.order_id = p_order) THEN
    RAISE EXCEPTION 'the caller has no call to make for this order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_call';
  END IF;
  -- THE CALLBACK (task B6): a rider whose parcel was taken off its draft for failed contact may restore it, so the run is locked first, as every
  -- change of a run takes it, before the order.
  IF caller = 'RIDER' THEN
    restore_run := melarc.callback_run(p_order, actor_id);
  END IF;
  -- As the system: the order locked first, as every writer of its facts takes it (task B4), and then read, in a statement of its own, so that a
  -- change committed while the call waited is the one it sees.
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  IF restore_run IS NOT NULL THEN
    PERFORM 1 FROM public.delivery_run AS r WHERE r.id = restore_run FOR UPDATE;
  END IF;
  -- A reschedule by rule may take the parcel off its draft: that run is locked before the order, as every change of a run is.
  IF p_outcome = 'reschedule' AND p_requested_date IS NOT NULL THEN
    PERFORM melarc.lock_run_of_order(p_order);
  END IF;
  PERFORM 1 FROM public."order" AS o WHERE o.id = p_order FOR UPDATE;
  SELECT o.lane, o.fulfilment_state, o.commercial_state, melarc.order_terms_in_force(o.id) -> 'location' AS place
    INTO facts
    FROM public."order" AS o WHERE o.id = p_order;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  -- As the caller: the order's confirmation, locked.
  SELECT c.* INTO held FROM public.recipient_confirmation AS c WHERE c.order_id = p_order FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the caller has no call to make for this order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_call';
  END IF;
  -- What was true before the locks is judged again now that the run and the order are held (the audit's H6, M2). That the rider still holds the call
  -- at all is the locked read of the confirmation above (its policy asks `rider_holds_call`, the callback included). A callback whose run has changed
  -- while it waited (the parcel was taken off another draft of the rider's since) is told to read again: the run it locked is not the one it may
  -- restore into, and the run of the new removal cannot be locked now that the order is.
  IF caller = 'RIDER' AND restore_run IS NOT NULL AND NOT melarc.order_on_a_stop(p_order)
     AND melarc.callback_run(p_order, actor_id) IS DISTINCT FROM restore_run THEN
    RAISE EXCEPTION 'the callback changed while it waited for its run' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=callback_changed';
  END IF;
  today := (pg_catalog.clock_timestamp() AT TIME ZONE 'Africa/Accra')::date;
  -- The order's stop, if it is on a run: the checkpoint closes when the run leaves, and a rider calls only from a draft.
  SELECT s.id, r.state, r.id, r.service_date, r.responsible_hub_id INTO stop_id, run_state, run_id, run_day, run_hub
    FROM public.delivery_stop AS s
    JOIN public.delivery_run AS r ON r.id = s.delivery_run_id AND r.responsible_hub_id = s.responsible_hub_id
   WHERE s.order_id = p_order AND s.released_at IS NULL AND s.state <> 'SKIPPED';
  IF FOUND AND run_state <> 'DRAFT' THEN
    RAISE EXCEPTION 'the call before dispatch closed when the run left: the next call is the next stop''s' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=checkpoint_closed';
  END IF;
  IF caller = 'RIDER' AND run_state = 'DRAFT' AND NOT melarc.service_day_open(run_hub, run_day) THEN
    RAISE EXCEPTION 'a rider calls on a draft only while its day has not ended' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=day_not_open';
  END IF;
  IF caller = 'RIDER' AND run_state IS DISTINCT FROM 'DRAFT' AND restore_run IS NULL THEN
    RAISE EXCEPTION 'a rider calls from the calls of a draft assigned to it' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_call';
  END IF;
  -- THE VERSION the call was made about, one of this order's and no other's; the order is locked, so no newer one appears while this is judged. A
  -- call about former facts is recorded as what happened and moves nothing, whatever the record now awaits.
  SELECT v.* INTO made_about FROM public.recipient_contact_version AS v WHERE v.id = p_contact_version AND v.order_id = p_order;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the facts the call names are not facts of this order' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=contact_version_unknown';
  END IF;
  stale := EXISTS (SELECT 1 FROM public.recipient_contact_version AS w WHERE w.order_id = p_order AND w.generation > made_about.generation);
  -- A confirmed record takes another call on its delivery day alone, until the rider has confirmed it that day (task B6; D-02-34): the delivery-day
  -- call is the rider's even after an officer's confirmation, and what an officer learns that day is recorded too.
  IF NOT stale AND held.state = 'CONFIRMED' AND (made_about.committed_date IS DISTINCT FROM today OR EXISTS (
       SELECT 1 FROM public.recipient_contact_attempt AS a
        WHERE a.order_id = p_order AND a.contact_version_id = made_about.id AND NOT a.superseded AND a.performed_by_actor_type = 'RIDER'
          AND a.pre_dispatch_outcome = 'confirmed' AND (a.performed_at AT TIME ZONE 'Africa/Accra')::date = today))
     -- After the rider confirmed that day only what puts the delivery in doubt is recorded (the audit's H2); every other call stays closed.
     AND NOT (made_about.committed_date IS NOT DISTINCT FROM today AND p_outcome = 'unreachable'
              AND p_reason_code IN ('FEE_DISPUTED', 'ORDER_DENIED', 'RECIPIENT_DECLINED')) THEN
    RAISE EXCEPTION 'the recipient has confirmed: a confirmed call is not made again' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_confirmed';
  END IF;
  IF NOT stale AND held.state NOT IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER', 'CONFIRMED') THEN
    RAISE EXCEPTION 'the call awaits a decision of Ops' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=awaits_ops';
  END IF;

  -- The reason, as the caller reads the catalogue: an active RECIPIENT_CONTACT reason of this checkpoint, with the note it requires.
  IF p_outcome = 'unreachable' THEN
    SELECT c.* INTO reason FROM public.reason_code AS c WHERE c.code = p_reason_code AND c.domain = 'RECIPIENT_CONTACT' AND c.active;
    IF NOT FOUND OR NOT ('PRE_DISPATCH' = ANY (reason.valid_checkpoints)) THEN
      RAISE EXCEPTION 'the reason is not one of a call before dispatch' USING ERRCODE = '23514', DETAIL = 'reason=REASON_NOT_VALID_FOR_CHECKPOINT', HINT = 'rule=reason_checkpoint';
    END IF;
    IF reason.requires_note AND note_text IS NULL THEN
      RAISE EXCEPTION 'this reason needs a note in words' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED', HINT = 'rule=note_required';
    END IF;
  END IF;
  -- ONE CONVERSATION, SEVERAL PARCELS (task B6): the same caller, and each parcel of the visit of the first; each recorded on its own.
  IF p_conversation IS NOT NULL THEN
    SELECT a.order_id, a.performed_by, a.performed_by_actor_type INTO first_call FROM public.recipient_contact_attempt AS a
     WHERE a.conversation_id = p_conversation ORDER BY a.performed_at, a.id LIMIT 1;
    IF FOUND AND (first_call.performed_by <> actor_id OR first_call.performed_by_actor_type <> actor) THEN
      RAISE EXCEPTION 'a conversation is one caller''s' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_one_visit';
    END IF;
    IF FOUND AND first_call.order_id <> p_order THEN
      PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
      PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
      visit := melarc.visit_of(first_call.order_id);
      PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
      PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
      IF NOT p_order = ANY (visit) THEN
        RAISE EXCEPTION 'a conversation covers the parcels of one visit' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_one_visit';
      END IF;
    END IF;
  END IF;
  next_state := CASE p_outcome
                  WHEN 'confirmed' THEN 'CONFIRMED'
                  WHEN 'reschedule' THEN 'DETAILS_CORRECTION_REQUIRED'
                  WHEN 'address_correction' THEN 'DETAILS_CORRECTION_REQUIRED'
                  ELSE CASE WHEN reason.code = 'RECIPIENT_DECLINED' THEN 'REFUSED' ELSE 'ATTEMPTED_NO_ANSWER' END
                END;
  -- A call Melarc could not make counts against no one: a confirmed record stays confirmed (R1 §1.2).
  IF held.state = 'CONFIRMED' AND p_outcome = 'unreachable' AND reason.attribution = 'MELARC' THEN
    next_state := 'CONFIRMED';
  END IF;

  IF facts.lane IS DISTINCT FROM 'DOORSTEP' OR facts.commercial_state IS NOT DISTINCT FROM 'REVERSED'
     OR facts.fulfilment_state IS NULL
     OR NOT (facts.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' OR ((stale OR held.state = 'CONFIRMED') AND facts.fulfilment_state = 'READY_FOR_DISPATCH')) THEN
    RAISE EXCEPTION 'the order no longer awaits its recipient''s call' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_not_awaiting';
  END IF;

  -- A SUPERSEDED CALL (task B4): kept with the number that was rung and the version it was about; it corrects, confirms, captures and clears
  -- nothing, and the service answers it as the conflict it is once it is committed.
  IF stale THEN
    INSERT INTO public.recipient_contact_attempt (id, order_id, responsible_hub_id, checkpoint, delivery_stop_id, performed_by_actor_type, performed_by,
                                                  outcome, pre_dispatch_outcome, reason_snapshot, contact_number_used, note, contact_version_id, superseded,
                                                  delivery_run_id, conversation_id, requested_date, requested_window_start, requested_window_end, window_strict)
    VALUES (attempt, p_order, held.responsible_hub_id, 'PRE_DISPATCH', NULL, actor, actor_id,
            CASE WHEN p_outcome = 'unreachable' THEN 'UNSUCCESSFUL' ELSE 'SUCCESSFUL' END, p_outcome,
            CASE WHEN p_outcome = 'unreachable'
                 THEN pg_catalog.jsonb_build_object('reason_code', reason.code, 'label', reason.label, 'attribution', reason.attribution) END,
            made_about.official_phone, note_text, made_about.id, true,
            coalesce(run_id, restore_run), p_conversation, p_requested_date, p_window_start, p_window_end, p_window_strict);
    RETURN QUERY SELECT attempt, held.state, held.state, facts.fulfilment_state, NULL::uuid, made_about.official_phone, actor, reason.label, reason.attribution, held.responsible_hub_id, true,
                        coalesce(run_id, restore_run), false, NULL::uuid, NULL::text, false, NULL::date;
    RETURN;
  END IF;

  -- WHO TOOK THE CALL OVER, and whether a parcel taken off for failed contact comes back (task B6).
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  taken := EXISTS (SELECT 1 FROM public.recipient_call_claim AS k
                    WHERE k.order_id = p_order AND k.ended_at IS NULL AND k.expires_at > pg_catalog.clock_timestamp()
                      AND k.claimed_by = actor_id AND k.claimed_by_actor_type = actor AND k.takeover);
  IF restore_run IS NOT NULL AND p_outcome = 'confirmed' THEN
    -- The run is read under the call's own capability; the order's facts under planning's.
    run_open := EXISTS (SELECT 1 FROM public.delivery_run AS r WHERE r.id = restore_run AND r.state = 'DRAFT' AND r.service_date = today
                         AND melarc.service_day_open(r.responsible_hub_id, r.service_date));
    PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
    SELECT r.commercial_state, r.lane, r.committed_date, r.vendor_held, r.parcel_held, r.dispute_held, r.held_through, r.claim_run_id INTO target
      FROM melarc.delivery_order_rows(ARRAY[p_order]) AS r;
    SELECT pg_catalog.count(*) INTO holding FROM public.delivery_stop AS s WHERE s.delivery_run_id = restore_run AND s.state = 'PENDING' AND s.released_at IS NULL;
    outcome_of_restoration := CASE
      WHEN NOT run_open THEN 'RUN_NOT_OPEN'
      WHEN holding >= 64 THEN 'RUN_FULL'
      WHEN target.claim_run_id IS NOT NULL THEN 'CLAIMED'
      WHEN melarc.order_planning_held(target.vendor_held, target.parcel_held, target.dispute_held, target.held_through, today) THEN 'HELD'
      WHEN target.lane <> 'DOORSTEP' OR target.commercial_state NOT IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE')
           OR target.committed_date IS DISTINCT FROM today THEN 'NOT_ELIGIBLE'
      ELSE 'RESTORED' END;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);

  -- As the caller: the request an address correction makes, the attempt, the record, and the landmark on the order's stop.
  IF p_outcome = 'address_correction' THEN
    request := pg_catalog.gen_random_uuid();
    INSERT INTO public.location_change_request (id, order_id, responsible_hub_id, original_location, requested_location, requested_by,
                                                recorded_by_actor_type, recorded_by, note)
    VALUES (request, p_order, held.responsible_hub_id, facts.place, p_requested_location, 'RECIPIENT', actor, actor_id, note_text);
  END IF;
  INSERT INTO public.recipient_contact_attempt (id, order_id, responsible_hub_id, checkpoint, delivery_stop_id, performed_by_actor_type, performed_by,
                                                outcome, pre_dispatch_outcome, reason_snapshot, contact_number_used, note, location_change_request_id, contact_version_id,
                                                delivery_run_id, takeover, conversation_id, requested_date, requested_window_start, requested_window_end, window_strict, restoration)
  VALUES (attempt, p_order, held.responsible_hub_id, 'PRE_DISPATCH', NULL, actor, actor_id,
          CASE WHEN p_outcome = 'unreachable' THEN 'UNSUCCESSFUL' ELSE 'SUCCESSFUL' END, p_outcome,
          CASE WHEN p_outcome = 'unreachable'
               THEN pg_catalog.jsonb_build_object('reason_code', reason.code, 'label', reason.label, 'attribution', reason.attribution) END,
          made_about.official_phone, note_text, request, made_about.id,
          coalesce(run_id, restore_run), taken, p_conversation, p_requested_date, p_window_start, p_window_end, p_window_strict, outcome_of_restoration);
  -- A RESCHEDULE THE RULE ACCEPTS (task B5; R2 section 2.2): the date the recipient gave is a routine one (melarc.reschedule_judgement says none of its rules is broken), so it is
  -- applied here, in the call's own transaction, as a new promise; the confirmation is then what the writer of the promise left it (reset where it was confirmed), not a correction for Ops to
  -- decide, and the landmark of a call about a day that has changed is not kept (the reset clears it). Any other reschedule goes to Ops as it always did.
  IF p_outcome = 'reschedule' AND p_requested_date IS NOT NULL AND melarc.apply_routine_reschedule(p_order, p_requested_date) THEN
    rescheduled := p_requested_date;
    -- Read as the system: the rider that asked for the day no longer reads the parcel once it has left the draft it held.
    PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
    SELECT c.state INTO next_state FROM public.recipient_confirmation AS c WHERE c.order_id = p_order;
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  ELSE
    UPDATE public.recipient_confirmation
       SET state = next_state, refined_location_note = coalesce(landmark, refined_location_note)
     WHERE order_id = p_order;
    IF landmark IS NOT NULL AND stop_id IS NOT NULL THEN
      UPDATE public.delivery_stop SET refined_location_note = landmark WHERE id = stop_id;
    END IF;
  END IF;

  -- As the system: the order cleared for dispatch, where the call confirmed it and it is commercially cleared (state-machines.md section 9).
  fulfilment := facts.fulfilment_state;
  IF next_state = 'CONFIRMED' AND facts.commercial_state IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE') THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
    UPDATE public."order" SET fulfilment_state = 'READY_FOR_DISPATCH' WHERE id = p_order;
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    fulfilment := 'READY_FOR_DISPATCH';
  END IF;
  -- A delivery-day call that did not confirm what an officer had confirmed takes the order back to await its recipient (task B6).
  IF held.state = 'CONFIRMED' AND next_state <> 'CONFIRMED' AND facts.fulfilment_state = 'READY_FOR_DISPATCH' THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
    IF rescheduled IS NULL THEN
      UPDATE public."order" SET fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' WHERE id = p_order;
    END IF;
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    fulfilment := 'AWAITING_RECIPIENT_CONFIRMATION';
    returned := true;
  END IF;

  -- The callback restores the parcel once, as a new stop after the last of its original draft; the earlier one stays as its history.
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  IF outcome_of_restoration = 'RESTORED' THEN
    restored := pg_catalog.gen_random_uuid();
    INSERT INTO public.delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence, refined_location_note)
    VALUES (restored, restore_run, p_order, held.responsible_hub_id,
            (SELECT coalesce(pg_catalog.max(s.sequence), 0) + 1 FROM public.delivery_stop AS s WHERE s.delivery_run_id = restore_run),
            coalesce(landmark, held.refined_location_note));
  END IF;
  -- The call is made: the caller's claim of it ends.
  UPDATE public.recipient_call_claim SET ended_at = pg_catalog.clock_timestamp(), ended_reason = 'CALLED'
   WHERE order_id = p_order AND ended_at IS NULL AND claimed_by = actor_id AND claimed_by_actor_type = actor;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);

  RETURN QUERY SELECT attempt, held.state, next_state, fulfilment, request, made_about.official_phone, actor, reason.label, reason.attribution, held.responsible_hub_id, false,
                      coalesce(run_id, restore_run), taken, restored, outcome_of_restoration, returned, rescheduled;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.append_delivery_commitment(uuid, date, text, text, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.append_delivery_commitment(uuid, date, text, text, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.append_delivery_commitment(uuid, date, text, text, uuid) TO melarc_owner;
--> statement-breakpoint
ALTER FUNCTION melarc.expire_delivery_drafts(integer) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.expire_delivery_drafts(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.expire_delivery_drafts(integer) TO melarc_worker_cap_delivery_day_end;
--> statement-breakpoint
ALTER FUNCTION melarc.revise_delivery_commitment(uuid, date, text, text, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.revise_delivery_commitment(uuid, date, text, text, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.revise_delivery_commitment(uuid, date, text, text, uuid) TO melarc_api_runtime;
--> statement-breakpoint
ALTER FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid, date, time, time, boolean, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid, date, time, time, boolean, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid, date, time, time, boolean, uuid) TO melarc_api_runtime;
