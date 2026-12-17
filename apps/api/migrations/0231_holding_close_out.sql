-- THE THIRD REVIEW OF BATCH 6 (17 December 2026), forward from 0230. A parcel whose recipient's refusal stands does not leave, whatever its record says: a row written before 0230 may hold a
-- confirmation recorded over a refusal (an extension had returned it to an ordinary call). Nothing is rewritten; the checks judge the refusal, and the two words send such a parcel back to be called.
-- A REFUSAL STANDING: said by a call about the parcel (a superseded call says nothing) and not yet answered by both words. Read by whoever judges what may leave, under planning's context.
CREATE FUNCTION melarc.refusal_standing(p_order uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.recipient_contact_attempt AS a
     WHERE a.order_id = p_order AND a.checkpoint = 'PRE_DISPATCH' AND NOT a.superseded AND a.reason_snapshot ->> 'reason_code' = 'RECIPIENT_DECLINED'
       AND NOT EXISTS (SELECT 1 FROM public.recipient_refusal_reinstatement AS x WHERE x.attempt_id = a.id AND x.reinstated_at IS NOT NULL))
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.refusal_standing(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.refusal_standing(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.refusal_standing(uuid) TO melarc_owner;
--> statement-breakpoint
-- THE ORDERS PLANNING READS, restated: a standing refusal is what holds them, whatever the record of their call says (the pool, planning, a transfer, the release, the approval and the receipt).
CREATE OR REPLACE FUNCTION melarc.delivery_order_rows(p_ids uuid[])
RETURNS TABLE (
  order_id uuid,
  responsible_hub_id uuid,
  lane text,
  commercial_state text,
  fulfilment_state text,
  committed_date date,
  confirmation_state text,
  vendor_held boolean,
  parcel_held boolean,
  dispute_held boolean,
  held_through date,
  claim_run_id uuid,
  claim_stop_id uuid,
  created_at text,
  zone_id uuid,
  service_area text,
  locality text,
  change_reason_code text,
  commitment_sequence integer,
  off_day_premium boolean
)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT o.id,
         o.responsible_hub_id,
         o.lane,
         o.commercial_state,
         o.fulfilment_state,
         d.committed_date,
         CASE WHEN c.state IS NOT NULL AND melarc.refusal_standing(o.id) THEN 'REFUSED' ELSE c.state END,
         EXISTS (SELECT 1 FROM public.vendor_suspension_hold AS h WHERE h.order_id = o.id AND h.state <> 'RESUMED'),
         EXISTS (SELECT 1 FROM public.parcel_hold AS p WHERE p.order_id = o.id AND p.released_at IS NULL)
           -- A parcel a report names is held while the report is open (A2 of the repairs): out of every pool, planning, transfer, approval and receipt until it is resolved. An unexpected
           -- parcel identified as an order to be ADDED is not held by it: its addition is judged by the checks every addition meets.
           OR EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS q
                       WHERE q.state = 'OPEN' AND (q.order_id = o.id OR (q.identified_order_id = o.id AND q.pending_action IS DISTINCT FROM 'ADD'))),
         dsp.order_id IS NOT NULL,
         (SELECT pg_catalog.max(x.held_through) FROM public.delivery_carry_restriction AS x WHERE x.order_id = o.id),
         s.delivery_run_id,
         s.id,
         pg_catalog.to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') || '+00',
         (zone.snapshot ->> 'zone_id')::uuid,
         zone.snapshot ->> 'service_area',
         zone.snapshot ->> 'alias',
         d.change_reason_code,
         coalesce(d.sequence, 1),
         coalesce(price.kept -> 'components', price.kept) @> '[{"kind": "CORRIDOR_OFF_DAY_FEE"}]'::jsonb
    FROM public."order" AS o
    CROSS JOIN LATERAL (SELECT melarc.order_terms_in_force(o.id) -> 'destination_zone_snapshot' AS snapshot) AS zone
    CROSS JOIN LATERAL (SELECT coalesce((SELECT nullif(t.proposed_terms -> 'price_components_snapshot', 'null'::jsonb)
                                           FROM public.order_terms_change AS t WHERE t.order_id = o.id AND t.state = 'APPROVED'
                                          ORDER BY t.sequence DESC LIMIT 1), o.price_components_snapshot) AS kept) AS price
    LEFT JOIN LATERAL (SELECT x.committed_date, x.change_reason_code, x.sequence FROM public.delivery_commitment AS x
                        WHERE x.order_id = o.id AND x.superseded_at IS NULL ORDER BY x.sequence DESC LIMIT 1) AS d ON true
    LEFT JOIN public.recipient_confirmation AS c ON c.order_id = o.id
    LEFT JOIN melarc.open_disputes(p_ids) AS dsp ON dsp.order_id = o.id
    LEFT JOIN public.delivery_stop AS s ON s.order_id = o.id AND s.released_at IS NULL
   WHERE o.id = ANY (p_ids)
$$;
--> statement-breakpoint
-- THE FACTS OF A LOAD, restated: a refused parcel is carried on no path.
CREATE OR REPLACE FUNCTION melarc.load_parcel_facts(p_run uuid, p_date date)
RETURNS TABLE (
  stop_id uuid, order_id uuid, place integer, lane text, commercial_state text, fulfilment_state text, committed_date date,
  confirmation_state text, contact_version_id uuid, recipient_minor bigint, payer_allocation jsonb, vendor_held boolean, parcel_held boolean,
  payer_pending boolean, terms_pending boolean, intake_open boolean, rider_confirmed boolean, ops_confirmed boolean, paths text[],
  qualifying_ids uuid[], holds text[], rider_confirm_ids uuid[], held_through date
)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  orders uuid[];
  attempts integer;
  gap integer;
BEGIN
  SELECT pg_catalog.array_agg(s.order_id) INTO orders FROM public.delivery_stop AS s
   WHERE s.delivery_run_id = p_run AND s.state = 'PENDING' AND s.released_at IS NULL;
  IF orders IS NULL THEN
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  attempts := melarc.company_count('delivery_carry_attempts_required');
  gap := melarc.company_count('delivery_carry_attempt_gap_minutes');
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  RETURN QUERY
    SELECT s.id, s.order_id, s.sequence, f.lane, f.commercial_state, f.fulfilment_state, f.committed_date, f.confirmation_state, version.id,
           coalesce((o.payer_allocation ->> 'recipient_minor')::bigint, 0), coalesce(o.payer_allocation, '{}'::jsonb), f.vendor_held, f.parcel_held,
           EXISTS (SELECT 1 FROM public.payer_correction AS p WHERE p.order_id = s.order_id AND p.state = 'REQUESTED'),
           EXISTS (SELECT 1 FROM public.order_terms_change AS t WHERE t.order_id = s.order_id AND t.state = 'REQUESTED'),
           EXISTS (SELECT 1 FROM public.pickup_intake AS i WHERE i.id = o.pickup_intake_id AND i.state <> 'CLOSED'),
           coalesce(carry.rider_confirmed, false), coalesce(carry.ops_confirmed, false), CASE WHEN f.confirmation_state IS NOT DISTINCT FROM 'REFUSED' THEN ARRAY[]::text[] ELSE coalesce(carry.paths, ARRAY[]::text[]) END,
           coalesce(carry.qualifying_attempt_ids, ARRAY[]::uuid[]), coalesce(carry.holds, ARRAY[]::text[]),
           ARRAY(SELECT a.id FROM public.recipient_contact_attempt AS a
                  WHERE a.order_id = s.order_id AND NOT a.superseded AND a.checkpoint = 'PRE_DISPATCH' AND a.performed_by_actor_type = 'RIDER'
                    AND (a.performed_at AT TIME ZONE 'Africa/Accra')::date = p_date
                    AND ((a.contact_version_id = version.id AND a.pre_dispatch_outcome = 'confirmed')
                         OR EXISTS (SELECT 1 FROM public.recipient_agreement AS g WHERE g.attempt_id = a.id AND g.applied_version_id = version.id AND g.applied_version_id <> g.base_version_id))
                  ORDER BY a.performed_at, a.id),
           f.held_through
      FROM public.delivery_stop AS s
      JOIN public."order" AS o ON o.id = s.order_id
      LEFT JOIN melarc.delivery_order_rows(orders) AS f ON f.order_id = s.order_id
      LEFT JOIN melarc.carry_facts_rows(orders, p_date, attempts, gap) AS carry ON carry.order_id = s.order_id
      LEFT JOIN LATERAL (SELECT v.id FROM public.recipient_contact_version AS v WHERE v.order_id = s.order_id ORDER BY v.generation DESC LIMIT 1) AS version ON true
     WHERE s.delivery_run_id = p_run AND s.state = 'PENDING' AND s.released_at IS NULL
     ORDER BY s.sequence, s.id;
END
$$;
--> statement-breakpoint
-- THE START, restated: a parcel whose refusal stands does not leave; the load is recalled first.
CREATE OR REPLACE FUNCTION melarc.start_delivery_run(p_run uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  me uuid := melarc.current_rider_id();
  run public.delivery_run%ROWTYPE;
  receipt public.delivery_run_receipt%ROWTYPE;
  failures text[];
  today date;
  orders uuid[];
  departing integer;
  moment timestamptz := pg_catalog.transaction_timestamp();
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'RIDER' OR NOT melarc.holds_run_work_key() THEN
    RAISE EXCEPTION 'a run is started by the rider it is assigned to' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.delivery_run AS r WHERE r.id = p_run AND r.assigned_rider_id = me FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such delivery run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT r.* INTO run FROM public.delivery_run AS r WHERE r.id = p_run;
  IF run.state = 'IN_PROGRESS' THEN
    RAISE EXCEPTION 'the run has started' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_started';
  END IF;
  IF run.state <> 'DISPATCHED' THEN
    RAISE EXCEPTION 'a run is started once its load is received' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_received';
  END IF;
  SELECT x.* INTO receipt FROM public.delivery_run_receipt AS x WHERE x.delivery_run_id = p_run AND x.state = 'ACTIVE' AND x.rider_id = me;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the run holds no receipt of the rider''s' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=no_receipt';
  END IF;
  IF EXISTS (SELECT 1 FROM public.delivery_run_recall AS c WHERE c.delivery_run_id = p_run AND c.state = 'OPEN') THEN
    RAISE EXCEPTION 'a run whose load is being recalled is not started' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=recall_open';
  END IF;
  IF EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS d WHERE d.delivery_run_id = p_run AND d.state = 'OPEN' AND d.receipt_id = receipt.id) THEN
    RAISE EXCEPTION 'a run whose receipt is disputed is not started until the dispute is resolved or the load recalled' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=dispute_open';
  END IF;
  -- The orders that may go out, in identifier order, then the rider's lock (the order of every writer of what is judged): the parcels of the current receipt that were
  -- neither verified back, nor held as not recovered, nor gone already, whose stop is still pending and whose order is still assigned.
  SELECT pg_catalog.array_agg(p.order_id ORDER BY p.order_id) INTO orders
    FROM public.delivery_run_receipt_parcel AS p
    JOIN public.delivery_stop AS s ON s.id = p.stop_id AND s.state = 'PENDING' AND s.released_at IS NULL
   WHERE p.receipt_id = receipt.id AND p.restored_at IS NULL AND p.not_recovered_at IS NULL AND p.departed_at IS NULL;
  PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (coalesce(orders, ARRAY[]::uuid[])) ORDER BY o.id FOR NO KEY UPDATE;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('melarc.delivery_approval.rider:' || me::text, 0));
  -- The day is judged here, after every wait for a lock and before the rider is judged fit: the instant of the decision to depart, never the instant the request arrived (A8 of the repairs).
  today := melarc.accra_today();
  IF run.service_date <> today THEN
    RAISE EXCEPTION 'a run is started on its service date' USING ERRCODE = '23514', DETAIL = 'reason=SERVICE_DATE_NOT_PERMITTED',
      HINT = CASE WHEN run.service_date > today THEN 'rule=service_date_not_reached' ELSE 'rule=service_date_passed' END;
  END IF;
  -- The fourth checkpoint: the rider, its device and its bike, judged again at the moment of the start.
  PERFORM pg_catalog.set_config('melarc.task_capability', 'rider_readiness', true);
  failures := melarc.rider_readiness_rows(me, run.service_date);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  IF pg_catalog.cardinality(failures) > 0 THEN
    RAISE EXCEPTION 'the rider is not ready' USING ERRCODE = '23514',
      DETAIL = CASE WHEN failures && ARRAY['rider_not_active', 'not_checked_in', 'no_device'] THEN 'reason=RIDER_UNAVAILABLE' ELSE 'reason=NO_SERVICEABLE_MOTORCYCLE' END,
      HINT = 'rule=rider_not_ready';
  END IF;
  -- A PARCEL WHOSE RECIPIENT'S REFUSAL STANDS DOES NOT LEAVE: the load is recalled first.
  IF EXISTS (SELECT 1 FROM pg_catalog.unnest(coalesce(orders, ARRAY[]::uuid[])) AS x(id) WHERE melarc.refusal_standing(x.id)) THEN
    RAISE EXCEPTION 'a parcel of the run is refused by its recipient: the load is recalled before the run starts' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=recipient_refused';
  END IF;
  UPDATE public.delivery_run_receipt_parcel AS p SET departed_at = moment
    FROM public."order" AS o
   WHERE p.receipt_id = receipt.id AND p.order_id = ANY (coalesce(orders, ARRAY[]::uuid[])) AND o.id = p.order_id AND o.fulfilment_state = 'ASSIGNED';
  GET DIAGNOSTICS departing = ROW_COUNT;
  IF departing = 0 THEN
    RAISE EXCEPTION 'the run has nothing left to send' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=nothing_to_depart';
  END IF;
  UPDATE public.delivery_run SET state = 'IN_PROGRESS', started_at = moment WHERE id = p_run;
  UPDATE public."order" AS o SET fulfilment_state = 'OUT_FOR_DELIVERY'
    FROM public.delivery_run_receipt_parcel AS p WHERE p.receipt_id = receipt.id AND p.departed_at = moment AND o.id = p.order_id;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN departing;
