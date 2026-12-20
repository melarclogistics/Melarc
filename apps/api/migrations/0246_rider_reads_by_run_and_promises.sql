-- THE TWO READS OF A RIDER THAT THE STAFF PAYLOAD REVIEW LEFT AS OBSERVATIONS (SLICE-002, Batch 12, finding B of the independent review of Batch 11), each with a cause of its own and no wider reading of a stop, a run or
-- another rider's parcel:
--   * `listDeliveryCommitments` answered the rider that holds an order's call `NOT_FOUND`, at every stage (a released draft and a dispatched run alike). THE CAUSE: the read is made under the key `delivery.read`, and
--     `melarc.rider_holds_call_for` (the one question "does this rider hold this call") reads the run and the stop through policies that admit a rider under a key of the `dispatch` domain alone, so under any other key
--     the answer is false and the history is told as an order that is not there (`melarc.rider_holds_call` answers true for the same rider and parcel under `dispatch.read` and false under `delivery.read`). The rider's
--     hold is now judged where the function already reads the order, as the system under `delivery_plan` (whose policies read the run and its stops for exactly this), and nothing else of the function changes: the order is
--     still told only to the rider that holds its call, a rider that does not (another rider, one taken off the run, one whose stop was removed, a draft not yet released) is still told `NOT_FOUND`, and the officer who
--     approved a change is still told to no one but an officer. Restated from its last definition, 0221.
--   * `listRecipientConfirmations` narrowed to a run (`delivery_run_id`) answered a rider an empty page while the rider's own list held the calls of its released draft. THE CAUSE: the narrowing was read from `delivery_stop`
--     under the rider's own row-level security, which shows a rider the stops of a run only once it is dispatched (0172: the run is the rider's planning work, read through its own readers, until then), so the stops of a
--     released draft were not there to be found. The contract says the filter narrows to the stops of one run and that a rider reads the calls of a draft released for confirmation, so the two now agree: the narrowing
--     asks `melarc.rider_holds_call_on_run(order, run)`, a boolean that is true only for a rider that holds the call of that order and whose live stop of the order is on that run, assigned to that rider. It answers
--     nothing of a run or a stop to anyone else and says nothing the rider's own read of its draft does not (the item still names no run and no stop until the run is dispatched, 0172 and the contract's text of the item).
-- Nothing is granted, no policy changes, and no table is touched.
CREATE FUNCTION melarc.rider_holds_call_on_run(p_order uuid, p_run uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT melarc.principal_type() IS NOT DISTINCT FROM 'RIDER'
     AND melarc.rider_holds_call(p_order)
     AND EXISTS (
       SELECT 1
         FROM public.delivery_stop AS s
         JOIN public.delivery_run AS r ON r.id = s.delivery_run_id AND r.responsible_hub_id = s.responsible_hub_id
        WHERE s.order_id = p_order AND s.delivery_run_id = p_run AND s.released_at IS NULL
          AND r.assigned_rider_id = melarc.current_rider_id())
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_holds_call_on_run(uuid, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_holds_call_on_run(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_holds_call_on_run(uuid, uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE PROMISES OF AN ORDER, restated from 0221: the rider's hold of the call is judged in the window where the order is read (the system under `delivery_plan`), because the read is made under `delivery.read` and the policies
-- the question reads through admit a rider under the `dispatch` domain alone.
CREATE OR REPLACE FUNCTION melarc.list_delivery_commitments(p_order uuid)
RETURNS TABLE (out_id uuid, out_sequence integer, out_default_date date, out_requested_date date, out_committed_date date, out_reason text, out_party text, out_approved_by uuid,
               out_created_at timestamptz, out_superseded_at timestamptz, out_hub uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  kind text := melarc.principal_type();
  hub uuid;
  holds boolean := false;
BEGIN
  -- A Vendor reads the history of its own orders (customer-safe: the officer who approved a change is not named to it).
  IF kind IS DISTINCT FROM 'STAFF' AND kind IS DISTINCT FROM 'RIDER' AND kind IS DISTINCT FROM 'VENDOR' THEN
    RAISE EXCEPTION 'the promises of a parcel are read by an officer or by the rider that holds its call' USING ERRCODE = '42501';
  END IF;
  IF coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('delivery.read', 'delivery.commitment.revise')
     OR (kind = 'RIDER' AND coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'delivery.read') THEN
    RAISE EXCEPTION 'the promises of a parcel are read under their own key' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.responsible_hub_id INTO hub FROM public."order" AS o WHERE o.id = p_order AND o.lane = 'DOORSTEP'
     AND (kind <> 'VENDOR' OR o.vendor_organization_id = melarc.current_vendor_organization_id());
  -- The rider holds the call, or the order is not there to it: asked here, as the system, for the one rider the session names.
  IF hub IS NOT NULL AND kind = 'RIDER' THEN
    holds := melarc.rider_holds_call_for(p_order, melarc.current_rider_id());
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF hub IS NULL
     OR (kind = 'STAFF' AND NOT (melarc.hub_scope_mode() = 'ALL' OR hub = ANY (melarc.authorized_hub_ids())))
     OR (kind = 'RIDER' AND NOT holds) THEN
    RAISE EXCEPTION 'no such order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_order';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  RETURN QUERY
    SELECT x.id, x.sequence, x.default_date, x.requested_date, x.committed_date, x.change_reason_code, x.requested_by_party, CASE WHEN kind = 'VENDOR' THEN NULL ELSE x.approved_by_staff_id END, x.created_at, x.superseded_at, hub
      FROM public.delivery_commitment AS x WHERE x.order_id = p_order ORDER BY x.sequence;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.list_delivery_commitments(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.list_delivery_commitments(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.list_delivery_commitments(uuid) TO melarc_api_runtime;
