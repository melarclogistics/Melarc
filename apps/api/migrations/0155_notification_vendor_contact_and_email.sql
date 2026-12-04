-- S8.23 (SLICE-008, Milestone D, `escalateHeldParcel`; PROJECT_MASTER_SPECIFICATION.md 29.6 and 31.2; the Product Owner's decision of 3 December 2026: the notice goes to the vendor's BUSINESS CONTACT, by phone or by email, whichever the
-- vendor registered), forward-only. Applied as melarc_migration_elevated, a member of melarc_owner.
--
-- 29.6 says that "the vendor/sender contact is always notified of a return or escalation; the recipient is also notified if a delivery attempt had already started". This migration gives the notice of an escalation a channel.
--
--   * The notification table's closed lists grow by one audience, `VENDOR_CONTACT` (the vendor organisation's registered business phone or email), one channel, `EMAIL`, and one reason a message may be held back for,
--     `CHANNEL_NOT_AVAILABLE` (an email is captured and never delivered until an email provider exists: gate G3); the two checks that said "a text" now say "a text or an email". These are the statements the schema generated, below.
--   * `melarc.record_escalation_notices(hold)` writes, in the transaction of the escalation, the envelope for the vendor's business contact (a text, or an email where no phone is registered) and, where a delivery attempt had
--     already started, the envelope for the recipient. **A required notice that cannot be recorded refuses the escalation** (`NOTIFICATION_FAILED`), as Run K's rule does for a payer's notice (migration 0131).
--   * `melarc.notification_escalation_notice()` gives the lane the destination of the one leased envelope's notice, for one send, held in memory only.
--   * The owner's reads the function needs (the order, its intake, the request and the organisation, each for an item escalated in this very transaction) and the outbox's insert policy are narrow and are the owner's under the key
--     of the escalation: the application's login reads nothing more through them.
--
-- The words are DRAFTS until the Product Owner approves them (the lane holds an unapproved wording back for a real provider). Nothing here changes an order, a price, an amount owed or a state of the item but the one the
-- escalation makes.

