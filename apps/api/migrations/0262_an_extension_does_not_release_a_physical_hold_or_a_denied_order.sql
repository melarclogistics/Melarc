-- THE ONE EXTENSION IS NOT FOR A PHYSICAL HOLD OR A DENIED ORDER (SLICE-002, the owner's decision 3 of 22 December 2026, which replaces the observation of Batch 14, 04). The Vendor may ask for one seven-day extension of a held parcel,
-- on Senior Ops's approval, within the hold's own deadlines, with its evidence and reason, for a contact that failed, a wrong number awaiting correction, a pending arrangement or a postponement, AND for a refusal or a disputed fee
-- (more time to wait, while the restriction and the duty to escalate stay as they are: an extension reinstates no refusal, settles no fee and releases no custody). It is not for a parcel that is missing, damaged or under a physical
-- investigation (a parcel hold or an open report of the load) or for an order the recipient denied, and that restriction controls whatever other reason the parcel has.
--   * melarc.hold_restriction(order) is the one judgement of it, from the facts: PHYSICAL (an open parcel hold, or an open report of the load naming the order), else ORDER_DENIED (an open dispute whose reason is the order denied), else null.
--   * melarc.hold_extension_terms (restated from 0248, its last definition) asks it right after 'not held', so the offer of the server, the screen that reads the offer and the locked write (melarc.decide_hold_extension, restated
--     from 0248 with its two refusals) say the same thing, with the rules extension_physical_hold and extension_order_denied. An escalation label does not hide the restriction: it is read from the facts.
-- Nothing else moves: one extension for an order, ever; the original anchors of the hold and of the delivery day; the Vendor's agreement; the hold's days not gone; the single grant under the order's lock.
CREATE FUNCTION melarc.hold_restriction(p_order uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM public.parcel_hold AS p WHERE p.order_id = p_order AND p.released_at IS NULL)
      OR EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS q WHERE q.state = 'OPEN' AND q.order_id = p_order) THEN 'PHYSICAL'
    WHEN EXISTS (SELECT 1 FROM melarc.open_disputes(ARRAY[p_order]) AS od WHERE 'ORDER_DENIED' = ANY (od.reasons)) THEN 'ORDER_DENIED'
  END
$$;

--> statement-breakpoint
ALTER FUNCTION melarc.hold_restriction(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.hold_restriction(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.hold_restriction(uuid) TO melarc_owner;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.hold_extension_terms(p_order uuid, p_hub uuid, p_held_since timestamptz, p_state text)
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
  restriction text;
BEGIN
  IF review_days IS NULL OR extension_days IS NULL OR window_days IS NULL THEN
    RETURN QUERY SELECT 'hold_settings'::text, NULL::date, NULL::date, NULL::date, NULL::date, NULL::boolean;
    RETURN;
  END IF;
  IF p_held_since IS NULL OR p_state = 'CONFIRMED' THEN
    RETURN QUERY SELECT 'not_held'::text, NULL::date, NULL::date, NULL::date, NULL::date, NULL::boolean;
    RETURN;
  END IF;
  -- A PARCEL THAT IS MISSING, DAMAGED OR UNDER A PHYSICAL INVESTIGATION, AND AN ORDER THE RECIPIENT DENIED, HAS NO EXTENSION (the owner, 22 December 2026): waiting finds no parcel, mends none and answers no denial. It controls
  -- whatever else the parcel waits for, and it is judged from the facts (never from the label the parcel is shown under), so an escalation never hides it.
  restriction := melarc.hold_restriction(p_order);
  IF restriction IS NOT NULL THEN
    RETURN QUERY SELECT CASE restriction WHEN 'PHYSICAL' THEN 'extension_physical_hold' ELSE 'extension_order_denied' END, NULL::date, NULL::date, NULL::date, NULL::date, NULL::boolean;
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
    WHEN 'extension_physical_hold' THEN
      RAISE EXCEPTION 'an extension does not release a parcel that is missing, damaged or under a physical investigation' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=extension_physical_hold';
    WHEN 'extension_order_denied' THEN
      RAISE EXCEPTION 'an extension does not answer an order the recipient denied' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=extension_order_denied';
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
