-- SLICE-002, the close-out of the repair pass (the Product Owner's instruction of 15 December 2026 and the re-audit it answers: H4, H6, M2 and M5), forward from
-- 0211, which stands as it was reviewed. No table, no column, no key, no grant to a login, no reason and no setting: functions, one reader of the day's end that
-- takes the instant it is asked at, and two triggers of the call's marker.
--> statement-breakpoint
-- THE END OF A HUB'S OPERATING DAY AS ITS SETTING SAID AT AN INSTANT (D-02-38; the audit's M2): the version of `delivery_operating_day_end` in force at the
-- instant, as 0203 reads the one in force now (which is this function asked at the start of the transaction). Unset it refuses `SETTING_MISSING`, a value
-- that is not a time `SETTING_INVALID`: no default, no midnight.
CREATE FUNCTION melarc.operating_day_closes_at_as_of(p_hub uuid, p_service_date date, p_at timestamptz) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  kept jsonb;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  SELECT h.value INTO kept FROM public.hub_setting AS h
   WHERE h.hub_id = p_hub AND h.setting_key = 'delivery_operating_day_end' AND h.scope_ref = '' AND h.effective_from <= p_at
   ORDER BY h.effective_from DESC, h.version DESC LIMIT 1;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF kept IS NULL THEN
    RAISE EXCEPTION 'the end of the operating day is not set for this hub' USING ERRCODE = '23514', DETAIL = 'reason=SETTING_MISSING', HINT = 'rule=operating_day_end';
  END IF;
  IF pg_catalog.jsonb_typeof(kept) <> 'string' OR (kept #>> '{}') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
    RAISE EXCEPTION 'the end of the operating day is not a time of day' USING ERRCODE = '23514', DETAIL = 'reason=SETTING_INVALID', HINT = 'rule=operating_day_end';
  END IF;
  RETURN (p_service_date + (kept #>> '{}')::time) AT TIME ZONE 'Africa/Accra';
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.operating_day_closes_at_as_of(uuid, date, timestamptz) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.operating_day_closes_at_as_of(uuid, date, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.operating_day_closes_at_as_of(uuid, date, timestamptz) TO melarc_owner;
--> statement-breakpoint
-- Restated from 0203: the end of the day as the setting says at the start of the transaction, the one reader of the setting being the function above.
CREATE OR REPLACE FUNCTION melarc.operating_day_closes_at(p_hub uuid, p_service_date date) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RETURN melarc.operating_day_closes_at_as_of(p_hub, p_service_date, pg_catalog.transaction_timestamp());
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.operating_day_closes_at(uuid, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.operating_day_closes_at(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.operating_day_closes_at(uuid, date) TO melarc_owner;
--> statement-breakpoint
-- WHETHER A DAY HAD ENDED AT AN INSTANT: the one comparison of the day's end (the cutoff is reached at its minute, `>=`), with the instant given, so that it is
-- proved at the equality with no clock to move. NULL while the hub has set no end.
CREATE FUNCTION melarc.operating_day_ended_at(p_hub uuid, p_service_date date, p_at timestamptz) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  why text;
BEGIN
  RETURN p_at >= melarc.operating_day_closes_at_as_of(p_hub, p_service_date, p_at);
EXCEPTION WHEN check_violation THEN
  GET STACKED DIAGNOSTICS why = PG_EXCEPTION_DETAIL;
  IF why IS DISTINCT FROM 'reason=SETTING_MISSING' THEN
    RAISE;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.operating_day_ended_at(uuid, date, timestamptz) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.operating_day_ended_at(uuid, date, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.operating_day_ended_at(uuid, date, timestamptz) TO melarc_owner;
--> statement-breakpoint
-- Restated from 0207: whether the day has ended now, by the database's clock at the instant of the question and the setting in force at that instant.
CREATE OR REPLACE FUNCTION melarc.operating_day_ended(p_hub uuid, p_service_date date) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RETURN melarc.operating_day_ended_at(p_hub, p_service_date, pg_catalog.clock_timestamp());
END
$$;
--> statement-breakpoint
-- WHETHER AN APPROVAL HAD REACHED THE END OF ITS DAY (R4 section 4.2 decision 4: an approval ends at the first ending event; the audit's M2). The end of the day
-- is what the setting in force at each moment of the approval's life says, and **an end that was reached stays reached**: whatever the setting becomes after,
-- by an extension, by a later one that comes into force, or by a shortening put back, the approval is not usable again. A change made before the end was
-- reached moves it (the day goes on). Over the setting's history, which only grows: for each stretch of the approval's life with one version in force, the day
-- ended in it when its end, or the stretch's start if that came later, falls inside the stretch and not after `p_now`. A stretch with no end set judges
-- nothing; an end that is not a time closes the day.
CREATE FUNCTION melarc.approval_day_ended(p_hub uuid, p_service_date date, p_since timestamptz, p_now timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  starts timestamptz[];
  stretch_start timestamptz;
  stretch_end timestamptz;
  closes timestamptz;
  reached timestamptz;
  why text;
BEGIN
  IF p_since IS NULL OR p_now IS NULL OR p_now < p_since THEN
    RETURN false;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  SELECT coalesce(pg_catalog.array_agg(x.moment ORDER BY x.moment), ARRAY[]::timestamptz[]) INTO starts
    FROM (SELECT DISTINCT h.effective_from AS moment FROM public.hub_setting AS h
           WHERE h.hub_id = p_hub AND h.setting_key = 'delivery_operating_day_end' AND h.scope_ref = ''
             AND h.effective_from > p_since AND h.effective_from <= p_now) AS x;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  starts := ARRAY[p_since] || starts;
  FOR place IN 1 .. pg_catalog.cardinality(starts) LOOP
    stretch_start := starts[place];
    stretch_end := CASE WHEN place < pg_catalog.cardinality(starts) THEN starts[place + 1] END;
    BEGIN
      closes := melarc.operating_day_closes_at_as_of(p_hub, p_service_date, stretch_start);
    EXCEPTION WHEN check_violation THEN
      GET STACKED DIAGNOSTICS why = PG_EXCEPTION_DETAIL;
      IF why = 'reason=SETTING_MISSING' THEN
        CONTINUE;
      END IF;
      RETURN true;
    END;
    reached := GREATEST(stretch_start, closes);
    IF reached <= p_now AND (stretch_end IS NULL OR reached < stretch_end) THEN
      RETURN true;
    END IF;
  END LOOP;
  RETURN false;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.approval_day_ended(uuid, date, timestamptz, timestamptz) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.approval_day_ended(uuid, date, timestamptz, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.approval_day_ended(uuid, date, timestamptz, timestamptz) TO melarc_owner;
--> statement-breakpoint
-- The staff's read of an approval asks whether its day has ended, as it stood from the moment the approval was given (0211 asked the setting now).
DROP FUNCTION melarc.approval_is_expired(uuid, date);
--> statement-breakpoint
CREATE FUNCTION melarc.approval_is_expired(p_hub uuid, p_service_date date, p_approved_at timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR pg_catalog.split_part(coalesce(pg_catalog.current_setting('melarc.authorization_key', true), ''), '.', 1) <> 'dispatch' THEN
    RAISE EXCEPTION 'the day of an approval is read by staff under a key of dispatch' USING ERRCODE = '42501';
  END IF;
  IF p_service_date < (pg_catalog.clock_timestamp() AT TIME ZONE 'Africa/Accra')::date THEN
    RETURN true;
  END IF;
  RETURN melarc.approval_day_ended(p_hub, p_service_date, p_approved_at, pg_catalog.clock_timestamp());
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.approval_is_expired(uuid, date, timestamptz) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.approval_is_expired(uuid, date, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.approval_is_expired(uuid, date, timestamptz) TO melarc_api_runtime;
--> statement-breakpoint
-- THE RELEASE OF A RUN (M2), restated from 0211: a run is released on its day **and before the hub has ended it**, judged after the run is locked, at the
-- instant of the check: a rider's calls on a draft end with the day, so a release after it would begin calls nobody can make. The refusal is the one of a
-- run released on another day (`not_service_day`).
CREATE OR REPLACE FUNCTION melarc.release_delivery_run(p_run uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  run public.delivery_run%ROWTYPE;
  orders uuid[];
  work integer;
  failures text[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.run.assign' THEN
    RAISE EXCEPTION 'a run is released by staff under the key that assigns its rider' USING ERRCODE = '42501';
  END IF;
  SELECT r.* INTO run FROM public.delivery_run AS r
   WHERE r.id = p_run AND (melarc.hub_scope_mode() = 'ALL' OR r.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such delivery run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  IF run.state <> 'DRAFT' THEN
    RAISE EXCEPTION 'only a draft is released' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_draft';
  END IF;
  IF run.assigned_rider_id IS NULL THEN
    RAISE EXCEPTION 'a run is released to its rider' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=no_rider';
  END IF;
  IF run.released_for_confirmation_at IS NOT NULL THEN
    RETURN false;
  END IF;
  IF run.service_date IS DISTINCT FROM (pg_catalog.transaction_timestamp() AT TIME ZONE 'Africa/Accra')::date THEN
    RAISE EXCEPTION 'a run is released on its day' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_service_day';
  END IF;
  IF NOT melarc.service_day_open(run.responsible_hub_id, run.service_date) THEN
    RAISE EXCEPTION 'a run is released before the hub has ended its day' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_service_day';
  END IF;
  SELECT pg_catalog.array_agg(s.order_id) INTO orders FROM public.delivery_stop AS s
   WHERE s.delivery_run_id = p_run AND s.state = 'PENDING' AND s.released_at IS NULL;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT pg_catalog.count(*) INTO work FROM melarc.delivery_order_rows(coalesce(orders, ARRAY[]::uuid[])) AS o
   WHERE o.commercial_state IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE') AND o.committed_date = run.service_date
     AND o.lane = 'DOORSTEP' AND o.confirmation_state IN ('AWAITING_ATTEMPT', 'CONFIRMED')
     AND NOT melarc.order_planning_held(o.vendor_held, o.parcel_held, o.dispute_held, o.held_through, run.service_date);
  IF work = 0 THEN
    RAISE EXCEPTION 'the run has no parcel to call about' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=no_eligible_work';
  END IF;
  PERFORM pg_catalog.set_config('melarc.task_capability', 'rider_readiness', true);
  failures := melarc.rider_readiness_rows(run.assigned_rider_id, run.service_date);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF pg_catalog.cardinality(failures) > 0 THEN
    RAISE EXCEPTION 'the rider is not ready' USING ERRCODE = '23514',
      DETAIL = CASE WHEN failures && ARRAY['rider_not_active', 'not_checked_in', 'no_device'] THEN 'reason=RIDER_UNAVAILABLE' ELSE 'reason=NO_SERVICEABLE_MOTORCYCLE' END,
      HINT = 'rule=rider_not_ready';
  END IF;
  UPDATE public.delivery_run SET released_for_confirmation_at = pg_catalog.clock_timestamp(), released_for_confirmation_by = melarc.current_principal_id()
   WHERE id = p_run;
  RETURN true;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.release_delivery_run(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.release_delivery_run(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.release_delivery_run(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE RIDER'S PLAN OF A DRAFT, restated from 0211 (M2 and the audit's note on H7): the recipient's number is shown while the rider holds the call (the run
-- released and its day not ended), and the private direction written for a stop only while the stop is the run's: a stop that has left the run is history
-- (its place, state and reason) and nothing of the parcel's.
CREATE OR REPLACE FUNCTION melarc.rider_draft_stops(p_run uuid)
RETURNS TABLE (
  id uuid,
  order_id uuid,
  sequence integer,
  state text,
  refined_location_note text,
  skip_reason_code text,
  new_since_release boolean,
  confirmation_state text,
  order_code text,
  sender_name text,
  recipient_name text,
  recipient_phone text,
  destination jsonb,
  zone_name text,
  committed_date date,
  payer_intent text,
  recipient_minor bigint,
  size_class text,
  is_high_value boolean,
  is_serialized_goods boolean,
  parcel_photo_evidence_id uuid,
  visit_group integer
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  released timestamptz;
  hub uuid;
  day date;
  callable boolean;
  calls jsonb;
  stops jsonb;
BEGIN
  SELECT d.released_for_confirmation_at, d.responsible_hub_id, d.service_date INTO released, hub, day FROM melarc.rider_draft_runs() AS d WHERE d.id = p_run;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  callable := released IS NOT NULL AND melarc.service_day_open(hub, day);
  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', s.id, 'order_id', s.order_id, 'sequence', s.sequence, 'state', s.state, 'note', s.refined_location_note,
           'skip', s.skip_snapshot ->> 'reason_code', 'live', s.released_at IS NULL, 'new', released IS NOT NULL AND s.created_at > released))
    INTO stops FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_run;
  -- As the caller: the calls the rider holds (those of a released run alone).
  SELECT pg_catalog.jsonb_object_agg(c.order_id::text, c.state) INTO calls
    FROM public.recipient_confirmation AS c
   WHERE c.order_id IN (SELECT (x.value ->> 'order_id')::uuid FROM pg_catalog.jsonb_array_elements(coalesce(stops, '[]'::jsonb)) AS x);
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_card', true);
  RETURN QUERY
    SELECT (x.value ->> 'id')::uuid, (x.value ->> 'order_id')::uuid, (x.value ->> 'sequence')::integer, x.value ->> 'state',
           CASE WHEN (x.value ->> 'live')::boolean THEN x.value ->> 'note' END,
           x.value ->> 'skip', (x.value ->> 'new')::boolean, calls ->> (x.value ->> 'order_id'),
           o.code, coalesce(v.trading_name, v.legal_name, a.name), o.recipient ->> 'name',
           CASE WHEN callable AND (x.value ->> 'live')::boolean THEN o.recipient ->> 'phone' END,
           terms.place -> 'location', terms.place -> 'destination_zone_snapshot' ->> 'zone_name', commitment.committed_date,
           o.payer_allocation ->> 'payer_intent', (o.payer_allocation ->> 'recipient_minor')::bigint, o.size_class, o.is_high_value,
           o.is_serialized_goods, coalesce(p.door_photo_evidence_id, p.hub_photo_evidence_id),
           -- The stops of one visit, as a number of this run alone: the number it is made of never leaves the database before the release.
           CASE WHEN o.id IS NOT NULL THEN pg_catalog.dense_rank() OVER (ORDER BY melarc.visit_text(o.recipient ->> 'name'), pg_catalog.btrim(coalesce(o.recipient ->> 'phone', '')),
                  melarc.visit_text(terms.place -> 'destination_zone_snapshot' ->> 'zone_name'), melarc.visit_text(terms.place -> 'location' ->> 'address'),
                  melarc.visit_text(terms.place -> 'location' ->> 'landmark'), o.id IS NULL)::integer END
      FROM pg_catalog.jsonb_array_elements(coalesce(stops, '[]'::jsonb)) AS x
      LEFT JOIN public."order" AS o ON o.id = (x.value ->> 'order_id')::uuid AND (x.value ->> 'live')::boolean
      LEFT JOIN LATERAL (SELECT melarc.order_terms_in_force(o.id) AS place) AS terms ON o.id IS NOT NULL
      LEFT JOIN LATERAL (SELECT k.committed_date FROM public.delivery_commitment AS k
                          WHERE k.order_id = o.id AND k.superseded_at IS NULL ORDER BY k.sequence DESC LIMIT 1) AS commitment ON true
      LEFT JOIN public.vendor_organization AS v ON v.id = o.vendor_organization_id
      LEFT JOIN public.ad_hoc_sender AS a ON a.id = o.ad_hoc_sender_id
      LEFT JOIN public.intake_parcel AS p ON p.id = o.intake_parcel_id
     ORDER BY (x.value ->> 'sequence')::integer;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_draft_stops(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_draft_stops(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_draft_stops(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE CARRIED PARCELS OF A CANCELLED RUN (H4; R3 section 3.7 decision 5), restated from 0211: every parcel the cancellation released that an approval of this
-- run had carried, **the latest approval that carried it** (whatever became of that approval, and whatever a later approval of the run said of the parcel:
-- the rider's callback and a normal approval do not lift the hold) is held to a later day, with that approval as its source. No promise is moved and nothing is
-- deleted; a parcel the run no longer held keeps its holder's say; a repeat writes nothing.
CREATE OR REPLACE FUNCTION melarc.restrict_carried_parcels() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  INSERT INTO public.delivery_carry_restriction (id, order_id, responsible_hub_id, held_through, source_run_id, source_approval_id)
  SELECT pg_catalog.uuidv7(), s.order_id, s.responsible_hub_id, NEW.service_date, NEW.id, carried.approval_id
    FROM public.delivery_stop AS s
    JOIN LATERAL (SELECT p.approval_id
                    FROM public.delivery_run_approval_parcel AS p
                    JOIN public.delivery_run_approval AS a ON a.id = p.approval_id
                   WHERE a.delivery_run_id = NEW.id AND p.order_id = s.order_id AND p.clearance = 'CARRIED'
                   ORDER BY a.approved_at DESC, a.id DESC
                   LIMIT 1) AS carried ON true
   WHERE s.delivery_run_id = NEW.id AND s.skip_snapshot ->> 'reason_code' = 'RUN_CANCELLED' AND s.released_at = NEW.cancelled_at
  ON CONFLICT (order_id, source_run_id) DO NOTHING;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.restrict_carried_parcels() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.restrict_carried_parcels() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.restrict_carried_parcels() TO melarc_owner;
--> statement-breakpoint
-- WHETHER A PARCEL WAS REALLY NOT REACHED THAT DAY (H6), restated from 0211: its record awaits another call, the facts are the current ones, **the last call
-- about them that was not superseded is a miss of that day for a reason of the customer's side** (an earlier miss followed by an incorrect number, a third
-- party's answer, a call Melarc could not make or any other outcome proves nothing about what the parcel now waits for), and no dispute is open. Read as whoever
-- calls it.
CREATE OR REPLACE FUNCTION melarc.failed_contact_evidence(p_order uuid, p_day date) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (
           SELECT 1
             FROM public.recipient_confirmation AS c
            WHERE c.order_id = p_order AND c.state = 'ATTEMPTED_NO_ANSWER'
              AND (SELECT a.reason_snapshot ->> 'reason_code' IN ('NO_ANSWER', 'NOT_REACHABLE', 'WENT_TO_VOICEMAIL', 'PHONE_SWITCHED_OFF')
                          AND (a.performed_at AT TIME ZONE 'Africa/Accra')::date = p_day
                     FROM public.recipient_contact_attempt AS a
                    WHERE a.order_id = p_order AND a.checkpoint = 'PRE_DISPATCH' AND NOT a.superseded
                      AND a.contact_version_id = (SELECT v.id FROM public.recipient_contact_version AS v WHERE v.order_id = p_order ORDER BY v.generation DESC LIMIT 1)
                    ORDER BY a.performed_at DESC, a.id DESC
                    LIMIT 1))
     AND NOT EXISTS (SELECT 1 FROM melarc.open_disputes(ARRAY[p_order]))
$$;
--> statement-breakpoint
-- THE RUN A CALLBACK RESTORES INTO (H6; R1 section 1.2), restated from 0211: the run of the LATEST release of the order's stops, when no stop holds the parcel
-- and that release was a removal for failed contact made while this rider was assigned, from a released draft the rider still holds, on its day, while that
-- day is open, **and made in the run's CURRENT release and under its CURRENT assignment**: the removal came after the release the run now holds (a run
-- cancelled, reopened and released again is a new release, with or without a stop written by its cancellation to say so) and after the assignment the rider
-- now has (a rider the run left and took again is a new assignment). Read as the system under the capability of the call; NULL where there is none.
CREATE OR REPLACE FUNCTION melarc.callback_run(p_order uuid, p_rider uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  found uuid;
BEGIN
  IF p_order IS NULL OR p_rider IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  SELECT r.id INTO found
    FROM (SELECT s.delivery_run_id, s.responsible_hub_id, s.skip_snapshot, s.released_at FROM public.delivery_stop AS s
           WHERE s.order_id = p_order AND s.released_at IS NOT NULL
           ORDER BY s.released_at DESC, s.id DESC LIMIT 1) AS latest
    JOIN public.delivery_run AS r ON r.id = latest.delivery_run_id AND r.responsible_hub_id = latest.responsible_hub_id
   WHERE NOT EXISTS (SELECT 1 FROM public.delivery_stop AS live WHERE live.order_id = p_order AND live.released_at IS NULL)
     AND latest.skip_snapshot ->> 'reason_code' = 'STOP_REMOVED'
     AND coalesce((latest.skip_snapshot ->> 'failed_contact')::boolean, false)
     AND (latest.skip_snapshot ->> 'rider_id')::uuid = p_rider
     AND r.assigned_rider_id = p_rider AND r.state = 'DRAFT' AND r.released_for_confirmation_at IS NOT NULL
     AND melarc.service_day_open(r.responsible_hub_id, r.service_date)
     AND latest.released_at > r.released_for_confirmation_at
     AND r.assigned_at IS NOT NULL AND latest.released_at > r.assigned_at;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN found;
END
$$;
--> statement-breakpoint
-- WHETHER A RIDER HOLDS THE CALL OF AN ORDER, for a rider the question names (M5): a live stop of the order on a run assigned to it, the run dispatched or in
-- progress, or a released draft whose day has not ended; or the callback of a removal for failed contact. The reader of whoever holds a call as the rider's
-- own read states it (below), and what ends a marker of a call asks the same.
CREATE FUNCTION melarc.rider_holds_call_for(p_order uuid, p_rider uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT p_rider IS NOT NULL AND (EXISTS (
    SELECT 1
      FROM public.delivery_stop AS s
      JOIN public.delivery_run AS r ON r.id = s.delivery_run_id AND r.responsible_hub_id = s.responsible_hub_id
     WHERE s.order_id = p_order AND s.released_at IS NULL
       AND r.assigned_rider_id = p_rider
       AND (r.state IN ('DISPATCHED', 'IN_PROGRESS')
            OR (r.state = 'DRAFT' AND r.released_for_confirmation_at IS NOT NULL AND melarc.service_day_open(r.responsible_hub_id, r.service_date))))
    OR melarc.callback_run(p_order, p_rider) IS NOT NULL)
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_holds_call_for(uuid, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_holds_call_for(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_holds_call_for(uuid, uuid) TO melarc_owner;
--> statement-breakpoint
-- A rider holds the call of an order (restated from 0211): the rider who is asking, by the function above.
CREATE OR REPLACE FUNCTION melarc.rider_holds_call(p_order uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT melarc.principal_type() IS NOT DISTINCT FROM 'RIDER' AND melarc.rider_holds_call_for(p_order, melarc.current_rider_id())
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_holds_call(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_holds_call(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_holds_call(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE MARKERS OF A CALL THAT NO LONGER HAVE A HOLDER (M5): every live marker a rider placed on these orders whose rider does not hold the call any more ends
-- as `REASSIGNED`, the call left it (another rider, another draft, a removal, a cancellation or a callback that no longer stands). An officer's marker, a marker
-- of a rider that still holds the call, the history of the calls and the marker rows themselves are untouched. The orders are locked, as every writer of their
-- calls takes them, by the writers of the moves; this reads and ends as the system under the capability of the call.
CREATE FUNCTION melarc.end_unheld_rider_claims(p_orders uuid[]) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  ended integer;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  UPDATE public.recipient_call_claim AS k
     SET ended_at = pg_catalog.clock_timestamp(), ended_reason = 'REASSIGNED'
   WHERE k.order_id = ANY (p_orders) AND k.ended_at IS NULL AND k.claimed_by_actor_type = 'RIDER'
     AND NOT melarc.rider_holds_call_for(k.order_id, k.claimed_by);
  GET DIAGNOSTICS ended = ROW_COUNT;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN ended;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.end_unheld_rider_claims(uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.end_unheld_rider_claims(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.end_unheld_rider_claims(uuid[]) TO melarc_owner;
--> statement-breakpoint
-- A stop that leaves its run, or one that arrives on a run, moves the call of its parcel: the markers of riders that do not hold it any more end.
CREATE FUNCTION melarc.end_claims_of_moved_stop() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM melarc.end_unheld_rider_claims(ARRAY[NEW.order_id]);
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.end_claims_of_moved_stop() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.end_claims_of_moved_stop() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.end_claims_of_moved_stop() TO melarc_owner;
--> statement-breakpoint
CREATE TRIGGER "delivery_stop_left_claims" AFTER UPDATE OF released_at ON "delivery_stop"
  FOR EACH ROW WHEN (OLD.released_at IS NULL AND NEW.released_at IS NOT NULL)
  EXECUTE FUNCTION melarc.end_claims_of_moved_stop();
--> statement-breakpoint
CREATE TRIGGER "delivery_stop_arrived_claims" AFTER INSERT ON "delivery_stop"
  FOR EACH ROW WHEN (NEW.released_at IS NULL)
  EXECUTE FUNCTION melarc.end_claims_of_moved_stop();
--> statement-breakpoint
-- The marker of a call ends with the rider it marked (0211), restated: when a run takes another rider, every live marker of the former rider that it no
-- longer holds the call of ends, the parcels of the run and the parcels it could only call back included. The orders are locked first, in identifier order,
-- as every writer of a call takes them.
CREATE OR REPLACE FUNCTION melarc.end_claims_of_replaced_rider() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  held uuid[];
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  SELECT pg_catalog.array_agg(k.order_id) INTO held FROM public.recipient_call_claim AS k
   WHERE k.ended_at IS NULL AND k.claimed_by_actor_type = 'RIDER' AND k.claimed_by = OLD.assigned_rider_id;
  IF held IS NOT NULL THEN
    PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
    PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (held) ORDER BY o.id FOR NO KEY UPDATE;
    PERFORM melarc.end_unheld_rider_claims(held);
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.end_claims_of_replaced_rider() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.end_claims_of_replaced_rider() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.end_claims_of_replaced_rider() TO melarc_owner;
