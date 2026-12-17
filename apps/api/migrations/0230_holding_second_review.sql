-- THE SECOND REVIEW OF BATCH 6 (17 December 2026). This migration goes forward from 0229; each function below is restated from its last definition with every change anchored.
--   A. An extension is permission to wait, and nothing more: a parcel leaves Senior Ops' queue for what it still waits for (a refusal, a change asked for), and no writer moves a record past a
--      refusal that stands.
-- WHAT A PARCEL STILL WAITS FOR, whatever queue it is in: a refusal until its two words; a change of place, or a day asked for, until Ops or the recipient answers it; else the next call.
CREATE FUNCTION melarc.hold_reason_state(p_order uuid) RETURNS text
LANGUAGE sql SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE
    WHEN (SELECT e.refused FROM melarc.hold_episode(p_order) AS e) THEN 'REFUSED'
    WHEN EXISTS (SELECT 1 FROM public.location_change_request AS q WHERE q.order_id = p_order AND q.decision IS NULL)
      OR EXISTS (
        SELECT 1 FROM (SELECT a.pre_dispatch_outcome, a.location_change_request_id, a.performed_at FROM public.recipient_contact_attempt AS a
                        WHERE a.order_id = p_order AND a.checkpoint = 'PRE_DISPATCH' AND NOT a.superseded AND a.outcome = 'SUCCESSFUL'
                        ORDER BY a.performed_at DESC, a.id DESC LIMIT 1) AS latest
         -- A day asked for that the rule did not apply waits until a promise is written after it (a change of place is the request above).
         WHERE latest.pre_dispatch_outcome = 'reschedule' AND latest.location_change_request_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM public.delivery_commitment AS d WHERE d.order_id = p_order AND d.created_at > latest.performed_at))
      THEN 'DETAILS_CORRECTION_REQUIRED'
    ELSE 'AWAITING_ATTEMPT'
  END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.hold_reason_state(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.hold_reason_state(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.hold_reason_state(uuid) TO melarc_owner;
--> statement-breakpoint
--   B. One answer on when a sender is asked for help, and one review date, derived where it is told.
-- THE REVIEW DAY OF A HOLD: the expiry of an extension of this hold still unreturned, else the hold's own review day, counted in Accra. The one derivation of it.
CREATE FUNCTION melarc.hold_review_due(p_order uuid, p_since timestamptz, p_review_days integer) RETURNS date
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(
    (SELECT x.expires_on FROM public.recipient_hold_extension AS x WHERE x.order_id = p_order AND x.approved_at >= p_since AND x.returned_at IS NULL),
    (p_since AT TIME ZONE 'Africa/Accra')::date + p_review_days)
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.hold_review_due(uuid, timestamptz, integer) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.hold_review_due(uuid, timestamptz, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.hold_review_due(uuid, timestamptz, integer) TO melarc_owner;
--> statement-breakpoint
-- THE FACTS OF A NOTICE AS THEY ARE TOLD: a reminder's review day is derived when it is told (an extension granted since moves it), and a day that has come is not promised at all.
CREATE FUNCTION melarc.contact_notice_facts(p_notice uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  notice public.vendor_contact_notice%ROWTYPE;
  held timestamptz;
  review_days integer;
  due date;
BEGIN
  SELECT n.* INTO notice FROM public.vendor_contact_notice AS n WHERE n.id = p_notice;
  IF NOT FOUND OR notice.kind <> 'HOLD_REMINDER' THEN
    RETURN notice.facts;
  END IF;
  SELECT e.held_since INTO held FROM melarc.hold_episode(notice.order_id) AS e;
  review_days := melarc.hold_days(notice.responsible_hub_id, 'hold_review_days');
  IF held IS NOT NULL AND review_days IS NOT NULL AND (held AT TIME ZONE 'Africa/Accra')::date = (notice.facts ->> 'held_since')::date THEN
    due := melarc.hold_review_due(notice.order_id, held, review_days);
  END IF;
  RETURN (notice.facts - 'review_on') || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('review_on', CASE WHEN due > melarc.accra_today() THEN due END));
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.contact_notice_facts(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.contact_notice_facts(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.contact_notice_facts(uuid) TO melarc_owner;
--> statement-breakpoint
--   D. The clock waits for no lock: a draft run another holds leaves its parcel for the next check, as an order another holds does.
-- THE RUN OF THE DRAFT THAT HOLDS A PARCEL, LOCKED IF IT CAN BE NOW: true where the parcel stands on no draft or its run is now locked; false where another holds it. Asked before the order's lock,
-- in the order of locks of every change of a run.
CREATE FUNCTION melarc.try_lock_run_of_order(p_order uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  found_run uuid;
BEGIN
  SELECT s.delivery_run_id INTO found_run FROM public.delivery_stop AS s JOIN public.delivery_run AS r ON r.id = s.delivery_run_id
   WHERE s.order_id = p_order AND s.released_at IS NULL AND r.state = 'DRAFT' LIMIT 1;
  IF found_run IS NULL THEN
    RETURN true;
  END IF;
  PERFORM 1 FROM public.delivery_run AS r WHERE r.id = found_run FOR UPDATE SKIP LOCKED;
  RETURN FOUND;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.try_lock_run_of_order(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.try_lock_run_of_order(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.try_lock_run_of_order(uuid) TO melarc_owner;
--> statement-breakpoint
-- THE GUARD OF THE CONFIRMATION, restated: a refusal that stands is passed by nothing, and an extension leaves the queue only for what the parcel waits for.
CREATE OR REPLACE FUNCTION melarc.recipient_confirmation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  latest public.recipient_contact_attempt%ROWTYPE;
  expected text;
  previous_type text;
  previous_capability text;
  standing boolean;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.order_id IS DISTINCT FROM OLD.order_id
     OR NEW.responsible_hub_id IS DISTINCT FROM OLD.responsible_hub_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a recipient confirmation keeps its order and its hub' USING ERRCODE = '23514';
  END IF;
  -- A REFUSAL STANDS UNTIL ITS OWN TWO WORDS: whatever writes the record, a parcel whose recipient refused is never returned to a call or to Ops' arrangement, nor confirmed, while that
  -- refusal is unanswered. The call that says it, in this transaction, is judged by the rules below.
  IF NEW.state IS DISTINCT FROM OLD.state AND NEW.state IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER', 'DETAILS_CORRECTION_REQUIRED', 'CONFIRMED') THEN
    previous_type := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
    previous_capability := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
    PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
    standing := EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS a
                         WHERE a.order_id = NEW.order_id AND a.checkpoint = 'PRE_DISPATCH' AND NOT a.superseded AND a.reason_snapshot ->> 'reason_code' = 'RECIPIENT_DECLINED'
                           AND a.xmin::text <> (pg_catalog.pg_current_xact_id()::text::bigint % 4294967296)::text
                           AND NOT EXISTS (SELECT 1 FROM public.recipient_refusal_reinstatement AS x WHERE x.attempt_id = a.id AND x.reinstated_at IS NOT NULL));
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    IF standing THEN
      RAISE EXCEPTION 'a refusal is lifted by the recipient''s agreement and the Vendor''s confirmation together' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=refusal_needs_reinstatement';
    END IF;
  END IF;
  -- THE HOLDING AREA'S MOVES (B9 and B2), each beside the row that proves it, and no other change with them.
  IF melarc.principal_type() IS NOT DISTINCT FROM 'SYSTEM' AND melarc.task_capability() IS NOT DISTINCT FROM 'delivery_plan' AND current_user = 'melarc_owner'
     AND NEW.refined_location_note IS NOT DISTINCT FROM OLD.refined_location_note THEN
    IF NEW.state = 'ESCALATED' AND OLD.state IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER', 'DETAILS_CORRECTION_REQUIRED', 'REFUSED') AND NEW.escalated_at IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.recipient_escalation AS e WHERE e.order_id = NEW.order_id AND e.escalated_at = NEW.escalated_at) THEN
      RETURN NEW;
    END IF;
    -- AN EXTENSION IS PERMISSION TO WAIT: out of the queue to what the parcel still waits for, never past it.
    IF OLD.state = 'ESCALATED' AND NEW.escalated_at IS NULL AND NEW.state IN ('AWAITING_ATTEMPT', 'DETAILS_CORRECTION_REQUIRED', 'REFUSED')
       AND EXISTS (SELECT 1 FROM public.recipient_hold_extension AS x WHERE x.order_id = NEW.order_id AND x.approved_at = pg_catalog.transaction_timestamp())
       AND NEW.state = melarc.hold_reason_state(NEW.order_id) THEN
      RETURN NEW;
    END IF;
    IF NEW.state = 'AWAITING_ATTEMPT' AND OLD.state IN ('REFUSED', 'ESCALATED') AND NEW.escalated_at IS NULL
       AND EXISTS (SELECT 1 FROM public.recipient_refusal_reinstatement AS x WHERE x.order_id = NEW.order_id AND x.reinstated_at = pg_catalog.transaction_timestamp()) THEN
      RETURN NEW;
    END IF;
    IF NEW.state = 'AWAITING_ATTEMPT' AND OLD.state = 'ATTEMPTED_NO_ANSWER' AND NEW.escalated_at IS NOT DISTINCT FROM OLD.escalated_at
       AND EXISTS (SELECT 1 FROM public.delivery_commitment AS d WHERE d.order_id = NEW.order_id AND d.superseded_at = pg_catalog.transaction_timestamp()) THEN
      RETURN NEW;
    END IF;
  END IF;
  -- THE EXIT FROM THE SENIOR QUEUE (B2): a call of Ops in this transaction, with its words, returns the record to the checkpoint before it takes that call's result.
  IF OLD.state = 'ESCALATED' AND NEW.state = 'AWAITING_ATTEMPT' AND NEW.escalated_at IS NULL AND melarc.principal_type() IS NOT DISTINCT FROM 'STAFF'
     AND EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS a WHERE a.order_id = NEW.order_id AND a.performed_by_actor_type = 'OPS' AND NOT a.superseded
                   AND a.note IS NOT NULL AND a.xmin::text = (pg_catalog.pg_current_xact_id()::text::bigint % 4294967296)::text) THEN
    RETURN NEW;
  END IF;
  IF NEW.escalated_at IS DISTINCT FROM OLD.escalated_at THEN
    RAISE EXCEPTION 'a recipient confirmation enters and leaves the senior queue by the holding area''s acts alone' USING ERRCODE = '23514';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state OR NEW.refined_location_note IS DISTINCT FROM OLD.refined_location_note THEN
    -- THE RESET (SLICE-002, task B4; state-machines.md section 11, CONFIRMED to AWAITING_ATTEMPT): only the reconciliation, beside the version of the
    -- changed facts written in this transaction, returns a confirmed call to the checkpoint and clears a landmark, and does nothing else.
    IF melarc.principal_type() IS NOT DISTINCT FROM 'SYSTEM' AND melarc.task_capability() IS NOT DISTINCT FROM 'confirmation_reset' THEN
      -- The reset (a confirmed call returned beside the new version), an agreement the new facts match exactly (Batch 5), and a question answered or declined, which sends the parcel back to be called.
      IF (NEW.state IS NOT DISTINCT FROM OLD.state
            AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_version AS v WHERE v.order_id = NEW.order_id AND v.created_at = pg_catalog.transaction_timestamp()))
         OR (NEW.state IS DISTINCT FROM OLD.state AND NOT (
               (NEW.state = 'CONFIRMED' AND OLD.state IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER', 'DETAILS_CORRECTION_REQUIRED')
                  AND EXISTS (SELECT 1 FROM public.recipient_agreement AS g WHERE g.order_id = NEW.order_id AND g.applied_at = pg_catalog.transaction_timestamp()))
               OR (NEW.state = 'AWAITING_ATTEMPT' AND OLD.state IN ('CONFIRMED', 'DETAILS_CORRECTION_REQUIRED')
                  AND EXISTS (SELECT 1 FROM public.recipient_contact_version AS v WHERE v.order_id = NEW.order_id AND v.created_at = pg_catalog.transaction_timestamp()))
               OR (NEW.state = 'AWAITING_ATTEMPT' AND OLD.state = 'DETAILS_CORRECTION_REQUIRED'
                  AND EXISTS (SELECT 1 FROM public.location_change_request AS r WHERE r.order_id = NEW.order_id AND r.decided_at = pg_catalog.transaction_timestamp()))))
         OR (NEW.refined_location_note IS DISTINCT FROM OLD.refined_location_note AND NEW.refined_location_note IS NOT NULL) THEN
        RAISE EXCEPTION 'a recipient confirmation is reset only beside the version of its changed facts' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
    SELECT a.* INTO latest
      FROM public.recipient_contact_attempt AS a
     WHERE a.order_id = NEW.order_id AND a.checkpoint = 'PRE_DISPATCH'
     ORDER BY a.performed_at DESC, a.id DESC
     LIMIT 1;
    IF NOT FOUND OR NOT EXISTS (
      SELECT 1 FROM public.recipient_contact_attempt AS made
       WHERE made.id = latest.id AND made.xmin::text = (pg_catalog.pg_current_xact_id()::text::bigint % 4294967296)::text
    ) THEN
      RAISE EXCEPTION 'a recipient confirmation moves only with the call that moves it, recorded in the same transaction' USING ERRCODE = '23514';
    END IF;
    IF latest.superseded THEN
      RAISE EXCEPTION 'a superseded call moves nothing' USING ERRCODE = '23514';
    END IF;
    IF OLD.state NOT IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER', 'CONFIRMED') THEN
      RAISE EXCEPTION 'a call is recorded on a confirmation that awaits one: not once it is confirmed, nor while Ops decides' USING ERRCODE = '23514';
    END IF;
    -- The delivery-day call (task B6): a confirmed record moves only on its delivery day, until the rider has confirmed it that day.
    -- After the rider confirmed that day only what puts the delivery in doubt is recorded (the audit's H2): a fee disputed, an order denied or a
    -- refusal. Every other call stays closed. The day is the day the call is decided on (the clock now), not the day its transaction began.
    IF OLD.state = 'CONFIRMED' AND (
         NOT EXISTS (SELECT 1 FROM public.recipient_contact_version AS v
                      WHERE v.id = latest.contact_version_id AND v.committed_date = (pg_catalog.clock_timestamp() AT TIME ZONE 'Africa/Accra')::date)
         OR (EXISTS (
         SELECT 1 FROM public.recipient_contact_attempt AS a
          WHERE a.order_id = NEW.order_id AND a.id <> latest.id AND a.contact_version_id = latest.contact_version_id AND NOT a.superseded
            AND a.performed_by_actor_type = 'RIDER' AND a.pre_dispatch_outcome = 'confirmed'
            AND (a.performed_at AT TIME ZONE 'Africa/Accra')::date = (pg_catalog.clock_timestamp() AT TIME ZONE 'Africa/Accra')::date)
             AND NOT (latest.pre_dispatch_outcome = 'unreachable' AND latest.reason_snapshot ->> 'reason_code' IN ('FEE_DISPUTED', 'ORDER_DENIED', 'RECIPIENT_DECLINED')))) THEN
      RAISE EXCEPTION 'a call is recorded on a confirmation that awaits one: not once it is confirmed, nor while Ops decides' USING ERRCODE = '23514';
    END IF;
    expected := CASE latest.pre_dispatch_outcome
                  WHEN 'confirmed' THEN 'CONFIRMED'
                  WHEN 'reschedule' THEN 'DETAILS_CORRECTION_REQUIRED'
                  WHEN 'address_correction' THEN 'DETAILS_CORRECTION_REQUIRED'
                  ELSE CASE WHEN latest.reason_snapshot ->> 'reason_code' = 'RECIPIENT_DECLINED' THEN 'REFUSED' ELSE 'ATTEMPTED_NO_ANSWER' END
                END;
    IF OLD.state = 'CONFIRMED' AND latest.pre_dispatch_outcome = 'unreachable' AND latest.reason_snapshot ->> 'attribution' = 'MELARC' THEN
      expected := 'CONFIRMED';
    END IF;
    IF NEW.state IS DISTINCT FROM expected THEN
      RAISE EXCEPTION 'a recipient confirmation takes the state its call gives' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- THE EXTENSION, restated: it lifts nothing.
CREATE OR REPLACE FUNCTION melarc.decide_hold_extension(p_order uuid, p_reason text, p_vendor_agreement text, p_senior boolean)
RETURNS TABLE (out_hub uuid, out_expires_on date, out_original_deadline date, out_late boolean, out_date_limit date)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  hub uuid;
  episode record;
  review_days integer;
  extension_days integer;
  deadline date;
  expires date;
  state_now text;
  window_days integer;
  original date;
  date_limit date;
  date_relief boolean;
  vendor uuid;
BEGIN
  hub := melarc.locked_held_order(p_order, 'dispatch.recipient_confirmation.work');
  IF NOT coalesce(p_senior, false) THEN
    RAISE EXCEPTION 'an extension is Senior Ops''s' USING ERRCODE = '23514', DETAIL = 'reason=INSUFFICIENT_AUTHORITY', HINT = 'rule=senior';
  END IF;
  IF nullif(pg_catalog.btrim(coalesce(p_reason, '')), '') IS NULL OR nullif(pg_catalog.btrim(coalesce(p_vendor_agreement, '')), '') IS NULL THEN
    RAISE EXCEPTION 'an extension records the reason and the Vendor''s agreement' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED', HINT = 'rule=note_required';
  END IF;
  review_days := melarc.hold_days(hub, 'hold_review_days');
  extension_days := melarc.hold_days(hub, 'hold_extension_days');
  window_days := melarc.hold_days(hub, 'delivery_reschedule_window_days');
  IF review_days IS NULL OR extension_days IS NULL OR window_days IS NULL THEN
    RAISE EXCEPTION 'the holding area''s numbers are not set for this hub' USING ERRCODE = '23514', DETAIL = 'reason=SETTING_MISSING', HINT = 'rule=hold_settings';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT e.* INTO episode FROM melarc.hold_episode(p_order) AS e;
  SELECT c.state INTO state_now FROM public.recipient_confirmation AS c WHERE c.order_id = p_order;
  IF episode.held_since IS NULL OR state_now = 'CONFIRMED' THEN
    RAISE EXCEPTION 'an extension is of a held parcel' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_held';
  END IF;
  -- The extension rests on the Vendor''s agreement. Who agrees for an individual sender is not ruled, so none is granted (the safe restriction).
  SELECT o.vendor_organization_id INTO vendor FROM public."order" AS o WHERE o.id = p_order;
  IF vendor IS NULL THEN
    RAISE EXCEPTION 'an extension rests on a Vendor''s agreement, and this parcel has an individual sender' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=extension_needs_vendor';
  END IF;
  IF EXISTS (SELECT 1 FROM public.recipient_hold_extension AS x WHERE x.order_id = p_order) THEN
    RAISE EXCEPTION 'a parcel takes one extension, ever' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=extension_used';
  END IF;
  deadline := (episode.held_since AT TIME ZONE 'Africa/Accra')::date + review_days;
  expires := deadline + extension_days;
  SELECT x.committed_date INTO original FROM public.delivery_commitment AS x WHERE x.order_id = p_order AND x.sequence = 1;
  date_limit := original + window_days + extension_days;
  -- EACH LIMIT IS ANCHORED TO ITS OWN DEADLINE: a grant after the hold's own days are gone is refused, as before; an expired date limit is never given.
  IF expires <= melarc.accra_today() THEN
    RAISE EXCEPTION 'measured from the original deadline the extension is already over' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=extension_deadline_passed';
  END IF;
  date_relief := coalesce(date_limit >= melarc.accra_today(), false);
  INSERT INTO public.recipient_hold_extension (order_id, responsible_hub_id, reason, vendor_agreement, approved_by, approved_at, original_deadline, expires_on, late_approval, date_relief, delivery_date_limit)
  VALUES (p_order, hub, pg_catalog.btrim(p_reason), pg_catalog.btrim(p_vendor_agreement), melarc.current_principal_id(), pg_catalog.transaction_timestamp(), deadline, expires, melarc.accra_today() > deadline,
          date_relief, CASE WHEN date_relief THEN date_limit END);
  IF state_now = 'ESCALATED' THEN
    -- Back to what the parcel still waits for: a refusal stays a refusal, a change asked for stays asked.
    UPDATE public.recipient_confirmation SET state = melarc.hold_reason_state(p_order), escalated_at = NULL WHERE order_id = p_order;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT hub, expires, deadline, melarc.accra_today() > deadline, CASE WHEN date_relief THEN date_limit END;
END
$$;
--> statement-breakpoint
-- WHAT A NEW VERSION SETTLES, restated: a refusal said since an agreement ends it.
CREATE OR REPLACE FUNCTION melarc.settle_agreed_change(p_order uuid, p_previous uuid, p_next uuid, p_state text) RETURNS text
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  next_version public.recipient_contact_version%ROWTYPE;
  agreement uuid;
  answered boolean := false;
  asked_day date;
BEGIN
  SELECT v.* INTO next_version FROM public.recipient_contact_version AS v WHERE v.id = p_next;
  UPDATE public.location_change_request
     SET decision = 'APPLIED_BY_CHANGE', decided_at = pg_catalog.transaction_timestamp(), decided_by_type = 'STAFF', decided_by = melarc.current_principal_id(), resolved_version_id = p_next
   WHERE order_id = p_order AND decision IS NULL
     AND pg_catalog.btrim(requested_location ->> 'address') = pg_catalog.btrim(coalesce(next_version.destination ->> 'address', ''))
     AND pg_catalog.btrim(coalesce(requested_location ->> 'landmark', '')) = pg_catalog.btrim(coalesce(next_version.destination ->> 'landmark', ''));
  answered := FOUND;
  -- Another place applied while a request waits is a counterproposal: the request is closed as declined, and the parcel is called about the place now in force.
  IF (next_version.destination ->> 'address') IS DISTINCT FROM (SELECT v.destination ->> 'address' FROM public.recipient_contact_version AS v WHERE v.id = p_previous) THEN
    UPDATE public.location_change_request
       SET decision = 'DECLINED', decided_at = pg_catalog.transaction_timestamp(), decided_by_type = 'STAFF', decided_by = melarc.current_principal_id(), decision_note = 'Another place was applied instead', resolved_version_id = p_next
     WHERE order_id = p_order AND decision IS NULL;
    answered := answered OR FOUND;
  END IF;
  SELECT g.id INTO agreement
    FROM public.recipient_agreement AS g
    JOIN public."order" AS o ON o.id = g.order_id
   WHERE g.order_id = p_order AND g.applied_version_id IS NULL AND g.base_version_id = p_previous
     -- A day that moves always needs that day's own confirmation: nothing agreed before honours it.
     AND next_version.committed_date IS NOT DISTINCT FROM (SELECT v.committed_date FROM public.recipient_contact_version AS v WHERE v.id = p_previous)
     AND g.service_date IS NOT DISTINCT FROM next_version.committed_date
     AND pg_catalog.btrim(g.destination ->> 'address') = pg_catalog.btrim(coalesce(next_version.destination ->> 'address', ''))
     AND pg_catalog.btrim(coalesce(g.destination ->> 'landmark', '')) = pg_catalog.btrim(coalesce(next_version.destination ->> 'landmark', ''))
     -- What the recipient was told or, where the call spoke of no money, the amount then in force: silence never agrees to a higher charge.
     AND coalesce(g.recipient_amount_minor, g.amount_in_force_minor) = coalesce((o.payer_allocation ->> 'recipient_minor')::bigint, 0)
     -- The same official number, no later call that reached the recipient, and the place it asked for was not declined.
     AND next_version.official_phone IS NOT DISTINCT FROM (SELECT v.official_phone FROM public.recipient_contact_version AS v WHERE v.id = p_previous)
     AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS z
                      WHERE z.order_id = p_order AND z.id <> g.attempt_id AND NOT z.superseded AND z.outcome = 'SUCCESSFUL'
                        AND z.performed_at > (SELECT x.performed_at FROM public.recipient_contact_attempt AS x WHERE x.id = g.attempt_id))
     -- A refusal said since ends it: a refused parcel comes back by the two words, never by an earlier agreement.
     AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS n
                      WHERE n.order_id = p_order AND NOT n.superseded AND n.reason_snapshot ->> 'reason_code' = 'RECIPIENT_DECLINED'
                        AND n.performed_at > (SELECT x.performed_at FROM public.recipient_contact_attempt AS x WHERE x.id = g.attempt_id))
     AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS x
                       JOIN public.location_change_request AS q ON q.id = x.location_change_request_id
                      WHERE x.id = g.attempt_id AND q.decision = 'DECLINED')
     AND (g.receiver_contact_id IS NULL OR EXISTS (SELECT 1 FROM public.order_contact AS c WHERE c.id = g.receiver_contact_id AND c.state = 'ACTIVE'))
     AND (g.recorded_at AT TIME ZONE 'Africa/Accra')::date = melarc.accra_today()
   ORDER BY g.recorded_at DESC LIMIT 1;
  IF agreement IS NOT NULL THEN
    UPDATE public.recipient_agreement SET applied_version_id = p_next, applied_at = pg_catalog.transaction_timestamp() WHERE id = agreement;
    RETURN 'CONFIRMED';
  END IF;
  IF p_state = 'DETAILS_CORRECTION_REQUIRED' AND NOT answered THEN
    SELECT a.requested_date INTO asked_day FROM public.recipient_contact_attempt AS a
     WHERE a.order_id = p_order AND a.pre_dispatch_outcome = 'reschedule' AND NOT a.superseded ORDER BY a.performed_at DESC, a.id DESC LIMIT 1;
    answered := asked_day IS NOT NULL AND asked_day = next_version.committed_date;
  END IF;
  IF p_state = 'DETAILS_CORRECTION_REQUIRED' AND answered THEN
    RETURN 'AWAITING';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- THE HELD ORDERS, restated: a refusal is Ops's to follow, never a rider's; the review day from its one derivation.
CREATE OR REPLACE FUNCTION melarc.held_parcel_facts(p_ids uuid[])
RETURNS TABLE (
  order_id uuid,
  order_code text,
  hub_id uuid,
  recipient_name text,
  category text,
  confirmation_state text,
  fulfilment_state text,
  held_since timestamptz,
  failed_days integer,
  contact_owner text,
  committed_date date,
  last_reason text,
  follow_up_purpose text,
  follow_up_date date,
  follow_up_note text,
  extension_expires_on date,
  next_step text,
  custody text,
  instruction_type text,
  instruction_source text,
  instruction_at timestamptz,
  issue text,
  senior_reason text,
  senior_opened_at timestamptz,
  review_on date,
  extension_date_limit date
)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT o.id, o.code, o.responsible_hub_id, o.recipient ->> 'name',
         x.category, c.state, o.fulfilment_state, e.held_since, e.failed_days,
         CASE WHEN x.category IN ('PHYSICAL', 'REFUSAL', 'DISPUTE', 'ESCALATED') THEN 'OPS' WHEN c.state = 'CONFIRMED' THEN NULL WHEN c.state IN ('DETAILS_CORRECTION_REQUIRED', 'REFUSED', 'ESCALATED') OR melarc.contact_moved_to_ops(o.id) THEN 'OPS' ELSE 'RIDER' END,
         d.committed_date,
         (SELECT a.reason_snapshot ->> 'reason_code' FROM public.recipient_contact_attempt AS a
           WHERE a.order_id = o.id AND NOT a.superseded AND a.reason_snapshot IS NOT NULL ORDER BY a.performed_at DESC, a.id DESC LIMIT 1),
         f.purpose, f.follow_up_date, f.note,
         CASE WHEN ext.returned_at IS NULL AND (e.held_since IS NULL OR ext.approved_at >= e.held_since) THEN ext.expires_on END,
         CASE x.category
           WHEN 'PHYSICAL' THEN 'RESOLVE_PHYSICAL_HOLD'
           WHEN 'REFUSAL' THEN 'RECORD_AGREEMENT_AND_VENDOR_CONFIRMATION'
           WHEN 'DISPUTE' THEN 'RESOLVE_DISPUTE'
           WHEN 'ESCALATED' THEN 'SENIOR_REVIEW_RETURN_RECOMMENDED'
           WHEN 'ARRANGEMENT' THEN 'DECIDE_ARRANGEMENT'
           WHEN 'CONTACT' THEN CASE
             WHEN EXISTS (SELECT 1 FROM public.contact_instruction AS i WHERE i.order_id = o.id AND i.applied_at IS NULL AND i.recorded_at >= e.held_since
                             AND i.kind IN ('CORRECTED_NUMBER', 'ALTERNATIVE_CONTACT', 'DIRECTIONS_HELPER')) THEN 'APPLY_SENDER_INSTRUCTION'
             WHEN melarc.contact_moved_to_ops(o.id) THEN 'OPS_CONTACT_WITH_SENDER_HELP' ELSE 'CALL_AGAIN' END
           ELSE 'CALL_ON_THE_DAY'
         END,
         -- WHO ANSWERS FOR THE PARCEL: the holder a physical hold names, a report that it is not where the load says, or the hub (a parcel that has left with its rider is not held here).
         coalesce((SELECT p.accountable_holder_type FROM public.parcel_hold AS p WHERE p.order_id = o.id AND p.released_at IS NULL ORDER BY p.recorded_at DESC LIMIT 1),
                  CASE WHEN EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS q WHERE q.state = 'OPEN' AND q.order_id = o.id) THEN 'UNDER_REPORT'
                       WHEN o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN 'HUB' ELSE 'RIDER' END),
         ins.instruction_type, ins.instruction_source, ins.instruction_at,
         CASE WHEN e.refused THEN 'REFUSAL' ELSE dsp.issue END,
         CASE WHEN x.category = 'ESCALATED' THEN review.reason_code END,
         CASE WHEN x.category = 'ESCALATED' THEN review.escalated_at END,
         -- THE REVIEW: the expiry of a running extension of this hold, or the review day, counted in Accra.
         CASE WHEN e.held_since IS NOT NULL THEN
           melarc.hold_review_due(o.id, e.held_since, melarc.hold_days(o.responsible_hub_id, 'hold_review_days'))
         END,
         CASE WHEN coalesce(ext.date_relief, true) THEN ext.delivery_date_limit END
    FROM public."order" AS o
    JOIN public.recipient_confirmation AS c ON c.order_id = o.id
    LEFT JOIN LATERAL (SELECT z.committed_date, z.requested_by_party, z.sequence FROM public.delivery_commitment AS z WHERE z.order_id = o.id AND z.superseded_at IS NULL LIMIT 1) AS d ON true
    CROSS JOIN LATERAL melarc.hold_episode(o.id) AS e
    LEFT JOIN LATERAL (SELECT CASE WHEN 'ORDER_DENIED' = ANY (od.reasons) THEN 'ORDER_DENIED' ELSE 'FEE_DISPUTED' END AS issue FROM melarc.open_disputes(ARRAY[o.id]) AS od) AS dsp ON true
    LEFT JOIN LATERAL (SELECT y.reason_code, y.escalated_at FROM public.recipient_escalation AS y WHERE y.order_id = o.id AND y.escalated_at >= e.held_since ORDER BY y.escalated_at DESC LIMIT 1) AS review ON true
    CROSS JOIN LATERAL (SELECT CASE
        WHEN EXISTS (SELECT 1 FROM public.parcel_hold AS p WHERE p.order_id = o.id AND p.released_at IS NULL)
          OR EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS q WHERE q.state = 'OPEN' AND q.order_id = o.id) THEN 'PHYSICAL'
        WHEN o.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN NULL
        -- THE SENIOR QUEUE FIRST: an open review is Senior Ops's, whatever issue holds the parcel (the issue is shown beside it).
        WHEN e.held_since IS NOT NULL AND melarc.senior_review_open(o.id, e.held_since) THEN 'ESCALATED'
        WHEN e.refused THEN 'REFUSAL'
        WHEN e.disputed THEN 'DISPUTE'
        WHEN c.state = 'ESCALATED' THEN 'ESCALATED'
        WHEN c.state = 'DETAILS_CORRECTION_REQUIRED' THEN 'ARRANGEMENT'
        WHEN c.state <> 'CONFIRMED' AND e.held_since IS NOT NULL THEN 'CONTACT'
        WHEN c.state = 'AWAITING_ATTEMPT' AND d.sequence > 1 AND d.requested_by_party IN ('RECIPIENT', 'SENDER') AND d.committed_date > melarc.accra_today() THEN 'SCHEDULED'
      END AS category) AS x
    LEFT JOIN LATERAL (SELECT u.purpose, u.follow_up_date, u.note FROM public.recipient_hold_follow_up AS u
                        WHERE u.order_id = o.id AND (e.held_since IS NULL OR u.recorded_at >= e.held_since) ORDER BY u.recorded_at DESC LIMIT 1) AS f ON x.category IS NOT NULL
    LEFT JOIN public.recipient_hold_extension AS ext ON ext.order_id = o.id
    -- The sender's latest instruction of this hold, from its portal or recorded by an officer.
    LEFT JOIN LATERAL (SELECT u.instruction_type, u.instruction_source, u.instruction_at
                         FROM (SELECT v.instruction_type, 'PORTAL'::text AS instruction_source, v.recorded_at AS instruction_at FROM public.vendor_hold_instruction AS v WHERE v.order_id = o.id
                               UNION ALL
                               SELECT i.kind, i.source, i.recorded_at FROM public.contact_instruction AS i WHERE i.order_id = o.id) AS u
                        WHERE e.held_since IS NULL OR u.instruction_at >= e.held_since ORDER BY u.instruction_at DESC LIMIT 1) AS ins ON x.category IS NOT NULL
   WHERE o.id = ANY (p_ids) AND o.lane = 'DOORSTEP' AND x.category IS NOT NULL
$$;
--> statement-breakpoint
-- THE TURN OF THE CLOCK, restated: contact help is asked after the second unanswered day and by no reminder before it; the review day a reminder names is the one in force, or none.
CREATE OR REPLACE FUNCTION melarc.turn_hold_clock(p_order uuid) RETURNS text[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  ord record;
  held record;
  episode record;
  extension public.recipient_hold_extension%ROWTYPE;
  review_days integer;
  persistent_days integer;
  reminder_days jsonb;
  elapsed integer;
  due integer;
  promised date;
  melarc_only boolean;
  next_day date;
  area text;
  premium boolean;
  done text[] := ARRAY[]::text[];
  ended boolean;
  live_extension boolean;
  number_since integer;
  cause text;
  about text;
  cause_attempt uuid;
  cause_issue text;
  review_date date;
BEGIN
  SELECT o.responsible_hub_id, o.fulfilment_state INTO ord FROM public."order" AS o WHERE o.id = p_order;
  SELECT c.state INTO held FROM public.recipient_confirmation AS c WHERE c.order_id = p_order;
  SELECT e.* INTO episode FROM melarc.hold_episode(p_order) AS e;
  -- A dispute holds its parcel whatever the confirmation says since, so the clock keeps its reminders.
  IF held.state IS NULL
     OR ((ord.fulfilment_state IS DISTINCT FROM 'AWAITING_RECIPIENT_CONFIRMATION' OR held.state = 'CONFIRMED')
         AND NOT coalesce(ord.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') AND episode.disputed, false)) THEN
    RETURN done;
  END IF;
  review_days := melarc.hold_days(ord.responsible_hub_id, 'hold_review_days');
  persistent_days := melarc.hold_days(ord.responsible_hub_id, 'hold_persistent_failure_days');
  reminder_days := melarc.hold_setting(ord.responsible_hub_id, 'hold_reminder_days');
  IF review_days IS NULL OR persistent_days IS NULL OR pg_catalog.jsonb_typeof(reminder_days) IS DISTINCT FROM 'array' THEN
    RETURN ARRAY['UNJUDGED'];
  END IF;
  -- THE NEXT DAY'S CALL (R1 section 1.3): a day that ended unanswered moves the parcel to the next day its destination is served, unless a dispute holds it or the persistent days have failed. A day Melarc alone
  -- missed counts against no one and moves too, attributed to Melarc.
  SELECT x.committed_date INTO promised FROM public.delivery_commitment AS x WHERE x.order_id = p_order AND x.superseded_at IS NULL;
  ended := promised IS NOT NULL AND (promised < melarc.accra_today() OR melarc.day_has_ended(ord.responsible_hub_id, promised) IS TRUE);
  -- A departed run that left it behind decides today for this parcel: the status is told then, and the next day is queued when the day ends.
  IF held.state = 'ATTEMPTED_NO_ANSWER' AND NOT episode.disputed AND NOT episode.refused AND promised IS NOT NULL
     AND (ended OR (promised = melarc.accra_today() AND melarc.left_behind(p_order, promised))) THEN
    melarc_only := NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS a
                                WHERE a.order_id = p_order AND NOT a.superseded AND (a.performed_at AT TIME ZONE 'Africa/Accra')::date = promised
                                  AND (a.outcome = 'SUCCESSFUL' OR a.reason_snapshot ->> 'attribution' IS DISTINCT FROM 'MELARC'));
    IF NOT melarc_only AND episode.failed_days >= persistent_days THEN
      -- Once for a hold and a number: a new official number that fails again asks again.
      SELECT coalesce(pg_catalog.max(w.generation), 0) INTO number_since FROM public.recipient_contact_version AS w
       WHERE w.order_id = p_order AND w.official_phone IS DISTINCT FROM (SELECT v.official_phone FROM public.recipient_contact_version AS v WHERE v.order_id = p_order ORDER BY v.generation DESC LIMIT 1);
      cause := episode.held_since::text || CASE WHEN number_since > 0 THEN '|number after ' || number_since::text ELSE '' END;
      IF melarc.note_contact_notice(p_order, 'ASSISTANCE_REQUESTED', cause, promised, NULL) THEN
        done := done || 'ASSISTANCE'::text;
      END IF;
    ELSE
      SELECT r.service_area, r.off_day_premium INTO area, premium FROM melarc.delivery_order_rows(ARRAY[p_order]) AS r;
      next_day := melarc.next_service_day(ord.responsible_hub_id, area, GREATEST(promised, melarc.accra_today() - 1), coalesce(premium, false));
      WHILE next_day IS NOT NULL AND melarc.day_has_ended(ord.responsible_hub_id, next_day) IS TRUE LOOP
        next_day := melarc.next_service_day(ord.responsible_hub_id, area, next_day, coalesce(premium, false));
      END LOOP;
      IF next_day IS NOT NULL THEN
        -- ONE CHANGE, ONE NOTICE: an unanswered day is told as the parcel's status with its new day; a day Melarc alone missed is told as the change of date it is.
        IF NOT melarc_only AND episode.last_failed_day = promised THEN
          IF melarc.note_contact_notice(p_order, 'PARCEL_HELD_STATUS', promised::text, promised, pg_catalog.jsonb_build_object('date', next_day)) THEN
            done := done || 'STATUS'::text;
          END IF;
        END IF;
        -- THE NEXT DAY'S CALL, queued when the day has ended: for failed contact it says so, set by the system; a customer's own date is never written by it.
        IF ended THEN
          IF NOT melarc_only AND episode.last_failed_day = promised THEN
            PERFORM pg_catalog.set_config('melarc.held_requeue', 'on', true);
          END IF;
          PERFORM melarc.append_delivery_commitment(p_order, next_day, CASE WHEN melarc_only THEN 'MELARC_DELAY' ELSE 'CONTACT_UNSUCCESSFUL' END,
                                                    CASE WHEN melarc_only THEN 'MELARC' ELSE 'SYSTEM' END, NULL);
          PERFORM pg_catalog.set_config('melarc.held_requeue', '', true);
          UPDATE public.recipient_confirmation SET state = 'AWAITING_ATTEMPT' WHERE order_id = p_order AND state = 'ATTEMPTED_NO_ANSWER';
          PERFORM melarc.note_hold_move(p_order, 'dispatch.hold.requeued', ord.responsible_hub_id, 'ATTEMPTED_NO_ANSWER', 'AWAITING_ATTEMPT',
                                        pg_catalog.jsonb_build_object('previous_committed_date', promised, 'committed_date', next_day, 'attribution', CASE WHEN melarc_only THEN 'MELARC' ELSE 'CUSTOMER' END));
          done := done || 'REQUEUED'::text;
        END IF;
      END IF;
    END IF;
  END IF;
  IF episode.held_since IS NULL THEN
    RETURN done;
  END IF;
  -- THE REMINDERS (days 2, 7 and 12 of an uninterrupted hold): only the latest due day is told, so a lane that was down never tells three at once.
  elapsed := melarc.accra_today() - (episode.held_since AT TIME ZONE 'Africa/Accra')::date;
  SELECT pg_catalog.max(x.value::integer) INTO due FROM pg_catalog.jsonb_array_elements_text(reminder_days) AS x(value) WHERE x.value ~ '^[0-9]{1,3}$' AND x.value::integer <= elapsed;
  -- Reminders stop once the sender has given an actionable instruction in this episode (R1 closing 4): the Vendor's, or a number or contact it sent.
  IF due IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.vendor_hold_instruction AS i WHERE i.order_id = p_order AND i.recorded_at >= episode.held_since)
     AND NOT EXISTS (SELECT 1 FROM public.contact_instruction AS i WHERE i.order_id = p_order AND i.recorded_at >= episode.held_since AND i.kind IN ('CORRECTED_NUMBER', 'ALTERNATIVE_CONTACT', 'DIRECTIONS_HELPER')) THEN
    -- A reminder says what it is about and, for an issue, which call: a different issue never revives it.
    about := CASE WHEN episode.refused THEN 'REFUSAL' WHEN episode.disputed THEN 'DISPUTE' WHEN held.state = 'DETAILS_CORRECTION_REQUIRED' THEN 'ARRANGEMENT' ELSE 'CONTACT' END;
    cause_attempt := NULL;
    cause_issue := NULL;
    IF about = 'REFUSAL' THEN
      cause_attempt := episode.refused_attempt;
      cause_issue := 'RECIPIENT_DECLINED';
    ELSIF about = 'DISPUTE' THEN
      -- A denied order is told before a disputed fee, and the reminder is bound to that call.
      SELECT a.id, a.reason_snapshot ->> 'reason_code' INTO cause_attempt, cause_issue FROM public.recipient_contact_attempt AS a
       WHERE a.id IN (SELECT pg_catalog.unnest(od.attempt_ids) FROM melarc.open_disputes(ARRAY[p_order]) AS od)
       ORDER BY (a.reason_snapshot ->> 'reason_code' = 'ORDER_DENIED') DESC, a.performed_at LIMIT 1;
    END IF;
    review_date := melarc.hold_review_due(p_order, episode.held_since, review_days);
    IF review_date <= melarc.accra_today() THEN
      review_date := NULL;
    END IF;
    -- CONTACT HELP IS ASKED AFTER THE SECOND UNANSWERED DAY (round 5 section 5.1): a reminder of contact follows the request, never comes before it, and not on the day it was made. A request about a
    -- number since replaced is not what is waited for.
    IF about <> 'CONTACT' OR EXISTS (
         SELECT 1 FROM public.vendor_contact_notice AS n
          WHERE n.order_id = p_order AND n.kind IN ('ASSISTANCE_REQUESTED', 'SENDER_HELP_REQUIRED') AND n.decided_at >= episode.held_since
            AND (n.decided_at AT TIME ZONE 'Africa/Accra')::date < (episode.held_since AT TIME ZONE 'Africa/Accra')::date + due
            AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_version AS v JOIN public.recipient_contact_version AS w ON w.order_id = v.order_id AND w.generation = v.generation - 1
                             WHERE v.order_id = p_order AND v.created_at > n.decided_at AND v.official_phone IS DISTINCT FROM w.official_phone)) THEN
      IF melarc.note_contact_notice(p_order, 'HOLD_REMINDER', episode.held_since::text || '|' || due::text, melarc.accra_today(),
                                    pg_catalog.jsonb_build_object('held_since', (episode.held_since AT TIME ZONE 'Africa/Accra')::date, 'day', due, 'review_on', review_date,
                                                                  'about', about, 'issue', cause_issue, 'attempt_id', cause_attempt)) THEN
        done := done || 'REMINDER'::text;
      END IF;
    END IF;
  END IF;
  -- THE SENIOR QUEUE: an extension that ran out returns the parcel once; otherwise the review day, once for this episode, unless an extension is running. Return is only recommended.
  SELECT x.* INTO extension FROM public.recipient_hold_extension AS x WHERE x.order_id = p_order;
  SELECT c.state INTO held FROM public.recipient_confirmation AS c WHERE c.order_id = p_order;
  -- An extension of this hold, running, defers its review to the expiry; one of an earlier hold defers nothing.
  live_extension := extension.order_id IS NOT NULL AND extension.returned_at IS NULL
                    AND extension.approved_at >= episode.held_since AND extension.expires_on > melarc.accra_today();
  IF extension.order_id IS NOT NULL AND extension.returned_at IS NULL
     AND extension.approved_at >= episode.held_since AND extension.expires_on <= melarc.accra_today() THEN
    -- AT ITS EXPIRY the parcel returns to Senior Ops, and the extension is answered only once that review is there.
    IF NOT melarc.senior_review_open(p_order, episode.held_since) THEN
      IF melarc.place_in_senior_review(p_order, 'HOLD_EXTENSION_EXPIRED', NULL, NULL) THEN
        PERFORM melarc.note_hold_move(p_order, 'dispatch.confirmation.escalated', ord.responsible_hub_id, held.state, CASE WHEN held.state = 'CONFIRMED' THEN 'CONFIRMED' ELSE 'ESCALATED' END,
                                      pg_catalog.jsonb_build_object('reason_code', 'HOLD_EXTENSION_EXPIRED'));
        done := done || 'EXPIRED'::text;
      END IF;
    END IF;
    IF melarc.senior_review_open(p_order, episode.held_since) THEN
      UPDATE public.recipient_hold_extension SET returned_at = pg_catalog.clock_timestamp() WHERE order_id = p_order;
    END IF;
  ELSIF NOT live_extension AND elapsed >= review_days
        AND NOT EXISTS (SELECT 1 FROM public.recipient_escalation AS e WHERE e.order_id = p_order AND e.reason_code IN ('HOLD_REVIEW_14_DAYS', 'HOLD_EXTENSION_EXPIRED') AND e.escalated_at >= episode.held_since) THEN
    IF melarc.place_in_senior_review(p_order, 'HOLD_REVIEW_14_DAYS', NULL, NULL) THEN
      PERFORM melarc.note_hold_move(p_order, 'dispatch.confirmation.escalated', ord.responsible_hub_id, held.state, CASE WHEN held.state IN ('CONFIRMED', 'ESCALATED') THEN held.state ELSE 'ESCALATED' END,
                                    pg_catalog.jsonb_build_object('reason_code', 'HOLD_REVIEW_14_DAYS'));
      done := done || 'REVIEW'::text;
    END IF;
  END IF;
  RETURN done;
END
$$;
--> statement-breakpoint
-- WHETHER WHAT A NOTICE TELLS STILL STANDS, restated: a status naming the next call stands only while the promise is the one it spoke of.
CREATE OR REPLACE FUNCTION melarc.contact_notice_current(p_notice uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  notice public.vendor_contact_notice%ROWTYPE;
  fulfilment text;
  state_now text;
  episode record;
  about text;
  cause uuid;
BEGIN
  SELECT n.* INTO notice FROM public.vendor_contact_notice AS n WHERE n.id = p_notice;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF notice.kind = 'ORDER_CHANGED' THEN
    RETURN true;
  END IF;
  SELECT o.fulfilment_state INTO fulfilment FROM public."order" AS o WHERE o.id = notice.order_id;
  IF fulfilment IS NULL OR fulfilment NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN
    RETURN false;
  END IF;
  about := notice.facts ->> 'about';
  IF notice.kind = 'PARCEL_ISSUE_RAISED' OR about IN ('REFUSAL', 'DISPUTE') THEN
    cause := (notice.facts ->> 'attempt_id')::uuid;
    IF cause IS NULL OR NOT EXISTS (
         SELECT 1 FROM public.recipient_contact_attempt AS a
          WHERE a.id = cause AND a.order_id = notice.order_id AND NOT a.superseded
            AND ((a.reason_snapshot ->> 'reason_code' = 'RECIPIENT_DECLINED'
                    AND NOT EXISTS (SELECT 1 FROM public.recipient_refusal_reinstatement AS x WHERE x.attempt_id = a.id AND x.reinstated_at IS NOT NULL))
              OR (a.reason_snapshot ->> 'reason_code' IN ('FEE_DISPUTED', 'ORDER_DENIED')
                    AND NOT EXISTS (SELECT 1 FROM public.recipient_dispute_resolution AS r WHERE r.attempt_id = a.id)))) THEN
      RETURN false;
    END IF;
    RETURN notice.kind <> 'HOLD_REMINDER' OR NOT melarc.sender_instructed(notice.order_id, notice.decided_at);
  END IF;
  SELECT c.state INTO state_now FROM public.recipient_confirmation AS c WHERE c.order_id = notice.order_id;
  IF fulfilment <> 'AWAITING_RECIPIENT_CONFIRMATION' OR state_now = 'CONFIRMED' THEN
    RETURN false;
  END IF;
  SELECT e.* INTO episode FROM melarc.hold_episode(notice.order_id) AS e;
  IF episode.held_since IS NULL OR episode.held_since > notice.decided_at THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS a
              WHERE a.order_id = notice.order_id AND a.checkpoint = 'PRE_DISPATCH' AND NOT a.superseded AND a.performed_at > notice.decided_at
                AND (a.outcome = 'SUCCESSFUL' OR a.reason_snapshot ->> 'reason_code' IN ('RECIPIENT_DECLINED', 'FEE_DISPUTED', 'ORDER_DENIED'))) THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM public.recipient_contact_version AS v JOIN public.recipient_contact_version AS w ON w.order_id = v.order_id AND w.generation = v.generation - 1
              WHERE v.order_id = notice.order_id AND v.created_at > notice.decided_at AND v.official_phone IS DISTINCT FROM w.official_phone) THEN
    RETURN false;
  END IF;
  IF about = 'ARRANGEMENT' AND state_now <> 'DETAILS_CORRECTION_REQUIRED' THEN
    RETURN false;
  END IF;
  -- A status that names a next call that has passed is no longer news.
  IF notice.kind = 'PARCEL_HELD_STATUS' THEN
    -- A later official revision of the day is told on its own; the status that named the former next call is not.
    RETURN coalesce((notice.facts ->> 'date')::date >= melarc.accra_today(), false)
       AND EXISTS (SELECT 1 FROM public.delivery_commitment AS d
                    WHERE d.order_id = notice.order_id AND d.superseded_at IS NULL AND d.committed_date IN (notice.service_date, (notice.facts ->> 'date')::date));
  END IF;
  RETURN NOT melarc.sender_instructed(notice.order_id, notice.decided_at);
