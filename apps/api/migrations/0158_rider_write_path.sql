-- S9.5 (SLICE-009, Milestone A; contract 5.133.0; state-machines.md section 27; permissions.md section 6), forward-only: nothing an earlier migration created is amended but the fixture's insert policy and function, which are restated whole
-- below. Applied as melarc_migration_elevated. 0157 added the columns; this gives the two acts the keys that make them, in the caller's own staff context and by the pattern of migrations 0029 (a staff profile) and 0137 and 0138
-- (a vendor organisation): a policy that names the authorization key of the operation.
--
--   * THE CREATION (`createRiderIdentity`, `staff.identity.create`: Ops Staff and Senior Ops at their own hub, Platform Admin at every hub; the two keys a staff profile uses, with the extension written in permissions.md section 6).
--     The statement inserts the rider `PENDING_APPROVAL`, made by the caller, undecided, with no PIN, in a hub of the caller's grant and with a number outside the range the fixtures use; the creator reads back the one row it made while it
--     is pending and no other rider.
--   * THE DECISION (`approveRiderIdentity`, `staff.identity.approve`: Senior Ops at their own hub, Platform Admin at every hub). The approver reads the riders of its hubs and writes the four decision columns of one of them, only to
--     `ACTIVE` or `REJECTED`, the decider being the caller. The decider is not the maker unless the acting grant is at tier P: the application states it first and the trigger below holds it for every writer (0138's pattern).
--   * THE MACHINE of the onboarding rows (state-machines.md section 27), held for every writer by `melarc.rider_identity_transition_guard`: a pending rider is decided once, to `ACTIVE` or `REJECTED`, with its checker and its moment;
--     a rejection is final; nothing moves into `PENDING_APPROVAL`; the maker is kept; the decision is kept by every later write. The moves among the other statuses (availability, suspension, offboarding) are Milestone B's and are not constrained
--     here. **For the API's login** the guard also holds the one thing a policy cannot (a policy names the key and not the column, and the login holds `UPDATE` of the PIN's columns for the authentication capability): the status and the
--     decision change only in the decision of a pending rider under `staff.identity.approve`, with the caller as the checker, and a staff context never writes the PIN or its lockout.
--   * THE CHECKER IS NOT THE MAKER, for every writer, unless the maker's bundle holds `staff.identity.approve` at tier P or the maker is the reserved system actor (the fixture): the trigger of 0138, for this table.
--   * THE NAMES on an application (`melarc.rider_application_names`), as `melarc.vendor_organization_names` (0140) gives them for an organisation: the display names of the makers and deciders of the riders the caller's own read shows, for
--     the keys that show an application, as the system under the capability of 0106 for the one statement that reads those ids and no other column of the identity. A phone, an e-mail address or a status is never in the answer.
--   * THE FIXTURE (`melarc.add_rider_fixture`) writes its riders as the seed's own: `ACTIVE`, made and decided by the reserved system actor.
-- No `DELETE` is given to anyone, and no `UPDATE` of the phone, the name, the hub or the maker.

-- The columns the creation names (the rest take their defaults: no PIN, no counters, no decision), the columns the decision writes, and the new columns the reads return. The PIN's hash stays unselectable.
GRANT SELECT ("created_by", "approved_by", "decided_at", "decision_reason_code") ON "rider_identity" TO melarc_api_runtime;
--> statement-breakpoint
GRANT INSERT ("id", "phone", "full_name", "status", "primary_hub_id", "created_by") ON "rider_identity" TO melarc_api_runtime;
--> statement-breakpoint
GRANT UPDATE ("status", "approved_by", "decided_at", "decision_reason_code") ON "rider_identity" TO melarc_api_runtime;
--> statement-breakpoint

