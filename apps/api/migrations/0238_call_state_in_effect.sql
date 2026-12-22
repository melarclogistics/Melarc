-- THE CALL'S STATE IN EFFECT (SLICE-002, Batch 8 A5, the Batch 7 review): a refusal nobody has answered is REFUSED wherever the call is told, whatever a row written before 0230 recorded over it (0231 already holds
-- planning, loading and the search to it). The record is read as the caller reads it (its own policy decides: nothing where it may not) and never rewritten; only both words lift a refusal.
CREATE FUNCTION melarc.call_state_in_effect(p_order uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  recorded text;
BEGIN
  SELECT c.state INTO recorded FROM public.recipient_confirmation AS c WHERE c.order_id = p_order;
  IF recorded IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  IF melarc.refusal_standing(p_order) THEN
    recorded := 'REFUSED';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN recorded;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.call_state_in_effect(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.call_state_in_effect(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.call_state_in_effect(uuid) TO melarc_owner;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.call_state_in_effect(uuid) TO melarc_api_runtime;
--> statement-breakpoint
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
         x.category, CASE WHEN e.refused THEN 'REFUSED' ELSE c.state END, o.fulfilment_state, e.held_since, e.failed_days,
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
        WHEN o.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') AND NOT (o.fulfilment_state = 'ASSIGNED' AND e.refused) THEN NULL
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
CREATE OR REPLACE FUNCTION melarc.call_record_after(p_attempt uuid) RETURNS TABLE (out_state text, out_contact_version uuid)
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
  IF found_order IS NOT NULL AND melarc.refusal_standing(found_order) THEN
    found_state := 'REFUSED';
  END IF;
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
CREATE OR REPLACE FUNCTION melarc.rider_draft_stops(p_run uuid)
RETURNS TABLE (
  id uuid,
  order_id uuid,
  sequence integer,
  state text,
  refined_location_note text,
  skip_reason_code text,
  new_since_release boolean,
  confirmation_state text,
  order_code text,
  sender_name text,
  recipient_name text,
  recipient_phone text,
  destination jsonb,
  zone_name text,
  committed_date date,
  payer_intent text,
  recipient_minor bigint,
  size_class text,
  is_high_value boolean,
  is_serialized_goods boolean,
  parcel_photo_evidence_id uuid,
  visit_group integer
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  released timestamptz;
  hub uuid;
  day date;
  callable boolean;
  calls jsonb;
  stops jsonb;
BEGIN
  SELECT d.released_for_confirmation_at, d.responsible_hub_id, d.service_date INTO released, hub, day FROM melarc.rider_draft_runs() AS d WHERE d.id = p_run;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  callable := released IS NOT NULL AND melarc.service_day_open(hub, day);
  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', s.id, 'order_id', s.order_id, 'sequence', s.sequence, 'state', s.state, 'note', s.refined_location_note,
           'skip', s.skip_snapshot ->> 'reason_code', 'live', s.released_at IS NULL AND s.state <> 'SKIPPED', 'new', released IS NOT NULL AND s.created_at > released))
    INTO stops FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_run;
  -- As the caller: the calls the rider holds (those of a released run alone).
  SELECT pg_catalog.jsonb_object_agg(c.order_id::text, melarc.call_state_in_effect(c.order_id)) INTO calls
    FROM public.recipient_confirmation AS c
   WHERE c.order_id IN (SELECT (x.value ->> 'order_id')::uuid FROM pg_catalog.jsonb_array_elements(coalesce(stops, '[]'::jsonb)) AS x);
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_card', true);
  RETURN QUERY
    SELECT (x.value ->> 'id')::uuid, (x.value ->> 'order_id')::uuid, (x.value ->> 'sequence')::integer, x.value ->> 'state',
           CASE WHEN (x.value ->> 'live')::boolean THEN x.value ->> 'note' END,
           x.value ->> 'skip', (x.value ->> 'new')::boolean, CASE WHEN (x.value ->> 'live')::boolean THEN calls ->> (x.value ->> 'order_id') END,
           o.code, coalesce(v.trading_name, v.legal_name, a.name), o.recipient ->> 'name',
           CASE WHEN callable AND (x.value ->> 'live')::boolean THEN o.recipient ->> 'phone' END,
           terms.place -> 'location', terms.place -> 'destination_zone_snapshot' ->> 'zone_name', commitment.committed_date,
           o.payer_allocation ->> 'payer_intent', (o.payer_allocation ->> 'recipient_minor')::bigint, o.size_class, o.is_high_value,
           o.is_serialized_goods, coalesce(p.door_photo_evidence_id, p.hub_photo_evidence_id),
           -- The stops of one visit, as a number of this run alone: the number it is made of never leaves the database before the release.
           CASE WHEN o.id IS NOT NULL THEN pg_catalog.dense_rank() OVER (ORDER BY melarc.visit_text(o.recipient ->> 'name'), pg_catalog.btrim(coalesce(o.recipient ->> 'phone', '')),
                  melarc.visit_text(terms.place -> 'destination_zone_snapshot' ->> 'zone_name'), melarc.visit_text(terms.place -> 'location' ->> 'address'),
                  melarc.visit_text(terms.place -> 'location' ->> 'landmark'), o.id IS NULL)::integer END
      FROM pg_catalog.jsonb_array_elements(coalesce(stops, '[]'::jsonb)) AS x
      LEFT JOIN public."order" AS o ON o.id = (x.value ->> 'order_id')::uuid AND (x.value ->> 'live')::boolean
      LEFT JOIN LATERAL (SELECT melarc.order_terms_in_force(o.id) AS place) AS terms ON o.id IS NOT NULL
      LEFT JOIN LATERAL (SELECT k.committed_date FROM public.delivery_commitment AS k
                          WHERE k.order_id = o.id AND k.superseded_at IS NULL ORDER BY k.sequence DESC LIMIT 1) AS commitment ON true
      LEFT JOIN public.vendor_organization AS v ON v.id = o.vendor_organization_id
      LEFT JOIN public.ad_hoc_sender AS a ON a.id = o.ad_hoc_sender_id
      LEFT JOIN public.intake_parcel AS p ON p.id = o.intake_parcel_id
     ORDER BY (x.value ->> 'sequence')::integer;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_draft_stops(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_draft_stops(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_draft_stops(uuid) TO melarc_api_runtime;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.decide_location_change(p_order uuid, p_request uuid, p_decision text, p_note text, p_zone uuid) RETURNS TABLE (out_state text, out_blocker text, out_hub uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  hub uuid;
  blocker text;
  asked_decision text;
  found_request boolean;
  state_now text;
  actor uuid := melarc.current_principal_id();
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' THEN
    RAISE EXCEPTION 'a change of place is decided by an officer' USING ERRCODE = '42501';
  END IF;
  IF coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.recipient_confirmation.work' THEN
    RAISE EXCEPTION 'a change of place is decided under the key of the call' USING ERRCODE = '42501';
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('ACCEPT', 'DECLINE') THEN
    RAISE EXCEPTION 'a change of place is accepted or declined' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=decision';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.responsible_hub_id INTO hub FROM public."order" AS o WHERE o.id = p_order AND o.lane = 'DOORSTEP';
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF hub IS NULL OR NOT (melarc.hub_scope_mode() = 'ALL' OR hub = ANY (melarc.authorized_hub_ids())) THEN
    RAISE EXCEPTION 'no such order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_order';
  END IF;
  -- The run of the parcel's draft first, then the order, as every change that may touch a stop.
  PERFORM melarc.lock_run_of_order(p_order);
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  PERFORM 1 FROM public."order" AS o WHERE o.id = p_order FOR UPDATE;
  SELECT r.decision INTO asked_decision FROM public.location_change_request AS r WHERE r.id = p_request AND r.order_id = p_order FOR UPDATE;
  found_request := FOUND;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF NOT found_request THEN
    RAISE EXCEPTION 'no such request of this order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_request';
  END IF;
  IF asked_decision IS NOT NULL THEN
    RAISE EXCEPTION 'the request has been decided already' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_decided';
  END IF;
  IF p_decision = 'ACCEPT' THEN
    blocker := melarc.location_change_blocker(p_order, p_request, p_zone);
    IF blocker IS NOT NULL THEN
      RETURN QUERY SELECT NULL::text, blocker, hub;
      RETURN;
    END IF;
    PERFORM melarc.apply_location_change(p_order, p_request, 'ACCEPTED', 'STAFF', actor, nullif(pg_catalog.btrim(coalesce(p_note, '')), ''));
  ELSE
    IF nullif(pg_catalog.btrim(coalesce(p_note, '')), '') IS NULL THEN
      RAISE EXCEPTION 'a refusal of a request says why' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED', HINT = 'rule=note_required';
    END IF;
    PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'confirmation_reset', true);
    UPDATE public.location_change_request
       SET decision = 'DECLINED', decided_at = pg_catalog.transaction_timestamp(), decided_by_type = 'STAFF', decided_by = actor, decision_note = pg_catalog.btrim(p_note)
     WHERE id = p_request;
    UPDATE public.recipient_confirmation SET state = 'AWAITING_ATTEMPT' WHERE order_id = p_order AND state = 'DETAILS_CORRECTION_REQUIRED';
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  SELECT c.state INTO state_now FROM public.recipient_confirmation AS c WHERE c.order_id = p_order;
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  IF melarc.refusal_standing(p_order) THEN
    state_now := 'REFUSED';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT state_now, NULL::text, hub;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.decide_location_change(uuid, uuid, text, text, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.decide_location_change(uuid, uuid, text, text, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.decide_location_change(uuid, uuid, text, text, uuid) TO melarc_api_runtime;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.carry_facts_rows(p_orders uuid[], p_date date, p_attempts integer, p_gap_minutes integer)
RETURNS TABLE (
  order_id uuid,
  paths text[],
  qualifying_attempt_ids uuid[],
  holds text[],
  rider_confirmed boolean,
  ops_confirmed boolean
)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  WITH current_version AS (
    SELECT DISTINCT ON (v.order_id) v.order_id, v.id
      FROM public.recipient_contact_version AS v
     WHERE v.order_id = ANY (p_orders)
     ORDER BY v.order_id, v.generation DESC
  ),
  call AS (
    SELECT a.id, a.order_id, a.performed_at, a.performed_by_actor_type AS actor, a.pre_dispatch_outcome AS outcome,
           a.reason_snapshot ->> 'reason_code' AS reason,
           (a.performed_at AT TIME ZONE 'Africa/Accra')::date = p_date AS on_day
      FROM public.recipient_contact_attempt AS a
      JOIN current_version AS c ON c.order_id = a.order_id AND c.id = a.contact_version_id
     WHERE a.order_id = ANY (p_orders) AND a.checkpoint = 'PRE_DISPATCH' AND NOT a.superseded
    -- An agreement applied to the version in force counts as a confirmation by the one who made the call, on the day the call was made (Batch 5: no second call).
    UNION ALL
    SELECT a.id, a.order_id, a.performed_at, a.performed_by_actor_type, 'confirmed', NULL, (a.performed_at AT TIME ZONE 'Africa/Accra')::date = p_date
      FROM public.recipient_agreement AS g
      JOIN current_version AS c ON c.order_id = g.order_id AND c.id = g.applied_version_id
      JOIN public.recipient_contact_attempt AS a ON a.id = g.attempt_id
     WHERE g.order_id = ANY (p_orders) AND g.applied_version_id <> g.base_version_id AND NOT a.superseded
  ),
  -- A CONFIRMATION RECORDED BEFORE A REFUSAL WAS LIFTED DOES NOT COUNT: the parcel is called again (the reinstatement's rule, 0231).
  lifted AS (
    SELECT r.order_id, pg_catalog.max(r.reinstated_at) AS at FROM public.recipient_refusal_reinstatement AS r WHERE r.order_id = ANY (p_orders) AND r.reinstated_at IS NOT NULL GROUP BY r.order_id
  ),
  misses AS (
    SELECT call.* FROM call
     WHERE call.on_day AND call.outcome = 'unreachable' AND call.reason IN ('NO_ANSWER', 'NOT_REACHABLE', 'WENT_TO_VOICEMAIL')
  ),
  seen AS (
    SELECT call.order_id,
           pg_catalog.max(call.performed_at) FILTER (WHERE call.outcome = 'confirmed') AS confirmed_at,
           pg_catalog.bool_or(call.outcome <> 'unreachable') AS reached,
           pg_catalog.bool_or(call.actor = 'RIDER' AND call.outcome = 'confirmed' AND call.on_day AND call.performed_at > coalesce(lifted.at, '-infinity'::timestamptz)) AS rider_confirmed,
           pg_catalog.bool_or(call.actor = 'OPS' AND call.outcome = 'confirmed' AND call.performed_at > coalesce(lifted.at, '-infinity'::timestamptz)) AS ops_confirmed,
           pg_catalog.min(call.performed_at) FILTER (WHERE call.actor = 'OPS' AND call.outcome = 'confirmed') AS first_ops_at,
           pg_catalog.array_agg(call.id ORDER BY call.performed_at, call.id) FILTER (WHERE call.actor = 'RIDER' AND call.on_day AND call.reason = 'THIRD_PARTY_ANSWERED') AS third_party
      FROM call
      LEFT JOIN lifted ON lifted.order_id = call.order_id
     GROUP BY call.order_id
  ),
  missed AS (
    SELECT m.order_id,
           pg_catalog.array_agg(m.id ORDER BY m.performed_at, m.id) AS ids,
           pg_catalog.max(m.performed_at) - pg_catalog.min(m.performed_at) AS spread,
           pg_catalog.array_agg(m.id ORDER BY m.performed_at, m.id) FILTER (WHERE m.actor = 'RIDER') AS rider_ids
      FROM misses AS m
     GROUP BY m.order_id
  ),
  after_ops AS (
    SELECT s.order_id,
           pg_catalog.array_agg(m.id ORDER BY m.performed_at, m.id) AS rider_ids,
           pg_catalog.max(m.performed_at) AS last_at
      FROM seen AS s
      JOIN misses AS m ON m.order_id = s.order_id AND m.actor = 'RIDER' AND m.performed_at > s.first_ops_at
     GROUP BY s.order_id
  ),
  ops_before AS (
    SELECT a.order_id, pg_catalog.array_agg(c.id ORDER BY c.performed_at, c.id) AS ids
      FROM after_ops AS a
      JOIN call AS c ON c.order_id = a.order_id AND c.actor = 'OPS' AND c.outcome = 'confirmed' AND c.performed_at < a.last_at
     GROUP BY a.order_id
  ),
  held AS (
    SELECT call.order_id, pg_catalog.array_agg(DISTINCT coalesce(call.reason, pg_catalog.upper(call.outcome))) AS holds
      FROM call
      LEFT JOIN seen ON seen.order_id = call.order_id
     WHERE (seen.confirmed_at IS NULL OR call.performed_at > seen.confirmed_at)
       AND (call.outcome IN ('reschedule', 'address_correction')
            OR call.reason IN ('NUMBER_INCORRECT', 'RECIPIENT_DECLINED')
            OR (call.reason = 'PHONE_SWITCHED_OFF' AND call.on_day))
     GROUP BY call.order_id
  ),
  judged AS (
    SELECT o.id AS order_id,
           coalesce(seen.rider_confirmed, false) AS rider_confirmed,
           coalesce(seen.ops_confirmed, false) AS ops_confirmed,
           ARRAY(SELECT DISTINCT h.h FROM pg_catalog.unnest(coalesce(held.holds, ARRAY[]::text[]) || coalesce(disputes.reasons, ARRAY[]::text[])) AS h(h) ORDER BY h.h) AS holds,
           coalesce(seen.reached, false) = false
             AND p_attempts IS NOT NULL AND p_gap_minutes IS NOT NULL
             AND pg_catalog.cardinality(coalesce(missed.ids, ARRAY[]::uuid[])) >= p_attempts
             AND missed.spread >= pg_catalog.make_interval(mins => p_gap_minutes)
             AND pg_catalog.cardinality(coalesce(missed.rider_ids, ARRAY[]::uuid[])) >= 1 AS nobody_reached,
           pg_catalog.cardinality(coalesce(after_ops.rider_ids, ARRAY[]::uuid[])) >= 1 AS reached_by_ops,
           pg_catalog.cardinality(coalesce(seen.third_party, ARRAY[]::uuid[])) >= 1 AS answered_by_another,
           missed.ids AS missed_ids, after_ops.rider_ids AS after_rider_ids, ops_before.ids AS ops_ids, seen.third_party
      FROM pg_catalog.unnest(p_orders) AS o(id)
      LEFT JOIN seen ON seen.order_id = o.id
      LEFT JOIN missed ON missed.order_id = o.id
      LEFT JOIN after_ops ON after_ops.order_id = o.id
      LEFT JOIN ops_before ON ops_before.order_id = o.id
      LEFT JOIN held ON held.order_id = o.id
      LEFT JOIN melarc.open_disputes(p_orders) AS disputes ON disputes.order_id = o.id
  )
  SELECT j.order_id,
         CASE WHEN j.rider_confirmed OR pg_catalog.cardinality(j.holds) > 0 THEN ARRAY[]::text[]
              ELSE pg_catalog.array_remove(ARRAY[CASE WHEN j.nobody_reached THEN 'NOBODY_REACHED' END,
                                                 CASE WHEN j.reached_by_ops THEN 'REACHED_BY_OPS' END,
                                                 CASE WHEN j.answered_by_another THEN 'THIRD_PARTY_ANSWERED' END], NULL) END,
         CASE WHEN j.rider_confirmed OR pg_catalog.cardinality(j.holds) > 0 THEN ARRAY[]::uuid[]
              ELSE ARRAY(SELECT DISTINCT x.id FROM pg_catalog.unnest(
                     coalesce(CASE WHEN j.nobody_reached THEN j.missed_ids END, ARRAY[]::uuid[])
                     || coalesce(CASE WHEN j.reached_by_ops THEN j.after_rider_ids || j.ops_ids END, ARRAY[]::uuid[])
                     || coalesce(CASE WHEN j.answered_by_another THEN j.third_party END, ARRAY[]::uuid[])) AS x(id) ORDER BY x.id) END,
         j.holds,
         j.rider_confirmed,
         j.ops_confirmed
    FROM judged AS j
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.carry_facts(p_orders uuid[], p_date date)
RETURNS TABLE (
  order_id uuid,
  paths text[],
  qualifying_attempt_ids uuid[],
  holds text[],
  rider_confirmed boolean,
  ops_confirmed boolean
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  visible uuid[];
  attempts integer;
  gap integer;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' AND melarc.principal_type() IS DISTINCT FROM 'RIDER' THEN
    RAISE EXCEPTION 'the facts of a call are read by staff or by the rider who holds it' USING ERRCODE = '42501';
  END IF;
  SELECT pg_catalog.array_agg(c.order_id) INTO visible FROM public.recipient_confirmation AS c WHERE c.order_id = ANY (coalesce(p_orders, ARRAY[]::uuid[]));
  IF visible IS NULL THEN
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  attempts := melarc.company_count('delivery_carry_attempts_required');
  gap := melarc.company_count('delivery_carry_attempt_gap_minutes');
  -- The visible orders were chosen above under the caller's own policy; their day is judged under the planning's capability.
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  RETURN QUERY SELECT * FROM melarc.carry_facts_rows(visible, p_date, attempts, gap);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.carry_facts(uuid[], date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.carry_facts(uuid[], date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.carry_facts(uuid[], date) TO melarc_api_runtime;
