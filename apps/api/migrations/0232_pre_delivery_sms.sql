CREATE TABLE "recipient_notice" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"service_date" date NOT NULL,
	"decided_by_type" text NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "recipient_notice_kind_closed" CHECK ("recipient_notice"."kind" IN ('DELIVERY_MORNING', 'HEADS_UP')),
	CONSTRAINT "recipient_notice_actor_closed" CHECK ("recipient_notice"."decided_by_type" IN ('SYSTEM', 'STAFF')),
	CONSTRAINT "recipient_notice_actor_named" CHECK (("recipient_notice"."decided_by_type" = 'STAFF') = ("recipient_notice"."decided_by" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_suppression_closed";--> statement-breakpoint
ALTER TABLE "recipient_notice" ADD CONSTRAINT "recipient_notice_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recipient_notice_morning_once" ON "recipient_notice" USING btree ("order_id","service_date") WHERE "recipient_notice"."kind" = 'DELIVERY_MORNING';--> statement-breakpoint
CREATE UNIQUE INDEX "recipient_notice_heads_up_once" ON "recipient_notice" USING btree ("order_id") WHERE "recipient_notice"."kind" = 'HEADS_UP';--> statement-breakpoint
CREATE INDEX "recipient_notice_order_idx" ON "recipient_notice" USING btree ("order_id","service_date");--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_suppression_closed" CHECK ("notification"."suppression_reason" IS NULL OR "notification"."suppression_reason" IN ('KILL_SWITCH', 'NUMBER_LIMIT', 'DAY_LIMIT', 'WINDOW_LIMIT', 'DESTINATION_NOT_ALLOWED', 'DESTINATION_REFUSED', 'NO_DESTINATION', 'OVERTAKEN', 'WORDING_NOT_APPROVED', 'CHANNEL_NOT_AVAILABLE', 'AMOUNT_UNRESOLVED', 'LEGAL_BASIS_PENDING'));--> statement-breakpoint
-- SLICE-002, task B8 (R5 section 5.3; D-02-45, D-02-52, D-02-53): THE RECIPIENT'S TEXTS BEFORE DELIVERY. Forward of 0231; nothing earlier is edited.
--
--   * The delivery-morning SMS: decided once for a parcel and a delivery day, for a pending stop of today's draft run (released or not), at a time the hub sets and with no default; an officer may decide it
--     earlier with the same key. The optional heads-up: once for a parcel, received and cleared, promised for a later batch day in a zone management has enabled.
--   * Nothing here holds a number or a word. The notification lane reads them for one send, judged again at that moment (the day, the run, the holds, the number, the recipient's own portion), and sends only words
--     the owner approved. A text is never a confirmation, custody, a collection record or a condition of an approval, a receipt or a start.
--   * The sender's notices are another table: nothing of a recipient's text reaches a Vendor's feed.
ALTER TABLE "recipient_notice" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "recipient_notice" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "recipient_notice" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "recipient_notice_system_delivery_plan" ON "recipient_notice" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_notice_decide_delivery_plan" ON "recipient_notice" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- A policy is evaluated for every role that writes its table, so the API's own inserts into the outbox and the audit must be able to name the notices: it holds SELECT, and no policy admits it to a row.
GRANT SELECT ON "recipient_notice" TO melarc_api_runtime;
--> statement-breakpoint
CREATE POLICY "outbox_insert_recipient_notice" ON "outbox" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
      AND event_type IN ('delivery.pre_delivery_sms.due', 'delivery.heads_up.due') AND aggregate_type = 'PICKUP_REQUEST' AND operation_id = 'recipientNotice'
      AND originating_principal_type = melarc.principal_type() AND originating_principal_id = melarc.reserved_system_actor_id() AND rider_id IS NULL
      AND EXISTS (SELECT 1 FROM public.recipient_notice AS n JOIN public."order" AS o ON o.id = n.order_id JOIN public.pickup_intake AS i ON i.id = o.pickup_intake_id
                   WHERE n.id::text = "outbox"."payload" ->> 'notice' AND i.pickup_request_id = "outbox"."aggregate_id" AND i.responsible_hub_id = "outbox"."responsible_hub_id"
                     AND (n.kind = 'DELIVERY_MORNING') = ("outbox"."event_type" = 'delivery.pre_delivery_sms.due'))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "outbox_recipient_notice_read" ON "outbox" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
      AND event_type IN ('delivery.pre_delivery_sms.due', 'delivery.heads_up.due')
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "notification_recipient_notice_read" ON "notification" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
      AND message_kind IN ('DELIVERY_MORNING_RECIPIENT', 'RECIPIENT_HEADS_UP')
    ELSE false
  END
);
--> statement-breakpoint
-- The system's decision to text a recipient, written with the notice it records. An officer's early send is recorded by the service under the officer's own context.
CREATE POLICY "audit_event_insert_recipient_notice" ON "audit_event" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
      AND event_code IN ('delivery.pre_delivery_sms.requested', 'delivery.heads_up_sms.requested') AND object_type = 'Order' AND actor_id IS NULL AND outcome = 'SUCCEEDED' AND enhanced = false
      AND note IS NULL AND reason_code IS NULL AND before_after IS NULL AND device_context IS NULL AND actor_bundle IS NULL AND vendor_organization_id IS NULL AND approval_id IS NULL
      AND EXISTS (SELECT 1 FROM public.recipient_notice AS n WHERE n.order_id = "audit_event"."object_id" AND n.responsible_hub_id = "audit_event"."responsible_hub_id" AND n.decided_by IS NULL)
    ELSE false
  END
);
--> statement-breakpoint
-- THE DAYS A SERVICE AREA IS SERVED, as the settings name them in force now (nothing where they name none).
CREATE FUNCTION melarc.service_area_days(p_hub uuid, p_area text) RETURNS text[]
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
  SELECT pg_catalog.array_agg(x.value) INTO days FROM pg_catalog.jsonb_array_elements_text(held) AS x(value);
  RETURN days;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.service_area_days(uuid, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.service_area_days(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.service_area_days(uuid, text) TO melarc_owner;
--> statement-breakpoint
-- THE ZONES MANAGEMENT HAS ANSWERED FOR (D-02-52(b)): each zone's flag in force now (`heads_up_sms_zone`, scoped by the zone's code). A zone with no value is not judged. Its administration is SLICE-014's.
CREATE FUNCTION melarc.heads_up_zone_flags(p_hub uuid) RETURNS TABLE (zone_id uuid, flag jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  RETURN QUERY
    SELECT z.id, f.value FROM public.service_zone AS z
      CROSS JOIN LATERAL (SELECT h.value FROM public.hub_setting AS h
                           WHERE h.hub_id = z.hub_id AND h.setting_key = 'heads_up_sms_zone' AND h.scope_ref = z.code AND h.effective_from <= pg_catalog.clock_timestamp()
                           ORDER BY h.effective_from DESC, h.version DESC LIMIT 1) AS f
     WHERE z.hub_id = p_hub;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.heads_up_zone_flags(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.heads_up_zone_flags(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.heads_up_zone_flags(uuid) TO melarc_owner;
--> statement-breakpoint
-- WHAT KEEPS A PARCEL'S MORNING SMS FROM BEING SENT, judged as planning judges it (under the plan's capability): nothing where it may be. Judged when it is decided (a pending stop of today's draft run) and
-- again at the send, where a load received since (the run dispatched, not departed) is still today's delivery. A parcel that is held, refused, waiting on a correction or an escalation, or whose amount waits on a
-- payer correction or a change of terms, is promised nothing.
CREATE FUNCTION melarc.recipient_notice_blocker(p_order uuid, p_date date, p_at_send boolean) RETURNS text
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  parcel record;
  held record;
BEGIN
  SELECT * INTO parcel FROM melarc.delivery_order_rows(ARRAY[p_order]);
  IF NOT FOUND OR parcel.lane IS DISTINCT FROM 'DOORSTEP' THEN
    RETURN 'NOT_DOORSTEP';
  END IF;
  IF parcel.commercial_state IS NULL OR parcel.commercial_state NOT IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE') THEN
    RETURN 'NOT_CLEARED';
  END IF;
  IF parcel.committed_date IS DISTINCT FROM p_date THEN
    RETURN 'NOT_PROMISED_TODAY';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.delivery_stop AS s JOIN public.delivery_run AS r ON r.id = s.delivery_run_id
                  WHERE s.order_id = p_order AND s.released_at IS NULL AND s.state = 'PENDING' AND r.service_date = p_date
                    AND (r.state = 'DRAFT' OR (p_at_send AND r.state = 'DISPATCHED'))) THEN
    RETURN 'NOT_ON_A_RUN';
  END IF;
  IF NOT melarc.service_day_open(parcel.responsible_hub_id, p_date) THEN
    RETURN 'DAY_ENDED';
  END IF;
  IF melarc.order_planning_held(parcel.vendor_held, parcel.parcel_held, parcel.dispute_held, parcel.held_through, p_date) THEN
    RETURN 'HELD';
  END IF;
  IF parcel.confirmation_state IS NULL OR parcel.confirmation_state NOT IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER', 'CONFIRMED') THEN
    RETURN 'AWAITS_OPS';
  END IF;
  SELECT o.recipient ->> 'phone' AS phone, o.payer_allocation ->> 'recipient_minor' AS due INTO held FROM public."order" AS o WHERE o.id = p_order;
  IF held.due IS NULL OR EXISTS (SELECT 1 FROM public.payer_correction AS c WHERE c.order_id = p_order AND c.state = 'REQUESTED')
     OR EXISTS (SELECT 1 FROM public.order_terms_change AS t WHERE t.order_id = p_order AND t.state = 'REQUESTED') THEN
    RETURN 'AMOUNT_UNRESOLVED';
  END IF;
  IF held.phone IS NULL OR held.phone !~ '^\+[1-9][0-9]{6,14}$' THEN
    RETURN 'NO_NUMBER';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.recipient_notice_blocker(uuid, date, boolean) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recipient_notice_blocker(uuid, date, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.recipient_notice_blocker(uuid, date, boolean) TO melarc_owner;
--> statement-breakpoint
-- WHAT KEEPS A PARCEL'S HEADS-UP FROM BEING SENT (D-02-52): received and cleared; promised for a later batch day of a corridor (an area not served every working day), where an agreed premium day is the
-- commitment's own and counts; in a zone management has enabled; held by nothing. A daily area has no batch day, so its zones send none even when enabled (the ambiguous case stays off).
CREATE FUNCTION melarc.heads_up_blocker(p_order uuid) RETURNS text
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
ALTER FUNCTION melarc.heads_up_blocker(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.heads_up_blocker(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.heads_up_blocker(uuid) TO melarc_owner;
--> statement-breakpoint
-- ONE NOTICE AND ITS ENVELOPE, written together or not at all; a second decision of the same key writes nothing and answers nothing. The envelope names the notice alone; the lane reads the rest at the send.
CREATE FUNCTION melarc.write_recipient_notice(p_order uuid, p_kind text, p_date date, p_actor_type text, p_actor uuid) RETURNS uuid
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  request record;
  notice uuid;
BEGIN
  SELECT p.id, p.responsible_hub_id, p.vendor_organization_id INTO request
    FROM public."order" AS o JOIN public.pickup_intake AS i ON i.id = o.pickup_intake_id JOIN public.pickup_request AS p ON p.id = i.pickup_request_id
   WHERE o.id = p_order;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.recipient_notice (id, order_id, responsible_hub_id, kind, service_date, decided_by_type, decided_by)
  VALUES (pg_catalog.uuidv7(), p_order, request.responsible_hub_id, p_kind, p_date, p_actor_type, p_actor)
  ON CONFLICT DO NOTHING
  RETURNING id INTO notice;
  IF notice IS NULL THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type, originating_principal_id, operation_id, correlation_id, payload)
  VALUES (pg_catalog.uuidv7(), CASE p_kind WHEN 'DELIVERY_MORNING' THEN 'delivery.pre_delivery_sms.due' ELSE 'delivery.heads_up.due' END, 'PICKUP_REQUEST', request.id, request.responsible_hub_id,
          request.vendor_organization_id, 'SYSTEM', melarc.reserved_system_actor_id(), 'recipientNotice', notice::text, pg_catalog.jsonb_build_object('notice', notice));
  IF p_actor_type = 'SYSTEM' THEN
    INSERT INTO public.audit_event (id, event_code, occurred_at, actor_type, actor_id, surface_context, responsible_hub_id, object_type, object_id,
                                    correlation_id, previous_state, resulting_state, related_ids, detail, outcome, enhanced, serialisation_version)
    VALUES (pg_catalog.uuidv7(), CASE p_kind WHEN 'DELIVERY_MORNING' THEN 'delivery.pre_delivery_sms.requested' ELSE 'delivery.heads_up_sms.requested' END, pg_catalog.clock_timestamp(), 'SYSTEM', NULL, 'SYSTEM',
            request.responsible_hub_id, 'Order', p_order, coalesce(nullif(pg_catalog.current_setting('melarc.correlation_id', true), ''), 'recipient-notice'), NULL, NULL, '{}'::jsonb,
            pg_catalog.jsonb_build_object('service_date', p_date), 'SUCCEEDED', false, 1);
  END IF;
  RETURN notice;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.write_recipient_notice(uuid, text, date, text, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.write_recipient_notice(uuid, text, date, text, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.write_recipient_notice(uuid, text, date, text, uuid) TO melarc_owner;
--> statement-breakpoint
-- WHAT BECAME OF A PARCEL'S MORNING SMS FOR ONE DAY, apart from any confirmation (run under the plan's capability): QUEUED, ACCEPTED by the provider, DELIVERED by the network, SUPPRESSED with why, FAILED,
-- UNCERTAIN (the provider's answer was lost: it is not sent again), BLOCKED with why, NOT_CONFIGURED, NOT_DUE, or MISSED (the time passed, or the run left, with no text). Nothing where no text is due.
CREATE FUNCTION melarc.morning_notice_state(p_order uuid, p_date date) RETURNS TABLE (out_state text, out_reason text, out_at timestamptz)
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
  IF p_date = today AND stop.state IN ('DRAFT', 'DISPATCHED') THEN
    blocker := melarc.recipient_notice_blocker(p_order, p_date, true);
    IF blocker IS NOT NULL THEN
      RETURN QUERY SELECT 'BLOCKED'::text, blocker, NULL::timestamptz;
      RETURN;
    END IF;
    IF (pg_catalog.clock_timestamp() AT TIME ZONE 'Africa/Accra')::time < (configured #>> '{}')::time THEN
      RETURN QUERY SELECT 'NOT_DUE'::text, NULL::text, NULL::timestamptz;
      RETURN;
    END IF;
  END IF;
  RETURN QUERY SELECT 'MISSED'::text, NULL::text, NULL::timestamptz;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.morning_notice_state(uuid, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.morning_notice_state(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.morning_notice_state(uuid, date) TO melarc_owner;
--> statement-breakpoint
-- THE LANE'S SWEEP (the day-end lane's third act): the morning SMS of each hub whose time has come, for today's draft runs, then the heads-up of the zones enabled; each parcel on its own, a bounded number a
-- check, what another writer holds left to the next. A hub whose time or switch is missing or unusable is told and not judged: a missing value never sends.
CREATE FUNCTION melarc.send_recipient_notices(p_limit integer)
RETURNS TABLE (out_morning integer, out_heads_up integer, out_failed integer, out_more boolean, out_unconfigured_hubs uuid[], out_invalid_hubs uuid[])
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
  SELECT pg_catalog.array_agg(DISTINCT h.hub_id) INTO zone_hubs FROM public.hub_setting AS h WHERE h.setting_key = 'heads_up_sms_zone';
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
    CONTINUE WHEN zones IS NULL;
    FOR candidate IN
      SELECT o.id FROM public."order" AS o
       WHERE o.responsible_hub_id = hub AND o.lane = 'DOORSTEP' AND o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH')
         AND o.commercial_state IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE')
         AND EXISTS (SELECT 1 FROM public.delivery_commitment AS d WHERE d.order_id = o.id AND d.superseded_at IS NULL AND d.committed_date > today)
         AND NOT EXISTS (SELECT 1 FROM public.recipient_notice AS n WHERE n.order_id = o.id AND n.kind = 'HEADS_UP')
         AND (melarc.order_terms_in_force(o.id) -> 'destination_zone_snapshot' ->> 'zone_id')::uuid = ANY (zones)
       ORDER BY o.id
    LOOP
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
    ARRAY(SELECT DISTINCT x FROM pg_catalog.unnest(invalid) AS x ORDER BY 1);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.send_recipient_notices(integer) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.send_recipient_notices(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.send_recipient_notices(integer) TO melarc_worker_cap_delivery_day_end;
--> statement-breakpoint
-- WHAT THE LANE NEEDS FOR ONE OF THESE TEXTS, judged at the moment of each attempt: the recipient's official number (the one the order holds now, never a helper's or an alternative), the parcel's reference, the
-- recipient's own portion in force (no collection exists to take from it until SLICE-004), the date, the zone's name, and why it is not to be sent where it is not. For the one envelope the lane works on.
CREATE FUNCTION melarc.notification_recipient_notice()
RETURNS TABLE (kind text, blocker text, phone text, order_code text, amount_minor text, service_date date, zone_name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  notice_id uuid;
  notice record;
  ord record;
  parcel record;
  why text;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'notification' OR melarc.outbox_id() IS NULL THEN
    RAISE EXCEPTION 'a recipient''s text is read by the notification lane, for the envelope it works on' USING ERRCODE = '42501';
  END IF;
  SELECT (x.payload ->> 'notice')::uuid INTO notice_id FROM public.outbox AS x
   WHERE x.id = melarc.outbox_id() AND x.event_type IN ('delivery.pre_delivery_sms.due', 'delivery.heads_up.due');
  IF notice_id IS NULL THEN
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT n.kind, n.order_id, n.service_date INTO notice FROM public.recipient_notice AS n WHERE n.id = notice_id;
  IF NOT FOUND THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN;
  END IF;
  IF notice.kind = 'DELIVERY_MORNING' THEN
    why := CASE WHEN notice.service_date <> melarc.accra_today() THEN 'DAY_ENDED' ELSE melarc.recipient_notice_blocker(notice.order_id, notice.service_date, true) END;
  ELSE
    why := melarc.heads_up_blocker(notice.order_id);
  END IF;
  SELECT o.code, o.recipient ->> 'phone' AS phone, o.payer_allocation ->> 'recipient_minor' AS due INTO ord FROM public."order" AS o WHERE o.id = notice.order_id;
  SELECT r.committed_date, melarc.order_terms_in_force(notice.order_id) -> 'destination_zone_snapshot' ->> 'zone_name' AS zone INTO parcel FROM melarc.delivery_order_rows(ARRAY[notice.order_id]) AS r;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT notice.kind, why, ord.phone, ord.code, ord.due, CASE notice.kind WHEN 'HEADS_UP' THEN parcel.committed_date ELSE notice.service_date END, parcel.zone;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.notification_recipient_notice() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.notification_recipient_notice() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.notification_recipient_notice() TO melarc_worker_cap_notification;
--> statement-breakpoint
-- AN OFFICER'S EARLY SEND (`sendPreDeliverySms`): the same key as the lane's, so the lane finds it decided and sends nothing more. Judged as the lane judges it, and refused with why where it may not go.
CREATE FUNCTION melarc.request_morning_notice(p_order uuid) RETURNS TABLE (out_written boolean, out_service_date date, out_state text, out_reason text, out_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  officer uuid := melarc.current_principal_id();
  hub uuid;
  today date;
  blocker text;
  written boolean := false;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.recipient_confirmation.work' THEN
    RAISE EXCEPTION 'the morning text is sent early by an officer who calls recipients' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.responsible_hub_id INTO hub FROM public."order" AS o WHERE o.id = p_order FOR NO KEY UPDATE;
  IF hub IS NULL OR NOT (melarc.hub_scope_mode() = 'ALL' OR hub = ANY (melarc.authorized_hub_ids())) THEN
    RAISE EXCEPTION 'there is no parcel of the officer''s hubs' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_parcel';
  END IF;
  today := melarc.accra_today();
  IF NOT EXISTS (SELECT 1 FROM public.recipient_notice AS n WHERE n.order_id = p_order AND n.kind = 'DELIVERY_MORNING' AND n.service_date = today) THEN
    blocker := melarc.recipient_notice_blocker(p_order, today, false);
    IF blocker IS NOT NULL THEN
      RAISE EXCEPTION 'the morning text is not sent for this parcel now' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=' || pg_catalog.lower(blocker);
    END IF;
    written := melarc.write_recipient_notice(p_order, 'DELIVERY_MORNING', today, 'STAFF', officer) IS NOT NULL;
  END IF;
  RETURN QUERY SELECT written, today, s.out_state, s.out_reason, s.out_at FROM melarc.morning_notice_state(p_order, today) AS s;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.request_morning_notice(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.request_morning_notice(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.request_morning_notice(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE MORNING TEXT OF ONE PARCEL AS A STAFF READ OF THE CALLS SHOWS IT, for the parcel's promised day; nothing where none is due or the parcel is of another hub.
CREATE FUNCTION melarc.read_morning_notice(p_order uuid) RETURNS TABLE (out_service_date date, out_state text, out_reason text, out_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  parcel record;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('dispatch.read', 'dispatch.recipient_confirmation.work') THEN
    RAISE EXCEPTION 'the morning text is read by staff who read dispatch' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.responsible_hub_id AS hub, d.committed_date INTO parcel FROM public."order" AS o
    LEFT JOIN LATERAL (SELECT x.committed_date FROM public.delivery_commitment AS x WHERE x.order_id = o.id AND x.superseded_at IS NULL ORDER BY x.sequence DESC LIMIT 1) AS d ON true
   WHERE o.id = p_order;
  IF parcel.hub IS NOT NULL AND parcel.committed_date IS NOT NULL AND (melarc.hub_scope_mode() = 'ALL' OR parcel.hub = ANY (melarc.authorized_hub_ids())) THEN
    RETURN QUERY SELECT parcel.committed_date, s.out_state, s.out_reason, s.out_at FROM melarc.morning_notice_state(p_order, parcel.committed_date) AS s;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.read_morning_notice(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.read_morning_notice(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.read_morning_notice(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE HEADS-UP SWITCH (settings.md section 7.3: CONFIRMED, on) for a hub configured before it was read: the pattern of 0225 (a hub's own value kept; an unconfigured hub left so). No zone is enabled by it.
DO $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'seed', true);

  INSERT INTO public.hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
    SELECT pg_catalog.gen_random_uuid(), h.id, 'heads_up_sms_enabled', '', 1, 'true'::jsonb, 'switch',
           pg_catalog.transaction_timestamp(), melarc.reserved_system_actor_id()
      FROM public.hub AS h
     WHERE EXISTS (SELECT 1 FROM public.hub_setting AS any_setting WHERE any_setting.hub_id = h.id)
       AND NOT EXISTS (
         SELECT 1 FROM public.hub_setting AS own
          WHERE own.hub_id = h.id AND own.setting_key = 'heads_up_sms_enabled' AND own.scope_ref = ''
       );

  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$$;
