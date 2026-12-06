-- S9.14 (SLICE-009, Milestone B; contract 5.134.0; state-machines.md section 27; permissions.md section 7; the Product Owner's decisions of 4 December 2026, D-09-03 and D-09-05 to D-09-07), forward-only: nothing an earlier migration created
-- is amended but the three functions restated whole below (the guard of 0158, the facts of 0040 and the names of 0158, each with the four keys added). Applied as melarc_migration_elevated. 0161 added the column of the grounds; this gives the four
-- acts of a rider's standing the keys that make them, in the caller's own staff context and by the pattern of 0158 (the decision) and 0040 (the device acts): a policy that names the authorization key of the act.
--
--   * THE FOUR ACTS, each under its own key, the rider's hub in the caller's grant:
--       - `setRiderAvailability`, `staff.rider_availability.set`: a move among `ACTIVE`, `INACTIVE` and `TEMPORARILY_UNAVAILABLE`;
--       - `suspendRider`, `staff.suspension.create`: from one of the three to `SUSPENDED`, with one of the four grounds;
--       - `reactivateRider`, `staff.suspension.lift`: from `SUSPENDED` to `ACTIVE`, with the grounds gone;
--       - `offboardRider`, `staff.identity.offboard`: from one of the three or from `SUSPENDED` to `OFFBOARDED`, for good.
--     The key is judged by the policy (which names it and the target status) and, **for the API's login**, again by the guard, which a policy cannot be (a policy names the key and not the move): a key makes its own moves and no other, and the
--     key of the decision (`staff.identity.approve`) makes none of them.
--   * THE MACHINE OF THE WHOLE STATUS, held by `melarc.rider_identity_transition_guard` **for every writer** (state-machines.md section 27): of the forty-two ordered pairs of two statuses only the sixteen of the table are accepted (the two decisions
--     of a pending rider, the six moves among the three availability statuses, the three suspensions, the lift and the four offboardings), `REJECTED` and `OFFBOARDED` are terminal, and nothing moves into `PENDING_APPROVAL`. **The grounds** are one of the
--     four (the CHECK of 0161), are required when a rider is suspended, kept while the suspension stands and absent in every other status (the second CHECK of 0161).
--   * WHAT THE ACTS END, in the transaction that makes them (D-09-05: every move out of `ACTIVE` ends the rider's session, none is restored on the way back). The act ends the sessions with the key's own reason (`ADMIN_REVOKED`, `SUSPENDED`,
--     `OFFBOARDED`), and the offboarding also the `ACTIVE` device (`REVOKED`) and a pending enrolment grant (`SUPERSEDED`), each only for the rider the act has locked: the arms below are bound to `melarc.locked_rider` (which
--     `melarc.rider_locked_facts` sets) and name no other table (the plan's stop condition: a session policy never names `rider_identity`). The lift ends nothing and restores nothing.
--   * WHETHER THE RIDER HOLDS A RUN (D-09-06: a derived fact that refuses nothing). `melarc.rider_holds_run` answers one boolean for a rider the caller's own read shows, as the system under a capability of its own (`rider_standing_check`),
--     for the one statement that asks whether the rider holds the custody of a pickup run that is `IN_PROGRESS` (the rider it is assigned to until a handover of it is completed, and then the receiver of the latest completed one) and reads no column of any run (the pattern of 0145, 0159 and 0106). The policy that admits the capability names the owner too, and the rows it admits
--     are the runs in progress and no others.
-- No `DELETE` is given to anyone, and no `UPDATE` of the phone, the name, the hub or the maker.

GRANT SELECT ("suspension_grounds") ON "rider_identity" TO melarc_api_runtime;
--> statement-breakpoint
GRANT UPDATE ("suspension_grounds") ON "rider_identity" TO melarc_api_runtime;
--> statement-breakpoint

-- The rider as the four acts read it and lock it (the record they answer, the row they take the identity lock on), and as each writes it: the target status each key may write, and the grounds it must carry or leave.
CREATE POLICY "rider_identity_standing_select" ON "rider_identity" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) IN ('staff.rider_availability.set', 'staff.suspension.create', 'staff.suspension.lift', 'staff.identity.offboard')
      AND (melarc.hub_scope_mode() = 'ALL' OR primary_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "rider_identity_standing_update" ON "rider_identity" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) IN ('staff.rider_availability.set', 'staff.suspension.create', 'staff.suspension.lift', 'staff.identity.offboard')
      AND (melarc.hub_scope_mode() = 'ALL' OR primary_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN (melarc.hub_scope_mode() = 'ALL' OR primary_hub_id = ANY (melarc.authorized_hub_ids()))
      AND (
           (current_setting('melarc.authorization_key', true) = 'staff.rider_availability.set' AND status IN ('ACTIVE', 'INACTIVE', 'TEMPORARILY_UNAVAILABLE'))
        OR (current_setting('melarc.authorization_key', true) = 'staff.suspension.create' AND status = 'SUSPENDED' AND suspension_grounds IS NOT NULL)
        OR (current_setting('melarc.authorization_key', true) = 'staff.suspension.lift' AND status = 'ACTIVE' AND suspension_grounds IS NULL)
        OR (current_setting('melarc.authorization_key', true) = 'staff.identity.offboard' AND status = 'OFFBOARDED')
      )
    ELSE false
  END
);
--> statement-breakpoint

-- The machine of the whole status, restated whole from 0158 (it keeps the maker, the once-written decision, the PIN's columns and the decision's clause of the API's login), with the pairs of the standing acts, the grounds and the key of each move.
CREATE OR REPLACE FUNCTION melarc.rider_identity_transition_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  acting_key text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  moved boolean := NEW.status IS DISTINCT FROM OLD.status;
  availability text[] := ARRAY['ACTIVE', 'INACTIVE', 'TEMPORARILY_UNAVAILABLE'];
BEGIN
  IF NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'a rider keeps its maker' USING ERRCODE = '23514', CONSTRAINT = 'rider_identity_identity_kept';
  END IF;

  -- The table of state-machines.md section 27, for every writer: a pending rider is decided (approved or rejected); one of the three availability statuses moves to another of them, to `SUSPENDED` or to `OFFBOARDED`; a suspended
  -- rider is reactivated or offboarded. `REJECTED` and `OFFBOARDED` are final and nothing moves into `PENDING_APPROVAL`.
  IF moved AND NOT (
       (OLD.status = 'PENDING_APPROVAL' AND NEW.status IN ('ACTIVE', 'REJECTED'))
    OR (OLD.status = ANY (availability) AND (NEW.status = ANY (availability) OR NEW.status IN ('SUSPENDED', 'OFFBOARDED')))
    OR (OLD.status = 'SUSPENDED' AND NEW.status IN ('ACTIVE', 'OFFBOARDED'))
  ) THEN
    RAISE EXCEPTION 'a rider does not move from % to %', OLD.status, NEW.status USING ERRCODE = '23514', CONSTRAINT = 'rider_identity_transition';
  END IF;

  -- The grounds: a rider is suspended with one of the four, and they are kept while the suspension stands (they leave with the lift or the offboarding, which the second CHECK of 0161 holds).
  IF moved AND NEW.status = 'SUSPENDED' AND NEW.suspension_grounds IS NULL THEN
    RAISE EXCEPTION 'a rider is suspended with its grounds' USING ERRCODE = '23514', CONSTRAINT = 'rider_identity_suspension_has_grounds';
  END IF;
  IF OLD.status = 'SUSPENDED' AND NEW.status = 'SUSPENDED' AND NEW.suspension_grounds IS DISTINCT FROM OLD.suspension_grounds THEN
    RAISE EXCEPTION 'the grounds of a suspension in force are kept' USING ERRCODE = '23514', CONSTRAINT = 'rider_identity_grounds_kept';
  END IF;

  -- The decision is written once, with the move out of pending, and kept by every later write.
  IF OLD.status <> 'PENDING_APPROVAL' AND (
       NEW.approved_by IS DISTINCT FROM OLD.approved_by
    OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
    OR NEW.decision_reason_code IS DISTINCT FROM OLD.decision_reason_code) THEN
    RAISE EXCEPTION 'the decision on a rider is written once, with the decision, and kept' USING ERRCODE = '23514', CONSTRAINT = 'rider_identity_decision_kept';
  END IF;

  -- WHO MAY WRITE WHAT, for the API's login (the pattern of 0029). The login holds UPDATE of the PIN's columns for the authentication capability and of the status, the decision and the grounds for the acts below; a policy names the key of an
  -- operation and cannot name a move, so the guard, which fires for every writer, holds both:
  --   * a STAFF context never writes the PIN, its generation or its lockout: they are the authentication capability's;
  --   * the API's login changes the status, the decision or the grounds only as the act whose key it holds makes that move: the decision of a pending rider (`staff.identity.approve`, with the caller as the checker), an availability move
  --     (`staff.rider_availability.set`), a suspension (`staff.suspension.create`), its lift (`staff.suspension.lift`) or an offboarding (`staff.identity.offboard`). The `authentication` label, any other key and every other move are refused here.
  IF melarc.principal_type() = 'STAFF' AND (
       NEW.pin_hash IS DISTINCT FROM OLD.pin_hash
    OR NEW.pin_established_at IS DISTINCT FROM OLD.pin_established_at
    OR NEW.credential_generation IS DISTINCT FROM OLD.credential_generation
    OR NEW.failed_attempt_count IS DISTINCT FROM OLD.failed_attempt_count
    OR NEW.locked_until IS DISTINCT FROM OLD.locked_until
  ) THEN
    RAISE EXCEPTION 'a staff member does not write the PIN of a rider or its lockout' USING ERRCODE = '42501';
  END IF;
  IF current_user = 'melarc_api_runtime'
     AND (moved
       OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
       OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
       OR NEW.decision_reason_code IS DISTINCT FROM OLD.decision_reason_code
       OR NEW.suspension_grounds IS DISTINCT FROM OLD.suspension_grounds)
     AND NOT (
          melarc.principal_type() = 'STAFF'
      AND (
           (acting_key = 'staff.identity.approve' AND OLD.status = 'PENDING_APPROVAL' AND NEW.approved_by = melarc.current_principal_id())
        OR (acting_key = 'staff.rider_availability.set' AND OLD.status = ANY (availability) AND NEW.status = ANY (availability))
        OR (acting_key = 'staff.suspension.create' AND OLD.status = ANY (availability) AND NEW.status = 'SUSPENDED')
        OR (acting_key = 'staff.suspension.lift' AND OLD.status = 'SUSPENDED' AND NEW.status = 'ACTIVE')
        OR (acting_key = 'staff.identity.offboard' AND (OLD.status = ANY (availability) OR OLD.status = 'SUSPENDED') AND NEW.status = 'OFFBOARDED')
      )
     ) THEN
    RAISE EXCEPTION 'a rider’s status, decision and grounds change only in the act whose key the caller holds' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_identity_transition_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_identity_transition_guard() FROM PUBLIC;
--> statement-breakpoint

-- What an administrative act on a rider reads under the rider's lock, as 0040 wrote it, for the four keys of a rider's standing as well as the three of its device (same signature, same answer: the rider's row is locked in the caller's own context, the
-- transaction is bound to it and the facts are read in a statement of their own after the lock).
CREATE OR REPLACE FUNCTION melarc.rider_locked_facts(p_id uuid)
RETURNS TABLE (
  rider_id uuid,
  status text,
  primary_hub_id uuid,
  pin_established boolean,
  credential_generation integer,
  active_device_id uuid,
  active_devices integer,
  revoked_devices integer,
  replaced_devices integer
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  locked uuid;
BEGIN
  IF previous_type <> 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN (
          'staff.device.register', 'staff.device.reregister', 'staff.device.revoke',
          'staff.rider_availability.set', 'staff.suspension.create', 'staff.suspension.lift', 'staff.identity.offboard') THEN
    RAISE EXCEPTION 'the facts an act reads under a rider''s lock are read by the three device keys and the four keys of a rider''s standing alone' USING ERRCODE = '42501';
  END IF;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'a mutation reads under its locks at read committed, in no other level' USING ERRCODE = '25000';
  END IF;
  IF p_id IS NULL THEN
    RAISE EXCEPTION 'the facts are asked for one rider' USING ERRCODE = '22023';
  END IF;

  -- The rider the transaction acts on is none until one is locked in the caller's scope.
  PERFORM pg_catalog.set_config('melarc.locked_rider', '', true);
  SELECT r.id INTO locked FROM public.rider_identity AS r WHERE r.id = p_id FOR NO KEY UPDATE;
  IF locked IS NULL THEN
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('melarc.locked_rider', locked::text, true);

  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'authentication', true);
  RETURN QUERY
    SELECT r.id, r.status, r.primary_hub_id, (r.pin_established_at IS NOT NULL), r.credential_generation::integer,
           (SELECT d.id FROM public.registered_device AS d WHERE d.rider_identity_id = r.id AND d.status = 'ACTIVE'),
           (SELECT pg_catalog.count(*)::integer FROM public.registered_device AS d WHERE d.rider_identity_id = r.id AND d.status = 'ACTIVE'),
           (SELECT pg_catalog.count(*)::integer FROM public.registered_device AS d WHERE d.rider_identity_id = r.id AND d.status = 'REVOKED'),
           (SELECT pg_catalog.count(*)::integer FROM public.registered_device AS d WHERE d.rider_identity_id = r.id AND d.status = 'REPLACED')
      FROM public.rider_identity AS r
     WHERE r.id = locked;

  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_locked_facts(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_locked_facts(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_locked_facts(uuid) TO melarc_api_runtime;
--> statement-breakpoint

-- The names on an application (0158), for the four keys of a rider's standing too: the record an act answers names the two officers to the reader who may see them, under the key of the act.
CREATE OR REPLACE FUNCTION melarc.rider_application_names(p_rider_ids uuid[])
RETURNS TABLE (staff_id uuid, display_name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  staff_ids uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN (
          'dispatch.read', 'staff.identity.create', 'staff.identity.approve',
          'staff.rider_availability.set', 'staff.suspension.create', 'staff.suspension.lift', 'staff.identity.offboard') THEN
    RAISE EXCEPTION 'the names on a rider application are read by the officers who read, make, decide and stand riders, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_rider_ids IS NULL OR pg_catalog.cardinality(p_rider_ids) > 1000 THEN
    RAISE EXCEPTION 'the names are asked for at most a thousand riders at a time' USING ERRCODE = '22023';
  END IF;
  -- As the caller: the officers named on the riders the caller may see.
  SELECT coalesce(pg_catalog.array_agg(DISTINCT x.actor), ARRAY[]::uuid[]) INTO staff_ids FROM (
    SELECT r.created_by AS actor FROM public.rider_identity AS r WHERE r.id = ANY (p_rider_ids)
    UNION
    SELECT r.approved_by FROM public.rider_identity AS r WHERE r.id = ANY (p_rider_ids)
  ) AS x WHERE x.actor IS NOT NULL;
  -- As the system, for the one statement that reads the names of those ids and no other column (the capability of 0106).
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'receiving_names', true);
  RETURN QUERY SELECT t.id, t.full_name FROM public.staff_identity AS t WHERE t.id = ANY (staff_ids) ORDER BY t.id;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_application_names(uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_application_names(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_application_names(uuid[]) TO melarc_api_runtime;
--> statement-breakpoint

-- The devices of the rider, read under the four keys (the record an act answers lists every device the rider has held, and the ETag it compares is the digest of that list): the policy of 0040 for the device keys, for these.
CREATE POLICY "registered_device_standing_select" ON "registered_device" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) IN ('staff.rider_availability.set', 'staff.suspension.create', 'staff.suspension.lift', 'staff.identity.offboard')
      AND principal_type = 'RIDER'
      AND EXISTS (SELECT 1 FROM rider_identity AS r WHERE r.id = registered_device.rider_identity_id)
    ELSE false
  END
);
--> statement-breakpoint

-- The offboarding ends the ACTIVE device of the rider the act has locked, as REVOKED, on the database's clock and in no other way (the arm of `revokeRiderDevice`, for this key).
CREATE POLICY "registered_device_offboard_update" ON "registered_device" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'staff.identity.offboard'
      AND principal_type = 'RIDER' AND status = 'ACTIVE'
      AND rider_identity_id = nullif(current_setting('melarc.locked_rider', true), '')::uuid
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'staff.identity.offboard'
      AND status = 'REVOKED' AND ended_at <= clock_timestamp() + interval '5 seconds'
    ELSE false
  END
);
--> statement-breakpoint

-- The offboarding ends a pending enrolment or re-registration grant of the rider the act has locked, as SUPERSEDED: it reads those grants and ends them, and does nothing else to the table (the delivery worker, which reads this table too, has no
-- privilege on the rider tables, so the arms name no other table).
CREATE POLICY "setup_grant_rider_offboard_select" ON "setup_grant" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'staff.identity.offboard'
      AND principal_type = 'RIDER'
      AND principal_id = nullif(current_setting('melarc.locked_rider', true), '')::uuid
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "setup_grant_rider_offboard_update" ON "setup_grant" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'staff.identity.offboard'
      AND principal_type = 'RIDER' AND state = 'PENDING'
      AND principal_id = nullif(current_setting('melarc.locked_rider', true), '')::uuid
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'staff.identity.offboard'
      AND state = 'SUPERSEDED'
    ELSE false
  END
);
--> statement-breakpoint

-- The sessions of the rider whose standing changes: seen and ended, for the rider the act has locked and no other, with the reason of the act's own key. An availability move ends them as `ADMIN_REVOKED` (the application ends them only on a move out
-- of `ACTIVE`), a suspension as `SUSPENDED`, an offboarding as `OFFBOARDED`; the lift names none, because it ends nothing and restores nothing. No arm names `rider_identity`: the binding is the lock's.
CREATE POLICY "session_rider_standing_select" ON "session" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) IN ('staff.rider_availability.set', 'staff.suspension.create', 'staff.identity.offboard')
      AND principal_type = 'RIDER'
      AND principal_id = nullif(current_setting('melarc.locked_rider', true), '')::uuid
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "session_rider_standing_update" ON "session" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) IN ('staff.rider_availability.set', 'staff.suspension.create', 'staff.identity.offboard')
      AND principal_type = 'RIDER'
      AND terminated_at IS NULL
      AND principal_id = nullif(current_setting('melarc.locked_rider', true), '')::uuid
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN terminated_at IS NOT NULL
      AND termination_reason = CASE current_setting('melarc.authorization_key', true)
        WHEN 'staff.rider_availability.set' THEN 'ADMIN_REVOKED'
        WHEN 'staff.suspension.create' THEN 'SUSPENDED'
        WHEN 'staff.identity.offboard' THEN 'OFFBOARDED'
      END
    ELSE false
  END
);
--> statement-breakpoint

