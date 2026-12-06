-- S9.21 (SLICE-009, Milestone C; contract 5.135.0; state-machines.md sections 13.3 and 23; permissions.md section 7; the Product Owner's decisions of 4 December 2026, D-09-03, D-09-07 and D-09-08), forward-only: nothing an earlier migration created is amended but the
-- two functions restated whole below (the guard of 0029 and the facts under the identity's lock of 0038, each with the keys of this milestone added). Applied as melarc_migration_elevated. 0163 added the two causes of a trusted browser's removal; this gives the three acts of a
-- staff member's standing the keys that make them, in the caller's own staff context and by the pattern of 0029 (the decision), 0030 (the reset) and 0162 (a rider's standing): a policy that names the authorization key of the act.
--
--   * THE THREE ACTS, each under its own key, the person's hub in the caller's grant (a person with no hub is seen by an all-hub scope alone):
--       - `suspendStaffIdentity`, `staff.suspension.create`: `ACTIVE` to `SUSPENDED`;
--       - `reactivateStaffIdentity`, `staff.suspension.lift`: `SUSPENDED` to `ACTIVE`;
--       - `offboardStaffIdentity`, `staff.identity.offboard`: `ACTIVE` or `SUSPENDED` to `OFFBOARDED`, for good.
--     The key is judged by the policy (which names it and the target status) and, **for the API's login**, again by the guard, which a policy cannot be (a policy names the key and not the move): a key makes its own move and no other, and the key of the approval
--     (`staff.identity.approve`) makes none of them. The machine itself (the six pairs of section 13.3 of the 20) is unchanged and is the table's for every writer. The tier the target's bundle needs (a Platform Admin for a Senior Ops or a Platform Admin) is the
--     application's, asked by the guard of the request before this runs and again under the lock; the database holds the key, the scope and the move.
--   * WHAT THE ACTS END, in the transaction that makes them. A suspension and an offboarding end the person's live sessions (`SUSPENDED`, `OFFBOARDED`) and remove their valid trusted browsers (the causes of 0163, `revoked_by` the officer), each only for the identity the act
--     has locked: the arms below are bound to `melarc.locked_identity` (which `melarc.staff_locked_facts` sets) and name no other table (the lesson of 0156: a policy on `session` names none, because every authentication reads it). The lift ends and restores nothing: no arm
--     of it reaches a session or a browser.
--   * THE CLEANUP OF AN OFFBOARDING (`melarc.end_staff_outstanding_credentials`): the pending setup grants and recovery requests of the identity end (`SUPERSEDED`, or `EXPIRED` when their own time had passed) and the messages that carry them are cancelled with their sealed
--     payload erased, in the transaction that offboards it. A recovery request has no writer but the authentication capability (0037) and the messages of a recovery link no staff key that updates them (0038), so, as `melarc.end_vendor_outstanding_credentials` (0153) does for a
--     terminated vendor, a definer function does the three statements as that capability, for the one identity the transaction has locked, under the offboarding's key, once the identity is `OFFBOARDED` in this transaction, and for nobody else.
--   * THE FACTS A SUSPENSION AND AN OFFBOARDING JUDGE (`melarc.staff_standing_facts`), and **the lock on the set of administrators** (`melarc.hold_administrator_set`): whether the target is a Platform Admin (told by its grants, `staff.mfa.reset` at tier `P`, never by a bundle's
--     name), how many others are `ACTIVE` (D-09-08: the last one is not suspended or offboarded), and, for a bootstrap administrator, the number of successors that meet each of the five conditions of MIGRATION_AND_SEEDING 3.4 counted as a cumulative filter (the refusal names
--     the first condition that fewer than two meet). The acts that reduce the set of active administrators first take one advisory lock, before the identity's lock (the order is the set, then the identity, for every suspension and offboarding), so that two administrators who
--     act on each other at once, or an offboarding that races the suspension of one of its successors, are decided one way: the lock is SQL-only (the registry of advisory lock classes is the application's, and no application statement takes this one).
-- No `DELETE` is given to anyone, and no `UPDATE` of the name, the email, the hub, the bundle or the maker.

-- The person as the three acts read it and lock it (the record they answer, the row they take the identity lock on), and as each writes it: the target status each key may write.
CREATE POLICY "staff_identity_standing_select" ON "staff_identity" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) IN ('staff.suspension.create', 'staff.suspension.lift', 'staff.identity.offboard')
      AND (melarc.hub_scope_mode() = 'ALL' OR primary_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "staff_identity_standing_update" ON "staff_identity" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) IN ('staff.suspension.create', 'staff.suspension.lift', 'staff.identity.offboard')
      AND (melarc.hub_scope_mode() = 'ALL' OR primary_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN (melarc.hub_scope_mode() = 'ALL' OR primary_hub_id = ANY (melarc.authorized_hub_ids()))
      AND (
           (current_setting('melarc.authorization_key', true) = 'staff.suspension.create' AND status = 'SUSPENDED')
        OR (current_setting('melarc.authorization_key', true) = 'staff.suspension.lift' AND status = 'ACTIVE')
        OR (current_setting('melarc.authorization_key', true) = 'staff.identity.offboard' AND status = 'OFFBOARDED')
      )
    ELSE false
  END
);
--> statement-breakpoint

-- The guard of 0029, restated whole: the table's machine for every writer (unchanged), the credential that a staff context never writes (unchanged), and the API login's clause, which now admits, besides the decision of a pending profile under the key of the approval, the move
-- each of the three keys makes and no other. A standing move leaves the checker alone (the first rule of the function holds the checker to the decision).
CREATE OR REPLACE FUNCTION melarc.staff_identity_transition_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  acting_key text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
BEGIN
  IF NEW.approved_by IS DISTINCT FROM OLD.approved_by AND OLD.approved_by IS NOT NULL THEN
    RAISE EXCEPTION 'the checker of a staff identity is written once, with the decision' USING ERRCODE = '23514';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT (
         (OLD.status = 'PENDING_APPROVAL' AND OLD.origin = 'MAKER_CHECKER' AND NEW.status IN ('ACTIVE', 'REJECTED') AND NEW.approved_by IS NOT NULL)
      OR (OLD.status = 'ACTIVE' AND NEW.status IN ('SUSPENDED', 'OFFBOARDED'))
      OR (OLD.status = 'SUSPENDED' AND NEW.status IN ('ACTIVE', 'OFFBOARDED'))
    ) THEN
      RAISE EXCEPTION 'that change of status is not one the staff identity machine makes' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.approved_by IS DISTINCT FROM OLD.approved_by THEN
    RAISE EXCEPTION 'the checker of a staff identity is written with the decision and with nothing else' USING ERRCODE = '23514';
  END IF;

  -- WHO MAY WRITE WHAT, for the API login (the pattern of 0029, extended). The grants of 0029 give the login UPDATE of the status and the checker, and the login holds UPDATE of the credential and its lockout for the authentication capability; a policy names the key of
  -- an operation and cannot name a move, so the guard, which fires for every writer, holds both:
  --   * a STAFF context never writes the credential, its generation or its lockout: they are the authentication capability's;
  --   * the API login changes the status or the checker only as the act whose key it holds makes that move: the decision of a pending profile (`staff.identity.approve`, with the caller as the checker), a suspension (`staff.suspension.create`), its lifting
  --     (`staff.suspension.lift`) or an offboarding (`staff.identity.offboard`). The `authentication` label, any other key and every other move are refused here.
  IF melarc.principal_type() = 'STAFF' AND (
       NEW.credential_hash IS DISTINCT FROM OLD.credential_hash
    OR NEW.credential_established_at IS DISTINCT FROM OLD.credential_established_at
    OR NEW.credential_generation IS DISTINCT FROM OLD.credential_generation
    OR NEW.failed_attempt_count IS DISTINCT FROM OLD.failed_attempt_count
    OR NEW.locked_until IS DISTINCT FROM OLD.locked_until
  ) THEN
    RAISE EXCEPTION 'a staff member does not write the credential of a staff identity or its lockout' USING ERRCODE = '42501';
  END IF;
  IF current_user = 'melarc_api_runtime'
     AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.approved_by IS DISTINCT FROM OLD.approved_by)
     AND NOT (
          melarc.principal_type() = 'STAFF'
      AND (
           (acting_key = 'staff.identity.approve' AND OLD.status = 'PENDING_APPROVAL' AND NEW.approved_by = melarc.current_principal_id())
        OR (acting_key = 'staff.suspension.create' AND OLD.status = 'ACTIVE' AND NEW.status = 'SUSPENDED' AND NEW.approved_by IS NOT DISTINCT FROM OLD.approved_by)
        OR (acting_key = 'staff.suspension.lift' AND OLD.status = 'SUSPENDED' AND NEW.status = 'ACTIVE' AND NEW.approved_by IS NOT DISTINCT FROM OLD.approved_by)
        OR (acting_key = 'staff.identity.offboard' AND OLD.status IN ('ACTIVE', 'SUSPENDED') AND NEW.status = 'OFFBOARDED' AND NEW.approved_by IS NOT DISTINCT FROM OLD.approved_by)
      )
     ) THEN
    RAISE EXCEPTION 'a staff identity''s status and checker change only in the act whose key the caller holds' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.staff_identity_transition_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.staff_identity_transition_guard() FROM PUBLIC;
--> statement-breakpoint

-- What an administrative act on a staff identity reads under the identity's lock, as 0038 wrote it, for the three keys of a staff member's standing as well as the four it admitted (same signature, same answer: the identity is locked in the caller's own context, the
-- transaction is bound to it and the facts are read in a statement of their own after the lock).
CREATE OR REPLACE FUNCTION melarc.staff_locked_facts(p_id uuid)
RETURNS TABLE (
  identity_id uuid,
  status text,
  origin text,
  privileged boolean,
  has_credential boolean,
  has_active_factor boolean,
  has_pending_factor boolean,
  has_usable_grant boolean,
  has_pending_delivery boolean,
  latest_status text,
  latest_revoked_by_admin boolean,
  latest_has_episode boolean
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  locked uuid;
  evaluated_at timestamptz;
BEGIN
  IF previous_type <> 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN (
          'staff.identity.approve', 'staff.mfa.reset', 'staff.session.revoke', 'staff.credential.recover',
          'staff.suspension.create', 'staff.suspension.lift', 'staff.identity.offboard') THEN
    RAISE EXCEPTION 'the facts a mutation reads under the identity''s lock are read by staff.identity.approve, staff.mfa.reset, staff.session.revoke, staff.credential.recover and the three keys of a standing alone' USING ERRCODE = '42501';
  END IF;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'a mutation reads under its locks at read committed, in no other level' USING ERRCODE = '25000';
  END IF;
  IF p_id IS NULL THEN
    RAISE EXCEPTION 'the facts are asked for one staff identity' USING ERRCODE = '22023';
  END IF;

  -- The identity the transaction acts on is none until one is locked in the caller's scope.
  PERFORM pg_catalog.set_config('melarc.locked_identity', '', true);
  -- The identity, in the caller's own context and under the lock: the policies of the key decide whether the scope shows it.
  SELECT i.id INTO locked FROM public.staff_identity AS i WHERE i.id = p_id FOR NO KEY UPDATE;
  IF locked IS NULL THEN
    RETURN;
  END IF;
  -- The binding of the policies of the grant, the delivery job, the session and the browser: this identity, which the scope showed and this transaction holds.
  PERFORM pg_catalog.set_config('melarc.locked_identity', locked::text, true);
  -- One clock for the grant's expiry and the message's deadline, read after the lock (and after any wait for it).
  evaluated_at := pg_catalog.clock_timestamp();

  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'authentication', true);

  RETURN QUERY
    SELECT i.id, i.status::text, i.origin::text, b.privileged, (i.credential_established_at IS NOT NULL),
           EXISTS (SELECT 1 FROM public.mfa_factor AS f WHERE f.staff_identity_id = i.id AND f.status = 'ACTIVE'),
           EXISTS (SELECT 1 FROM public.mfa_factor AS f WHERE f.staff_identity_id = i.id AND f.status = 'PENDING'),
           EXISTS (SELECT 1 FROM public.setup_grant AS g
                    WHERE g.principal_type = 'STAFF' AND g.principal_id = i.id
                      AND g.purpose IN ('MFA_ENROLMENT', 'MFA_REENROLMENT') AND g.state = 'PENDING'
                      AND (g.expires_at IS NULL OR g.expires_at > evaluated_at)),
           EXISTS (SELECT 1 FROM public.credential_delivery_job AS j
                     JOIN public.setup_grant AS g ON g.id = j.redemption_record_id
                    WHERE j.redemption_record_type = 'SETUP_GRANT' AND g.principal_type = 'STAFF' AND g.principal_id = i.id
                      AND g.purpose IN ('MFA_ENROLMENT', 'MFA_REENROLMENT') AND g.state = 'PENDING'
                      AND j.state IN ('QUEUED', 'LEASED', 'RETRYABLE') AND j.expires_at > evaluated_at),
           l.status::text, (l.revoked_by IS NOT NULL), (l.revocation_episode_id IS NOT NULL)
      FROM public.staff_identity AS i
      JOIN public.role_bundle AS b ON b.id = i.role_bundle_id
      LEFT JOIN LATERAL (SELECT f.status, f.revoked_by, f.revocation_episode_id
                           FROM public.mfa_factor AS f
                          WHERE f.staff_identity_id = i.id
                          ORDER BY f.ordinal DESC LIMIT 1) AS l ON true
     WHERE i.id = locked;

  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.staff_locked_facts(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.staff_locked_facts(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.staff_locked_facts(uuid) TO melarc_api_runtime;
--> statement-breakpoint

-- The sessions of the identity whose standing changes: seen and ended, for the identity the act has locked and no other, with the reason of the act's own key (a suspension `SUSPENDED`, an offboarding `OFFBOARDED`); the lift names none, because it ends nothing and restores
-- nothing. No arm names `staff_identity`: the binding is the lock's.
CREATE POLICY "session_staff_standing_select" ON "session" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) IN ('staff.suspension.create', 'staff.identity.offboard')
      AND principal_type = 'STAFF'
      AND principal_id = nullif(current_setting('melarc.locked_identity', true), '')::uuid
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "session_staff_standing_update" ON "session" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) IN ('staff.suspension.create', 'staff.identity.offboard')
      AND principal_type = 'STAFF'
      AND terminated_at IS NULL
      AND principal_id = nullif(current_setting('melarc.locked_identity', true), '')::uuid
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN terminated_at IS NOT NULL
      AND termination_reason = CASE current_setting('melarc.authorization_key', true)
        WHEN 'staff.suspension.create' THEN 'SUSPENDED'
        WHEN 'staff.identity.offboard' THEN 'OFFBOARDED'
      END
    ELSE false
  END
);
--> statement-breakpoint

-- The trusted browsers of the identity whose standing changes: seen and removed, for the identity the act has locked and no other, with the cause of the act's own key and the officer named as the one who removed them (the table's own check holds both). The lift names none.
CREATE POLICY "trusted_browser_staff_standing_select" ON "trusted_browser" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) IN ('staff.suspension.create', 'staff.identity.offboard')
      AND staff_identity_id = nullif(current_setting('melarc.locked_identity', true), '')::uuid
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "trusted_browser_staff_standing_update" ON "trusted_browser" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) IN ('staff.suspension.create', 'staff.identity.offboard')
      AND revoked_at IS NULL
      AND staff_identity_id = nullif(current_setting('melarc.locked_identity', true), '')::uuid
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN revoked_at IS NOT NULL
      AND revoked_by = melarc.current_principal_id()
      AND revocation_cause = CASE current_setting('melarc.authorization_key', true)
        WHEN 'staff.suspension.create' THEN 'SUSPENDED'
        WHEN 'staff.identity.offboard' THEN 'OFFBOARDED'
      END
    ELSE false
  END
);
--> statement-breakpoint

