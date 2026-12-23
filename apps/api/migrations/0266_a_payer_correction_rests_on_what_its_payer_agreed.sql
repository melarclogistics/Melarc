ALTER TABLE "order_terms_agreement" ALTER COLUMN "change_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "payer_correction" ADD COLUMN "vendor_consent" jsonb;--> statement-breakpoint
ALTER TABLE "payer_correction" ADD COLUMN "decision_evidence" jsonb;--> statement-breakpoint
ALTER TABLE "order_terms_change" ADD COLUMN "decision_evidence" jsonb;--> statement-breakpoint
ALTER TABLE "order_terms_agreement" ADD COLUMN "correction_id" uuid;--> statement-breakpoint
ALTER TABLE "order_terms_agreement" ADD CONSTRAINT "order_terms_agreement_correction_fkey" FOREIGN KEY ("correction_id") REFERENCES "public"."payer_correction"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_terms_agreement_correction_idx" ON "order_terms_agreement" USING btree ("correction_id","recorded_at");--> statement-breakpoint
ALTER TABLE "order_terms_agreement" ADD CONSTRAINT "order_terms_agreement_one_subject" CHECK (num_nonnulls("order_terms_agreement"."change_id", "order_terms_agreement"."correction_id") = 1);
--> statement-breakpoint
-- A PAYER CORRECTION RESTS ON WHAT ITS PAYER AGREED (SLICE-002, the independent review of PR #158 of 23 December 2026, finding 1; with findings 4 and 6). The approval of a payer correction moved who pays a price that stays
-- the same on the checker's word and a generic note: an order the Vendor was to pay GH₵35 for could be made the recipient's GH₵35 with nothing agreed (reproduced first, payer-correction-agreement.db.test.ts). The owner's decisions
-- 1 and 7 of 22 December 2026 said that each payer whose OWN share rises agrees to it, for a repricing (0264); a correction is the other route by which a share rises, and the same rule holds for it.
--   * THE RULE, for every writer (melarc.payer_correction_guard): at the approval, each payer whose own share rises must have agreed to exactly the amount the approval gives them. The Vendor's consent is named at the decision
--     (the channel and who gave it, as a repricing's); the recipient's is the agreement an authorised officer recorded for THIS correction. A share that is unchanged or reduced asks for nothing, even where the total did not move.
--     Rejecting a correction is as it was and needs nothing.
--   * THE RECORD OF AN OFFICER is the one of 0264 (order_terms_agreement), for a correction as for a change (exactly one subject): the recipient, the amount, the channel as it was received (a phone call is never a WhatsApp
--     message), the authenticated officer, the database's time, the version of the recipient's facts in force and the digest of the proposal it was made for. Financial consent only: no call, no attempt and no confirmation of
--     the delivery. A call's own agreement is about a delivery day and a place and does not stand for a correction: the officer who received it records it for the proposal, without calling anyone again.
--   * SEPARATION: the officer who decides the correction is not the one who recorded the agreement it rests on, unless a Platform Admin (the guard, for every writer), beside the maker-checker rule, which stays as it was.
--   * RECORDING WAITS FOR WHOEVER HOLDS THE ORDER (melarc.lock_correction_for_agreement): the correction's lock and then the order's, in the order the decision takes them, before anything is read.
--   * WHAT A DECISION RESTED ON IS KEPT (finding 6; staff only): payer_correction.decision_evidence and order_terms_change.decision_evidence are written by the guard, at the approval, from what the database found under the
--     locks (the recipient's agreement that stood, the Vendor's consent), and never worked out again from today's facts. A decision before this migration has none (no actor is invented), and a rejection has none.
--   * THE FACTS OF A CHANGE'S DECISION BIND THE VERSION OF THE RECIPIENT'S FACTS (finding 4): the digest that goes into a repricing's ETag now holds the version in force, so that an officer who read the facts before the
--     version moved is asked to read again before recording or deciding. A correction's facts do the same.
-- Restated from the LAST definitions: the agreement's guard from 0264, the change's guard and its facts from 0264, the correction's guard from 0129 and its decision from 0200.
-- THE TABLE'S CHANGES are generated above (src/dispatch/order-terms-agreement.schema.ts, src/hub/payer-correction.schema.ts, src/hub/order-terms-change.schema.ts).
-- THE DIGEST OF A PROPOSAL: what a record made for a correction is bound to (its order, what the order had and what was proposed: the columns of a correction that no decision can change).
CREATE FUNCTION melarc.payer_correction_terms_digest(p_correction uuid, p_order uuid, p_previous jsonb, p_proposed jsonb)
RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_object(
    'correction_id', p_correction, 'order_id', p_order, 'previous', p_previous, 'proposed', p_proposed)::text, 'UTF8')), 'hex')
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.payer_correction_terms_digest(uuid, uuid, jsonb, jsonb) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.payer_correction_terms_digest(uuid, uuid, jsonb, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.payer_correction_terms_digest(uuid, uuid, jsonb, jsonb) TO melarc_owner;
--> statement-breakpoint
-- WHAT THE APPROVAL WOULD GIVE EACH PAYER, from the one calculation the decision makes: the price in force, the portion of the Vendor the proposal resolves to, and what the order holds now. The record, the facts and the guard
-- ask it, so that what an officer is told, what is recorded and what is judged cannot part. Nothing where the proposal cannot be resolved.
CREATE FUNCTION melarc.correction_shares(p_correction uuid)
RETURNS TABLE (out_sender_before bigint, out_sender_after bigint, out_recipient_before bigint, out_recipient_after bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  corr public.payer_correction%ROWTYPE;
  ord public."order"%ROWTYPE;
  price integer;
  sender integer;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT c.* INTO corr FROM public.payer_correction AS c WHERE c.id = p_correction;
  IF FOUND THEN
    SELECT o.* INTO ord FROM public."order" AS o WHERE o.id = corr.order_id;
    price := melarc.order_price_in_force(ord.id);
    sender := melarc.payer_portion(price, corr.proposed);
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF corr.id IS NOT NULL AND sender IS NOT NULL AND sender >= 0 AND price IS NOT NULL THEN
    RETURN QUERY SELECT coalesce((ord.payer_allocation ->> 'sender_minor')::bigint, 0), sender::bigint,
                        coalesce((ord.payer_allocation ->> 'recipient_minor')::bigint, 0), (price - sender)::bigint;
  END IF;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.correction_shares(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.correction_shares(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.correction_shares(uuid) TO melarc_owner;
--> statement-breakpoint
-- WHICH AGREEMENT OF THE RECIPIENT STANDS FOR THIS CORRECTION: the record an officer made for it, for exactly the amount the approval gives the recipient, about the facts now in force, that nothing has overtaken. It ends where
-- the recipient refused, or disputed the price, after it was recorded (RECIPIENT_DECLINED, FEE_DISPUTED, ORDER_DENIED on a call that was not superseded), and where the version of the recipient's facts moved. It says who recorded it
-- (the staff member the guard holds to the separation of duties). Nothing where none stands.
CREATE FUNCTION melarc.correction_agreement_standing(p_correction uuid, p_recipient_after bigint)
RETURNS TABLE (out_source text, out_agreed_by text, out_amount_minor bigint, out_channel text, out_made_by uuid, out_made_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  corr public.payer_correction%ROWTYPE;
  in_force public.recipient_contact_version%ROWTYPE;
  has_record boolean := false;
  found_by text;
  found_amount bigint;
  found_channel text;
  found_maker uuid;
  found_at timestamptz;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT c.* INTO corr FROM public.payer_correction AS c WHERE c.id = p_correction;
  IF FOUND THEN
    SELECT v.* INTO in_force FROM public.recipient_contact_version AS v WHERE v.order_id = corr.order_id ORDER BY v.generation DESC LIMIT 1;
    SELECT e.agreed_by, e.recipient_amount_minor, e.channel, e.recorded_by, e.recorded_at
      INTO found_by, found_amount, found_channel, found_maker, found_at
      FROM public.order_terms_agreement AS e
     WHERE e.correction_id = p_correction AND e.order_id = corr.order_id AND e.recipient_amount_minor = p_recipient_after AND e.base_version_id IS NOT DISTINCT FROM in_force.id
       AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS z
                        WHERE z.order_id = corr.order_id AND NOT z.superseded AND z.reason_snapshot ->> 'reason_code' IN ('RECIPIENT_DECLINED', 'FEE_DISPUTED', 'ORDER_DENIED')
                          AND z.performed_at > e.recorded_at)
     ORDER BY e.recorded_at DESC, e.id DESC LIMIT 1;
    has_record := FOUND;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF has_record THEN
    RETURN QUERY SELECT 'RECORDED'::text, found_by, found_amount, found_channel, found_maker, found_at;
  END IF;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.correction_agreement_standing(uuid, bigint) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.correction_agreement_standing(uuid, bigint) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.correction_agreement_standing(uuid, bigint) TO melarc_owner;
--> statement-breakpoint
-- THE GUARD OF A RECORD, restated from 0264: for every writer, a record is for exactly one subject, a repricing that waits and whose recipient's share rises (as it was) or a payer correction that waits and whose approval
-- would raise the recipient's share, for exactly that share, about the facts in force, by the officer the session names, at the database's own time. It is never changed or removed.
CREATE OR REPLACE FUNCTION melarc.order_terms_agreement_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  chg public.order_terms_change%ROWTYPE;
  corr public.payer_correction%ROWTYPE;
  ord public."order"%ROWTYPE;
  in_force public.recipient_contact_version%ROWTYPE;
  before_amount bigint;
  after_amount bigint;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'the record of what a payer agreed to is kept as it was and never removed' USING ERRCODE = '23514';
  END IF;
  IF NEW.correction_id IS NOT NULL THEN
    SELECT c.* INTO corr FROM public.payer_correction AS c WHERE c.id = NEW.correction_id;
    IF NOT FOUND OR corr.order_id <> NEW.order_id OR corr.responsible_hub_id <> NEW.responsible_hub_id THEN
      RAISE EXCEPTION 'an agreement is recorded for a correction of the order it names' USING ERRCODE = '23514';
    END IF;
    IF corr.state <> 'REQUESTED' THEN
      RAISE EXCEPTION 'a correction that is decided takes no agreement' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_decided';
    END IF;
    SELECT o.* INTO ord FROM public."order" AS o WHERE o.id = NEW.order_id;
    IF NOT FOUND OR ord.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN
      RAISE EXCEPTION 'the payer of an order that has been dispatched is not corrected' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_dispatched';
    END IF;
    SELECT s.out_recipient_before, s.out_recipient_after INTO before_amount, after_amount FROM melarc.correction_shares(NEW.correction_id) AS s;
    IF after_amount IS NULL THEN
      RAISE EXCEPTION 'the proposed arrangement cannot be resolved into portions of the price' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=unresolvable';
    END IF;
    IF after_amount <= before_amount THEN
      RAISE EXCEPTION 'the recipient''s share does not rise, so no agreement is asked' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=agreement_not_needed';
    END IF;
    IF NEW.recipient_amount_minor IS DISTINCT FROM after_amount THEN
      RAISE EXCEPTION 'the amount agreed is the recipient''s own share the correction gives' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=amount';
    END IF;
    IF NEW.terms_digest IS DISTINCT FROM melarc.payer_correction_terms_digest(corr.id, corr.order_id, corr.previous_allocation, corr.proposed) THEN
      RAISE EXCEPTION 'an agreement names the proposal of the correction it is recorded for' USING ERRCODE = '23514';
    END IF;
  ELSE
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
-- THE LOCK OF A RECORD FOR A CORRECTION, as the repricing's (0264): the officer who may ask for a payer correction may lock the correction's row and change nothing of it; the table is changed only by the request and the decision.
CREATE POLICY "payer_correction_agreement_lock" ON "payer_correction" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner'
      AND coalesce(current_setting('melarc.authorization_key', true), '') = 'pricing.correction.create'
      AND (melarc.hub_scope_mode() = 'ALL' OR "payer_correction"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN false
    ELSE false
  END
);
--> statement-breakpoint
CREATE FUNCTION melarc.lock_correction_for_agreement(p_correction uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  act_key text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  held_order uuid;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' OR act_key <> 'pricing.correction.create' THEN
    RAISE EXCEPTION 'an agreement to a payer correction is recorded by the officer who may ask for one' USING ERRCODE = '42501';
  END IF;
  -- The correction's row and then the order's, as the decision takes them (the maker's key may lock the order: 0113).
  SELECT c.order_id INTO held_order FROM public.payer_correction AS c WHERE c.id = p_correction FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM 1 FROM public."order" AS o WHERE o.id = held_order FOR UPDATE;
  RETURN true;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.lock_correction_for_agreement(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.lock_correction_for_agreement(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.lock_correction_for_agreement(uuid) TO melarc_owner;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.lock_correction_for_agreement(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE ONE WRITER OF A RECORD FOR A CORRECTION: the officer who may ask for a payer correction, for a correction of the hubs of their grant that waits, once for the facts in force. The rest is the guard's.
CREATE FUNCTION melarc.record_correction_agreement(p_correction uuid, p_channel text, p_amount bigint)
RETURNS TABLE (out_id uuid, out_recorded_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  act_key text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  recorder uuid := melarc.current_principal_id();
  corr public.payer_correction%ROWTYPE;
  in_force public.recipient_contact_version%ROWTYPE;
  after_amount bigint;
  made uuid := pg_catalog.uuidv7();
  stamp timestamptz;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' OR act_key <> 'pricing.correction.create' THEN
    RAISE EXCEPTION 'an agreement to a payer correction is recorded by the officer who may ask for one' USING ERRCODE = '42501';
  END IF;
  -- The correction's lock and then the order's, before anything is read (the lock function says why); every statement below reads what was committed while this one waited.
  IF NOT melarc.lock_correction_for_agreement(p_correction) THEN
    RAISE EXCEPTION 'there is no such correction in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT c.* INTO corr FROM public.payer_correction AS c WHERE c.id = p_correction;
  IF NOT FOUND OR NOT (melarc.hub_scope_mode() = 'ALL' OR corr.responsible_hub_id = ANY (melarc.authorized_hub_ids())) THEN
    RAISE EXCEPTION 'there is no such correction in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  SELECT v.* INTO in_force FROM public.recipient_contact_version AS v WHERE v.order_id = corr.order_id ORDER BY v.generation DESC LIMIT 1;
  SELECT s.out_recipient_after INTO after_amount FROM melarc.correction_shares(p_correction) AS s;
  -- An agreement that already stands for this correction is not recorded again: a version that moved, or a refusal or a dispute said since, ended the one that stood, and another may then be recorded.
  IF EXISTS (SELECT 1 FROM melarc.correction_agreement_standing(p_correction, after_amount)) THEN
    RAISE EXCEPTION 'an agreement already stands for this correction and the facts in force' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=agreement_recorded';
  END IF;
  INSERT INTO public.order_terms_agreement (id, order_id, responsible_hub_id, correction_id, agreed_by, channel, recipient_amount_minor, base_version_id, terms_digest, recorded_by)
  VALUES (made, corr.order_id, corr.responsible_hub_id, corr.id, 'RECIPIENT', p_channel, p_amount, in_force.id,
          melarc.payer_correction_terms_digest(corr.id, corr.order_id, corr.previous_allocation, corr.proposed), recorder)
  RETURNING recorded_at INTO stamp;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT made, stamp;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.record_correction_agreement(uuid, text, bigint) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.record_correction_agreement(uuid, text, bigint) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.record_correction_agreement(uuid, text, bigint) TO melarc_owner;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.record_correction_agreement(uuid, text, bigint) TO melarc_api_runtime;
--> statement-breakpoint
-- THE GUARD OF A PAYER CORRECTION, restated from 0129 (its last definition): at the approval, each payer whose own share rises has agreed to exactly the amount the approval gives them (the Vendor's consent named at the
-- decision, the recipient's the record an officer made for this correction), the one who decides is not the one who recorded the agreement, unless a Platform Admin, and what the decision rested on is kept.
CREATE OR REPLACE FUNCTION melarc.payer_correction_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  act_key text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  ord public."order"%ROWTYPE;
  sender_before bigint;
  sender_after bigint;
  recipient_before bigint;
  recipient_after bigint;
  sender_rises boolean;
  recipient_rises boolean;
  blocker text;
  standing_source text;
  standing_by text;
  standing_amount bigint;
  standing_channel text;
  standing_maker uuid;
  standing_at timestamptz;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a payer correction is never removed' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF act_key <> 'pricing.correction.create' THEN
      RAISE EXCEPTION 'a payer correction is requested by the officer who holds the key of the maker' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO ord FROM public."order" AS o WHERE o.id = NEW.order_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'a payer correction is for an order of the officer''s hubs' USING ERRCODE = '23514';
    END IF;
    IF ord.locked_at IS NULL THEN
      RAISE EXCEPTION 'a payer correction is for an order whose price is frozen: before it, the arrangement of the request is edited' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_not_frozen';
    END IF;
    IF ord.commercial_state NOT IN ('NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED') THEN
      RAISE EXCEPTION 'a payer correction is for an order that has not been paid for or reserved' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_not_correctable';
    END IF;
    IF NEW.state <> 'REQUESTED' OR NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL OR NEW.vendor_consent IS NOT NULL OR NEW.decision_evidence IS NOT NULL THEN
      RAISE EXCEPTION 'a payer correction begins as a request' USING ERRCODE = '23514';
    END IF;
    IF NEW.requested_by IS DISTINCT FROM melarc.current_principal_id() THEN
      RAISE EXCEPTION 'a payer correction is requested in the name of the officer who asks' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM public.order_terms_change AS t WHERE t.order_id = NEW.order_id AND t.state = 'REQUESTED') THEN
      RAISE EXCEPTION 'an order has one open correction at a time' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=correction_open';
    END IF;
    IF EXISTS (SELECT 1 FROM public.payer_correction AS c WHERE c.order_id = NEW.order_id AND c.state = 'REQUESTED') THEN
      RAISE EXCEPTION 'an order has one open payer correction at a time' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=correction_open';
    END IF;
    NEW.responsible_hub_id := ord.responsible_hub_id;
    NEW.previous_allocation := ord.payer_allocation;
    NEW.created_at := pg_catalog.clock_timestamp();
    NEW.version := 1;
    RETURN NEW;
  END IF;
  -- A decision: from REQUESTED to APPROVED or REJECTED, by the checker, once; nothing else of the row moves but what a decision writes.
  IF OLD.state <> 'REQUESTED' THEN
    RAISE EXCEPTION 'a decided payer correction is kept as it was' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_decided';
  END IF;
  IF NEW.state NOT IN ('APPROVED', 'REJECTED') OR act_key <> 'pricing.correction.approve' THEN
    RAISE EXCEPTION 'a payer correction is decided by the officer who holds the key of the checker' USING ERRCODE = '23514';
  END IF;
  IF (pg_catalog.to_jsonb(NEW) - 'state' - 'decided_by' - 'decided_at' - 'resulting_allocation' - 'resulting_commercial_state' - 'vendor_consent' - 'decision_evidence' - 'version')
     IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'state' - 'decided_by' - 'decided_at' - 'resulting_allocation' - 'resulting_commercial_state' - 'vendor_consent' - 'decision_evidence' - 'version') THEN
    RAISE EXCEPTION 'a decision changes the state, the decider, the moment and what it wrote, and nothing else' USING ERRCODE = '23514';
  END IF;
  IF NEW.decided_by IS DISTINCT FROM melarc.current_principal_id() THEN
    RAISE EXCEPTION 'a payer correction is decided in the name of the officer who decides' USING ERRCODE = '23514';
  END IF;
  IF NEW.decided_by = OLD.requested_by AND NOT melarc.staff_holds_at_tier_p(NEW.decided_by, 'pricing.correction.approve') THEN
    RAISE EXCEPTION 'the approver of a payer correction is not its requester, unless a Platform Admin' USING ERRCODE = '23514', DETAIL = 'reason=SELF_APPROVAL_FORBIDDEN', HINT = 'rule=self_approval';
  END IF;
  IF NEW.state = 'APPROVED' THEN
    NEW.decision_evidence := NULL;
    SELECT * INTO ord FROM public."order" AS o WHERE o.id = OLD.order_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'a payer correction is for an order of the officer''s hubs' USING ERRCODE = '23514';
    END IF;
    -- EACH PAYER WHOSE OWN SHARE RISES agrees to it (the owner's decisions 1 and 7 of 22 December 2026, for the second route by which a share can rise): what the approval gives each payer against what the order holds now,
    -- whatever the total does. The Vendor's consent is as a repricing's (named at the decision, with its channel and who gave it); the recipient's is the record an officer made for exactly this correction and this amount.
    sender_before := coalesce((ord.payer_allocation ->> 'sender_minor')::bigint, 0);
    sender_after := coalesce((NEW.resulting_allocation ->> 'sender_minor')::bigint, 0);
    recipient_before := coalesce((ord.payer_allocation ->> 'recipient_minor')::bigint, 0);
    recipient_after := coalesce((NEW.resulting_allocation ->> 'recipient_minor')::bigint, 0);
    sender_rises := sender_after > sender_before;
    recipient_rises := recipient_after > recipient_before;
    -- (the recipient's share is told as unchanged to the one question that is the Vendor's: the recipient's agreement is asked below, of the record of this correction)
    blocker := melarc.change_consent_blocker(OLD.order_id, NULL, NULL, sender_before, sender_after, recipient_before, recipient_before, NEW.vendor_consent, NULL);
    IF blocker IS NOT NULL THEN
      RAISE EXCEPTION 'a portion that grows is agreed by the one that pays it first' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=' || blocker;
    END IF;
    IF recipient_rises THEN
      SELECT s.out_source, s.out_agreed_by, s.out_amount_minor, s.out_channel, s.out_made_by, s.out_made_at
        INTO standing_source, standing_by, standing_amount, standing_channel, standing_maker, standing_at
        FROM melarc.correction_agreement_standing(OLD.id, recipient_after) AS s;
      IF standing_source IS NULL THEN
        RAISE EXCEPTION 'a portion that grows is agreed by the one that pays it first' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=recipient_agreement_required';
      END IF;
      -- THE ONE WHO DECIDES IS NOT THE ONE WHO RECORDED THE AGREEMENT the approval rests on, unless a Platform Admin: a checker cannot make the acceptance they approve on.
      IF standing_maker IS NOT DISTINCT FROM NEW.decided_by AND NOT melarc.staff_holds_at_tier_p(NEW.decided_by, 'pricing.correction.approve') THEN
        RAISE EXCEPTION 'the approver of a correction is not the officer who recorded the agreement it rests on, unless a Platform Admin' USING ERRCODE = '23514', DETAIL = 'reason=SELF_APPROVAL_FORBIDDEN', HINT = 'rule=agreement_self_recorded';
      END IF;
    END IF;
    -- WHAT THE DECISION RESTED ON, as the database found it under the locks: a consent nobody needed is not kept as if it were evidence. An approval always records it (a payer that needed nothing is a null member), so a null
    -- record is a decision made before this migration.
    IF NOT sender_rises THEN
      NEW.vendor_consent := NULL;
    END IF;
    NEW.decision_evidence := pg_catalog.jsonb_build_object(
      'recipient_agreement', CASE WHEN recipient_rises THEN pg_catalog.jsonb_build_object('source', standing_source, 'agreed_by', standing_by, 'amount_minor', standing_amount,
                                                                                         'channel', standing_channel, 'recorded_by', standing_maker, 'recorded_at', standing_at) END,
      'vendor_consent', CASE WHEN sender_rises THEN NEW.vendor_consent END);
  ELSIF NEW.vendor_consent IS NOT NULL OR NEW.decision_evidence IS NOT NULL THEN
    RAISE EXCEPTION 'a rejection writes nothing to the order' USING ERRCODE = '23514';
  END IF;
  NEW.decided_at := pg_catalog.transaction_timestamp();
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- DECIDING A PAYER CORRECTION, restated from 0200 (its last definition): the Vendor's consent may be named at the decision, as a repricing's is, and the guard judges it with the recipient's agreement before anything else is written.
DROP FUNCTION melarc.decide_payer_correction(uuid, text, integer);
--> statement-breakpoint
CREATE FUNCTION melarc.decide_payer_correction(p_correction uuid, p_decision text, p_version integer, p_vendor_consent jsonb DEFAULT NULL)
RETURNS TABLE (final_version integer, confirmation_reset boolean, order_returned boolean, order_cleared boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  written integer;
  corr public.payer_correction%ROWTYPE;
  ord public."order"%ROWTYPE;
  sender integer;
  allocation jsonb;
  outcome text;
  price integer;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'pricing.correction.approve' THEN
    RAISE EXCEPTION 'a payer correction is decided by the officer who holds the key of the checker' USING ERRCODE = '42501';
  END IF;
  IF p_decision NOT IN ('APPROVE', 'REJECT') THEN
    RAISE EXCEPTION 'a payer correction is approved or rejected' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO corr FROM public.payer_correction AS c WHERE c.id = p_correction FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no such correction in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  IF corr.version <> p_version THEN
    RAISE EXCEPTION 'the correction has changed since it was read' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=stale';
  END IF;
  SELECT * INTO ord FROM public."order" AS o WHERE o.id = corr.order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no such order in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  -- NO DECISION ONCE THE ORDER IS PAST DISPATCH (SLICE-002, task B4): the amount recorded at the receipt stands.
  IF ord.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN
    RAISE EXCEPTION 'the payer of an order that has been dispatched is not corrected' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_dispatched';
  END IF;
  IF p_decision = 'REJECT' THEN
    UPDATE public.payer_correction SET state = 'REJECTED', decided_by = melarc.current_principal_id(), decided_at = pg_catalog.transaction_timestamp() WHERE id = p_correction;
    RETURN QUERY SELECT ord.version, false, false, false;
    RETURN;
  END IF;
  price := melarc.order_price_in_force(ord.id);
  sender := melarc.payer_portion(price, corr.proposed);
  IF sender IS NULL OR sender < 0 THEN
    RAISE EXCEPTION 'the proposed arrangement cannot be resolved into portions of the locked price' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=unresolvable';
  END IF;
  allocation := pg_catalog.jsonb_build_object('payer_intent', corr.proposed ->> 'payer_intent', 'split_basis', corr.proposed ->> 'split_basis', 'sender_minor', sender, 'recipient_minor', price - sender);
  outcome := CASE WHEN sender = 0 THEN 'NO_VENDOR_CHARGE' ELSE 'PAYMENT_REQUIRED' END;
  -- A required notice that cannot be recorded refuses the decision before anything is written.
  IF (price - sender) IS DISTINCT FROM (ord.payer_allocation ->> 'recipient_minor')::integer THEN
    PERFORM melarc.require_recipient_number(ord);
  END IF;
  -- THE GUARD JUDGES THE CONSENT AND THE AGREEMENT HERE, at this update, before a notice or the order is written: a refusal leaves everything as it was.
  UPDATE public.payer_correction
     SET state = 'APPROVED', decided_by = melarc.current_principal_id(), decided_at = pg_catalog.transaction_timestamp(),
         resulting_allocation = allocation, resulting_commercial_state = outcome,
         vendor_consent = CASE WHEN p_vendor_consent IS NULL THEN NULL ELSE p_vendor_consent || pg_catalog.jsonb_build_object('recorded_by', melarc.current_principal_id(), 'recorded_at', pg_catalog.transaction_timestamp()) END
   WHERE id = p_correction;
  -- THE NOTICES (Run K): each payer whose own portion changed is told their own new amount, in this transaction, by the lane, for that one send; a payer whose portion did not move is told nothing.
  BEGIN
    IF sender IS DISTINCT FROM (ord.payer_allocation ->> 'sender_minor')::integer THEN
      INSERT INTO public.outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type, originating_principal_id, operation_id, correlation_id, payload)
      SELECT pg_catalog.uuidv7(), 'order.payer.sender_changed', 'PICKUP_REQUEST', r.id, ord.responsible_hub_id, r.vendor_organization_id, 'STAFF', melarc.current_principal_id(), 'approvePayerCorrection',
             pg_catalog.current_setting('melarc.correlation_id', true),
             pg_catalog.jsonb_build_object('correction', corr.id, 'order', ord.id, 'order_code', ord.code, 'amount_minor', sender::text)
        FROM public.pickup_intake AS i JOIN public.pickup_request AS r ON r.id = i.pickup_request_id WHERE i.id = ord.pickup_intake_id;
      GET DIAGNOSTICS written = ROW_COUNT;
      IF written <> 1 THEN RAISE EXCEPTION 'a payer whose portion moved is told by one envelope, and none was written'; END IF;
    END IF;
    IF (price - sender) IS DISTINCT FROM (ord.payer_allocation ->> 'recipient_minor')::integer THEN
      INSERT INTO public.outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type, originating_principal_id, operation_id, correlation_id, payload)
      SELECT pg_catalog.uuidv7(), 'order.payer.recipient_changed', 'PICKUP_REQUEST', r.id, ord.responsible_hub_id, r.vendor_organization_id, 'STAFF', melarc.current_principal_id(), 'approvePayerCorrection',
             pg_catalog.current_setting('melarc.correlation_id', true),
             pg_catalog.jsonb_build_object('correction', corr.id, 'order', ord.id, 'order_code', ord.code, 'amount_minor', (price - sender)::text)
        FROM public.pickup_intake AS i JOIN public.pickup_request AS r ON r.id = i.pickup_request_id WHERE i.id = ord.pickup_intake_id;
      GET DIAGNOSTICS written = ROW_COUNT;
      IF written <> 1 THEN RAISE EXCEPTION 'a payer whose portion moved is told by one envelope, and none was written'; END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'a notice that this decision needs could not be recorded, so nothing was changed' USING ERRCODE = '23514', DETAIL = 'reason=NOTIFICATION_FAILED', HINT = 'rule=notice_not_recorded';
  END;
  UPDATE public."order" SET payer_allocation = allocation, commercial_state = outcome WHERE id = ord.id;
  -- THE ORDER FOLLOWS ITS GATE (SLICE-002, task B4): the confirmed facts are the same, so only the clearance can move.
  RETURN QUERY SELECT * FROM melarc.reconcile_recipient_confirmation(ord.id, 'PAYER_CORRECTION');
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.decide_payer_correction(uuid, text, integer, jsonb) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.decide_payer_correction(uuid, text, integer, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.decide_payer_correction(uuid, text, integer, jsonb) TO melarc_api_runtime;
--> statement-breakpoint
-- THE FACTS OF A CORRECTION'S DECISION, for the officers who ask for it and decide it, for a correction that waits and for their hubs: what the approval would find of each payer's agreement now. Never a number, a name or an address.
-- The recipient's: NOT_NEEDED where their share does not rise, GIVEN where a record stands for exactly this amount, then, where none stands, PRICE_REFUSED (the recipient refused or disputed the price and nothing since has
-- settled it) or MISSING. The Vendor's: REQUIRED where the Vendor's share rises (the decision names who consented and over which channel) or NOT_NEEDED. The digest of what it tells, with the version of the recipient's facts in
-- force, goes into the correction's ETag.
CREATE FUNCTION melarc.payer_correction_decision_facts(p_correction uuid)
RETURNS TABLE (out_recipient_agreement text, out_agreed_amount_minor bigint, out_agreed_channel text, out_recorded_by uuid, out_recorded_at timestamptz, out_vendor_consent text, out_digest text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  act_key text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  corr public.payer_correction%ROWTYPE;
  now_version public.recipient_contact_version%ROWTYPE;
  sender_before bigint;
  sender_after bigint;
  recipient_before bigint;
  recipient_after bigint;
  verdict text;
  vendor text;
  standing_source text;
  told_amount bigint;
  told_channel text;
  told_recorder uuid;
  told_at timestamptz;
  refused boolean := false;
  disputed boolean := false;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' OR act_key NOT IN ('pricing.correction.create', 'pricing.correction.approve') THEN
    RAISE EXCEPTION 'the facts of a payer correction are read by the officers who ask for it and decide it' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT c.* INTO corr FROM public.payer_correction AS c WHERE c.id = p_correction;
  IF NOT FOUND OR corr.state <> 'REQUESTED' OR NOT (melarc.hub_scope_mode() = 'ALL' OR corr.responsible_hub_id = ANY (melarc.authorized_hub_ids())) THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN;
  END IF;
  SELECT s.out_sender_before, s.out_sender_after, s.out_recipient_before, s.out_recipient_after
    INTO sender_before, sender_after, recipient_before, recipient_after
    FROM melarc.correction_shares(p_correction) AS s;
  SELECT v.* INTO now_version FROM public.recipient_contact_version AS v WHERE v.order_id = corr.order_id ORDER BY v.generation DESC LIMIT 1;
  vendor := CASE WHEN coalesce(sender_after, 0) > coalesce(sender_before, 0) THEN 'REQUIRED' ELSE 'NOT_NEEDED' END;
  IF recipient_after IS NULL OR recipient_after <= recipient_before THEN
    verdict := 'NOT_NEEDED';
  ELSE
    SELECT s.out_source, s.out_amount_minor, s.out_channel, s.out_made_by, s.out_made_at
      INTO standing_source, told_amount, told_channel, told_recorder, told_at
      FROM melarc.correction_agreement_standing(p_correction, recipient_after) AS s;
    IF standing_source IS NOT NULL THEN
      verdict := 'GIVEN';
    ELSE
      SELECT e.refused INTO refused FROM melarc.hold_episode(corr.order_id) AS e;
      disputed := EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS a
                           WHERE a.order_id = corr.order_id AND NOT a.superseded AND a.reason_snapshot ->> 'reason_code' = 'FEE_DISPUTED'
                             AND NOT EXISTS (SELECT 1 FROM public.recipient_dispute_resolution AS x WHERE x.attempt_id = a.id));
      verdict := CASE WHEN coalesce(refused, false) OR disputed THEN 'PRICE_REFUSED' ELSE 'MISSING' END;
    END IF;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT verdict,
                      CASE WHEN verdict = 'GIVEN' THEN told_amount END,
                      CASE WHEN verdict = 'GIVEN' THEN told_channel END,
                      CASE WHEN verdict = 'GIVEN' THEN told_recorder END,
                      CASE WHEN verdict = 'GIVEN' THEN told_at END,
                      vendor,
                      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_object(
                        'agreement', verdict, 'amount', CASE WHEN verdict = 'GIVEN' THEN told_amount END, 'channel', CASE WHEN verdict = 'GIVEN' THEN told_channel END,
                        'recorded_by', CASE WHEN verdict = 'GIVEN' THEN told_recorder END, 'recorded_at', CASE WHEN verdict = 'GIVEN' THEN told_at END,
                        'vendor', vendor, 'version', now_version.id,
                        'shares', pg_catalog.jsonb_build_array(sender_before, sender_after, recipient_before, recipient_after))::text, 'UTF8')), 'hex');
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.payer_correction_decision_facts(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.payer_correction_decision_facts(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.payer_correction_decision_facts(uuid) TO melarc_owner;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.payer_correction_decision_facts(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE NAMES OF A CORRECTION, restated from 0114 (its only definition): the officer who recorded an agreement for a correction is named beside the one who asked and the one who decided, as a change's are (0264).
CREATE OR REPLACE FUNCTION melarc.correction_names(p_correction_ids uuid[])
RETURNS TABLE (staff_id uuid, display_name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  staff_ids uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('pricing.correction.create', 'pricing.correction.approve') THEN
    RAISE EXCEPTION 'the names of a correction are read by the officers who make and decide corrections, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_correction_ids IS NULL OR pg_catalog.cardinality(p_correction_ids) > 1000 THEN
    RAISE EXCEPTION 'the names are asked for at most a thousand corrections at a time' USING ERRCODE = '22023';
  END IF;
  -- As the caller: the officers named on the corrections the caller may see.
  SELECT coalesce(pg_catalog.array_agg(DISTINCT x.actor), ARRAY[]::uuid[]) INTO staff_ids FROM (
    SELECT c.requested_by AS actor FROM public.payer_correction AS c WHERE c.id = ANY (p_correction_ids)
    UNION
    SELECT c.decided_by FROM public.payer_correction AS c WHERE c.id = ANY (p_correction_ids)
  ) AS x WHERE x.actor IS NOT NULL;
  -- The officers who recorded the agreements of those corrections (the record is read as the planning capability reads it, by these identifiers alone).
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT coalesce(pg_catalog.array_agg(DISTINCT x.actor), ARRAY[]::uuid[]) INTO staff_ids FROM (
    SELECT pg_catalog.unnest(staff_ids) AS actor
    UNION
    SELECT e.recorded_by FROM public.order_terms_agreement AS e WHERE e.correction_id = ANY (p_correction_ids)
  ) AS x WHERE x.actor IS NOT NULL;
  -- As the system, for the one statement that reads the names of those ids and no other column (the capability of 0106).
  PERFORM pg_catalog.set_config('melarc.task_capability', 'receiving_names', true);
  RETURN QUERY SELECT t.id, t.full_name FROM public.staff_identity AS t WHERE t.id = ANY (staff_ids) ORDER BY t.id;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.correction_names(uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.correction_names(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.correction_names(uuid[]) TO melarc_owner;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.correction_names(uuid[]) TO melarc_api_runtime;
--> statement-breakpoint
-- THE GUARD OF A CHANGE OF TERMS, restated from 0264 (its last definition): what an approval rested on is kept (decision_evidence), written here and by no writer.
CREATE OR REPLACE FUNCTION melarc.order_terms_change_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  blocker text;
  act_key text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  ord public."order"%ROWTYPE;
  previous_area text;
  proposed_area text;
  expected jsonb;
  address text;
  sender_rises boolean;
  recipient_rises boolean;
  standing_source text;
  standing_by text;
  standing_amount bigint;
  standing_day date;
  standing_channel text;
  standing_maker uuid;
  standing_at timestamptz;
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
    IF NEW.state <> 'REQUESTED' OR NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL OR NEW.sequence IS NOT NULL OR NEW.decision_evidence IS NOT NULL THEN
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
  IF (pg_catalog.to_jsonb(NEW) - 'state' - 'decided_by' - 'decided_at' - 'resulting_allocation' - 'resulting_commercial_state' - 'sequence' - 'decision_note' - 'vendor_consent' - 'decision_evidence' - 'version')
     IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'state' - 'decided_by' - 'decided_at' - 'resulting_allocation' - 'resulting_commercial_state' - 'sequence' - 'decision_note' - 'vendor_consent' - 'decision_evidence' - 'version') THEN
    RAISE EXCEPTION 'a decision changes the state, the decider, the moment and what it wrote, and nothing else' USING ERRCODE = '23514';
  END IF;
  IF NEW.decided_by IS DISTINCT FROM melarc.current_principal_id() THEN
    RAISE EXCEPTION 'a change of terms is decided in the name of the officer who decides' USING ERRCODE = '23514';
  END IF;
  IF NEW.decided_by = OLD.requested_by AND NOT melarc.staff_holds_at_tier_p(NEW.decided_by, (CASE OLD.kind WHEN 'ROUTE_ONLY' THEN 'pricing.correction.approve' ELSE 'pricing.reprice.approve' END)) THEN
    RAISE EXCEPTION 'the approver of a change of terms is not its requester, unless a Platform Admin' USING ERRCODE = '23514', DETAIL = 'reason=SELF_APPROVAL_FORBIDDEN', HINT = 'rule=self_approval';
  END IF;
  IF NEW.state = 'APPROVED' THEN
    NEW.decision_evidence := NULL;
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
      -- WHAT THE APPROVAL RESTED ON, as the database found it under the locks (migration 0266, the review of PR #158, finding 6): the recipient's agreement that stood for the amount it gave them, a call's or an officer's record,
      -- and the Vendor's consent, each only where that payer's own share rose. Never worked out again from today's facts, and never written by a writer: a decision before this migration has none.
      sender_rises := coalesce((NEW.resulting_allocation ->> 'sender_minor')::bigint, 0) > coalesce((ord.payer_allocation ->> 'sender_minor')::bigint, 0);
      recipient_rises := coalesce((NEW.resulting_allocation ->> 'recipient_minor')::bigint, 0) > coalesce((ord.payer_allocation ->> 'recipient_minor')::bigint, 0);
      IF recipient_rises THEN
        SELECT s.out_source, s.out_agreed_by, s.out_amount_minor, s.out_day, s.out_channel, s.out_made_by, s.out_made_at
          INTO standing_source, standing_by, standing_amount, standing_day, standing_channel, standing_maker, standing_at
          FROM melarc.agreement_standing(OLD.order_id, OLD.new_committed_date, OLD.proposed_location, (NEW.resulting_allocation ->> 'recipient_minor')::bigint, OLD.id) AS s;
      END IF;
      NEW.decision_evidence := pg_catalog.jsonb_build_object(
        'recipient_agreement', CASE WHEN recipient_rises THEN pg_catalog.jsonb_build_object('source', standing_source, 'agreed_by', standing_by, 'amount_minor', standing_amount, 'day', standing_day,
                                                                                           'channel', standing_channel, 'recorded_by', standing_maker, 'recorded_at', standing_at) END,
        'vendor_consent', CASE WHEN sender_rises THEN NEW.vendor_consent END);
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
  ELSIF NEW.sequence IS NOT NULL OR NEW.resulting_allocation IS NOT NULL OR NEW.resulting_commercial_state IS NOT NULL OR NEW.decision_evidence IS NOT NULL THEN
    RAISE EXCEPTION 'a rejection writes nothing to the order' USING ERRCODE = '23514';
  END IF;
  NEW.decided_at := pg_catalog.transaction_timestamp();
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- THE FACTS OF A DECISION, restated from 0264 (its last definition): the version of the recipient's facts in force goes into the digest that is part of the change's ETag, so that a version that moved since the officer read the
-- facts is told as a change and the officer reads again before recording or deciding (the review of PR #158, finding 4).
CREATE OR REPLACE FUNCTION melarc.terms_change_decision_facts(p_change uuid)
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
  -- The version of the recipient's facts in force is read whatever the verdict: it goes into the digest (the review of PR #158, finding 4).
  SELECT v.* INTO now_version FROM public.recipient_contact_version AS v WHERE v.order_id = chg.order_id ORDER BY v.generation DESC LIMIT 1;
  IF chg.kind <> 'REPRICE' OR after_amount <= before_amount THEN
    verdict := 'NOT_NEEDED';
  ELSE
    -- The agreement that stands for exactly this change, from the same answer the approval asks (a call's, or the record an officer made).
    SELECT s.out_source, s.out_agreed_by, s.out_amount_minor, s.out_day, s.out_channel, s.out_made_by, s.out_made_at
      INTO standing_source, by_whom, told_amount, told_day, told_channel, told_recorder, told_at
      FROM melarc.agreement_standing(chg.order_id, chg.new_committed_date, chg.proposed_location, after_amount, chg.id) AS s;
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
                        'held', held, 'version', now_version.id)::text, 'UTF8')), 'hex');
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
