-- A DEARER CHANGE RESTS ON WHAT ITS PAYER AGREED (SLICE-002, the owner's decisions 1 and 7 of 22 December 2026). The approval of a change that raises what a payer pays asked for that payer's agreement only where a call, a day
-- or a waiting request was behind the change (melarc.behind_a_call, 0259; the blocker returned nothing at its first line otherwise): an officer's own correction, with none of them, could raise the recipient's share or the
-- Vendor's with nothing agreed (recorded as built in consent-declined-request.db.test.ts and asked of the owner since Batch 13). The owner ruled that each payer whose share rises agrees to it, whatever the change is behind.
--   * THE EXCEPTION IS REMOVED. melarc.change_consent_blocker asks, for each payer whose own share rises, for that payer's agreement: the Vendor's consent as it has always been given (named at the decision, with its channel and who
--     gave it), the recipient's as one of two evidences that stand for exactly this change (below). A share that is unchanged or reduced asks for nothing. melarc.behind_a_call and the link of a change to the request it was asked
--     beside (governing_request_id) stay: they tell the follow-up call (0260) and why an agreement of an earlier request does not stand (DECLINED), and free nothing.
--   * THE EVIDENCE OF AN OFFICER (order_terms_agreement, written by melarc.record_terms_agreement): where no call carries the recipient's agreement, an authorised officer who received it by phone or on WhatsApp records it for THAT
--     change: the recipient (who agreed, and as what), the amount, the channel as it was (a phone call is never a WhatsApp message), the authenticated officer, the database's time, the version of the facts in force and the digest
--     of the terms the checker reviews. It is financial consent only: no call, no attempt and no confirmation of the delivery is made or implied (the delivery's own call and code are as they were).
--   * ONE ANSWER TO "WHICH AGREEMENT STANDS" (melarc.agreement_standing): the call's agreement of 0259 (the recipient's own word, to exactly this amount, day and place, about the facts in force) or the officer's record for this change,
--     this amount and these facts. The blocker, the checker's facts and the follow-up of 0260 all ask it, so that the approval, what the checker is told and the reachable next step cannot part.
--   * SEPARATION: the officer who decides a change is not the one who recorded the agreement it rests on, whether on a call (the officer who made the call that carries it) or by the officer's record, unless a Platform Admin (the
--     guard, for every writer), beside the maker-checker rule, which stays as it was.
--   * A LATER MATERIAL CHANGE needs the agreement again: a record is for one change (its terms never move), one amount and one version of the recipient's facts; a version that moved, and a refusal or a dispute of the price said
--     after the agreement (a call's or an officer's), end its standing, and the officer then records another. The one that stands is the latest that nothing has overtaken.
--   * RECORDING WAITS FOR WHOEVER HOLDS THE ORDER (melarc.lock_change_for_agreement): the record takes the change's lock and then the order's before it reads the facts, so that a refusal, a decision or another record
--     committed while it waited is seen, and one agreement stands (the table has no unique constraint: what stands is judged, and a refusal ends it).
-- Restated from the LAST definitions: the guard from 0257, the blocker and the facts from 0259, the follow-up from 0260 and the names of a change from 0129.
-- THE TABLE (generated from src/dispatch/order-terms-agreement.schema.ts).
CREATE TABLE "order_terms_agreement" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"change_id" uuid NOT NULL,
	"agreed_by" text DEFAULT 'RECIPIENT' NOT NULL,
	"channel" text NOT NULL,
	"recipient_amount_minor" bigint NOT NULL,
	"base_version_id" uuid,
	"terms_digest" text NOT NULL,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_terms_agreement_payer_closed" CHECK ("order_terms_agreement"."agreed_by" IN ('RECIPIENT')),
	CONSTRAINT "order_terms_agreement_channel_closed" CHECK ("order_terms_agreement"."channel" IN ('PHONE_CALL', 'WHATSAPP')),
	CONSTRAINT "order_terms_agreement_amount" CHECK ("order_terms_agreement"."recipient_amount_minor" > 0)
);
--> statement-breakpoint
ALTER TABLE "order_terms_agreement" ADD CONSTRAINT "order_terms_agreement_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_terms_agreement" ADD CONSTRAINT "order_terms_agreement_change_fkey" FOREIGN KEY ("change_id") REFERENCES "public"."order_terms_change"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_terms_agreement" ADD CONSTRAINT "order_terms_agreement_base_version_fkey" FOREIGN KEY ("base_version_id","order_id") REFERENCES "public"."recipient_contact_version"("id","order_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_terms_agreement_change_idx" ON "order_terms_agreement" USING btree ("change_id","recorded_at");
--> statement-breakpoint
ALTER TABLE "order_terms_agreement" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "order_terms_agreement" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "order_terms_agreement" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- No login holds a grant on it: the functions below run as the owner under the planning capability, and every policy that admits it names the owner. Nothing updates or removes a record (no policy for it, and the guard says so).
CREATE POLICY "order_terms_agreement_system_delivery_plan_read" ON "order_terms_agreement" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "order_terms_agreement_system_delivery_plan_record" ON "order_terms_agreement" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- WHICH AGREEMENT OF THE RECIPIENT STANDS FOR EXACTLY THIS CHANGE: the one answer the blocker, the checker's facts and the follow-up share. The agreement a call carries (melarc.consenting_agreement, 0259: the recipient's own
-- word, to this amount, day and place, about the facts in force) or, where no call carries one, the record an officer made for this change (this change, this amount, the facts in force): the latest that nothing has overtaken.
-- **Either ends where the recipient refused, or disputed the price, after it was given** (RECIPIENT_DECLINED, FEE_DISPUTED, ORDER_DENIED on a call that was not superseded): the recipient who agreed and then refused has not agreed now.
-- It also says who made it: the staff member who made the call that carries it, or who recorded it (never the rider, who is no staff member), which the change's guard holds to the separation of duties. Nothing where neither stands.
CREATE FUNCTION melarc.agreement_standing(p_order uuid, p_day date, p_location jsonb, p_recipient_after bigint, p_change uuid)
RETURNS TABLE (out_source text, out_agreed_by text, out_amount_minor bigint, out_day date, out_channel text, out_made_by uuid, out_made_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  call_agreement uuid;
  in_force public.recipient_contact_version%ROWTYPE;
  found_source text;
  found_by text;
  found_amount bigint;
  found_day date;
  found_channel text;
  found_maker uuid;
  found_at timestamptz;
BEGIN
  -- The call's agreement asks for its own context and restores it.
  call_agreement := melarc.consenting_agreement(p_order, p_day, p_location, p_recipient_after);
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  IF call_agreement IS NOT NULL THEN
    SELECT 'CALL', g.agreed_by, g.recipient_amount_minor, g.service_date, NULL::text, CASE WHEN x.performed_by_actor_type = 'OPS' THEN x.performed_by END, g.recorded_at
      INTO found_source, found_by, found_amount, found_day, found_channel, found_maker, found_at
      FROM public.recipient_agreement AS g
      JOIN public.recipient_contact_attempt AS x ON x.id = g.attempt_id
     WHERE g.id = call_agreement
       AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS z
                        WHERE z.order_id = p_order AND NOT z.superseded AND z.reason_snapshot ->> 'reason_code' IN ('RECIPIENT_DECLINED', 'FEE_DISPUTED', 'ORDER_DENIED')
                          AND z.performed_at > x.performed_at);
  END IF;
  IF found_source IS NULL AND p_change IS NOT NULL THEN
    SELECT v.* INTO in_force FROM public.recipient_contact_version AS v WHERE v.order_id = p_order ORDER BY v.generation DESC LIMIT 1;
    SELECT 'RECORDED', e.agreed_by, e.recipient_amount_minor, coalesce(p_day, in_force.committed_date), e.channel, e.recorded_by, e.recorded_at
      INTO found_source, found_by, found_amount, found_day, found_channel, found_maker, found_at
      FROM public.order_terms_agreement AS e
     WHERE e.change_id = p_change AND e.order_id = p_order AND e.recipient_amount_minor = p_recipient_after AND e.base_version_id IS NOT DISTINCT FROM in_force.id
       AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS z
                        WHERE z.order_id = p_order AND NOT z.superseded AND z.reason_snapshot ->> 'reason_code' IN ('RECIPIENT_DECLINED', 'FEE_DISPUTED', 'ORDER_DENIED')
                          AND z.performed_at > e.recorded_at)
     ORDER BY e.recorded_at DESC, e.id DESC LIMIT 1;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF found_source IS NOT NULL THEN
    RETURN QUERY SELECT found_source, found_by, found_amount, found_day, found_channel, found_maker, found_at;
  END IF;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.agreement_standing(uuid, date, jsonb, bigint, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.agreement_standing(uuid, date, jsonb, bigint, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.agreement_standing(uuid, date, jsonb, bigint, uuid) TO melarc_owner;
--> statement-breakpoint
-- THE GUARD OF A RECORD, for every writer: it is for a repricing that waits and whose recipient's share rises, for exactly that share, about the facts in force and the order as the change was asked on, by the officer the session
-- names, at the database's own time; it is never changed or removed.
CREATE FUNCTION melarc.order_terms_agreement_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  chg public.order_terms_change%ROWTYPE;
  ord public."order"%ROWTYPE;
  in_force public.recipient_contact_version%ROWTYPE;
  before_amount bigint;
  after_amount bigint;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'the record of what a payer agreed to is kept as it was and never removed' USING ERRCODE = '23514';
  END IF;
  SELECT c.* INTO chg FROM public.order_terms_change AS c WHERE c.id = NEW.change_id;
  IF NOT FOUND OR chg.order_id <> NEW.order_id OR chg.responsible_hub_id <> NEW.responsible_hub_id THEN
    RAISE EXCEPTION 'an agreement is recorded for a change of the order it names' USING ERRCODE = '23514';
  END IF;
  IF chg.kind <> 'REPRICE' THEN
    RAISE EXCEPTION 'a route that keeps the price changes no portion and asks for no agreement' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=agreement_not_needed';
  END IF;
  IF chg.state <> 'REQUESTED' THEN
    RAISE EXCEPTION 'a change that is decided takes no agreement' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_decided';
  END IF;
  SELECT o.* INTO ord FROM public."order" AS o WHERE o.id = NEW.order_id;
  IF NOT FOUND OR ord.version IS DISTINCT FROM chg.order_version THEN
    RAISE EXCEPTION 'the order has changed since the change was requested' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=stale';
  END IF;
  before_amount := coalesce((ord.payer_allocation ->> 'recipient_minor')::bigint, 0);
  after_amount := coalesce((chg.proposed_terms #>> '{payer_allocation,recipient_minor}')::bigint, 0);
  IF after_amount <= before_amount THEN
    RAISE EXCEPTION 'the recipient''s share does not rise, so no agreement is asked' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=agreement_not_needed';
  END IF;
  IF NEW.recipient_amount_minor IS DISTINCT FROM after_amount THEN
    RAISE EXCEPTION 'the amount agreed is the recipient''s own share the change proposes' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=amount';
  END IF;
  IF NEW.terms_digest IS DISTINCT FROM chg.terms_digest THEN
    RAISE EXCEPTION 'an agreement names the terms of the change it is recorded for' USING ERRCODE = '23514';
  END IF;
  SELECT v.* INTO in_force FROM public.recipient_contact_version AS v WHERE v.order_id = NEW.order_id ORDER BY v.generation DESC LIMIT 1;
  IF NEW.base_version_id IS DISTINCT FROM in_force.id THEN
    RAISE EXCEPTION 'the facts of the order have changed since the change was read' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=stale';
  END IF;
  IF NEW.recorded_by IS DISTINCT FROM melarc.current_principal_id() THEN
    RAISE EXCEPTION 'an agreement is recorded in the name of the officer who records it' USING ERRCODE = '23514';
  END IF;
  NEW.recorded_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.order_terms_agreement_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.order_terms_agreement_guard() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.order_terms_agreement_guard() TO melarc_owner;
--> statement-breakpoint
CREATE TRIGGER "order_terms_agreement_guard" BEFORE INSERT OR UPDATE OR DELETE ON "order_terms_agreement"
  FOR EACH ROW EXECUTE FUNCTION melarc.order_terms_agreement_guard();
--> statement-breakpoint
-- THE LOCK OF A RECORD, taken before anything the record rests on is read. A record is made against the facts an officer was shown, and those facts are changed by the calls that hold the order (a refusal of the price, a new
-- day, a new number) and by the decision, which holds the change and then the order. Taking the change's lock and then the order's, in the order the decision takes them (its change, its run, its order: the record needs no
-- run), makes a record wait for whoever holds either and read everything after they are released: a refusal that was committed while it waited is seen (the change is then told as not current), a record made meanwhile is
-- found standing, and a decision made meanwhile is told. It takes no lock the decision does not take before it, so the two never wait for each other, and a call, which takes the run and the order and never the change, waits for
-- it at the order alone. The policy admits THE LOCK of the officer who may ask for a repricing, for the hubs of their grant, and nothing that changes a row (its WITH CHECK admits nobody): the table is changed only by the
-- request and the decision, as before.
CREATE POLICY "order_terms_change_agreement_lock" ON "order_terms_change" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner'
      AND coalesce(current_setting('melarc.authorization_key', true), '') = 'pricing.reprice.request'
      AND (melarc.hub_scope_mode() = 'ALL' OR "order_terms_change"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN false
    ELSE false
  END
);
--> statement-breakpoint
CREATE FUNCTION melarc.lock_change_for_agreement(p_change uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  act_key text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  held_order uuid;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' OR act_key <> 'pricing.reprice.request' THEN
    RAISE EXCEPTION 'an agreement to a dearer change is recorded by the officer who may ask for a repricing' USING ERRCODE = '42501';
  END IF;
  SELECT c.order_id INTO held_order FROM public.order_terms_change AS c WHERE c.id = p_change FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  PERFORM 1 FROM public."order" AS o WHERE o.id = held_order FOR UPDATE;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN true;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.lock_change_for_agreement(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.lock_change_for_agreement(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.lock_change_for_agreement(uuid) TO melarc_owner;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.lock_change_for_agreement(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE ONE WRITER OF A RECORD: the officer who may ask for a repricing, for a change of the hubs of their grant that waits, once for the facts in force. The rest is the guard's.
CREATE FUNCTION melarc.record_terms_agreement(p_change uuid, p_channel text, p_amount bigint)
RETURNS TABLE (out_id uuid, out_recorded_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  act_key text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  recorder uuid := melarc.current_principal_id();
  chg public.order_terms_change%ROWTYPE;
  in_force public.recipient_contact_version%ROWTYPE;
  made uuid := pg_catalog.uuidv7();
  stamp timestamptz;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' OR act_key <> 'pricing.reprice.request' THEN
    RAISE EXCEPTION 'an agreement to a dearer change is recorded by the officer who may ask for a repricing' USING ERRCODE = '42501';
  END IF;
  -- The change's lock and then the order's, before anything is read (the lock function says why); every statement below reads what was committed while this one waited.
  IF NOT melarc.lock_change_for_agreement(p_change) THEN
    RAISE EXCEPTION 'there is no such change in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT c.* INTO chg FROM public.order_terms_change AS c WHERE c.id = p_change;
  IF NOT FOUND OR NOT (melarc.hub_scope_mode() = 'ALL' OR chg.responsible_hub_id = ANY (melarc.authorized_hub_ids())) THEN
    RAISE EXCEPTION 'there is no such change in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  SELECT v.* INTO in_force FROM public.recipient_contact_version AS v WHERE v.order_id = chg.order_id ORDER BY v.generation DESC LIMIT 1;
  -- An agreement that already stands for this change (a call's, or a record that nothing has overtaken) is not recorded again: a version that moved, or a refusal or a dispute said since, ended the one that stood, and
  -- another may then be recorded. (A facts version is NULL for an order whose confirmation is not opened yet.)
  IF EXISTS (SELECT 1 FROM melarc.agreement_standing(chg.order_id, chg.new_committed_date, chg.proposed_location, (chg.proposed_terms #>> '{payer_allocation,recipient_minor}')::bigint, chg.id)) THEN
    RAISE EXCEPTION 'an agreement already stands for this change and the facts in force' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=agreement_recorded';
  END IF;
  INSERT INTO public.order_terms_agreement (id, order_id, responsible_hub_id, change_id, agreed_by, channel, recipient_amount_minor, base_version_id, terms_digest, recorded_by)
  VALUES (made, chg.order_id, chg.responsible_hub_id, chg.id, 'RECIPIENT', p_channel, p_amount, in_force.id, chg.terms_digest, recorder)
  RETURNING recorded_at INTO stamp;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT made, stamp;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.record_terms_agreement(uuid, text, bigint) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.record_terms_agreement(uuid, text, bigint) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.record_terms_agreement(uuid, text, bigint) TO melarc_owner;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.record_terms_agreement(uuid, text, bigint) TO melarc_api_runtime;
--> statement-breakpoint
-- THE BLOCKER, rewritten: each payer whose OWN share rises agrees to it, whatever the change is behind (the owner's decision 1). The Vendor's consent is as it has always been given (named at the decision, with its channel and who
-- gave it); the recipient's is the agreement that stands for exactly this change (melarc.agreement_standing). A share that is unchanged or reduced asks for nothing. The ninth argument is now the change, which the record of an
-- officer is for.
DROP FUNCTION melarc.change_consent_blocker(uuid, date, jsonb, bigint, bigint, bigint, bigint, jsonb, boolean);
--> statement-breakpoint
CREATE FUNCTION melarc.change_consent_blocker(p_order uuid, p_day date, p_location jsonb, p_sender_before bigint, p_sender_after bigint, p_recipient_before bigint, p_recipient_after bigint, p_consent jsonb, p_change uuid DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF coalesce(p_sender_after, 0) > coalesce(p_sender_before, 0)
     AND (p_consent IS NULL OR pg_catalog.jsonb_typeof(p_consent) <> 'object' OR coalesce(pg_catalog.btrim(p_consent ->> 'given_by'), '') = ''
          OR coalesce(p_consent ->> 'channel', '') NOT IN ('PORTAL', 'PHONE', 'WHATSAPP', 'SMS')) THEN
    RETURN 'vendor_consent_required';
  END IF;
  IF coalesce(p_recipient_after, 0) > coalesce(p_recipient_before, 0)
     AND NOT EXISTS (SELECT 1 FROM melarc.agreement_standing(p_order, p_day, p_location, p_recipient_after, p_change)) THEN
    RETURN 'recipient_agreement_required';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.change_consent_blocker(uuid, date, jsonb, bigint, bigint, bigint, bigint, jsonb, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.change_consent_blocker(uuid, date, jsonb, bigint, bigint, bigint, bigint, jsonb, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.change_consent_blocker(uuid, date, jsonb, bigint, bigint, bigint, bigint, jsonb, uuid) TO melarc_owner;
--> statement-breakpoint
-- THE GUARD OF A CHANGE OF TERMS, restated from 0257 (its last definition): the blocker is given the change, and the one who decides is not the one who recorded the agreement.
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
    -- THE REQUEST THAT WAITED when this change was asked (Batch 14's repairs): the order's request for a place that Ops had not answered, remembered. It no longer decides whether a payer's agreement is asked (each payer
    -- whose share rises agrees to it, whatever the change is behind: the owner's decision 1 of 22 December 2026); it tells the checker why an earlier call's agreement does not stand (DECLINED) and the follow-up call (0260) which
    -- call the change is behind. The guard writes it for every writer, whatever a writer gave.
    NEW.governing_request_id := melarc.live_location_request(NEW.order_id);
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
    -- THE CONSENT AND THE AGREEMENT a rise needs, of each payer whose OWN share rises, whatever the change is behind (a call, a day, a request, or nothing but an officer's own correction: the owner's decision 1 of 22 December 2026).
    IF OLD.kind = 'REPRICE' THEN
      blocker := melarc.change_consent_blocker(OLD.order_id, OLD.new_committed_date, OLD.proposed_location,
        (ord.payer_allocation ->> 'sender_minor')::bigint, (NEW.resulting_allocation ->> 'sender_minor')::bigint,
        (ord.payer_allocation ->> 'recipient_minor')::bigint, (NEW.resulting_allocation ->> 'recipient_minor')::bigint, NEW.vendor_consent,
        OLD.id);
      IF blocker IS NOT NULL THEN
        RAISE EXCEPTION 'a portion that grows is agreed by the one that pays it first' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=' || blocker;
      END IF;
      -- THE ONE WHO DECIDES IS NOT THE ONE WHO MADE THE AGREEMENT the approval rests on, unless a Platform Admin (the owner's decision 7): a checker cannot make the acceptance they approve on, whether they made the call that
      -- carries it or recorded it themselves.
      IF EXISTS (SELECT 1 FROM melarc.agreement_standing(OLD.order_id, OLD.new_committed_date, OLD.proposed_location, (NEW.resulting_allocation ->> 'recipient_minor')::bigint, OLD.id) AS s
                  WHERE s.out_made_by IS NOT DISTINCT FROM NEW.decided_by)
         AND NOT melarc.staff_holds_at_tier_p(NEW.decided_by, 'pricing.reprice.approve') THEN
        RAISE EXCEPTION 'the approver of a change is not the officer who made the agreement it rests on, unless a Platform Admin' USING ERRCODE = '23514', DETAIL = 'reason=SELF_APPROVAL_FORBIDDEN', HINT = 'rule=agreement_self_recorded';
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
-- THE FACTS OF A DECISION, rebuilt from 0259: there is no NOT_ASKED any more (a rise needs an agreement whatever the change is behind), and where the agreement an officer recorded stands it is told with its channel, who recorded
-- it and when.
DROP FUNCTION melarc.terms_change_decision_facts(uuid);
--> statement-breakpoint
CREATE FUNCTION melarc.terms_change_decision_facts(p_change uuid)
RETURNS TABLE (out_original_promise date, out_last_new_day date, out_last_new_day_unknown text, out_draft_code text, out_draft_day date, out_draft_state text, out_agreement text, out_agreed_by text, out_agreed_amount_minor bigint, out_agreed_day date, out_agreed_channel text, out_recorded_by uuid, out_recorded_at timestamptz, out_digest text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  act_key text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  chg public.order_terms_change%ROWTYPE;
  ord public."order"%ROWTYPE;
  now_version public.recipient_contact_version%ROWTYPE;
  original date;
  limit_day date;
  limit_unknown text;
  stop_code text;
  stop_day date;
  stop_state text;
  before_amount bigint;
  after_amount bigint;
  asked_place text;
  asked_day date;
  standing_source text;
  verdict text;
  by_whom text;
  told_amount bigint;
  told_day date;
  told_channel text;
  told_recorder uuid;
  told_at timestamptz;
  refused boolean := false;
  disputed boolean := false;
  vendor_held boolean;
  parcel_held boolean;
  dispute_held boolean;
  held_through date;
  held boolean := false;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR act_key NOT IN ('pricing.correction.create', 'pricing.correction.approve', 'hub.intake.itemize', 'pricing.reprice.request', 'pricing.reprice.approve') THEN
    RAISE EXCEPTION 'the facts of a decision are read by the officers who make and decide changes of terms' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT c.* INTO chg FROM public.order_terms_change AS c WHERE c.id = p_change;
  -- Only a change that waits for a decision has facts, only for the officer's hubs (the key this read runs under reaches the change's hub), and only by a key of the change's own kind or the key of the detail read.
  IF NOT FOUND OR chg.state <> 'REQUESTED'
     OR act_key <> ALL (CASE chg.kind WHEN 'REPRICE' THEN ARRAY['pricing.correction.create', 'pricing.reprice.request', 'pricing.reprice.approve']
                                      ELSE ARRAY['pricing.correction.create', 'hub.intake.itemize', 'pricing.correction.approve'] END) THEN
    -- (act_key <> ALL: no key of the kind is the key held)
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN;
  END IF;
  IF NOT (melarc.hub_scope_mode() = 'ALL' OR chg.responsible_hub_id = ANY (melarc.authorized_hub_ids())) THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN;
  END IF;
  SELECT o.* INTO ord FROM public."order" AS o WHERE o.id = chg.order_id;
  SELECT x.committed_date INTO original FROM public.delivery_commitment AS x WHERE x.order_id = chg.order_id AND x.sequence = 1;
  SELECT l.out_limit, l.out_unknown INTO limit_day, limit_unknown FROM melarc.reschedule_limit(chg.order_id) AS l;
  SELECT r.code, r.service_date, r.state INTO stop_code, stop_day, stop_state
    FROM public.delivery_stop AS s JOIN public.delivery_run AS r ON r.id = s.delivery_run_id
   WHERE s.order_id = chg.order_id AND s.released_at IS NULL AND s.state <> 'SKIPPED' LIMIT 1;
  SELECT r.vendor_held, r.parcel_held, r.dispute_held, r.held_through INTO vendor_held, parcel_held, dispute_held, held_through
    FROM melarc.delivery_order_rows(ARRAY[chg.order_id]) AS r;
  held := coalesce(melarc.order_planning_held(coalesce(vendor_held, false), coalesce(parcel_held, false), coalesce(dispute_held, false), held_through, melarc.accra_today()), false);
  -- The recipient's agreement as the approval would find it now (only the recipient's part: the sender's consent is never asked of this).
  before_amount := coalesce((ord.payer_allocation ->> 'recipient_minor')::bigint, 0);
  after_amount := coalesce((chg.proposed_terms #>> '{payer_allocation,recipient_minor}')::bigint, 0);
  IF chg.kind <> 'REPRICE' OR after_amount <= before_amount THEN
    verdict := 'NOT_NEEDED';
  ELSE
    -- The agreement that stands for exactly this change, from the same answer the approval asks (a call's, or the record an officer made).
    SELECT s.out_source, s.out_agreed_by, s.out_amount_minor, s.out_day, s.out_channel, s.out_made_by, s.out_made_at
      INTO standing_source, by_whom, told_amount, told_day, told_channel, told_recorder, told_at
      FROM melarc.agreement_standing(chg.order_id, chg.new_committed_date, chg.proposed_location, after_amount, chg.id) AS s;
    SELECT v.* INTO now_version FROM public.recipient_contact_version AS v WHERE v.order_id = chg.order_id ORDER BY v.generation DESC LIMIT 1;
    asked_place := melarc.place_key(chg.proposed_location ->> 'address');
    asked_day := coalesce(chg.new_committed_date, now_version.committed_date);
    IF standing_source IS NOT NULL THEN
      verdict := 'GIVEN';
    ELSE
      SELECT e.refused INTO refused FROM melarc.hold_episode(chg.order_id) AS e;
      disputed := EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS a
                           WHERE a.order_id = chg.order_id AND NOT a.superseded AND a.reason_snapshot ->> 'reason_code' = 'FEE_DISPUTED'
                             AND NOT EXISTS (SELECT 1 FROM public.recipient_dispute_resolution AS x WHERE x.attempt_id = a.id));
      IF coalesce(refused, false) OR disputed THEN
        verdict := 'PRICE_REFUSED';
      ELSIF NOT EXISTS (SELECT 1 FROM public.location_change_request AS r WHERE r.order_id = chg.order_id AND r.decision IS NULL)
            AND EXISTS (SELECT 1 FROM public.location_change_request AS q
                         WHERE q.order_id = chg.order_id AND q.decision = 'DECLINED' AND (q.id = chg.governing_request_id OR melarc.place_key(q.requested_location ->> 'address') = asked_place)) THEN
        verdict := 'DECLINED';
      ELSE
        -- A receiver the recipient named proposed this place for this day: what was recorded of it (never an amount that was not).
        SELECT g.agreed_by, g.recipient_amount_minor, g.service_date INTO by_whom, told_amount, told_day
          FROM public.recipient_agreement AS g
         WHERE g.order_id = chg.order_id AND g.agreed_by = 'DESIGNATED_RECEIVER' AND g.applied_version_id IS NULL AND g.base_version_id IS NOT DISTINCT FROM now_version.id
           AND g.service_date = asked_day
           AND melarc.place_key(g.destination ->> 'address') = CASE WHEN asked_place <> '' THEN asked_place ELSE melarc.place_key(now_version.destination ->> 'address') END
           AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS x JOIN public.location_change_request AS q ON q.id = x.location_change_request_id WHERE x.id = g.attempt_id AND q.decision = 'DECLINED')
         ORDER BY g.recorded_at DESC, g.id DESC LIMIT 1;
        verdict := CASE WHEN by_whom IS NOT NULL THEN 'SPOKEN_BY_RECEIVER' ELSE 'MISSING' END;
      END IF;
    END IF;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT original, limit_day, limit_unknown, stop_code, stop_day, stop_state, verdict,
                      CASE WHEN verdict IN ('GIVEN', 'SPOKEN_BY_RECEIVER') THEN by_whom END,
                      CASE WHEN verdict IN ('GIVEN', 'SPOKEN_BY_RECEIVER') THEN told_amount END,
                      CASE WHEN verdict IN ('GIVEN', 'SPOKEN_BY_RECEIVER') THEN told_day END,
                      CASE WHEN verdict = 'GIVEN' AND standing_source = 'RECORDED' THEN told_channel END,
                      CASE WHEN verdict = 'GIVEN' AND standing_source = 'RECORDED' THEN told_recorder END,
                      CASE WHEN verdict = 'GIVEN' AND standing_source = 'RECORDED' THEN told_at END,
                      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_object(
                        'original', original, 'limit', limit_day, 'unknown', limit_unknown, 'draft', pg_catalog.jsonb_build_array(stop_code, stop_day, stop_state),
                        'agreement', verdict, 'by', CASE WHEN verdict IN ('GIVEN', 'SPOKEN_BY_RECEIVER') THEN by_whom END,
                        'amount', CASE WHEN verdict IN ('GIVEN', 'SPOKEN_BY_RECEIVER') THEN told_amount END, 'day', CASE WHEN verdict IN ('GIVEN', 'SPOKEN_BY_RECEIVER') THEN told_day END,
                        'channel', CASE WHEN verdict = 'GIVEN' AND standing_source = 'RECORDED' THEN told_channel END, 'recorded_by', CASE WHEN verdict = 'GIVEN' AND standing_source = 'RECORDED' THEN told_recorder END,
                        'recorded_at', CASE WHEN verdict = 'GIVEN' AND standing_source = 'RECORDED' THEN told_at END, 'made_by', told_recorder, 'source', standing_source,
                        'held', held)::text, 'UTF8')), 'hex');
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.terms_change_decision_facts(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.terms_change_decision_facts(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.terms_change_decision_facts(uuid) TO melarc_owner;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.terms_change_decision_facts(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE FOLLOW-UP CALL, restated from 0260 (its last definition): an agreement that stands, a call's or the record of an officer, asks for no call.
CREATE OR REPLACE FUNCTION melarc.agreement_follow_up_of(p_order uuid)
RETURNS TABLE (out_change uuid, out_address text, out_landmark text, out_amount_minor bigint, out_service_date date, out_moves_day boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  act_key text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  ord public."order"%ROWTYPE;
  chg public.order_terms_change%ROWTYPE;
  now_version public.recipient_contact_version%ROWTYPE;
  held_state text;
  before_amount bigint;
  after_amount bigint;
BEGIN
  -- Judged as the read of the record is: staff who read dispatch or make calls, and a parcel of their hubs; anything else is told nothing.
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' OR act_key NOT IN ('dispatch.read', 'dispatch.recipient_confirmation.work') THEN
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.* INTO ord FROM public."order" AS o WHERE o.id = p_order;
  IF NOT FOUND OR NOT (melarc.hub_scope_mode() = 'ALL' OR ord.responsible_hub_id = ANY (melarc.authorized_hub_ids())) THEN
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN;
  END IF;
  SELECT c.state INTO held_state FROM public.recipient_confirmation AS c WHERE c.order_id = p_order;
  SELECT c.* INTO chg FROM public.order_terms_change AS c WHERE c.order_id = p_order AND c.state = 'REQUESTED' AND c.kind = 'REPRICE';
  IF held_state IS DISTINCT FROM 'DETAILS_CORRECTION_REQUIRED' OR NOT FOUND THEN
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN;
  END IF;
  before_amount := coalesce((ord.payer_allocation ->> 'recipient_minor')::bigint, 0);
  after_amount := coalesce((chg.proposed_terms #>> '{payer_allocation,recipient_minor}')::bigint, 0);
  IF after_amount <= before_amount
     OR NOT melarc.behind_a_call(p_order, chg.new_committed_date, chg.proposed_location, chg.governing_request_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM melarc.agreement_standing(p_order, chg.new_committed_date, chg.proposed_location, after_amount, chg.id))
     -- A place that waits is a request that waits at that place; a day that moves needs no request.
     OR (chg.new_committed_date IS NULL AND NOT EXISTS (SELECT 1 FROM public.location_change_request AS r
                                                         WHERE r.order_id = p_order AND r.decision IS NULL AND melarc.place_key(r.requested_location ->> 'address') = melarc.place_key(chg.proposed_location ->> 'address'))) THEN
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN;
  END IF;
  SELECT v.* INTO now_version FROM public.recipient_contact_version AS v WHERE v.order_id = p_order ORDER BY v.generation DESC LIMIT 1;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT chg.id, chg.proposed_location ->> 'address', nullif(chg.proposed_location ->> 'landmark', ''), after_amount, coalesce(chg.new_committed_date, now_version.committed_date), chg.new_committed_date IS NOT NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.agreement_follow_up_of(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.agreement_follow_up_of(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.agreement_follow_up_of(uuid) TO melarc_owner;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.agreement_follow_up_of(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE NAMES OF A CHANGE, restated from 0129 (its only definition): the officer who recorded an agreement is named beside the one who asked and the one who decided.
CREATE OR REPLACE FUNCTION melarc.terms_change_names(p_change_ids uuid[])
RETURNS TABLE (staff_id uuid, display_name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  staff_ids uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('pricing.correction.create', 'pricing.correction.approve', 'hub.intake.itemize', 'pricing.reprice.request', 'pricing.reprice.approve') THEN
    RAISE EXCEPTION 'the names of a change of terms are read by the officers who make and decide corrections, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_change_ids IS NULL OR pg_catalog.cardinality(p_change_ids) > 1000 THEN
    RAISE EXCEPTION 'the names are asked for at most a thousand changes at a time' USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(pg_catalog.array_agg(DISTINCT x.actor), ARRAY[]::uuid[]) INTO staff_ids FROM (
    SELECT c.requested_by AS actor FROM public.order_terms_change AS c WHERE c.id = ANY (p_change_ids)
    UNION
    SELECT c.decided_by FROM public.order_terms_change AS c WHERE c.id = ANY (p_change_ids)
  ) AS x WHERE x.actor IS NOT NULL;
  -- The officers who recorded the agreements of those changes (the record is read as the planning capability reads it, by these identifiers alone).
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT coalesce(pg_catalog.array_agg(DISTINCT x.actor), ARRAY[]::uuid[]) INTO staff_ids FROM (
    SELECT pg_catalog.unnest(staff_ids) AS actor
    UNION
    SELECT e.recorded_by FROM public.order_terms_agreement AS e WHERE e.change_id = ANY (p_change_ids)
  ) AS x WHERE x.actor IS NOT NULL;
  PERFORM pg_catalog.set_config('melarc.task_capability', 'receiving_names', true);
  RETURN QUERY SELECT t.id, t.full_name FROM public.staff_identity AS t WHERE t.id = ANY (staff_ids) ORDER BY t.id;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.terms_change_names(uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.terms_change_names(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.terms_change_names(uuid[]) TO melarc_owner;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.terms_change_names(uuid[]) TO melarc_api_runtime;