ALTER TABLE "notification" DROP CONSTRAINT "notification_audience_closed";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_channel_closed";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_suppression_closed";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_sent_follows_state";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_delivered_when_delivered";--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_audience_closed" CHECK ("notification"."audience" IN ('AD_HOC_SENDER', 'VENDOR_NUMBER', 'VENDOR_CONTACT', 'RIDER', 'RECIPIENT', 'VENDOR_FEED', 'OPS_FEED'));--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_channel_closed" CHECK ("notification"."channel" IN ('SMS', 'EMAIL', 'FEED'));--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_suppression_closed" CHECK ("notification"."suppression_reason" IS NULL OR "notification"."suppression_reason" IN ('KILL_SWITCH', 'NUMBER_LIMIT', 'DAY_LIMIT', 'WINDOW_LIMIT', 'DESTINATION_NOT_ALLOWED', 'DESTINATION_REFUSED', 'NO_DESTINATION', 'OVERTAKEN', 'WORDING_NOT_APPROVED', 'CHANNEL_NOT_AVAILABLE'));--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_sent_follows_state" CHECK (CASE WHEN "notification"."channel" IN ('SMS', 'EMAIL') THEN ("notification"."sent_at" IS NOT NULL) = ("notification"."state" IN ('SENT', 'DELIVERED') OR ("notification"."state" = 'FAILED' AND "notification"."outcome_class" = 'DELIVERY_FAILED')) ELSE "notification"."sent_at" IS NULL END);--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_delivered_when_delivered" CHECK (CASE WHEN "notification"."channel" IN ('SMS', 'EMAIL') THEN ("notification"."state" = 'DELIVERED') = ("notification"."delivered_at" IS NOT NULL) ELSE "notification"."delivered_at" IS NULL END);
--> statement-breakpoint
-- THE ENVELOPES OF AN ESCALATION. `melarc.record_escalation_notices` (below) writes them as the owner, inside the transaction of the act, under the key of the escalation, for the item that act has just escalated and no other:
-- the order, its code and the hold are the record's (each named in the payload and held to it here), the request is the order's own request (through its intake), and the hub and the vendor are the request's. The three events
-- are the three notices: to the vendor's business contact by text, to it by email where it registered no phone, and to the recipient where a delivery attempt had already started. The payload carries no number, no address, no
-- name, no reason and no ground: the words say what happened and nothing the platform cannot honour.
CREATE POLICY "outbox_insert_vendor_held_parcel_escalated" ON "outbox" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.held_parcel.escalate'
      AND event_type IN ('vendor.held_parcel.escalated_sms', 'vendor.held_parcel.escalated_email', 'vendor.held_parcel.escalated_recipient')
      AND aggregate_type = 'PICKUP_REQUEST' AND operation_id = 'escalateHeldParcel'
      AND originating_principal_type = 'STAFF' AND originating_principal_id = melarc.current_principal_id() AND rider_id IS NULL
      AND EXISTS (SELECT 1 FROM "vendor_suspension_hold" h JOIN "order" o ON o.id = h.order_id JOIN "pickup_intake" i ON i.id = o.pickup_intake_id
                   WHERE h.state = 'AUTHORIZED_EXCEPTION_DISPOSITION' AND h.decided_by = melarc.current_principal_id() AND h.decided_at = pg_catalog.transaction_timestamp()
                     AND h.id::text = "outbox"."payload" ->> 'hold' AND o.id::text = "outbox"."payload" ->> 'order' AND o.code = "outbox"."payload" ->> 'order_code'
                     AND i.pickup_request_id = "outbox"."aggregate_id" AND i.responsible_hub_id = "outbox"."responsible_hub_id"
                     AND h.vendor_organization_id = "outbox"."vendor_organization_id")
    ELSE false
  END
);
--> statement-breakpoint
-- WHAT THE ESCALATION READS, as the owner and under the key of the escalation, at every hub (a Platform Admin's): the order (its code, its state, the recipient's number: the hub's read does not open the money, and the
-- order is read under no staff key but the owner's), the intake that names the request, the request (the envelope's insert guard reads it as the writer) and, below, the organisation (the business contact).
-- **Each policy names its own table's columns and no other table**, as 0129's do: a policy that named another table whose policy names it back fails every read of either with 42P17 (infinite recursion in a policy),
-- which the first run of this migration found. What narrows a read to the item is therefore the function that makes it, which selects the rows of the one item it has just escalated and no other, and the insert policy
-- of the outbox above, which holds every envelope to that item's hold, order, hub and vendor. The application's login is not the owner, so it reads nothing more through these.
CREATE POLICY "order_escalation_read" ON "order" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.held_parcel.escalate' AND melarc.hub_scope_mode() = 'ALL'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "pickup_intake_escalation_read" ON "pickup_intake" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.held_parcel.escalate' AND melarc.hub_scope_mode() = 'ALL'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "pickup_request_escalation_read" ON "pickup_request" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.held_parcel.escalate' AND melarc.hub_scope_mode() = 'ALL'
    ELSE false
  END
);
--> statement-breakpoint
-- THE VENDOR THE LEASED ENVELOPE NAMES: the organisation of the envelope of a notice to the vendor's business contact (the text and the email), and of no other envelope. It is asked of a function that is run only for the lane
-- (never inlined, so that the policy names no table the roles that read an organisation cannot read), as `melarc.outbox_recipient_order` is for the order of a payer's notice (migration 0131): a function a policy names
-- needs its grant for every role that reads the table, whether or not the policy's branch is the one that runs.
CREATE FUNCTION melarc.outbox_escalation_vendor() RETURNS uuid LANGUAGE plpgsql STABLE AS $$
DECLARE
  found_vendor uuid;
BEGIN
  SELECT x.vendor_organization_id INTO found_vendor
    FROM public.outbox AS x
   WHERE x.id = melarc.outbox_id()
     AND x.event_type IN ('vendor.held_parcel.escalated_sms', 'vendor.held_parcel.escalated_email');
  RETURN found_vendor;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.outbox_escalation_vendor() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.outbox_escalation_vendor() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.outbox_escalation_vendor() TO melarc_api_runtime, melarc_worker_runtime, melarc_provisioning;
--> statement-breakpoint
-- The organisation, for the escalation (its business contact, read as the owner by the function that records the notices, which selects the organisation of the one item it has just escalated) and for the lane (the one
-- organisation the leased envelope of a notice to the vendor names, read as the owner inside `melarc.notification_escalation_notice`). **This policy names no other table either**: the policy of the holds names the organisation, so a
-- policy here that named the holds would be a cycle. **The business contact is a place for a business notice and never for a code or a credential**: the handshake's number is still the credential's own (migration 0073, F-23).
CREATE POLICY "vendor_organization_escalation_read" ON "vendor_organization" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.held_parcel.escalate' AND melarc.hub_scope_mode() = 'ALL'
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'notification' AND current_user = 'melarc_owner' AND "vendor_organization"."id" = melarc.outbox_escalation_vendor()
    ELSE false
  END
);
--> statement-breakpoint
-- THE ORDER OF THE RECIPIENT'S NOTICE, as 0131 restated for the four events of a payer's notice: the order the leased envelope names, now also for the envelope of the recipient's notice of an escalation. The vendor's two
-- notices read no order (the code is in their envelopes), so their envelopes name none here.
CREATE OR REPLACE FUNCTION melarc.outbox_recipient_order() RETURNS uuid LANGUAGE plpgsql STABLE AS $$
DECLARE
  found_order uuid;
