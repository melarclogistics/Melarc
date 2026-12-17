CREATE TABLE "recipient_hold_clock" (
	"id" integer PRIMARY KEY NOT NULL,
	"after_order_id" uuid,
	"retry_order_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"cycle_started_at" timestamp with time zone,
	"cycle_completed_at" timestamp with time zone,
	CONSTRAINT "recipient_hold_clock_one_row" CHECK ("recipient_hold_clock"."id" = 1),
	CONSTRAINT "recipient_hold_clock_retries_bounded" CHECK (cardinality("recipient_hold_clock"."retry_order_ids") <= 100)
);
--> statement-breakpoint
ALTER TABLE "notification" ADD COLUMN "contact_notice_id" uuid;
--> statement-breakpoint
ALTER TABLE "recipient_agreement" ADD COLUMN "amount_in_force_minor" bigint;
--> statement-breakpoint
ALTER TABLE "recipient_hold_extension" ADD COLUMN "date_relief" boolean;
--> statement-breakpoint
ALTER TABLE "recipient_hold_extension" ADD COLUMN "delivery_date_limit" date;
--> statement-breakpoint
CREATE INDEX "notification_contact_notice_idx" ON "notification" USING btree ("contact_notice_id") WHERE "notification"."contact_notice_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "recipient_confirmation_unconfirmed_idx" ON "recipient_confirmation" USING btree ("order_id") WHERE "recipient_confirmation"."state" <> 'CONFIRMED';
--> statement-breakpoint
CREATE INDEX "recipient_contact_attempt_dispute_idx" ON "recipient_contact_attempt" USING btree ("order_id") WHERE "recipient_contact_attempt"."checkpoint" = 'PRE_DISPATCH' AND NOT "recipient_contact_attempt"."superseded" AND "recipient_contact_attempt"."reason_snapshot" ->> 'reason_code' IN ('FEE_DISPUTED', 'ORDER_DENIED');
--> statement-breakpoint
ALTER TABLE "recipient_agreement" ADD CONSTRAINT "recipient_agreement_amount_in_force" CHECK ("recipient_agreement"."amount_in_force_minor" IS NULL OR "recipient_agreement"."amount_in_force_minor" >= 0);
--> statement-breakpoint
-- SLICE-002, the Batch 6 review repairs (16 December 2026). Forward of 0228; nothing earlier is edited. The generated part above adds the columns, the clock's progress table and the indexes; this part is
-- hand-written, and every replaced function comes from its last definition by a script that asserts each anchor.
--
--   * EVERY HELD PARCEL IS CHECKED, however many there are: the check remembers where it stopped, tries again what another writer held, and starts a new cycle when it has reached the end. It reads a bounded
--     page of candidates, never the whole set.
--   * A DAY COUNTS AS FAILED ONLY ONCE IT CANNOT CHANGE (the day has passed or ended, or a departed run left the parcel behind), only on a day the destination is served, and only on the number now official.
--     The automatic next day says why it was set: CONTACT_UNSUCCESSFUL, by the system; a customer's own date is never written by it.
--   * A SENDER'S INSTRUCTION IS APPLIED ONLY BY THE ACT THAT DOES WHAT IT SAYS: the number, the purpose and the source together.
--   * ONE CALL'S AGREEMENT HOLDS ON ITS EXACT TERMS: the amount the recipient was told (or the one in force when it was silent), the same official number, no later call, no declined place.
--   * A DISPUTE STAYS VISIBLE TO SENIOR OPS through the recipient's later confirmation; an expiry is dealt with only when the review exists; an extension's limits are fixed when it is approved.
--   * A MESSAGE IS PUBLISHED OR SENT ONLY WHILE THE MATTER IT TELLS STILL STANDS, and an officer reads what became of each channel.
ALTER TABLE "recipient_hold_clock" OWNER TO melarc_owner;
--> statement-breakpoint
INSERT INTO "recipient_hold_clock" ("id") VALUES (1);
--> statement-breakpoint
ALTER TABLE "recipient_hold_clock" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "recipient_hold_clock" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "recipient_hold_clock_plan_read" ON "recipient_hold_clock" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_hold_clock_plan_update" ON "recipient_hold_clock" FOR UPDATE USING (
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
ALTER TABLE "notification" ADD CONSTRAINT "notification_contact_notice_fkey" FOREIGN KEY ("contact_notice_id") REFERENCES "public"."vendor_contact_notice"("id") ON DELETE restrict;
--> statement-breakpoint
-- THE PARCELS A CHECK OF THE HOLDING AREA TURNS, after a place, in identifier order and at most so many: not confirmed and held back by something (a call that failed, a date agreed ahead, the senior queue),
-- or disputed. Read as the check, under the plan's capability.
CREATE FUNCTION melarc.hold_clock_candidates(p_after uuid, p_limit integer, p_hub uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT x.id FROM (
    (SELECT c.order_id AS id
       FROM public.recipient_confirmation AS c
       JOIN public."order" AS o ON o.id = c.order_id
      WHERE c.state <> 'CONFIRMED' AND c.order_id > coalesce(p_after, '00000000-0000-0000-0000-000000000000'::uuid)
        AND (p_hub IS NULL OR c.responsible_hub_id = p_hub)
        AND o.lane = 'DOORSTEP' AND o.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION'
        AND (c.state <> 'AWAITING_ATTEMPT'
             OR EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS a WHERE a.order_id = c.order_id AND NOT a.superseded AND a.pre_dispatch_outcome <> 'confirmed')
             OR EXISTS (SELECT 1 FROM public.delivery_commitment AS d WHERE d.order_id = c.order_id AND d.superseded_at IS NULL AND d.sequence > 1 AND d.committed_date > melarc.accra_today())
             OR EXISTS (SELECT 1 FROM public.recipient_escalation AS e WHERE e.order_id = c.order_id))
      ORDER BY c.order_id
      LIMIT p_limit)
    UNION
    (SELECT a.order_id AS id
       FROM public.recipient_contact_attempt AS a
       JOIN public."order" AS o ON o.id = a.order_id
      WHERE a.checkpoint = 'PRE_DISPATCH' AND NOT a.superseded AND a.reason_snapshot ->> 'reason_code' IN ('FEE_DISPUTED', 'ORDER_DENIED')
        AND a.order_id > coalesce(p_after, '00000000-0000-0000-0000-000000000000'::uuid)
        AND (p_hub IS NULL OR o.responsible_hub_id = p_hub)
        AND o.lane = 'DOORSTEP' AND o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH')
        AND NOT EXISTS (SELECT 1 FROM public.recipient_dispute_resolution AS r WHERE r.attempt_id = a.id)
      GROUP BY a.order_id
      ORDER BY a.order_id
      LIMIT p_limit)
  ) AS x
  ORDER BY x.id
  LIMIT p_limit
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.hold_clock_candidates(uuid, integer, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.hold_clock_candidates(uuid, integer, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.hold_clock_candidates(uuid, integer, uuid) TO melarc_owner;
--> statement-breakpoint
-- WHETHER A HUB'S HOLDING NUMBERS CAN BE USED: the review and persistence days and the reminder days, all of them.
CREATE FUNCTION melarc.hold_settings_usable(p_hub uuid) RETURNS boolean
LANGUAGE sql SET search_path = pg_catalog, pg_temp AS $$
  SELECT melarc.hold_days(p_hub, 'hold_review_days') IS NOT NULL AND melarc.hold_days(p_hub, 'hold_persistent_failure_days') IS NOT NULL
     AND pg_catalog.jsonb_typeof(melarc.hold_setting(p_hub, 'hold_reminder_days')) IS NOT DISTINCT FROM 'array'
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.hold_settings_usable(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.hold_settings_usable(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.hold_settings_usable(uuid) TO melarc_owner;
--> statement-breakpoint
-- WHETHER A DAY IS ONE A CORRIDOR PARCEL'S DESTINATION IS SERVED (the service calendar of the pricing domain): an area that names days other than every working day is served on those alone. A premium
-- parcel, an area served every working day and a parcel on the company's calendar count the day they were promised (no promise falls on a Sunday: every writer refuses it).
CREATE FUNCTION melarc.served_day_of_order(p_order uuid, p_day date) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  codes constant text[] := ARRAY['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
  ord record;
  days jsonb;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT r.responsible_hub_id, r.service_area, r.off_day_premium INTO ord FROM melarc.delivery_order_rows(ARRAY[p_order]) AS r;
  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  SELECT h.value -> 'days' INTO days FROM public.hub_setting AS h
   WHERE h.hub_id = ord.responsible_hub_id AND h.setting_key = 'service_area_base_fee' AND h.scope_ref = ord.service_area AND h.effective_from <= pg_catalog.clock_timestamp()
   ORDER BY h.effective_from DESC, h.version DESC LIMIT 1;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF ord.service_area IS NULL OR coalesce(ord.off_day_premium, false) OR days IS NULL OR pg_catalog.jsonb_typeof(days) <> 'array'
     OR days @> '["MON", "TUE", "WED", "THU", "FRI", "SAT"]'::jsonb THEN
    RETURN true;
  END IF;
  RETURN days @> pg_catalog.to_jsonb(codes[pg_catalog.date_part('isodow', p_day)::integer]);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.served_day_of_order(uuid, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.served_day_of_order(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.served_day_of_order(uuid, date) TO melarc_owner;
--> statement-breakpoint
-- WHETHER A DEPARTED RUN OF A DAY LEFT THE PARCEL BEHIND: it was taken off before the load was received, and no other run of that day holds it. A removal from a draft that has not left can still be put back.
CREATE FUNCTION melarc.left_behind(p_order uuid, p_day date) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.delivery_stop AS s JOIN public.delivery_run AS r ON r.id = s.delivery_run_id
                  WHERE s.order_id = p_order AND r.service_date = p_day AND r.dispatched_at IS NOT NULL AND s.released_at IS NOT NULL AND s.released_at <= r.dispatched_at)
     AND NOT EXISTS (SELECT 1 FROM public.delivery_stop AS l JOIN public.delivery_run AS q ON q.id = l.delivery_run_id
                      WHERE l.order_id = p_order AND l.released_at IS NULL AND q.service_date = p_day AND q.state <> 'CANCELLED')
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.left_behind(uuid, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.left_behind(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.left_behind(uuid, date) TO melarc_owner;
--> statement-breakpoint
-- WHETHER A SENIOR REVIEW OF THIS HOLD IS OPEN: escalated since it began, still in the queue (or confirmed with a dispute standing, which the queue also holds), and not taken out by an extension approved since.
CREATE FUNCTION melarc.senior_review_open(p_order uuid, p_since timestamptz) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.recipient_escalation AS e
      JOIN public.recipient_confirmation AS c ON c.order_id = e.order_id
     WHERE e.order_id = p_order AND e.escalated_at >= p_since
       AND (c.state = 'ESCALATED' OR (c.state = 'CONFIRMED' AND EXISTS (SELECT 1 FROM melarc.open_disputes(ARRAY[p_order]))))
       AND NOT EXISTS (SELECT 1 FROM public.recipient_hold_extension AS x
                        WHERE x.order_id = p_order AND x.approved_at >= e.escalated_at AND x.returned_at IS NULL AND x.expires_on > melarc.accra_today()))
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.senior_review_open(uuid, timestamptz) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.senior_review_open(uuid, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.senior_review_open(uuid, timestamptz) TO melarc_owner;
--> statement-breakpoint
-- THE CLOCK OF THE HOLDING AREA, the day-end lane's second act: the parcels another writer held last time, then the next page after the place it stopped, each under its own lock and subtransaction. One
-- check at a time (the progress row's lock). Answers what it did, whether more of this cycle remains, and the hubs whose held parcels cannot be judged for want of their numbers.
DROP FUNCTION melarc.hold_clock_run(integer, uuid);
--> statement-breakpoint
CREATE FUNCTION melarc.hold_clock_run(p_limit integer)
RETURNS TABLE (out_checked integer, out_requeued integer, out_notices integer, out_reviews integer, out_failed integer, out_unjudged integer, out_more boolean, out_busy boolean, out_unjudged_hubs uuid[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  retry_max constant integer := 100;
  progress public.recipient_hold_clock%ROWTYPE;
  retries uuid[];
  fresh uuid[];
  batch uuid[];
  waiting uuid[] := ARRAY[]::uuid[];
  candidate uuid;
  reached uuid;
  stopped boolean := false;
  taken boolean;
  did text[];
  checked integer := 0;
  requeued integer := 0;
  notices integer := 0;
  reviews integer := 0;
  failed integer := 0;
  unjudged integer := 0;
  hubs uuid[];
  unjudged_hubs uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_day_end' THEN
    RAISE EXCEPTION 'the holding area''s clock is the day-end lane''s, and nobody else''s' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'a check of the holding area takes from one to five hundred parcels' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT h.* INTO progress FROM public.recipient_hold_clock AS h WHERE h.id = 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 0, 0, 0, 0, 0, 0, false, true, ARRAY[]::uuid[];
    RETURN;
  END IF;
  retries := progress.retry_order_ids;
  fresh := ARRAY(SELECT x.id FROM melarc.hold_clock_candidates(progress.after_order_id, p_limit, NULL) AS x(id) ORDER BY x.id);
  -- The ones that waited first, then the new page; a parcel in both is turned once.
  batch := retries || ARRAY(SELECT f.id FROM pg_catalog.unnest(fresh) WITH ORDINALITY AS f(id, n) WHERE NOT f.id = ANY (retries) ORDER BY f.n);
  reached := progress.after_order_id;
  FOR i IN 1..pg_catalog.cardinality(batch) LOOP
    candidate := batch[i];
    taken := false;
    BEGIN
      PERFORM melarc.lock_run_of_order(candidate);
      PERFORM 1 FROM public."order" AS o WHERE o.id = candidate FOR NO KEY UPDATE SKIP LOCKED;
      IF FOUND THEN
        taken := true;
        PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
        PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
        did := melarc.turn_hold_clock(candidate);
        requeued := requeued + CASE WHEN 'REQUEUED' = ANY (did) THEN 1 ELSE 0 END;
        notices := notices + CASE WHEN did && ARRAY['STATUS', 'ASSISTANCE', 'REMINDER'] THEN 1 ELSE 0 END;
        reviews := reviews + CASE WHEN did && ARRAY['REVIEW', 'EXPIRED'] THEN 1 ELSE 0 END;
        unjudged := unjudged + CASE WHEN 'UNJUDGED' = ANY (did) THEN 1 ELSE 0 END;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      -- Counted and left: the next cycle takes it again.
      taken := true;
      failed := failed + 1;
    END;
    IF taken THEN
      checked := checked + 1;
    ELSIF pg_catalog.cardinality(waiting) < retry_max THEN
      waiting := waiting || candidate;
    ELSE
      -- No room to keep it: the place stays before it, and the next check takes it up.
      stopped := true;
      EXIT;
    END IF;
    IF i > pg_catalog.cardinality(retries) THEN
      reached := candidate;
    END IF;
  END LOOP;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  UPDATE public.recipient_hold_clock AS h
     SET after_order_id = CASE WHEN stopped OR pg_catalog.cardinality(fresh) >= p_limit THEN reached END,
         retry_order_ids = waiting,
         cycle_started_at = CASE WHEN progress.after_order_id IS NULL THEN pg_catalog.clock_timestamp() ELSE progress.cycle_started_at END,
         cycle_completed_at = CASE WHEN NOT stopped AND pg_catalog.cardinality(fresh) < p_limit THEN pg_catalog.clock_timestamp() ELSE h.cycle_completed_at END
   WHERE h.id = 1;
  -- The hubs whose held parcels cannot be judged: only a hub whose numbers are unusable is looked into, and only for one parcel.
  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  hubs := ARRAY(SELECT h.id FROM public.hub AS h ORDER BY h.id);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  unjudged_hubs := ARRAY(SELECT x.id FROM pg_catalog.unnest(hubs) AS x(id)
                          WHERE NOT melarc.hold_settings_usable(x.id) AND EXISTS (SELECT 1 FROM melarc.hold_clock_candidates(NULL, 1, x.id)));
  RETURN QUERY SELECT checked, requeued, notices, reviews, failed, unjudged, NOT stopped AND pg_catalog.cardinality(fresh) >= p_limit, false, unjudged_hubs;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.hold_clock_run(integer) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.hold_clock_run(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.hold_clock_run(integer) TO melarc_worker_cap_delivery_day_end;
--> statement-breakpoint
-- THE EPISODE, restated: a day counts as failed only once it cannot change, on a served day, and for a call to the number now official.
CREATE OR REPLACE FUNCTION melarc.hold_episode(p_order uuid)
RETURNS TABLE (held_since timestamptz, failed_days integer, last_failed_day date, last_failed_at timestamptz, refused boolean, refused_attempt uuid, disputed boolean)
LANGUAGE sql SET search_path = pg_catalog, pg_temp AS $$
  WITH calls AS (
    SELECT a.id, a.performed_at, a.outcome, a.pre_dispatch_outcome, a.reason_snapshot ->> 'reason_code' AS reason, a.reason_snapshot ->> 'attribution' AS attribution,
           (a.performed_at AT TIME ZONE 'Africa/Accra')::date AS day, v.committed_date AS for_day, v.official_phone AS phone,
           coalesce(a.outcome = 'SUCCESSFUL' OR a.reason_snapshot ->> 'reason_code' IN ('RECIPIENT_DECLINED', 'FEE_DISPUTED', 'ORDER_DENIED'), false) AS answered
      FROM public.recipient_contact_attempt AS a
      LEFT JOIN public.recipient_contact_version AS v ON v.id = a.contact_version_id AND v.order_id = a.order_id
     WHERE a.order_id = p_order AND a.checkpoint = 'PRE_DISPATCH' AND NOT a.superseded
  ), number_now AS (
    SELECT w.official_phone AS phone FROM public.recipient_contact_version AS w WHERE w.order_id = p_order ORDER BY w.generation DESC LIMIT 1
  ), resolved AS (
    SELECT GREATEST(
             (SELECT pg_catalog.max(c.performed_at) FROM calls AS c WHERE c.pre_dispatch_outcome = 'confirmed'),
             (SELECT pg_catalog.max(d.created_at) FROM public.delivery_commitment AS d WHERE d.order_id = p_order AND d.sequence > 1 AND d.requested_by_party IN ('RECIPIENT', 'SENDER')),
             (SELECT pg_catalog.max(GREATEST(g.applied_at, x.performed_at)) FROM public.recipient_agreement AS g JOIN public.recipient_contact_attempt AS x ON x.id = g.attempt_id
               WHERE g.order_id = p_order AND g.applied_at IS NOT NULL),
             (SELECT pg_catalog.max(r.reinstated_at) FROM public.recipient_refusal_reinstatement AS r WHERE r.order_id = p_order)) AS at
  ), unsettled AS (
    SELECT c.* FROM calls AS c, resolved AS r WHERE r.at IS NULL OR c.performed_at > r.at
  ), failed AS (
    SELECT u.day, pg_catalog.max(u.performed_at) AS at FROM unsettled AS u
     WHERE NOT u.answered AND u.attribution IS DISTINCT FROM 'MELARC' AND u.for_day = u.day
       -- Only a call to the number now official; only a day that cannot change any more (passed, ended, or left behind by a departed run); only a day the destination is served.
       AND u.phone IS NOT DISTINCT FROM (SELECT n.phone FROM number_now AS n)
       AND (u.day < melarc.accra_today()
            OR melarc.day_has_ended((SELECT o.responsible_hub_id FROM public."order" AS o WHERE o.id = p_order), u.day) IS TRUE
            OR melarc.left_behind(p_order, u.day))
       AND melarc.served_day_of_order(p_order, u.day)
       AND NOT EXISTS (SELECT 1 FROM calls AS s WHERE s.day = u.day AND s.answered)
       AND u.performed_at > coalesce((SELECT pg_catalog.max(s.performed_at) FROM unsettled AS s WHERE s.answered), '-infinity'::timestamptz)
     GROUP BY u.day
  ), refusal AS (
    SELECT c.id, c.performed_at FROM calls AS c
     WHERE c.reason = 'RECIPIENT_DECLINED' AND NOT EXISTS (SELECT 1 FROM public.recipient_refusal_reinstatement AS x WHERE x.attempt_id = c.id AND x.reinstated_at IS NOT NULL)
     ORDER BY c.performed_at DESC LIMIT 1
  ), dispute AS (
    SELECT pg_catalog.min(c.performed_at) AS at FROM calls AS c
     WHERE c.reason IN ('FEE_DISPUTED', 'ORDER_DENIED') AND NOT EXISTS (SELECT 1 FROM public.recipient_dispute_resolution AS x WHERE x.attempt_id = c.id)
  )
  SELECT LEAST(
           (SELECT pg_catalog.min(u.performed_at) FROM unsettled AS u
             WHERE u.pre_dispatch_outcome IN ('reschedule', 'address_correction') OR (u.pre_dispatch_outcome = 'unreachable' AND u.attribution IS DISTINCT FROM 'MELARC')),
           (SELECT pg_catalog.min(e.escalated_at) FROM public.recipient_escalation AS e, resolved AS r WHERE e.order_id = p_order AND (r.at IS NULL OR e.escalated_at > r.at)),
           (SELECT performed_at FROM refusal),
           (SELECT at FROM dispute)),
         (SELECT pg_catalog.count(*)::integer FROM failed),
         (SELECT pg_catalog.max(day) FROM failed),
         (SELECT pg_catalog.max(at) FROM failed),
         EXISTS (SELECT 1 FROM refusal),
         (SELECT id FROM refusal),
         (SELECT at FROM dispute) IS NOT NULL
$$;
--> statement-breakpoint
-- WHETHER THE CALL HAS MOVED TO OPS, restated: only a way to reach the recipient opens it again (a number made official, or an alternative line or a named receiver kept since), never a suggestion.
CREATE OR REPLACE FUNCTION melarc.contact_moved_to_ops(p_order uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  hub uuid;
  episode record;
  limit_days integer;
  moved boolean := false;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.responsible_hub_id INTO hub FROM public."order" AS o WHERE o.id = p_order;
  SELECT e.* INTO episode FROM melarc.hold_episode(p_order) AS e;
  limit_days := melarc.hold_days(hub, 'hold_persistent_failure_days');
  IF limit_days IS NOT NULL AND episode.failed_days >= limit_days THEN
    moved := NOT EXISTS (SELECT 1 FROM public.order_contact AS k WHERE k.order_id = p_order AND k.state = 'ACTIVE' AND k.purpose IN ('ALTERNATIVE_LINE', 'DESIGNATED_RECEIVER') AND k.recorded_at > episode.last_failed_at)
         AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_version AS v JOIN public.recipient_contact_version AS w ON w.order_id = v.order_id AND w.generation = v.generation - 1
                          WHERE v.order_id = p_order AND v.created_at > episode.last_failed_at AND v.official_phone IS DISTINCT FROM w.official_phone);
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN moved;
END
$$;
--> statement-breakpoint
-- THE HELD CANDIDATES, restated: a parcel in the senior queue is held though no call was made.
CREATE OR REPLACE FUNCTION melarc.held_candidates(p_hubs uuid[]) RETURNS uuid[]
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(pg_catalog.array_agg(o.id), ARRAY[]::uuid[])
    FROM public."order" AS o
    JOIN public.recipient_confirmation AS c ON c.order_id = o.id
   WHERE o.lane = 'DOORSTEP' AND (p_hubs IS NULL OR o.responsible_hub_id = ANY (p_hubs))
     AND ((o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') AND c.state <> 'CONFIRMED'
           AND (c.state <> 'AWAITING_ATTEMPT'
                OR EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS a WHERE a.order_id = o.id AND NOT a.superseded AND a.pre_dispatch_outcome <> 'confirmed')
                OR EXISTS (SELECT 1 FROM public.delivery_commitment AS d WHERE d.order_id = o.id AND d.superseded_at IS NULL AND d.sequence > 1 AND d.committed_date > melarc.accra_today())
                OR EXISTS (SELECT 1 FROM public.recipient_escalation AS x WHERE x.order_id = o.id)))
          OR (o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') AND EXISTS (SELECT 1 FROM melarc.open_disputes(ARRAY[o.id])))
          OR EXISTS (SELECT 1 FROM public.parcel_hold AS p WHERE p.order_id = o.id AND p.released_at IS NULL)
          OR EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS q WHERE q.state = 'OPEN' AND q.order_id = o.id))
$$;
--> statement-breakpoint
-- THE TURN OF THE CLOCK, restated: the departed run tells the status, the next day is queued as contact that failed, a live extension belongs to its own hold, and an expiry is answered only with its review.
CREATE OR REPLACE FUNCTION melarc.turn_hold_clock(p_order uuid) RETURNS text[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  ord record;
  held record;
  episode record;
  extension public.recipient_hold_extension%ROWTYPE;
  review_days integer;
  persistent_days integer;
  reminder_days jsonb;
  elapsed integer;
  due integer;
  promised date;
  melarc_only boolean;
  next_day date;
  area text;
  premium boolean;
  done text[] := ARRAY[]::text[];
  ended boolean;
  live_extension boolean;
  number_since integer;
  cause text;
  about text;
  cause_attempt uuid;
  cause_issue text;
BEGIN
  SELECT o.responsible_hub_id, o.fulfilment_state INTO ord FROM public."order" AS o WHERE o.id = p_order;
  SELECT c.state INTO held FROM public.recipient_confirmation AS c WHERE c.order_id = p_order;
  SELECT e.* INTO episode FROM melarc.hold_episode(p_order) AS e;
  -- A dispute holds its parcel whatever the confirmation says since, so the clock keeps its reminders.
  IF held.state IS NULL
     OR ((ord.fulfilment_state IS DISTINCT FROM 'AWAITING_RECIPIENT_CONFIRMATION' OR held.state = 'CONFIRMED')
         AND NOT coalesce(ord.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') AND episode.disputed, false)) THEN
    RETURN done;
  END IF;
  review_days := melarc.hold_days(ord.responsible_hub_id, 'hold_review_days');
  persistent_days := melarc.hold_days(ord.responsible_hub_id, 'hold_persistent_failure_days');
  reminder_days := melarc.hold_setting(ord.responsible_hub_id, 'hold_reminder_days');
  IF review_days IS NULL OR persistent_days IS NULL OR pg_catalog.jsonb_typeof(reminder_days) IS DISTINCT FROM 'array' THEN
    RETURN ARRAY['UNJUDGED'];
  END IF;
  -- THE NEXT DAY'S CALL (R1 section 1.3): a day that ended unanswered moves the parcel to the next day its destination is served, unless a dispute holds it or the persistent days have failed. A day Melarc alone
  -- missed counts against no one and moves too, attributed to Melarc.
  SELECT x.committed_date INTO promised FROM public.delivery_commitment AS x WHERE x.order_id = p_order AND x.superseded_at IS NULL;
  ended := promised IS NOT NULL AND (promised < melarc.accra_today() OR melarc.day_has_ended(ord.responsible_hub_id, promised) IS TRUE);
  -- A departed run that left it behind decides today for this parcel: the status is told then, and the next day is queued when the day ends.
  IF held.state = 'ATTEMPTED_NO_ANSWER' AND NOT episode.disputed AND NOT episode.refused AND promised IS NOT NULL
     AND (ended OR (promised = melarc.accra_today() AND melarc.left_behind(p_order, promised))) THEN
    melarc_only := NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS a
                                WHERE a.order_id = p_order AND NOT a.superseded AND (a.performed_at AT TIME ZONE 'Africa/Accra')::date = promised
                                  AND (a.outcome = 'SUCCESSFUL' OR a.reason_snapshot ->> 'attribution' IS DISTINCT FROM 'MELARC'));
    IF NOT melarc_only AND episode.failed_days >= persistent_days THEN
      -- Once for a hold and a number: a new official number that fails again asks again.
      SELECT coalesce(pg_catalog.max(w.generation), 0) INTO number_since FROM public.recipient_contact_version AS w
       WHERE w.order_id = p_order AND w.official_phone IS DISTINCT FROM (SELECT v.official_phone FROM public.recipient_contact_version AS v WHERE v.order_id = p_order ORDER BY v.generation DESC LIMIT 1);
      cause := episode.held_since::text || CASE WHEN number_since > 0 THEN '|number after ' || number_since::text ELSE '' END;
      IF melarc.note_contact_notice(p_order, 'ASSISTANCE_REQUESTED', cause, promised, NULL) THEN
        done := done || 'ASSISTANCE'::text;
      END IF;
    ELSE
      SELECT r.service_area, r.off_day_premium INTO area, premium FROM melarc.delivery_order_rows(ARRAY[p_order]) AS r;
      next_day := melarc.next_service_day(ord.responsible_hub_id, area, GREATEST(promised, melarc.accra_today() - 1), coalesce(premium, false));
      WHILE next_day IS NOT NULL AND melarc.day_has_ended(ord.responsible_hub_id, next_day) IS TRUE LOOP
        next_day := melarc.next_service_day(ord.responsible_hub_id, area, next_day, coalesce(premium, false));
      END LOOP;
      IF next_day IS NOT NULL THEN
        -- ONE CHANGE, ONE NOTICE: an unanswered day is told as the parcel's status with its new day; a day Melarc alone missed is told as the change of date it is.
        IF NOT melarc_only AND episode.last_failed_day = promised THEN
          IF melarc.note_contact_notice(p_order, 'PARCEL_HELD_STATUS', promised::text, promised, pg_catalog.jsonb_build_object('date', next_day)) THEN
            done := done || 'STATUS'::text;
          END IF;
        END IF;
        -- THE NEXT DAY'S CALL, queued when the day has ended: for failed contact it says so, set by the system; a customer's own date is never written by it.
        IF ended THEN
          IF NOT melarc_only AND episode.last_failed_day = promised THEN
            PERFORM pg_catalog.set_config('melarc.held_requeue', 'on', true);
          END IF;
          PERFORM melarc.append_delivery_commitment(p_order, next_day, CASE WHEN melarc_only THEN 'MELARC_DELAY' ELSE 'CONTACT_UNSUCCESSFUL' END,
                                                    CASE WHEN melarc_only THEN 'MELARC' ELSE 'SYSTEM' END, NULL);
          PERFORM pg_catalog.set_config('melarc.held_requeue', '', true);
          UPDATE public.recipient_confirmation SET state = 'AWAITING_ATTEMPT' WHERE order_id = p_order AND state = 'ATTEMPTED_NO_ANSWER';
          PERFORM melarc.note_hold_move(p_order, 'dispatch.hold.requeued', ord.responsible_hub_id, 'ATTEMPTED_NO_ANSWER', 'AWAITING_ATTEMPT',
                                        pg_catalog.jsonb_build_object('previous_committed_date', promised, 'committed_date', next_day, 'attribution', CASE WHEN melarc_only THEN 'MELARC' ELSE 'CUSTOMER' END));
          done := done || 'REQUEUED'::text;
        END IF;
      END IF;
    END IF;
  END IF;
  IF episode.held_since IS NULL THEN
    RETURN done;
  END IF;
  -- THE REMINDERS (days 2, 7 and 12 of an uninterrupted hold): only the latest due day is told, so a lane that was down never tells three at once.
  elapsed := melarc.accra_today() - (episode.held_since AT TIME ZONE 'Africa/Accra')::date;
  SELECT pg_catalog.max(x.value::integer) INTO due FROM pg_catalog.jsonb_array_elements_text(reminder_days) AS x(value) WHERE x.value ~ '^[0-9]{1,3}$' AND x.value::integer <= elapsed;
  -- Reminders stop once the sender has given an actionable instruction in this episode (R1 closing 4): the Vendor's, or a number or contact it sent.
  IF due IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.vendor_hold_instruction AS i WHERE i.order_id = p_order AND i.recorded_at >= episode.held_since)
     AND NOT EXISTS (SELECT 1 FROM public.contact_instruction AS i WHERE i.order_id = p_order AND i.recorded_at >= episode.held_since AND i.kind IN ('CORRECTED_NUMBER', 'ALTERNATIVE_CONTACT', 'DIRECTIONS_HELPER')) THEN
    -- A reminder says what it is about and, for an issue, which call: a different issue never revives it.
    about := CASE WHEN episode.refused THEN 'REFUSAL' WHEN episode.disputed THEN 'DISPUTE' WHEN held.state = 'DETAILS_CORRECTION_REQUIRED' THEN 'ARRANGEMENT' ELSE 'CONTACT' END;
    cause_attempt := NULL;
    cause_issue := NULL;
    IF about = 'REFUSAL' THEN
      cause_attempt := episode.refused_attempt;
      cause_issue := 'RECIPIENT_DECLINED';
    ELSIF about = 'DISPUTE' THEN
      -- A denied order is told before a disputed fee, and the reminder is bound to that call.
      SELECT a.id, a.reason_snapshot ->> 'reason_code' INTO cause_attempt, cause_issue FROM public.recipient_contact_attempt AS a
       WHERE a.id IN (SELECT pg_catalog.unnest(od.attempt_ids) FROM melarc.open_disputes(ARRAY[p_order]) AS od)
       ORDER BY (a.reason_snapshot ->> 'reason_code' = 'ORDER_DENIED') DESC, a.performed_at LIMIT 1;
    END IF;
    IF melarc.note_contact_notice(p_order, 'HOLD_REMINDER', episode.held_since::text || '|' || due::text, melarc.accra_today(),
                                  pg_catalog.jsonb_build_object('held_since', (episode.held_since AT TIME ZONE 'Africa/Accra')::date, 'day', due,
                                                                'review_on', (episode.held_since AT TIME ZONE 'Africa/Accra')::date + review_days,
                                                                'about', about, 'issue', cause_issue, 'attempt_id', cause_attempt)) THEN
      done := done || 'REMINDER'::text;
    END IF;
  END IF;
  -- THE SENIOR QUEUE: an extension that ran out returns the parcel once; otherwise the review day, once for this episode, unless an extension is running. Return is only recommended.
  SELECT x.* INTO extension FROM public.recipient_hold_extension AS x WHERE x.order_id = p_order;
  SELECT c.state INTO held FROM public.recipient_confirmation AS c WHERE c.order_id = p_order;
  -- An extension of this hold, running, defers its review to the expiry; one of an earlier hold defers nothing.
  live_extension := extension.order_id IS NOT NULL AND extension.returned_at IS NULL
                    AND extension.approved_at >= episode.held_since AND extension.expires_on > melarc.accra_today();
  IF extension.order_id IS NOT NULL AND extension.returned_at IS NULL
     AND extension.approved_at >= episode.held_since AND extension.expires_on <= melarc.accra_today() THEN
    -- AT ITS EXPIRY the parcel returns to Senior Ops, and the extension is answered only once that review is there.
    IF NOT melarc.senior_review_open(p_order, episode.held_since) THEN
      IF melarc.place_in_senior_review(p_order, 'HOLD_EXTENSION_EXPIRED', NULL, NULL) THEN
        PERFORM melarc.note_hold_move(p_order, 'dispatch.confirmation.escalated', ord.responsible_hub_id, held.state, CASE WHEN held.state = 'CONFIRMED' THEN 'CONFIRMED' ELSE 'ESCALATED' END,
                                      pg_catalog.jsonb_build_object('reason_code', 'HOLD_EXTENSION_EXPIRED'));
        done := done || 'EXPIRED'::text;
      END IF;
    END IF;
    IF melarc.senior_review_open(p_order, episode.held_since) THEN
      UPDATE public.recipient_hold_extension SET returned_at = pg_catalog.clock_timestamp() WHERE order_id = p_order;
    END IF;
  ELSIF NOT live_extension AND elapsed >= review_days
        AND NOT EXISTS (SELECT 1 FROM public.recipient_escalation AS e WHERE e.order_id = p_order AND e.reason_code IN ('HOLD_REVIEW_14_DAYS', 'HOLD_EXTENSION_EXPIRED') AND e.escalated_at >= episode.held_since) THEN
    IF melarc.place_in_senior_review(p_order, 'HOLD_REVIEW_14_DAYS', NULL, NULL) THEN
      PERFORM melarc.note_hold_move(p_order, 'dispatch.confirmation.escalated', ord.responsible_hub_id, held.state, CASE WHEN held.state IN ('CONFIRMED', 'ESCALATED') THEN held.state ELSE 'ESCALATED' END,
                                    pg_catalog.jsonb_build_object('reason_code', 'HOLD_REVIEW_14_DAYS'));
      done := done || 'REVIEW'::text;
    END IF;
  END IF;
  RETURN done;
END
$$;
--> statement-breakpoint
-- INTO THE SENIOR QUEUE, restated: the clock's review is recorded also for a parcel already in the queue, or confirmed with a dispute standing, whose confirmation is kept.
CREATE OR REPLACE FUNCTION melarc.place_in_senior_review(p_order uuid, p_reason text, p_note text, p_by uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  held record;
  instant timestamptz := pg_catalog.clock_timestamp();
  moved boolean := false;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT c.state, c.responsible_hub_id INTO held FROM public.recipient_confirmation AS c WHERE c.order_id = p_order FOR UPDATE;
  IF FOUND AND held.state IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER', 'DETAILS_CORRECTION_REQUIRED', 'REFUSED') THEN
    INSERT INTO public.recipient_escalation (id, order_id, responsible_hub_id, reason_code, note, escalated_by, escalated_at)
    VALUES (pg_catalog.uuidv7(), p_order, held.responsible_hub_id, p_reason, p_note, p_by, instant);
    UPDATE public.recipient_confirmation SET state = 'ESCALATED', escalated_at = instant WHERE order_id = p_order;
    moved := true;
  ELSIF FOUND AND p_reason IN ('HOLD_REVIEW_14_DAYS', 'HOLD_EXTENSION_EXPIRED')
        AND (held.state = 'ESCALATED' OR (held.state = 'CONFIRMED' AND EXISTS (SELECT 1 FROM melarc.open_disputes(ARRAY[p_order])))) THEN
    -- The clock's review of a parcel already before Senior Ops, or confirmed with a dispute standing: recorded, and the confirmation and its evidence are kept.
    INSERT INTO public.recipient_escalation (id, order_id, responsible_hub_id, reason_code, note, escalated_by, escalated_at)
    VALUES (pg_catalog.uuidv7(), p_order, held.responsible_hub_id, p_reason, p_note, p_by, instant);
    moved := true;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN moved;
END
$$;
--> statement-breakpoint
-- THE VERDICT ON A NEW DAY, restated: a granted extension allows up to the limit fixed when it was approved, never recalculated from a later setting.
CREATE OR REPLACE FUNCTION melarc.reschedule_judgement(p_order uuid, p_date date) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  codes constant text[] := ARRAY['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
  ord record;
  original date;
  run_state text;
  window_value jsonb;
  window_days integer;
  area_days jsonb;
  served text[];
  premium_new boolean := false;
  granted record;
  granted_limit date;
  limit_date date;
  window_then integer;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT r.* INTO ord FROM melarc.delivery_order_rows(ARRAY[p_order]) AS r;
  IF NOT FOUND OR ord.lane IS DISTINCT FROM 'DOORSTEP' THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN 'no_order';
  END IF;
  SELECT x.committed_date INTO original FROM public.delivery_commitment AS x WHERE x.order_id = p_order AND x.sequence = 1;
  SELECT r.state INTO run_state FROM public.delivery_stop AS s JOIN public.delivery_run AS r ON r.id = s.delivery_run_id
   WHERE s.order_id = p_order AND s.released_at IS NULL LIMIT 1;
  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  SELECT h.value INTO window_value FROM public.hub_setting AS h
   WHERE h.hub_id = ord.responsible_hub_id AND h.setting_key = 'delivery_reschedule_window_days' AND h.scope_ref = '' AND h.effective_from <= pg_catalog.clock_timestamp()
   ORDER BY h.effective_from DESC, h.version DESC LIMIT 1;
  IF ord.service_area IS NOT NULL THEN
    SELECT h.value -> 'days' INTO area_days FROM public.hub_setting AS h
     WHERE h.hub_id = ord.responsible_hub_id AND h.setting_key = 'service_area_base_fee' AND h.scope_ref = ord.service_area AND h.effective_from <= pg_catalog.clock_timestamp()
     ORDER BY h.effective_from DESC, h.version DESC LIMIT 1;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);

  IF ord.committed_date IS NULL OR original IS NULL THEN RETURN 'no_commitment'; END IF;
  IF p_date IS NULL OR pg_catalog.date_part('isodow', p_date) = 7 THEN RETURN 'not_an_operating_day'; END IF;
  IF ord.fulfilment_state IS NULL OR ord.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN RETURN 'not_before_dispatch'; END IF;
  IF run_state IS NOT NULL AND run_state <> 'DRAFT' THEN RETURN 'run_not_draft'; END IF;
  IF p_date < melarc.accra_today() THEN RETURN 'past'; END IF;
  IF p_date = ord.committed_date THEN RETURN 'no_change'; END IF;
  IF ord.parcel_held OR ord.dispute_held OR ord.vendor_held THEN RETURN 'held'; END IF;
  IF ord.held_through IS NOT NULL AND p_date <= ord.held_through THEN RETURN 'held_through'; END IF;
  IF window_value IS NULL THEN RETURN 'window_unset'; END IF;
  IF pg_catalog.jsonb_typeof(window_value) <> 'number' OR (window_value #>> '{}') !~ '^[0-9]{1,3}$' THEN RETURN 'window_invalid'; END IF;
  window_days := (window_value #>> '{}')::integer;
  IF window_days < 1 OR window_days > 365 THEN RETURN 'window_invalid'; END IF;
  -- THE ONE EXTENSION (B2): the parcel it was granted to, and no other, may be moved up to the limit fixed at its approval.
  limit_date := original + window_days;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT x.delivery_date_limit, x.date_relief, x.approved_at, x.expires_on - x.original_deadline AS days INTO granted FROM public.recipient_hold_extension AS x WHERE x.order_id = p_order;
  IF granted.approved_at IS NOT NULL AND coalesce(granted.date_relief, true) THEN
    granted_limit := granted.delivery_date_limit;
    IF granted_limit IS NULL AND granted.date_relief IS NULL THEN
      -- A grant made before its limit was kept: derived from the window in force when it was approved.
      PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
      SELECT CASE WHEN pg_catalog.jsonb_typeof(h.value) = 'number' AND (h.value #>> '{}') ~ '^[0-9]{1,3}$' THEN (h.value #>> '{}')::integer END INTO window_then
        FROM public.hub_setting AS h
       WHERE h.hub_id = ord.responsible_hub_id AND h.setting_key = 'delivery_reschedule_window_days' AND h.scope_ref = '' AND h.effective_from <= granted.approved_at
       ORDER BY h.effective_from DESC, h.version DESC LIMIT 1;
      granted_limit := original + window_then + granted.days;
    END IF;
    limit_date := GREATEST(limit_date, granted_limit);
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF p_date > limit_date THEN RETURN 'beyond_window'; END IF;
  -- The price, last (so that a verdict of it says every other rule is met, and the change goes to the controlled repricing): a destination of a corridor is served on the days its setting names, and a
  -- date off those days carries the off-day fee.
  IF ord.service_area IS NOT NULL THEN
    IF area_days IS NULL OR pg_catalog.jsonb_typeof(area_days) <> 'array' THEN RETURN 'service_days_unknown'; END IF;
    SELECT pg_catalog.array_agg(x.value) INTO served FROM pg_catalog.jsonb_array_elements_text(area_days) AS x(value);
    premium_new := NOT (codes[pg_catalog.date_part('isodow', p_date)::integer] = ANY (coalesce(served, ARRAY[]::text[])));
  END IF;
  IF premium_new IS DISTINCT FROM coalesce(ord.off_day_premium, false) THEN RETURN 'price_would_change'; END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- APPLYING AN INSTRUCTION, restated: the number, the purpose and the source together; the contact is the sender's or the recipient's own.
CREATE OR REPLACE FUNCTION melarc.apply_contact_instruction(p_instruction uuid, p_order uuid, p_record uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  key_now text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  applier uuid;
  found public.contact_instruction%ROWTYPE;
  fits boolean;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' OR key_now NOT IN ('hub.intake.itemize', 'dispatch.recipient_confirmation.work') THEN
    RAISE EXCEPTION 'an instruction is applied by the officer''s act that does what it says' USING ERRCODE = '42501';
  END IF;
  applier := melarc.current_principal_id();
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT i.* INTO found FROM public.contact_instruction AS i WHERE i.id = p_instruction FOR UPDATE;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF found.id IS NULL OR found.order_id IS DISTINCT FROM p_order
     OR NOT (melarc.hub_scope_mode() = 'ALL' OR found.responsible_hub_id = ANY (melarc.authorized_hub_ids())) THEN
    RAISE EXCEPTION 'no such instruction for this parcel' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=instruction_unknown';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  IF found.applied_at IS NOT NULL THEN
    RAISE EXCEPTION 'this instruction was applied already' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=instruction_applied';
  END IF;
  IF EXISTS (SELECT 1 FROM public.contact_instruction AS n WHERE n.order_id = p_order AND n.kind = found.kind AND n.recorded_at > found.recorded_at) THEN
    RAISE EXCEPTION 'a newer instruction overtakes this one' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=instruction_superseded';
  END IF;
  fits := CASE
    WHEN found.kind = 'CORRECTED_NUMBER' AND key_now = 'hub.intake.itemize' THEN (SELECT o.recipient ->> 'phone' FROM public."order" AS o WHERE o.id = p_order) = found.contact_number
    WHEN found.kind IN ('ALTERNATIVE_CONTACT', 'DIRECTIONS_HELPER') AND key_now = 'dispatch.recipient_confirmation.work'
      THEN EXISTS (SELECT 1 FROM public.order_contact AS k
                     JOIN public."order" AS o ON o.id = k.order_id
                    WHERE k.id = p_record AND k.order_id = p_order AND k.phone_e164 = found.contact_number AND k.state = 'ACTIVE'
                      AND k.purpose = CASE found.kind WHEN 'ALTERNATIVE_CONTACT' THEN 'ALTERNATIVE_LINE' ELSE 'DIRECTIONS_HELPER' END
                      AND k.source IN ('RECIPIENT', CASE WHEN o.vendor_organization_id IS NULL THEN 'INDIVIDUAL_SENDER' ELSE 'VENDOR' END))
    ELSE false END;
  IF NOT coalesce(fits, false) THEN
    RAISE EXCEPTION 'the act did not do what the instruction says' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=instruction_mismatch';
  END IF;
  UPDATE public.contact_instruction SET applied_by = applier, applied_at = pg_catalog.clock_timestamp(), applied_record_id = p_record WHERE id = found.id;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN found.responsible_hub_id;
END
$$;
--> statement-breakpoint
-- WHAT A NEW VERSION SETTLES, restated: one call's agreement holds only on its exact terms.
CREATE OR REPLACE FUNCTION melarc.settle_agreed_change(p_order uuid, p_previous uuid, p_next uuid, p_state text) RETURNS text
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  next_version public.recipient_contact_version%ROWTYPE;
  agreement uuid;
  answered boolean := false;
  asked_day date;
BEGIN
  SELECT v.* INTO next_version FROM public.recipient_contact_version AS v WHERE v.id = p_next;
  UPDATE public.location_change_request
     SET decision = 'APPLIED_BY_CHANGE', decided_at = pg_catalog.transaction_timestamp(), decided_by_type = 'STAFF', decided_by = melarc.current_principal_id(), resolved_version_id = p_next
   WHERE order_id = p_order AND decision IS NULL
     AND pg_catalog.btrim(requested_location ->> 'address') = pg_catalog.btrim(coalesce(next_version.destination ->> 'address', ''))
     AND pg_catalog.btrim(coalesce(requested_location ->> 'landmark', '')) = pg_catalog.btrim(coalesce(next_version.destination ->> 'landmark', ''));
  answered := FOUND;
  -- Another place applied while a request waits is a counterproposal: the request is closed as declined, and the parcel is called about the place now in force.
  IF (next_version.destination ->> 'address') IS DISTINCT FROM (SELECT v.destination ->> 'address' FROM public.recipient_contact_version AS v WHERE v.id = p_previous) THEN
    UPDATE public.location_change_request
       SET decision = 'DECLINED', decided_at = pg_catalog.transaction_timestamp(), decided_by_type = 'STAFF', decided_by = melarc.current_principal_id(), decision_note = 'Another place was applied instead', resolved_version_id = p_next
     WHERE order_id = p_order AND decision IS NULL;
    answered := answered OR FOUND;
  END IF;
  SELECT g.id INTO agreement
    FROM public.recipient_agreement AS g
    JOIN public."order" AS o ON o.id = g.order_id
   WHERE g.order_id = p_order AND g.applied_version_id IS NULL AND g.base_version_id = p_previous
     -- A day that moves always needs that day's own confirmation: nothing agreed before honours it.
     AND next_version.committed_date IS NOT DISTINCT FROM (SELECT v.committed_date FROM public.recipient_contact_version AS v WHERE v.id = p_previous)
     AND g.service_date IS NOT DISTINCT FROM next_version.committed_date
     AND pg_catalog.btrim(g.destination ->> 'address') = pg_catalog.btrim(coalesce(next_version.destination ->> 'address', ''))
     AND pg_catalog.btrim(coalesce(g.destination ->> 'landmark', '')) = pg_catalog.btrim(coalesce(next_version.destination ->> 'landmark', ''))
     -- What the recipient was told or, where the call spoke of no money, the amount then in force: silence never agrees to a higher charge.
     AND coalesce(g.recipient_amount_minor, g.amount_in_force_minor) = coalesce((o.payer_allocation ->> 'recipient_minor')::bigint, 0)
     -- The same official number, no later call that reached the recipient, and the place it asked for was not declined.
     AND next_version.official_phone IS NOT DISTINCT FROM (SELECT v.official_phone FROM public.recipient_contact_version AS v WHERE v.id = p_previous)
     AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS z
                      WHERE z.order_id = p_order AND z.id <> g.attempt_id AND NOT z.superseded AND z.outcome = 'SUCCESSFUL'
                        AND z.performed_at > (SELECT x.performed_at FROM public.recipient_contact_attempt AS x WHERE x.id = g.attempt_id))
     AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS x
                       JOIN public.location_change_request AS q ON q.id = x.location_change_request_id
                      WHERE x.id = g.attempt_id AND q.decision = 'DECLINED')
     AND (g.receiver_contact_id IS NULL OR EXISTS (SELECT 1 FROM public.order_contact AS c WHERE c.id = g.receiver_contact_id AND c.state = 'ACTIVE'))
     AND (g.recorded_at AT TIME ZONE 'Africa/Accra')::date = melarc.accra_today()
   ORDER BY g.recorded_at DESC LIMIT 1;
  IF agreement IS NOT NULL THEN
    UPDATE public.recipient_agreement SET applied_version_id = p_next, applied_at = pg_catalog.transaction_timestamp() WHERE id = agreement;
    RETURN 'CONFIRMED';
  END IF;
  IF p_state = 'DETAILS_CORRECTION_REQUIRED' AND NOT answered THEN
    SELECT a.requested_date INTO asked_day FROM public.recipient_contact_attempt AS a
     WHERE a.order_id = p_order AND a.pre_dispatch_outcome = 'reschedule' AND NOT a.superseded ORDER BY a.performed_at DESC, a.id DESC LIMIT 1;
    answered := asked_day IS NOT NULL AND asked_day = next_version.committed_date;
  END IF;
  IF p_state = 'DETAILS_CORRECTION_REQUIRED' AND answered THEN
    RETURN 'AWAITING';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- AN ISSUE IS TOLD AT ONCE, restated: the notice names the call it is about.
CREATE OR REPLACE FUNCTION melarc.tell_parcel_issue() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.checkpoint = 'PRE_DISPATCH' AND NOT NEW.superseded AND NEW.reason_snapshot ->> 'reason_code' IN ('RECIPIENT_DECLINED', 'FEE_DISPUTED', 'ORDER_DENIED') THEN
    PERFORM melarc.note_contact_notice(NEW.order_id, 'PARCEL_ISSUE_RAISED', NEW.id::text, (NEW.performed_at AT TIME ZONE 'Africa/Accra')::date,
                                       pg_catalog.jsonb_build_object('issue', NEW.reason_snapshot ->> 'reason_code', 'attempt_id', NEW.id,
                                                                     'about', CASE WHEN NEW.reason_snapshot ->> 'reason_code' = 'RECIPIENT_DECLINED' THEN 'REFUSAL' ELSE 'DISPUTE' END));
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- THE GUARD OF A PROMISE, restated: contact that failed is a reason of the system alone.
CREATE OR REPLACE FUNCTION melarc.delivery_commitment_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  held public."order"%ROWTYPE;
  before_row public.delivery_commitment%ROWTYPE;
  custody timestamp with time zone;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a commitment is never removed' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (pg_catalog.to_jsonb(NEW) - 'superseded_at' - 'default_date' - 'requested_date' - 'committed_date' - 'committed_window_start' - 'committed_window_end')
         IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'superseded_at' - 'default_date' - 'requested_date' - 'committed_date' - 'committed_window_start' - 'committed_window_end')
       OR (OLD.superseded_at IS NOT NULL AND NEW.superseded_at IS DISTINCT FROM OLD.superseded_at) THEN
      RAISE EXCEPTION 'a commitment is kept as it was: only its supersession is written, once' USING ERRCODE = '23514';
    END IF;
    -- The dates of the promise of an order that is NOT confirmed are rewritten by the amendment of that order, and by nothing else (the promise of a confirmed order is kept).
    IF NEW.default_date IS DISTINCT FROM OLD.default_date OR NEW.requested_date IS DISTINCT FROM OLD.requested_date OR NEW.committed_date IS DISTINCT FROM OLD.committed_date
       OR NEW.committed_window_start IS DISTINCT FROM OLD.committed_window_start OR NEW.committed_window_end IS DISTINCT FROM OLD.committed_window_end THEN
      SELECT * INTO held FROM public."order" AS o WHERE o.id = NEW.order_id;
      IF NOT FOUND OR held.locked_at IS NOT NULL OR NOT melarc.order_amended_here(NEW.order_id, NULL) THEN
        RAISE EXCEPTION 'the promise of an order is rewritten only by the amendment of an order that is not confirmed' USING ERRCODE = '23514';
      END IF;
      IF NEW.sequence <> 1 OR NEW.default_date IS DISTINCT FROM held.derived_delivery_date OR NEW.requested_date IS DISTINCT FROM held.requested_delivery_date
         OR NEW.committed_date IS DISTINCT FROM coalesce(held.requested_delivery_date, held.derived_delivery_date) THEN
        RAISE EXCEPTION 'the initial commitment is the order''s own dates: the default, what was asked, and what is promised' USING ERRCODE = '23514';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO held FROM public."order" AS o WHERE o.id = NEW.order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a commitment is of an order' USING ERRCODE = '23514';
  END IF;
  -- THE REVISION OF A PROMISE (SLICE-002, tasks C5 and B5; domain-model.md DeliveryCommitment): a new row after the one before it, which the same transaction superseded, and nothing of the
  -- original is changed: the platform's own function writes it as the system under the plan's capability (the rule of a rescheduling, the system's rollover, an officer's revision), the
  -- default date stays, the custody the promise counts from stays, and the cause and the party that asked are recorded.
  IF NEW.sequence > 1 THEN
    IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner' THEN
      RAISE EXCEPTION 'a promise is revised by the platform''s own function and by nothing else' USING ERRCODE = '23514';
    END IF;
    SELECT x.* INTO before_row FROM public.delivery_commitment AS x WHERE x.order_id = NEW.order_id AND x.sequence = NEW.sequence - 1;
    IF NOT FOUND OR before_row.superseded_at IS DISTINCT FROM pg_catalog.transaction_timestamp()
       OR NEW.superseded_at IS NOT NULL OR NEW.default_date IS DISTINCT FROM before_row.default_date THEN
      RAISE EXCEPTION 'a promise is revised beside the supersession of the one before it, and its default date stays' USING ERRCODE = '23514';
    END IF;
    IF NEW.change_reason_code IS NULL OR NEW.change_reason_code NOT IN ('CUSTOMER_DEFERRED', 'SENDER_SCHEDULED', 'CORRIDOR_SCHEDULE', 'MELARC_DELAY', 'CONTACT_UNSUCCESSFUL') OR NEW.requested_by_party IS NULL
       OR (NEW.change_reason_code = 'CONTACT_UNSUCCESSFUL' AND NEW.requested_by_party IS DISTINCT FROM 'SYSTEM') THEN
      RAISE EXCEPTION 'a revision of a promise says why and who asked' USING ERRCODE = '23514', DETAIL = 'reason=COMMITMENT_REASON_REQUIRED';
    END IF;
    NEW.responsible_hub_id := held.responsible_hub_id;
    NEW.sla_start_at := before_row.sla_start_at;
    NEW.created_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.sequence <> 1 OR NEW.superseded_at IS NOT NULL OR NEW.change_reason_code IS NOT NULL OR NEW.approved_by_staff_id IS NOT NULL THEN
    RAISE EXCEPTION 'only the initial commitment of an order is made so far: the revision of a promise is a task of its own' USING ERRCODE = '23514';
  END IF;
  IF NEW.default_date IS DISTINCT FROM held.derived_delivery_date OR NEW.requested_date IS DISTINCT FROM held.requested_delivery_date
     OR NEW.committed_date IS DISTINCT FROM coalesce(held.requested_delivery_date, held.derived_delivery_date) THEN
    RAISE EXCEPTION 'the initial commitment is the order''s own dates: the default, what was asked, and what is promised' USING ERRCODE = '23514';
  END IF;
  custody := melarc.pickup_custody_at(held.pickup_intake_id);
  IF custody IS NULL THEN
    RAISE EXCEPTION 'the moment custody passed cannot be read from the stop''s collection' USING ERRCODE = '23514', DETAIL = 'reason=COMMITMENT_SOURCE_UNRESOLVED';
  END IF;
  NEW.responsible_hub_id := held.responsible_hub_id;
  NEW.sla_start_at := custody;
  NEW.created_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- A CHANGE IS TOLD, restated: the notice keeps the recipient's name and whether the place moved, for the words of its entry.
CREATE OR REPLACE FUNCTION melarc.note_order_change(p_order uuid, p_previous uuid, p_next uuid, p_cause text) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  before_version public.recipient_contact_version%ROWTYPE;
  after_version public.recipient_contact_version%ROWTYPE;
  ord record;
  fee jsonb;
  change jsonb;
BEGIN
  -- A day the holding area's clock moves is told by its own status of the parcel (0226): one change, one notice.
  IF coalesce(pg_catalog.current_setting('melarc.held_requeue', true), '') = 'on' THEN
    RETURN false;
  END IF;
  SELECT v.* INTO before_version FROM public.recipient_contact_version AS v WHERE v.id = p_previous;
  SELECT v.* INTO after_version FROM public.recipient_contact_version AS v WHERE v.id = p_next;
  IF before_version.id IS NULL OR after_version.id IS NULL
     OR (before_version.committed_date IS NOT DISTINCT FROM after_version.committed_date
         AND (before_version.destination ->> 'address') IS NOT DISTINCT FROM (after_version.destination ->> 'address')
         AND (before_version.destination ->> 'landmark') IS NOT DISTINCT FROM (after_version.destination ->> 'landmark')) THEN
    RETURN false;
  END IF;
  SELECT o.code, o.responsible_hub_id, o.vendor_organization_id, o.recipient ->> 'name' AS recipient_name INTO ord FROM public."order" AS o WHERE o.id = p_order;
  SELECT pg_catalog.jsonb_build_object('sender_minor_before', (t.previous_terms #>> '{payer_allocation,sender_minor}')::bigint, 'sender_minor_after', (t.resulting_allocation ->> 'sender_minor')::bigint)
    INTO fee FROM public.order_terms_change AS t WHERE t.order_id = p_order AND t.state = 'APPROVED' AND t.decided_at = pg_catalog.transaction_timestamp();
  change := pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
    'order_code', ord.code, 'recipient_name', ord.recipient_name, 'cause', p_cause,
    'previous_date', before_version.committed_date, 'date', after_version.committed_date,
    'previous_address', CASE WHEN (before_version.destination ->> 'address') IS DISTINCT FROM (after_version.destination ->> 'address') THEN before_version.destination ->> 'address' END,
    'address', CASE WHEN (before_version.destination ->> 'address') IS DISTINCT FROM (after_version.destination ->> 'address') THEN after_version.destination ->> 'address' END,
    'place', CASE WHEN (before_version.destination ->> 'address') IS DISTINCT FROM (after_version.destination ->> 'address')
                    OR (before_version.destination ->> 'landmark') IS DISTINCT FROM (after_version.destination ->> 'landmark') THEN true END,
    'fee', fee));
  -- ONE CHANGE, ONE NOTICE: an act that moves the day and the place writes two versions in one transaction; the second joins the notice of the first, which keeps what each was before the act.
  UPDATE public.vendor_contact_notice AS n
     SET facts = n.facts || change || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('previous_date', n.facts -> 'previous_date', 'previous_address', n.facts -> 'previous_address')),
         service_date = after_version.committed_date
   WHERE n.order_id = p_order AND n.kind = 'ORDER_CHANGED' AND n.decided_at = pg_catalog.transaction_timestamp();
  IF FOUND THEN
    RETURN true;
  END IF;
  INSERT INTO public.vendor_contact_notice (id, order_id, responsible_hub_id, audience, vendor_organization_id, kind, cause_key, service_date, channels, facts, decided_by_type, decided_by)
  VALUES (pg_catalog.uuidv7(), p_order, ord.responsible_hub_id, CASE WHEN ord.vendor_organization_id IS NULL THEN 'INDIVIDUAL_SENDER' ELSE 'VENDOR' END, ord.vendor_organization_id,
          'ORDER_CHANGED', p_next::text, after_version.committed_date,
          CASE WHEN ord.vendor_organization_id IS NULL THEN ARRAY[]::text[] ELSE ARRAY['PORTAL'] END,
          change, 'SYSTEM', NULL)
  ON CONFLICT ON CONSTRAINT vendor_contact_notice_once DO NOTHING;
  RETURN true;
END
$$;
--> statement-breakpoint
-- THE HELD ORDERS, remade: the open review first, with the issue beside it, the review day and the date limit of an extension.
DROP FUNCTION melarc.held_parcel_facts(uuid[]);
--> statement-breakpoint
CREATE FUNCTION melarc.held_parcel_facts(p_ids uuid[])
RETURNS TABLE (
  order_id uuid,
  order_code text,
  hub_id uuid,
  recipient_name text,
  category text,
  confirmation_state text,
  fulfilment_state text,
  held_since timestamptz,
  failed_days integer,
  contact_owner text,
  committed_date date,
  last_reason text,
  follow_up_purpose text,
  follow_up_date date,
  follow_up_note text,
  extension_expires_on date,
  next_step text,
  custody text,
  instruction_type text,
  instruction_source text,
  instruction_at timestamptz,
  issue text,
  senior_reason text,
  senior_opened_at timestamptz,
  review_on date,
  extension_date_limit date
)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT o.id, o.code, o.responsible_hub_id, o.recipient ->> 'name',
         x.category, c.state, o.fulfilment_state, e.held_since, e.failed_days,
         CASE WHEN x.category IN ('PHYSICAL', 'DISPUTE', 'ESCALATED') THEN 'OPS' WHEN c.state = 'CONFIRMED' THEN NULL WHEN c.state IN ('DETAILS_CORRECTION_REQUIRED', 'REFUSED', 'ESCALATED') OR melarc.contact_moved_to_ops(o.id) THEN 'OPS' ELSE 'RIDER' END,
         d.committed_date,
         (SELECT a.reason_snapshot ->> 'reason_code' FROM public.recipient_contact_attempt AS a
           WHERE a.order_id = o.id AND NOT a.superseded AND a.reason_snapshot IS NOT NULL ORDER BY a.performed_at DESC, a.id DESC LIMIT 1),
         f.purpose, f.follow_up_date, f.note,
         CASE WHEN ext.returned_at IS NULL AND (e.held_since IS NULL OR ext.approved_at >= e.held_since) THEN ext.expires_on END,
         CASE x.category
           WHEN 'PHYSICAL' THEN 'RESOLVE_PHYSICAL_HOLD'
           WHEN 'REFUSAL' THEN 'RECORD_AGREEMENT_AND_VENDOR_CONFIRMATION'
           WHEN 'DISPUTE' THEN 'RESOLVE_DISPUTE'
           WHEN 'ESCALATED' THEN 'SENIOR_REVIEW_RETURN_RECOMMENDED'
           WHEN 'ARRANGEMENT' THEN 'DECIDE_ARRANGEMENT'
           WHEN 'CONTACT' THEN CASE
             WHEN EXISTS (SELECT 1 FROM public.contact_instruction AS i WHERE i.order_id = o.id AND i.applied_at IS NULL AND i.recorded_at >= e.held_since
                             AND i.kind IN ('CORRECTED_NUMBER', 'ALTERNATIVE_CONTACT', 'DIRECTIONS_HELPER')) THEN 'APPLY_SENDER_INSTRUCTION'
             WHEN melarc.contact_moved_to_ops(o.id) THEN 'OPS_CONTACT_WITH_SENDER_HELP' ELSE 'CALL_AGAIN' END
           ELSE 'CALL_ON_THE_DAY'
         END,
         -- WHO ANSWERS FOR THE PARCEL: the holder a physical hold names, a report that it is not where the load says, or the hub (a parcel that has left with its rider is not held here).
         coalesce((SELECT p.accountable_holder_type FROM public.parcel_hold AS p WHERE p.order_id = o.id AND p.released_at IS NULL ORDER BY p.recorded_at DESC LIMIT 1),
                  CASE WHEN EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS q WHERE q.state = 'OPEN' AND q.order_id = o.id) THEN 'UNDER_REPORT'
                       WHEN o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN 'HUB' ELSE 'RIDER' END),
         ins.instruction_type, ins.instruction_source, ins.instruction_at,
         CASE WHEN e.refused THEN 'REFUSAL' ELSE dsp.issue END,
         CASE WHEN x.category = 'ESCALATED' THEN review.reason_code END,
         CASE WHEN x.category = 'ESCALATED' THEN review.escalated_at END,
         -- THE REVIEW: the expiry of a running extension of this hold, or the review day, counted in Accra.
         CASE WHEN e.held_since IS NOT NULL THEN
           CASE WHEN ext.returned_at IS NULL AND ext.approved_at >= e.held_since THEN ext.expires_on
                ELSE (e.held_since AT TIME ZONE 'Africa/Accra')::date + melarc.hold_days(o.responsible_hub_id, 'hold_review_days') END
         END,
         CASE WHEN coalesce(ext.date_relief, true) THEN ext.delivery_date_limit END
    FROM public."order" AS o
    JOIN public.recipient_confirmation AS c ON c.order_id = o.id
    LEFT JOIN LATERAL (SELECT z.committed_date, z.requested_by_party, z.sequence FROM public.delivery_commitment AS z WHERE z.order_id = o.id AND z.superseded_at IS NULL LIMIT 1) AS d ON true
    CROSS JOIN LATERAL melarc.hold_episode(o.id) AS e
    LEFT JOIN LATERAL (SELECT CASE WHEN 'ORDER_DENIED' = ANY (od.reasons) THEN 'ORDER_DENIED' ELSE 'FEE_DISPUTED' END AS issue FROM melarc.open_disputes(ARRAY[o.id]) AS od) AS dsp ON true
    LEFT JOIN LATERAL (SELECT y.reason_code, y.escalated_at FROM public.recipient_escalation AS y WHERE y.order_id = o.id AND y.escalated_at >= e.held_since ORDER BY y.escalated_at DESC LIMIT 1) AS review ON true
    CROSS JOIN LATERAL (SELECT CASE
        WHEN EXISTS (SELECT 1 FROM public.parcel_hold AS p WHERE p.order_id = o.id AND p.released_at IS NULL)
          OR EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS q WHERE q.state = 'OPEN' AND q.order_id = o.id) THEN 'PHYSICAL'
        WHEN o.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN NULL
        -- THE SENIOR QUEUE FIRST: an open review is Senior Ops's, whatever issue holds the parcel (the issue is shown beside it).
        WHEN e.held_since IS NOT NULL AND melarc.senior_review_open(o.id, e.held_since) THEN 'ESCALATED'
        WHEN e.refused THEN 'REFUSAL'
        WHEN e.disputed THEN 'DISPUTE'
        WHEN c.state = 'ESCALATED' THEN 'ESCALATED'
        WHEN c.state = 'DETAILS_CORRECTION_REQUIRED' THEN 'ARRANGEMENT'
        WHEN c.state <> 'CONFIRMED' AND e.held_since IS NOT NULL THEN 'CONTACT'
        WHEN c.state = 'AWAITING_ATTEMPT' AND d.sequence > 1 AND d.requested_by_party IN ('RECIPIENT', 'SENDER') AND d.committed_date > melarc.accra_today() THEN 'SCHEDULED'
      END AS category) AS x
    LEFT JOIN LATERAL (SELECT u.purpose, u.follow_up_date, u.note FROM public.recipient_hold_follow_up AS u
                        WHERE u.order_id = o.id AND (e.held_since IS NULL OR u.recorded_at >= e.held_since) ORDER BY u.recorded_at DESC LIMIT 1) AS f ON x.category IS NOT NULL
    LEFT JOIN public.recipient_hold_extension AS ext ON ext.order_id = o.id
    -- The sender's latest instruction of this hold, from its portal or recorded by an officer.
    LEFT JOIN LATERAL (SELECT u.instruction_type, u.instruction_source, u.instruction_at
                         FROM (SELECT v.instruction_type, 'PORTAL'::text AS instruction_source, v.recorded_at AS instruction_at FROM public.vendor_hold_instruction AS v WHERE v.order_id = o.id
                               UNION ALL
                               SELECT i.kind, i.source, i.recorded_at FROM public.contact_instruction AS i WHERE i.order_id = o.id) AS u
                        WHERE e.held_since IS NULL OR u.instruction_at >= e.held_since ORDER BY u.instruction_at DESC LIMIT 1) AS ins ON x.category IS NOT NULL
   WHERE o.id = ANY (p_ids) AND o.lane = 'DOORSTEP' AND x.category IS NOT NULL
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.held_parcel_facts(uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.held_parcel_facts(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.held_parcel_facts(uuid[]) TO melarc_owner;
--> statement-breakpoint
-- THE PAGE OF THE HOLDING AREA, remade with the columns above.
DROP FUNCTION melarc.list_held_parcels(uuid, text, integer, timestamptz, uuid);
--> statement-breakpoint
CREATE FUNCTION melarc.list_held_parcels(p_hub uuid, p_category text, p_limit integer, p_after_at timestamptz, p_after_id uuid)
RETURNS TABLE (
  order_id uuid, order_code text, hub_id uuid, recipient_name text, category text, confirmation_state text, fulfilment_state text, held_since timestamptz, failed_days integer,
  contact_owner text, committed_date date, last_reason text, follow_up_purpose text, follow_up_date date, follow_up_note text, extension_expires_on date, next_step text,
  custody text, instruction_type text, instruction_source text, instruction_at timestamptz, issue text, senior_reason text, senior_opened_at timestamptz, review_on date, extension_date_limit date, sort_at timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  hubs uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.read' THEN
    RAISE EXCEPTION 'the holding area is read by staff under the key that reads dispatch' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 101 THEN
    RAISE EXCEPTION 'a page of the holding area' USING ERRCODE = '22023';
  END IF;
  -- The hubs the caller's key reaches, narrowed to the one asked for; a hub outside them holds nothing for the caller.
  hubs := CASE WHEN melarc.hub_scope_mode() = 'ALL' THEN CASE WHEN p_hub IS NULL THEN NULL ELSE ARRAY[p_hub] END
               ELSE ARRAY(SELECT x FROM pg_catalog.unnest(melarc.authorized_hub_ids()) AS x WHERE p_hub IS NULL OR x = p_hub) END;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  RETURN QUERY
    SELECT f.*, coalesce(f.held_since, '9999-12-31 00:00:00+00'::timestamptz) AS sort_at
      FROM melarc.held_parcel_facts(melarc.held_candidates(hubs)) AS f
     WHERE (p_category IS NULL OR f.category = p_category)
       AND (p_after_id IS NULL OR (coalesce(f.held_since, '9999-12-31 00:00:00+00'::timestamptz), f.order_id) > (p_after_at, p_after_id))
     ORDER BY coalesce(f.held_since, '9999-12-31 00:00:00+00'::timestamptz), f.order_id
     LIMIT p_limit;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.list_held_parcels(uuid, text, integer, timestamptz, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.list_held_parcels(uuid, text, integer, timestamptz, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.list_held_parcels(uuid, text, integer, timestamptz, uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE EXTENSION, remade: the date limit anchored to its own deadline and kept at approval; refused, as before, once the hold's days are gone.
DROP FUNCTION melarc.decide_hold_extension(uuid, text, text, boolean);
--> statement-breakpoint
CREATE FUNCTION melarc.decide_hold_extension(p_order uuid, p_reason text, p_vendor_agreement text, p_senior boolean)
RETURNS TABLE (out_hub uuid, out_expires_on date, out_original_deadline date, out_late boolean, out_date_limit date)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  hub uuid;
  episode record;
  review_days integer;
  extension_days integer;
  deadline date;
  expires date;
  state_now text;
  window_days integer;
  original date;
  date_limit date;
  date_relief boolean;
  vendor uuid;
BEGIN
  hub := melarc.locked_held_order(p_order, 'dispatch.recipient_confirmation.work');
  IF NOT coalesce(p_senior, false) THEN
    RAISE EXCEPTION 'an extension is Senior Ops''s' USING ERRCODE = '23514', DETAIL = 'reason=INSUFFICIENT_AUTHORITY', HINT = 'rule=senior';
  END IF;
  IF nullif(pg_catalog.btrim(coalesce(p_reason, '')), '') IS NULL OR nullif(pg_catalog.btrim(coalesce(p_vendor_agreement, '')), '') IS NULL THEN
    RAISE EXCEPTION 'an extension records the reason and the Vendor''s agreement' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED', HINT = 'rule=note_required';
  END IF;
  review_days := melarc.hold_days(hub, 'hold_review_days');
  extension_days := melarc.hold_days(hub, 'hold_extension_days');
  window_days := melarc.hold_days(hub, 'delivery_reschedule_window_days');
  IF review_days IS NULL OR extension_days IS NULL OR window_days IS NULL THEN
    RAISE EXCEPTION 'the holding area''s numbers are not set for this hub' USING ERRCODE = '23514', DETAIL = 'reason=SETTING_MISSING', HINT = 'rule=hold_settings';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT e.* INTO episode FROM melarc.hold_episode(p_order) AS e;
  SELECT c.state INTO state_now FROM public.recipient_confirmation AS c WHERE c.order_id = p_order;
  IF episode.held_since IS NULL OR state_now = 'CONFIRMED' THEN
    RAISE EXCEPTION 'an extension is of a held parcel' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_held';
  END IF;
  -- The extension rests on the Vendor''s agreement. Who agrees for an individual sender is not ruled, so none is granted (the safe restriction).
  SELECT o.vendor_organization_id INTO vendor FROM public."order" AS o WHERE o.id = p_order;
  IF vendor IS NULL THEN
    RAISE EXCEPTION 'an extension rests on a Vendor''s agreement, and this parcel has an individual sender' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=extension_needs_vendor';
  END IF;
  IF EXISTS (SELECT 1 FROM public.recipient_hold_extension AS x WHERE x.order_id = p_order) THEN
    RAISE EXCEPTION 'a parcel takes one extension, ever' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=extension_used';
  END IF;
  deadline := (episode.held_since AT TIME ZONE 'Africa/Accra')::date + review_days;
  expires := deadline + extension_days;
  SELECT x.committed_date INTO original FROM public.delivery_commitment AS x WHERE x.order_id = p_order AND x.sequence = 1;
  date_limit := original + window_days + extension_days;
  -- EACH LIMIT IS ANCHORED TO ITS OWN DEADLINE: a grant after the hold's own days are gone is refused, as before; an expired date limit is never given.
  IF expires <= melarc.accra_today() THEN
    RAISE EXCEPTION 'measured from the original deadline the extension is already over' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=extension_deadline_passed';
  END IF;
  date_relief := coalesce(date_limit >= melarc.accra_today(), false);
  INSERT INTO public.recipient_hold_extension (order_id, responsible_hub_id, reason, vendor_agreement, approved_by, approved_at, original_deadline, expires_on, late_approval, date_relief, delivery_date_limit)
  VALUES (p_order, hub, pg_catalog.btrim(p_reason), pg_catalog.btrim(p_vendor_agreement), melarc.current_principal_id(), pg_catalog.transaction_timestamp(), deadline, expires, melarc.accra_today() > deadline,
          date_relief, CASE WHEN date_relief THEN date_limit END);
  IF state_now = 'ESCALATED' THEN
    UPDATE public.recipient_confirmation SET state = 'AWAITING_ATTEMPT', escalated_at = NULL WHERE order_id = p_order;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT hub, expires, deadline, melarc.accra_today() > deadline, CASE WHEN date_relief THEN date_limit END;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.decide_hold_extension(uuid, text, text, boolean) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.decide_hold_extension(uuid, text, text, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.decide_hold_extension(uuid, text, text, boolean) TO melarc_api_runtime;
--> statement-breakpoint
-- WHAT THE LANE NEEDS FOR ONE NOTICE, remade: which notice, its facts, and whether what it tells still stands, judged by one rule.
DROP FUNCTION melarc.notification_contact_notice();
--> statement-breakpoint
CREATE FUNCTION melarc.notification_contact_notice() RETURNS TABLE (notice_id uuid, kind text, facts jsonb, destination text, order_code text, recipient_name text, still_current boolean, channels text[], text_current boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  notice_id uuid;
  notice public.vendor_contact_notice%ROWTYPE;
  ord record;
  state_now text;
  phone text;
  current_now boolean := true;
  text_now boolean;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'notification' OR melarc.outbox_id() IS NULL THEN
    RAISE EXCEPTION 'a contact notice is read by the notification lane, for the envelope it works on' USING ERRCODE = '42501';
  END IF;
  SELECT (x.payload ->> 'notice')::uuid INTO notice_id FROM public.outbox AS x
   WHERE x.id = melarc.outbox_id() AND x.event_type LIKE 'order.contact.%';
  IF notice_id IS NULL THEN
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT n.* INTO notice FROM public.vendor_contact_notice AS n WHERE n.id = notice_id;
  SELECT o.code, o.recipient ->> 'name' AS name, o.vendor_organization_id, o.fulfilment_state INTO ord FROM public."order" AS o WHERE o.id = notice.order_id;
  SELECT c.state INTO state_now FROM public.recipient_confirmation AS c WHERE c.order_id = notice.order_id;
  IF ord.vendor_organization_id IS NOT NULL THEN
    SELECT v.contact_phone INTO phone FROM public.vendor_organization AS v WHERE v.id = ord.vendor_organization_id;
  END IF;
  current_now := melarc.contact_notice_current(notice.id);
  text_now := current_now;
  -- A VENDOR'S ONE REMINDER TEXT OF THE DAY speaks for every parcel reminded that day: it is still needed while any of them waits for the Vendor's word.
  IF notice.kind = 'HOLD_REMINDER' AND ord.vendor_organization_id IS NOT NULL THEN
    text_now := EXISTS (SELECT 1 FROM public.vendor_contact_notice AS n
                         WHERE n.vendor_organization_id = ord.vendor_organization_id AND n.kind = 'HOLD_REMINDER' AND n.service_date = notice.service_date
                           AND melarc.contact_notice_current(n.id));
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF notice.id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT notice.id, notice.kind, notice.facts, phone, ord.code, ord.name, current_now, notice.channels, text_now;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.notification_contact_notice() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.notification_contact_notice() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.notification_contact_notice() TO melarc_worker_cap_notification;
--> statement-breakpoint
-- A PARCEL'S CONTACT EXCEPTION, restated: what each channel of a notice became for an officer, and what was published for its Vendor; whether the notice still stands.
CREATE OR REPLACE FUNCTION melarc.order_contact_exception(p_order uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  caller text := melarc.principal_type();
  organisation uuid;
  hub uuid;
  ord_hub uuid;
  held record;
  answer jsonb;
  staff boolean;
BEGIN
  IF coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'delivery.read' OR caller NOT IN ('STAFF', 'VENDOR') OR caller IS NULL THEN
    RAISE EXCEPTION 'a contact exception is read by an officer or by the Vendor of the order' USING ERRCODE = '42501';
  END IF;
  staff := caller = 'STAFF';
  IF NOT staff THEN
    organisation := melarc.current_vendor_organization_id();
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.responsible_hub_id INTO ord_hub FROM public."order" AS o WHERE o.id = p_order AND o.lane = 'DOORSTEP' AND (staff OR o.vendor_organization_id = organisation);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF ord_hub IS NULL OR (staff AND NOT (melarc.hub_scope_mode() = 'ALL' OR ord_hub = ANY (melarc.authorized_hub_ids()))) THEN
    RAISE EXCEPTION 'no such order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_order';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT f.* INTO held FROM melarc.held_parcel_facts(ARRAY[p_order]) AS f;
  answer := pg_catalog.jsonb_build_object(
    'order_id', p_order,
    'vendor_organization_id', CASE WHEN staff THEN (SELECT o.vendor_organization_id FROM public."order" AS o WHERE o.id = p_order) END,
    'hold', CASE WHEN held.order_id IS NOT NULL THEN pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
              'category', held.category, 'held_since', held.held_since, 'committed_date', held.committed_date, 'issue', held.issue,
              'review_on', held.review_on, 'extension_expires_on', held.extension_expires_on, 'extension_date_limit', held.extension_date_limit,
              'senior_review_opened_at', CASE WHEN staff THEN held.senior_opened_at END, 'next_step', CASE WHEN staff THEN held.next_step END)) END,
    'instructions', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
              'id', i.id, 'source', i.source, 'kind', i.kind, 'contact_number', i.contact_number, 'contact_name', i.contact_name, 'note', i.note, 'recorded_at', i.recorded_at,
              'from_name', i.from_name, 'from_role', i.from_role, 'applied_at', i.applied_at, 'recorded_by', CASE WHEN staff THEN i.recorded_by END)) ORDER BY i.recorded_at, i.id)
            FROM public.contact_instruction AS i WHERE i.order_id = p_order), '[]'::jsonb),
    'hold_instructions', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
              'id', i.id, 'type', i.instruction_type, 'note', i.note, 'recorded_at', i.recorded_at, 'recorded_by', CASE WHEN staff THEN i.recorded_by END)) ORDER BY i.recorded_at, i.id)
            FROM public.vendor_hold_instruction AS i WHERE i.order_id = p_order), '[]'::jsonb),
    'notices', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
              'id', n.id, 'kind', n.kind, 'channels', pg_catalog.to_jsonb(n.channels), 'service_date', n.service_date, 'decided_at', n.decided_at, 'facts', n.facts,
              'current', melarc.contact_notice_current(n.id), 'deliveries', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('channel', m.channel, 'state', m.state, 'suppression_reason', m.suppression_reason,
                                              'outcome_class', m.outcome_class, 'template_version', m.template_version, 'message_kind', m.message_kind, 'parameters', m.parameters) ORDER BY m.channel, m.created_at, m.id)
                                      FROM public.notification AS m WHERE m.contact_notice_id = n.id), '[]'::jsonb)) ORDER BY n.decided_at, n.id)
            FROM public.vendor_contact_notice AS n WHERE n.order_id = p_order), '[]'::jsonb));
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN answer;
END
$$;
--> statement-breakpoint
-- WHAT THE SENDER HAS DONE ABOUT A HOLD since an instant: an instruction it can be acted on (its Vendor's, or a number or contact it sent), never a note.
CREATE FUNCTION melarc.sender_instructed(p_order uuid, p_since timestamptz) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.vendor_hold_instruction AS i WHERE i.order_id = p_order AND i.recorded_at >= p_since)
      OR EXISTS (SELECT 1 FROM public.contact_instruction AS i WHERE i.order_id = p_order AND i.recorded_at >= p_since AND i.kind IN ('CORRECTED_NUMBER', 'ALTERNATIVE_CONTACT', 'DIRECTIONS_HELPER'))
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.sender_instructed(uuid, timestamptz) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.sender_instructed(uuid, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.sender_instructed(uuid, timestamptz) TO melarc_owner;
--> statement-breakpoint
-- WHETHER WHAT A NOTICE TELLS STILL STANDS, asked before it is published or sent: a change of date or place stays true; an issue holds while the call that raised it is open (another problem never revives it);
-- a contact matter holds while the hold it was decided in waits, nobody was reached since, the number it failed on is still official and, for a request, the sender has not acted.
CREATE FUNCTION melarc.contact_notice_current(p_notice uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  notice public.vendor_contact_notice%ROWTYPE;
  fulfilment text;
  state_now text;
  episode record;
  about text;
  cause uuid;
BEGIN
  SELECT n.* INTO notice FROM public.vendor_contact_notice AS n WHERE n.id = p_notice;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF notice.kind = 'ORDER_CHANGED' THEN
    RETURN true;
  END IF;
  SELECT o.fulfilment_state INTO fulfilment FROM public."order" AS o WHERE o.id = notice.order_id;
  IF fulfilment IS NULL OR fulfilment NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN
    RETURN false;
  END IF;
  about := notice.facts ->> 'about';
  IF notice.kind = 'PARCEL_ISSUE_RAISED' OR about IN ('REFUSAL', 'DISPUTE') THEN
    cause := (notice.facts ->> 'attempt_id')::uuid;
    IF cause IS NULL OR NOT EXISTS (
         SELECT 1 FROM public.recipient_contact_attempt AS a
          WHERE a.id = cause AND a.order_id = notice.order_id AND NOT a.superseded
            AND ((a.reason_snapshot ->> 'reason_code' = 'RECIPIENT_DECLINED'
                    AND NOT EXISTS (SELECT 1 FROM public.recipient_refusal_reinstatement AS x WHERE x.attempt_id = a.id AND x.reinstated_at IS NOT NULL))
              OR (a.reason_snapshot ->> 'reason_code' IN ('FEE_DISPUTED', 'ORDER_DENIED')
                    AND NOT EXISTS (SELECT 1 FROM public.recipient_dispute_resolution AS r WHERE r.attempt_id = a.id)))) THEN
      RETURN false;
    END IF;
    RETURN notice.kind <> 'HOLD_REMINDER' OR NOT melarc.sender_instructed(notice.order_id, notice.decided_at);
  END IF;
  SELECT c.state INTO state_now FROM public.recipient_confirmation AS c WHERE c.order_id = notice.order_id;
  IF fulfilment <> 'AWAITING_RECIPIENT_CONFIRMATION' OR state_now = 'CONFIRMED' THEN
    RETURN false;
  END IF;
  SELECT e.* INTO episode FROM melarc.hold_episode(notice.order_id) AS e;
  IF episode.held_since IS NULL OR episode.held_since > notice.decided_at THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS a
              WHERE a.order_id = notice.order_id AND a.checkpoint = 'PRE_DISPATCH' AND NOT a.superseded AND a.performed_at > notice.decided_at
                AND (a.outcome = 'SUCCESSFUL' OR a.reason_snapshot ->> 'reason_code' IN ('RECIPIENT_DECLINED', 'FEE_DISPUTED', 'ORDER_DENIED'))) THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM public.recipient_contact_version AS v JOIN public.recipient_contact_version AS w ON w.order_id = v.order_id AND w.generation = v.generation - 1
              WHERE v.order_id = notice.order_id AND v.created_at > notice.decided_at AND v.official_phone IS DISTINCT FROM w.official_phone) THEN
    RETURN false;
  END IF;
  IF about = 'ARRANGEMENT' AND state_now <> 'DETAILS_CORRECTION_REQUIRED' THEN
    RETURN false;
  END IF;
  -- A status that names a next call that has passed is no longer news.
  IF notice.kind = 'PARCEL_HELD_STATUS' THEN
    RETURN coalesce((notice.facts ->> 'date')::date >= melarc.accra_today(), false);
  END IF;
  RETURN NOT melarc.sender_instructed(notice.order_id, notice.decided_at);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.contact_notice_current(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.contact_notice_current(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.contact_notice_current(uuid) TO melarc_owner;
--> statement-breakpoint
-- THE AMOUNT IN FORCE WHEN A CALL AGREED, written by the database: a call that said nothing of money agreed to that amount and to nothing higher.
CREATE FUNCTION melarc.keep_agreed_amount() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT coalesce((o.payer_allocation ->> 'recipient_minor')::bigint, 0) INTO NEW.amount_in_force_minor FROM public."order" AS o WHERE o.id = NEW.order_id;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.keep_agreed_amount() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.keep_agreed_amount() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.keep_agreed_amount() TO melarc_owner;
--> statement-breakpoint
CREATE TRIGGER "recipient_agreement_amount_kept" BEFORE INSERT ON "recipient_agreement"
  FOR EACH ROW EXECUTE FUNCTION melarc.keep_agreed_amount();
--> statement-breakpoint
-- AN OFFICER READS WHAT BECAME OF A NOTICE'S MESSAGES (X119), through the parcel's exception read alone.
CREATE POLICY "notification_contact_read" ON "notification" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner' AND contact_notice_id IS NOT NULL
    ELSE false
  END
);
--> statement-breakpoint
ALTER FUNCTION melarc.contact_moved_to_ops(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.contact_moved_to_ops(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.contact_moved_to_ops(uuid) TO melarc_owner;
--> statement-breakpoint
ALTER FUNCTION melarc.turn_hold_clock(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.turn_hold_clock(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.turn_hold_clock(uuid) TO melarc_owner;
--> statement-breakpoint
ALTER FUNCTION melarc.place_in_senior_review(uuid, text, text, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.place_in_senior_review(uuid, text, text, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.place_in_senior_review(uuid, text, text, uuid) TO melarc_owner;
--> statement-breakpoint
ALTER FUNCTION melarc.reschedule_judgement(uuid, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.reschedule_judgement(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.reschedule_judgement(uuid, date) TO melarc_owner;
--> statement-breakpoint
ALTER FUNCTION melarc.apply_contact_instruction(uuid, uuid, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.apply_contact_instruction(uuid, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.apply_contact_instruction(uuid, uuid, uuid) TO melarc_api_runtime;
--> statement-breakpoint
ALTER FUNCTION melarc.tell_parcel_issue() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.tell_parcel_issue() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.tell_parcel_issue() TO melarc_owner;
--> statement-breakpoint
ALTER FUNCTION melarc.order_contact_exception(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.order_contact_exception(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.order_contact_exception(uuid) TO melarc_api_runtime;
