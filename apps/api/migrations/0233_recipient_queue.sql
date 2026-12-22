-- SLICE-002, task B10 (Round 6.2; D-02-55; AC-SLICE-002-74): THE CONFIRMATION QUEUE'S FACTS AND ITS SEARCH. Forward of 0232; nothing earlier is edited.
--
--   * One function answers the facts of every parcel of the officer's hubs before departure (a doorstep order with a call to make or made, awaiting, ready or received, not reversed), and the service derives the
--     five views from them in one place, so that a count cannot disagree with its list. No number leaves it.
--   * The search of the calls answers the parcels of those hubs by a name, a reference or an exact number (every parcel that shares it), for the lookup.
CREATE FUNCTION melarc.recipient_queue_facts(p_hubs uuid[], p_run uuid)
RETURNS TABLE (
  order_id uuid,
  responsible_hub_id uuid,
  vendor_organization_id uuid,
  order_code text,
  recipient_name text,
  zone_name text,
  created_key text,
  confirmation_state text,
  escalated boolean,
  fulfilment_state text,
  committed_date date,
  record_version integer,
  order_version integer,
  delivery_run_id uuid,
  run_state text,
  run_released boolean,
  rider_id uuid,
  held_category text,
  contact_owner text,
  next_step text,
  custody text,
  held_since timestamptz,
  last_reason text,
  disputed boolean,
  carry_due boolean,
  review_flagged boolean,
  instruction_pending boolean,
  rider_confirmed boolean,
  morning_state text,
  morning_reason text,
  notices jsonb,
  portal_access text
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  every_hub boolean;
  hubs uuid[];
  ids uuid[];
  today date;
  attempts integer;
  gap integer;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.read' THEN
    RAISE EXCEPTION 'the calls of a hub are read by staff who read dispatch' USING ERRCODE = '42501';
  END IF;
  -- Only hubs of the grant, whatever is asked for.
  every_hub := melarc.hub_scope_mode() = 'ALL';
  hubs := CASE
            WHEN p_hubs IS NULL THEN CASE WHEN every_hub THEN NULL ELSE melarc.authorized_hub_ids() END
            ELSE ARRAY(SELECT h.id FROM pg_catalog.unnest(p_hubs) AS h(id) WHERE every_hub OR h.id = ANY (melarc.authorized_hub_ids()))
          END;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  attempts := melarc.company_count('delivery_carry_attempts_required');
  gap := melarc.company_count('delivery_carry_attempt_gap_minutes');
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  today := melarc.accra_today();
  SELECT pg_catalog.array_agg(o.id) INTO ids
    FROM public."order" AS o
   WHERE (hubs IS NULL OR o.responsible_hub_id = ANY (hubs))
     AND o.lane = 'DOORSTEP' AND o.commercial_state IS DISTINCT FROM 'REVERSED'
     AND o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH', 'ASSIGNED')
     AND EXISTS (SELECT 1 FROM public.recipient_confirmation AS c WHERE c.order_id = o.id)
     AND (p_run IS NULL OR EXISTS (SELECT 1 FROM public.delivery_stop AS s WHERE s.order_id = o.id AND s.delivery_run_id = p_run AND s.released_at IS NULL));
  IF ids IS NOT NULL THEN
    RETURN QUERY
      SELECT o.id,
             o.responsible_hub_id,
             o.vendor_organization_id,
             o.code,
             o.recipient ->> 'name',
             melarc.order_terms_in_force(o.id) -> 'destination_zone_snapshot' ->> 'zone_name',
             pg_catalog.to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') || '+00',
             f.confirmation_state,
             c.escalated_at IS NOT NULL,
             o.fulfilment_state,
             f.committed_date,
             c.version,
             o.version,
             run.id,
             run.state,
             run.released,
             run.rider,
             held.category,
             held.contact_owner,
             held.next_step,
             held.custody,
             held.held_since,
             held.last_reason,
             EXISTS (SELECT 1 FROM melarc.open_disputes(ARRAY[o.id]) AS d),
             pg_catalog.cardinality(coalesce(carry.paths, ARRAY[]::text[])) > 0 AND f.confirmation_state IS DISTINCT FROM 'REFUSED',
             EXISTS (SELECT 1 FROM public.recipient_hold_follow_up AS u
                      WHERE u.order_id = o.id AND u.purpose = 'DISPATCH_REVIEW' AND (u.recorded_at AT TIME ZONE 'Africa/Accra')::date = today),
             EXISTS (SELECT 1 FROM public.contact_instruction AS i
                      WHERE i.order_id = o.id AND i.applied_at IS NULL AND i.kind IN ('CORRECTED_NUMBER', 'ALTERNATIVE_CONTACT', 'DIRECTIONS_HELPER')
                        AND NOT EXISTS (SELECT 1 FROM public.contact_instruction AS n WHERE n.order_id = i.order_id AND n.kind = i.kind AND (n.recorded_at, n.id) > (i.recorded_at, i.id))),
             coalesce(carry.rider_confirmed, false),
             morning.out_state,
             morning.out_reason,
             coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                         'id', n.id, 'kind', n.kind, 'channels', pg_catalog.to_jsonb(n.channels), 'service_date', n.service_date, 'decided_at', n.decided_at,
                         'current', melarc.contact_notice_current(n.id), 'facts', NULL,
                         'deliveries', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('channel', m.channel, 'state', m.state, 'suppression_reason', m.suppression_reason,
                                                   'outcome_class', m.outcome_class, 'template_version', m.template_version, 'message_kind', m.message_kind, 'parameters', m.parameters) ORDER BY m.channel, m.created_at, m.id)
                                                   FROM public.notification AS m WHERE m.contact_notice_id = n.id), '[]'::jsonb)) ORDER BY n.decided_at, n.id)
                         FROM public.vendor_contact_notice AS n WHERE n.order_id = o.id), '[]'::jsonb),
             CASE WHEN o.vendor_organization_id IS NOT NULL THEN
               (SELECT CASE WHEN pg_catalog.count(*) = 0 THEN 'NO_ACCOUNT' WHEN pg_catalog.count(*) FILTER (WHERE a.status = 'ACTIVE') > 0 THEN 'AVAILABLE' ELSE 'SUSPENDED' END
                  FROM public.vendor_account AS a WHERE a.vendor_organization_id = o.vendor_organization_id)
             END
        FROM pg_catalog.unnest(ids) AS x(id)
        JOIN public."order" AS o ON o.id = x.id
        JOIN public.recipient_confirmation AS c ON c.order_id = o.id
        JOIN melarc.delivery_order_rows(ids) AS f ON f.order_id = o.id
        LEFT JOIN melarc.held_parcel_facts(ids) AS held ON held.order_id = o.id
        LEFT JOIN melarc.carry_facts_rows(ids, today, attempts, gap) AS carry ON carry.order_id = o.id
        LEFT JOIN LATERAL (SELECT r.id, r.state, r.released_for_confirmation_at IS NOT NULL AS released, r.assigned_rider_id AS rider
                             FROM public.delivery_stop AS s JOIN public.delivery_run AS r ON r.id = s.delivery_run_id
                            WHERE s.order_id = o.id AND s.released_at IS NULL AND s.state <> 'SKIPPED' LIMIT 1) AS run ON true
        LEFT JOIN LATERAL melarc.morning_notice_state(o.id, today) AS morning ON true;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.recipient_queue_facts(uuid[], uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recipient_queue_facts(uuid[], uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.recipient_queue_facts(uuid[], uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- WHETHER A VENDOR CAN OPEN ITS PORTAL, for the queue's follow-up (as the exception's read judges it): the status of its accounts and nothing else of them.
CREATE POLICY "vendor_account_queue_read" ON "vendor_account" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- THE SEARCH OF THE CALLS (the lookup's kind): a reference or an exact number matches as written, a name at the start of the name or of any of its words. Every parcel that shares a number is answered.
CREATE FUNCTION melarc.search_recipient_calls(p_code text, p_phone text, p_name_start text, p_name_word text, p_run uuid, p_limit integer)
RETURNS TABLE (order_id uuid, responsible_hub_id uuid, order_code text, recipient_name text, confirmation_state text, committed_date date)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  every_hub boolean;
  hubs uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.read' THEN
    RAISE EXCEPTION 'the calls of a hub are searched by staff who read dispatch' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 50 THEN
    RAISE EXCEPTION 'a search answers from one to fifty parcels' USING ERRCODE = '22023';
  END IF;
  every_hub := melarc.hub_scope_mode() = 'ALL';
  hubs := melarc.authorized_hub_ids();
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  RETURN QUERY
    SELECT o.id, o.responsible_hub_id, o.code, o.recipient ->> 'name',
           CASE WHEN melarc.refusal_standing(o.id) THEN 'REFUSED' ELSE c.state END,
           (SELECT d.committed_date FROM public.delivery_commitment AS d WHERE d.order_id = o.id AND d.superseded_at IS NULL ORDER BY d.sequence DESC LIMIT 1)
      FROM public."order" AS o
      JOIN public.recipient_confirmation AS c ON c.order_id = o.id
     WHERE (every_hub OR o.responsible_hub_id = ANY (hubs))
       AND o.lane = 'DOORSTEP' AND o.commercial_state IS DISTINCT FROM 'REVERSED'
       AND o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH', 'ASSIGNED')
       AND (p_run IS NULL OR EXISTS (SELECT 1 FROM public.delivery_stop AS s WHERE s.order_id = o.id AND s.delivery_run_id = p_run AND s.released_at IS NULL))
       AND CASE
             WHEN p_code IS NOT NULL THEN o.code = p_code
             WHEN p_phone IS NOT NULL THEN o.recipient ->> 'phone' = p_phone
             ELSE o.recipient ->> 'name' ILIKE p_name_start ESCAPE '\' OR o.recipient ->> 'name' ILIKE p_name_word ESCAPE '\'
           END
     ORDER BY o.recipient ->> 'name', o.id
     LIMIT p_limit;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.search_recipient_calls(text, text, text, text, uuid, integer) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.search_recipient_calls(text, text, text, text, uuid, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.search_recipient_calls(text, text, text, text, uuid, integer) TO melarc_api_runtime;