BEGIN
  SELECT nullif(x.payload ->> 'order', '')::uuid INTO found_order
    FROM public.outbox AS x
   WHERE x.id = melarc.outbox_id()
     AND x.event_type IN ('order.terms.repriced', 'order.terms.recipient_repriced', 'order.payer.sender_changed', 'order.payer.recipient_changed', 'vendor.held_parcel.escalated_recipient');
  RETURN found_order;
END
$$;
--> statement-breakpoint
-- THE NOTICES OF AN ESCALATION, written by the act that escalates a held item, in its transaction (29.6: the vendor's contact is always notified of an escalation, and the recipient also where a delivery attempt had already started).
-- Staff under `vendor.held_parcel.escalate` only, for the item **the caller has just escalated** (escalated by the caller in this very transaction), and for no other. It reads, as the owner, the order and the organisation,
-- and writes:
--   * one envelope for the vendor's business contact: a text where its business phone is a number a text can go to, otherwise an email where its business email is an address, and **phone first where both are registered**
--     (a text is the approved transactional channel and the one a real provider can carry now); and
--   * one envelope for the recipient, only where a delivery attempt had already started (the order has gone out for delivery, was tried and failed, waits for another attempt or is with a carrier, or has counted an attempt).
-- **A notice that is part of the rule and cannot be recorded refuses the escalation** (`NOTIFICATION_FAILED`: `vendor_no_contact`, a vendor with no phone and no email that a notice can go to; `recipient_no_number`, a recipient
-- who must be told and has no number a text can go to; `notice_not_recorded`, any refusal of the outbox's guards), so that nothing is changed. It answers what it recorded (the channel of the vendor's notice and whether the recipient
-- was told: no number, no address and no wording), for the audit event of the escalation. It changes no order, price or obligation and promises no return, claim or refund.
CREATE FUNCTION melarc.record_escalation_notices(p_hold uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  escalated record;
  ord record;
  contact record;
  vendor_event text;
  started boolean;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'vendor.held_parcel.escalate' THEN
    RAISE EXCEPTION 'the notices of an escalation are recorded by the act that escalates a held item, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_hold IS NULL THEN
    RAISE EXCEPTION 'the notices are recorded for one held item' USING ERRCODE = '22023';
  END IF;
  -- The item the caller has just escalated, in this very transaction: no other item is noticed.
  SELECT h.id, h.order_id, h.vendor_organization_id INTO escalated
    FROM public.vendor_suspension_hold AS h
   WHERE h.id = p_hold AND h.state = 'AUTHORIZED_EXCEPTION_DISPOSITION'
     AND h.decided_by = melarc.current_principal_id() AND h.decided_at = pg_catalog.transaction_timestamp();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the item is not one the caller has just escalated' USING ERRCODE = '42501';
  END IF;
  SELECT o.id, o.code, o.fulfilment_state, o.delivery_attempt_count, o.recipient ->> 'phone' AS recipient_phone, i.pickup_request_id, i.responsible_hub_id AS intake_hub
    INTO ord
    FROM public."order" AS o JOIN public.pickup_intake AS i ON i.id = o.pickup_intake_id
   WHERE o.id = escalated.order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the order of the item is not one the caller may read for its escalation' USING ERRCODE = '42501';
  END IF;
  SELECT v.contact_phone, v.contact_email INTO contact FROM public.vendor_organization AS v WHERE v.id = escalated.vendor_organization_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the organisation of the item is not one the caller may read for its escalation' USING ERRCODE = '42501';
  END IF;
  -- The vendor's business contact: a text to a business phone that is a number a text can go to, otherwise an email to a business email that is an address.
  vendor_event := CASE
    WHEN coalesce(contact.contact_phone, '') ~ '^\+[1-9][0-9]{7,14}$' THEN 'vendor.held_parcel.escalated_sms'
    WHEN pg_catalog.length(coalesce(contact.contact_email, '')) BETWEEN 3 AND 254 AND contact.contact_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN 'vendor.held_parcel.escalated_email'
  END;
  IF vendor_event IS NULL THEN
    RAISE EXCEPTION 'the vendor has no business contact a notice can go to, so the notice that is part of the rule cannot be recorded' USING ERRCODE = '23514', DETAIL = 'reason=NOTIFICATION_FAILED', HINT = 'rule=vendor_no_contact';
  END IF;
  -- A delivery attempt had already started: the order has gone out for delivery, was tried and failed, waits for another attempt or is with a carrier, or has counted an attempt.
  started := ord.delivery_attempt_count > 0
             OR ord.fulfilment_state IN ('OUT_FOR_DELIVERY', 'ATTEMPT_FAILED', 'AT_HUB_AFTER_FAILURE', 'READY_FOR_REATTEMPT', 'HANDED_TO_CARRIER');
  IF started AND coalesce(ord.recipient_phone, '') !~ '^\+[1-9][0-9]{7,14}$' THEN
    RAISE EXCEPTION 'the recipient who must be told has no number a text can go to, so the notice that is part of the rule cannot be recorded' USING ERRCODE = '23514', DETAIL = 'reason=NOTIFICATION_FAILED', HINT = 'rule=recipient_no_number';
  END IF;
  BEGIN
    INSERT INTO public.outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type, originating_principal_id, operation_id, correlation_id, payload)
    VALUES (pg_catalog.uuidv7(), vendor_event, 'PICKUP_REQUEST', ord.pickup_request_id, ord.intake_hub, escalated.vendor_organization_id, 'STAFF', melarc.current_principal_id(), 'escalateHeldParcel',
            pg_catalog.current_setting('melarc.correlation_id', true),
            pg_catalog.jsonb_build_object('hold', escalated.id, 'order', ord.id, 'order_code', ord.code));
    IF started THEN
      INSERT INTO public.outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type, originating_principal_id, operation_id, correlation_id, payload)
      VALUES (pg_catalog.uuidv7(), 'vendor.held_parcel.escalated_recipient', 'PICKUP_REQUEST', ord.pickup_request_id, ord.intake_hub, escalated.vendor_organization_id, 'STAFF', melarc.current_principal_id(), 'escalateHeldParcel',
              pg_catalog.current_setting('melarc.correlation_id', true),
              pg_catalog.jsonb_build_object('hold', escalated.id, 'order', ord.id, 'order_code', ord.code));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'a notice that this escalation needs could not be recorded, so nothing was changed' USING ERRCODE = '23514', DETAIL = 'reason=NOTIFICATION_FAILED', HINT = 'rule=notice_not_recorded';
  END;
  -- What was recorded, for the audit event of the escalation: the channel of the vendor's notice and whether the recipient was told. No number, no address and no wording.
  RETURN pg_catalog.jsonb_build_object('vendor', CASE vendor_event WHEN 'vendor.held_parcel.escalated_sms' THEN 'SMS' ELSE 'EMAIL' END, 'recipient', started);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.record_escalation_notices(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.record_escalation_notices(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.record_escalation_notices(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- WHAT A NOTICE OF AN ESCALATION IS MADE FROM: the destination of the leased envelope's notice (the vendor's business phone for the text, its business email for the email, the recipient's number for the recipient's text) and the
-- code of the order, for the envelope the lane is working on and for no other. Nothing for an envelope of another event, for a worker that is not the notification lane, or for a record that is not the one named. The lane holds the
-- destination in memory only, and the notification keeps a masked hint and a digest of it, never the destination.
CREATE FUNCTION melarc.notification_escalation_notice() RETURNS TABLE (destination text, order_code text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  envelope jsonb;
  event text;
BEGIN
  IF melarc.principal_type() <> 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'notification' THEN
    RAISE EXCEPTION 'the destination of an escalation notice is read by the notification lane, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF melarc.outbox_id() IS NULL OR melarc.outbox_aggregate_id() IS NULL THEN
    RAISE EXCEPTION 'the notice is made for the envelope the lane is working on' USING ERRCODE = '42501';
  END IF;
  SELECT x.payload, x.event_type INTO envelope, event FROM public.outbox AS x
   WHERE x.id = melarc.outbox_id()
     AND x.event_type IN ('vendor.held_parcel.escalated_sms', 'vendor.held_parcel.escalated_email', 'vendor.held_parcel.escalated_recipient');
  IF envelope IS NULL OR coalesce(envelope ->> 'order_code', '') !~ '^[A-Z0-9][A-Z0-9-]{2,39}$' THEN
    RETURN;
  END IF;
  IF event = 'vendor.held_parcel.escalated_recipient' THEN
    -- The policy shows the one order the envelope names: more than one row, or none, is no notice.
    IF (SELECT pg_catalog.count(*) FROM public."order" AS o) <> 1 THEN
      RETURN;
    END IF;
    RETURN QUERY SELECT o.recipient ->> 'phone', o.code FROM public."order" AS o;
  ELSE
    IF (SELECT pg_catalog.count(*) FROM public.vendor_organization AS v) <> 1 THEN
      RETURN;
    END IF;
    RETURN QUERY SELECT CASE event WHEN 'vendor.held_parcel.escalated_sms' THEN v.contact_phone ELSE v.contact_email END, envelope ->> 'order_code' FROM public.vendor_organization AS v;
  END IF;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.notification_escalation_notice() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.notification_escalation_notice() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.notification_escalation_notice() TO melarc_worker_cap_notification;