END
$$;
--> statement-breakpoint
-- WHAT THE LANE NEEDS FOR ONE NOTICE, restated: its facts as they are told now.
CREATE OR REPLACE FUNCTION melarc.notification_contact_notice() RETURNS TABLE (notice_id uuid, kind text, facts jsonb, destination text, order_code text, recipient_name text, still_current boolean, channels text[], text_current boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  notice_id uuid;
  notice public.vendor_contact_notice%ROWTYPE;
  ord record;
  state_now text;
  phone text;
  current_now boolean := true;
  text_now boolean;
  told jsonb;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'notification' OR melarc.outbox_id() IS NULL THEN
    RAISE EXCEPTION 'a contact notice is read by the notification lane, for the envelope it works on' USING ERRCODE = '42501';
  END IF;
  SELECT (x.payload ->> 'notice')::uuid INTO notice_id FROM public.outbox AS x
   WHERE x.id = melarc.outbox_id() AND x.event_type LIKE 'order.contact.%';
  IF notice_id IS NULL THEN
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT n.* INTO notice FROM public.vendor_contact_notice AS n WHERE n.id = notice_id;
  SELECT o.code, o.recipient ->> 'name' AS name, o.vendor_organization_id, o.fulfilment_state INTO ord FROM public."order" AS o WHERE o.id = notice.order_id;
  SELECT c.state INTO state_now FROM public.recipient_confirmation AS c WHERE c.order_id = notice.order_id;
  IF ord.vendor_organization_id IS NOT NULL THEN
    SELECT v.contact_phone INTO phone FROM public.vendor_organization AS v WHERE v.id = ord.vendor_organization_id;
  END IF;
  current_now := melarc.contact_notice_current(notice.id);
  told := melarc.contact_notice_facts(notice.id);
  text_now := current_now;
  -- A VENDOR'S ONE REMINDER TEXT OF THE DAY speaks for every parcel reminded that day: it is still needed while any of them waits for the Vendor's word.
  IF notice.kind = 'HOLD_REMINDER' AND ord.vendor_organization_id IS NOT NULL THEN
    text_now := EXISTS (SELECT 1 FROM public.vendor_contact_notice AS n
                         WHERE n.vendor_organization_id = ord.vendor_organization_id AND n.kind = 'HOLD_REMINDER' AND n.service_date = notice.service_date
                           AND melarc.contact_notice_current(n.id));
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF notice.id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT notice.id, notice.kind, told, phone, ord.code, ord.name, current_now, notice.channels, text_now;
END
$$;
--> statement-breakpoint
-- A PARCEL'S CONTACT EXCEPTION, restated: each notice's facts as they are told now.
CREATE OR REPLACE FUNCTION melarc.order_contact_exception(p_order uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  caller text := melarc.principal_type();
  organisation uuid;
  hub uuid;
  ord_hub uuid;
  held record;
  answer jsonb;
  staff boolean;
BEGIN
  IF coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'delivery.read' OR caller NOT IN ('STAFF', 'VENDOR') OR caller IS NULL THEN
    RAISE EXCEPTION 'a contact exception is read by an officer or by the Vendor of the order' USING ERRCODE = '42501';
  END IF;
  staff := caller = 'STAFF';
  IF NOT staff THEN
    organisation := melarc.current_vendor_organization_id();
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.responsible_hub_id INTO ord_hub FROM public."order" AS o WHERE o.id = p_order AND o.lane = 'DOORSTEP' AND (staff OR o.vendor_organization_id = organisation);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF ord_hub IS NULL OR (staff AND NOT (melarc.hub_scope_mode() = 'ALL' OR ord_hub = ANY (melarc.authorized_hub_ids()))) THEN
    RAISE EXCEPTION 'no such order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_order';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT f.* INTO held FROM melarc.held_parcel_facts(ARRAY[p_order]) AS f;
  answer := pg_catalog.jsonb_build_object(
    'order_id', p_order,
    'vendor_organization_id', CASE WHEN staff THEN (SELECT o.vendor_organization_id FROM public."order" AS o WHERE o.id = p_order) END,
    'hold', CASE WHEN held.order_id IS NOT NULL THEN pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
              'category', held.category, 'held_since', held.held_since, 'committed_date', held.committed_date, 'issue', held.issue,
              'review_on', held.review_on, 'extension_expires_on', held.extension_expires_on, 'extension_date_limit', held.extension_date_limit,
              'senior_review_opened_at', CASE WHEN staff THEN held.senior_opened_at END, 'next_step', CASE WHEN staff THEN held.next_step END)) END,
    'instructions', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
              'id', i.id, 'source', i.source, 'kind', i.kind, 'contact_number', i.contact_number, 'contact_name', i.contact_name, 'note', i.note, 'recorded_at', i.recorded_at,
              'from_name', i.from_name, 'from_role', i.from_role, 'applied_at', i.applied_at, 'recorded_by', CASE WHEN staff THEN i.recorded_by END)) ORDER BY i.recorded_at, i.id)
            FROM public.contact_instruction AS i WHERE i.order_id = p_order), '[]'::jsonb),
    'hold_instructions', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
              'id', i.id, 'type', i.instruction_type, 'note', i.note, 'recorded_at', i.recorded_at, 'recorded_by', CASE WHEN staff THEN i.recorded_by END)) ORDER BY i.recorded_at, i.id)
            FROM public.vendor_hold_instruction AS i WHERE i.order_id = p_order), '[]'::jsonb),
    'notices', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
              'id', n.id, 'kind', n.kind, 'channels', pg_catalog.to_jsonb(n.channels), 'service_date', n.service_date, 'decided_at', n.decided_at, 'facts', melarc.contact_notice_facts(n.id),
              'current', melarc.contact_notice_current(n.id), 'deliveries', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('channel', m.channel, 'state', m.state, 'suppression_reason', m.suppression_reason,
                                              'outcome_class', m.outcome_class, 'template_version', m.template_version, 'message_kind', m.message_kind, 'parameters', m.parameters) ORDER BY m.channel, m.created_at, m.id)
                                      FROM public.notification AS m WHERE m.contact_notice_id = n.id), '[]'::jsonb)) ORDER BY n.decided_at, n.id)
            FROM public.vendor_contact_notice AS n WHERE n.order_id = p_order), '[]'::jsonb));
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN answer;
END
$$;
--> statement-breakpoint
-- A CHECK OF THE HOLDING AREA, restated: the run's lock is taken only if free, so that one draft being changed holds up its parcel and no other.
CREATE OR REPLACE FUNCTION melarc.hold_clock_run(p_limit integer)
RETURNS TABLE (out_checked integer, out_requeued integer, out_notices integer, out_reviews integer, out_failed integer, out_unjudged integer, out_more boolean, out_busy boolean, out_unjudged_hubs uuid[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  retry_max constant integer := 100;
  progress public.recipient_hold_clock%ROWTYPE;
  retries uuid[];
  fresh uuid[];
  batch uuid[];
  waiting uuid[] := ARRAY[]::uuid[];
  candidate uuid;
  reached uuid;
  stopped boolean := false;
  taken boolean;
  did text[];
  checked integer := 0;
  requeued integer := 0;
  notices integer := 0;
  reviews integer := 0;
  failed integer := 0;
  unjudged integer := 0;
  hubs uuid[];
  unjudged_hubs uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_day_end' THEN
    RAISE EXCEPTION 'the holding area''s clock is the day-end lane''s, and nobody else''s' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'a check of the holding area takes from one to five hundred parcels' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT h.* INTO progress FROM public.recipient_hold_clock AS h WHERE h.id = 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 0, 0, 0, 0, 0, 0, false, true, ARRAY[]::uuid[];
    RETURN;
  END IF;
  retries := progress.retry_order_ids;
  fresh := ARRAY(SELECT x.id FROM melarc.hold_clock_candidates(progress.after_order_id, p_limit, NULL) AS x(id) ORDER BY x.id);
  -- The ones that waited first, then the new page; a parcel in both is turned once.
  batch := retries || ARRAY(SELECT f.id FROM pg_catalog.unnest(fresh) WITH ORDINALITY AS f(id, n) WHERE NOT f.id = ANY (retries) ORDER BY f.n);
  reached := progress.after_order_id;
  FOR i IN 1..pg_catalog.cardinality(batch) LOOP
    candidate := batch[i];
    taken := false;
    BEGIN
      -- The run, then the order, as every writer takes them; a run another holds leaves the parcel for the next check, as an order another holds does.
      IF melarc.try_lock_run_of_order(candidate) THEN
      PERFORM 1 FROM public."order" AS o WHERE o.id = candidate FOR NO KEY UPDATE SKIP LOCKED;
      IF FOUND THEN
        taken := true;
        PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
        PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
        did := melarc.turn_hold_clock(candidate);
        requeued := requeued + CASE WHEN 'REQUEUED' = ANY (did) THEN 1 ELSE 0 END;
        notices := notices + CASE WHEN did && ARRAY['STATUS', 'ASSISTANCE', 'REMINDER'] THEN 1 ELSE 0 END;
        reviews := reviews + CASE WHEN did && ARRAY['REVIEW', 'EXPIRED'] THEN 1 ELSE 0 END;
        unjudged := unjudged + CASE WHEN 'UNJUDGED' = ANY (did) THEN 1 ELSE 0 END;
      END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      -- Counted and left: the next cycle takes it again.
      taken := true;
      failed := failed + 1;
    END;
    IF taken THEN
      checked := checked + 1;
    ELSIF pg_catalog.cardinality(waiting) < retry_max THEN
      waiting := waiting || candidate;
    ELSE
      -- No room to keep it: the place stays before it, and the next check takes it up.
      stopped := true;
      EXIT;
    END IF;
    IF i > pg_catalog.cardinality(retries) THEN
      reached := candidate;
    END IF;
  END LOOP;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  UPDATE public.recipient_hold_clock AS h
     SET after_order_id = CASE WHEN stopped OR pg_catalog.cardinality(fresh) >= p_limit THEN reached END,
         retry_order_ids = waiting,
         cycle_started_at = CASE WHEN progress.after_order_id IS NULL THEN pg_catalog.clock_timestamp() ELSE progress.cycle_started_at END,
         cycle_completed_at = CASE WHEN NOT stopped AND pg_catalog.cardinality(fresh) < p_limit THEN pg_catalog.clock_timestamp() ELSE h.cycle_completed_at END
   WHERE h.id = 1;
  -- The hubs whose held parcels cannot be judged: only a hub whose numbers are unusable is looked into, and only for one parcel.
  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  hubs := ARRAY(SELECT h.id FROM public.hub AS h ORDER BY h.id);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  unjudged_hubs := ARRAY(SELECT x.id FROM pg_catalog.unnest(hubs) AS x(id)
                          WHERE NOT melarc.hold_settings_usable(x.id) AND EXISTS (SELECT 1 FROM melarc.hold_clock_candidates(NULL, 1, x.id)));
  RETURN QUERY SELECT checked, requeued, notices, reviews, failed, unjudged, NOT stopped AND pg_catalog.cardinality(fresh) >= p_limit, false, unjudged_hubs;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.decide_hold_extension(uuid, text, text, boolean) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.decide_hold_extension(uuid, text, text, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.decide_hold_extension(uuid, text, text, boolean) TO melarc_api_runtime;
--> statement-breakpoint
ALTER FUNCTION melarc.turn_hold_clock(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.turn_hold_clock(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.turn_hold_clock(uuid) TO melarc_owner;
--> statement-breakpoint
ALTER FUNCTION melarc.notification_contact_notice() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.notification_contact_notice() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.notification_contact_notice() TO melarc_worker_cap_notification;
--> statement-breakpoint
ALTER FUNCTION melarc.order_contact_exception(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.order_contact_exception(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.order_contact_exception(uuid) TO melarc_api_runtime;
--> statement-breakpoint
ALTER FUNCTION melarc.hold_clock_run(integer) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.hold_clock_run(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.hold_clock_run(integer) TO melarc_worker_cap_delivery_day_end;