-- THE LOCK ON THE SET OF ADMINISTRATORS. Taken first, by the two acts that can reduce the set of active administrators, before the identity's lock; held to the end of the transaction. It is the invoker's function (it reads and writes no row), callable only under those two keys.
CREATE FUNCTION melarc.hold_administrator_set() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('staff.suspension.create', 'staff.identity.offboard') THEN
    RAISE EXCEPTION 'the set of administrators is held by a suspension or an offboarding and by nothing else' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('melarc.administrator_set', 0));
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.hold_administrator_set() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.hold_administrator_set() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.hold_administrator_set() TO melarc_api_runtime;
--> statement-breakpoint

-- THE FACTS A SUSPENSION AND AN OFFBOARDING JUDGE, for the one identity the transaction has locked, under the two keys, as the system under the authentication capability (the rows are the platform's whatever the caller's scope): whether the target is a Platform Admin (a grant of
-- `staff.mfa.reset` at tier `P`, the authority whose absence the succession exists to prevent: tier is the grant's and never a bundle's name), how many OTHER identities are `ACTIVE` Platform Admins, and, for a bootstrap target alone, the successors of MIGRATION_AND_SEEDING 3.4 counted as
-- a cumulative filter over the five conditions, answered apart and in this order: (1) created through the maker-checker process and approved (`origin` `MAKER_CHECKER`, past `PENDING_APPROVAL` and `REJECTED`: a rejection writes the checker too), (2) a permanent credential
-- established, (3) an `ACTIVE` factor, (4) authentication-ready (the identity is `ACTIVE`, with the credential and the factor), (5) at least one privileged session issued (it cannot be issued without the second factor, and no session is purged). A candidate is a non-bootstrap
-- Platform Admin other than the target. Only counts are returned: no identifier, secret or address.
CREATE FUNCTION melarc.staff_standing_facts(p_identity uuid)
RETURNS TABLE (
  target_is_platform_admin boolean,
  other_active_platform_admins integer,
  target_is_bootstrap boolean,
  approved_successors integer,
  credentialed_successors integer,
  factored_successors integer,
  ready_successors integer,
  signed_in_successors integer
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
BEGIN
  IF previous_type <> 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('staff.suspension.create', 'staff.identity.offboard')
     OR p_identity IS NULL
     OR nullif(pg_catalog.current_setting('melarc.locked_identity', true), '')::uuid IS DISTINCT FROM p_identity THEN
    RAISE EXCEPTION 'the standing facts are read under the key of a suspension or an offboarding, for the identity the transaction has locked' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'authentication', true);
  RETURN QUERY
    WITH admins AS (
      SELECT i.id, i.origin, i.status, i.credential_established_at
        FROM public.staff_identity AS i
       WHERE EXISTS (SELECT 1 FROM public.role_bundle_grant AS g
                      WHERE g.bundle_id = i.role_bundle_id AND g.permission_key = 'staff.mfa.reset' AND g.tier = 'P')
    ), target AS (
      SELECT i.id, i.origin FROM public.staff_identity AS i WHERE i.id = p_identity
    ), candidates AS (
      SELECT a.id,
             (a.origin = 'MAKER_CHECKER' AND a.status NOT IN ('PENDING_APPROVAL', 'REJECTED')) AS c1,
             (a.credential_established_at IS NOT NULL) AS c2,
             EXISTS (SELECT 1 FROM public.mfa_factor AS f WHERE f.staff_identity_id = a.id AND f.status = 'ACTIVE') AS c3,
             (a.status = 'ACTIVE') AS is_active,
             EXISTS (SELECT 1 FROM public.session AS s WHERE s.principal_type = 'STAFF' AND s.principal_id = a.id AND s.privileged) AS c5
        FROM admins AS a
       WHERE a.origin <> 'BOOTSTRAP' AND a.id <> p_identity AND EXISTS (SELECT 1 FROM target AS t WHERE t.origin = 'BOOTSTRAP')
    )
    SELECT EXISTS (SELECT 1 FROM admins AS a WHERE a.id = p_identity),
           (SELECT pg_catalog.count(*)::integer FROM admins AS a WHERE a.status = 'ACTIVE' AND a.id <> p_identity),
           coalesce((SELECT t.origin = 'BOOTSTRAP' FROM target AS t), false),
           (pg_catalog.count(*) FILTER (WHERE c.c1))::integer,
           (pg_catalog.count(*) FILTER (WHERE c.c1 AND c.c2))::integer,
           (pg_catalog.count(*) FILTER (WHERE c.c1 AND c.c2 AND c.c3))::integer,
           (pg_catalog.count(*) FILTER (WHERE c.c1 AND c.c2 AND c.c3 AND c.is_active))::integer,
           (pg_catalog.count(*) FILTER (WHERE c.c1 AND c.c2 AND c.c3 AND c.is_active AND c.c5))::integer
      FROM candidates AS c;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.staff_standing_facts(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.staff_standing_facts(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.staff_standing_facts(uuid) TO melarc_api_runtime;
--> statement-breakpoint

-- THE CLEANUP OF AN OFFBOARDING, as `melarc.end_vendor_outstanding_credentials` (0153) is the cleanup of a termination: the identity's pending setup grants and recovery requests end and the messages that carry them are cancelled with their payload erased, for the one
-- identity the transaction has locked, under the key of the offboarding, once the identity is `OFFBOARDED` in this transaction (read as the caller, whose own policy reaches the row it has just changed). It answers what it ended, so that the caller records each (the
-- identifiers, never a token or an address).
CREATE FUNCTION melarc.end_staff_outstanding_credentials(p_identity uuid)
RETURNS TABLE (setup_grants jsonb, recovery_requests jsonb, delivery_jobs uuid[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  grants jsonb;
  requests jsonb;
  jobs uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'staff.identity.offboard'
     OR p_identity IS NULL
     OR nullif(pg_catalog.current_setting('melarc.locked_identity', true), '')::uuid IS DISTINCT FROM p_identity THEN
    RAISE EXCEPTION 'the outstanding credentials of an identity are ended under the key of the offboarding, for the identity the transaction has locked' USING ERRCODE = '42501';
  END IF;
  -- As the caller: the identity is offboarded, in this transaction (the row the caller's own policy reached).
  IF NOT EXISTS (SELECT 1 FROM public.staff_identity AS i WHERE i.id = p_identity AND i.status = 'OFFBOARDED') THEN
    RAISE EXCEPTION 'only the credentials of an identity offboarded in this transaction are ended here' USING ERRCODE = '55000';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'authentication', true);
  WITH locked AS (
    SELECT id, expires_at FROM public.setup_grant
     WHERE principal_type = 'STAFF' AND principal_id = p_identity AND state = 'PENDING'
     ORDER BY id FOR NO KEY UPDATE
  ), changed AS (
    UPDATE public.setup_grant AS g
       SET state = CASE WHEN l.expires_at IS NOT NULL AND l.expires_at <= pg_catalog.clock_timestamp() THEN 'EXPIRED' ELSE 'SUPERSEDED' END
      FROM locked AS l WHERE g.id = l.id
    RETURNING g.id, g.purpose, g.state
  )
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', changed.id, 'purpose', changed.purpose, 'state', changed.state) ORDER BY changed.id), '[]'::jsonb)
    INTO grants FROM changed;
  WITH locked AS (
    SELECT id, expires_at FROM public.recovery_request
     WHERE principal_type = 'STAFF' AND principal_id = p_identity AND state = 'PENDING'
     ORDER BY id FOR NO KEY UPDATE
  ), changed AS (
    UPDATE public.recovery_request AS r
       SET state = CASE WHEN l.expires_at <= pg_catalog.clock_timestamp() THEN 'EXPIRED' ELSE 'SUPERSEDED' END
      FROM locked AS l WHERE r.id = l.id
    RETURNING r.id, r.state
  )
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', changed.id, 'state', changed.state) ORDER BY changed.id), '[]'::jsonb)
    INTO requests FROM changed;
  WITH changed AS (
    UPDATE public.credential_delivery_job
       SET state = 'CANCELLED', outcome_class = 'CANCELLED', payload_ciphertext = NULL, payload_nonce = NULL, payload_key_version = NULL,
           payload_envelope_version = NULL, payload_erased_at = pg_catalog.clock_timestamp()
     WHERE principal_type = 'STAFF' AND principal_id = p_identity AND state IN ('QUEUED', 'LEASED', 'RETRYABLE')
    RETURNING id
  )
  SELECT coalesce(pg_catalog.array_agg(changed.id ORDER BY changed.id), ARRAY[]::uuid[]) INTO jobs FROM changed;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT grants, requests, jobs;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.end_staff_outstanding_credentials(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.end_staff_outstanding_credentials(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.end_staff_outstanding_credentials(uuid) TO melarc_api_runtime;
