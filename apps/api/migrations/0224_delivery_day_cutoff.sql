-- SLICE-002 (D-02-38; the owner's instruction of 16 December 2026: the end of the operating day applies to eligibility at once, whatever the worker is doing). Forward of 0223; restated from their last definitions by the build
-- script, which asserts each anchor. A day that has ended (passed, or today past the hub's `delivery_operating_day_end`; a value that is not a time closes it; a hub with none is judged by the calendar) offers nothing and takes
-- nothing: the ready pool is empty for it, no run is opened on it and nothing is added or moved to a draft of it. Releasing, approving and reopening already asked. No table, column, grant or policy changes.
--> statement-breakpoint
-- THE POOL of an ended day is empty.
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
     WHERE NOT melarc.order_planning_held(r.vendor_held, r.parcel_held, r.dispute_held, r.held_through, p_service_date) AND r.claim_run_id IS NULL;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.ready_pool(date, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.ready_pool(date, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.ready_pool(date, uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- A RUN is not opened on an ended day.
CREATE OR REPLACE FUNCTION melarc.create_delivery_run(
  p_run_id uuid,
  p_code text,
  p_hub uuid,
  p_service_date date,
  p_stop_ids uuid[],
  p_order_ids uuid[]
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  asked integer := pg_catalog.cardinality(p_order_ids);
  plannable integer;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.run.create'
     OR p_hub IS NULL
     OR NOT (melarc.hub_scope_mode() = 'ALL' OR p_hub = ANY (melarc.authorized_hub_ids())) THEN
    RAISE EXCEPTION 'a delivery run is opened by staff at a hub of the key that builds runs' USING ERRCODE = '42501';
  END IF;
  IF asked IS NULL OR asked < 1 OR asked > 64 OR pg_catalog.cardinality(p_stop_ids) IS DISTINCT FROM asked OR p_service_date IS NULL THEN
    RAISE EXCEPTION 'a run takes one to sixty-four orders on one date' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=list';
  END IF;
  IF NOT melarc.service_day_open(p_hub, p_service_date) THEN
    RAISE EXCEPTION 'the operating day of this date has ended' USING ERRCODE = '23514', DETAIL = 'reason=SERVICE_DATE_NOT_PERMITTED', HINT = 'rule=day_ended';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (p_order_ids) ORDER BY o.id FOR NO KEY UPDATE;
  plannable := pg_catalog.cardinality(melarc.plannable_orders(p_order_ids, p_hub, p_service_date));
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF plannable IS DISTINCT FROM asked THEN
    RAISE EXCEPTION 'an order of the run is not one it may take' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_plannable';
  END IF;
  INSERT INTO public.delivery_run (id, code, responsible_hub_id, service_date, created_by)
  VALUES (p_run_id, p_code, p_hub, p_service_date, melarc.current_principal_id())
  ON CONFLICT (code) DO NOTHING;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  INSERT INTO public.delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence, refined_location_note)
  SELECT listed.stop_id, p_run_id, listed.order_id, p_hub, listed.position,
         (SELECT c.refined_location_note FROM public.recipient_confirmation AS c WHERE c.order_id = listed.order_id)
    FROM ROWS FROM (pg_catalog.unnest(p_stop_ids), pg_catalog.unnest(p_order_ids)) WITH ORDINALITY AS listed(stop_id, order_id, position);
  RETURN true;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.create_delivery_run(uuid, text, uuid, date, uuid[], uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.create_delivery_run(uuid, text, uuid, date, uuid[], uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.create_delivery_run(uuid, text, uuid, date, uuid[], uuid[]) TO melarc_api_runtime;
--> statement-breakpoint
-- NOTHING IS ADDED to a draft of an ended day.
CREATE OR REPLACE FUNCTION melarc.add_delivery_stops(p_run uuid, p_stop_ids uuid[], p_order_ids uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  run public.delivery_run%ROWTYPE;
  asked integer := pg_catalog.cardinality(p_order_ids);
  holding integer;
  last_place integer;
  plannable uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.run.create' THEN
    RAISE EXCEPTION 'parcels are added to a run by staff under the key that builds runs' USING ERRCODE = '42501';
  END IF;
  SELECT r.* INTO run FROM public.delivery_run AS r
   WHERE r.id = p_run AND (melarc.hub_scope_mode() = 'ALL' OR r.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such delivery run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  IF run.state <> 'DRAFT' THEN
    RAISE EXCEPTION 'parcels are added to a draft' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_draft';
  END IF;
  IF run.service_date < (pg_catalog.transaction_timestamp() AT TIME ZONE 'Africa/Accra')::date THEN
    RAISE EXCEPTION 'nothing is added to a day that has passed' USING ERRCODE = '23514', DETAIL = 'reason=SERVICE_DATE_NOT_PERMITTED', HINT = 'rule=past';
  END IF;
  IF NOT melarc.service_day_open(run.responsible_hub_id, run.service_date) THEN
    RAISE EXCEPTION 'the operating day of this date has ended' USING ERRCODE = '23514', DETAIL = 'reason=SERVICE_DATE_NOT_PERMITTED', HINT = 'rule=day_ended';
  END IF;
  -- An incident claim (a parcel not recovered, a parcel under a report) is held stock and no place of the run's work: only the pending stops count toward its size.
  SELECT pg_catalog.count(*) INTO holding FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_run AND s.state = 'PENDING' AND s.released_at IS NULL;
  IF asked IS NULL OR asked < 1 OR pg_catalog.cardinality(p_stop_ids) IS DISTINCT FROM asked OR holding + asked > 64 THEN
    RAISE EXCEPTION 'a run holds one to sixty-four parcels' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=list';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (p_order_ids) ORDER BY o.id FOR NO KEY UPDATE;
  plannable := melarc.plannable_orders(p_order_ids, run.responsible_hub_id, run.service_date);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF pg_catalog.cardinality(plannable) IS DISTINCT FROM asked THEN
    RAISE EXCEPTION 'an order of the list is not one the run may take' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_plannable';
  END IF;
  SELECT coalesce(pg_catalog.max(s.sequence), 0) INTO last_place FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_run;
  INSERT INTO public.delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence, refined_location_note)
  SELECT listed.stop_id, p_run, listed.order_id, run.responsible_hub_id, last_place + listed.position,
         (SELECT c.refined_location_note FROM public.recipient_confirmation AS c WHERE c.order_id = listed.order_id)
    FROM ROWS FROM (pg_catalog.unnest(p_stop_ids), pg_catalog.unnest(p_order_ids)) WITH ORDINALITY AS listed(stop_id, order_id, position);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.add_delivery_stops(uuid, uuid[], uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.add_delivery_stops(uuid, uuid[], uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.add_delivery_stops(uuid, uuid[], uuid[]) TO melarc_api_runtime;
--> statement-breakpoint
-- NOTHING IS MOVED to a draft of an ended day.
CREATE OR REPLACE FUNCTION melarc.transfer_delivery_stops(p_source uuid, p_target uuid, p_stop_ids uuid[], p_new_stop_ids uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  source public.delivery_run%ROWTYPE;
  target public.delivery_run%ROWTYPE;
  asked integer := pg_catalog.cardinality(p_stop_ids);
  orders uuid[];
  holding integer;
  last_place integer;
  plannable uuid[];
  instant timestamptz;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.run.create' THEN
    RAISE EXCEPTION 'parcels are moved between runs by staff under the key that builds runs' USING ERRCODE = '42501';
  END IF;
  IF p_source IS NOT DISTINCT FROM p_target THEN
    RAISE EXCEPTION 'a transfer names two runs' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=same_run';
  END IF;
  PERFORM 1 FROM public.delivery_run AS r
    WHERE r.id IN (p_source, p_target) AND (melarc.hub_scope_mode() = 'ALL' OR r.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
    ORDER BY r.id
      FOR UPDATE;
  SELECT r.* INTO source FROM public.delivery_run AS r
   WHERE r.id = p_source AND (melarc.hub_scope_mode() = 'ALL' OR r.responsible_hub_id = ANY (melarc.authorized_hub_ids()));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such delivery run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  SELECT r.* INTO target FROM public.delivery_run AS r
   WHERE r.id = p_target AND (melarc.hub_scope_mode() = 'ALL' OR r.responsible_hub_id = ANY (melarc.authorized_hub_ids()));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such delivery run to move to' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=no_target';
  END IF;
  IF source.responsible_hub_id <> target.responsible_hub_id THEN
    RAISE EXCEPTION 'a parcel moves between drafts of one hub' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=hub_mismatch';
  END IF;
  IF source.state <> 'DRAFT' OR target.state <> 'DRAFT' THEN
    RAISE EXCEPTION 'parcels move between drafts' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_draft';
  END IF;
  IF target.service_date < (pg_catalog.transaction_timestamp() AT TIME ZONE 'Africa/Accra')::date THEN
    RAISE EXCEPTION 'nothing is added to a day that has passed' USING ERRCODE = '23514', DETAIL = 'reason=SERVICE_DATE_NOT_PERMITTED', HINT = 'rule=past';
  END IF;
  IF NOT melarc.service_day_open(target.responsible_hub_id, target.service_date) THEN
    RAISE EXCEPTION 'the operating day of this date has ended' USING ERRCODE = '23514', DETAIL = 'reason=SERVICE_DATE_NOT_PERMITTED', HINT = 'rule=day_ended';
  END IF;
  SELECT pg_catalog.array_agg(s.order_id ORDER BY listed.position) INTO orders
    FROM pg_catalog.unnest(p_stop_ids) WITH ORDINALITY AS listed(id, position)
    JOIN public.delivery_stop AS s ON s.id = listed.id AND s.delivery_run_id = p_source AND s.state = 'PENDING' AND s.released_at IS NULL;
  IF asked IS NULL OR asked < 1 OR pg_catalog.cardinality(p_new_stop_ids) IS DISTINCT FROM asked
     OR coalesce(pg_catalog.cardinality(orders), 0) IS DISTINCT FROM asked
     OR (SELECT pg_catalog.count(DISTINCT x.id) FROM pg_catalog.unnest(p_stop_ids) AS x(id)) IS DISTINCT FROM asked::bigint THEN
    RAISE EXCEPTION 'each stop named is a pending stop of the run, once' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_on_run';
  END IF;
  -- A parcel a report names stays where it is until the report is resolved (A2 of the repairs).
  IF EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS q WHERE q.delivery_run_id = p_source AND q.state = 'OPEN' AND q.order_id = ANY (orders)) THEN
    RAISE EXCEPTION 'a parcel under a report against its load stays on the run until the report is resolved' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=discrepancy_open';
  END IF;
  SELECT pg_catalog.count(*) INTO holding FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_target AND s.state = 'PENDING' AND s.released_at IS NULL;
  IF holding + asked > 64 THEN
    RAISE EXCEPTION 'a run holds one to sixty-four parcels' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=list';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (orders) ORDER BY o.id FOR NO KEY UPDATE;
  plannable := melarc.plannable_orders(orders, target.responsible_hub_id, target.service_date);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF pg_catalog.cardinality(plannable) IS DISTINCT FROM asked THEN
    RAISE EXCEPTION 'a parcel of the list is not one the other run may take' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_plannable';
  END IF;
  instant := pg_catalog.clock_timestamp();
  UPDATE public.delivery_stop
     SET state = 'SKIPPED', released_at = instant,
         skip_snapshot = pg_catalog.jsonb_build_object('reason_code', 'STOP_REMOVED', 'moved_to_run_id', p_target,
                                                       'skipped_by', melarc.current_principal_id(), 'skipped_at', instant)
   WHERE delivery_run_id = p_source AND id = ANY (p_stop_ids);
  SELECT coalesce(pg_catalog.max(s.sequence), 0) INTO last_place FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_target;
  INSERT INTO public.delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence, refined_location_note)
  SELECT listed.stop_id, p_target, listed.order_id, target.responsible_hub_id, last_place + listed.position,
         (SELECT c.refined_location_note FROM public.recipient_confirmation AS c WHERE c.order_id = listed.order_id)
    FROM ROWS FROM (pg_catalog.unnest(p_new_stop_ids), pg_catalog.unnest(orders)) WITH ORDINALITY AS listed(stop_id, order_id, position);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.transfer_delivery_stops(uuid, uuid, uuid[], uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.transfer_delivery_stops(uuid, uuid, uuid[], uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.transfer_delivery_stops(uuid, uuid, uuid[], uuid[]) TO melarc_api_runtime;