-- The creation: pending, made by the caller, undecided, in a hub of the grant, outside the fixtures' range (the seed alone writes a number of the reserved +999 range). The PIN's columns are not granted, so no creation writes one.
CREATE POLICY "rider_identity_create_insert" ON "rider_identity" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'staff.identity.create'
      AND status = 'PENDING_APPROVAL'
      AND created_by = melarc.current_principal_id()
      AND approved_by IS NULL AND decided_at IS NULL AND decision_reason_code IS NULL
      AND phone NOT LIKE '+999%'
      AND (melarc.hub_scope_mode() = 'ALL' OR primary_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
-- The creator reads back the one row it made while it is pending, and no other: it holds no read of the roster under this key.
CREATE POLICY "rider_identity_create_select" ON "rider_identity" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'staff.identity.create'
      AND created_by = melarc.current_principal_id()
      AND status = 'PENDING_APPROVAL'
    ELSE false
  END
);
--> statement-breakpoint
-- The decision: the approver reads the riders of its hubs (the record it decides, and a rider that is no longer pending, which it is told is a conflict), and writes a decision of a rider of those hubs.
CREATE POLICY "rider_identity_decide_select" ON "rider_identity" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'staff.identity.approve'
      AND (melarc.hub_scope_mode() = 'ALL' OR primary_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "rider_identity_decide_update" ON "rider_identity" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'staff.identity.approve'
      AND (melarc.hub_scope_mode() = 'ALL' OR primary_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'staff.identity.approve'
      AND status IN ('ACTIVE', 'REJECTED')
      AND approved_by = melarc.current_principal_id()
      AND decided_at IS NOT NULL
      AND (melarc.hub_scope_mode() = 'ALL' OR primary_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
-- The seed's insert as 0040 wrote it, with what the fixture now writes of the application: the reserved system actor as both maker and checker, and a moment.
DROP POLICY "rider_identity_seed_insert" ON "rider_identity";
--> statement-breakpoint
CREATE POLICY "rider_identity_seed_insert" ON "rider_identity" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'seed' AND status = 'ACTIVE' AND phone LIKE '+999%'
      AND created_by = melarc.reserved_system_actor_id() AND approved_by = melarc.reserved_system_actor_id()
      AND decided_at IS NOT NULL AND decision_reason_code IS NULL
      AND pin_hash IS NULL AND pin_established_at IS NULL AND credential_generation = 0
      AND failed_attempt_count = 0 AND locked_until IS NULL
    ELSE false
  END
);
--> statement-breakpoint

-- The machine of the onboarding rows, held for every writer. It fires after the guard of 0040 (which keeps the identifier, the creation time and the PIN's generation) and by name.
CREATE FUNCTION melarc.rider_identity_transition_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'a rider keeps its maker' USING ERRCODE = '23514', CONSTRAINT = 'rider_identity_identity_kept';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    -- Nothing moves into pending (a rider is made pending, by its creation, and by nothing else), a rejection is final, and only a pending rider is rejected.
    IF NEW.status = 'PENDING_APPROVAL' OR OLD.status = 'REJECTED' OR (NEW.status = 'REJECTED' AND OLD.status <> 'PENDING_APPROVAL') THEN
      RAISE EXCEPTION 'a rider does not move from % to %', OLD.status, NEW.status USING ERRCODE = '23514', CONSTRAINT = 'rider_identity_transition';
    END IF;
    -- A pending rider is decided: approved or rejected, with its checker and its moment (the table's own checks hold the shape: a checker and a moment, a reason for a rejection and for nothing else).
    IF OLD.status = 'PENDING_APPROVAL' AND NEW.status NOT IN ('ACTIVE', 'REJECTED') THEN
      RAISE EXCEPTION 'a pending rider is approved or rejected and moves nowhere else' USING ERRCODE = '23514', CONSTRAINT = 'rider_identity_transition';
    END IF;
  END IF;

  -- The decision is written once, with the move out of pending, and kept by every later write.
  IF OLD.status <> 'PENDING_APPROVAL' AND (
       NEW.approved_by IS DISTINCT FROM OLD.approved_by
    OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
    OR NEW.decision_reason_code IS DISTINCT FROM OLD.decision_reason_code) THEN
    RAISE EXCEPTION 'the decision on a rider is written once, with the decision, and kept' USING ERRCODE = '23514', CONSTRAINT = 'rider_identity_decision_kept';
  END IF;

  -- WHO MAY WRITE WHAT, for the API's login (the pattern of 0029). The login holds UPDATE of the PIN's columns for the authentication capability and, with this migration, of the decision's; a policy names the key of an operation and
  -- cannot name a column, so the guard, which fires for every writer, holds both:
  --   * a STAFF context never writes the PIN, its generation or its lockout: they are the authentication capability's;
  --   * the API's login changes the status or the decision only in the decision of a pending rider, under the key of the approval, with the caller as the checker. The `authentication` label, any other key, and every move of a
  --     rider that is not pending (suspension, reactivation, offboarding: Milestone B gives those their own keys and their own clause, in its own migration) are refused here.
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
     AND (NEW.status IS DISTINCT FROM OLD.status
       OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
       OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
       OR NEW.decision_reason_code IS DISTINCT FROM OLD.decision_reason_code)
     AND NOT (
          melarc.principal_type() = 'STAFF'
      AND coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') = 'staff.identity.approve'
      AND OLD.status = 'PENDING_APPROVAL'
      AND NEW.approved_by = melarc.current_principal_id()
     ) THEN
    RAISE EXCEPTION 'only the approval decides a pending rider, as its checker' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_identity_transition_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_identity_transition_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "rider_identity_transition" BEFORE UPDATE ON "rider_identity"
  FOR EACH ROW EXECUTE FUNCTION melarc.rider_identity_transition_guard();
--> statement-breakpoint

-- The checker is not the maker unless the maker holds the approval at tier P (a Platform Admin), or is the reserved system actor, for every writer: asked when the checker is written (an INSERT of a decided rider, or an UPDATE that changes
-- the checker), as 0138 asks it of a vendor organisation. Tier is a property of the grant, never of a bundle's name, so the rule reads the maker's bundle's grant; a maker the table cannot find is no Platform Admin, so it fails closed.
-- It runs as the writer, under that writer's row-level security (the approving staff member reads their own identity), adds no privilege and no capability, and is an AFTER trigger so that it refuses where a policy or the machine has not.
CREATE FUNCTION melarc.rider_identity_checker_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.approved_by IS NULL OR NEW.approved_by <> NEW.created_by OR NEW.created_by = melarc.reserved_system_actor_id() THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.approved_by IS NOT DISTINCT FROM OLD.approved_by THEN
      RETURN NEW;
    END IF;
  END IF;
  IF NOT EXISTS (
       SELECT 1
         FROM public.staff_identity AS maker
         JOIN public.role_bundle_grant AS g ON g.bundle_id = maker.role_bundle_id
        WHERE maker.id = NEW.created_by
          AND g.permission_key = 'staff.identity.approve'
          AND g.tier = 'P') THEN
    RAISE EXCEPTION 'a rider is decided by someone other than its maker, unless the maker is a Platform Admin'
      USING ERRCODE = '23514', CONSTRAINT = 'rider_identity_checker_is_not_maker';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_identity_checker_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_identity_checker_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "rider_identity_transition_checker" AFTER INSERT OR UPDATE ON "rider_identity"
  FOR EACH ROW EXECUTE FUNCTION melarc.rider_identity_checker_guard();
--> statement-breakpoint

-- THE NAMES of the officers on an application. The ids are collected as the caller, under the policies of the rider (a creator reads only the pending row it made, an approver the riders of its hubs, a roster reader the riders of its
-- hubs), and the names are read as the system under the capability of 0106, for the one statement that reads those ids and no other column of the identity. The function reads no phone, no e-mail address and no status: a name and the
-- identity it belongs to. Which caller is *shown* the application is the use case's (`staff.identity.approve` reaching the rider's hub); the keys here are those under which the record is read, so that the read of a detail, a creation and a
-- decision can each name the two officers.
CREATE FUNCTION melarc.rider_application_names(p_rider_ids uuid[])
RETURNS TABLE (staff_id uuid, display_name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  staff_ids uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('dispatch.read', 'staff.identity.create', 'staff.identity.approve') THEN
    RAISE EXCEPTION 'the names on a rider application are read by the officers who read, make and decide riders, and by nobody else' USING ERRCODE = '42501';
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

-- The non-production rider fixture (MIGRATION_AND_SEEDING.md section 4a), as 0040 wrote it, with the application it now also writes: each rider ACTIVE, made and decided by the reserved system actor at the moment it is made. Its owner
-- and its one grant (to the provisioning login) are kept by CREATE OR REPLACE; nothing else of it changes.
CREATE OR REPLACE FUNCTION melarc.add_rider_fixture(payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  riders public.rider_identity[];
  entry public.rider_identity;
  found bigint;
  inserted integer := 0;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'the rider fixture is added at read committed isolation only' USING ERRCODE = '25000';
  END IF;
  IF payload IS NULL OR pg_catalog.jsonb_typeof(payload) <> 'object'
     OR (SELECT pg_catalog.count(*) FROM pg_catalog.jsonb_object_keys(payload)) <> 1
     OR pg_catalog.jsonb_typeof(payload -> 'rider_identity') IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_array_length(payload -> 'rider_identity') < 2
     OR pg_catalog.jsonb_array_length(payload -> 'rider_identity') > 8 THEN
    RAISE EXCEPTION 'the payload is two to eight riders' USING ERRCODE = '22023';
  END IF;
  SELECT pg_catalog.array_agg(each) INTO riders
    FROM pg_catalog.jsonb_populate_recordset(NULL::public.rider_identity, payload -> 'rider_identity') AS each;
  FOREACH entry IN ARRAY riders LOOP
    IF entry.id IS NULL OR entry.primary_hub_id IS NULL OR entry.full_name IS NULL OR entry.phone IS NULL
       OR entry.phone !~ '^\+999[0-9]{7,11}$'
       OR entry.pin_hash IS NOT NULL OR entry.pin_established_at IS NOT NULL THEN
      RAISE EXCEPTION 'a fixture rider has an id, a name, a hub and a number of the reserved +999 range, and no PIN' USING ERRCODE = '22023';
    END IF;
  END LOOP;

  LOCK TABLE public.rider_identity IN SHARE ROW EXCLUSIVE MODE;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'seed', true);

  SELECT pg_catalog.count(*) INTO found FROM public.rider_identity AS r WHERE r.phone LIKE '+999%';
  IF found <> 0 THEN
    RAISE EXCEPTION 'the rider fixture is already present: table rider_identity holds % of them', found
      USING ERRCODE = '55000', TABLE = 'rider_identity', DETAIL = pg_catalog.format('rows=%s', found);
  END IF;
  FOREACH entry IN ARRAY riders LOOP
    INSERT INTO public.rider_identity (id, phone, full_name, status, primary_hub_id, created_at, created_by, approved_by, decided_at)
      VALUES (entry.id, entry.phone, entry.full_name, 'ACTIVE', entry.primary_hub_id, pg_catalog.clock_timestamp(),
              melarc.reserved_system_actor_id(), melarc.reserved_system_actor_id(), pg_catalog.clock_timestamp());
    inserted := inserted + 1;
  END LOOP;

  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN pg_catalog.jsonb_build_object('rider_identity', inserted);
END
$$;
--> statement-breakpoint
-- Its owner and its one grant (to the provisioning login) are stated again, as the migration lint asks of every SECURITY DEFINER function a migration defines; they are the ones 0040 gave it.
ALTER FUNCTION melarc.add_rider_fixture(jsonb) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.add_rider_fixture(jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.add_rider_fixture(jsonb) TO melarc_provisioning;
