CREATE TABLE "recipient_notice_miss" (
	"order_id" uuid NOT NULL,
	"service_date" date NOT NULL,
	"failed_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "recipient_notice_miss_pkey" PRIMARY KEY("order_id","service_date"),
	CONSTRAINT "recipient_notice_miss_resolved_after" CHECK ("recipient_notice_miss"."resolved_at" IS NULL OR "recipient_notice_miss"."resolved_at" >= "recipient_notice_miss"."failed_at")
);
--> statement-breakpoint
ALTER TABLE "recipient_notice_clock" DROP CONSTRAINT "recipient_notice_clock_failed_bounded";--> statement-breakpoint
ALTER TABLE "recipient_notice_miss" ADD CONSTRAINT "recipient_notice_miss_order_fkey" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipient_notice_clock" DROP COLUMN "morning_failed_order_ids";
--> statement-breakpoint
-- A FAILED DECISION IS KEPT FOR THE PARCEL (SLICE-002, Batch 9, F2 of the Batch 8 review): 0237 kept the day's failures in one array of at most a hundred identifiers and took a parcel out of it BEFORE trying the
-- parcel's lock, so that a parcel whose lock another writer held (the next check's to decide) read as waiting again (DUE) although no check had decided it, and it stopped recording at the hundredth. A failure
-- is now a row for the parcel and its day, written where the decision fails and ended only where a later check decides the parcel (a text, or not eligible), so that a skipped lock or a rollback keeps it and
-- the failures of a day are not bounded by a constant. The check's work is as bounded as before: its page of parcels, and one write for each that fails and one for those it decided. The two functions are
-- restated from their last definition (0237) by a script that asserts each anchor. The table is the owner's, read and written by the check as the system under the plan's capability, and by no login.
ALTER TABLE "recipient_notice_miss" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "recipient_notice_miss" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "recipient_notice_miss" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "recipient_notice_miss_plan_read" ON "recipient_notice_miss" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_notice_miss_plan_insert" ON "recipient_notice_miss" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_notice_miss_plan_update" ON "recipient_notice_miss" FOR UPDATE USING (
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
CREATE OR REPLACE FUNCTION melarc.morning_notice_state(p_order uuid, p_date date) RETURNS TABLE (out_state text, out_reason text, out_at timestamptz)
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  today date := melarc.accra_today();
  notice record;
  message record;
  stop record;
  configured jsonb;
  blocker text;
BEGIN
  SELECT n.id, n.decided_at INTO notice FROM public.recipient_notice AS n WHERE n.order_id = p_order AND n.kind = 'DELIVERY_MORNING' AND n.service_date = p_date;
  IF FOUND THEN
    SELECT m.state, m.suppression_reason, m.outcome_class, m.reserved_at, coalesce(m.delivered_at, m.sent_at, m.created_at) AS at INTO message
      FROM public.outbox AS e JOIN public.notification AS m ON m.outbox_id = e.id AND m.message_kind = 'DELIVERY_MORNING_RECIPIENT'
     WHERE e.event_type = 'delivery.pre_delivery_sms.due' AND e.correlation_id = notice.id::text;
    RETURN QUERY SELECT
      CASE
        WHEN message.state IS NULL OR message.state IN ('QUEUED', 'LEASED', 'RETRYABLE') THEN 'QUEUED'
        WHEN message.state = 'SENT' THEN 'ACCEPTED'
        WHEN message.state = 'DELIVERED' THEN 'DELIVERED'
        WHEN message.state = 'SUPPRESSED' THEN 'SUPPRESSED'
        WHEN message.state = 'EXPIRED' AND message.reserved_at IS NOT NULL THEN 'UNCERTAIN'
        WHEN message.state = 'EXPIRED' THEN 'MISSED'
        WHEN message.outcome_class = 'UNKNOWN' THEN 'UNCERTAIN'
        ELSE 'FAILED'
      END,
      CASE WHEN message.state = 'SUPPRESSED' THEN message.suppression_reason WHEN message.state = 'FAILED' THEN message.outcome_class END,
      coalesce(message.at, notice.decided_at);
    RETURN;
  END IF;
  SELECT r.state, r.responsible_hub_id INTO stop FROM public.delivery_stop AS s JOIN public.delivery_run AS r ON r.id = s.delivery_run_id
   WHERE s.order_id = p_order AND s.released_at IS NULL AND s.state <> 'SKIPPED' AND r.service_date = p_date;
  IF NOT FOUND OR stop.state = 'CANCELLED' THEN
    RETURN;
  END IF;
  IF p_date > today THEN
    RETURN QUERY SELECT 'NOT_DUE'::text, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;
  configured := melarc.hold_setting(stop.responsible_hub_id, 'delivery_morning_sms_time');
  IF configured IS NULL OR pg_catalog.jsonb_typeof(configured) <> 'string' OR (configured #>> '{}') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
    RETURN QUERY SELECT 'NOT_CONFIGURED'::text, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;
  IF p_date = today AND stop.state = 'DRAFT' AND melarc.service_day_open(stop.responsible_hub_id, p_date) THEN
    blocker := melarc.recipient_notice_blocker(p_order, p_date);
    IF blocker IS NOT NULL THEN
      RETURN QUERY SELECT 'BLOCKED'::text, blocker, NULL::timestamptz;
      RETURN;
    END IF;
    IF (pg_catalog.clock_timestamp() AT TIME ZONE 'Africa/Accra')::time < (configured #>> '{}')::time THEN
      RETURN QUERY SELECT 'NOT_DUE'::text, NULL::text, NULL::timestamptz;
      RETURN;
    END IF;
    -- A check that failed to decide this parcel today, and none that has since, is a miss (it stands through a retry that only met the parcel's lock); otherwise it is the day's next check's to decide.
    IF NOT EXISTS (SELECT 1 FROM public.recipient_notice_miss AS m WHERE m.order_id = p_order AND m.service_date = p_date AND m.resolved_at IS NULL) THEN
      RETURN QUERY SELECT 'DUE'::text, NULL::text, NULL::timestamptz;
      RETURN;
    END IF;
  END IF;
  -- The day has ended, the load has been received (no text goes after), or a check failed: no text, and none waits.
  RETURN QUERY SELECT 'MISSED'::text, NULL::text, NULL::timestamptz;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.send_recipient_notices(p_limit integer)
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
  cleared uuid[] := ARRAY[]::uuid[];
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
      -- The order's lock: a removal or a transfer waits, so the parcel is judged as it stays; one another writer holds is the next cycle's, and decides nothing about it: a failure it carries stands.
      PERFORM 1 FROM public."order" AS o WHERE o.id = candidate FOR NO KEY UPDATE SKIP LOCKED;
      IF FOUND THEN
        IF melarc.recipient_notice_blocker(candidate, today) IS NULL THEN
          IF melarc.write_recipient_notice(candidate, 'DELIVERY_MORNING', today, 'SYSTEM', NULL) IS NOT NULL THEN
            morning := morning + 1;
          END IF;
        END IF;
        -- Decided: a text was written or the parcel is not one (a justified end to its eligibility), so a failure of an earlier check no longer stands.
        cleared := cleared || candidate;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      failed := failed + 1;
      -- The failure is the parcel's own and stays until a check decides it: Ops is told it MISSED, however many others failed today.
      INSERT INTO public.recipient_notice_miss (order_id, service_date) VALUES (candidate, today)
        ON CONFLICT (order_id, service_date) DO UPDATE SET failed_at = pg_catalog.clock_timestamp(), resolved_at = NULL;
    END;
  END LOOP;
  IF pg_catalog.cardinality(cleared) > 0 THEN
    UPDATE public.recipient_notice_miss AS m SET resolved_at = pg_catalog.clock_timestamp()
     WHERE m.order_id = ANY (cleared) AND m.service_date = today AND m.resolved_at IS NULL;
  END IF;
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
