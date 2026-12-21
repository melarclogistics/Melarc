-- THE ONE EXTENSION, OFFERED BY THE SERVER (SLICE-002, Batch 13, A2 of the second audit). The held parcel's read told the portal two dates, and the portal took "the date limit is there" for "the extension can be granted":
-- the limit exists only once an extension row does, so a first grant was never offered, and an extension that had run out (a row, returned) was offered again although "a parcel takes one extension, ever".
-- The decision is now the database's, once, and the writer and the read both ask it:
--   * melarc.hold_extension_terms(order, hub, held since, state) judges the parcel's facts in the writer's own order (the hold's numbers set, held, a Vendor to agree, no earlier extension, the hold's days not gone)
--     and, where nothing blocks it, says what the grant would change: the hold's review day, the last day a new delivery day may be agreed without it, and the last day with it (kept only where that part is still open).
--   * melarc.decide_hold_extension, restated from 0230 (its last definition), asks it and records exactly what it said; every refusal keeps its message, its reason and its rule.
--   * melarc.hold_extension_offers(ids) is the read of that judgement for a page of the holding area, for the orders of the caller's hubs, under the key that reads dispatch. It decides nothing of the caller's own
--     standing (Senior Ops' tier and the key that works the area are the service's, as they are for the write).
-- Nothing is granted, widened or lifted: an extension still lifts no refusal and settles no dispute, the one-extension rule, the Vendor's agreement and the two anchored deadlines are as they were.
CREATE FUNCTION melarc.hold_extension_terms(p_order uuid, p_hub uuid, p_held_since timestamptz, p_state text)
RETURNS TABLE (blocked_by text, review_deadline date, review_expires_on date, window_limit date, limit_if_granted date, date_relief boolean)
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  review_days integer := melarc.hold_days(p_hub, 'hold_review_days');
  extension_days integer := melarc.hold_days(p_hub, 'hold_extension_days');
  window_days integer := melarc.hold_days(p_hub, 'delivery_reschedule_window_days');
  vendor uuid;
  original date;
  deadline date;
  expires date;
  date_limit date;
  relief boolean;