END
$$;
--> statement-breakpoint
-- THE HELD CANDIDATES, restated: a standing refusal is held wherever the parcel has got to at the hub, or on a load.
CREATE OR REPLACE FUNCTION melarc.held_candidates(p_hubs uuid[]) RETURNS uuid[]
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(pg_catalog.array_agg(o.id), ARRAY[]::uuid[])
    FROM public."order" AS o
    JOIN public.recipient_confirmation AS c ON c.order_id = o.id
   WHERE o.lane = 'DOORSTEP' AND (p_hubs IS NULL OR o.responsible_hub_id = ANY (p_hubs))
     AND ((o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') AND c.state <> 'CONFIRMED'
           AND (c.state <> 'AWAITING_ATTEMPT'
                OR EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS a WHERE a.order_id = o.id AND NOT a.superseded AND a.pre_dispatch_outcome <> 'confirmed')
                OR EXISTS (SELECT 1 FROM public.delivery_commitment AS d WHERE d.order_id = o.id AND d.superseded_at IS NULL AND d.sequence > 1 AND d.committed_date > melarc.accra_today())
                OR EXISTS (SELECT 1 FROM public.recipient_escalation AS x WHERE x.order_id = o.id)))
          OR (o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') AND EXISTS (SELECT 1 FROM melarc.open_disputes(ARRAY[o.id])))
          OR (o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH', 'ASSIGNED') AND melarc.refusal_standing(o.id))
          OR EXISTS (SELECT 1 FROM public.parcel_hold AS p WHERE p.order_id = o.id AND p.released_at IS NULL)
          OR EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS q WHERE q.state = 'OPEN' AND q.order_id = o.id))