-- WHETHER THE RIDER HOLDS A RUN: the runs in progress and the handovers that are completed, for the capability and for the owner alone. A statement of any other login that asserts the label reaches no row. **Who holds a run is who holds its custody**
-- (`melarc.run_custody_holder`, 0067): the rider the run is assigned to until a handover of it is completed, and then the receiver of the latest completed one (the hub, if the hub received it); the run's `assigned_rider_id` is never rewritten
-- to effect a transfer (state-machines.md section 4.1), so a rider is told to hold the goods only while custody is theirs.
CREATE POLICY "pickup_manifest_standing_check_read" ON "pickup_manifest" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'rider_standing_check' AND current_user = 'melarc_owner' AND state = 'IN_PROGRESS'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "run_custody_handover_standing_check_read" ON "run_custody_handover" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'rider_standing_check' AND current_user = 'melarc_owner' AND state = 'COMPLETED'
    ELSE false
  END
);
--> statement-breakpoint
-- The one boolean (D-09-06): whether the rider holds the custody of a pickup run that is in progress. It judges the caller first, as the caller: staff under the roster's key or one of the four keys, for a rider the caller's own read shows (a rider the
-- scope hides is answered as one that holds no run, and nothing says it exists; the keys are those under which the record of a rider is read and answered: the roster's, the maker's and the checker's, and the four of its standing), and only then asserts the capability for the one statement that asks the runs and their completed handovers. It reads no column of a run, and it refuses nothing: it is a fact
-- the answer carries.
CREATE FUNCTION melarc.rider_holds_run(p_rider_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  shown boolean;
  holds boolean;
BEGIN
  IF previous_type <> 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN (
          'dispatch.read', 'staff.identity.create', 'staff.identity.approve',
          'staff.rider_availability.set', 'staff.suspension.create', 'staff.suspension.lift', 'staff.identity.offboard') THEN
    RAISE EXCEPTION 'whether a rider holds a run is read by the officers who read, make, decide and stand riders, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_rider_id IS NULL THEN
    RAISE EXCEPTION 'the answer is asked for one rider' USING ERRCODE = '22023';
  END IF;
  -- As the caller: the rider must be one the caller's own read shows.
  SELECT EXISTS (SELECT 1 FROM public.rider_identity AS r WHERE r.id = p_rider_id) INTO shown;
  IF NOT shown THEN
    RETURN false;
  END IF;
  -- As the system, for the one existence test.
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'rider_standing_check', true);
  SELECT EXISTS (
    SELECT 1
      FROM public.pickup_manifest AS m
     WHERE m.state = 'IN_PROGRESS'
       AND (m.assigned_rider_id = p_rider_id
            OR EXISTS (SELECT 1 FROM public.run_custody_handover AS h WHERE h.manifest_id = m.id AND h.state = 'COMPLETED' AND h.to_rider_id = p_rider_id))
       AND melarc.run_custody_holder(m.id) = p_rider_id
  ) INTO holds;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN holds;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_holds_run(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_holds_run(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_holds_run(uuid) TO melarc_api_runtime;
