CREATE TABLE "recipient_call_speaker" (
	"attempt_id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"receiver_contact_id" uuid NOT NULL,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "recipient_call_speaker" ADD CONSTRAINT "recipient_call_speaker_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipient_call_speaker" ADD CONSTRAINT "recipient_call_speaker_attempt_fkey" FOREIGN KEY ("attempt_id","order_id") REFERENCES "public"."recipient_contact_attempt"("id","order_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipient_call_speaker" ADD CONSTRAINT "recipient_call_speaker_receiver_fkey" FOREIGN KEY ("receiver_contact_id","order_id","responsible_hub_id") REFERENCES "public"."order_contact"("id","order_id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "recipient_call_speaker_order_idx" ON "recipient_call_speaker" USING btree ("order_id","recorded_at");
--> statement-breakpoint
-- A CALL KEEPS WHO ANSWERED IT (SLICE-002, the independent review of PR #158 of 23 December 2026, finding 3). A call recorded as "No arrangement agreed" that a receiver the recipient named answered had nowhere to say so: the
-- record then read as if the recipient, or nobody, had spoken, and the next officer could take Kofi's "nothing agreed" for Ama's. This is staff-only history of who answered, kept beside the call and DISTINCT from an agreement:
--   * it is no recipient_agreement (a promise a change may rest on): it moves no state, no date, no fee, no notice, no hold, no refusal, no confirmation and no delegation, and the parcel held for arrangement stays held and
--     undated, with its reason and its age as they were (the Product Owner's decision D-02-56 signed that follow-up narrowly, and this changes none of it);
--   * it is for one call that agreed nothing (an outcome of reschedule with no day, no place and no agreement), of a receiver who was an ACTIVE designated receiver of that parcel when the call was recorded, by the officer who
--     made the call, at the database's own time; a call that records nobody says nothing of who answered and is never told as the recipient's;
--   * written only by melarc.record_call_speaker, after the call in its transaction; never changed or removed; read by staff of the hub that work the calls and by nobody else (no Rider, no Vendor, no public read).
ALTER TABLE "recipient_call_speaker" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "recipient_call_speaker" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "recipient_call_speaker" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON "recipient_call_speaker" TO melarc_api_runtime;
--> statement-breakpoint
CREATE POLICY "recipient_call_speaker_read" ON "recipient_call_speaker" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch')
      AND (melarc.hub_scope_mode() = 'ALL' OR "recipient_call_speaker"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_call_speaker_system_recipient_call" ON "recipient_call_speaker" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_call_speaker_record" ON "recipient_call_speaker" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- THE GUARD, for every writer: a record is written once, in the name of the officer the session names, at the database's own time, and never changed or removed.
CREATE FUNCTION melarc.recipient_call_speaker_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'who answered a call is kept as it was and never removed' USING ERRCODE = '23514';
  END IF;
  IF NEW.recorded_by IS DISTINCT FROM melarc.current_principal_id() THEN
    RAISE EXCEPTION 'who answered a call is recorded in the name of the officer who made it' USING ERRCODE = '23514';
  END IF;
  NEW.recorded_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.recipient_call_speaker_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recipient_call_speaker_guard() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.recipient_call_speaker_guard() TO melarc_owner;
--> statement-breakpoint
CREATE TRIGGER "recipient_call_speaker_guard" BEFORE INSERT OR UPDATE OR DELETE ON "recipient_call_speaker"
  FOR EACH ROW EXECUTE FUNCTION melarc.recipient_call_speaker_guard();
--> statement-breakpoint
-- THE ONE WRITER: the officer who made a call that agreed nothing names the receiver who answered it. The call is judged first (the officer's own call at the hubs of their grant, of outcome reschedule with no day, no place
-- and no agreement), then the receiver (an active designated receiver of that parcel).
CREATE FUNCTION melarc.record_call_speaker(p_attempt uuid, p_contact uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  act_key text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  caller uuid := melarc.current_principal_id();
  attempt public.recipient_contact_attempt%ROWTYPE;
  order_hub uuid;
  receiver_ok boolean;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' OR act_key <> 'dispatch.recipient_confirmation.work' THEN
    RAISE EXCEPTION 'who answered a call is recorded by the officer who works the calls' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  SELECT a.* INTO attempt FROM public.recipient_contact_attempt AS a WHERE a.id = p_attempt;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no such call in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  SELECT o.responsible_hub_id INTO order_hub FROM public."order" AS o WHERE o.id = attempt.order_id;
  IF order_hub IS NULL OR NOT (melarc.hub_scope_mode() = 'ALL' OR order_hub = ANY (melarc.authorized_hub_ids())) THEN
    RAISE EXCEPTION 'there is no such call in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  -- The call is the officer's own, made before dispatch, and agreed nothing: no day, no place, no agreement.
  IF attempt.performed_by IS DISTINCT FROM caller OR attempt.performed_by_actor_type <> 'OPS' OR attempt.checkpoint <> 'PRE_DISPATCH'
     OR attempt.pre_dispatch_outcome <> 'reschedule' OR attempt.requested_date IS NOT NULL OR attempt.location_change_request_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.recipient_agreement AS g WHERE g.attempt_id = attempt.id) THEN
    RAISE EXCEPTION 'who answered is recorded for a call that agreed nothing' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=answered_by_not_asked';
  END IF;
  SELECT EXISTS (SELECT 1 FROM public.order_contact AS c WHERE c.id = p_contact AND c.order_id = attempt.order_id AND c.purpose = 'DESIGNATED_RECEIVER' AND c.state = 'ACTIVE')
    INTO receiver_ok;
  IF NOT receiver_ok THEN
    RAISE EXCEPTION 'the one who answered is a receiver the recipient named for this parcel, who is still named' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=receiver_not_active';
  END IF;
  INSERT INTO public.recipient_call_speaker (attempt_id, order_id, responsible_hub_id, receiver_contact_id, recorded_by)
  VALUES (attempt.id, attempt.order_id, order_hub, p_contact, caller);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.record_call_speaker(uuid, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.record_call_speaker(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.record_call_speaker(uuid, uuid) TO melarc_owner;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.record_call_speaker(uuid, uuid) TO melarc_api_runtime;
