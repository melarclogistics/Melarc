CREATE TABLE "recipient_agreement" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"attempt_id" uuid NOT NULL,
	"agreed_by" text NOT NULL,
	"receiver_contact_id" uuid,
	"route_workable" boolean,
	"service_date" date NOT NULL,
	"destination" jsonb NOT NULL,
	"recipient_amount_minor" bigint,
	"base_version_id" uuid NOT NULL,
	"applied_version_id" uuid,
	"applied_at" timestamp with time zone,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recipient_agreement_attempt_key" UNIQUE("attempt_id"),
	CONSTRAINT "recipient_agreement_speaker_closed" CHECK ("recipient_agreement"."agreed_by" IN ('RECIPIENT', 'DESIGNATED_RECEIVER')),
	CONSTRAINT "recipient_agreement_receiver_named" CHECK (("recipient_agreement"."agreed_by" = 'DESIGNATED_RECEIVER') <= ("recipient_agreement"."receiver_contact_id" IS NOT NULL)),
	CONSTRAINT "recipient_agreement_destination" CHECK (jsonb_typeof("recipient_agreement"."destination") = 'object' AND length(btrim(coalesce("recipient_agreement"."destination" ->> 'address', ''))) > 0),
	CONSTRAINT "recipient_agreement_amount" CHECK ("recipient_agreement"."recipient_amount_minor" IS NULL OR "recipient_agreement"."recipient_amount_minor" >= 0),
	CONSTRAINT "recipient_agreement_applied_together" CHECK (("recipient_agreement"."applied_version_id" IS NULL) = ("recipient_agreement"."applied_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "vendor_contact_notice" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"audience" text NOT NULL,
	"vendor_organization_id" uuid,
	"kind" text NOT NULL,
	"cause_key" text NOT NULL,
	"service_date" date,
	"channels" text[] NOT NULL,
	"facts" jsonb NOT NULL,
	"decided_by_type" text NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendor_contact_notice_once" UNIQUE("order_id","kind","cause_key"),
	CONSTRAINT "vendor_contact_notice_kind_closed" CHECK ("vendor_contact_notice"."kind" IN ('ORDER_CHANGED', 'PARCEL_HELD_STATUS', 'ASSISTANCE_REQUESTED', 'PARCEL_ISSUE_RAISED', 'HOLD_REMINDER', 'SENDER_HELP_REQUIRED')),
	CONSTRAINT "vendor_contact_notice_audience_closed" CHECK ("vendor_contact_notice"."audience" IN ('VENDOR', 'INDIVIDUAL_SENDER')),
	CONSTRAINT "vendor_contact_notice_audience_vendor" CHECK (("vendor_contact_notice"."audience" = 'VENDOR') = ("vendor_contact_notice"."vendor_organization_id" IS NOT NULL)),
	CONSTRAINT "vendor_contact_notice_channels" CHECK ("vendor_contact_notice"."channels" <@ ARRAY['PORTAL', 'SMS']::text[]),
	CONSTRAINT "vendor_contact_notice_facts_object" CHECK (jsonb_typeof("vendor_contact_notice"."facts") = 'object')
);
--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" DROP CONSTRAINT "recipient_contact_attempt_location_change_facts";--> statement-breakpoint
ALTER TABLE "location_change_request" ADD COLUMN "decision" text;--> statement-breakpoint
ALTER TABLE "location_change_request" ADD COLUMN "decided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "location_change_request" ADD COLUMN "decided_by_type" text;--> statement-breakpoint
ALTER TABLE "location_change_request" ADD COLUMN "decided_by" uuid;--> statement-breakpoint
ALTER TABLE "location_change_request" ADD COLUMN "decision_note" text;--> statement-breakpoint
ALTER TABLE "location_change_request" ADD COLUMN "resolved_version_id" uuid;--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD CONSTRAINT "recipient_contact_attempt_id_order_key" UNIQUE("id","order_id");
--> statement-breakpoint
ALTER TABLE "recipient_agreement" ADD CONSTRAINT "recipient_agreement_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipient_agreement" ADD CONSTRAINT "recipient_agreement_attempt_fkey" FOREIGN KEY ("attempt_id","order_id") REFERENCES "public"."recipient_contact_attempt"("id","order_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipient_agreement" ADD CONSTRAINT "recipient_agreement_receiver_fkey" FOREIGN KEY ("receiver_contact_id","order_id","responsible_hub_id") REFERENCES "public"."order_contact"("id","order_id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipient_agreement" ADD CONSTRAINT "recipient_agreement_base_version_fkey" FOREIGN KEY ("base_version_id","order_id") REFERENCES "public"."recipient_contact_version"("id","order_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_contact_notice" ADD CONSTRAINT "vendor_contact_notice_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "recipient_agreement_order_idx" ON "recipient_agreement" USING btree ("order_id","recorded_at");--> statement-breakpoint
CREATE INDEX "vendor_contact_notice_vendor_idx" ON "vendor_contact_notice" USING btree ("vendor_organization_id","decided_at");--> statement-breakpoint
CREATE INDEX "vendor_contact_notice_order_idx" ON "vendor_contact_notice" USING btree ("order_id","decided_at");--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD CONSTRAINT "recipient_contact_attempt_location_change_facts" CHECK ("recipient_contact_attempt"."pre_dispatch_outcome" IS NULL OR ((("recipient_contact_attempt"."pre_dispatch_outcome" = 'address_correction' AND NOT "recipient_contact_attempt"."superseded") <= ("recipient_contact_attempt"."location_change_request_id" IS NOT NULL)) AND (("recipient_contact_attempt"."location_change_request_id" IS NOT NULL) <= ("recipient_contact_attempt"."pre_dispatch_outcome" IN ('address_correction', 'reschedule') AND NOT "recipient_contact_attempt"."superseded"))));--> statement-breakpoint
ALTER TABLE "location_change_request" ADD CONSTRAINT "location_change_request_decision_closed" CHECK ("location_change_request"."decision" IS NULL OR "location_change_request"."decision" IN ('APPLIED_BY_RULE', 'ACCEPTED', 'DECLINED', 'APPLIED_BY_CHANGE'));--> statement-breakpoint
ALTER TABLE "location_change_request" ADD CONSTRAINT "location_change_request_decision_facts" CHECK (("location_change_request"."decision" IS NULL) = ("location_change_request"."decided_at" IS NULL) AND ("location_change_request"."decision" IS NULL) = ("location_change_request"."decided_by_type" IS NULL) AND ("location_change_request"."decision" IS DISTINCT FROM 'DECLINED' OR "location_change_request"."decision_note" IS NOT NULL));
--> statement-breakpoint
-- SLICE-002, the corrections of Batch 5 (the Product Owner, 16 December 2026: **one conversation can settle a change of place**), forward from 0220. A call may record what was agreed (who spoke, the exact
-- place, the day, the terms); a place the rule accepts (the same zone and price, a route the recorder finds workable, no pin to move, an order not paid for or reserved) is applied in the call's own
-- transaction by the existing recipient correction; any other waits for Ops, who applies it through the existing correction or terms-change controls. **The reconciliation honours an agreement only for
-- the exact facts it named**: then the call that was made confirms them and nobody is called again; otherwise the parcel is called again. A change of date or place tells the sender once (a notice is
-- decided here, sent by the notification lane). Nothing of the delivery code's destination moves.
ALTER TABLE "recipient_agreement" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "recipient_agreement" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "recipient_agreement" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "vendor_contact_notice" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "vendor_contact_notice" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "vendor_contact_notice" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON "recipient_agreement" TO melarc_api_runtime;
--> statement-breakpoint
GRANT SELECT ON "vendor_contact_notice" TO melarc_api_runtime;
--> statement-breakpoint
CREATE POLICY "recipient_agreement_read" ON "recipient_agreement" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch')
      AND (melarc.hub_scope_mode() = 'ALL' OR "recipient_agreement"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'RIDER' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND melarc.rider_holds_call("recipient_agreement"."order_id")
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_agreement_system_recipient_call" ON "recipient_agreement" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_agreement_system_confirmation_reset" ON "recipient_agreement" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_agreement_system_delivery_plan" ON "recipient_agreement" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_agreement_record" ON "recipient_agreement" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_agreement_apply" ON "recipient_agreement" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_contact_notice_read" ON "vendor_contact_notice" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch')
      AND (melarc.hub_scope_mode() = 'ALL' OR "vendor_contact_notice"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_contact_notice_system_recipient_call" ON "vendor_contact_notice" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_contact_notice_system_confirmation_reset" ON "vendor_contact_notice" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_contact_notice_system_delivery_plan" ON "vendor_contact_notice" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- The second change of one act joins the notice of the first (below): only a notice written by this very transaction, by the reconciliation.
CREATE POLICY "vendor_contact_notice_merge" ON "vendor_contact_notice" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner' AND "vendor_contact_notice"."decided_at" = pg_catalog.transaction_timestamp()
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_contact_notice_decide_recipient_call" ON "vendor_contact_notice" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_contact_notice_decide_confirmation_reset" ON "vendor_contact_notice" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_contact_notice_decide_delivery_plan" ON "vendor_contact_notice" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- THE REQUEST OF A PLACE, read and decided by the platform's own functions (each capability names what it does).
CREATE POLICY "location_change_request_system_read_recipient_call" ON "location_change_request" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "location_change_request_system_read_confirmation_reset" ON "location_change_request" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "location_change_request_system_read_delivery_plan" ON "location_change_request" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "location_change_request_decide_recipient_call" ON "location_change_request" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner'
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "location_change_request_decide_confirmation_reset" ON "location_change_request" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- A request keeps what was asked for; its decision is written once (and the version the place took, once).
CREATE OR REPLACE FUNCTION melarc.location_change_request_kept() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  decision_columns constant text[] := ARRAY['decision', 'decided_at', 'decided_by_type', 'decided_by', 'decision_note', 'resolved_version_id'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a location-change request is never removed' USING ERRCODE = '23514';
  END IF;
  IF (pg_catalog.to_jsonb(NEW) - decision_columns) IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - decision_columns) THEN
    RAISE EXCEPTION 'a location-change request keeps what was asked for' USING ERRCODE = '23514';
  END IF;
  IF OLD.decision IS NOT NULL
     AND NOT (OLD.resolved_version_id IS NULL AND (pg_catalog.to_jsonb(NEW) - 'resolved_version_id') IS NOT DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'resolved_version_id')) THEN
    RAISE EXCEPTION 'a decision of a location-change request is written once' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE POLICY "recipient_contact_attempt_confirmation_reset_read" ON "recipient_contact_attempt" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "order_contact_agreement_read_recipient_call" ON "order_contact" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "order_contact_agreement_read_confirmation_reset" ON "order_contact" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "order_amendment_location_read" ON "order_amendment" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "order_amendment_location_apply" ON "order_amendment" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner' AND "order_amendment"."kind" = 'RECIPIENT_CORRECTION'
    ELSE false
  END
);
--> statement-breakpoint
-- THE SENDER IS TOLD OF A CHANGE OF THE DAY OR THE PLACE, decided once for each version of the facts (a retry writes nothing more): the order's reference, what changed and the fee effect of a change of
-- terms of this transaction. No number, no code, no internal note.
CREATE FUNCTION melarc.note_order_change(p_order uuid, p_previous uuid, p_next uuid, p_cause text) RETURNS boolean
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
  SELECT o.code, o.responsible_hub_id, o.vendor_organization_id INTO ord FROM public."order" AS o WHERE o.id = p_order;
  SELECT pg_catalog.jsonb_build_object('sender_minor_before', (t.previous_terms #>> '{payer_allocation,sender_minor}')::bigint, 'sender_minor_after', (t.resulting_allocation ->> 'sender_minor')::bigint)
    INTO fee FROM public.order_terms_change AS t WHERE t.order_id = p_order AND t.state = 'APPROVED' AND t.decided_at = pg_catalog.transaction_timestamp();
  change := pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
    'order_code', ord.code, 'cause', p_cause,
    'previous_date', before_version.committed_date, 'date', after_version.committed_date,
    'previous_address', CASE WHEN (before_version.destination ->> 'address') IS DISTINCT FROM (after_version.destination ->> 'address') THEN before_version.destination ->> 'address' END,
    'address', CASE WHEN (before_version.destination ->> 'address') IS DISTINCT FROM (after_version.destination ->> 'address') THEN after_version.destination ->> 'address' END,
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
ALTER FUNCTION melarc.note_order_change(uuid, uuid, uuid, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.note_order_change(uuid, uuid, uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.note_order_change(uuid, uuid, uuid, text) TO melarc_owner;
--> statement-breakpoint
-- WHAT A NEW VERSION OF THE FACTS SETTLES, asked by the reconciliation alone (the system under `confirmation_reset`): a pending request for the place now in force is marked applied; **an agreement the new
-- facts match exactly** (the version it was made about just before, the same day, the same place, the amount where it spoke of money, a receiver still named, given today) confirms them, on the one call that
-- was made; a question the facts answer without such an agreement sends the parcel back to be called. Answers CONFIRMED, AWAITING or nothing.
CREATE FUNCTION melarc.settle_agreed_change(p_order uuid, p_previous uuid, p_next uuid, p_state text) RETURNS text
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
     AND (g.recipient_amount_minor IS NULL OR g.recipient_amount_minor = coalesce((o.payer_allocation ->> 'recipient_minor')::bigint, 0))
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
ALTER FUNCTION melarc.settle_agreed_change(uuid, uuid, uuid, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.settle_agreed_change(uuid, uuid, uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.settle_agreed_change(uuid, uuid, uuid, text) TO melarc_owner;
--> statement-breakpoint
-- WHY A REQUESTED PLACE CANNOT BE APPLIED BY THE CORRECTION OF THE RECIPIENT (the rule, and an officer's acceptance, ask the same): null where it can. The zone the address resolves to is the server's own
-- (the service's pricing reader), compared with the zone of the terms in force; a pin or a coordinate, a change already made elsewhere or a price to move needs the terms change (its maker and checker).
CREATE FUNCTION melarc.location_change_blocker(p_order uuid, p_request uuid, p_zone uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  asked record;
  facts record;
  ord record;
  terms jsonb;
  stop_state text;
  open_change boolean;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT r.* INTO asked FROM public.location_change_request AS r WHERE r.id = p_request AND r.order_id = p_order;
  SELECT f.* INTO facts FROM melarc.delivery_order_rows(ARRAY[p_order]) AS f;
  SELECT o.commercial_state, o.locked_at, o.terms_changes, o.recipient INTO ord FROM public."order" AS o WHERE o.id = p_order;
  SELECT r.state INTO stop_state FROM public.delivery_stop AS s JOIN public.delivery_run AS r ON r.id = s.delivery_run_id WHERE s.order_id = p_order AND s.released_at IS NULL LIMIT 1;
  open_change := EXISTS (SELECT 1 FROM public.order_terms_change AS t WHERE t.order_id = p_order AND t.state = 'REQUESTED')
              OR EXISTS (SELECT 1 FROM public.payer_correction AS p WHERE p.order_id = p_order AND p.state = 'REQUESTED');
  terms := melarc.order_terms_in_force(p_order);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF asked.id IS NULL THEN RETURN 'no_request'; END IF;
  IF asked.decision IS NOT NULL THEN RETURN 'already_decided'; END IF;
  IF facts.lane IS DISTINCT FROM 'DOORSTEP' THEN RETURN 'lane_not_supported'; END IF;
  IF facts.fulfilment_state IS NULL OR facts.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN RETURN 'order_dispatched'; END IF;
  IF stop_state IS NOT NULL AND stop_state <> 'DRAFT' THEN RETURN 'order_dispatched'; END IF;
  IF ord.locked_at IS NULL THEN RETURN 'order_not_confirmed'; END IF;
  IF ord.commercial_state IS NULL OR ord.commercial_state NOT IN ('PRICED', 'NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED') THEN RETURN 'order_progressed'; END IF;
  IF facts.parcel_held OR facts.dispute_held OR facts.vendor_held THEN RETURN 'held'; END IF;
  IF open_change THEN RETURN 'correction_open'; END IF;
  IF coalesce(ord.terms_changes, 0) > 0
     OR asked.requested_location ?| ARRAY['latitude', 'longitude', 'map_link']
     OR (ord.recipient -> 'location') ?| ARRAY['latitude', 'longitude', 'map_link'] THEN
    RETURN 'needs_terms_change';
  END IF;
  IF p_zone IS NULL OR p_zone::text IS DISTINCT FROM (terms -> 'destination_zone_snapshot' ->> 'zone_id') THEN RETURN 'needs_terms_change'; END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.location_change_blocker(uuid, uuid, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.location_change_blocker(uuid, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.location_change_blocker(uuid, uuid, uuid) TO melarc_owner;
--> statement-breakpoint
-- THE PLACE APPLIED, the one writer for the rule and for an officer's acceptance: the decision, the record of the recipient's correction (the address and its landmark, nothing else of the place), the
-- order, and the reconciliation, which honours the agreement where the facts are exactly its own.
CREATE FUNCTION melarc.apply_location_change(p_order uuid, p_request uuid, p_decision text, p_actor_type text, p_actor uuid, p_note text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  asked public.location_change_request%ROWTYPE;
  ord record;
  place jsonb;
  corrected jsonb;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  SELECT o.version, o.responsible_hub_id, o.recipient INTO ord FROM public."order" AS o WHERE o.id = p_order FOR UPDATE;
  SELECT r.* INTO asked FROM public.location_change_request AS r WHERE r.id = p_request AND r.order_id = p_order FOR UPDATE;
  IF asked.id IS NULL OR asked.decision IS NOT NULL THEN
    RAISE EXCEPTION 'the request has been decided already' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_decided';
  END IF;
  place := (ord.recipient -> 'location') - 'landmark';
  place := place || pg_catalog.jsonb_build_object('address', asked.requested_location ->> 'address');
  IF nullif(pg_catalog.btrim(coalesce(asked.requested_location ->> 'landmark', '')), '') IS NOT NULL THEN
    place := place || pg_catalog.jsonb_build_object('landmark', asked.requested_location ->> 'landmark');
  END IF;
  corrected := ord.recipient || pg_catalog.jsonb_build_object('location', place);
  UPDATE public.location_change_request
     SET decision = p_decision, decided_at = pg_catalog.transaction_timestamp(), decided_by_type = p_actor_type, decided_by = p_actor, decision_note = p_note
   WHERE id = p_request;
  IF corrected IS DISTINCT FROM ord.recipient THEN
    INSERT INTO public.order_amendment (id, order_id, responsible_hub_id, amended_by, order_version, note, before, after, kind)
    VALUES (pg_catalog.uuidv7(), p_order, ord.responsible_hub_id, p_actor, ord.version, 'The place the recipient asked for on a call',
            pg_catalog.jsonb_build_object('recipient', ord.recipient), pg_catalog.jsonb_build_object('recipient', corrected), 'RECIPIENT_CORRECTION');
    UPDATE public."order" SET recipient = corrected WHERE id = p_order;
    PERFORM melarc.reconcile_recipient_confirmation(p_order, 'RECIPIENT_CORRECTION');
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  UPDATE public.location_change_request
     SET resolved_version_id = (SELECT v.id FROM public.recipient_contact_version AS v WHERE v.order_id = p_order ORDER BY v.generation DESC LIMIT 1)
   WHERE id = p_request;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN true;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.apply_location_change(uuid, uuid, text, text, uuid, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.apply_location_change(uuid, uuid, text, text, uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.apply_location_change(uuid, uuid, text, text, uuid, text) TO melarc_owner;
--> statement-breakpoint
-- AN OFFICER'S DECISION of a pending request (the call's key, the order's hub): ACCEPT applies it by the recipient's correction where that can (else the next authorised action is told: the terms change),
-- DECLINE keeps the original place (a note says why) and sends the parcel back to be called.
CREATE FUNCTION melarc.decide_location_change(p_order uuid, p_request uuid, p_decision text, p_note text, p_zone uuid) RETURNS TABLE (out_state text, out_blocker text, out_hub uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  hub uuid;
  blocker text;
  asked_decision text;
  found_request boolean;
  state_now text;
  actor uuid := melarc.current_principal_id();
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' THEN
    RAISE EXCEPTION 'a change of place is decided by an officer' USING ERRCODE = '42501';
  END IF;
  IF coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.recipient_confirmation.work' THEN
    RAISE EXCEPTION 'a change of place is decided under the key of the call' USING ERRCODE = '42501';
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('ACCEPT', 'DECLINE') THEN
    RAISE EXCEPTION 'a change of place is accepted or declined' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=decision';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.responsible_hub_id INTO hub FROM public."order" AS o WHERE o.id = p_order AND o.lane = 'DOORSTEP';
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF hub IS NULL OR NOT (melarc.hub_scope_mode() = 'ALL' OR hub = ANY (melarc.authorized_hub_ids())) THEN
    RAISE EXCEPTION 'no such order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_order';
  END IF;
  -- The run of the parcel's draft first, then the order, as every change that may touch a stop.
  PERFORM melarc.lock_run_of_order(p_order);
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  PERFORM 1 FROM public."order" AS o WHERE o.id = p_order FOR UPDATE;
  SELECT r.decision INTO asked_decision FROM public.location_change_request AS r WHERE r.id = p_request AND r.order_id = p_order FOR UPDATE;
  found_request := FOUND;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF NOT found_request THEN
    RAISE EXCEPTION 'no such request of this order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_request';
  END IF;
  IF asked_decision IS NOT NULL THEN
    RAISE EXCEPTION 'the request has been decided already' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_decided';
  END IF;
  IF p_decision = 'ACCEPT' THEN
    blocker := melarc.location_change_blocker(p_order, p_request, p_zone);
    IF blocker IS NOT NULL THEN
      RETURN QUERY SELECT NULL::text, blocker, hub;
      RETURN;
    END IF;
    PERFORM melarc.apply_location_change(p_order, p_request, 'ACCEPTED', 'STAFF', actor, nullif(pg_catalog.btrim(coalesce(p_note, '')), ''));
  ELSE
    IF nullif(pg_catalog.btrim(coalesce(p_note, '')), '') IS NULL THEN
      RAISE EXCEPTION 'a refusal of a request says why' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED', HINT = 'rule=note_required';
    END IF;
    PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'confirmation_reset', true);
    UPDATE public.location_change_request
       SET decision = 'DECLINED', decided_at = pg_catalog.transaction_timestamp(), decided_by_type = 'STAFF', decided_by = actor, decision_note = pg_catalog.btrim(p_note)
     WHERE id = p_request;
    UPDATE public.recipient_confirmation SET state = 'AWAITING_ATTEMPT' WHERE order_id = p_order AND state = 'DETAILS_CORRECTION_REQUIRED';
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  SELECT c.state INTO state_now FROM public.recipient_confirmation AS c WHERE c.order_id = p_order;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT state_now, NULL::text, hub;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.decide_location_change(uuid, uuid, text, text, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.decide_location_change(uuid, uuid, text, text, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.decide_location_change(uuid, uuid, text, text, uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE REQUESTS OF A PARCEL AND THEIR HISTORY, to an officer of its hub or the rider that holds its call: what was asked, what was in force, who recorded it, what was agreed and what was decided.
CREATE FUNCTION melarc.list_location_changes(p_order uuid)
RETURNS TABLE (out_id uuid, out_requested_by text, out_recorded_by_type text, out_recorded_at timestamptz, out_original jsonb, out_requested jsonb, out_note text, out_decision text,
               out_decided_at timestamptz, out_decided_by_type text, out_decision_note text, out_attempt uuid, out_agreed_by text, out_route_workable boolean, out_service_date date,
               out_agreement_applied boolean, out_hub uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  kind text := melarc.principal_type();
  hub uuid;
BEGIN
  IF kind IS DISTINCT FROM 'STAFF' AND kind IS DISTINCT FROM 'RIDER' THEN
    RAISE EXCEPTION 'the requests of a parcel are read by an officer or by the rider that holds its call' USING ERRCODE = '42501';
  END IF;
  IF split_part(coalesce(pg_catalog.current_setting('melarc.authorization_key', true), ''), '.', 1) <> 'dispatch' THEN
    RAISE EXCEPTION 'the requests of a parcel are read under a key of the dispatch domain' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.responsible_hub_id INTO hub FROM public."order" AS o WHERE o.id = p_order AND o.lane = 'DOORSTEP';
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF hub IS NULL
     OR (kind = 'STAFF' AND NOT (melarc.hub_scope_mode() = 'ALL' OR hub = ANY (melarc.authorized_hub_ids())))
     OR (kind = 'RIDER' AND NOT melarc.rider_holds_call_for(p_order, melarc.current_rider_id())) THEN
    RAISE EXCEPTION 'no such order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_order';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  RETURN QUERY
    SELECT r.id, r.requested_by, r.recorded_by_actor_type, r.recorded_at, r.original_location, r.requested_location, r.note, r.decision, r.decided_at, r.decided_by_type, r.decision_note,
           a.id, g.agreed_by, g.route_workable, g.service_date, (g.applied_version_id IS NOT NULL), hub
      FROM public.location_change_request AS r
      LEFT JOIN public.recipient_contact_attempt AS a ON a.location_change_request_id = r.id
      LEFT JOIN public.recipient_agreement AS g ON g.attempt_id = a.id
     WHERE r.order_id = p_order
     ORDER BY r.recorded_at DESC, r.id DESC
     LIMIT 50;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.list_location_changes(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.list_location_changes(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.list_location_changes(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE RIDER'S EVENTS A CALL WRITES FOR WHAT IT CHANGED, restated from 0220 with the place applied by rule.
DROP POLICY "audit_event_insert_recipient_reschedule" ON "audit_event";
--> statement-breakpoint
CREATE POLICY "audit_event_insert_recipient_reschedule" ON "audit_event" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'RIDER' THEN actor_type = 'RIDER' AND actor_id = melarc.current_principal_id() AND surface_context = 'RIDER_ANDROID'
      AND coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.recipient_confirmation.work'
      AND event_code IN ('dispatch.commitment.revised', 'dispatch.confirmation.reset', 'dispatch.location_change.applied')
      AND object_type = 'Order' AND outcome = 'SUCCEEDED' AND enhanced = false
      AND note IS NULL AND before_after IS NULL AND device_context IS NULL AND actor_bundle IS NULL AND vendor_organization_id IS NULL AND approval_id IS NULL
      AND correlation_id = current_setting('melarc.correlation_id', true)
      AND melarc.call_made_by_rider("audit_event"."related_ids" ->> 'recipient_contact_attempt_id', "audit_event"."object_id", "audit_event"."responsible_hub_id", false)
    ELSE false
  END
);
--> statement-breakpoint
-- THE RECONCILIATION, restated from 0217: each new version settles what was agreed about it and tells the sender once.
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
  SELECT o.version INTO version_after FROM public."order" AS o WHERE o.id = p_order;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT version_after, reset, returned, cleared;
END
$$;
--> statement-breakpoint
-- THE GUARD OF THE CONFIRMATION, restated from 0211 with the two moves the reconciliation and a decision make.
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
  IF NEW.escalated_at IS DISTINCT FROM OLD.escalated_at THEN
    RAISE EXCEPTION 'a recipient confirmation is not escalated yet: the escalation arrives with the operation that makes it' USING ERRCODE = '23514';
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
-- THE DAY'S FACTS, restated from 0211: an applied agreement confirms as the call that made it.
CREATE OR REPLACE FUNCTION melarc.carry_facts_rows(p_orders uuid[], p_date date, p_attempts integer, p_gap_minutes integer)
RETURNS TABLE (
  order_id uuid,
  paths text[],
  qualifying_attempt_ids uuid[],
  holds text[],
  rider_confirmed boolean,
  ops_confirmed boolean
)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  WITH current_version AS (
    SELECT DISTINCT ON (v.order_id) v.order_id, v.id
      FROM public.recipient_contact_version AS v
     WHERE v.order_id = ANY (p_orders)
     ORDER BY v.order_id, v.generation DESC
  ),
  call AS (
    SELECT a.id, a.order_id, a.performed_at, a.performed_by_actor_type AS actor, a.pre_dispatch_outcome AS outcome,
           a.reason_snapshot ->> 'reason_code' AS reason,
           (a.performed_at AT TIME ZONE 'Africa/Accra')::date = p_date AS on_day
      FROM public.recipient_contact_attempt AS a
      JOIN current_version AS c ON c.order_id = a.order_id AND c.id = a.contact_version_id
     WHERE a.order_id = ANY (p_orders) AND a.checkpoint = 'PRE_DISPATCH' AND NOT a.superseded
    -- An agreement applied to the version in force counts as a confirmation by the one who made the call, on the day the call was made (Batch 5: no second call).
    UNION ALL
    SELECT a.id, a.order_id, a.performed_at, a.performed_by_actor_type, 'confirmed', NULL, (a.performed_at AT TIME ZONE 'Africa/Accra')::date = p_date
      FROM public.recipient_agreement AS g
      JOIN current_version AS c ON c.order_id = g.order_id AND c.id = g.applied_version_id
      JOIN public.recipient_contact_attempt AS a ON a.id = g.attempt_id
     WHERE g.order_id = ANY (p_orders) AND g.applied_version_id <> g.base_version_id AND NOT a.superseded
  ),
  misses AS (
    SELECT call.* FROM call
     WHERE call.on_day AND call.outcome = 'unreachable' AND call.reason IN ('NO_ANSWER', 'NOT_REACHABLE', 'WENT_TO_VOICEMAIL')
  ),
  seen AS (
    SELECT call.order_id,
           pg_catalog.max(call.performed_at) FILTER (WHERE call.outcome = 'confirmed') AS confirmed_at,
           pg_catalog.bool_or(call.outcome <> 'unreachable') AS reached,
           pg_catalog.bool_or(call.actor = 'RIDER' AND call.outcome = 'confirmed' AND call.on_day) AS rider_confirmed,
           pg_catalog.bool_or(call.actor = 'OPS' AND call.outcome = 'confirmed') AS ops_confirmed,
           pg_catalog.min(call.performed_at) FILTER (WHERE call.actor = 'OPS' AND call.outcome = 'confirmed') AS first_ops_at,
           pg_catalog.array_agg(call.id ORDER BY call.performed_at, call.id) FILTER (WHERE call.actor = 'RIDER' AND call.on_day AND call.reason = 'THIRD_PARTY_ANSWERED') AS third_party
      FROM call
     GROUP BY call.order_id
  ),
  missed AS (
    SELECT m.order_id,
           pg_catalog.array_agg(m.id ORDER BY m.performed_at, m.id) AS ids,
           pg_catalog.max(m.performed_at) - pg_catalog.min(m.performed_at) AS spread,
           pg_catalog.array_agg(m.id ORDER BY m.performed_at, m.id) FILTER (WHERE m.actor = 'RIDER') AS rider_ids
      FROM misses AS m
     GROUP BY m.order_id
  ),
  after_ops AS (
    SELECT s.order_id,
           pg_catalog.array_agg(m.id ORDER BY m.performed_at, m.id) AS rider_ids,
           pg_catalog.max(m.performed_at) AS last_at
      FROM seen AS s
      JOIN misses AS m ON m.order_id = s.order_id AND m.actor = 'RIDER' AND m.performed_at > s.first_ops_at
     GROUP BY s.order_id
  ),
  ops_before AS (
    SELECT a.order_id, pg_catalog.array_agg(c.id ORDER BY c.performed_at, c.id) AS ids
      FROM after_ops AS a
      JOIN call AS c ON c.order_id = a.order_id AND c.actor = 'OPS' AND c.outcome = 'confirmed' AND c.performed_at < a.last_at
     GROUP BY a.order_id
  ),
  held AS (
    SELECT call.order_id, pg_catalog.array_agg(DISTINCT coalesce(call.reason, pg_catalog.upper(call.outcome))) AS holds
      FROM call
      LEFT JOIN seen ON seen.order_id = call.order_id
     WHERE (seen.confirmed_at IS NULL OR call.performed_at > seen.confirmed_at)
       AND (call.outcome IN ('reschedule', 'address_correction')
            OR call.reason IN ('NUMBER_INCORRECT', 'RECIPIENT_DECLINED')
            OR (call.reason = 'PHONE_SWITCHED_OFF' AND call.on_day))
     GROUP BY call.order_id
  ),
  judged AS (
    SELECT o.id AS order_id,
           coalesce(seen.rider_confirmed, false) AS rider_confirmed,
           coalesce(seen.ops_confirmed, false) AS ops_confirmed,
           ARRAY(SELECT DISTINCT h.h FROM pg_catalog.unnest(coalesce(held.holds, ARRAY[]::text[]) || coalesce(disputes.reasons, ARRAY[]::text[])) AS h(h) ORDER BY h.h) AS holds,
           coalesce(seen.reached, false) = false
             AND p_attempts IS NOT NULL AND p_gap_minutes IS NOT NULL
             AND pg_catalog.cardinality(coalesce(missed.ids, ARRAY[]::uuid[])) >= p_attempts
             AND missed.spread >= pg_catalog.make_interval(mins => p_gap_minutes)
             AND pg_catalog.cardinality(coalesce(missed.rider_ids, ARRAY[]::uuid[])) >= 1 AS nobody_reached,
           pg_catalog.cardinality(coalesce(after_ops.rider_ids, ARRAY[]::uuid[])) >= 1 AS reached_by_ops,
           pg_catalog.cardinality(coalesce(seen.third_party, ARRAY[]::uuid[])) >= 1 AS answered_by_another,
           missed.ids AS missed_ids, after_ops.rider_ids AS after_rider_ids, ops_before.ids AS ops_ids, seen.third_party
      FROM pg_catalog.unnest(p_orders) AS o(id)
      LEFT JOIN seen ON seen.order_id = o.id
      LEFT JOIN missed ON missed.order_id = o.id
      LEFT JOIN after_ops ON after_ops.order_id = o.id
      LEFT JOIN ops_before ON ops_before.order_id = o.id
      LEFT JOIN held ON held.order_id = o.id
      LEFT JOIN melarc.open_disputes(p_orders) AS disputes ON disputes.order_id = o.id
  )
  SELECT j.order_id,
         CASE WHEN j.rider_confirmed OR pg_catalog.cardinality(j.holds) > 0 THEN ARRAY[]::text[]
              ELSE pg_catalog.array_remove(ARRAY[CASE WHEN j.nobody_reached THEN 'NOBODY_REACHED' END,
                                                 CASE WHEN j.reached_by_ops THEN 'REACHED_BY_OPS' END,
                                                 CASE WHEN j.answered_by_another THEN 'THIRD_PARTY_ANSWERED' END], NULL) END,
         CASE WHEN j.rider_confirmed OR pg_catalog.cardinality(j.holds) > 0 THEN ARRAY[]::uuid[]
              ELSE ARRAY(SELECT DISTINCT x.id FROM pg_catalog.unnest(
                     coalesce(CASE WHEN j.nobody_reached THEN j.missed_ids END, ARRAY[]::uuid[])
                     || coalesce(CASE WHEN j.reached_by_ops THEN j.after_rider_ids || j.ops_ids END, ARRAY[]::uuid[])
                     || coalesce(CASE WHEN j.answered_by_another THEN j.third_party END, ARRAY[]::uuid[])) AS x(id) ORDER BY x.id) END,
         j.holds,
         j.rider_confirmed,
         j.ops_confirmed
    FROM judged AS j
$$;
--> statement-breakpoint
-- THE LOAD'S FACTS, restated from 0211: the rider's confirmation of the day includes the agreement it made.
CREATE OR REPLACE FUNCTION melarc.load_parcel_facts(p_run uuid, p_date date)
RETURNS TABLE (
  stop_id uuid, order_id uuid, place integer, lane text, commercial_state text, fulfilment_state text, committed_date date,
  confirmation_state text, contact_version_id uuid, recipient_minor bigint, payer_allocation jsonb, vendor_held boolean, parcel_held boolean,
  payer_pending boolean, terms_pending boolean, intake_open boolean, rider_confirmed boolean, ops_confirmed boolean, paths text[],
  qualifying_ids uuid[], holds text[], rider_confirm_ids uuid[], held_through date
)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  orders uuid[];
  attempts integer;
  gap integer;
BEGIN
  SELECT pg_catalog.array_agg(s.order_id) INTO orders FROM public.delivery_stop AS s
   WHERE s.delivery_run_id = p_run AND s.state = 'PENDING' AND s.released_at IS NULL;
  IF orders IS NULL THEN
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  attempts := melarc.company_count('delivery_carry_attempts_required');
  gap := melarc.company_count('delivery_carry_attempt_gap_minutes');
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  RETURN QUERY
    SELECT s.id, s.order_id, s.sequence, f.lane, f.commercial_state, f.fulfilment_state, f.committed_date, f.confirmation_state, version.id,
           coalesce((o.payer_allocation ->> 'recipient_minor')::bigint, 0), coalesce(o.payer_allocation, '{}'::jsonb), f.vendor_held, f.parcel_held,
           EXISTS (SELECT 1 FROM public.payer_correction AS p WHERE p.order_id = s.order_id AND p.state = 'REQUESTED'),
           EXISTS (SELECT 1 FROM public.order_terms_change AS t WHERE t.order_id = s.order_id AND t.state = 'REQUESTED'),
           EXISTS (SELECT 1 FROM public.pickup_intake AS i WHERE i.id = o.pickup_intake_id AND i.state <> 'CLOSED'),
           coalesce(carry.rider_confirmed, false), coalesce(carry.ops_confirmed, false), coalesce(carry.paths, ARRAY[]::text[]),
           coalesce(carry.qualifying_attempt_ids, ARRAY[]::uuid[]), coalesce(carry.holds, ARRAY[]::text[]),
           ARRAY(SELECT a.id FROM public.recipient_contact_attempt AS a
                  WHERE a.order_id = s.order_id AND NOT a.superseded AND a.checkpoint = 'PRE_DISPATCH' AND a.performed_by_actor_type = 'RIDER'
                    AND (a.performed_at AT TIME ZONE 'Africa/Accra')::date = p_date
                    AND ((a.contact_version_id = version.id AND a.pre_dispatch_outcome = 'confirmed')
                         OR EXISTS (SELECT 1 FROM public.recipient_agreement AS g WHERE g.attempt_id = a.id AND g.applied_version_id = version.id AND g.applied_version_id <> g.base_version_id))
                  ORDER BY a.performed_at, a.id),
           f.held_through
      FROM public.delivery_stop AS s
      JOIN public."order" AS o ON o.id = s.order_id
      LEFT JOIN melarc.delivery_order_rows(orders) AS f ON f.order_id = s.order_id
      LEFT JOIN melarc.carry_facts_rows(orders, p_date, attempts, gap) AS carry ON carry.order_id = s.order_id
      LEFT JOIN LATERAL (SELECT v.id FROM public.recipient_contact_version AS v WHERE v.order_id = s.order_id ORDER BY v.generation DESC LIMIT 1) AS version ON true
     WHERE s.delivery_run_id = p_run AND s.state = 'PENDING' AND s.released_at IS NULL
     ORDER BY s.sequence, s.id;
END
$$;
--> statement-breakpoint
-- THE RECORD OF AN AMENDMENT, restated from 0124 with the correction a call agreed.
CREATE OR REPLACE FUNCTION melarc.order_amendment_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  ord public."order"%ROWTYPE;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'the record of an amendment is kept as it was and never removed' USING ERRCODE = '23514';
  END IF;
  -- The correction of a confirmed order's recipient that a call agreed (Batch 5): written by the platform's own function as the system, beside the request it decided in this transaction.
  IF melarc.principal_type() IS NOT DISTINCT FROM 'SYSTEM' AND melarc.task_capability() IS NOT DISTINCT FROM 'recipient_call' AND current_user = 'melarc_owner'
     AND NEW.kind = 'RECIPIENT_CORRECTION'
     AND EXISTS (SELECT 1 FROM public.location_change_request AS r WHERE r.order_id = NEW.order_id AND r.decided_at = pg_catalog.transaction_timestamp()) THEN
    SELECT * INTO ord FROM public."order" AS o WHERE o.id = NEW.order_id;
    IF NOT FOUND OR ord.locked_at IS NULL OR NEW.order_version IS DISTINCT FROM ord.version
       OR NEW.before IS DISTINCT FROM pg_catalog.jsonb_build_object('recipient', ord.recipient) OR (NEW.after - 'recipient') <> '{}'::jsonb OR NOT (NEW.after ? 'recipient')
       OR ((NEW.after -> 'recipient') - 'location') IS DISTINCT FROM (ord.recipient - 'location') THEN
      RAISE EXCEPTION 'the correction a call agreed is of a confirmed order, on its version, says what the recipient was and moves the place alone' USING ERRCODE = '23514';
    END IF;
    NEW.responsible_hub_id := ord.responsible_hub_id;
    NEW.amended_at := pg_catalog.transaction_timestamp();
    RETURN NEW;
  END IF;
  IF coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'hub.intake.itemize' THEN
    RAISE EXCEPTION 'an order is amended by the officer who holds the key to itemize' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO ord FROM public."order" AS o WHERE o.id = NEW.order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'an amendment is of an order of the officer''s hubs' USING ERRCODE = '23514';
  END IF;
  IF ord.locked_at IS NOT NULL AND NEW.kind IS DISTINCT FROM 'RECIPIENT_CORRECTION' THEN
    RAISE EXCEPTION 'an order whose price is frozen is confirmed: it is not amended' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_confirmed';
  END IF;
  IF ord.locked_at IS NULL AND NEW.kind IS NOT DISTINCT FROM 'RECIPIENT_CORRECTION' THEN
    RAISE EXCEPTION 'the recipient of an order that is not confirmed is amended with the order' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_not_confirmed';
  END IF;
  IF NEW.kind IS NOT DISTINCT FROM 'RECIPIENT_CORRECTION'
     AND ((NEW.before - 'recipient') <> '{}'::jsonb OR (NEW.after - 'recipient') <> '{}'::jsonb OR NOT (NEW.before ? 'recipient') OR NOT (NEW.after ? 'recipient')) THEN
    RAISE EXCEPTION 'the record of a correction of the recipient says what the recipient was and what it became, and nothing else' USING ERRCODE = '23514';
  END IF;
  -- THE RECORD TELLS THE TRUTH (Run G1, Part 1, item 6): what the recipient was is the recipient the order has now, and what it became leaves the place the order holds where it was. A record that says otherwise is no
  -- history of the order, whether or not the order is then changed beside it.
  IF NEW.kind IS NOT DISTINCT FROM 'RECIPIENT_CORRECTION' THEN
    IF NEW.before IS DISTINCT FROM pg_catalog.jsonb_build_object('recipient', ord.recipient) THEN
      RAISE EXCEPTION 'the record of a correction says what the recipient was: the recipient the order has' USING ERRCODE = '23514';
    END IF;
    IF ((NEW.after -> 'recipient') #- '{name}' #- '{phone}' #- '{phone_as_entered}' #- '{location,address}' #- '{location,landmark}') IS DISTINCT FROM (ord.recipient #- '{name}' #- '{phone}' #- '{phone_as_entered}' #- '{location,address}' #- '{location,landmark}') THEN
      RAISE EXCEPTION 'a correction of the recipient changes the name, the phone and the text of the address and not the place the order holds' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.order_version IS DISTINCT FROM ord.version THEN
    RAISE EXCEPTION 'the order has changed since it was read' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=stale';
  END IF;
  IF pg_catalog.jsonb_typeof(NEW.before) IS DISTINCT FROM 'object' OR pg_catalog.jsonb_typeof(NEW.after) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'an amendment says what was and what became' USING ERRCODE = '23514';
  END IF;
  NEW.responsible_hub_id := ord.responsible_hub_id;
  NEW.amended_by := melarc.current_principal_id();
  NEW.amended_at := pg_catalog.transaction_timestamp();
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- THE PROMISES OF AN ORDER, restated from 0219 with the Vendor's read of its own.
CREATE OR REPLACE FUNCTION melarc.list_delivery_commitments(p_order uuid)
RETURNS TABLE (out_id uuid, out_sequence integer, out_default_date date, out_requested_date date, out_committed_date date, out_reason text, out_party text, out_approved_by uuid,
               out_created_at timestamptz, out_superseded_at timestamptz, out_hub uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  kind text := melarc.principal_type();
  hub uuid;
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
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF hub IS NULL
     OR (kind = 'STAFF' AND NOT (melarc.hub_scope_mode() = 'ALL' OR hub = ANY (melarc.authorized_hub_ids())))
     OR (kind = 'RIDER' AND NOT melarc.rider_holds_call_for(p_order, melarc.current_rider_id())) THEN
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
-- THE CALL, restated from 0220 with what was agreed and the place applied by rule; the arguments and the answer are new, so the function is dropped and made again with its owner and its grant.
DROP FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid, date, time, time, boolean, uuid);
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
  p_zone uuid DEFAULT NULL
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
  IF NOT stale AND held.state NOT IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER', 'CONFIRMED') THEN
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
ALTER FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid, date, time, time, boolean, uuid, jsonb, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid, date, time, time, boolean, uuid, jsonb, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid, date, time, time, boolean, uuid, jsonb, uuid) TO melarc_api_runtime;
--> statement-breakpoint
ALTER FUNCTION melarc.reconcile_recipient_confirmation(uuid, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.reconcile_recipient_confirmation(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.reconcile_recipient_confirmation(uuid, text) TO melarc_owner;
--> statement-breakpoint
ALTER FUNCTION melarc.list_delivery_commitments(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.list_delivery_commitments(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.list_delivery_commitments(uuid) TO melarc_api_runtime;