BEGIN
  IF review_days IS NULL OR extension_days IS NULL OR window_days IS NULL THEN
    RETURN QUERY SELECT 'hold_settings'::text, NULL::date, NULL::date, NULL::date, NULL::date, NULL::boolean;
    RETURN;
  END IF;
  IF p_held_since IS NULL OR p_state = 'CONFIRMED' THEN
    RETURN QUERY SELECT 'not_held'::text, NULL::date, NULL::date, NULL::date, NULL::date, NULL::boolean;
    RETURN;
  END IF;
  -- The extension rests on the Vendor's agreement. Who agrees for an individual sender is not ruled, so none is granted (the safe restriction).
  SELECT o.vendor_organization_id INTO vendor FROM public."order" AS o WHERE o.id = p_order;
  IF vendor IS NULL THEN
    RETURN QUERY SELECT 'extension_needs_vendor'::text, NULL::date, NULL::date, NULL::date, NULL::date, NULL::boolean;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.recipient_hold_extension AS x WHERE x.order_id = p_order) THEN
    RETURN QUERY SELECT 'extension_used'::text, NULL::date, NULL::date, NULL::date, NULL::date, NULL::boolean;
    RETURN;
  END IF;
  deadline := (p_held_since AT TIME ZONE 'Africa/Accra')::date + review_days;
  expires := deadline + extension_days;
  -- EACH LIMIT IS ANCHORED TO ITS OWN DEADLINE: a grant after the hold's own days are gone is refused, as before; an expired date limit is never given.
  IF expires <= melarc.accra_today() THEN
    RETURN QUERY SELECT 'extension_deadline_passed'::text, NULL::date, NULL::date, NULL::date, NULL::date, NULL::boolean;
    RETURN;
  END IF;
  SELECT x.committed_date INTO original FROM public.delivery_commitment AS x WHERE x.order_id = p_order AND x.sequence = 1;
  date_limit := original + window_days + extension_days;
  relief := coalesce(date_limit >= melarc.accra_today(), false);
  RETURN QUERY SELECT NULL::text, deadline, expires, original + window_days, CASE WHEN relief THEN date_limit END, relief;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.hold_extension_terms(uuid, uuid, timestamptz, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.hold_extension_terms(uuid, uuid, timestamptz, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.hold_extension_terms(uuid, uuid, timestamptz, text) TO melarc_owner;
--> statement-breakpoint
-- THE EXTENSION, restated from 0230: the judgement is the terms function's, and what is recorded is what it said.
CREATE OR REPLACE FUNCTION melarc.decide_hold_extension(p_order uuid, p_reason text, p_vendor_agreement text, p_senior boolean)
RETURNS TABLE (out_hub uuid, out_expires_on date, out_original_deadline date, out_late boolean, out_date_limit date)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  hub uuid;
  episode record;
  state_now text;
  terms record;
BEGIN
  hub := melarc.locked_held_order(p_order, 'dispatch.recipient_confirmation.work');
  IF NOT coalesce(p_senior, false) THEN
    RAISE EXCEPTION 'an extension is Senior Ops''s' USING ERRCODE = '23514', DETAIL = 'reason=INSUFFICIENT_AUTHORITY', HINT = 'rule=senior';
  END IF;
  IF nullif(pg_catalog.btrim(coalesce(p_reason, '')), '') IS NULL OR nullif(pg_catalog.btrim(coalesce(p_vendor_agreement, '')), '') IS NULL THEN
    RAISE EXCEPTION 'an extension records the reason and the Vendor''s agreement' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED', HINT = 'rule=note_required';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT e.* INTO episode FROM melarc.hold_episode(p_order) AS e;
  SELECT c.state INTO state_now FROM public.recipient_confirmation AS c WHERE c.order_id = p_order;
  SELECT t.* INTO terms FROM melarc.hold_extension_terms(p_order, hub, episode.held_since, state_now) AS t;
  CASE terms.blocked_by
    WHEN 'hold_settings' THEN
      RAISE EXCEPTION 'the holding area''s numbers are not set for this hub' USING ERRCODE = '23514', DETAIL = 'reason=SETTING_MISSING', HINT = 'rule=hold_settings';
    WHEN 'not_held' THEN
      RAISE EXCEPTION 'an extension is of a held parcel' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_held';
    WHEN 'extension_needs_vendor' THEN
      RAISE EXCEPTION 'an extension rests on a Vendor''s agreement, and this parcel has an individual sender' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=extension_needs_vendor';
    WHEN 'extension_used' THEN
      RAISE EXCEPTION 'a parcel takes one extension, ever' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=extension_used';
    WHEN 'extension_deadline_passed' THEN
      RAISE EXCEPTION 'measured from the original deadline the extension is already over' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=extension_deadline_passed';
    ELSE
      NULL;
  END CASE;
  INSERT INTO public.recipient_hold_extension (order_id, responsible_hub_id, reason, vendor_agreement, approved_by, approved_at, original_deadline, expires_on, late_approval, date_relief, delivery_date_limit)
  VALUES (p_order, hub, pg_catalog.btrim(p_reason), pg_catalog.btrim(p_vendor_agreement), melarc.current_principal_id(), pg_catalog.transaction_timestamp(), terms.review_deadline, terms.review_expires_on,
          melarc.accra_today() > terms.review_deadline, terms.date_relief, terms.limit_if_granted);
  IF state_now = 'ESCALATED' THEN
    -- Back to what the parcel still waits for: a refusal stays a refusal, a change asked for stays asked.
    UPDATE public.recipient_confirmation SET state = melarc.hold_reason_state(p_order), escalated_at = NULL WHERE order_id = p_order;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT hub, terms.review_expires_on, terms.review_deadline, melarc.accra_today() > terms.review_deadline, terms.limit_if_granted;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.decide_hold_extension(uuid, text, text, boolean) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.decide_hold_extension(uuid, text, text, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.decide_hold_extension(uuid, text, text, boolean) TO melarc_api_runtime;
--> statement-breakpoint
-- THE OFFER OF THE ONE EXTENSION for a page of the holding area: the terms function's answer for each order of the caller's hubs (an order it does not reach has none), as the system under the plan's capability,
-- under the key that reads dispatch alone. The caller's own standing is not judged here.
CREATE FUNCTION melarc.hold_extension_offers(p_ids uuid[])
RETURNS TABLE (order_id uuid, blocked_by text, review_on_if_granted date, window_limit date, limit_if_granted date)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  hubs uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.read' THEN
    RAISE EXCEPTION 'the offer of an extension is read by staff under the key that reads dispatch' USING ERRCODE = '42501';
  END IF;
  -- The hubs the caller's key reaches (all of them where the grant says so).
  hubs := CASE WHEN melarc.hub_scope_mode() = 'ALL' THEN NULL ELSE melarc.authorized_hub_ids() END;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  RETURN QUERY
    SELECT o.id, t.blocked_by, t.review_expires_on, t.window_limit, t.limit_if_granted
      FROM public."order" AS o
      JOIN public.recipient_confirmation AS c ON c.order_id = o.id
      CROSS JOIN LATERAL melarc.hold_episode(o.id) AS e
      CROSS JOIN LATERAL melarc.hold_extension_terms(o.id, o.responsible_hub_id, e.held_since, c.state) AS t
     WHERE o.id = ANY (p_ids) AND o.lane = 'DOORSTEP' AND (hubs IS NULL OR o.responsible_hub_id = ANY (hubs));
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.hold_extension_offers(uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.hold_extension_offers(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.hold_extension_offers(uuid[]) TO melarc_owner;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.hold_extension_offers(uuid[]) TO melarc_api_runtime;
