CREATE TABLE "order_contact" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"phone_e164" text NOT NULL,
	"phone_as_entered" text NOT NULL,
	"name" text,
	"source" text NOT NULL,
	"recorded_by_type" text NOT NULL,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"state" text DEFAULT 'ACTIVE' NOT NULL,
	"ended_at" timestamp with time zone,
	"ended_by" uuid,
	CONSTRAINT "order_contact_id_order_key" UNIQUE("id","order_id","responsible_hub_id"),
	CONSTRAINT "order_contact_purpose_closed" CHECK ("order_contact"."purpose" IN ('ALTERNATIVE_LINE', 'DIRECTIONS_HELPER', 'DESIGNATED_RECEIVER')),
	CONSTRAINT "order_contact_source_closed" CHECK ("order_contact"."source" IN ('RECIPIENT', 'VENDOR', 'INDIVIDUAL_SENDER', 'OPS')),
	CONSTRAINT "order_contact_state_closed" CHECK ("order_contact"."state" IN ('ACTIVE', 'ENDED')),
	CONSTRAINT "order_contact_recorder_closed" CHECK ("order_contact"."recorded_by_type" IN ('STAFF', 'RIDER')),
	CONSTRAINT "order_contact_end_facts" CHECK (("order_contact"."state" = 'ENDED') = ("order_contact"."ended_at" IS NOT NULL) AND ("order_contact"."ended_at" IS NULL) = ("order_contact"."ended_by" IS NULL)),
	CONSTRAINT "order_contact_number_not_blank" CHECK (length(btrim("order_contact"."phone_e164")) > 0)
);
--> statement-breakpoint
CREATE TABLE "order_contact_confirmation" (
	"contact_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"delivery_date" date NOT NULL,
	"confirmed_by_type" text NOT NULL,
	"confirmed_by" uuid NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "order_contact_confirmation_pkey" PRIMARY KEY("contact_id","delivery_date"),
	CONSTRAINT "order_contact_confirmation_by_closed" CHECK ("order_contact_confirmation"."confirmed_by_type" IN ('STAFF', 'RIDER'))
);
--> statement-breakpoint
ALTER TABLE "order_contact" ADD CONSTRAINT "order_contact_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_contact_confirmation" ADD CONSTRAINT "order_contact_confirmation_contact_fkey" FOREIGN KEY ("contact_id","order_id","responsible_hub_id") REFERENCES "public"."order_contact"("id","order_id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "order_contact_one_active" ON "order_contact" USING btree ("order_id","purpose","phone_e164") WHERE "order_contact"."state" = 'ACTIVE';--> statement-breakpoint
CREATE INDEX "order_contact_order_idx" ON "order_contact" USING btree ("order_id","recorded_at");
--> statement-breakpoint
-- SLICE-002, task B7 (the owner's Batch 5 instruction of 16 December 2026; D-02-47, R1 section 1.5, R2 section 2.4, R5 section 5.2; X68, X76): the contacts kept with one parcel. Forward of 0217;
-- nothing earlier is edited. The tables above are generated; the rest is written by hand so that no table exists for a moment without its owner, row-level security, policies, grants and guards.
--
--   * A contact is **another way to reach someone about this parcel**: an alternative line, a directions helper, or a receiver the recipient names. It is never the number the delivery code goes to
--     (the recorded recipient number alone is) and adding one redirects nothing. A number is screened as every number is, kept in its canonical form with the form it was given in, and appears in
--     no event, log, label or queue.
--   * Written once, ended once by an officer, never changed or removed; reconfirmed for each delivery day, and only a contact reconfirmed for the day is offered to the rider that day.
--   * The recipient alone designates a receiver: a designated receiver comes from the recipient (an officer or the rider records what the recipient said). A Vendor's or a sender's own extra line is
--     an alternative line or a directions helper, never a receiver.
--> statement-breakpoint
ALTER TABLE "order_contact" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "order_contact" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "order_contact" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "order_contact_confirmation" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "order_contact_confirmation" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "order_contact_confirmation" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON "order_contact" TO melarc_api_runtime;
--> statement-breakpoint
GRANT SELECT ON "order_contact_confirmation" TO melarc_api_runtime;
--> statement-breakpoint
-- Read by the staff of the parcel's hub under a key of the dispatch domain, and by the rider that holds the parcel's call; written by the database's functions alone.
CREATE POLICY "order_contact_read" ON "order_contact" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch')
      AND (melarc.hub_scope_mode() = 'ALL' OR "order_contact"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'RIDER' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND melarc.rider_holds_call("order_contact"."order_id")
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "order_contact_write" ON "order_contact" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "order_contact_end" ON "order_contact" FOR UPDATE USING (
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
CREATE POLICY "order_contact_confirmation_read" ON "order_contact_confirmation" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch')
      AND (melarc.hub_scope_mode() = 'ALL' OR "order_contact_confirmation"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'RIDER' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND melarc.rider_holds_call("order_contact_confirmation"."order_id")
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "order_contact_confirmation_write" ON "order_contact_confirmation" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- A contact is kept as it was written: only its end is written, once; a reconfirmation is never changed or removed.
CREATE FUNCTION melarc.order_contact_kept() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a contact is never removed' USING ERRCODE = '23514';
  END IF;
  IF TG_TABLE_NAME = 'order_contact_confirmation' THEN
    RAISE EXCEPTION 'a reconfirmation is never changed' USING ERRCODE = '23514';
  END IF;
  IF OLD.state <> 'ACTIVE' OR NEW.state <> 'ENDED'
     OR (pg_catalog.to_jsonb(NEW) - 'state' - 'ended_at' - 'ended_by') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'state' - 'ended_at' - 'ended_by') THEN
    RAISE EXCEPTION 'a contact is kept as it was written: only its end is written, once' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.order_contact_kept() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.order_contact_kept() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "order_contact_kept" BEFORE UPDATE OR DELETE ON "order_contact" FOR EACH ROW EXECUTE FUNCTION melarc.order_contact_kept();
--> statement-breakpoint
CREATE TRIGGER "order_contact_confirmation_kept" BEFORE UPDATE OR DELETE ON "order_contact_confirmation" FOR EACH ROW EXECUTE FUNCTION melarc.order_contact_kept();
--> statement-breakpoint
-- The two events a contact leaves: written by the functions below in the caller's name, naming the parcel and the contact and nothing of the number.
CREATE POLICY "audit_event_insert_order_contact" ON "audit_event" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
      AND event_code IN ('dispatch.contact.added', 'dispatch.contact.ended') AND object_type = 'Order' AND outcome = 'SUCCEEDED' AND enhanced = false
      AND note IS NULL AND reason_code IS NULL AND before_after IS NULL AND device_context IS NULL AND actor_bundle IS NULL AND vendor_organization_id IS NULL AND approval_id IS NULL
      AND EXISTS (SELECT 1 FROM "order_contact" AS c
                   WHERE c.id::text = "audit_event"."related_ids" ->> 'order_contact_id' AND c.order_id = "audit_event"."object_id" AND c.responsible_hub_id = "audit_event"."responsible_hub_id")
    ELSE false
  END
);
--> statement-breakpoint
-- THE CALLER OF A CONTACT'S ACT: an officer of the parcel's hub under the call's key, or the rider that holds the parcel's call. Answers the order's hub and the caller's kind; refuses anyone else
-- with the one answer of a parcel that is not there for them.
CREATE FUNCTION melarc.order_contact_caller(p_order uuid, p_rider_allowed boolean) RETURNS TABLE (hub_id uuid, caller text, caller_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  kind text := melarc.principal_type();
  hub uuid;
BEGIN
  IF kind IS DISTINCT FROM 'STAFF' AND NOT (kind IS NOT DISTINCT FROM 'RIDER' AND p_rider_allowed) THEN
    RAISE EXCEPTION 'a contact is the business of an officer or of the rider that holds the call' USING ERRCODE = '42501';
  END IF;
  IF coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.recipient_confirmation.work' THEN
    RAISE EXCEPTION 'a contact is recorded under the key of the call' USING ERRCODE = '42501';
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
  RETURN QUERY SELECT hub, kind, melarc.current_principal_id();
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.order_contact_caller(uuid, boolean) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.order_contact_caller(uuid, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.order_contact_caller(uuid, boolean) TO melarc_owner;
--> statement-breakpoint
-- ADDING A CONTACT (or reconfirming one for a delivery day): a number kept with the parcel, for a purpose, with who it came from. The same number for the same purpose while it is active is the
-- same contact, which this reconfirms for the day. Never the recipient's own number; a receiver comes from the recipient alone; the rider records only what the recipient told it.
CREATE FUNCTION melarc.add_order_contact(p_id uuid, p_order uuid, p_purpose text, p_phone_e164 text, p_phone_as_entered text, p_name text, p_source text, p_delivery_date date)
RETURNS TABLE (out_contact uuid, out_created boolean, out_reconfirmed boolean, out_hub uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  who record;
  ord record;
  contact public.order_contact%ROWTYPE;
  day date;
  fresh boolean := false;
  inserted integer := 0;
  official text;
BEGIN
  SELECT c.* INTO who FROM melarc.order_contact_caller(p_order, true) AS c;
  IF p_purpose IS NULL OR p_purpose NOT IN ('ALTERNATIVE_LINE', 'DIRECTIONS_HELPER', 'DESIGNATED_RECEIVER') OR p_source IS NULL OR p_source NOT IN ('RECIPIENT', 'VENDOR', 'INDIVIDUAL_SENDER', 'OPS') THEN
    RAISE EXCEPTION 'a contact is for a purpose of the list and comes from a source of the list' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=purpose_or_source';
  END IF;
  IF p_phone_e164 IS NULL OR p_phone_e164 !~ '^\+[1-9][0-9]{6,14}$' OR nullif(pg_catalog.btrim(coalesce(p_phone_as_entered, '')), '') IS NULL THEN
    RAISE EXCEPTION 'a contact has a number that a telephone can be reached on' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=number';
  END IF;
  IF p_purpose = 'DESIGNATED_RECEIVER' AND p_source <> 'RECIPIENT' THEN
    RAISE EXCEPTION 'a receiver is named by the recipient and by nobody else' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=receiver_named_by_recipient';
  END IF;
  IF who.caller = 'RIDER' AND p_source <> 'RECIPIENT' THEN
    RAISE EXCEPTION 'a rider records what the recipient told it' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=rider_records_the_recipient';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.id, o.fulfilment_state, o.recipient ->> 'phone' AS phone INTO ord FROM public."order" AS o WHERE o.id = p_order FOR NO KEY UPDATE;
  IF ord.fulfilment_state IS NULL OR ord.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH', 'ASSIGNED', 'OUT_FOR_DELIVERY') THEN
    RAISE EXCEPTION 'a contact is kept for a parcel that is still to be delivered' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_not_open';
  END IF;
  SELECT v.official_phone INTO official FROM public.recipient_contact_version AS v WHERE v.order_id = p_order ORDER BY v.generation DESC LIMIT 1;
  IF pg_catalog.regexp_replace(coalesce(official, ord.phone, ''), '[^0-9]', '', 'g') = pg_catalog.regexp_replace(p_phone_e164, '[^0-9]', '', 'g') THEN
    RAISE EXCEPTION 'the recipient''s own number is the official one and is no contact' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=same_as_recipient';
  END IF;
  day := coalesce(p_delivery_date, melarc.accra_today());
  IF day < melarc.accra_today() THEN
    RAISE EXCEPTION 'a contact is reconfirmed for a delivery day that has not passed' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=delivery_date';
  END IF;
  SELECT c.* INTO contact FROM public.order_contact AS c
   WHERE c.order_id = p_order AND c.purpose = p_purpose AND c.phone_e164 = p_phone_e164 AND c.state = 'ACTIVE';
  IF NOT FOUND THEN
    INSERT INTO public.order_contact (id, order_id, responsible_hub_id, purpose, phone_e164, phone_as_entered, name, source, recorded_by_type, recorded_by)
    VALUES (p_id, p_order, who.hub_id, p_purpose, p_phone_e164, pg_catalog.btrim(p_phone_as_entered), nullif(pg_catalog.btrim(coalesce(p_name, '')), ''), p_source, who.caller, who.caller_id);
    contact.id := p_id;
    fresh := true;
  END IF;
  INSERT INTO public.order_contact_confirmation (contact_id, order_id, responsible_hub_id, delivery_date, confirmed_by_type, confirmed_by)
  VALUES (contact.id, p_order, who.hub_id, day, who.caller, who.caller_id)
  ON CONFLICT (contact_id, delivery_date) DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  IF fresh OR inserted > 0 THEN
    INSERT INTO public.audit_event (id, event_code, occurred_at, actor_type, actor_id, surface_context, responsible_hub_id, object_type, object_id, correlation_id,
                                    related_ids, detail, outcome, enhanced, serialisation_version)
    VALUES (pg_catalog.uuidv7(), 'dispatch.contact.added', pg_catalog.clock_timestamp(), who.caller, who.caller_id,
            CASE who.caller WHEN 'STAFF' THEN 'OPS_PORTAL' ELSE 'RIDER_ANDROID' END, who.hub_id, 'Order', p_order,
            coalesce(nullif(pg_catalog.current_setting('melarc.correlation_id', true), ''), 'order-contact'),
            pg_catalog.jsonb_build_object('order_contact_id', contact.id::text),
            pg_catalog.jsonb_build_object('purpose', p_purpose, 'source', p_source, 'reconfirmed_only', NOT fresh, 'delivery_date', day::text), 'SUCCEEDED', false, 1);
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT contact.id, fresh, (NOT fresh) AND inserted > 0, who.hub_id;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.add_order_contact(uuid, uuid, text, text, text, text, text, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.add_order_contact(uuid, uuid, text, text, text, text, text, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.add_order_contact(uuid, uuid, text, text, text, text, text, date) TO melarc_api_runtime;
--> statement-breakpoint
-- ENDING A CONTACT (an officer's, once): the contact stays as it was written, ended with the moment and the officer, and is offered to no rider afterwards.
CREATE FUNCTION melarc.end_order_contact(p_order uuid, p_contact uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  who record;
  held public.order_contact%ROWTYPE;
BEGIN
  SELECT c.* INTO who FROM melarc.order_contact_caller(p_order, false) AS c;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT c.* INTO held FROM public.order_contact AS c WHERE c.id = p_contact AND c.order_id = p_order FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such contact of this order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_contact';
  END IF;
  IF held.state <> 'ACTIVE' THEN
    RAISE EXCEPTION 'the contact has been ended' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_ended';
  END IF;
  UPDATE public.order_contact SET state = 'ENDED', ended_at = pg_catalog.clock_timestamp(), ended_by = who.caller_id WHERE id = p_contact;
  INSERT INTO public.audit_event (id, event_code, occurred_at, actor_type, actor_id, surface_context, responsible_hub_id, object_type, object_id, correlation_id,
                                  related_ids, detail, outcome, enhanced, serialisation_version)
  VALUES (pg_catalog.uuidv7(), 'dispatch.contact.ended', pg_catalog.clock_timestamp(), 'STAFF', who.caller_id, 'OPS_PORTAL', who.hub_id, 'Order', p_order,
          coalesce(nullif(pg_catalog.current_setting('melarc.correlation_id', true), ''), 'order-contact'),
          pg_catalog.jsonb_build_object('order_contact_id', p_contact::text), pg_catalog.jsonb_build_object('purpose', held.purpose), 'SUCCEEDED', false, 1);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN p_contact;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.end_order_contact(uuid, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.end_order_contact(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.end_order_contact(uuid, uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE CONTACTS OF A PARCEL AS THE CALLER MAY READ THEM: an officer reads every contact of the parcel, ended ones too, each with whether it is reconfirmed for the day; the rider that holds the
-- call reads only the active contacts reconfirmed for the day, which is what it may call. The number is the caller's to dial and is told to no one else.
CREATE FUNCTION melarc.list_order_contacts(p_order uuid, p_date date)
RETURNS TABLE (out_day date, out_id uuid, out_purpose text, out_name text, out_phone text, out_source text, out_recorded_by_type text, out_recorded_at timestamptz, out_state text, out_ended_at timestamptz, out_reconfirmed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  kind text := melarc.principal_type();
  who record;
  day date;
BEGIN
  IF kind IS DISTINCT FROM 'STAFF' AND kind IS DISTINCT FROM 'RIDER' THEN
    RAISE EXCEPTION 'the contacts of a parcel are read by an officer or by the rider that holds its call' USING ERRCODE = '42501';
  END IF;
  IF split_part(coalesce(pg_catalog.current_setting('melarc.authorization_key', true), ''), '.', 1) <> 'dispatch' THEN
    RAISE EXCEPTION 'the contacts of a parcel are read under a key of the dispatch domain' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.responsible_hub_id AS hub INTO who FROM public."order" AS o WHERE o.id = p_order AND o.lane = 'DOORSTEP';
  day := coalesce(p_date, melarc.accra_today());
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF who.hub IS NULL
     OR (kind = 'STAFF' AND NOT (melarc.hub_scope_mode() = 'ALL' OR who.hub = ANY (melarc.authorized_hub_ids())))
     OR (kind = 'RIDER' AND NOT melarc.rider_holds_call_for(p_order, melarc.current_rider_id())) THEN
    RAISE EXCEPTION 'no such order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_order';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  -- The day the answer is about comes with it (a parcel with no contact still gets one row, with no contact in it), so the caller asks the clock nowhere else.
  RETURN QUERY
    SELECT day, c.id, c.purpose, c.name, c.phone_e164, c.source, c.recorded_by_type, c.recorded_at, c.state, c.ended_at,
           coalesce(EXISTS (SELECT 1 FROM public.order_contact_confirmation AS k WHERE k.contact_id = c.id AND k.delivery_date = day), false)
      FROM (SELECT 1) AS d
      LEFT JOIN public.order_contact AS c
        ON c.order_id = p_order
       AND (kind = 'STAFF' OR (c.state = 'ACTIVE' AND EXISTS (SELECT 1 FROM public.order_contact_confirmation AS k WHERE k.contact_id = c.id AND k.delivery_date = day)))
     ORDER BY c.recorded_at, c.id;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.list_order_contacts(uuid, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.list_order_contacts(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.list_order_contacts(uuid, date) TO melarc_api_runtime;
