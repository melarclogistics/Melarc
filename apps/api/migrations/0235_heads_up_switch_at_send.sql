-- SLICE-002, Batch 8 item A2 (the Batch 7 review): a heads-up SMS is held by the hub's switch and the zone's at the decision AND at the send; a corridor's days that are not a list of days name no batch day; a zone left unset
-- is told apart from one turned off. Restated from their last definitions (0232) by a script that asserts each anchor. The morning SMS reads neither switch.
CREATE OR REPLACE FUNCTION melarc.service_area_days(p_hub uuid, p_area text) RETURNS text[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  held jsonb;
  days text[];
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  SELECT h.value -> 'days' INTO held FROM public.hub_setting AS h
   WHERE h.hub_id = p_hub AND h.setting_key = 'service_area_base_fee' AND h.scope_ref = p_area AND h.effective_from <= pg_catalog.clock_timestamp()
   ORDER BY h.effective_from DESC, h.version DESC LIMIT 1;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF held IS NULL OR pg_catalog.jsonb_typeof(held) <> 'array' THEN
    RETURN NULL;
  END IF;
  -- A list that is empty or names anything but the seven days is not a calendar: no batch day is read from it.
  IF pg_catalog.jsonb_array_length(held) = 0 OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(held) AS x(value)
       WHERE pg_catalog.jsonb_typeof(x.value) <> 'string' OR NOT ((x.value #>> '{}') = ANY (ARRAY['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN']))) THEN
    RETURN NULL;
  END IF;
  SELECT pg_catalog.array_agg(x.value) INTO days FROM pg_catalog.jsonb_array_elements_text(held) AS x(value);
  RETURN days;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.service_area_days(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.service_area_days(uuid, text) TO melarc_owner;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.heads_up_zone_flags(p_hub uuid) RETURNS TABLE (zone_id uuid, flag jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  RETURN QUERY
    SELECT z.id, f.value FROM public.service_zone AS z
      LEFT JOIN LATERAL (SELECT h.value FROM public.hub_setting AS h
                           WHERE h.hub_id = z.hub_id AND h.setting_key = 'heads_up_sms_zone' AND h.scope_ref = z.code AND h.effective_from <= pg_catalog.clock_timestamp()
                           ORDER BY h.effective_from DESC, h.version DESC LIMIT 1) AS f ON true
     WHERE z.hub_id = p_hub;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.heads_up_zone_flags(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.heads_up_zone_flags(uuid) TO melarc_owner;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.heads_up_blocker(p_order uuid) RETURNS text
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  codes constant text[] := ARRAY['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
  parcel record;
  days text[];
  weekday text;
  phone text;
BEGIN
  SELECT * INTO parcel FROM melarc.delivery_order_rows(ARRAY[p_order]);
  IF NOT FOUND OR parcel.lane IS DISTINCT FROM 'DOORSTEP' THEN
    RETURN 'NOT_DOORSTEP';
  END IF;
  -- THE HUB'S SWITCH AND THE ZONE'S (below): an explicit yes in force now, or nothing is sent. Turned off, never set or not a yes or no all refuse, at the decision and again at the send.
  IF melarc.hold_setting(parcel.responsible_hub_id, 'heads_up_sms_enabled') IS DISTINCT FROM 'true'::jsonb THEN
    RETURN 'SWITCHED_OFF';
  END IF;
  IF parcel.commercial_state IS NULL OR parcel.commercial_state NOT IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE') THEN
    RETURN 'NOT_CLEARED';
  END IF;
  IF parcel.fulfilment_state IS NULL OR parcel.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN
    RETURN 'NOT_AT_THE_HUB';
  END IF;
  IF parcel.committed_date IS NULL OR parcel.committed_date <= melarc.accra_today() THEN
    RETURN 'NOT_A_LATER_DAY';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM melarc.heads_up_zone_flags(parcel.responsible_hub_id) AS f WHERE f.zone_id = parcel.zone_id AND f.flag = 'true'::jsonb) THEN
    RETURN 'ZONE_NOT_ENABLED';
  END IF;
  days := melarc.service_area_days(parcel.responsible_hub_id, parcel.service_area);
  weekday := codes[pg_catalog.date_part('isodow', parcel.committed_date)::integer];
  IF days IS NULL OR days @> ARRAY['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] OR weekday = 'SUN' OR NOT (weekday = ANY (days) OR parcel.off_day_premium) THEN
    RETURN 'NOT_A_BATCH_DAY';
  END IF;
  IF melarc.order_planning_held(parcel.vendor_held, parcel.parcel_held, parcel.dispute_held, parcel.held_through, parcel.committed_date) THEN
    RETURN 'HELD';
  END IF;
  IF parcel.confirmation_state IN ('REFUSED', 'ESCALATED', 'DETAILS_CORRECTION_REQUIRED') THEN
    RETURN 'AWAITS_OPS';
  END IF;
  SELECT o.recipient ->> 'phone' INTO phone FROM public."order" AS o WHERE o.id = p_order;
  IF phone IS NULL OR phone !~ '^\+[1-9][0-9]{6,14}$' THEN
    RETURN 'NO_NUMBER';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
DROP FUNCTION melarc.send_recipient_notices(integer);
--> statement-breakpoint
CREATE FUNCTION melarc.send_recipient_notices(p_limit integer)
RETURNS TABLE (out_morning integer, out_heads_up integer, out_failed integer, out_more boolean, out_unconfigured_hubs uuid[], out_invalid_hubs uuid[], out_unset_zones uuid[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  today date;
  now_time time;
  hub uuid;
  zone_hubs uuid[];
  zones uuid[];
  candidate uuid;
  committed date;
  configured jsonb;
  morning integer := 0;
  heads integer := 0;
  failed integer := 0;
  more boolean := false;
  unconfigured uuid[] := ARRAY[]::uuid[];
  invalid uuid[] := ARRAY[]::uuid[];
  unset_zones uuid[];
  waiting_zones uuid[] := ARRAY[]::uuid[];
  zone_of uuid;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_day_end' THEN
    RAISE EXCEPTION 'the recipient''s texts are decided by the day-end lane, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'a check decides from one to five hundred texts' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  today := melarc.accra_today();
  now_time := (pg_catalog.clock_timestamp() AT TIME ZONE 'Africa/Accra')::time;

  FOR hub IN SELECT DISTINCT r.responsible_hub_id FROM public.delivery_run AS r WHERE r.service_date = today AND r.state = 'DRAFT' ORDER BY 1 LOOP
    configured := melarc.hold_setting(hub, 'delivery_morning_sms_time');
    IF configured IS NULL THEN
      unconfigured := unconfigured || hub;
      CONTINUE;
    END IF;
    IF pg_catalog.jsonb_typeof(configured) <> 'string' OR (configured #>> '{}') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
      invalid := invalid || hub;
      CONTINUE;
    END IF;
    CONTINUE WHEN now_time < (configured #>> '{}')::time OR NOT melarc.service_day_open(hub, today);
    FOR candidate IN
      SELECT s.order_id FROM public.delivery_stop AS s JOIN public.delivery_run AS r ON r.id = s.delivery_run_id
       WHERE r.responsible_hub_id = hub AND r.service_date = today AND r.state = 'DRAFT' AND s.state = 'PENDING' AND s.released_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.recipient_notice AS n WHERE n.order_id = s.order_id AND n.kind = 'DELIVERY_MORNING' AND n.service_date = today)
       ORDER BY s.order_id
    LOOP
      IF morning + heads >= p_limit THEN
        more := true;
        EXIT;
      END IF;
      BEGIN
        -- The order's lock: a removal or a transfer waits, so the parcel is judged as it stays; one another writer holds is the next check's.
        PERFORM 1 FROM public."order" AS o WHERE o.id = candidate FOR NO KEY UPDATE SKIP LOCKED;
        IF FOUND AND melarc.recipient_notice_blocker(candidate, today, false) IS NULL THEN
          IF melarc.write_recipient_notice(candidate, 'DELIVERY_MORNING', today, 'SYSTEM', NULL) IS NOT NULL THEN
            morning := morning + 1;
          END IF;
        END IF;
      EXCEPTION WHEN OTHERS THEN
        failed := failed + 1;
      END;
    END LOOP;
  END LOOP;

  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  SELECT pg_catalog.array_agg(DISTINCT h.hub_id) INTO zone_hubs FROM public.hub_setting AS h WHERE h.setting_key IN ('heads_up_sms_zone', 'heads_up_sms_enabled');
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  FOREACH hub IN ARRAY coalesce(zone_hubs, ARRAY[]::uuid[]) LOOP
    configured := melarc.hold_setting(hub, 'heads_up_sms_enabled');
    IF configured IS NULL THEN
      unconfigured := unconfigured || hub;
      CONTINUE;
    END IF;
    IF pg_catalog.jsonb_typeof(configured) <> 'boolean' THEN
      invalid := invalid || hub;
      CONTINUE;
    END IF;
    CONTINUE WHEN configured = 'false'::jsonb;
    IF EXISTS (SELECT 1 FROM melarc.heads_up_zone_flags(hub) AS f WHERE pg_catalog.jsonb_typeof(f.flag) <> 'boolean') THEN
      invalid := invalid || hub;
    END IF;
    SELECT pg_catalog.array_agg(f.zone_id) INTO zones FROM melarc.heads_up_zone_flags(hub) AS f WHERE f.flag = 'true'::jsonb;
    -- A zone nobody has answered for is not one management turned off: it is told where a parcel waits in it.
    SELECT pg_catalog.array_agg(f.zone_id) INTO unset_zones FROM melarc.heads_up_zone_flags(hub) AS f WHERE f.flag IS NULL;
    CONTINUE WHEN zones IS NULL AND unset_zones IS NULL;
    FOR candidate, zone_of IN
      SELECT w.id, w.zone_id FROM (
        SELECT o.id, (melarc.order_terms_in_force(o.id) -> 'destination_zone_snapshot' ->> 'zone_id')::uuid AS zone_id FROM public."order" AS o
         WHERE o.responsible_hub_id = hub AND o.lane = 'DOORSTEP' AND o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH')
           AND o.commercial_state IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE')
           AND EXISTS (SELECT 1 FROM public.delivery_commitment AS d WHERE d.order_id = o.id AND d.superseded_at IS NULL AND d.committed_date > today)
           AND NOT EXISTS (SELECT 1 FROM public.recipient_notice AS n WHERE n.order_id = o.id AND n.kind = 'HEADS_UP')
        OFFSET 0) AS w
       WHERE w.zone_id = ANY (coalesce(zones, ARRAY[]::uuid[]) || coalesce(unset_zones, ARRAY[]::uuid[]))
       ORDER BY w.id
    LOOP
      IF zone_of = ANY (coalesce(unset_zones, ARRAY[]::uuid[])) THEN
        waiting_zones := waiting_zones || zone_of;
        CONTINUE;
      END IF;
      IF morning + heads >= p_limit THEN
        more := true;
        EXIT;
      END IF;
      BEGIN
        PERFORM 1 FROM public."order" AS o WHERE o.id = candidate FOR NO KEY UPDATE SKIP LOCKED;
        IF FOUND AND melarc.heads_up_blocker(candidate) IS NULL THEN
          SELECT d.committed_date INTO committed FROM public.delivery_commitment AS d WHERE d.order_id = candidate AND d.superseded_at IS NULL ORDER BY d.sequence DESC LIMIT 1;
          IF melarc.write_recipient_notice(candidate, 'HEADS_UP', committed, 'SYSTEM', NULL) IS NOT NULL THEN
            heads := heads + 1;
          END IF;
        END IF;
      EXCEPTION WHEN OTHERS THEN
        failed := failed + 1;
      END;
    END LOOP;
  END LOOP;

  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT morning, heads, failed, more,
    ARRAY(SELECT DISTINCT x FROM pg_catalog.unnest(unconfigured) AS x ORDER BY 1),
    ARRAY(SELECT DISTINCT x FROM pg_catalog.unnest(invalid) AS x ORDER BY 1),
    ARRAY(SELECT DISTINCT x FROM pg_catalog.unnest(waiting_zones) AS x ORDER BY 1);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.send_recipient_notices(integer) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.send_recipient_notices(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.send_recipient_notices(integer) TO melarc_worker_cap_delivery_day_end;
