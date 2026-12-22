ALTER TABLE "order_terms_change" ADD COLUMN "new_committed_date" date;--> statement-breakpoint
ALTER TABLE "order_terms_change" ADD COLUMN "new_date_reason" text;--> statement-breakpoint
ALTER TABLE "order_terms_change" ADD COLUMN "new_date_party" text;--> statement-breakpoint
ALTER TABLE "order_terms_change" ADD COLUMN "vendor_consent" jsonb;--> statement-breakpoint
ALTER TABLE "order_terms_change" ADD CONSTRAINT "order_terms_change_date_facts" CHECK (("order_terms_change"."new_committed_date" IS NULL) = ("order_terms_change"."new_date_reason" IS NULL) AND ("order_terms_change"."new_committed_date" IS NULL) = ("order_terms_change"."new_date_party" IS NULL) AND ("order_terms_change"."new_committed_date" IS NULL OR "order_terms_change"."kind" = 'REPRICE'));
--> statement-breakpoint
-- SLICE-002, the corrections of Batch 5, forward from 0221. **A contact is confirmed for today only** (a future entry never fabricates a later day's live confirmation) and a stored contact is confirmed by name,
-- without its number typed again. **A change of the day that changes the price** (a corridor's premium day, or back to its batch day) goes through the controlled terms change: the maker names the new day, the
-- checker approves it, both price versions are kept, the sender consents before its own portion grows and the recipient agrees to a new charge of its own before it applies.
--> statement-breakpoint
-- What a rise in a portion needs before a change of the day, or of the place a call asked for, is approved: the sender's consent, and the recipient's agreement to the new amount for that day.
CREATE FUNCTION melarc.change_consent_blocker(p_order uuid, p_day date, p_location jsonb, p_sender_before bigint, p_sender_after bigint, p_recipient_before bigint, p_recipient_after bigint, p_consent jsonb)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  linked boolean;
  agreed boolean;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  linked := p_day IS NOT NULL OR EXISTS (SELECT 1 FROM public.location_change_request AS r WHERE r.order_id = p_order AND r.decision IS NULL
                                          AND pg_catalog.btrim(r.requested_location ->> 'address') = pg_catalog.btrim(coalesce(p_location ->> 'address', '')));
  agreed := EXISTS (SELECT 1 FROM public.recipient_agreement AS g WHERE g.order_id = p_order AND g.recipient_amount_minor = p_recipient_after
                     AND (p_day IS NULL OR g.service_date = p_day));
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF NOT linked THEN
    RETURN NULL;
  END IF;
  IF coalesce(p_sender_after, 0) > coalesce(p_sender_before, 0)
     AND (p_consent IS NULL OR pg_catalog.jsonb_typeof(p_consent) <> 'object' OR coalesce(pg_catalog.btrim(p_consent ->> 'given_by'), '') = ''
          OR coalesce(p_consent ->> 'channel', '') NOT IN ('PORTAL', 'PHONE', 'WHATSAPP', 'SMS')) THEN
    RETURN 'vendor_consent_required';
  END IF;
  IF coalesce(p_recipient_after, 0) > coalesce(p_recipient_before, 0) AND NOT agreed THEN
    RETURN 'recipient_agreement_required';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.change_consent_blocker(uuid, date, jsonb, bigint, bigint, bigint, bigint, jsonb) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.change_consent_blocker(uuid, date, jsonb, bigint, bigint, bigint, bigint, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.change_consent_blocker(uuid, date, jsonb, bigint, bigint, bigint, bigint, jsonb) TO melarc_owner;
--> statement-breakpoint
-- CONFIRMING A STORED CONTACT FOR TODAY (the officer, or the rider that holds the parcel's call): the number is not typed again, and only today is confirmed.
CREATE FUNCTION melarc.confirm_order_contact(p_order uuid, p_contact uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  who record;
  held record;
  day date;
  inserted integer;
BEGIN
  SELECT * INTO who FROM melarc.order_contact_caller(p_order, true);
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT c.id, c.state, c.purpose, c.source INTO held FROM public.order_contact AS c WHERE c.id = p_contact AND c.order_id = p_order FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such contact of this order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_contact';
  END IF;
  IF held.state <> 'ACTIVE' THEN
    RAISE EXCEPTION 'the contact has been ended' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_ended';
  END IF;
  day := melarc.accra_today();
  INSERT INTO public.order_contact_confirmation (contact_id, order_id, responsible_hub_id, delivery_date, confirmed_by_type, confirmed_by)
  VALUES (p_contact, p_order, who.hub_id, day, who.caller, who.caller_id)
  ON CONFLICT (contact_id, delivery_date) DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  IF inserted > 0 THEN
    INSERT INTO public.audit_event (id, event_code, occurred_at, actor_type, actor_id, surface_context, responsible_hub_id, object_type, object_id, correlation_id,
                                    related_ids, detail, outcome, enhanced, serialisation_version)
    VALUES (pg_catalog.uuidv7(), 'dispatch.contact.added', pg_catalog.clock_timestamp(), who.caller, who.caller_id,
            CASE who.caller WHEN 'STAFF' THEN 'OPS_PORTAL' ELSE 'RIDER_ANDROID' END, who.hub_id, 'Order', p_order,
            coalesce(nullif(pg_catalog.current_setting('melarc.correlation_id', true), ''), 'order-contact'),
            pg_catalog.jsonb_build_object('order_contact_id', p_contact::text),
            pg_catalog.jsonb_build_object('purpose', held.purpose, 'source', held.source, 'reconfirmed_only', true, 'delivery_date', day::text), 'SUCCEEDED', false, 1);
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN inserted > 0;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.confirm_order_contact(uuid, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.confirm_order_contact(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.confirm_order_contact(uuid, uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE ADDING OF A CONTACT, restated from 0218: confirmed for today only.
CREATE OR REPLACE FUNCTION melarc.add_order_contact(p_id uuid, p_order uuid, p_purpose text, p_phone_e164 text, p_phone_as_entered text, p_name text, p_source text, p_delivery_date date)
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
  IF day <> melarc.accra_today() THEN
    RAISE EXCEPTION 'a contact is confirmed for today only: a later day is confirmed on that day' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=delivery_date';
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
-- THE VERDICT ON A NEW DAY, restated from 0219 with the price judged last.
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
-- THE GUARD OF A CHANGE OF TERMS, restated from 0129 with a change of the day and the consent a rise needs.
CREATE OR REPLACE FUNCTION melarc.order_terms_change_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  blocker text;
  act_key text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  ord public."order"%ROWTYPE;
  previous_area text;
  proposed_area text;
  expected jsonb;
  address text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a change of the terms of an order is never removed' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.kind NOT IN ('ROUTE_ONLY', 'REPRICE') OR act_key <> (CASE NEW.kind WHEN 'ROUTE_ONLY' THEN 'hub.intake.itemize' ELSE 'pricing.reprice.request' END) THEN
      RAISE EXCEPTION 'a change of the terms of an order is requested by the officer who holds the key of its kind' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO ord FROM public."order" AS o WHERE o.id = NEW.order_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'a change of terms is for an order of the officer''s hubs' USING ERRCODE = '23514';
    END IF;
    IF ord.locked_at IS NULL THEN
      RAISE EXCEPTION 'a change of terms is for an order whose price is frozen: before it, the order is amended' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_not_frozen';
    END IF;
    IF ord.commercial_state NOT IN ('NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED') THEN
      RAISE EXCEPTION 'a change of terms is for an order that has not been paid for, reserved or reversed' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_not_correctable';
    END IF;
    IF ord.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN
      RAISE EXCEPTION 'a change of terms is for an order that has not been dispatched' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_dispatched';
    END IF;
    IF ord.lane <> 'DOORSTEP' THEN
      RAISE EXCEPTION 'a change of where an order goes by its address is for an order delivered to the door' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=lane_not_supported';
    END IF;
    IF NEW.state <> 'REQUESTED' OR NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL OR NEW.sequence IS NOT NULL THEN
      RAISE EXCEPTION 'a change of terms begins as a request' USING ERRCODE = '23514';
    END IF;
    IF NEW.requested_by IS DISTINCT FROM melarc.current_principal_id() THEN
      RAISE EXCEPTION 'a change of terms is requested in the name of the officer who asks' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM public.order_terms_change AS c WHERE c.order_id = NEW.order_id AND c.state = 'REQUESTED')
       OR EXISTS (SELECT 1 FROM public.payer_correction AS c WHERE c.order_id = NEW.order_id AND c.state = 'REQUESTED') THEN
      RAISE EXCEPTION 'an order has one open correction at a time' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=correction_open';
    END IF;
    IF NEW.order_version IS DISTINCT FROM ord.version THEN
      RAISE EXCEPTION 'the order has changed since it was read' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=stale';
    END IF;
    IF pg_catalog.jsonb_typeof(NEW.proposed_location) IS DISTINCT FROM 'object'
       OR (NEW.proposed_location - 'address' - 'landmark') <> '{}'::jsonb
       OR pg_catalog.jsonb_typeof(NEW.proposed_location -> 'address') IS DISTINCT FROM 'string'
       OR pg_catalog.btrim(NEW.proposed_location ->> 'address') = '' THEN
      RAISE EXCEPTION 'the address of a route is a text, with its landmark if there is one' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=address';
    END IF;
    -- What was in force, as the database finds it: the request cannot say what the order was.
    NEW.previous_terms := melarc.order_terms_in_force(NEW.order_id) || pg_catalog.jsonb_build_object('payer_allocation', ord.payer_allocation, 'commercial_state', ord.commercial_state);
    expected := melarc.order_terms_proposed(NEW.order_id, NEW.proposed_terms -> 'destination_zone_snapshot', NEW.proposed_terms -> 'price_components_snapshot');
    IF NEW.proposed_terms IS DISTINCT FROM expected THEN
      RAISE EXCEPTION 'the proposed terms are what the rules give for the route and the price: the price in force and the arrangement in force decide the debit or credit and the portions' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=terms_inconsistent';
    END IF;
    IF NEW.new_committed_date IS NOT NULL THEN
      IF NEW.kind <> 'REPRICE' OR coalesce((NEW.proposed_terms ->> 'price_delta_minor')::integer, 0) = 0 THEN
        RAISE EXCEPTION 'a change of the day that keeps the price is a revision of the promise, not a change of terms' USING ERRCODE = '23514', DETAIL = 'reason=NO_PRICING_CHANGE', HINT = 'rule=no_pricing_change';
      END IF;
    ELSIF NEW.proposed_location IS NOT DISTINCT FROM (NEW.previous_terms -> 'location') THEN
      RAISE EXCEPTION 'a change of terms changes where the order goes' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=no_change';
    END IF;
    -- THE CLASSIFICATION, held for every writer: the same service area and the same commercial mode keep the price (a route only); another service area or another commercial mode is a repricing.
    previous_area := coalesce(NEW.previous_terms -> 'destination_zone_snapshot' ->> 'service_area', '');
    proposed_area := coalesce(NEW.proposed_terms -> 'destination_zone_snapshot' ->> 'service_area', '');
    IF NEW.kind = 'ROUTE_ONLY' THEN
      IF previous_area <> proposed_area OR (NEW.proposed_terms ->> 'commercial_mode') IS DISTINCT FROM (NEW.previous_terms ->> 'commercial_mode')
         OR (NEW.proposed_terms ->> 'price_delta_minor')::integer <> 0
         OR (NEW.proposed_terms #>> '{payer_allocation,sender_minor}')::integer IS DISTINCT FROM (ord.payer_allocation ->> 'sender_minor')::integer
         OR (NEW.proposed_terms #>> '{payer_allocation,recipient_minor}')::integer IS DISTINCT FROM (ord.payer_allocation ->> 'recipient_minor')::integer
         OR (NEW.proposed_terms ->> 'commercial_state') IS DISTINCT FROM ord.commercial_state THEN
        RAISE EXCEPTION 'a route that keeps the service area, the commercial mode and the price is requested as a route; anything else is a repricing' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=kind_mismatch';
      END IF;
    ELSIF NEW.new_committed_date IS NULL AND previous_area = proposed_area AND (NEW.proposed_terms ->> 'commercial_mode') IS NOT DISTINCT FROM (NEW.previous_terms ->> 'commercial_mode') THEN
      RAISE EXCEPTION 'a change that neither crosses a service area nor changes the commercial mode moves no money and is not a repricing' USING ERRCODE = '23514', DETAIL = 'reason=NO_PRICING_CHANGE', HINT = 'rule=no_pricing_change';
    END IF;
    NEW.responsible_hub_id := ord.responsible_hub_id;
    NEW.vendor_organization_id := ord.vendor_organization_id;
    NEW.terms_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_object(
      'order_id', NEW.order_id, 'order_version', NEW.order_version, 'kind', NEW.kind, 'location', NEW.proposed_location, 'new_date', NEW.new_committed_date,
      'previous', NEW.previous_terms, 'proposed', NEW.proposed_terms)::text, 'UTF8')), 'hex');
    NEW.created_at := pg_catalog.clock_timestamp();
    NEW.version := 1;
    RETURN NEW;
  END IF;
  -- A decision: from REQUESTED to APPROVED or REJECTED, by the checker of its kind, once; nothing else of the row moves but what a decision writes.
  IF OLD.state <> 'REQUESTED' THEN
    RAISE EXCEPTION 'a decided change of terms is kept as it was' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_decided';
  END IF;
  IF NEW.state NOT IN ('APPROVED', 'REJECTED') OR act_key <> (CASE OLD.kind WHEN 'ROUTE_ONLY' THEN 'pricing.correction.approve' ELSE 'pricing.reprice.approve' END) THEN
    RAISE EXCEPTION 'a change of terms is decided by the officer who holds the key of the checker of its kind' USING ERRCODE = '23514';
  END IF;
  IF (pg_catalog.to_jsonb(NEW) - 'state' - 'decided_by' - 'decided_at' - 'resulting_allocation' - 'resulting_commercial_state' - 'sequence' - 'decision_note' - 'vendor_consent' - 'version')
     IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'state' - 'decided_by' - 'decided_at' - 'resulting_allocation' - 'resulting_commercial_state' - 'sequence' - 'decision_note' - 'vendor_consent' - 'version') THEN
    RAISE EXCEPTION 'a decision changes the state, the decider, the moment and what it wrote, and nothing else' USING ERRCODE = '23514';
  END IF;
  IF NEW.decided_by IS DISTINCT FROM melarc.current_principal_id() THEN
    RAISE EXCEPTION 'a change of terms is decided in the name of the officer who decides' USING ERRCODE = '23514';
  END IF;
  IF NEW.decided_by = OLD.requested_by AND NOT melarc.staff_holds_at_tier_p(NEW.decided_by, (CASE OLD.kind WHEN 'ROUTE_ONLY' THEN 'pricing.correction.approve' ELSE 'pricing.reprice.approve' END)) THEN
    RAISE EXCEPTION 'the approver of a change of terms is not its requester, unless a Platform Admin' USING ERRCODE = '23514', DETAIL = 'reason=SELF_APPROVAL_FORBIDDEN', HINT = 'rule=self_approval';
  END IF;
  IF NEW.state = 'APPROVED' THEN
    SELECT * INTO ord FROM public."order" AS o WHERE o.id = OLD.order_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'a change of terms is for an order of the officer''s hubs' USING ERRCODE = '23514';
    END IF;
    IF ord.version <> OLD.order_version THEN
      RAISE EXCEPTION 'the order has changed since the change was requested' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=stale';
    END IF;
    IF ord.commercial_state NOT IN ('NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED') OR ord.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN
      RAISE EXCEPTION 'a change of terms is decided while the order has not been paid for, reserved, dispatched or reversed' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_not_correctable';
    END IF;
    -- THE TERMS REVIEWED are the terms the database would propose now, the arrangement and the price in force included: a payer or a price that moved since the request makes the request another one.
    IF melarc.order_terms_proposed(OLD.order_id, OLD.proposed_terms -> 'destination_zone_snapshot', OLD.proposed_terms -> 'price_components_snapshot') IS DISTINCT FROM OLD.proposed_terms THEN
      RAISE EXCEPTION 'the terms in force are no longer the terms that were reviewed' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=terms_changed';
    END IF;
    -- THE CONSENT AND THE AGREEMENT a rise needs, for a change of the day or of the place a call asked for (Batch 5).
    IF OLD.kind = 'REPRICE' THEN
      blocker := melarc.change_consent_blocker(OLD.order_id, OLD.new_committed_date, OLD.proposed_location,
        (ord.payer_allocation ->> 'sender_minor')::bigint, (NEW.resulting_allocation ->> 'sender_minor')::bigint,
        (ord.payer_allocation ->> 'recipient_minor')::bigint, (NEW.resulting_allocation ->> 'recipient_minor')::bigint, NEW.vendor_consent);
      IF blocker IS NOT NULL THEN
        RAISE EXCEPTION 'a portion that grows is agreed by the one that pays it first' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=' || blocker;
      END IF;
    END IF;
    IF NEW.sequence IS DISTINCT FROM ord.terms_changes + 1 THEN
      RAISE EXCEPTION 'an approved change takes the next place among the approved changes of its order' USING ERRCODE = '23514';
    END IF;
    IF OLD.kind = 'ROUTE_ONLY' THEN
      IF NEW.resulting_allocation IS DISTINCT FROM ord.payer_allocation OR NEW.resulting_commercial_state IS DISTINCT FROM ord.commercial_state THEN
        RAISE EXCEPTION 'a route that keeps the price leaves the portions and the commercial state as they are' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.resulting_allocation IS DISTINCT FROM (OLD.proposed_terms -> 'payer_allocation') OR NEW.resulting_commercial_state IS DISTINCT FROM (OLD.proposed_terms ->> 'commercial_state') THEN
      RAISE EXCEPTION 'a repricing writes the portions and the commercial state the proposed terms gave' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.sequence IS NOT NULL OR NEW.resulting_allocation IS NOT NULL OR NEW.resulting_commercial_state IS NOT NULL THEN
    RAISE EXCEPTION 'a rejection writes nothing to the order' USING ERRCODE = '23514';
  END IF;
  NEW.decided_at := pg_catalog.transaction_timestamp();
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- THE REQUEST, restated from 0129 with the new day; the arguments are new.
DROP FUNCTION melarc.request_order_terms_change(uuid, uuid, integer, text, jsonb, jsonb, jsonb, text);
--> statement-breakpoint
CREATE FUNCTION melarc.request_order_terms_change(p_id uuid, p_order uuid, p_version integer, p_kind text, p_location jsonb, p_zone jsonb, p_components jsonb, p_note text, p_new_date date DEFAULT NULL, p_date_reason text DEFAULT NULL, p_date_party text DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  ord public."order"%ROWTYPE;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR p_kind NOT IN ('ROUTE_ONLY', 'REPRICE')
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> (CASE p_kind WHEN 'ROUTE_ONLY' THEN 'hub.intake.itemize' ELSE 'pricing.reprice.request' END) THEN
    RAISE EXCEPTION 'a change of terms is requested by the officer who holds the key of the maker of its kind' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO ord FROM public."order" AS o WHERE o.id = p_order FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no such order in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  IF ord.version <> p_version THEN
    RAISE EXCEPTION 'the order has changed since it was read' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=stale';
  END IF;
  -- A new day is judged by every rule of a reschedule but the price (which this change is for): a day of the calendar, inside the window, nothing holding the parcel.
  IF p_new_date IS NOT NULL AND melarc.reschedule_judgement(p_order, p_new_date) IS DISTINCT FROM 'price_would_change' THEN
    RAISE EXCEPTION 'the order cannot move to that day by a change of terms' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=day_not_repriced';
  END IF;
  INSERT INTO public.order_terms_change (id, order_id, responsible_hub_id, kind, requested_by, order_version, proposed_location, previous_terms, proposed_terms, terms_digest, note,
                                         new_committed_date, new_date_reason, new_date_party)
  VALUES (p_id, p_order, ord.responsible_hub_id, p_kind, melarc.current_principal_id(), p_version, p_location, '{}'::jsonb,
          melarc.order_terms_proposed(p_order, p_zone, p_components), '', p_note, p_new_date, p_date_reason, p_date_party);
  RETURN p_id;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.request_order_terms_change(uuid, uuid, integer, text, jsonb, jsonb, jsonb, text, date, text, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.request_order_terms_change(uuid, uuid, integer, text, jsonb, jsonb, jsonb, text, date, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.request_order_terms_change(uuid, uuid, integer, text, jsonb, jsonb, jsonb, text, date, text, text) TO melarc_api_runtime;
--> statement-breakpoint
-- THE DECISION, restated from 0200 with the sender's consent and the day that moves with the price.
DROP FUNCTION melarc.decide_order_terms_change(uuid, text, integer, text, text, text);
--> statement-breakpoint
CREATE FUNCTION melarc.decide_order_terms_change(p_change uuid, p_decision text, p_version integer, p_reviewed text, p_note text, p_configuration text DEFAULT NULL, p_vendor_consent jsonb DEFAULT NULL)
RETURNS TABLE (final_version integer, confirmation_reset boolean, order_returned boolean, order_cleared boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  written integer;
  chg public.order_terms_change%ROWTYPE;
  ord public."order"%ROWTYPE;
  new_sender integer;
  new_recipient integer;
  consent jsonb;
  state_before text;
  state_after text;
  confirmation_before text;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' THEN
    RAISE EXCEPTION 'a change of terms is decided by the officer who holds the key of the checker of its kind' USING ERRCODE = '42501';
  END IF;
  IF p_decision NOT IN ('APPROVE', 'REJECT') THEN
    RAISE EXCEPTION 'a change of terms is approved or rejected' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO chg FROM public.order_terms_change AS c WHERE c.id = p_change FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no such change in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  IF coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> (CASE chg.kind WHEN 'ROUTE_ONLY' THEN 'pricing.correction.approve' ELSE 'pricing.reprice.approve' END) THEN
    RAISE EXCEPTION 'a change of terms is decided by the officer who holds the key of the checker of its kind' USING ERRCODE = '42501';
  END IF;
  IF chg.version <> p_version THEN
    RAISE EXCEPTION 'the change has changed since it was read' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=stale';
  END IF;
  -- A change of the day may take the parcel off its draft: that run is locked before the order, as every change of a run is.
  IF chg.new_committed_date IS NOT NULL THEN
    PERFORM melarc.lock_run_of_order(chg.order_id);
  END IF;
  SELECT * INTO ord FROM public."order" AS o WHERE o.id = chg.order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no such order in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  IF p_decision = 'REJECT' THEN
    UPDATE public.order_terms_change SET state = 'REJECTED', decided_by = melarc.current_principal_id(), decided_at = pg_catalog.transaction_timestamp(), decision_note = p_note WHERE id = p_change;
    RETURN QUERY SELECT ord.version, false, false, false;
    RETURN;
  END IF;
  -- THE CONFIGURATION THE TERMS WERE CHECKED ON IS THE ONE IN FORCE WHEN THE APPROVAL HOLDS ITS LOCKS. The service compared the rates, the zones and the aliases it had read with the ones in force, and then waited for the change's lock and the order's:
  -- a rate or a zone that moved in that wait is told here, after both locks, on the instant of this statement, and nothing is written. A caller that gives no fingerprint (a second writer) is held by the digest of the terms alone.
  IF p_configuration IS NOT NULL AND p_configuration IS DISTINCT FROM melarc.hub_configuration_fingerprint(chg.responsible_hub_id, pg_catalog.clock_timestamp()) THEN
    RAISE EXCEPTION 'the rates or the zones changed while this was being decided: ask again, so that the new terms are reviewed' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=configuration_moved';
  END IF;
  IF p_reviewed IS DISTINCT FROM chg.terms_digest THEN
    RAISE EXCEPTION 'the terms that were reviewed are not the terms of the change' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=terms_not_reviewed';
  END IF;
  new_sender := (chg.proposed_terms #>> '{payer_allocation,sender_minor}')::integer;
  new_recipient := (chg.proposed_terms #>> '{payer_allocation,recipient_minor}')::integer;
  -- A required notice that cannot be recorded refuses the decision before anything is written: a recipient whose own portion would change must be one a text can go to.
  IF chg.kind = 'REPRICE' AND new_recipient IS DISTINCT FROM (ord.payer_allocation ->> 'recipient_minor')::integer THEN
    PERFORM melarc.require_recipient_number(ord);
  END IF;
  UPDATE public.order_terms_change
     SET state = 'APPROVED', decided_by = melarc.current_principal_id(), decided_at = pg_catalog.transaction_timestamp(), decision_note = p_note,
         sequence = ord.terms_changes + 1,
         resulting_allocation = CASE chg.kind WHEN 'ROUTE_ONLY' THEN ord.payer_allocation ELSE chg.proposed_terms -> 'payer_allocation' END,
         resulting_commercial_state = CASE chg.kind WHEN 'ROUTE_ONLY' THEN ord.commercial_state ELSE chg.proposed_terms ->> 'commercial_state' END,
         vendor_consent = CASE WHEN p_vendor_consent IS NULL THEN NULL ELSE p_vendor_consent || pg_catalog.jsonb_build_object('recorded_by', melarc.current_principal_id(), 'recorded_at', pg_catalog.transaction_timestamp()) END
   WHERE id = p_change;
  IF chg.kind = 'ROUTE_ONLY' THEN
    UPDATE public."order" SET terms_changes = ord.terms_changes + 1 WHERE id = ord.id;
    RETURN QUERY SELECT * FROM melarc.reconcile_recipient_confirmation(ord.id, 'TERMS_CHANGE');
    RETURN;
  END IF;
  -- THE NOTICES: each payer whose OWN portion changes is told their own new amount, in this transaction, and a payer whose portion does not move is told nothing. The sender (a registered vendor or a walk-in) is told by
  -- the first envelope, the recipient by the second. The lane reads the order's code, the amount and (for the recipient) the number for that one send; the words are drafts the lane holds back until they are approved, so the
  -- change shows the notice as held and never as sent. A provider that is down never undoes a decision: the notice is retried by the lane and its outcome is told on the change.
  BEGIN
    IF new_sender IS DISTINCT FROM (ord.payer_allocation ->> 'sender_minor')::integer THEN
      INSERT INTO public.outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type, originating_principal_id, operation_id, correlation_id, payload)
      SELECT pg_catalog.uuidv7(), 'order.terms.repriced', 'PICKUP_REQUEST', r.id, ord.responsible_hub_id, r.vendor_organization_id, 'STAFF', melarc.current_principal_id(), 'decideOrderTermsChange',
             pg_catalog.current_setting('melarc.correlation_id', true),
             pg_catalog.jsonb_build_object('terms_change', chg.id, 'order', ord.id, 'order_code', ord.code, 'amount_minor', new_sender::text)
        FROM public.pickup_intake AS i JOIN public.pickup_request AS r ON r.id = i.pickup_request_id WHERE i.id = ord.pickup_intake_id;
      GET DIAGNOSTICS written = ROW_COUNT;
      IF written <> 1 THEN RAISE EXCEPTION 'a payer whose portion moved is told by one envelope, and none was written'; END IF;
    END IF;
    IF new_recipient IS DISTINCT FROM (ord.payer_allocation ->> 'recipient_minor')::integer THEN
      INSERT INTO public.outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type, originating_principal_id, operation_id, correlation_id, payload)
      SELECT pg_catalog.uuidv7(), 'order.terms.recipient_repriced', 'PICKUP_REQUEST', r.id, ord.responsible_hub_id, r.vendor_organization_id, 'STAFF', melarc.current_principal_id(), 'decideOrderTermsChange',
             pg_catalog.current_setting('melarc.correlation_id', true),
             pg_catalog.jsonb_build_object('terms_change', chg.id, 'order', ord.id, 'order_code', ord.code, 'amount_minor', new_recipient::text)
        FROM public.pickup_intake AS i JOIN public.pickup_request AS r ON r.id = i.pickup_request_id WHERE i.id = ord.pickup_intake_id;
      GET DIAGNOSTICS written = ROW_COUNT;
      IF written <> 1 THEN RAISE EXCEPTION 'a payer whose portion moved is told by one envelope, and none was written'; END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'a notice that this decision needs could not be recorded, so nothing was changed' USING ERRCODE = '23514', DETAIL = 'reason=NOTIFICATION_FAILED', HINT = 'rule=notice_not_recorded';
  END;
  UPDATE public."order" SET terms_changes = ord.terms_changes + 1, payer_allocation = chg.proposed_terms -> 'payer_allocation', commercial_state = chg.proposed_terms ->> 'commercial_state' WHERE id = ord.id;
  -- THE DAY MOVES WITH THE PRICE (Batch 5): one writer of a later promise, with its release of a draft of the old day and its reconciliation.
  IF chg.new_committed_date IS NOT NULL THEN
    state_before := ord.fulfilment_state;
    PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
    SELECT c.state INTO confirmation_before FROM public.recipient_confirmation AS c WHERE c.order_id = ord.id;
    PERFORM pg_catalog.set_config('melarc.principal_type', 'STAFF', true);
    PERFORM pg_catalog.set_config('melarc.task_capability', '', true);
    PERFORM melarc.append_delivery_commitment(ord.id, chg.new_committed_date, chg.new_date_reason, chg.new_date_party, melarc.current_principal_id());
    SELECT o.fulfilment_state, o.version INTO state_after, written FROM public."order" AS o WHERE o.id = ord.id;
    RETURN QUERY SELECT written, confirmation_before = 'CONFIRMED',
                        state_before = 'READY_FOR_DISPATCH' AND state_after = 'AWAITING_RECIPIENT_CONFIRMATION',
                        state_before = 'AWAITING_RECIPIENT_CONFIRMATION' AND state_after = 'READY_FOR_DISPATCH';
    RETURN;
  END IF;
  -- THE CONFIRMATION AND THE ORDER FOLLOW (SLICE-002, task B4), once every change of this decision is made.
  RETURN QUERY SELECT * FROM melarc.reconcile_recipient_confirmation(ord.id, 'TERMS_CHANGE');
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.decide_order_terms_change(uuid, text, integer, text, text, text, jsonb) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.decide_order_terms_change(uuid, text, integer, text, text, text, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.decide_order_terms_change(uuid, text, integer, text, text, text, jsonb) TO melarc_api_runtime;
--> statement-breakpoint
ALTER FUNCTION melarc.add_order_contact(uuid, uuid, text, text, text, text, text, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.add_order_contact(uuid, uuid, text, text, text, text, text, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.add_order_contact(uuid, uuid, text, text, text, text, text, date) TO melarc_api_runtime;
--> statement-breakpoint
ALTER FUNCTION melarc.reschedule_judgement(uuid, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.reschedule_judgement(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.reschedule_judgement(uuid, date) TO melarc_owner;
