CREATE TABLE "contact_instruction" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"source" text NOT NULL,
	"kind" text NOT NULL,
	"from_name" text,
	"from_role" text,
	"contact_number" text,
	"contact_name" text,
	"note" text,
	"recorded_by_type" text NOT NULL,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"applied_by" uuid,
	"applied_at" timestamp with time zone,
	"applied_record_id" uuid,
	CONSTRAINT "contact_instruction_source_closed" CHECK ("contact_instruction"."source" IN ('PORTAL', 'WHATSAPP', 'TELEPHONE', 'SMS_REPLY')),
	CONSTRAINT "contact_instruction_kind_closed" CHECK ("contact_instruction"."kind" IN ('CORRECTED_NUMBER', 'ALTERNATIVE_CONTACT', 'DIRECTIONS_HELPER', 'CLARIFICATION', 'NOTE', 'NO_FURTHER_INFORMATION')),
	CONSTRAINT "contact_instruction_recorder" CHECK ("contact_instruction"."recorded_by_type" IN ('STAFF', 'VENDOR') AND ("contact_instruction"."recorded_by_type" = 'VENDOR') = ("contact_instruction"."source" = 'PORTAL')),
	CONSTRAINT "contact_instruction_number" CHECK ("contact_instruction"."contact_number" IS NULL OR "contact_instruction"."contact_number" ~ '^\+[1-9][0-9]{7,14}$'),
	CONSTRAINT "contact_instruction_applied_together" CHECK (("contact_instruction"."applied_by" IS NULL) = ("contact_instruction"."applied_at" IS NULL) AND ("contact_instruction"."applied_record_id" IS NULL OR "contact_instruction"."applied_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "recipient_escalation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"reason_code" text NOT NULL,
	"note" text,
	"escalated_by" uuid,
	"escalated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "recipient_escalation_reason_closed" CHECK ("recipient_escalation"."reason_code" IN ('NUMBER_UNREACHABLE_VENDOR_UNRESPONSIVE', 'RECIPIENT_NO_DATE', 'ADDRESS_UNRESOLVED', 'HOLD_REVIEW_14_DAYS', 'HOLD_EXTENSION_EXPIRED')),
	CONSTRAINT "recipient_escalation_officer_note" CHECK ("recipient_escalation"."escalated_by" IS NULL OR length(btrim(coalesce("recipient_escalation"."note", ''))) > 0)
);
--> statement-breakpoint
CREATE TABLE "recipient_hold_extension" (
	"order_id" uuid PRIMARY KEY NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"vendor_agreement" text NOT NULL,
	"approved_by" uuid NOT NULL,
	"approved_at" timestamp with time zone NOT NULL,
	"original_deadline" date NOT NULL,
	"expires_on" date NOT NULL,
	"late_approval" boolean NOT NULL,
	"returned_at" timestamp with time zone,
	CONSTRAINT "recipient_hold_extension_facts" CHECK (length(btrim("recipient_hold_extension"."reason")) > 0 AND length(btrim("recipient_hold_extension"."vendor_agreement")) > 0 AND "recipient_hold_extension"."expires_on" > "recipient_hold_extension"."original_deadline")
);
--> statement-breakpoint
CREATE TABLE "recipient_hold_follow_up" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"follow_up_date" date,
	"note" text NOT NULL,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recipient_hold_follow_up_purpose_closed" CHECK ("recipient_hold_follow_up"."purpose" IN ('FOLLOW_UP', 'DISPATCH_REVIEW')),
	CONSTRAINT "recipient_hold_follow_up_dated" CHECK ("recipient_hold_follow_up"."purpose" <> 'FOLLOW_UP' OR "recipient_hold_follow_up"."follow_up_date" IS NOT NULL),
	CONSTRAINT "recipient_hold_follow_up_note_not_blank" CHECK (length(btrim("recipient_hold_follow_up"."note")) > 0)
);
--> statement-breakpoint
CREATE TABLE "recipient_refusal_reinstatement" (
	"attempt_id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"recipient_agreed_at" timestamp with time zone,
	"recipient_recorded_by" uuid,
	"recipient_note" text,
	"vendor_confirmed_at" timestamp with time zone,
	"vendor_recorded_by" uuid,
	"vendor_note" text,
	"reinstated_at" timestamp with time zone,
	CONSTRAINT "recipient_refusal_reinstatement_recipient_together" CHECK (("recipient_refusal_reinstatement"."recipient_agreed_at" IS NULL) = ("recipient_refusal_reinstatement"."recipient_recorded_by" IS NULL)),
	CONSTRAINT "recipient_refusal_reinstatement_vendor_together" CHECK (("recipient_refusal_reinstatement"."vendor_confirmed_at" IS NULL) = ("recipient_refusal_reinstatement"."vendor_recorded_by" IS NULL)),
	CONSTRAINT "recipient_refusal_reinstatement_both" CHECK ("recipient_refusal_reinstatement"."reinstated_at" IS NULL OR ("recipient_refusal_reinstatement"."recipient_agreed_at" IS NOT NULL AND "recipient_refusal_reinstatement"."vendor_confirmed_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "vendor_hold_instruction" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"vendor_organization_id" uuid NOT NULL,
	"instruction_type" text NOT NULL,
	"note" text,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendor_hold_instruction_type_closed" CHECK ("vendor_hold_instruction"."instruction_type" IN ('RETURN_REQUESTED', 'RESOLUTION_CONFIRMED', 'FEE_COVERED', 'MORE_TIME_REQUESTED'))
);
--> statement-breakpoint
ALTER TABLE "contact_instruction" ADD CONSTRAINT "contact_instruction_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipient_escalation" ADD CONSTRAINT "recipient_escalation_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipient_hold_extension" ADD CONSTRAINT "recipient_hold_extension_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipient_hold_follow_up" ADD CONSTRAINT "recipient_hold_follow_up_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipient_refusal_reinstatement" ADD CONSTRAINT "recipient_refusal_reinstatement_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_hold_instruction" ADD CONSTRAINT "vendor_hold_instruction_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contact_instruction_order_idx" ON "contact_instruction" USING btree ("order_id","recorded_at");--> statement-breakpoint
CREATE INDEX "recipient_escalation_order_idx" ON "recipient_escalation" USING btree ("order_id","escalated_at");--> statement-breakpoint
CREATE INDEX "recipient_hold_extension_hub_idx" ON "recipient_hold_extension" USING btree ("responsible_hub_id","expires_on");--> statement-breakpoint
CREATE INDEX "recipient_hold_follow_up_order_idx" ON "recipient_hold_follow_up" USING btree ("order_id","recorded_at");--> statement-breakpoint
CREATE INDEX "recipient_refusal_reinstatement_order_idx" ON "recipient_refusal_reinstatement" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "vendor_hold_instruction_order_idx" ON "vendor_hold_instruction" USING btree ("order_id","recorded_at");
--> statement-breakpoint
-- SLICE-002, tasks B9 and B2 (the owner's instruction of 16 December 2026; D-02-13, D-02-18, D-02-38, D-02-40): THE HOLDING AREA AND THE SENIOR QUEUE. Forward of 0225; nothing earlier is edited. The generated part above adds
-- the tables; this part is hand-written and the restated functions come from their last definitions by a script that asserts each anchor.
--
--   * A HOLD'S FACTS ARE DERIVED, never stored: when the unresolved episode began, how many eligible service days failed and who owns the next call are read from the append-only calls, agreements and promises, so
--     no retry and no later writer can rewrite a hold's start. A resolution is a confirmed call, a day the recipient or the sender agreed, an agreement applied, or a two-party reinstatement; a dispute and a
--     refusal are closed only by their own recorded resolution.
--   * THE CLOCK (the lane of the delivery worker that ends a day): the first failed eligible day queues the next day's call; the second asks the sender for help and moves the call to Ops; reminders fall due on the
--     settings' days; on the review day, and when an extension expires, the parcel enters the senior queue. It recommends nothing but a review: no Return, no fee, no custody move.
--   * NOTHING NEW IS SIGNED: the state-machine moves are recorded in state-machines.md as built and awaiting signature.
ALTER TABLE "recipient_escalation" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "recipient_escalation" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "recipient_escalation" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "recipient_hold_extension" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "recipient_hold_extension" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "recipient_hold_extension" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "recipient_hold_follow_up" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "recipient_hold_follow_up" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "recipient_hold_follow_up" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "recipient_refusal_reinstatement" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "recipient_refusal_reinstatement" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "recipient_refusal_reinstatement" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "vendor_hold_instruction" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "vendor_hold_instruction" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "vendor_hold_instruction" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "vendor_hold_instruction_plan_read" ON "vendor_hold_instruction" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_hold_instruction_plan_insert" ON "vendor_hold_instruction" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
ALTER TABLE "contact_instruction" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "contact_instruction" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "contact_instruction" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "contact_instruction_plan_read" ON "contact_instruction" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "contact_instruction_plan_insert" ON "contact_instruction" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "contact_instruction_plan_update" ON "contact_instruction" FOR UPDATE USING (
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
-- The six tables are written and read by the functions below alone: no login holds a privilege on them.
CREATE POLICY "recipient_escalation_plan_read" ON "recipient_escalation" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_escalation_plan_insert" ON "recipient_escalation" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_hold_extension_plan_read" ON "recipient_hold_extension" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_hold_extension_plan_insert" ON "recipient_hold_extension" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_hold_extension_plan_update" ON "recipient_hold_extension" FOR UPDATE USING (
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
CREATE POLICY "recipient_hold_follow_up_plan_read" ON "recipient_hold_follow_up" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_hold_follow_up_plan_insert" ON "recipient_hold_follow_up" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_refusal_reinstatement_plan_read" ON "recipient_refusal_reinstatement" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_refusal_reinstatement_plan_insert" ON "recipient_refusal_reinstatement" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_refusal_reinstatement_plan_update" ON "recipient_refusal_reinstatement" FOR UPDATE USING (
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
CREATE POLICY "order_contact_hold_read" ON "order_contact" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- The holding area's own moves of a confirmation (the guard below says which).
CREATE POLICY "recipient_confirmation_hold_update" ON "recipient_confirmation" FOR UPDATE USING (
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
-- A dispute closed by the payer correction that answers it (B9): written by the reconciliation alone, beside the correction.
CREATE POLICY "recipient_dispute_resolution_correction" ON "recipient_dispute_resolution" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_dispute_resolution_correction_read" ON "recipient_dispute_resolution" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- THE CLOCK'S OWN EVENTS, each held to its exact shape, written by the platform's own function alone (a policy names no table the writers of the ledger cannot read: PostgreSQL checks it for every arm).
CREATE POLICY "audit_event_insert_hold_requeue" ON "audit_event" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
      AND event_code = 'dispatch.hold.requeued' AND object_type = 'Order' AND actor_id IS NULL AND outcome = 'SUCCEEDED' AND enhanced = false
      AND note IS NULL AND reason_code IS NULL AND before_after IS NULL AND device_context IS NULL AND actor_bundle IS NULL AND vendor_organization_id IS NULL AND approval_id IS NULL
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "audit_event_insert_hold_review" ON "audit_event" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
      AND event_code = 'dispatch.confirmation.escalated' AND object_type = 'Order' AND actor_id IS NULL AND outcome = 'SUCCEEDED' AND enhanced = false
      AND note IS NULL AND before_after IS NULL AND device_context IS NULL AND actor_bundle IS NULL AND vendor_organization_id IS NULL AND approval_id IS NULL
    ELSE false
  END
);
--> statement-breakpoint
-- A SETTING of a hub in force now (the holding area's numbers): a value or nothing, never a default.
CREATE FUNCTION melarc.hold_setting(p_hub uuid, p_key text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  kept jsonb;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  SELECT h.value INTO kept FROM public.hub_setting AS h
   WHERE h.hub_id = p_hub AND h.setting_key = p_key AND h.scope_ref = '' AND h.effective_from <= pg_catalog.clock_timestamp()
   ORDER BY h.effective_from DESC, h.version DESC LIMIT 1;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN kept;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.hold_setting(uuid, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.hold_setting(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.hold_setting(uuid, text) TO melarc_owner;
--> statement-breakpoint
CREATE FUNCTION melarc.hold_days(p_hub uuid, p_key text) RETURNS integer
LANGUAGE sql SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE WHEN pg_catalog.jsonb_typeof(v) = 'number' AND (v #>> '{}') ~ '^[0-9]{1,3}$' AND (v #>> '{}')::integer BETWEEN 1 AND 365 THEN (v #>> '{}')::integer END
    FROM melarc.hold_setting(p_hub, p_key) AS v
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.hold_days(uuid, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.hold_days(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.hold_days(uuid, text) TO melarc_owner;
--> statement-breakpoint
-- THE UNRESOLVED EPISODE OF A PARCEL, derived from what happened (read as whoever calls it; the callers are the platform's functions under the plan's capability). A day counts as failed only where the parcel was
-- promised that day, a call on it did not reach anyone for a cause that is not Melarc's, and no call that day reached anyone.
CREATE FUNCTION melarc.hold_episode(p_order uuid)
RETURNS TABLE (held_since timestamptz, failed_days integer, last_failed_day date, last_failed_at timestamptz, refused boolean, refused_attempt uuid, disputed boolean)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  WITH calls AS (
    SELECT a.id, a.performed_at, a.outcome, a.pre_dispatch_outcome, a.reason_snapshot ->> 'reason_code' AS reason, a.reason_snapshot ->> 'attribution' AS attribution,
           (a.performed_at AT TIME ZONE 'Africa/Accra')::date AS day, v.committed_date AS for_day,
           coalesce(a.outcome = 'SUCCESSFUL' OR a.reason_snapshot ->> 'reason_code' IN ('RECIPIENT_DECLINED', 'FEE_DISPUTED', 'ORDER_DENIED'), false) AS answered
      FROM public.recipient_contact_attempt AS a
      LEFT JOIN public.recipient_contact_version AS v ON v.id = a.contact_version_id AND v.order_id = a.order_id
     WHERE a.order_id = p_order AND a.checkpoint = 'PRE_DISPATCH' AND NOT a.superseded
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
ALTER FUNCTION melarc.hold_episode(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.hold_episode(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.hold_episode(uuid) TO melarc_owner;
--> statement-breakpoint
-- WHETHER THE CALL HAS MOVED TO OPS: the persistent-failure days have failed and no new avenue has opened since (a new official number, or a contact kept since).
CREATE FUNCTION melarc.contact_moved_to_ops(p_order uuid) RETURNS boolean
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
    moved := NOT EXISTS (SELECT 1 FROM public.order_contact AS k WHERE k.order_id = p_order AND k.state = 'ACTIVE' AND k.recorded_at > episode.last_failed_at)
         AND NOT EXISTS (SELECT 1 FROM public.contact_instruction AS i WHERE i.order_id = p_order AND i.recorded_at > episode.last_failed_at AND i.kind IN ('CORRECTED_NUMBER', 'ALTERNATIVE_CONTACT', 'DIRECTIONS_HELPER'))
         AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_version AS v JOIN public.recipient_contact_version AS w ON w.order_id = v.order_id AND w.generation = v.generation - 1
                          WHERE v.order_id = p_order AND v.created_at > episode.last_failed_at AND v.official_phone IS DISTINCT FROM w.official_phone);
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN moved;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.contact_moved_to_ops(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.contact_moved_to_ops(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.contact_moved_to_ops(uuid) TO melarc_owner;
--> statement-breakpoint
-- A NOTICE TO THE SENDER, decided apart from any call and once for its cause (R5 section 5.1; D-02-50): the channels follow the sender and whether it must act. An individual sender is told only when it must act.
CREATE FUNCTION melarc.note_contact_notice(p_order uuid, p_kind text, p_cause_key text, p_service_date date, p_more jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  ord record;
  kind text := p_kind;
  channels text[];
  written boolean := false;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.code, o.responsible_hub_id, o.vendor_organization_id, o.recipient ->> 'name' AS recipient_name INTO ord FROM public."order" AS o WHERE o.id = p_order;
  IF ord.vendor_organization_id IS NULL THEN
    kind := CASE p_kind WHEN 'ASSISTANCE_REQUESTED' THEN 'SENDER_HELP_REQUIRED' ELSE p_kind END;
    channels := CASE p_kind WHEN 'PARCEL_HELD_STATUS' THEN NULL ELSE ARRAY['SMS'] END;
  ELSE
    channels := CASE p_kind WHEN 'PARCEL_HELD_STATUS' THEN ARRAY['PORTAL'] ELSE ARRAY['PORTAL', 'SMS'] END;
    IF p_kind = 'HOLD_REMINDER' THEN
      PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('melarc.hold_reminder:' || ord.vendor_organization_id::text, 0));
      IF EXISTS (SELECT 1 FROM public.vendor_contact_notice AS n
                  WHERE n.vendor_organization_id = ord.vendor_organization_id AND n.kind = 'HOLD_REMINDER' AND n.service_date = p_service_date AND 'SMS' = ANY (n.channels)) THEN
        channels := ARRAY['PORTAL'];
      END IF;
    END IF;
  END IF;
  IF channels IS NOT NULL THEN
    INSERT INTO public.vendor_contact_notice (id, order_id, responsible_hub_id, audience, vendor_organization_id, kind, cause_key, service_date, channels, facts, decided_by_type, decided_by)
    VALUES (pg_catalog.uuidv7(), p_order, ord.responsible_hub_id, CASE WHEN ord.vendor_organization_id IS NULL THEN 'INDIVIDUAL_SENDER' ELSE 'VENDOR' END, ord.vendor_organization_id,
            kind, p_cause_key, p_service_date, channels,
            pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('order_code', ord.code, 'recipient_name', ord.recipient_name) || coalesce(p_more, '{}'::jsonb)),
            'SYSTEM', NULL)
    ON CONFLICT ON CONSTRAINT vendor_contact_notice_once DO NOTHING;
    written := FOUND;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN written;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.note_contact_notice(uuid, text, text, date, jsonb) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.note_contact_notice(uuid, text, text, date, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.note_contact_notice(uuid, text, text, date, jsonb) TO melarc_owner;
--> statement-breakpoint
-- A REFUSAL, A DISPUTED FEE OR A DENIED ORDER IS TOLD AT ONCE (R1 closing 1), from the call that recorded it.
CREATE FUNCTION melarc.tell_parcel_issue() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.checkpoint = 'PRE_DISPATCH' AND NOT NEW.superseded AND NEW.reason_snapshot ->> 'reason_code' IN ('RECIPIENT_DECLINED', 'FEE_DISPUTED', 'ORDER_DENIED') THEN
    PERFORM melarc.note_contact_notice(NEW.order_id, 'PARCEL_ISSUE_RAISED', NEW.id::text, (NEW.performed_at AT TIME ZONE 'Africa/Accra')::date,
                                       pg_catalog.jsonb_build_object('issue', NEW.reason_snapshot ->> 'reason_code'));
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.tell_parcel_issue() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.tell_parcel_issue() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.tell_parcel_issue() TO melarc_owner;
--> statement-breakpoint
CREATE TRIGGER recipient_contact_attempt_issue AFTER INSERT ON public.recipient_contact_attempt FOR EACH ROW EXECUTE FUNCTION melarc.tell_parcel_issue();
--> statement-breakpoint
-- THE HELD ORDERS A HUB READS, each once and under one heading (the first that applies): a physical hold, a refusal, a dispute, the senior queue, an arrangement to decide, an unresolved contact, or a day agreed
-- ahead. Ordered by the age of the hold; a day agreed ahead has no age.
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
  instruction_at timestamptz
)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT o.id, o.code, o.responsible_hub_id, o.recipient ->> 'name',
         x.category, c.state, o.fulfilment_state, e.held_since, e.failed_days,
         CASE WHEN x.category IN ('PHYSICAL', 'DISPUTE') THEN 'OPS' WHEN c.state = 'CONFIRMED' THEN NULL WHEN c.state IN ('DETAILS_CORRECTION_REQUIRED', 'REFUSED', 'ESCALATED') OR melarc.contact_moved_to_ops(o.id) THEN 'OPS' ELSE 'RIDER' END,
         d.committed_date,
         (SELECT a.reason_snapshot ->> 'reason_code' FROM public.recipient_contact_attempt AS a
           WHERE a.order_id = o.id AND NOT a.superseded AND a.reason_snapshot IS NOT NULL ORDER BY a.performed_at DESC, a.id DESC LIMIT 1),
         f.purpose, f.follow_up_date, f.note,
         CASE WHEN ext.returned_at IS NULL THEN ext.expires_on END,
         CASE x.category
           WHEN 'PHYSICAL' THEN 'RESOLVE_PHYSICAL_HOLD'
           WHEN 'REFUSAL' THEN 'RECORD_AGREEMENT_AND_VENDOR_CONFIRMATION'
           WHEN 'DISPUTE' THEN 'RESOLVE_DISPUTE'
           WHEN 'ESCALATED' THEN 'SENIOR_REVIEW_RETURN_RECOMMENDED'
           WHEN 'ARRANGEMENT' THEN 'DECIDE_ARRANGEMENT'
           WHEN 'CONTACT' THEN CASE WHEN melarc.contact_moved_to_ops(o.id) THEN 'OPS_CONTACT_WITH_SENDER_HELP' ELSE 'CALL_AGAIN' END
           ELSE 'CALL_ON_THE_DAY'
         END,
         -- WHO ANSWERS FOR THE PARCEL: the holder a physical hold names, a report that it is not where the load says, or the hub (a parcel that has left with its rider is not held here).
         coalesce((SELECT p.accountable_holder_type FROM public.parcel_hold AS p WHERE p.order_id = o.id AND p.released_at IS NULL ORDER BY p.recorded_at DESC LIMIT 1),
                  CASE WHEN EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS q WHERE q.state = 'OPEN' AND q.order_id = o.id) THEN 'UNDER_REPORT'
                       WHEN o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN 'HUB' ELSE 'RIDER' END),
         ins.instruction_type, ins.instruction_source, ins.instruction_at
    FROM public."order" AS o
    JOIN public.recipient_confirmation AS c ON c.order_id = o.id
    LEFT JOIN LATERAL (SELECT z.committed_date, z.requested_by_party, z.sequence FROM public.delivery_commitment AS z WHERE z.order_id = o.id AND z.superseded_at IS NULL LIMIT 1) AS d ON true
    CROSS JOIN LATERAL melarc.hold_episode(o.id) AS e
    CROSS JOIN LATERAL (SELECT CASE
        WHEN EXISTS (SELECT 1 FROM public.parcel_hold AS p WHERE p.order_id = o.id AND p.released_at IS NULL)
          OR EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS q WHERE q.state = 'OPEN' AND q.order_id = o.id) THEN 'PHYSICAL'
        WHEN o.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN NULL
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
-- The orders that may be in a holding area of the hubs named: not yet out and not confirmed, on a day ahead, or under a physical hold. The facts above decide which of them are.
CREATE FUNCTION melarc.held_candidates(p_hubs uuid[]) RETURNS uuid[]
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(pg_catalog.array_agg(o.id), ARRAY[]::uuid[])
    FROM public."order" AS o
    JOIN public.recipient_confirmation AS c ON c.order_id = o.id
   WHERE o.lane = 'DOORSTEP' AND (p_hubs IS NULL OR o.responsible_hub_id = ANY (p_hubs))
     AND ((o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') AND c.state <> 'CONFIRMED'
           AND (c.state <> 'AWAITING_ATTEMPT'
                OR EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS a WHERE a.order_id = o.id AND NOT a.superseded AND a.pre_dispatch_outcome <> 'confirmed')
                OR EXISTS (SELECT 1 FROM public.delivery_commitment AS d WHERE d.order_id = o.id AND d.superseded_at IS NULL AND d.sequence > 1 AND d.committed_date > melarc.accra_today())))
          OR (o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') AND EXISTS (SELECT 1 FROM melarc.open_disputes(ARRAY[o.id])))
          OR EXISTS (SELECT 1 FROM public.parcel_hold AS p WHERE p.order_id = o.id AND p.released_at IS NULL)
          OR EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS q WHERE q.state = 'OPEN' AND q.order_id = o.id))
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.held_candidates(uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.held_candidates(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.held_candidates(uuid[]) TO melarc_owner;
--> statement-breakpoint
CREATE FUNCTION melarc.list_held_parcels(p_hub uuid, p_category text, p_limit integer, p_after_at timestamptz, p_after_id uuid)
RETURNS TABLE (
  order_id uuid, order_code text, hub_id uuid, recipient_name text, category text, confirmation_state text, fulfilment_state text, held_since timestamptz, failed_days integer,
  contact_owner text, committed_date date, last_reason text, follow_up_purpose text, follow_up_date date, follow_up_note text, extension_expires_on date, next_step text,
  custody text, instruction_type text, instruction_source text, instruction_at timestamptz, sort_at timestamptz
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
-- AN ORDER OF THE CALLER'S HUB, locked, for an act of the holding area: the key asked, the hub of its grant, one answer for an order that is not there.
CREATE FUNCTION melarc.locked_held_order(p_order uuid, p_key text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  hub uuid;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> p_key OR p_order IS NULL THEN
    RAISE EXCEPTION 'an act of the holding area is an officer''s, under its key' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.responsible_hub_id INTO hub FROM public."order" AS o WHERE o.id = p_order AND o.lane = 'DOORSTEP' FOR NO KEY UPDATE;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF hub IS NULL OR NOT (melarc.hub_scope_mode() = 'ALL' OR hub = ANY (melarc.authorized_hub_ids())) THEN
    RAISE EXCEPTION 'no such order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_order';
  END IF;
  RETURN hub;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.locked_held_order(uuid, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.locked_held_order(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.locked_held_order(uuid, text) TO melarc_owner;
--> statement-breakpoint
-- A FOLLOW-UP of a held parcel, or its flag for a dispatch review: recorded, shown, and nothing else (no date of delivery, no authority to dispatch, no state).
CREATE FUNCTION melarc.record_hold_follow_up(p_order uuid, p_purpose text, p_date date, p_note text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  hub uuid;
  made uuid := pg_catalog.uuidv7();
  held boolean;
BEGIN
  hub := melarc.locked_held_order(p_order, 'dispatch.recipient_confirmation.work');
  IF p_purpose IS NULL OR p_purpose NOT IN ('FOLLOW_UP', 'DISPATCH_REVIEW') OR nullif(pg_catalog.btrim(coalesce(p_note, '')), '') IS NULL THEN
    RAISE EXCEPTION 'a follow-up says what it is for, in words' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=follow_up';
  END IF;
  IF p_purpose = 'FOLLOW_UP' AND (p_date IS NULL OR p_date < melarc.accra_today()) THEN
    RAISE EXCEPTION 'a follow-up is dated today or ahead' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=follow_up_date';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  held := EXISTS (SELECT 1 FROM melarc.held_parcel_facts(ARRAY[p_order]));
  IF held THEN
    INSERT INTO public.recipient_hold_follow_up (id, order_id, responsible_hub_id, purpose, follow_up_date, note, recorded_by, recorded_at)
    VALUES (made, p_order, hub, p_purpose, p_date, pg_catalog.btrim(p_note), melarc.current_principal_id(), pg_catalog.clock_timestamp());
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF NOT held THEN
    RAISE EXCEPTION 'a follow-up is of a held parcel' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_held';
  END IF;
  RETURN made;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.record_hold_follow_up(uuid, text, date, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.record_hold_follow_up(uuid, text, date, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.record_hold_follow_up(uuid, text, date, text) TO melarc_api_runtime;
--> statement-breakpoint
-- INTO THE SENIOR QUEUE (the platform's own move, asked by the officer's act and by the clock): the record, its escalation and nothing else.
CREATE FUNCTION melarc.place_in_senior_review(p_order uuid, p_reason text, p_note text, p_by uuid) RETURNS boolean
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
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN moved;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.place_in_senior_review(uuid, text, text, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.place_in_senior_review(uuid, text, text, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.place_in_senior_review(uuid, text, text, uuid) TO melarc_owner;
--> statement-breakpoint
-- THE OFFICER'S ESCALATION, by judgement and never by a count: from a call that is awaited or unanswered, with a reason and a note.
CREATE FUNCTION melarc.escalate_recipient_confirmation(p_order uuid, p_reason text, p_note text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  hub uuid;
  state_now text;
  fulfilment text;
BEGIN
  hub := melarc.locked_held_order(p_order, 'dispatch.recipient_confirmation.work');
  IF p_reason IS NULL OR p_reason NOT IN ('NUMBER_UNREACHABLE_VENDOR_UNRESPONSIVE', 'RECIPIENT_NO_DATE', 'ADDRESS_UNRESOLVED') THEN
    RAISE EXCEPTION 'an escalation names a reason an officer states' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=reason_code';
  END IF;
  IF nullif(pg_catalog.btrim(coalesce(p_note, '')), '') IS NULL THEN
    RAISE EXCEPTION 'an escalation says why, in words' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED', HINT = 'rule=note_required';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT c.state INTO state_now FROM public.recipient_confirmation AS c WHERE c.order_id = p_order;
  SELECT o.fulfilment_state INTO fulfilment FROM public."order" AS o WHERE o.id = p_order;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF state_now IS NULL OR state_now NOT IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER') OR fulfilment IS DISTINCT FROM 'AWAITING_RECIPIENT_CONFIRMATION' THEN
    RAISE EXCEPTION 'only a parcel awaiting or missing its call is escalated' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_escalatable';
  END IF;
  PERFORM melarc.place_in_senior_review(p_order, p_reason, pg_catalog.btrim(p_note), melarc.current_principal_id());
  RETURN hub;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.escalate_recipient_confirmation(uuid, text, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.escalate_recipient_confirmation(uuid, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.escalate_recipient_confirmation(uuid, text, text) TO melarc_api_runtime;
--> statement-breakpoint
-- THE ONE EXTENSION (Senior Ops, judged by the service; the Vendor's agreement and a reason in words): measured from the original review deadline, so a late approval never stretches it; one that would already be
-- over is refused and left for the owner's ruling. A parcel in the senior queue returns to the follow-up while it runs.
CREATE FUNCTION melarc.decide_hold_extension(p_order uuid, p_reason text, p_vendor_agreement text, p_senior boolean)
RETURNS TABLE (out_hub uuid, out_expires_on date, out_original_deadline date, out_late boolean)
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
  IF review_days IS NULL OR extension_days IS NULL THEN
    RAISE EXCEPTION 'the holding area''s numbers are not set for this hub' USING ERRCODE = '23514', DETAIL = 'reason=SETTING_MISSING', HINT = 'rule=hold_settings';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT e.* INTO episode FROM melarc.hold_episode(p_order) AS e;
  SELECT c.state INTO state_now FROM public.recipient_confirmation AS c WHERE c.order_id = p_order;
  IF episode.held_since IS NULL OR state_now = 'CONFIRMED' THEN
    RAISE EXCEPTION 'an extension is of a held parcel' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_held';
  END IF;
  IF EXISTS (SELECT 1 FROM public.recipient_hold_extension AS x WHERE x.order_id = p_order) THEN
    RAISE EXCEPTION 'a parcel takes one extension, ever' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=extension_used';
  END IF;
  deadline := (episode.held_since AT TIME ZONE 'Africa/Accra')::date + review_days;
  expires := deadline + extension_days;
  IF expires <= melarc.accra_today() THEN
    RAISE EXCEPTION 'measured from the original deadline the extension is already over' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=extension_deadline_passed';
  END IF;
  INSERT INTO public.recipient_hold_extension (order_id, responsible_hub_id, reason, vendor_agreement, approved_by, approved_at, original_deadline, expires_on, late_approval)
  VALUES (p_order, hub, pg_catalog.btrim(p_reason), pg_catalog.btrim(p_vendor_agreement), melarc.current_principal_id(), pg_catalog.transaction_timestamp(), deadline, expires, melarc.accra_today() > deadline);
  IF state_now = 'ESCALATED' THEN
    UPDATE public.recipient_confirmation SET state = 'AWAITING_ATTEMPT', escalated_at = NULL WHERE order_id = p_order;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT hub, expires, deadline, melarc.accra_today() > deadline;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.decide_hold_extension(uuid, text, text, boolean) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.decide_hold_extension(uuid, text, text, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.decide_hold_extension(uuid, text, text, boolean) TO melarc_api_runtime;
--> statement-breakpoint
-- THE SYSTEM'S EVENT of a move of the clock, in the shapes the policies above admit.
CREATE FUNCTION melarc.note_hold_move(p_order uuid, p_code text, p_hub uuid, p_before text, p_after text, p_detail jsonb) RETURNS void
LANGUAGE sql SET search_path = pg_catalog, pg_temp AS $$
  INSERT INTO public.audit_event (id, event_code, occurred_at, actor_type, actor_id, surface_context, responsible_hub_id, object_type, object_id,
                                  correlation_id, previous_state, resulting_state, related_ids, detail, outcome, enhanced, serialisation_version)
  VALUES (pg_catalog.uuidv7(), p_code, pg_catalog.clock_timestamp(), 'SYSTEM', NULL, 'SYSTEM', p_hub, 'Order', p_order,
          coalesce(nullif(pg_catalog.current_setting('melarc.correlation_id', true), ''), 'hold-clock'), p_before, p_after, '{}'::jsonb, p_detail, 'SUCCEEDED', false, 1)
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.note_hold_move(uuid, text, uuid, text, text, jsonb) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.note_hold_move(uuid, text, uuid, text, text, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.note_hold_move(uuid, text, uuid, text, text, jsonb) TO melarc_owner;
--> statement-breakpoint
-- ONE ORDER'S TURN OF THE CLOCK (under its lock, judged again): answers what it did. Every act is one that a second run finds done.
CREATE FUNCTION melarc.turn_hold_clock(p_order uuid) RETURNS text[]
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
  IF held.state = 'ATTEMPTED_NO_ANSWER' AND NOT episode.disputed AND NOT episode.refused AND promised IS NOT NULL
     AND (promised < melarc.accra_today() OR melarc.day_has_ended(ord.responsible_hub_id, promised) IS TRUE) THEN
    melarc_only := NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS a
                                WHERE a.order_id = p_order AND NOT a.superseded AND (a.performed_at AT TIME ZONE 'Africa/Accra')::date = promised
                                  AND (a.outcome = 'SUCCESSFUL' OR a.reason_snapshot ->> 'attribution' IS DISTINCT FROM 'MELARC'));
    IF NOT melarc_only AND episode.failed_days >= persistent_days THEN
      IF melarc.note_contact_notice(p_order, 'ASSISTANCE_REQUESTED', episode.held_since::text, promised, NULL) THEN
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
          PERFORM pg_catalog.set_config('melarc.held_requeue', 'on', true);
        END IF;
        PERFORM melarc.append_delivery_commitment(p_order, next_day, CASE WHEN melarc_only THEN 'MELARC_DELAY' ELSE 'CUSTOMER_DEFERRED' END, 'MELARC', NULL);
        PERFORM pg_catalog.set_config('melarc.held_requeue', '', true);
        UPDATE public.recipient_confirmation SET state = 'AWAITING_ATTEMPT' WHERE order_id = p_order AND state = 'ATTEMPTED_NO_ANSWER';
        PERFORM melarc.note_hold_move(p_order, 'dispatch.hold.requeued', ord.responsible_hub_id, 'ATTEMPTED_NO_ANSWER', 'AWAITING_ATTEMPT',
                                      pg_catalog.jsonb_build_object('previous_committed_date', promised, 'committed_date', next_day, 'attribution', CASE WHEN melarc_only THEN 'MELARC' ELSE 'CUSTOMER' END));
        done := done || 'REQUEUED'::text;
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
     AND NOT EXISTS (SELECT 1 FROM public.contact_instruction AS i WHERE i.order_id = p_order AND i.recorded_at >= episode.held_since AND i.kind IN ('CORRECTED_NUMBER', 'ALTERNATIVE_CONTACT', 'DIRECTIONS_HELPER', 'CLARIFICATION')) THEN
    IF melarc.note_contact_notice(p_order, 'HOLD_REMINDER', episode.held_since::text || '|' || due::text, melarc.accra_today(),
                                  pg_catalog.jsonb_build_object('held_since', (episode.held_since AT TIME ZONE 'Africa/Accra')::date, 'day', due,
                                                                'review_on', (episode.held_since AT TIME ZONE 'Africa/Accra')::date + review_days)) THEN
      done := done || 'REMINDER'::text;
    END IF;
  END IF;
  -- THE SENIOR QUEUE: an extension that ran out returns the parcel once; otherwise the review day, once for this episode, unless an extension is running. Return is only recommended.
  SELECT x.* INTO extension FROM public.recipient_hold_extension AS x WHERE x.order_id = p_order;
  SELECT c.state INTO held FROM public.recipient_confirmation AS c WHERE c.order_id = p_order;
  IF extension.order_id IS NOT NULL AND extension.returned_at IS NULL AND extension.expires_on <= melarc.accra_today() THEN
    IF melarc.place_in_senior_review(p_order, 'HOLD_EXTENSION_EXPIRED', NULL, NULL) THEN
      PERFORM melarc.note_hold_move(p_order, 'dispatch.confirmation.escalated', ord.responsible_hub_id, held.state, 'ESCALATED', pg_catalog.jsonb_build_object('reason_code', 'HOLD_EXTENSION_EXPIRED'));
      done := done || 'EXPIRED'::text;
    END IF;
    UPDATE public.recipient_hold_extension SET returned_at = pg_catalog.clock_timestamp() WHERE order_id = p_order;
  ELSIF elapsed >= review_days AND held.state <> 'ESCALATED' AND (extension.order_id IS NULL OR extension.returned_at IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM public.recipient_escalation AS e WHERE e.order_id = p_order AND e.reason_code = 'HOLD_REVIEW_14_DAYS' AND e.escalated_at >= episode.held_since)
        AND extension.order_id IS NULL THEN
    IF melarc.place_in_senior_review(p_order, 'HOLD_REVIEW_14_DAYS', NULL, NULL) THEN
      PERFORM melarc.note_hold_move(p_order, 'dispatch.confirmation.escalated', ord.responsible_hub_id, held.state, 'ESCALATED', pg_catalog.jsonb_build_object('reason_code', 'HOLD_REVIEW_14_DAYS'));
      done := done || 'REVIEW'::text;
    END IF;
  END IF;
  RETURN done;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.turn_hold_clock(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.turn_hold_clock(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.turn_hold_clock(uuid) TO melarc_owner;
--> statement-breakpoint
-- THE CLOCK OF THE HOLDING AREA, the day-end lane's second act: each held order under its own lock and in its own subtransaction, a bounded number from the place the last check stopped.
CREATE FUNCTION melarc.hold_clock_run(p_limit integer, p_after uuid)
RETURNS TABLE (out_checked integer, out_requeued integer, out_notices integer, out_reviews integer, out_failed integer, out_unjudged integer, out_last uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  candidate uuid;
  did text[];
  checked integer := 0;
  requeued integer := 0;
  notices integer := 0;
  reviews integer := 0;
  failed integer := 0;
  unjudged integer := 0;
  last_seen uuid;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_day_end' THEN
    RAISE EXCEPTION 'the holding area''s clock is the day-end lane''s, and nobody else''s' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 500 THEN
    RAISE EXCEPTION 'a check of the holding area takes from one to five hundred parcels' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  FOR candidate IN
    SELECT x.id FROM pg_catalog.unnest(melarc.held_candidates(NULL)) AS x(id) WHERE p_after IS NULL OR x.id > p_after ORDER BY x.id LIMIT p_limit
  LOOP
    checked := checked + 1;
    last_seen := candidate;
    BEGIN
      PERFORM melarc.lock_run_of_order(candidate);
      PERFORM 1 FROM public."order" AS o WHERE o.id = candidate FOR NO KEY UPDATE SKIP LOCKED;
      IF FOUND THEN
        PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
        PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
        did := melarc.turn_hold_clock(candidate);
        requeued := requeued + CASE WHEN 'REQUEUED' = ANY (did) THEN 1 ELSE 0 END;
        notices := notices + CASE WHEN did && ARRAY['STATUS', 'ASSISTANCE', 'REMINDER'] THEN 1 ELSE 0 END;
        reviews := reviews + CASE WHEN did && ARRAY['REVIEW', 'EXPIRED'] THEN 1 ELSE 0 END;
        unjudged := unjudged + CASE WHEN 'UNJUDGED' = ANY (did) THEN 1 ELSE 0 END;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      failed := failed + 1;
    END;
  END LOOP;
  RETURN QUERY SELECT checked, requeued, notices, reviews, failed, unjudged, CASE WHEN checked < p_limit THEN NULL ELSE last_seen END;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.hold_clock_run(integer, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.hold_clock_run(integer, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.hold_clock_run(integer, uuid) TO melarc_worker_cap_delivery_day_end;
--> statement-breakpoint
-- THE APPROVED NUMBERS (the owner, 16 December 2026) for a hub configured before they existed: the pattern of 0225 (a hub's own value kept; an unconfigured hub left so).
DO $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'seed', true);
  INSERT INTO public.hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
    SELECT pg_catalog.gen_random_uuid(), h.id, k.setting_key, '', 1, k.value, k.unit, pg_catalog.transaction_timestamp(), melarc.reserved_system_actor_id()
      FROM public.hub AS h
     CROSS JOIN (VALUES
       ('hold_reminder_days', '[2, 7, 12]'::jsonb, 'elapsed calendar days'),
       ('hold_review_days', '14'::jsonb, 'days'),
       ('hold_extension_days', '7'::jsonb, 'days'),
       ('hold_persistent_failure_days', '2'::jsonb, 'eligible service days')
     ) AS k (setting_key, value, unit)
     WHERE EXISTS (SELECT 1 FROM public.hub_setting AS any_setting WHERE any_setting.hub_id = h.id)
       AND NOT EXISTS (SELECT 1 FROM public.hub_setting AS own WHERE own.hub_id = h.id AND own.setting_key = k.setting_key AND own.scope_ref = '');
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$$;
--> statement-breakpoint
-- THE GUARD OF THE CONFIRMATION, restated from 0221 with the holding area's moves.
CREATE OR REPLACE FUNCTION melarc.recipient_confirmation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  latest public.recipient_contact_attempt%ROWTYPE;
  expected text;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.order_id IS DISTINCT FROM OLD.order_id
     OR NEW.responsible_hub_id IS DISTINCT FROM OLD.responsible_hub_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a recipient confirmation keeps its order and its hub' USING ERRCODE = '23514';
  END IF;
  -- THE HOLDING AREA'S MOVES (B9 and B2), each beside the row that proves it, and no other change with them.
  IF melarc.principal_type() IS NOT DISTINCT FROM 'SYSTEM' AND melarc.task_capability() IS NOT DISTINCT FROM 'delivery_plan' AND current_user = 'melarc_owner'
     AND NEW.refined_location_note IS NOT DISTINCT FROM OLD.refined_location_note THEN
    IF NEW.state = 'ESCALATED' AND OLD.state IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER', 'DETAILS_CORRECTION_REQUIRED', 'REFUSED') AND NEW.escalated_at IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.recipient_escalation AS e WHERE e.order_id = NEW.order_id AND e.escalated_at = NEW.escalated_at) THEN
      RETURN NEW;
    END IF;
    IF NEW.state = 'AWAITING_ATTEMPT' AND OLD.state = 'ESCALATED' AND NEW.escalated_at IS NULL
       AND EXISTS (SELECT 1 FROM public.recipient_hold_extension AS x WHERE x.order_id = NEW.order_id AND x.approved_at = pg_catalog.transaction_timestamp()) THEN
      RETURN NEW;
    END IF;
    IF NEW.state = 'AWAITING_ATTEMPT' AND OLD.state IN ('REFUSED', 'ESCALATED') AND NEW.escalated_at IS NULL
       AND EXISTS (SELECT 1 FROM public.recipient_refusal_reinstatement AS x WHERE x.order_id = NEW.order_id AND x.reinstated_at = pg_catalog.transaction_timestamp()) THEN
      RETURN NEW;
    END IF;
    IF NEW.state = 'AWAITING_ATTEMPT' AND OLD.state = 'ATTEMPTED_NO_ANSWER' AND NEW.escalated_at IS NOT DISTINCT FROM OLD.escalated_at
       AND EXISTS (SELECT 1 FROM public.delivery_commitment AS d WHERE d.order_id = NEW.order_id AND d.superseded_at = pg_catalog.transaction_timestamp()) THEN
      RETURN NEW;
    END IF;
  END IF;
  -- THE EXIT FROM THE SENIOR QUEUE (B2): a call of Ops in this transaction, with its words, returns the record to the checkpoint before it takes that call's result.
  IF OLD.state = 'ESCALATED' AND NEW.state = 'AWAITING_ATTEMPT' AND NEW.escalated_at IS NULL AND melarc.principal_type() IS NOT DISTINCT FROM 'STAFF'
     AND EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS a WHERE a.order_id = NEW.order_id AND a.performed_by_actor_type = 'OPS' AND NOT a.superseded
                   AND a.note IS NOT NULL AND a.xmin::text = (pg_catalog.pg_current_xact_id()::text::bigint % 4294967296)::text) THEN
    RETURN NEW;
  END IF;
  IF NEW.escalated_at IS DISTINCT FROM OLD.escalated_at THEN
    RAISE EXCEPTION 'a recipient confirmation enters and leaves the senior queue by the holding area''s acts alone' USING ERRCODE = '23514';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state OR NEW.refined_location_note IS DISTINCT FROM OLD.refined_location_note THEN
    -- THE RESET (SLICE-002, task B4; state-machines.md section 11, CONFIRMED to AWAITING_ATTEMPT): only the reconciliation, beside the version of the
    -- changed facts written in this transaction, returns a confirmed call to the checkpoint and clears a landmark, and does nothing else.
    IF melarc.principal_type() IS NOT DISTINCT FROM 'SYSTEM' AND melarc.task_capability() IS NOT DISTINCT FROM 'confirmation_reset' THEN
      -- The reset (a confirmed call returned beside the new version), an agreement the new facts match exactly (Batch 5), and a question answered or declined, which sends the parcel back to be called.
      IF (NEW.state IS NOT DISTINCT FROM OLD.state
            AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_version AS v WHERE v.order_id = NEW.order_id AND v.created_at = pg_catalog.transaction_timestamp()))
         OR (NEW.state IS DISTINCT FROM OLD.state AND NOT (
               (NEW.state = 'CONFIRMED' AND OLD.state IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER', 'DETAILS_CORRECTION_REQUIRED')
                  AND EXISTS (SELECT 1 FROM public.recipient_agreement AS g WHERE g.order_id = NEW.order_id AND g.applied_at = pg_catalog.transaction_timestamp()))
               OR (NEW.state = 'AWAITING_ATTEMPT' AND OLD.state IN ('CONFIRMED', 'DETAILS_CORRECTION_REQUIRED')
                  AND EXISTS (SELECT 1 FROM public.recipient_contact_version AS v WHERE v.order_id = NEW.order_id AND v.created_at = pg_catalog.transaction_timestamp()))
               OR (NEW.state = 'AWAITING_ATTEMPT' AND OLD.state = 'DETAILS_CORRECTION_REQUIRED'
                  AND EXISTS (SELECT 1 FROM public.location_change_request AS r WHERE r.order_id = NEW.order_id AND r.decided_at = pg_catalog.transaction_timestamp()))))
         OR (NEW.refined_location_note IS DISTINCT FROM OLD.refined_location_note AND NEW.refined_location_note IS NOT NULL) THEN
        RAISE EXCEPTION 'a recipient confirmation is reset only beside the version of its changed facts' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
    SELECT a.* INTO latest
      FROM public.recipient_contact_attempt AS a
     WHERE a.order_id = NEW.order_id AND a.checkpoint = 'PRE_DISPATCH'
     ORDER BY a.performed_at DESC, a.id DESC
     LIMIT 1;
    IF NOT FOUND OR NOT EXISTS (
      SELECT 1 FROM public.recipient_contact_attempt AS made
       WHERE made.id = latest.id AND made.xmin::text = (pg_catalog.pg_current_xact_id()::text::bigint % 4294967296)::text
    ) THEN
      RAISE EXCEPTION 'a recipient confirmation moves only with the call that moves it, recorded in the same transaction' USING ERRCODE = '23514';
    END IF;
    IF latest.superseded THEN
      RAISE EXCEPTION 'a superseded call moves nothing' USING ERRCODE = '23514';
    END IF;
    IF OLD.state NOT IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER', 'CONFIRMED') THEN
      RAISE EXCEPTION 'a call is recorded on a confirmation that awaits one: not once it is confirmed, nor while Ops decides' USING ERRCODE = '23514';
    END IF;
    -- The delivery-day call (task B6): a confirmed record moves only on its delivery day, until the rider has confirmed it that day.
    -- After the rider confirmed that day only what puts the delivery in doubt is recorded (the audit's H2): a fee disputed, an order denied or a
    -- refusal. Every other call stays closed. The day is the day the call is decided on (the clock now), not the day its transaction began.
    IF OLD.state = 'CONFIRMED' AND (
         NOT EXISTS (SELECT 1 FROM public.recipient_contact_version AS v
                      WHERE v.id = latest.contact_version_id AND v.committed_date = (pg_catalog.clock_timestamp() AT TIME ZONE 'Africa/Accra')::date)
         OR (EXISTS (
         SELECT 1 FROM public.recipient_contact_attempt AS a
          WHERE a.order_id = NEW.order_id AND a.id <> latest.id AND a.contact_version_id = latest.contact_version_id AND NOT a.superseded
            AND a.performed_by_actor_type = 'RIDER' AND a.pre_dispatch_outcome = 'confirmed'
            AND (a.performed_at AT TIME ZONE 'Africa/Accra')::date = (pg_catalog.clock_timestamp() AT TIME ZONE 'Africa/Accra')::date)
             AND NOT (latest.pre_dispatch_outcome = 'unreachable' AND latest.reason_snapshot ->> 'reason_code' IN ('FEE_DISPUTED', 'ORDER_DENIED', 'RECIPIENT_DECLINED')))) THEN
      RAISE EXCEPTION 'a call is recorded on a confirmation that awaits one: not once it is confirmed, nor while Ops decides' USING ERRCODE = '23514';
    END IF;
    expected := CASE latest.pre_dispatch_outcome
                  WHEN 'confirmed' THEN 'CONFIRMED'
                  WHEN 'reschedule' THEN 'DETAILS_CORRECTION_REQUIRED'
                  WHEN 'address_correction' THEN 'DETAILS_CORRECTION_REQUIRED'
                  ELSE CASE WHEN latest.reason_snapshot ->> 'reason_code' = 'RECIPIENT_DECLINED' THEN 'REFUSED' ELSE 'ATTEMPTED_NO_ANSWER' END
                END;
    IF OLD.state = 'CONFIRMED' AND latest.pre_dispatch_outcome = 'unreachable' AND latest.reason_snapshot ->> 'attribution' = 'MELARC' THEN
      expected := 'CONFIRMED';
    END IF;
    IF NEW.state IS DISTINCT FROM expected THEN
      RAISE EXCEPTION 'a recipient confirmation takes the state its call gives' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- THE CALL, restated with who may take it out of the senior queue; its arguments are new, so it is dropped and made again with its owner and grant.
DROP FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid, date, time, time, boolean, uuid, jsonb, uuid);
--> statement-breakpoint
CREATE FUNCTION melarc.record_recipient_call(
  p_order uuid,
  p_outcome text,
  p_reason_code text,
  p_note text,
  p_refined_location_note text,
  p_requested_location jsonb,
  p_contact_version uuid,
  p_requested_date date,
  p_window_start time,
  p_window_end time,
  p_window_strict boolean,
  p_conversation uuid,
  p_agreement jsonb DEFAULT NULL,
  p_zone uuid DEFAULT NULL,
  p_senior boolean DEFAULT false
)
RETURNS TABLE (
  attempt_id uuid,
  previous_state text,
  confirmation_state text,
  order_state text,
  request_id uuid,
  number_dialled text,
  actor_type text,
  reason_label text,
  reason_attribution text,
  hub_id uuid,
  superseded boolean,
  delivery_run uuid,
  takeover boolean,
  restored_stop_id uuid,
  restoration text,
  order_returned boolean,
  rescheduled_to date,
  place_applied boolean
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  caller text := melarc.principal_type();
  actor text;
  rescheduled date;
  agreed_by text;
  receiver uuid;
  route_workable boolean;
  told_amount bigint;
  applied_place boolean := false;
  actor_id uuid;
  held public.recipient_confirmation%ROWTYPE;
  stop_id uuid;
  run_state text;
  reason public.reason_code%ROWTYPE;
  facts record;
  next_state text;
  landmark text := nullif(pg_catalog.btrim(coalesce(p_refined_location_note, '')), '');
  note_text text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  request uuid;
  attempt uuid := pg_catalog.gen_random_uuid();
  fulfilment text;
  made_about public.recipient_contact_version%ROWTYPE;
  stale boolean := false;
  today date := (pg_catalog.transaction_timestamp() AT TIME ZONE 'Africa/Accra')::date;
  run_id uuid;
  restore_run uuid;
  taken boolean := false;
  first_call record;
  visit uuid[];
  target record;
  outcome_of_restoration text;
  restored uuid;
  returned boolean := false;
  holding integer;
  run_open boolean;
  run_day date;
  run_hub uuid;
BEGIN
  -- Who may call: staff, or a rider, under the key of the call.
  IF coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.recipient_confirmation.work'
     OR caller IS NULL OR caller NOT IN ('STAFF', 'RIDER') THEN
    RAISE EXCEPTION 'a recipient call is recorded by staff or by the rider who holds it, under the key of the call' USING ERRCODE = '42501';
  END IF;
  IF caller = 'STAFF' THEN
    actor := 'OPS';
    actor_id := melarc.current_principal_id();
  ELSE
    actor := 'RIDER';
    actor_id := melarc.current_rider_id();
  END IF;
  IF actor_id IS NULL OR p_order IS NULL THEN
    RAISE EXCEPTION 'a recipient call is recorded by a known caller, for one order' USING ERRCODE = '42501';
  END IF;

  -- What was said, before anything is read: one of the four outcomes; a reason exactly where the call failed; a place exactly where it was given.
  IF p_outcome IS NULL OR p_outcome NOT IN ('confirmed', 'reschedule', 'address_correction', 'unreachable') THEN
    RAISE EXCEPTION 'a call ends in one of its four outcomes' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=outcome';
  END IF;
  IF p_outcome = 'unreachable' AND nullif(pg_catalog.btrim(coalesce(p_reason_code, '')), '') IS NULL THEN
    RAISE EXCEPTION 'a call that did not reach the recipient says why' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED', HINT = 'rule=reason_required';
  END IF;
  IF p_outcome <> 'unreachable' AND p_reason_code IS NOT NULL THEN
    RAISE EXCEPTION 'a call that reached the recipient carries no reason' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=reason_not_carried';
  END IF;
  IF p_outcome = 'address_correction' AND (p_requested_location IS NULL OR pg_catalog.jsonb_typeof(p_requested_location) IS DISTINCT FROM 'object'
     OR nullif(pg_catalog.btrim(coalesce(p_requested_location ->> 'address', '')), '') IS NULL) THEN
    RAISE EXCEPTION 'an address correction gives the place the recipient asked for' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=corrected_address_required';
  END IF;
  -- WHAT WAS AGREED on this call (Batch 5): who spoke (the recipient, or a receiver it had named), whether the place is workable on the route, the amount the recipient was told. Never a time.
  IF p_agreement IS NOT NULL THEN
    IF p_outcome NOT IN ('confirmed', 'reschedule', 'address_correction') OR pg_catalog.jsonb_typeof(p_agreement) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'an agreement is recorded with a call that reached someone who could agree' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=agreement_not_carried';
    END IF;
    agreed_by := p_agreement ->> 'agreed_by';
    receiver := (p_agreement ->> 'receiver_contact_id')::uuid;
    route_workable := (p_agreement ->> 'route_workable')::boolean;
    told_amount := (p_agreement ->> 'amount_due_minor')::bigint;
    IF agreed_by IS NULL OR agreed_by NOT IN ('RECIPIENT', 'DESIGNATED_RECEIVER') OR (agreed_by = 'DESIGNATED_RECEIVER' AND receiver IS NULL) THEN
      RAISE EXCEPTION 'an agreement is the recipient''s or its designated receiver''s' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=agreement_speaker';
    END IF;
  END IF;
  IF p_outcome NOT IN ('address_correction', 'reschedule') AND p_requested_location IS NOT NULL THEN
    RAISE EXCEPTION 'only an address correction gives a place' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=corrected_address_not_carried';
  END IF;
  -- A requested day and window belong to a reschedule; a window is whole and in order, and its strictness is said; no day that has passed.
  -- NO TIME SLOTS (the Product Owner, 16 December 2026): Melarc delivers on its route. A call names a day and nothing of the hour; a caller that sends one is told, never left to think it was taken.
  IF p_window_start IS NOT NULL OR p_window_end IS NOT NULL OR p_window_strict IS NOT NULL THEN
    RAISE EXCEPTION 'no time of day is offered or taken' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=time_slot_not_offered';
  END IF;
  IF p_outcome <> 'reschedule' AND p_requested_date IS NOT NULL THEN
    RAISE EXCEPTION 'only a reschedule asks for a day or a window' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=requested_not_carried';
  END IF;
  IF (p_window_start IS NULL) <> (p_window_end IS NULL) OR (p_window_start IS NULL) <> (p_window_strict IS NULL) OR p_window_start >= p_window_end THEN
    RAISE EXCEPTION 'a window has its start, its end after it, and whether it is strict' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=window';
  END IF;
  IF p_requested_date < today THEN
    RAISE EXCEPTION 'a day asked for has not passed' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=requested_date_past';
  END IF;
  IF p_contact_version IS NULL THEN
    RAISE EXCEPTION 'a call names the version of the facts it was made about' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=contact_version_required';
  END IF;

  -- As the caller: whether it has this call at all (the confirmation's policies hold the key, the hub and, for a rider, the call), asked before
  -- anything is locked.
  IF NOT EXISTS (SELECT 1 FROM public.recipient_confirmation AS c WHERE c.order_id = p_order) THEN
    RAISE EXCEPTION 'the caller has no call to make for this order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_call';
  END IF;
  -- THE CALLBACK (task B6): a rider whose parcel was taken off its draft for failed contact may restore it, so the run is locked first, as every
  -- change of a run takes it, before the order.
  IF caller = 'RIDER' THEN
    restore_run := melarc.callback_run(p_order, actor_id);
  END IF;
  -- As the system: the order locked first, as every writer of its facts takes it (task B4), and then read, in a statement of its own, so that a
  -- change committed while the call waited is the one it sees.
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  IF restore_run IS NOT NULL THEN
    PERFORM 1 FROM public.delivery_run AS r WHERE r.id = restore_run FOR UPDATE;
  END IF;
  -- A reschedule by rule may take the parcel off its draft: that run is locked before the order, as every change of a run is.
  IF p_outcome = 'reschedule' AND p_requested_date IS NOT NULL THEN
    PERFORM melarc.lock_run_of_order(p_order);
  END IF;
  PERFORM 1 FROM public."order" AS o WHERE o.id = p_order FOR UPDATE;
  SELECT o.lane, o.fulfilment_state, o.commercial_state, melarc.order_terms_in_force(o.id) -> 'location' AS place
    INTO facts
    FROM public."order" AS o WHERE o.id = p_order;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  -- As the caller: the order's confirmation, locked.
  SELECT c.* INTO held FROM public.recipient_confirmation AS c WHERE c.order_id = p_order FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the caller has no call to make for this order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_call';
  END IF;
  -- What was true before the locks is judged again now that the run and the order are held (the audit's H6, M2). That the rider still holds the call
  -- at all is the locked read of the confirmation above (its policy asks `rider_holds_call`, the callback included). A callback whose run has changed
  -- while it waited (the parcel was taken off another draft of the rider's since) is told to read again: the run it locked is not the one it may
  -- restore into, and the run of the new removal cannot be locked now that the order is.
  IF caller = 'RIDER' AND restore_run IS NOT NULL AND NOT melarc.order_on_a_stop(p_order)
     AND melarc.callback_run(p_order, actor_id) IS DISTINCT FROM restore_run THEN
    RAISE EXCEPTION 'the callback changed while it waited for its run' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=callback_changed';
  END IF;
  today := (pg_catalog.clock_timestamp() AT TIME ZONE 'Africa/Accra')::date;
  -- The order's stop, if it is on a run: the checkpoint closes when the run leaves, and a rider calls only from a draft.
  SELECT s.id, r.state, r.id, r.service_date, r.responsible_hub_id INTO stop_id, run_state, run_id, run_day, run_hub
    FROM public.delivery_stop AS s
    JOIN public.delivery_run AS r ON r.id = s.delivery_run_id AND r.responsible_hub_id = s.responsible_hub_id
   WHERE s.order_id = p_order AND s.released_at IS NULL AND s.state <> 'SKIPPED';
  IF FOUND AND run_state <> 'DRAFT' THEN
    RAISE EXCEPTION 'the call before dispatch closed when the run left: the next call is the next stop''s' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=checkpoint_closed';
  END IF;
  IF caller = 'RIDER' AND run_state = 'DRAFT' AND NOT melarc.service_day_open(run_hub, run_day) THEN
    RAISE EXCEPTION 'a rider calls on a draft only while its day has not ended' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=day_not_open';
  END IF;
  IF caller = 'RIDER' AND run_state IS DISTINCT FROM 'DRAFT' AND restore_run IS NULL THEN
    RAISE EXCEPTION 'a rider calls from the calls of a draft assigned to it' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_call';
  END IF;
  -- THE VERSION the call was made about, one of this order's and no other's; the order is locked, so no newer one appears while this is judged. A
  -- call about former facts is recorded as what happened and moves nothing, whatever the record now awaits.
  SELECT v.* INTO made_about FROM public.recipient_contact_version AS v WHERE v.id = p_contact_version AND v.order_id = p_order;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the facts the call names are not facts of this order' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=contact_version_unknown';
  END IF;
  stale := EXISTS (SELECT 1 FROM public.recipient_contact_version AS w WHERE w.order_id = p_order AND w.generation > made_about.generation);
  -- A confirmed record takes another call on its delivery day alone, until the rider has confirmed it that day (task B6; D-02-34): the delivery-day
  -- call is the rider's even after an officer's confirmation, and what an officer learns that day is recorded too.
  IF NOT stale AND held.state = 'CONFIRMED' AND (made_about.committed_date IS DISTINCT FROM today OR EXISTS (
       SELECT 1 FROM public.recipient_contact_attempt AS a
        WHERE a.order_id = p_order AND a.contact_version_id = made_about.id AND NOT a.superseded AND a.performed_by_actor_type = 'RIDER'
          AND a.pre_dispatch_outcome = 'confirmed' AND (a.performed_at AT TIME ZONE 'Africa/Accra')::date = today))
     -- After the rider confirmed that day only what puts the delivery in doubt is recorded (the audit's H2); every other call stays closed.
     AND NOT (made_about.committed_date IS NOT DISTINCT FROM today AND p_outcome = 'unreachable'
              AND p_reason_code IN ('FEE_DISPUTED', 'ORDER_DENIED', 'RECIPIENT_DECLINED')) THEN
    RAISE EXCEPTION 'the recipient has confirmed: a confirmed call is not made again' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_confirmed';
  END IF;
  -- THE SENIOR QUEUE'S EXIT (B2; D-02-13): a call of Senior Ops or a Platform Admin (judged by the service), with its words; anyone else waits. A refusal inside it still asks for both of its confirmations.
  IF NOT stale AND held.state = 'ESCALATED' AND caller = 'STAFF' THEN
    IF NOT coalesce(p_senior, false) THEN
      RAISE EXCEPTION 'a parcel in the senior queue is called by Senior Ops' USING ERRCODE = '23514', DETAIL = 'reason=INSUFFICIENT_AUTHORITY', HINT = 'rule=senior';
    END IF;
    IF note_text IS NULL THEN
      RAISE EXCEPTION 'a call from the senior queue says why, in words' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED', HINT = 'rule=note_required';
    END IF;
    PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
    IF (SELECT e.refused FROM melarc.hold_episode(p_order) AS e) THEN
      RAISE EXCEPTION 'a refusal is lifted by the recipient''s agreement and the Vendor''s confirmation together' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=refusal_needs_reinstatement';
    END IF;
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  ELSIF NOT stale AND held.state NOT IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER', 'CONFIRMED') THEN
    RAISE EXCEPTION 'the call awaits a decision of Ops' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=awaits_ops';
  END IF;

  -- The reason, as the caller reads the catalogue: an active RECIPIENT_CONTACT reason of this checkpoint, with the note it requires.
  IF p_outcome = 'unreachable' THEN
    SELECT c.* INTO reason FROM public.reason_code AS c WHERE c.code = p_reason_code AND c.domain = 'RECIPIENT_CONTACT' AND c.active;
    IF NOT FOUND OR NOT ('PRE_DISPATCH' = ANY (reason.valid_checkpoints)) THEN
      RAISE EXCEPTION 'the reason is not one of a call before dispatch' USING ERRCODE = '23514', DETAIL = 'reason=REASON_NOT_VALID_FOR_CHECKPOINT', HINT = 'rule=reason_checkpoint';
    END IF;
    IF reason.requires_note AND note_text IS NULL THEN
      RAISE EXCEPTION 'this reason needs a note in words' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED', HINT = 'rule=note_required';
    END IF;
  END IF;
  -- ONE CONVERSATION, SEVERAL PARCELS (task B6): the same caller, and each parcel of the visit of the first; each recorded on its own.
  IF p_conversation IS NOT NULL THEN
    SELECT a.order_id, a.performed_by, a.performed_by_actor_type INTO first_call FROM public.recipient_contact_attempt AS a
     WHERE a.conversation_id = p_conversation ORDER BY a.performed_at, a.id LIMIT 1;
    IF FOUND AND (first_call.performed_by <> actor_id OR first_call.performed_by_actor_type <> actor) THEN
      RAISE EXCEPTION 'a conversation is one caller''s' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_one_visit';
    END IF;
    IF FOUND AND first_call.order_id <> p_order THEN
      PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
      PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
      visit := melarc.visit_of(first_call.order_id);
      PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
      PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
      IF NOT p_order = ANY (visit) THEN
        RAISE EXCEPTION 'a conversation covers the parcels of one visit' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_one_visit';
      END IF;
    END IF;
  END IF;
  next_state := CASE p_outcome
                  WHEN 'confirmed' THEN 'CONFIRMED'
                  WHEN 'reschedule' THEN 'DETAILS_CORRECTION_REQUIRED'
                  WHEN 'address_correction' THEN 'DETAILS_CORRECTION_REQUIRED'
                  ELSE CASE WHEN reason.code = 'RECIPIENT_DECLINED' THEN 'REFUSED' ELSE 'ATTEMPTED_NO_ANSWER' END
                END;
  -- A call Melarc could not make counts against no one: a confirmed record stays confirmed (R1 §1.2).
  IF held.state = 'CONFIRMED' AND p_outcome = 'unreachable' AND reason.attribution = 'MELARC' THEN
    next_state := 'CONFIRMED';
  END IF;

  IF facts.lane IS DISTINCT FROM 'DOORSTEP' OR facts.commercial_state IS NOT DISTINCT FROM 'REVERSED'
     OR facts.fulfilment_state IS NULL
     OR NOT (facts.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' OR ((stale OR held.state = 'CONFIRMED') AND facts.fulfilment_state = 'READY_FOR_DISPATCH')) THEN
    RAISE EXCEPTION 'the order no longer awaits its recipient''s call' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_not_awaiting';
  END IF;

  -- A SUPERSEDED CALL (task B4): kept with the number that was rung and the version it was about; it corrects, confirms, captures and clears
  -- nothing, and the service answers it as the conflict it is once it is committed.
  IF stale THEN
    INSERT INTO public.recipient_contact_attempt (id, order_id, responsible_hub_id, checkpoint, delivery_stop_id, performed_by_actor_type, performed_by,
                                                  outcome, pre_dispatch_outcome, reason_snapshot, contact_number_used, note, contact_version_id, superseded,
                                                  delivery_run_id, conversation_id, requested_date, requested_window_start, requested_window_end, window_strict)
    VALUES (attempt, p_order, held.responsible_hub_id, 'PRE_DISPATCH', NULL, actor, actor_id,
            CASE WHEN p_outcome = 'unreachable' THEN 'UNSUCCESSFUL' ELSE 'SUCCESSFUL' END, p_outcome,
            CASE WHEN p_outcome = 'unreachable'
                 THEN pg_catalog.jsonb_build_object('reason_code', reason.code, 'label', reason.label, 'attribution', reason.attribution) END,
            made_about.official_phone, note_text, made_about.id, true,
            coalesce(run_id, restore_run), p_conversation, p_requested_date, p_window_start, p_window_end, p_window_strict);
    RETURN QUERY SELECT attempt, held.state, held.state, facts.fulfilment_state, NULL::uuid, made_about.official_phone, actor, reason.label, reason.attribution, held.responsible_hub_id, true,
                        coalesce(run_id, restore_run), false, NULL::uuid, NULL::text, false, NULL::date, false;
    RETURN;
  END IF;

  -- A receiver the recipient names on this call is kept with the parcel (the recipient's own word), before the agreement names it.
  IF p_agreement -> 'receiver' IS NOT NULL THEN
    SELECT added.out_contact INTO receiver FROM melarc.add_order_contact(pg_catalog.uuidv7(), p_order, 'DESIGNATED_RECEIVER', p_agreement #>> '{receiver,phone_e164}', p_agreement #>> '{receiver,phone_as_entered}', p_agreement #>> '{receiver,name}', 'RECIPIENT', NULL) AS added;
  END IF;
  -- A receiver that speaks, or that the agreement names, is an active designated receiver of this order: a helper, a sender or an unknown answerer never stands for the recipient.
  IF receiver IS NOT NULL THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
    IF NOT EXISTS (SELECT 1 FROM public.order_contact AS k WHERE k.id = receiver AND k.order_id = p_order AND k.purpose = 'DESIGNATED_RECEIVER' AND k.state = 'ACTIVE') THEN
      RAISE EXCEPTION 'only a receiver the recipient named stands for it' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_a_receiver';
    END IF;
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  END IF;

  -- WHO TOOK THE CALL OVER, and whether a parcel taken off for failed contact comes back (task B6).
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  taken := EXISTS (SELECT 1 FROM public.recipient_call_claim AS k
                    WHERE k.order_id = p_order AND k.ended_at IS NULL AND k.expires_at > pg_catalog.clock_timestamp()
                      AND k.claimed_by = actor_id AND k.claimed_by_actor_type = actor AND k.takeover);
  IF restore_run IS NOT NULL AND p_outcome = 'confirmed' THEN
    -- The run is read under the call's own capability; the order's facts under planning's.
    run_open := EXISTS (SELECT 1 FROM public.delivery_run AS r WHERE r.id = restore_run AND r.state = 'DRAFT' AND r.service_date = today
                         AND melarc.service_day_open(r.responsible_hub_id, r.service_date));
    PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
    SELECT r.commercial_state, r.lane, r.committed_date, r.vendor_held, r.parcel_held, r.dispute_held, r.held_through, r.claim_run_id INTO target
      FROM melarc.delivery_order_rows(ARRAY[p_order]) AS r;
    SELECT pg_catalog.count(*) INTO holding FROM public.delivery_stop AS s WHERE s.delivery_run_id = restore_run AND s.state = 'PENDING' AND s.released_at IS NULL;
    outcome_of_restoration := CASE
      WHEN NOT run_open THEN 'RUN_NOT_OPEN'
      WHEN holding >= 64 THEN 'RUN_FULL'
      WHEN target.claim_run_id IS NOT NULL THEN 'CLAIMED'
      WHEN melarc.order_planning_held(target.vendor_held, target.parcel_held, target.dispute_held, target.held_through, today) THEN 'HELD'
      WHEN target.lane <> 'DOORSTEP' OR target.commercial_state NOT IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE')
           OR target.committed_date IS DISTINCT FROM today THEN 'NOT_ELIGIBLE'
      ELSE 'RESTORED' END;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);

  -- As the caller: the request an address correction makes, the attempt, the record, and the landmark on the order's stop.
  IF p_requested_location IS NOT NULL THEN
    request := pg_catalog.gen_random_uuid();
    INSERT INTO public.location_change_request (id, order_id, responsible_hub_id, original_location, requested_location, requested_by,
                                                recorded_by_actor_type, recorded_by, note)
    VALUES (request, p_order, held.responsible_hub_id, facts.place, p_requested_location, 'RECIPIENT', actor, actor_id, note_text);
  END IF;
  INSERT INTO public.recipient_contact_attempt (id, order_id, responsible_hub_id, checkpoint, delivery_stop_id, performed_by_actor_type, performed_by,
                                                outcome, pre_dispatch_outcome, reason_snapshot, contact_number_used, note, location_change_request_id, contact_version_id,
                                                delivery_run_id, takeover, conversation_id, requested_date, requested_window_start, requested_window_end, window_strict, restoration)
  VALUES (attempt, p_order, held.responsible_hub_id, 'PRE_DISPATCH', NULL, actor, actor_id,
          CASE WHEN p_outcome = 'unreachable' THEN 'UNSUCCESSFUL' ELSE 'SUCCESSFUL' END, p_outcome,
          CASE WHEN p_outcome = 'unreachable'
               THEN pg_catalog.jsonb_build_object('reason_code', reason.code, 'label', reason.label, 'attribution', reason.attribution) END,
          made_about.official_phone, note_text, request, made_about.id,
          coalesce(run_id, restore_run), taken, p_conversation, p_requested_date, p_window_start, p_window_end, p_window_strict, outcome_of_restoration);
  IF held.state = 'ESCALATED' THEN
    UPDATE public.recipient_confirmation SET state = 'AWAITING_ATTEMPT', escalated_at = NULL WHERE order_id = p_order;
  END IF;
  -- A RESCHEDULE THE RULE ACCEPTS (task B5; R2 section 2.2): the date the recipient gave is a routine one (melarc.reschedule_judgement says none of its rules is broken), so it is
  -- applied here, in the call's own transaction, as a new promise; the confirmation is then what the writer of the promise left it (reset where it was confirmed), not a correction for Ops to
  -- decide, and the landmark of a call about a day that has changed is not kept (the reset clears it). Any other reschedule goes to Ops as it always did.
  IF p_outcome = 'reschedule' AND p_requested_date IS NOT NULL AND melarc.apply_routine_reschedule(p_order, p_requested_date) THEN
    rescheduled := p_requested_date;
    -- Read as the system: the rider that asked for the day no longer reads the parcel once it has left the draft it held.
    PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
    SELECT c.state INTO next_state FROM public.recipient_confirmation AS c WHERE c.order_id = p_order;
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  ELSE
    UPDATE public.recipient_confirmation
       SET state = next_state, refined_location_note = coalesce(landmark, refined_location_note)
     WHERE order_id = p_order;
    IF landmark IS NOT NULL AND stop_id IS NOT NULL THEN
      UPDATE public.delivery_stop SET refined_location_note = landmark WHERE id = stop_id;
    END IF;
  END IF;

  -- WHAT WAS AGREED, linked to the facts it was about (the call itself is never changed). A date that moves still needs that day's own confirmation, so an agreement of a new day is never applied.
  IF p_agreement IS NOT NULL THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
    INSERT INTO public.recipient_agreement (id, order_id, responsible_hub_id, attempt_id, agreed_by, receiver_contact_id, route_workable, service_date, destination,
                                            recipient_amount_minor, base_version_id, applied_version_id, applied_at)
    VALUES (pg_catalog.uuidv7(), p_order, held.responsible_hub_id, attempt, agreed_by, receiver, route_workable, coalesce(p_requested_date, made_about.committed_date),
            coalesce(p_requested_location, made_about.destination), told_amount, made_about.id,
            CASE WHEN p_outcome = 'confirmed' THEN made_about.id END, CASE WHEN p_outcome = 'confirmed' THEN pg_catalog.transaction_timestamp() END);
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  END IF;
  -- THE PLACE AGREED, APPLIED BY RULE where nothing stands in its way (the same zone and price, a workable route, no pin to move): the call that was made confirms the new place and nobody is rung again.
  IF request IS NOT NULL AND p_agreement IS NOT NULL AND coalesce(route_workable, false) AND (p_outcome = 'address_correction' OR rescheduled IS NOT NULL)
     AND melarc.location_change_blocker(p_order, request, p_zone) IS NULL THEN
    PERFORM melarc.apply_location_change(p_order, request, 'APPLIED_BY_RULE', 'SYSTEM', melarc.reserved_system_actor_id(), NULL);
    applied_place := true;
    PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
    SELECT c.state INTO next_state FROM public.recipient_confirmation AS c WHERE c.order_id = p_order;
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  END IF;

  -- As the system: the order cleared for dispatch, where the call confirmed it and it is commercially cleared (state-machines.md section 9).
  fulfilment := facts.fulfilment_state;
  IF applied_place THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
    SELECT o.fulfilment_state INTO fulfilment FROM public."order" AS o WHERE o.id = p_order;
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  END IF;
  IF NOT applied_place AND next_state = 'CONFIRMED' AND facts.commercial_state IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE') THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
    UPDATE public."order" SET fulfilment_state = 'READY_FOR_DISPATCH' WHERE id = p_order;
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    fulfilment := 'READY_FOR_DISPATCH';
  END IF;
  -- A delivery-day call that did not confirm what an officer had confirmed takes the order back to await its recipient (task B6).
  IF held.state = 'CONFIRMED' AND next_state <> 'CONFIRMED' AND facts.fulfilment_state = 'READY_FOR_DISPATCH' THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
    IF rescheduled IS NULL THEN
      UPDATE public."order" SET fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' WHERE id = p_order;
    END IF;
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    fulfilment := 'AWAITING_RECIPIENT_CONFIRMATION';
    returned := true;
  END IF;

  -- The callback restores the parcel once, as a new stop after the last of its original draft; the earlier one stays as its history.
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  IF outcome_of_restoration = 'RESTORED' THEN
    restored := pg_catalog.gen_random_uuid();
    INSERT INTO public.delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence, refined_location_note)
    VALUES (restored, restore_run, p_order, held.responsible_hub_id,
            (SELECT coalesce(pg_catalog.max(s.sequence), 0) + 1 FROM public.delivery_stop AS s WHERE s.delivery_run_id = restore_run),
            coalesce(landmark, held.refined_location_note));
  END IF;
  -- The call is made: the caller's claim of it ends.
  UPDATE public.recipient_call_claim SET ended_at = pg_catalog.clock_timestamp(), ended_reason = 'CALLED'
   WHERE order_id = p_order AND ended_at IS NULL AND claimed_by = actor_id AND claimed_by_actor_type = actor;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);

  RETURN QUERY SELECT attempt, held.state, next_state, fulfilment, request, made_about.official_phone, actor, reason.label, reason.attribution, held.responsible_hub_id, false,
                      coalesce(run_id, restore_run), taken, restored, outcome_of_restoration, returned, rescheduled, applied_place;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid, date, time, time, boolean, uuid, jsonb, uuid, boolean) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid, date, time, time, boolean, uuid, jsonb, uuid, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid, date, time, time, boolean, uuid, jsonb, uuid, boolean) TO melarc_api_runtime;
--> statement-breakpoint
-- THE VERDICT ON A NEW DAY, restated from 0222 with the one extension of a held parcel.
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
  -- THE ONE EXTENSION (B2): the parcel it was granted to, and no other, may be moved that many days further.
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  IF EXISTS (SELECT 1 FROM public.recipient_hold_extension AS x WHERE x.order_id = p_order) THEN
    window_days := window_days + coalesce(melarc.hold_days(ord.responsible_hub_id, 'hold_extension_days'), 0);
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF p_date > original + window_days THEN RETURN 'beyond_window'; END IF;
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
-- THE RIDER'S CALL, restated from 0216: a parcel whose contact moved to Ops is no longer the rider's to ring.
CREATE OR REPLACE FUNCTION melarc.rider_holds_call_for(p_order uuid, p_rider uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT p_rider IS NOT NULL AND NOT melarc.contact_moved_to_ops(p_order) AND (EXISTS (
    SELECT 1
      FROM public.delivery_stop AS s
      JOIN public.delivery_run AS r ON r.id = s.delivery_run_id AND r.responsible_hub_id = s.responsible_hub_id
     WHERE s.order_id = p_order AND s.released_at IS NULL AND s.state <> 'SKIPPED'
       AND r.assigned_rider_id = p_rider
       AND (r.state IN ('DISPATCHED', 'IN_PROGRESS')
            OR (r.state = 'DRAFT' AND r.released_for_confirmation_at IS NOT NULL AND melarc.service_day_open(r.responsible_hub_id, r.service_date))))
    OR melarc.callback_run(p_order, p_rider) IS NOT NULL)
$$;
--> statement-breakpoint
-- THE RECONCILIATION, restated from 0221 with the answer a payer correction gives a disputed fee.
CREATE OR REPLACE FUNCTION melarc.reconcile_recipient_confirmation(p_order uuid, p_cause text)
RETURNS TABLE (final_version integer, confirmation_reset boolean, order_returned boolean, order_cleared boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  ord record;
  held public.recipient_confirmation%ROWTYPE;
  facts record;
  latest public.recipient_contact_version%ROWTYPE;
  place_moved boolean;
  now_state text;
  reset boolean := false;
  returned boolean := false;
  cleared boolean := false;
  version_after integer;
  new_version uuid;
  settled text;
BEGIN
  IF p_cause IS NULL OR p_cause NOT IN ('BACKFILL', 'RECIPIENT_CORRECTION', 'TERMS_CHANGE', 'PAYER_CORRECTION', 'COMMITMENT_REVISION') THEN
    RAISE EXCEPTION 'a reconciliation names the change that called it' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'confirmation_reset', true);
  -- The order first, then its confirmation: the order in which the writers and the call take them.
  PERFORM 1 FROM public."order" AS o WHERE o.id = p_order FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no order to reconcile' USING ERRCODE = '42501';
  END IF;
  SELECT o.lane, o.fulfilment_state, o.commercial_state INTO ord FROM public."order" AS o WHERE o.id = p_order;
  SELECT c.* INTO held FROM public.recipient_confirmation AS c WHERE c.order_id = p_order FOR UPDATE;
  IF FOUND AND ord.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN
    now_state := held.state;
    SELECT f.* INTO facts FROM melarc.recipient_contact_facts(p_order) AS f;
    SELECT v.* INTO latest FROM public.recipient_contact_version AS v WHERE v.order_id = p_order ORDER BY v.generation DESC LIMIT 1;
    IF latest.id IS NULL OR facts.official_phone IS DISTINCT FROM latest.official_phone OR facts.destination IS DISTINCT FROM latest.destination
       OR facts.committed_date IS DISTINCT FROM latest.committed_date THEN
      place_moved := latest.id IS NULL OR facts.destination IS DISTINCT FROM latest.destination;
      new_version := pg_catalog.uuidv7();
      INSERT INTO public.recipient_contact_version (id, order_id, responsible_hub_id, generation, official_phone, destination, committed_date, cause)
      VALUES (new_version, p_order, held.responsible_hub_id, coalesce(latest.generation, 0) + 1, facts.official_phone, facts.destination, facts.committed_date, p_cause);
      -- WHAT THIS VERSION SETTLES (Batch 5): an agreement made about exactly these facts confirms them on the call that was made; a question they answer without one sends the parcel back to be called.
      IF latest.id IS NOT NULL THEN
        settled := melarc.settle_agreed_change(p_order, latest.id, new_version, held.state);
      END IF;
      IF settled = 'CONFIRMED' THEN
        now_state := 'CONFIRMED';
      ELSIF settled = 'AWAITING' THEN
        now_state := 'AWAITING_ATTEMPT';
      ELSE
        reset := held.state = 'CONFIRMED';
        IF reset THEN
          now_state := 'AWAITING_ATTEMPT';
        END IF;
      END IF;
      -- The sender is told once of a change of the day or the place.
      IF latest.id IS NOT NULL THEN
        PERFORM melarc.note_order_change(p_order, latest.id, new_version, p_cause);
      END IF;
      IF now_state IS DISTINCT FROM held.state OR (place_moved AND held.refined_location_note IS NOT NULL) THEN
        UPDATE public.recipient_confirmation
           SET state = now_state, refined_location_note = CASE WHEN place_moved THEN NULL ELSE refined_location_note END
         WHERE order_id = p_order;
      END IF;
      IF place_moved THEN
        UPDATE public.delivery_stop SET refined_location_note = NULL WHERE order_id = p_order AND released_at IS NULL AND refined_location_note IS NOT NULL;
      END IF;
    END IF;
    IF ord.fulfilment_state = 'READY_FOR_DISPATCH' AND now_state <> 'CONFIRMED' THEN
      UPDATE public."order" SET fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' WHERE id = p_order;
      returned := true;
    ELSIF ord.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' AND ord.lane = 'DOORSTEP' AND now_state = 'CONFIRMED'
          AND ord.commercial_state IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE') THEN
      UPDATE public."order" SET fulfilment_state = 'READY_FOR_DISPATCH' WHERE id = p_order;
      cleared := true;
    END IF;
  END IF;
  -- A DISPUTED FEE IS ANSWERED BY THE APPROVED PAYER CORRECTION THAT LEAVES THE RECIPIENT NOTHING TO PAY (B9): the correction is the authorised, recorded act; nothing else (no timer, note or carry) clears a dispute.
  IF p_cause = 'PAYER_CORRECTION' THEN
    INSERT INTO public.recipient_dispute_resolution (attempt_id, order_id, responsible_hub_id, resolved_by, note)
    SELECT a.id, a.order_id, a.responsible_hub_id, coalesce(melarc.current_principal_id(), melarc.reserved_system_actor_id()), 'Payer correction approved: the recipient pays nothing'
      FROM public.recipient_contact_attempt AS a
      JOIN public."order" AS o ON o.id = a.order_id
     WHERE a.order_id = p_order AND a.checkpoint = 'PRE_DISPATCH' AND NOT a.superseded AND a.reason_snapshot ->> 'reason_code' = 'FEE_DISPUTED'
       AND (o.payer_allocation ->> 'recipient_minor') = '0'
       AND NOT EXISTS (SELECT 1 FROM public.recipient_dispute_resolution AS r WHERE r.attempt_id = a.id);
  END IF;
  SELECT o.version INTO version_after FROM public."order" AS o WHERE o.id = p_order;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT version_after, reset, returned, cleared;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.reschedule_judgement(uuid, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.reschedule_judgement(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.reschedule_judgement(uuid, date) TO melarc_owner;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_holds_call_for(uuid, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_holds_call_for(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_holds_call_for(uuid, uuid) TO melarc_owner;
--> statement-breakpoint
ALTER FUNCTION melarc.reconcile_recipient_confirmation(uuid, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.reconcile_recipient_confirmation(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.reconcile_recipient_confirmation(uuid, text) TO melarc_owner;
