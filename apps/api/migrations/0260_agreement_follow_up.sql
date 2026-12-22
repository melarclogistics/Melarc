-- THE OPERATOR'S REACHABLE NEXT ACTION (SLICE-002, Batch 14's repairs, part C2). The checker's refusal "the recipient's own agreement is not recorded yet" told an officer to record it on a call, and a call on a parcel held for Ops is refused
-- (awaits_ops): the only way out was to decline a valid request to be allowed to call again, which the rules never ask. A narrowly scoped follow-up is added, and nothing else is unlocked:
--   * melarc.agreement_follow_up_of(order) tells staff (who read dispatch, a parcel of their hubs) the one change that waits for the recipient's agreement on a parcel held for Ops: its place (and its day, where it moves one), the
--     amount the recipient is to agree to and the day. Nothing where no change waits, where the recipient's share does not rise, where no call is behind it or where an agreement already stands.
--   * melarc.agreement_follow_up_allows(...) is the one question the writer asks: is this call exactly that follow-up: an address correction at the change's place (or a reschedule to the change's day), the recipient's own word,
--     for exactly the change's amount.
--   * melarc.record_recipient_call (restated from 0254) takes such a call from an officer on a held parcel, and no other: every other call on it is still the office's, and the rider's is too. The follow-up applies no place and no
--     day and leaves the request that waits as it is (it has a request of its own at the same place, as every call that names a place does, and the settlement of the approved change closes both).
CREATE FUNCTION melarc.agreement_follow_up_of(p_order uuid)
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
     OR melarc.consenting_agreement(p_order, chg.new_committed_date, chg.proposed_location, after_amount) IS NOT NULL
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
CREATE FUNCTION melarc.agreement_follow_up_allows(p_order uuid, p_outcome text, p_location jsonb, p_date date, p_amount bigint) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM melarc.agreement_follow_up_of(p_order) AS f
     WHERE f.out_amount_minor = p_amount
       AND CASE WHEN f.out_moves_day
                THEN p_outcome = 'reschedule' AND p_date = f.out_service_date
                     AND (p_location IS NULL OR melarc.place_key(p_location ->> 'address') = melarc.place_key(f.out_address))
                ELSE p_outcome = 'address_correction' AND p_date IS NULL
                     AND melarc.place_key(p_location ->> 'address') = melarc.place_key(f.out_address)
                     AND melarc.same_place(p_location, pg_catalog.jsonb_build_object('address', f.out_address, 'landmark', coalesce(f.out_landmark, '')))
           END)
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.agreement_follow_up_allows(uuid, text, jsonb, date, bigint) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.agreement_follow_up_allows(uuid, text, jsonb, date, bigint) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.agreement_follow_up_allows(uuid, text, jsonb, date, bigint) TO melarc_owner;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.record_recipient_call(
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
  follow_up boolean := false;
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
  routine boolean := false;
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
    -- A designated receiver directs a place and agrees to no amount (Batch 14, item 01): what the recipient pays is hers to agree to, on a call of her own, so a call a receiver spoke carries no amount and none is stored as hers.
    IF agreed_by = 'DESIGNATED_RECEIVER' AND told_amount IS NOT NULL THEN
      RAISE EXCEPTION 'a receiver the recipient named agrees to the place and to no amount' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=receiver_agrees_to_place_only';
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
  -- The run the parcel sits on is locked before the order, whatever the call says: a reschedule by rule may take the parcel off its draft, and every call writes an attempt whose key names that run, which asks
  -- for the run's lock once the order is held. Every change of a run takes the run first, then the orders, so a call that held the order first met a receipt or an approval of the run in a deadlock (0247).
  PERFORM melarc.lock_run_of_order(p_order);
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
  -- THE FOLLOW-UP OF A CHANGE THAT WAITS FOR THE RECIPIENT'S AGREEMENT (Batch 14's repairs, C2): a parcel held for Ops with a dearer change waiting for exactly this agreement takes ONE kind of call from an officer, and no other: the
  -- recipient's own word, to exactly the amount of that change, for exactly its place or its day, about the version now in force. Every other call on a held parcel is still the office's (awaits_ops), and the follow-up moves nothing
  -- of the parcel but the evidence the change waits for: it applies no place and no day, and the request that waits is left as it is.
  follow_up := NOT stale AND caller = 'STAFF' AND held.state = 'DETAILS_CORRECTION_REQUIRED' AND p_agreement IS NOT NULL AND agreed_by = 'RECIPIENT' AND told_amount IS NOT NULL
               AND melarc.agreement_follow_up_allows(p_order, p_outcome, p_requested_location, p_requested_date, told_amount);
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
  -- A HOLD THAT NAMES NOTHING (0244) is an officer's to call again: the recipient was reached and asked for no day, no place and no receiver, so nothing waits for Ops to decide. The rider's call stays Ops's.
  ELSIF NOT stale AND held.state NOT IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER', 'CONFIRMED') AND NOT (caller = 'STAFF' AND melarc.undated_hold(p_order)) AND NOT follow_up THEN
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
  -- A FOLLOW-UP THAT REACHES NOBODY LEAVES THE HOLD IT FOLLOWS (Batch 13, A1; Batch 14, item 03): the recipient was reached and could name no arrangement, an officer rings again and nobody answers, the number is wrong or someone else
  -- answers, and that call says nothing new of what the parcel waits for. The record stays held for arrangement (its age, reason, owner and next step with it), the call is kept as the latest, and it is not a routine miss
  -- that the clock resets and a rider calls again. Only an officer's call on a hold that names nothing, and only a call that reached nobody who could agree and settled nothing: a refusal and a dispute say something of their own.
  IF caller = 'STAFF' AND held.state = 'DETAILS_CORRECTION_REQUIRED' AND p_outcome = 'unreachable'
     AND melarc.reason_agrees_nothing(reason.code)
     AND melarc.undated_hold(p_order) THEN
    next_state := 'DETAILS_CORRECTION_REQUIRED';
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
  -- A RECEIVER'S NEW DAY IS NOT THE RECIPIENT'S (Batch 14, item 02): the routine reschedule is the recipient's own request (the promise is revised as CUSTOMER_DEFERRED, the party RECIPIENT, no officer), and a designated
  -- receiver is documented to direct a place and no more (AC-SLICE-002-47, R2 section 2.4). A day a receiver asked for is recorded as asked, for the day it names, as the receiver's, and goes to Ops as any day that is not
  -- routine does: nothing is moved, nobody is told that it was, and the day the recipient set stands. Whether a receiver may also give the day is the Product Owner's to rule.
  routine := p_outcome = 'reschedule' AND p_requested_date IS NOT NULL AND agreed_by IS DISTINCT FROM 'DESIGNATED_RECEIVER' AND NOT follow_up;
  IF routine THEN
    routine := melarc.apply_routine_reschedule(p_order, p_requested_date);
  END IF;
  IF routine THEN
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
  IF request IS NOT NULL AND p_agreement IS NOT NULL AND NOT follow_up AND coalesce(route_workable, false) AND (p_outcome = 'address_correction' OR rescheduled IS NOT NULL)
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
