-- SLICE-002, task B3 (the owner's instruction of 16 December 2026; D-02-20, D-02-22, D-02-50, D-02-51; R1 closing 1 to 6, R5 sections 5.1 and 5.2): THE SENDER'S SIDE OF A HELD PARCEL. Forward of 0226; nothing earlier is edited.
--
--   * What a sender says (through the portal, or to an officer by WhatsApp, telephone or SMS) is kept and changes nothing; an officer applies it by the existing act, which links it once to what it made.
--   * A refusal is lifted only by the recipient's fresh agreement and the Vendor's confirmation, recorded in either order.
--   * A notice decided for a sender (0221, 0226) is handed, in the transaction that decided it, to the existing notification lane as one envelope; the lane reads the destination for one send and holds none.
--     The words are drafts: a real provider is asked for none of them until the owner approves them.
CREATE POLICY "vendor_organization_notice_read" ON "vendor_organization" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "outbox_insert_contact_notice" ON "outbox" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
      AND event_type IN ('order.contact.order_changed', 'order.contact.parcel_held', 'order.contact.assistance_requested', 'order.contact.issue_raised', 'order.contact.hold_reminder', 'order.contact.sender_help')
      AND aggregate_type = 'PICKUP_REQUEST' AND operation_id = 'contactNotice' AND originating_principal_type = melarc.principal_type() AND originating_principal_id = melarc.reserved_system_actor_id() AND rider_id IS NULL
      AND EXISTS (SELECT 1 FROM public.vendor_contact_notice AS n JOIN public."order" AS o ON o.id = n.order_id JOIN public.pickup_intake AS i ON i.id = o.pickup_intake_id
                   WHERE n.id::text = "outbox"."payload" ->> 'notice' AND i.pickup_request_id = "outbox"."aggregate_id" AND i.responsible_hub_id = "outbox"."responsible_hub_id")
    ELSE false
  END
);
--> statement-breakpoint
-- ONE ENVELOPE FOR A NOTICE THAT HAS A CHANNEL, written in the transaction that decided it; a notice that tells nobody (no channel) writes none.
CREATE FUNCTION melarc.send_contact_notice() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  request record;
BEGIN
  IF pg_catalog.cardinality(NEW.channels) = 0 THEN
    RETURN NULL;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT p.id, p.responsible_hub_id, p.vendor_organization_id INTO request
    FROM public."order" AS o JOIN public.pickup_intake AS i ON i.id = o.pickup_intake_id JOIN public.pickup_request AS p ON p.id = i.pickup_request_id
   WHERE o.id = NEW.order_id;
  IF request.id IS NOT NULL THEN
    INSERT INTO public.outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type, originating_principal_id, operation_id, correlation_id, payload)
    VALUES (pg_catalog.uuidv7(),
            CASE NEW.kind WHEN 'ORDER_CHANGED' THEN 'order.contact.order_changed' WHEN 'PARCEL_HELD_STATUS' THEN 'order.contact.parcel_held' WHEN 'ASSISTANCE_REQUESTED' THEN 'order.contact.assistance_requested'
                          WHEN 'PARCEL_ISSUE_RAISED' THEN 'order.contact.issue_raised' WHEN 'HOLD_REMINDER' THEN 'order.contact.hold_reminder' ELSE 'order.contact.sender_help' END,
            'PICKUP_REQUEST', request.id, request.responsible_hub_id, request.vendor_organization_id, 'SYSTEM', melarc.reserved_system_actor_id(), 'contactNotice',
            -- The envelope's key is the notice itself: a request that decides two notices of one kind for one pickup (two parcels) writes two envelopes; the notice is already once for its cause.
            NEW.id::text, pg_catalog.jsonb_build_object('notice', NEW.id));
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.send_contact_notice() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.send_contact_notice() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.send_contact_notice() TO melarc_owner;
--> statement-breakpoint
CREATE TRIGGER vendor_contact_notice_send AFTER INSERT ON public.vendor_contact_notice FOR EACH ROW EXECUTE FUNCTION melarc.send_contact_notice();
--> statement-breakpoint
-- WHAT THE LANE NEEDS FOR ONE SEND of the leased envelope's notice: the parcel's reference and recipient name, the Vendor's business phone, and whether it is still worth sending (a status a callback overtook, a
-- reminder after an instruction and a notice of a hold that has ended are not).
CREATE FUNCTION melarc.notification_contact_notice() RETURNS TABLE (destination text, order_code text, recipient_name text, still_current boolean, channels text[], text_current boolean)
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
  IF notice.kind IN ('PARCEL_HELD_STATUS', 'ASSISTANCE_REQUESTED', 'HOLD_REMINDER', 'SENDER_HELP_REQUIRED', 'PARCEL_ISSUE_RAISED') THEN
    current_now := (ord.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' AND state_now IS DISTINCT FROM 'CONFIRMED')
                   OR (ord.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') AND EXISTS (SELECT 1 FROM melarc.open_disputes(ARRAY[notice.order_id])));
  END IF;
  IF current_now AND notice.kind = 'HOLD_REMINDER' THEN
    current_now := NOT EXISTS (SELECT 1 FROM public.vendor_hold_instruction AS i WHERE i.order_id = notice.order_id AND i.recorded_at >= notice.decided_at)
      AND NOT EXISTS (SELECT 1 FROM public.contact_instruction AS i WHERE i.order_id = notice.order_id AND i.recorded_at >= notice.decided_at AND i.kind <> 'NOTE');
  END IF;
  text_now := current_now;
  -- A VENDOR'S ONE REMINDER TEXT OF THE DAY speaks for every parcel reminded that day: it is still needed while any of them waits for the Vendor's word.
  IF notice.kind = 'HOLD_REMINDER' AND ord.vendor_organization_id IS NOT NULL THEN
    text_now := EXISTS (
      SELECT 1 FROM public.vendor_contact_notice AS n
        JOIN public."order" AS p ON p.id = n.order_id
        JOIN public.recipient_confirmation AS c ON c.order_id = p.id
       WHERE n.vendor_organization_id = ord.vendor_organization_id AND n.kind = 'HOLD_REMINDER' AND n.service_date = notice.service_date
         AND ((p.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' AND c.state <> 'CONFIRMED')
              OR (p.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') AND EXISTS (SELECT 1 FROM melarc.open_disputes(ARRAY[p.id]))))
         AND NOT EXISTS (SELECT 1 FROM public.vendor_hold_instruction AS i WHERE i.order_id = n.order_id AND i.recorded_at >= n.decided_at)
         AND NOT EXISTS (SELECT 1 FROM public.contact_instruction AS i WHERE i.order_id = n.order_id AND i.recorded_at >= n.decided_at AND i.kind <> 'NOTE'));
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF notice.id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT phone, ord.code, ord.name, current_now, notice.channels, text_now;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.notification_contact_notice() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.notification_contact_notice() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.notification_contact_notice() TO melarc_worker_cap_notification;
--> statement-breakpoint
-- A SENDER'S INSTRUCTION about the recipient's contact, from its own portal (the Vendor) or received by an officer outside the app: the same record, the same weight, and nothing changed by it. A Vendor speaks
-- of its own order while it is held; an officer of the order's hub records what it was told.
CREATE FUNCTION melarc.record_contact_instruction(p_order uuid, p_source text, p_kind text, p_number text, p_name text, p_note text, p_from_name text, p_from_role text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  caller text := melarc.principal_type();
  hub uuid;
  held boolean;
  made uuid := pg_catalog.uuidv7();
  recorder uuid;
BEGIN
  IF caller = 'STAFF' THEN
    hub := melarc.locked_held_order(p_order, 'dispatch.recipient_confirmation.work');
    recorder := melarc.current_principal_id();
    IF p_source IS NULL OR p_source NOT IN ('WHATSAPP', 'TELEPHONE', 'SMS_REPLY') OR nullif(pg_catalog.btrim(coalesce(p_from_name, '')), '') IS NULL THEN
      RAISE EXCEPTION 'an instruction received outside the app says how, and from whom' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=source';
    END IF;
  ELSIF caller = 'VENDOR' AND coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') = 'vendor.contact_assistance.submit' AND p_source = 'PORTAL' THEN
    recorder := melarc.current_principal_id();
    PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
    SELECT o.responsible_hub_id INTO hub FROM public."order" AS o
     WHERE o.id = p_order AND o.lane = 'DOORSTEP' AND o.vendor_organization_id = (SELECT pg_catalog.current_setting('melarc.vendor_organization_id', true))::uuid FOR NO KEY UPDATE;
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    IF hub IS NULL THEN
      RAISE EXCEPTION 'no such order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_order';
    END IF;
  ELSE
    RAISE EXCEPTION 'an instruction is recorded by the Vendor of the order or an officer of its hub' USING ERRCODE = '42501';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('CORRECTED_NUMBER', 'ALTERNATIVE_CONTACT', 'DIRECTIONS_HELPER', 'CLARIFICATION', 'NOTE', 'NO_FURTHER_INFORMATION') THEN
    RAISE EXCEPTION 'an instruction is of a kind the platform knows' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=kind';
  END IF;
  IF p_kind IN ('CORRECTED_NUMBER', 'ALTERNATIVE_CONTACT', 'DIRECTIONS_HELPER') AND p_number IS NULL THEN
    RAISE EXCEPTION 'this instruction carries the number' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=number_required';
  END IF;
  IF p_kind IN ('CLARIFICATION', 'NOTE') AND nullif(pg_catalog.btrim(coalesce(p_note, '')), '') IS NULL THEN
    RAISE EXCEPTION 'this instruction is in words' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=note_required';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  held := EXISTS (SELECT 1 FROM melarc.held_parcel_facts(ARRAY[p_order]) AS f WHERE f.category <> 'SCHEDULED');
  IF held THEN
    INSERT INTO public.contact_instruction (id, order_id, responsible_hub_id, source, kind, from_name, from_role, contact_number, contact_name, note, recorded_by_type, recorded_by, recorded_at)
    VALUES (made, p_order, hub, p_source, p_kind, nullif(pg_catalog.btrim(coalesce(p_from_name, '')), ''), nullif(pg_catalog.btrim(coalesce(p_from_role, '')), ''), p_number,
            nullif(pg_catalog.btrim(coalesce(p_name, '')), ''), nullif(pg_catalog.btrim(coalesce(p_note, '')), ''), caller, recorder, pg_catalog.clock_timestamp());
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF NOT held THEN
    RAISE EXCEPTION 'there is no open contact exception for this parcel' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=no_exception';
  END IF;
  RETURN made;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.record_contact_instruction(uuid, text, text, text, text, text, text, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.record_contact_instruction(uuid, text, text, text, text, text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.record_contact_instruction(uuid, text, text, text, text, text, text, text) TO melarc_api_runtime;
--> statement-breakpoint
CREATE FUNCTION melarc.record_vendor_hold_instruction(p_order uuid, p_type text, p_note text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  organisation uuid;
  recorder uuid;
  hub uuid;
  held boolean;
  made uuid := pg_catalog.uuidv7();
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'VENDOR' OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'vendor.contact_assistance.submit' THEN
    RAISE EXCEPTION 'a hold instruction is the Vendor''s own' USING ERRCODE = '42501';
  END IF;
  IF p_type IS NULL OR p_type NOT IN ('RETURN_REQUESTED', 'RESOLUTION_CONFIRMED', 'FEE_COVERED', 'MORE_TIME_REQUESTED') THEN
    RAISE EXCEPTION 'an instruction is one of the four' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=instruction_type';
  END IF;
  organisation := melarc.current_vendor_organization_id();
  recorder := melarc.current_principal_id();
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.responsible_hub_id INTO hub FROM public."order" AS o WHERE o.id = p_order AND o.lane = 'DOORSTEP' AND o.vendor_organization_id = organisation FOR NO KEY UPDATE;
  held := hub IS NOT NULL AND EXISTS (SELECT 1 FROM melarc.held_parcel_facts(ARRAY[p_order]) AS f WHERE f.category <> 'SCHEDULED');
  IF held THEN
    INSERT INTO public.vendor_hold_instruction (id, order_id, responsible_hub_id, vendor_organization_id, instruction_type, note, recorded_by, recorded_at)
    VALUES (made, p_order, hub, organisation, p_type, nullif(pg_catalog.btrim(coalesce(p_note, '')), ''), recorder, pg_catalog.clock_timestamp());
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF hub IS NULL THEN
    RAISE EXCEPTION 'no such order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_order';
  END IF;
  IF NOT held THEN
    RAISE EXCEPTION 'there is no held parcel to instruct about' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_held';
  END IF;
  RETURN made;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.record_vendor_hold_instruction(uuid, text, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.record_vendor_hold_instruction(uuid, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.record_vendor_hold_instruction(uuid, text, text) TO melarc_api_runtime;
--> statement-breakpoint
-- APPLYING an instruction, in the transaction of the act that did what it says (a recipient correction, or a contact kept): this parcel's, not yet applied, not overtaken by a newer number, and the act did exactly
-- what it says. A refusal here takes the act back with it.
CREATE FUNCTION melarc.apply_contact_instruction(p_instruction uuid, p_order uuid, p_record uuid) RETURNS uuid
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
      THEN EXISTS (SELECT 1 FROM public.order_contact AS k WHERE k.id = p_record AND k.order_id = p_order AND k.phone_e164 = found.contact_number)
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
ALTER FUNCTION melarc.apply_contact_instruction(uuid, uuid, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.apply_contact_instruction(uuid, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.apply_contact_instruction(uuid, uuid, uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE WAY BACK FROM A REFUSAL: the recipient's fresh agreement and the Vendor's confirmation, recorded by officers in either order; with both, the parcel is called again (never before, and never on the Vendor's
-- word alone).
CREATE FUNCTION melarc.reinstate_refused_confirmation(p_order uuid, p_party text, p_note text)
RETURNS TABLE (out_hub uuid, out_reinstated boolean, out_recipient_recorded boolean, out_vendor_recorded boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  hub uuid;
  officer uuid;
  episode record;
  kept public.recipient_refusal_reinstatement%ROWTYPE;
  has_sender boolean;
  both_words boolean;
  instant timestamptz := pg_catalog.clock_timestamp();
BEGIN
  hub := melarc.locked_held_order(p_order, 'dispatch.recipient_confirmation.work');
  IF p_party IS NULL OR p_party NOT IN ('RECIPIENT', 'VENDOR') OR nullif(pg_catalog.btrim(coalesce(p_note, '')), '') IS NULL THEN
    RAISE EXCEPTION 'a reinstatement records whose word it is, and what was said' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=party';
  END IF;
  officer := melarc.current_principal_id();
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT e.* INTO episode FROM melarc.hold_episode(p_order) AS e;
  IF NOT coalesce(episode.refused, false) THEN
    RAISE EXCEPTION 'there is no refusal to answer' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_refused';
  END IF;
  INSERT INTO public.recipient_refusal_reinstatement (attempt_id, order_id, responsible_hub_id) VALUES (episode.refused_attempt, p_order, hub) ON CONFLICT (attempt_id) DO NOTHING;
  SELECT x.* INTO kept FROM public.recipient_refusal_reinstatement AS x WHERE x.attempt_id = episode.refused_attempt FOR UPDATE;
  IF p_party = 'RECIPIENT' THEN
    IF kept.recipient_agreed_at IS NOT NULL THEN
      RAISE EXCEPTION 'the recipient''s agreement is recorded already' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_recorded';
    END IF;
    kept.recipient_agreed_at := instant;
    kept.recipient_recorded_by := officer;
    kept.recipient_note := pg_catalog.btrim(p_note);
  ELSE
    IF kept.vendor_confirmed_at IS NOT NULL THEN
      RAISE EXCEPTION 'the sender''s confirmation is recorded already' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_recorded';
    END IF;
    kept.vendor_confirmed_at := instant;
    kept.vendor_recorded_by := officer;
    kept.vendor_note := pg_catalog.btrim(p_note);
  END IF;
  both_words := kept.recipient_agreed_at IS NOT NULL AND kept.vendor_confirmed_at IS NOT NULL;
  UPDATE public.recipient_refusal_reinstatement
     SET recipient_agreed_at = kept.recipient_agreed_at, recipient_recorded_by = kept.recipient_recorded_by, recipient_note = kept.recipient_note,
         vendor_confirmed_at = kept.vendor_confirmed_at, vendor_recorded_by = kept.vendor_recorded_by, vendor_note = kept.vendor_note,
         reinstated_at = CASE WHEN both_words THEN pg_catalog.transaction_timestamp() END
   WHERE attempt_id = kept.attempt_id;
  IF both_words THEN
    UPDATE public.recipient_confirmation SET state = 'AWAITING_ATTEMPT', escalated_at = NULL WHERE order_id = p_order AND state IN ('REFUSED', 'ESCALATED');
  END IF;
  has_sender := kept.vendor_confirmed_at IS NOT NULL;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT hub, both_words, kept.recipient_agreed_at IS NOT NULL, has_sender;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.reinstate_refused_confirmation(uuid, text, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.reinstate_refused_confirmation(uuid, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.reinstate_refused_confirmation(uuid, text, text) TO melarc_api_runtime;
--> statement-breakpoint
-- A PARCEL'S CONTACT EXCEPTION, read by an officer of its hub (everything, with who recorded what) or by its Vendor (its own, customer-safe: no officer, no internal note, no number it did not give).
CREATE FUNCTION melarc.order_contact_exception(p_order uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  caller text := melarc.principal_type();
  organisation uuid;
  hub uuid;
  ord_hub uuid;
  review_days integer;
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
  review_days := melarc.hold_days(ord_hub, 'hold_review_days');
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT f.* INTO held FROM melarc.held_parcel_facts(ARRAY[p_order]) AS f;
  answer := pg_catalog.jsonb_build_object(
    'order_id', p_order,
    'hold', CASE WHEN held.order_id IS NOT NULL THEN pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
              'category', held.category, 'held_since', held.held_since, 'committed_date', held.committed_date,
              'review_on', CASE WHEN held.held_since IS NOT NULL AND review_days IS NOT NULL THEN (held.held_since AT TIME ZONE 'Africa/Accra')::date + review_days END,
              'next_step', CASE WHEN staff THEN held.next_step END)) END,
    'instructions', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
              'id', i.id, 'source', i.source, 'kind', i.kind, 'contact_number', i.contact_number, 'contact_name', i.contact_name, 'note', i.note, 'recorded_at', i.recorded_at,
              'from_name', i.from_name, 'from_role', i.from_role, 'applied_at', i.applied_at, 'recorded_by', CASE WHEN staff THEN i.recorded_by END)) ORDER BY i.recorded_at, i.id)
            FROM public.contact_instruction AS i WHERE i.order_id = p_order), '[]'::jsonb),
    'hold_instructions', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
              'id', i.id, 'type', i.instruction_type, 'note', i.note, 'recorded_at', i.recorded_at, 'recorded_by', CASE WHEN staff THEN i.recorded_by END)) ORDER BY i.recorded_at, i.id)
            FROM public.vendor_hold_instruction AS i WHERE i.order_id = p_order), '[]'::jsonb),
    'notices', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
              'id', n.id, 'kind', n.kind, 'channels', pg_catalog.to_jsonb(n.channels), 'service_date', n.service_date, 'decided_at', n.decided_at) ORDER BY n.decided_at, n.id)
            FROM public.vendor_contact_notice AS n WHERE n.order_id = p_order), '[]'::jsonb));
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN answer;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.order_contact_exception(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.order_contact_exception(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.order_contact_exception(uuid) TO melarc_api_runtime;--> statement-breakpoint
-- A REPLACEMENT NOBODY HAS REACHED: the official number in force is not the parcel's first, and no call has been answered on it. Told to an officer of the parcel's hub who reads its record; a number is never
-- returned.
CREATE FUNCTION melarc.official_number_unreached(p_order uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  hub uuid;
  unreached boolean;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' THEN
    RETURN false;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.responsible_hub_id INTO hub FROM public."order" AS o WHERE o.id = p_order;
  SELECT now_at.official_phone IS DISTINCT FROM first_at.official_phone
         AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS a JOIN public.recipient_contact_version AS v ON v.id = a.contact_version_id AND v.order_id = a.order_id
                          WHERE a.order_id = p_order AND NOT a.superseded AND v.official_phone = now_at.official_phone
                            AND coalesce(a.outcome = 'SUCCESSFUL' OR a.reason_snapshot ->> 'reason_code' IN ('RECIPIENT_DECLINED', 'FEE_DISPUTED', 'ORDER_DENIED'), false))
    INTO unreached
    FROM (SELECT x.official_phone FROM public.recipient_contact_version AS x WHERE x.order_id = p_order ORDER BY x.generation DESC LIMIT 1) AS now_at,
         (SELECT y.official_phone FROM public.recipient_contact_version AS y WHERE y.order_id = p_order ORDER BY y.generation LIMIT 1) AS first_at;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF hub IS NULL OR NOT (melarc.hub_scope_mode() = 'ALL' OR hub = ANY (melarc.authorized_hub_ids())) THEN
    RETURN false;
  END IF;
  RETURN coalesce(unreached, false);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.official_number_unreached(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.official_number_unreached(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.official_number_unreached(uuid) TO melarc_api_runtime;
