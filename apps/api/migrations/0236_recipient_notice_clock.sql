CREATE TABLE "recipient_notice_clock" (
	"id" integer PRIMARY KEY NOT NULL,
	"morning_service_date" date,
	"morning_after_order_id" uuid,
	"heads_up_after_order_id" uuid,
	CONSTRAINT "recipient_notice_clock_one_row" CHECK ("recipient_notice_clock"."id" = 1)
);
--> statement-breakpoint
-- A CHECK LOOKS AT A PAGE AND KEEPS ITS PLACE (SLICE-002, Batch 8 A3, the Batch 7 review): the cursor's row, as the holding area's, is read and moved by the check alone, under the plan's capability, as the
-- owner; no login holds a privilege on it. The function is restated from its last definition (0235) by a script that asserts each anchor.
ALTER TABLE "recipient_notice_clock" OWNER TO melarc_owner;
--> statement-breakpoint
INSERT INTO "recipient_notice_clock" ("id") VALUES (1);
--> statement-breakpoint
ALTER TABLE "recipient_notice_clock" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "recipient_notice_clock" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "recipient_notice_clock_plan_read" ON "recipient_notice_clock" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_notice_clock_plan_update" ON "recipient_notice_clock" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
DROP FUNCTION melarc.send_recipient_notices(integer);
--> statement-breakpoint
CREATE FUNCTION melarc.send_recipient_notices(p_limit integer)
RETURNS TABLE (out_morning integer, out_heads_up integer, out_failed integer, out_more boolean, out_busy boolean, out_unconfigured_hubs uuid[], out_invalid_hubs uuid[], out_unset_zones uuid[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  today date;
  now_time time;
  hub uuid;
  zone_hubs uuid[];
  zones uuid[] := ARRAY[]::uuid[];
  candidate uuid;
  progress public.recipient_notice_clock%ROWTYPE;
  morning_hubs uuid[] := ARRAY[]::uuid[];
  heads_hubs uuid[] := ARRAY[]::uuid[];
  morning_after uuid;
  heads_after uuid;
  reserve integer;
  share integer;
  examined integer := 0;
  heads_examined integer := 0;
  reached uuid;
  committed date;
  configured jsonb;
  morning integer := 0;
  heads integer := 0;
  failed integer := 0;
  more boolean := false;
  unconfigured uuid[] := ARRAY[]::uuid[];
  invalid uuid[] := ARRAY[]::uuid[];
  unset_zones uuid[] := ARRAY[]::uuid[];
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
  -- ONE CHECK AT A TIME: the place is kept in one row, and another worker's check holds it.
  SELECT c.* INTO progress FROM public.recipient_notice_clock AS c WHERE c.id = 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN QUERY SELECT 0, 0, 0, false, true, ARRAY[]::uuid[], ARRAY[]::uuid[], ARRAY[]::uuid[];
    RETURN;
  END IF;
  today := melarc.accra_today();
  now_time := (pg_catalog.clock_timestamp() AT TIME ZONE 'Africa/Accra')::time;
  morning_after := CASE WHEN progress.morning_service_date = today THEN progress.morning_after_order_id END;
  heads_after := progress.heads_up_after_order_id;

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
    morning_hubs := morning_hubs || hub;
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
    zones := zones || ARRAY(SELECT f.zone_id FROM melarc.heads_up_zone_flags(hub) AS f WHERE f.flag = 'true'::jsonb);
    -- A zone nobody has answered for is not one management turned off: it is told where a parcel waits in it.
    unset_zones := unset_zones || ARRAY(SELECT f.zone_id FROM melarc.heads_up_zone_flags(hub) AS f WHERE f.flag IS NULL);
    heads_hubs := heads_hubs || hub;
  END LOOP;
  IF pg_catalog.cardinality(zones) + pg_catalog.cardinality(unset_zones) = 0 THEN
    heads_hubs := ARRAY[]::uuid[];
  END IF;

  -- A CHECK LOOKS AT NO MORE THAN p_limit PARCELS, whether or not a text is decided for them, and goes on after the last one next time, so that parcels that cannot be told never keep the ones behind them
  -- waiting. The morning's page is first, a quarter of the check is kept for the heads-up where any zone takes one, and each page that reaches the end starts again from the beginning.
  reserve := CASE WHEN pg_catalog.cardinality(heads_hubs) > 0 THEN GREATEST(p_limit / 4, LEAST(p_limit - 1, 1)) ELSE 0 END;
  share := p_limit - reserve;
  FOR candidate IN
    SELECT s.order_id FROM public.delivery_stop AS s JOIN public.delivery_run AS r ON r.id = s.delivery_run_id
     WHERE r.responsible_hub_id = ANY (morning_hubs) AND r.service_date = today AND r.state = 'DRAFT' AND s.state = 'PENDING' AND s.released_at IS NULL
       AND (morning_after IS NULL OR s.order_id > morning_after)
       AND NOT EXISTS (SELECT 1 FROM public.recipient_notice AS n WHERE n.order_id = s.order_id AND n.kind = 'DELIVERY_MORNING' AND n.service_date = today)
     ORDER BY s.order_id
     LIMIT share
  LOOP
    examined := examined + 1;
    reached := candidate;
    BEGIN
      -- The order's lock: a removal or a transfer waits, so the parcel is judged as it stays; one another writer holds is the next cycle's.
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
  morning_after := CASE WHEN examined >= share THEN reached END;
  more := morning_after IS NOT NULL;

  share := p_limit - examined;
  IF pg_catalog.cardinality(heads_hubs) = 0 THEN
    heads_after := NULL;
  ELSIF share <= 0 THEN
    more := true;
  ELSE
    reached := NULL;
    FOR candidate IN
      SELECT o.id FROM public."order" AS o
       WHERE o.responsible_hub_id = ANY (heads_hubs) AND o.lane = 'DOORSTEP' AND o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH')
         AND o.commercial_state IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE')
         AND (heads_after IS NULL OR o.id > heads_after)
         AND EXISTS (SELECT 1 FROM public.delivery_commitment AS d WHERE d.order_id = o.id AND d.superseded_at IS NULL AND d.committed_date > today)
         AND NOT EXISTS (SELECT 1 FROM public.recipient_notice AS n WHERE n.order_id = o.id AND n.kind = 'HEADS_UP')
       ORDER BY o.id
       LIMIT share
    LOOP
      heads_examined := heads_examined + 1;
      reached := candidate;
      BEGIN
        zone_of := (melarc.order_terms_in_force(candidate) -> 'destination_zone_snapshot' ->> 'zone_id')::uuid;
        IF zone_of = ANY (unset_zones) THEN
          waiting_zones := waiting_zones || zone_of;
        ELSIF zone_of = ANY (zones) THEN
          PERFORM 1 FROM public."order" AS o WHERE o.id = candidate FOR NO KEY UPDATE SKIP LOCKED;
          IF FOUND AND melarc.heads_up_blocker(candidate) IS NULL THEN
            SELECT d.committed_date INTO committed FROM public.delivery_commitment AS d WHERE d.order_id = candidate AND d.superseded_at IS NULL ORDER BY d.sequence DESC LIMIT 1;
            IF melarc.write_recipient_notice(candidate, 'HEADS_UP', committed, 'SYSTEM', NULL) IS NOT NULL THEN
              heads := heads + 1;
            END IF;
          END IF;
        END IF;
      EXCEPTION WHEN OTHERS THEN
        failed := failed + 1;
      END;
    END LOOP;
    heads_after := CASE WHEN heads_examined >= share THEN reached END;
    more := more OR heads_after IS NOT NULL;
  END IF;
  UPDATE public.recipient_notice_clock AS c
     SET morning_service_date = today, morning_after_order_id = morning_after, heads_up_after_order_id = heads_after
   WHERE c.id = 1;

  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT morning, heads, failed, more, false,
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
