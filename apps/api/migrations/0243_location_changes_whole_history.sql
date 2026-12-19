-- THE REQUESTS OF A PARCEL ARE LISTED WHOLE (SLICE-002, Batch 11, finding 06 of the independent review of Batch 10). 0221 cut the list at fifty rows, newest first, while the contract promises every request
-- (`listDeliveryLocationChanges`), and the service makes the list's `ETag` and finds the request an officer decides from this same list: a request beyond the fiftieth was neither shown nor part of the version, a change
-- of one left the `ETag` where it was (a decision made on the version before it was accepted), and the one request still waiting could not be decided when it was the oldest (no such request). The cap is taken off
-- and nothing else changes: the order scope bounds the list (a request is made by a call that corrects an address), and the columns, their order, the checks of who reads (an officer of the order's hub, the rider
-- that holds its call), the owner and the grants are those of 0221, whose definition is the last one of the function, restated by a script that asserts each anchor.
CREATE OR REPLACE FUNCTION melarc.list_location_changes(p_order uuid)
RETURNS TABLE (out_id uuid, out_requested_by text, out_recorded_by_type text, out_recorded_at timestamptz, out_original jsonb, out_requested jsonb, out_note text, out_decision text,
               out_decided_at timestamptz, out_decided_by_type text, out_decision_note text, out_attempt uuid, out_agreed_by text, out_route_workable boolean, out_service_date date,
               out_agreement_applied boolean, out_hub uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  kind text := melarc.principal_type();
  hub uuid;
BEGIN
  IF kind IS DISTINCT FROM 'STAFF' AND kind IS DISTINCT FROM 'RIDER' THEN
    RAISE EXCEPTION 'the requests of a parcel are read by an officer or by the rider that holds its call' USING ERRCODE = '42501';
  END IF;
  IF split_part(coalesce(pg_catalog.current_setting('melarc.authorization_key', true), ''), '.', 1) <> 'dispatch' THEN
    RAISE EXCEPTION 'the requests of a parcel are read under a key of the dispatch domain' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.responsible_hub_id INTO hub FROM public."order" AS o WHERE o.id = p_order AND o.lane = 'DOORSTEP';
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF hub IS NULL
     OR (kind = 'STAFF' AND NOT (melarc.hub_scope_mode() = 'ALL' OR hub = ANY (melarc.authorized_hub_ids())))
     OR (kind = 'RIDER' AND NOT melarc.rider_holds_call_for(p_order, melarc.current_rider_id())) THEN
    RAISE EXCEPTION 'no such order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_order';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  RETURN QUERY
    SELECT r.id, r.requested_by, r.recorded_by_actor_type, r.recorded_at, r.original_location, r.requested_location, r.note, r.decision, r.decided_at, r.decided_by_type, r.decision_note,
           a.id, g.agreed_by, g.route_workable, g.service_date, (g.applied_version_id IS NOT NULL), hub
      FROM public.location_change_request AS r
      LEFT JOIN public.recipient_contact_attempt AS a ON a.location_change_request_id = r.id
      LEFT JOIN public.recipient_agreement AS g ON g.attempt_id = a.id
     WHERE r.order_id = p_order
     ORDER BY r.recorded_at DESC, r.id DESC;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.list_location_changes(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.list_location_changes(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.list_location_changes(uuid) TO melarc_api_runtime;