$$;
--> statement-breakpoint
-- THE HELD ORDERS, restated: a received parcel whose refusal stands is listed as refused.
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
-- THE TWO WORDS, restated: a confirmation recorded while the refusal stood does not survive its lifting; the parcel is called again.
CREATE OR REPLACE FUNCTION melarc.reinstate_refused_confirmation(p_order uuid, p_party text, p_note text)
RETURNS TABLE (out_hub uuid, out_reinstated boolean, out_recipient_recorded boolean, out_vendor_recorded boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  hub uuid;
  officer uuid;
  episode record;
  kept public.recipient_refusal_reinstatement%ROWTYPE;
  has_sender boolean;
  both_words boolean;
  instant timestamptz := pg_catalog.clock_timestamp();
BEGIN
  hub := melarc.locked_held_order(p_order, 'dispatch.recipient_confirmation.work');
  IF p_party IS NULL OR p_party NOT IN ('RECIPIENT', 'VENDOR') OR nullif(pg_catalog.btrim(coalesce(p_note, '')), '') IS NULL THEN
    RAISE EXCEPTION 'a reinstatement records whose word it is, and what was said' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=party';
  END IF;
  officer := melarc.current_principal_id();
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT e.* INTO episode FROM melarc.hold_episode(p_order) AS e;
  IF NOT coalesce(episode.refused, false) THEN
    RAISE EXCEPTION 'there is no refusal to answer' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_refused';
  END IF;
  INSERT INTO public.recipient_refusal_reinstatement (attempt_id, order_id, responsible_hub_id) VALUES (episode.refused_attempt, p_order, hub) ON CONFLICT (attempt_id) DO NOTHING;
  SELECT x.* INTO kept FROM public.recipient_refusal_reinstatement AS x WHERE x.attempt_id = episode.refused_attempt FOR UPDATE;
  IF p_party = 'RECIPIENT' THEN
    IF kept.recipient_agreed_at IS NOT NULL THEN
      RAISE EXCEPTION 'the recipient''s agreement is recorded already' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_recorded';
    END IF;
    kept.recipient_agreed_at := instant;
    kept.recipient_recorded_by := officer;
    kept.recipient_note := pg_catalog.btrim(p_note);
  ELSE
    IF kept.vendor_confirmed_at IS NOT NULL THEN
      RAISE EXCEPTION 'the sender''s confirmation is recorded already' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_recorded';
    END IF;
    kept.vendor_confirmed_at := instant;
    kept.vendor_recorded_by := officer;
    kept.vendor_note := pg_catalog.btrim(p_note);
  END IF;
  both_words := kept.recipient_agreed_at IS NOT NULL AND kept.vendor_confirmed_at IS NOT NULL;
  UPDATE public.recipient_refusal_reinstatement
     SET recipient_agreed_at = kept.recipient_agreed_at, recipient_recorded_by = kept.recipient_recorded_by, recipient_note = kept.recipient_note,
         vendor_confirmed_at = kept.vendor_confirmed_at, vendor_recorded_by = kept.vendor_recorded_by, vendor_note = kept.vendor_note,
         reinstated_at = CASE WHEN both_words THEN pg_catalog.transaction_timestamp() END
   WHERE attempt_id = kept.attempt_id;
  IF both_words THEN
    UPDATE public.recipient_confirmation SET state = 'AWAITING_ATTEMPT', escalated_at = NULL WHERE order_id = p_order AND state IN ('REFUSED', 'ESCALATED', 'CONFIRMED');
    UPDATE public."order" SET fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' WHERE id = p_order AND fulfilment_state = 'READY_FOR_DISPATCH';
  END IF;
  has_sender := kept.vendor_confirmed_at IS NOT NULL;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT hub, both_words, kept.recipient_agreed_at IS NOT NULL, has_sender;
END
$$;
--> statement-breakpoint
-- THE GUARD OF THE CONFIRMATION, restated: a refusal that stands is not confirmed again either, and the two words may also return a confirmation recorded over the refusal they answer.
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
  IF NEW.state = 'CONFIRMED' OR (NEW.state IS DISTINCT FROM OLD.state AND NEW.state IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER', 'DETAILS_CORRECTION_REQUIRED')) THEN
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
    IF NEW.state = 'AWAITING_ATTEMPT' AND OLD.state IN ('REFUSED', 'ESCALATED', 'CONFIRMED') AND NEW.escalated_at IS NULL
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
-- THE GUARD OF THE ORDER, restated: a ready order goes back to await its recipient also where the two words lift a refusal its confirmation was recorded over.
CREATE OR REPLACE FUNCTION melarc.order_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  intake public.pickup_intake%ROWTYPE;
  parcel public.intake_parcel%ROWTYPE;
  request public.pickup_request%ROWTYPE;
  first_origin jsonb;
  cited uuid[];
  stored integer;
  summed bigint;
  components jsonb;
  change public.order_terms_change%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'an order is never removed' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' THEN
    SELECT * INTO intake FROM public.pickup_intake AS i WHERE i.id = NEW.pickup_intake_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'an order is made for an intake' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO request FROM public.pickup_request AS r WHERE r.id = intake.pickup_request_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'an order is made for the request its intake was opened for' USING ERRCODE = '23514';
    END IF;
    -- The hub, the sender and the moment are the intake's, the request's and the database's, whatever the writer gave.
    NEW.responsible_hub_id := intake.responsible_hub_id;
    NEW.vendor_organization_id := request.vendor_organization_id;
    NEW.ad_hoc_sender_id := request.ad_hoc_sender_id;
    NEW.created_at := pg_catalog.clock_timestamp();
    NEW.version := 1;
    NEW.terms_changes := 0;
    IF NEW.commercial_state IS NOT NULL OR NEW.locked_price_minor IS NOT NULL OR NEW.locked_at IS NOT NULL OR NEW.payer_allocation IS NOT NULL THEN
      RAISE EXCEPTION 'an order is made unfrozen: its price is frozen by a later act of the database, when its parcel has arrived' USING ERRCODE = '23514';
    END IF;
    IF NEW.fulfilment_state <> 'AWAITING_RECIPIENT_CONFIRMATION' OR NEW.delivery_attempt_count <> 0 OR NEW.delivery_date_override IS NOT NULL THEN
      RAISE EXCEPTION 'an order begins at the beginning of its life' USING ERRCODE = '23514';
    END IF;

    -- The parcel and the intake. A checked-in intake's order is made for one of its parcels; a blind-count intake has none.
    IF intake.receiving_mode = 'PHOTO_CHECK_IN' THEN
      IF NEW.intake_parcel_id IS NULL THEN
        RAISE EXCEPTION 'an order of an intake that is checked in against door photos is made for one of its parcels' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=parcel_required';
      END IF;
      SELECT * INTO parcel FROM public.intake_parcel AS p WHERE p.id = NEW.intake_parcel_id AND p.pickup_intake_id = NEW.pickup_intake_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'an order is made for a parcel of its own intake' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=unknown_parcel';
      END IF;
      IF parcel.state = 'VOID' THEN
        RAISE EXCEPTION 'a parcel taken back has no order' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=parcel_void';
      END IF;
      IF parcel.state = 'MISSING' THEN
        RAISE EXCEPTION 'a parcel that is missing is never priced or dispatched' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=parcel_missing';
      END IF;
      IF EXISTS (SELECT 1 FROM public."order" AS o WHERE o.intake_parcel_id = NEW.intake_parcel_id AND o.commercial_state IS DISTINCT FROM 'REVERSED') THEN
        RAISE EXCEPTION 'a parcel has one order' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=parcel_ordered';
      END IF;
      IF parcel.state = 'EXPECTED' AND intake.state <> 'AWAITING_COUNT' THEN
        RAISE EXCEPTION 'an order for a parcel that has not been checked in waits for it while the vendor''s check-in is open' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=check_in_finished';
      END IF;
      IF parcel.state = 'ARRIVED' AND intake.state NOT IN ('READY_FOR_ITEMIZATION', 'ITEMIZING') THEN
        RAISE EXCEPTION 'an order for a parcel that has arrived is made once the vendor''s check-in is finished and cleared' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT',
          HINT = CASE intake.state WHEN 'AWAITING_COUNT' THEN 'rule=check_in_open' WHEN 'RECONCILIATION_REQUIRED' THEN 'rule=reconciliation_open' ELSE 'rule=intake_not_ready' END;
      END IF;
    ELSE
      IF NEW.intake_parcel_id IS NOT NULL THEN
        RAISE EXCEPTION 'an intake that is counted blind has no parcel to make an order for' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=parcel_not_allowed';
      END IF;
      IF intake.state NOT IN ('READY_FOR_ITEMIZATION', 'ITEMIZING') THEN
        RAISE EXCEPTION 'an order is made once the intake is counted and cleared for itemization' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT',
          HINT = CASE intake.state WHEN 'AWAITING_COUNT' THEN 'rule=intake_not_counted' WHEN 'RECONCILIATION_REQUIRED' THEN 'rule=reconciliation_open' ELSE 'rule=intake_not_ready' END;
      END IF;
    END IF;

    PERFORM melarc.order_content_check(NEW, intake.responsible_hub_id);

    -- The origin zone is the request's, resolved once: every order of an intake carries the same (AC-SLICE-001-57).
    SELECT o.origin_zone_snapshot INTO first_origin FROM public."order" AS o WHERE o.pickup_intake_id = NEW.pickup_intake_id ORDER BY o.created_at, o.id LIMIT 1;
    IF FOUND AND first_origin IS DISTINCT FROM NEW.origin_zone_snapshot THEN
      RAISE EXCEPTION 'the origin zone is the request''s, resolved once: every order of an intake carries the same' USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  -- A reversed order is history: it is kept as it was.
  IF OLD.commercial_state = 'REVERSED' THEN
    RAISE EXCEPTION 'a reversed order is history and is kept as it was' USING ERRCODE = '23514';
  END IF;
  -- THE TERMS OF A CONFIRMED ORDER MOVE BY AN APPROVED CHANGE (S1.39g; migration 0129): the counter of the approved changes rises by one, beside the approved change of this very transaction, on the version that was
  -- read, while the order has not been paid for, reserved or dispatched; with it, for a repricing, move the portions of the price in force and the commercial state the gate gives them, and nothing else of the order.
  -- The locked price, its components and every snapshot are never rewritten: what changed is a linked debit or credit, the row of the change.
  IF NEW.terms_changes IS DISTINCT FROM OLD.terms_changes THEN
    IF OLD.locked_at IS NULL OR NEW.terms_changes <> OLD.terms_changes + 1
       OR OLD.commercial_state IS NULL OR OLD.commercial_state NOT IN ('NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED')
       OR OLD.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN
      RAISE EXCEPTION 'the terms of an order change by one approved change at a time, while it has not been paid for, reserved or dispatched' USING ERRCODE = '23514';
    END IF;
    IF (pg_catalog.to_jsonb(NEW) - 'version' - 'terms_changes' - 'payer_allocation' - 'commercial_state') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'terms_changes' - 'payer_allocation' - 'commercial_state') THEN
      RAISE EXCEPTION 'a change of terms moves the counter, the portions and the commercial state of the order and nothing else' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO change FROM public.order_terms_change AS c
     WHERE c.order_id = NEW.id AND c.state = 'APPROVED' AND c.sequence = NEW.terms_changes AND c.decided_at = pg_catalog.transaction_timestamp() AND c.order_version = OLD.version;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the terms of an order change only by a change that was approved in this transaction, on the version that was read' USING ERRCODE = '23514';
    END IF;
    IF NEW.payer_allocation IS DISTINCT FROM change.resulting_allocation OR NEW.commercial_state IS DISTINCT FROM change.resulting_commercial_state THEN
      RAISE EXCEPTION 'the order takes the portions and the commercial state its approved change wrote' USING ERRCODE = '23514';
    END IF;
    IF (NEW.payer_allocation ->> 'sender_minor') IS NULL OR (NEW.payer_allocation ->> 'sender_minor') !~ '^[0-9]+$'
       OR (NEW.payer_allocation ->> 'recipient_minor') IS NULL OR (NEW.payer_allocation ->> 'recipient_minor') !~ '^[0-9]+$'
       OR (NEW.payer_allocation ->> 'sender_minor')::bigint + (NEW.payer_allocation ->> 'recipient_minor')::bigint <> melarc.order_price_in_force(NEW.id) THEN
      RAISE EXCEPTION 'the portions add up to the price in force' USING ERRCODE = '23514';
    END IF;
    IF NEW.commercial_state IS DISTINCT FROM (CASE WHEN (NEW.payer_allocation ->> 'sender_minor')::bigint = 0 THEN 'NO_VENDOR_CHARGE' ELSE 'PAYMENT_REQUIRED' END) THEN
      RAISE EXCEPTION 'the commercial gate is re-run from the portions: zero is NO_VENDOR_CHARGE, above zero is PAYMENT_REQUIRED' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  -- THE REVERSAL OF AN ARRIVAL: the order moves to REVERSED, once, while it is confirmed and has not been paid for, reserved or dispatched, beside the record of the reversal made in this transaction, and nothing else
  -- of it moves.
  IF NEW.commercial_state IS NOT DISTINCT FROM 'REVERSED' THEN
    IF OLD.locked_at IS NULL OR OLD.commercial_state NOT IN ('PRICED', 'NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED') OR NOT melarc.order_reversed_here(NEW.id) THEN
      RAISE EXCEPTION 'an order is reversed only by the reversal of its arrival, while it is confirmed and has not been paid for, reserved or dispatched' USING ERRCODE = '23514';
    END IF;
    IF (pg_catalog.to_jsonb(NEW) - 'version' - 'commercial_state') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'commercial_state') THEN
      RAISE EXCEPTION 'a reversal changes the state of the order and nothing else' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  -- THE CORRECTION OF THE RECIPIENT OF A CONFIRMED ORDER (Run F, D-S7-1; migration 0124): the name, the phone and an address that leaves the zone and the price as they are change while the order has not been paid for,
  -- reserved or dispatched, on the version that was read, beside the record of the correction made in this transaction, and nothing else of the order moves with it. NO ORDER IS PAID FOR, RESERVED OR DISPATCHED YET in this
  -- slice (an order is PRICED, NO_VENDOR_CHARGE or PAYMENT_REQUIRED, and awaits or is ready for dispatch, until a later task moves it): the states are named so that the task that adds one has to decide what a correction
  -- then is, and the guard refuses it until it has.
  IF OLD.locked_at IS NOT NULL AND NEW.recipient IS DISTINCT FROM OLD.recipient THEN
    IF (pg_catalog.to_jsonb(NEW) - 'version' - 'recipient') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'recipient') THEN
      RAISE EXCEPTION 'a correction of the recipient changes the recipient and nothing else' USING ERRCODE = '23514';
    END IF;
    IF OLD.commercial_state IS NULL OR OLD.commercial_state NOT IN ('PRICED', 'NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED')
       OR OLD.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH')
       OR NOT melarc.order_recipient_corrected_here(NEW.id, OLD.version) THEN
      RAISE EXCEPTION 'the recipient of a confirmed order is corrected only while it has not been paid for, reserved or dispatched, on the version that was read, and with the record of the correction' USING ERRCODE = '23514';
    END IF;
    -- THE RECORD IS THE CORRECTION (Run G1, Part 1, item 6): the recipient the order takes is the one the record of this transaction says it became, and the one it leaves is the one that record says it was. A record of
    -- some other change, or of another recipient, beside the update proves nothing: it is a record of what was not done.
    IF NOT EXISTS (
      SELECT 1 FROM public.order_amendment AS a
       WHERE a.order_id = NEW.id AND a.kind = 'RECIPIENT_CORRECTION' AND a.order_version = OLD.version AND a.amended_at = pg_catalog.transaction_timestamp()
         AND a.before = pg_catalog.jsonb_build_object('recipient', OLD.recipient) AND a.after = pg_catalog.jsonb_build_object('recipient', NEW.recipient)
    ) THEN
      RAISE EXCEPTION 'a correction of the recipient moves it from what its record says it was to what its record says it became' USING ERRCODE = '23514';
    END IF;
    -- THE PLACE DOES NOT MOVE IN A CORRECTION: the name, the phone and the text of the address (with its landmark) are what a correction restates; the map link, the coordinates and every other member of the place
    -- the order holds stay as they were, and the zone snapshot never moved (nothing else of the order does, above). A change of where the order goes is a checker's request (S1.39g), not a correction.
    IF (NEW.recipient #- '{name}' #- '{phone}' #- '{phone_as_entered}' #- '{location,address}' #- '{location,landmark}') IS DISTINCT FROM (OLD.recipient #- '{name}' #- '{phone}' #- '{phone_as_entered}' #- '{location,address}' #- '{location,landmark}') THEN
      RAISE EXCEPTION 'a correction of the recipient changes the name, the phone and the text of the address and not the place the order holds' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  -- THE AMENDMENT OF AN ORDER THAT IS NOT CONFIRMED: what the officer transcribed changes only while the price is not frozen, on the version that was read, beside the record of the amendment made in this
  -- transaction; nothing that is not transcribed moves with it, and the content rules are the ones of an order that is made.
  IF melarc.order_editable(NEW) IS DISTINCT FROM melarc.order_editable(OLD) THEN
    IF OLD.locked_at IS NOT NULL OR NEW.locked_at IS NOT NULL OR NEW.commercial_state IS NOT NULL OR NOT melarc.order_amended_here(NEW.id, OLD.version) THEN
      RAISE EXCEPTION 'an order is amended only while its price is not frozen, on the version that was read, and with the record of the amendment' USING ERRCODE = '23514';
    END IF;
    IF melarc.order_fixed(NEW) IS DISTINCT FROM melarc.order_fixed(OLD) THEN
      RAISE EXCEPTION 'an amendment changes what was transcribed and nothing else' USING ERRCODE = '23514';
    END IF;
    PERFORM melarc.order_content_check(NEW, OLD.responsible_hub_id);
    RETURN NEW;
  END IF;
  -- THE START (SLICE-002, task D3; state-machines.md section 9): an assigned order goes out for delivery by the start of the run it is on, as the system under the plan's
  -- capability, beside the receipt parcel of the run's active receipt that this transaction sent out and the run this transaction started, and nothing else of the order
  -- changes with it. The Rider's start is the one writer.
  IF NEW.fulfilment_state IS DISTINCT FROM OLD.fulfilment_state AND OLD.fulfilment_state = 'ASSIGNED' AND NEW.fulfilment_state = 'OUT_FOR_DELIVERY' THEN
    IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
       OR OLD.lane IS DISTINCT FROM 'DOORSTEP'
       OR (pg_catalog.to_jsonb(NEW) - 'version' - 'fulfilment_state') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'fulfilment_state')
       OR NOT EXISTS (SELECT 1 FROM public.delivery_run_receipt_parcel AS x JOIN public.delivery_run_receipt AS y ON y.id = x.receipt_id JOIN public.delivery_run AS r ON r.id = y.delivery_run_id
                       WHERE x.order_id = NEW.id AND y.state = 'ACTIVE' AND x.departed_at = pg_catalog.transaction_timestamp()
                         AND r.state = 'IN_PROGRESS' AND r.started_at = pg_catalog.transaction_timestamp()) THEN
      RAISE EXCEPTION 'an order goes out for delivery by the start of the run it is on and by nothing else' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  -- THE RECALL (SLICE-002, task D2 part 2; state-machines.md section 9, proposed): an assigned order returns to the state it held before the receipt (ready, or awaiting its call for
  -- a parcel Ops carried) once the hub has verified it back, as the system under the plan's capability, beside the receipt parcel this transaction marked restored to that
  -- very state, and nothing else of the order changes with it. A parcel not verified back does not move.
  IF NEW.fulfilment_state IS DISTINCT FROM OLD.fulfilment_state AND OLD.fulfilment_state = 'ASSIGNED'
     AND NEW.fulfilment_state IN ('READY_FOR_DISPATCH', 'AWAITING_RECIPIENT_CONFIRMATION') THEN
    IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
       OR OLD.lane IS DISTINCT FROM 'DOORSTEP'
       OR (pg_catalog.to_jsonb(NEW) - 'version' - 'fulfilment_state') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'fulfilment_state')
       OR NOT EXISTS (SELECT 1 FROM public.delivery_run_receipt_parcel AS x
                       WHERE x.order_id = NEW.id AND x.restored_at = pg_catalog.transaction_timestamp() AND x.restored_to = NEW.fulfilment_state) THEN
      RAISE EXCEPTION 'an order returns from assigned by the recall of its load, once the hub has verified it back, and by nothing else' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  -- THE RECEIPT (SLICE-002, task D2; state-machines.md section 9): an order becomes ASSIGNED, from READY_FOR_DISPATCH or, for a parcel Ops carried, from
  -- AWAITING_RECIPIENT_CONFIRMATION, by the receipt of the load it is in, as the system under the plan's capability, beside the receipt parcel this
  -- transaction wrote for it, and nothing else of the order changes with it.
  IF NEW.fulfilment_state IS DISTINCT FROM OLD.fulfilment_state AND NEW.fulfilment_state = 'ASSIGNED'
     AND OLD.fulfilment_state IN ('READY_FOR_DISPATCH', 'AWAITING_RECIPIENT_CONFIRMATION') THEN
    IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
       OR OLD.lane IS DISTINCT FROM 'DOORSTEP'
       OR (pg_catalog.to_jsonb(NEW) - 'version' - 'fulfilment_state') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'fulfilment_state')
       OR NOT EXISTS (SELECT 1 FROM public.delivery_run_receipt_parcel AS x JOIN public.delivery_run_receipt AS y ON y.id = x.receipt_id
                       WHERE x.order_id = NEW.id AND y.state = 'ACTIVE' AND x.created_at = pg_catalog.transaction_timestamp() AND x.previous_fulfilment_state = OLD.fulfilment_state) THEN
      RAISE EXCEPTION 'an order is assigned by the receipt of the load it is in and by nothing else' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  -- THE CLEARANCE FOR DISPATCH AND THE RETURN FROM IT (SLICE-002, tasks B1 and B4; state-machines.md section 9): a doorstep order moves from
  -- AWAITING_RECIPIENT_CONFIRMATION to READY_FOR_DISPATCH while its recipient's confirmation is CONFIRMED and it is commercially cleared
  -- (CREDIT_RESERVED, PREPAID or NO_VENDOR_CHARGE), and back only beside the version of the facts that changed, with a confirmation that no longer
  -- stands. Nothing else of it moves with either, and no other move of its fulfilment is made yet: each arrives with the operation that makes it.
  IF NEW.fulfilment_state IS DISTINCT FROM OLD.fulfilment_state THEN
    IF OLD.lane IS DISTINCT FROM 'DOORSTEP'
       OR NOT ((OLD.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' AND NEW.fulfilment_state = 'READY_FOR_DISPATCH')
            OR (OLD.fulfilment_state = 'READY_FOR_DISPATCH' AND NEW.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION')) THEN
      RAISE EXCEPTION 'the fulfilment of an order moves by the act that moves it: a doorstep order is cleared for dispatch by its recipient''s confirmation, and no other move is made yet' USING ERRCODE = '23514';
    END IF;
    IF (pg_catalog.to_jsonb(NEW) - 'version' - 'fulfilment_state') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'fulfilment_state') THEN
      RAISE EXCEPTION 'the clearance for dispatch moves the fulfilment of the order and nothing else' USING ERRCODE = '23514';
    END IF;
    IF NEW.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' AND melarc.principal_type() IS NOT DISTINCT FROM 'SYSTEM'
       AND melarc.task_capability() IS NOT DISTINCT FROM 'delivery_plan' THEN
      -- Only beside the two words that lifted a refusal in this transaction, with a confirmation that no longer stands.
      IF NOT EXISTS (SELECT 1 FROM public.recipient_refusal_reinstatement AS x WHERE x.order_id = NEW.id AND x.reinstated_at = pg_catalog.transaction_timestamp())
         OR EXISTS (SELECT 1 FROM public.recipient_confirmation AS c WHERE c.order_id = NEW.id AND c.state = 'CONFIRMED') THEN
        RAISE EXCEPTION 'an order returns to await its recipient only when what the recipient confirmed changed' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' AND melarc.principal_type() IS NOT DISTINCT FROM 'SYSTEM'
       AND melarc.task_capability() IS NOT DISTINCT FROM 'recipient_call' THEN
      -- The delivery-day call that did not confirm (task B6): only beside that call, with a confirmation that no longer stands.
      IF NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS a
                      WHERE a.order_id = NEW.id AND a.pre_dispatch_outcome <> 'confirmed' AND NOT a.superseded
                        AND a.xmin::text = (pg_catalog.pg_current_xact_id()::text::bigint % 4294967296)::text)
         OR EXISTS (SELECT 1 FROM public.recipient_confirmation AS c WHERE c.order_id = NEW.id AND c.state = 'CONFIRMED') THEN
        RAISE EXCEPTION 'an order returns to await its recipient only when what the recipient confirmed changed' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' THEN
      IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'confirmation_reset'
         OR NOT EXISTS (SELECT 1 FROM public.recipient_contact_version AS v WHERE v.order_id = NEW.id AND v.created_at = pg_catalog.transaction_timestamp())
         OR EXISTS (SELECT 1 FROM public.recipient_confirmation AS c WHERE c.order_id = NEW.id AND c.state = 'CONFIRMED') THEN
        RAISE EXCEPTION 'an order returns to await its recipient only when what the recipient confirmed changed' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
    IF OLD.commercial_state IS NULL OR OLD.commercial_state NOT IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE') THEN
      RAISE EXCEPTION 'an order is cleared for dispatch once it is commercially cleared' USING ERRCODE = '23514', DETAIL = 'reason=ORDER_NOT_COMMERCIALLY_CLEARED';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.recipient_confirmation AS c WHERE c.order_id = NEW.id AND c.state = 'CONFIRMED') THEN
      RAISE EXCEPTION 'a doorstep order is cleared for dispatch once its recipient has confirmed' USING ERRCODE = '23514', DETAIL = 'reason=RECIPIENT_NOT_CONFIRMED';
    END IF;
    RETURN NEW;
  END IF;
  -- An update. So far an order takes one change: the freeze of its price. Nothing else about it is moved.
  IF (pg_catalog.to_jsonb(NEW) - 'version' - 'locked_price_minor' - 'locked_at' - 'payer_allocation' - 'commercial_state')
     IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'locked_price_minor' - 'locked_at' - 'payer_allocation' - 'commercial_state') THEN
    RAISE EXCEPTION 'an order is kept as it was: the freeze of its price is the one change it takes so far' USING ERRCODE = '23514';
  END IF;
  IF OLD.locked_at IS NOT NULL THEN
    IF NEW.locked_price_minor IS DISTINCT FROM OLD.locked_price_minor OR NEW.locked_at IS DISTINCT FROM OLD.locked_at THEN
      RAISE EXCEPTION 'a locked price is never rewritten: a correction is a linked adjustment' USING ERRCODE = '23514';
    END IF;
    IF NEW.payer_allocation IS DISTINCT FROM OLD.payer_allocation THEN
      -- The portions of a locked price move only to what a payer correction decided in this very transaction wrote, for this order, with the commercial gate re-run from the new portions: the zero branch first.
      IF NOT EXISTS (
        SELECT 1 FROM public.payer_correction AS c
         WHERE c.order_id = NEW.id AND c.state = 'APPROVED' AND c.decided_at = pg_catalog.transaction_timestamp()
           AND c.resulting_allocation = NEW.payer_allocation AND c.resulting_commercial_state IS NOT DISTINCT FROM NEW.commercial_state
      ) THEN
        RAISE EXCEPTION 'the portions of a locked price change only by a payer correction that was approved' USING ERRCODE = '23514';
      END IF;
      IF OLD.commercial_state IS NULL OR OLD.commercial_state NOT IN ('NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED') THEN
        RAISE EXCEPTION 'the portions of a price that has been paid for or reserved are not corrected here' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_progressed';
      END IF;
      -- THE PAYER DOES NOT MOVE ONCE THE ORDER IS PAST DISPATCH (SLICE-002, task B4; the Product Owner, 14 December 2026): the amount recorded at
      -- the receipt stands, whatever asked for the change.
      IF OLD.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN
        RAISE EXCEPTION 'the portions of an order that has been dispatched are not corrected' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_dispatched';
      END IF;
      IF (NEW.payer_allocation ->> 'sender_minor') IS NULL OR (NEW.payer_allocation ->> 'sender_minor') !~ '^[0-9]+$'
         OR (NEW.payer_allocation ->> 'recipient_minor') IS NULL OR (NEW.payer_allocation ->> 'recipient_minor') !~ '^[0-9]+$'
         OR (NEW.payer_allocation ->> 'sender_minor')::bigint + (NEW.payer_allocation ->> 'recipient_minor')::bigint <> melarc.order_price_in_force(NEW.id) THEN
        RAISE EXCEPTION 'the portions of the price in force add up to it' USING ERRCODE = '23514';
      END IF;
      IF NEW.commercial_state IS DISTINCT FROM (CASE WHEN (NEW.payer_allocation ->> 'sender_minor')::bigint = 0 THEN 'NO_VENDOR_CHARGE' ELSE 'PAYMENT_REQUIRED' END) THEN
        RAISE EXCEPTION 'the commercial gate is re-run from the new portions: zero is NO_VENDOR_CHARGE, above zero is PAYMENT_REQUIRED' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.commercial_state IS DISTINCT FROM OLD.commercial_state THEN
      -- The commercial gate: made once, from PRICED, by the resolved vendor portion alone (zero is tested first and reads nothing of the account), to one of the two outcomes D-12 leaves.
      IF OLD.commercial_state IS DISTINCT FROM 'PRICED' THEN
        RAISE EXCEPTION 'the commercial gate is run once, from PRICED' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=gate_already_run';
      END IF;
      IF (OLD.payer_allocation ->> 'sender_minor')::bigint = 0 THEN
        IF NEW.commercial_state IS DISTINCT FROM 'NO_VENDOR_CHARGE' THEN
          RAISE EXCEPTION 'a resolved vendor portion of zero is NO_VENDOR_CHARGE' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW.commercial_state IS DISTINCT FROM 'PAYMENT_REQUIRED' THEN
        RAISE EXCEPTION 'a vendor portion above zero, with no allowance to reserve it against, is PAYMENT_REQUIRED' USING ERRCODE = '23514';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.locked_price_minor IS NULL THEN
    RETURN NEW;
  END IF;

  -- The freeze.
  SELECT * INTO intake FROM public.pickup_intake AS i WHERE i.id = OLD.pickup_intake_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'an order is frozen for an intake the officer''s hubs show' USING ERRCODE = '23514';
  END IF;
  IF OLD.intake_parcel_id IS NOT NULL THEN
    SELECT * INTO parcel FROM public.intake_parcel AS p WHERE p.id = OLD.intake_parcel_id;
    IF NOT FOUND OR parcel.state <> 'ARRIVED' THEN
      RAISE EXCEPTION 'an order is frozen once its parcel has arrived' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=parcel_not_arrived';
    END IF;
  END IF;
  IF intake.state = 'AWAITING_COUNT' THEN
    RAISE EXCEPTION 'an order is frozen once the vendor''s check-in is finished: a parcel tapped while it is open can still be taken back' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=check_in_open';
  END IF;
  IF NEW.commercial_state IS DISTINCT FROM 'PRICED' THEN
    RAISE EXCEPTION 'a frozen order enters its commercial machine at PRICED' USING ERRCODE = '23514';
  END IF;
  IF NEW.locked_price_minor IS DISTINCT FROM (OLD.price_components_snapshot ->> 'total_minor')::integer THEN
    RAISE EXCEPTION 'the locked price is the price that was calculated' USING ERRCODE = '23514';
  END IF;
  IF (NEW.payer_allocation ->> 'sender_minor') IS NULL OR (NEW.payer_allocation ->> 'sender_minor') !~ '^[0-9]+$'
     OR (NEW.payer_allocation ->> 'recipient_minor') IS NULL OR (NEW.payer_allocation ->> 'recipient_minor') !~ '^[0-9]+$'
     OR (NEW.payer_allocation ->> 'sender_minor')::bigint + (NEW.payer_allocation ->> 'recipient_minor')::bigint <> NEW.locked_price_minor THEN
    RAISE EXCEPTION 'the portions of the locked price add up to it' USING ERRCODE = '23514';
  END IF;
  NEW.locked_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- THE POOL, restated: what a standing refusal holds is not ready.
CREATE OR REPLACE FUNCTION melarc.ready_pool(p_service_date date, p_hub uuid)
RETURNS TABLE (
  order_id uuid,
  responsible_hub_id uuid,
  commercial_state text,
  confirmation_state text,
  created_at text,
  zone_id uuid,
  service_area text,
  locality text,
  change_reason_code text,
  commitment_sequence integer,
  off_day_premium boolean
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  ids uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('dispatch.read', 'dispatch.run.create') THEN
    RAISE EXCEPTION 'the ready pool is read by staff under the key that reads or builds runs' USING ERRCODE = '42501';
  END IF;
  IF p_service_date IS NULL THEN
    RAISE EXCEPTION 'the pool is of one service date' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=service_date';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT pg_catalog.array_agg(o.id) INTO ids
    FROM public."order" AS o
    JOIN public.delivery_commitment AS d ON d.order_id = o.id AND d.superseded_at IS NULL AND d.committed_date = p_service_date
    JOIN public.recipient_confirmation AS c ON c.order_id = o.id AND c.state IN ('AWAITING_ATTEMPT', 'CONFIRMED')
   WHERE o.lane = 'DOORSTEP'
     AND o.commercial_state IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE')
     AND o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH')
     AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
     AND (p_hub IS NULL OR o.responsible_hub_id = p_hub)
     AND melarc.service_day_open(o.responsible_hub_id, p_service_date);
  RETURN QUERY
    SELECT r.order_id, r.responsible_hub_id, r.commercial_state, r.confirmation_state, r.created_at, r.zone_id, r.service_area, r.locality,
           r.change_reason_code, r.commitment_sequence, r.off_day_premium
      FROM melarc.delivery_order_rows(coalesce(ids, ARRAY[]::uuid[])) AS r
     WHERE NOT melarc.order_planning_held(r.vendor_held, r.parcel_held, r.dispute_held, r.held_through, p_service_date) AND r.claim_run_id IS NULL
       AND r.confirmation_state IN ('AWAITING_ATTEMPT', 'CONFIRMED');
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.start_delivery_run(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.start_delivery_run(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.start_delivery_run(uuid) TO melarc_api_runtime;
--> statement-breakpoint
ALTER FUNCTION melarc.reinstate_refused_confirmation(uuid, text, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.reinstate_refused_confirmation(uuid, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.reinstate_refused_confirmation(uuid, text, text) TO melarc_api_runtime;
--> statement-breakpoint
ALTER FUNCTION melarc.ready_pool(date, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.ready_pool(date, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.ready_pool(date, uuid) TO melarc_api_runtime;
