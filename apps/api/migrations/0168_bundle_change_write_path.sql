-- S9.27 (SLICE-009, Milestone D; contract 5.137.0; state-machines.md section 28; permissions.md sections 6 and 7; the Product Owner's decision of 5 December 2026, D-09-09), forward-only: nothing an earlier migration created is amended but the four functions restated whole below (the guard of
-- 0164, the facts under the identity's lock of 0164, the lock on the set of administrators of 0164 and the standing facts of 0165, each with the key of this milestone added). Applied as melarc_migration_elevated. 0167 made the table; this gives the proposal and the decision the keys that make them,
-- in the caller's own staff context and by the pattern of 0158 (a rider's decision) and 0164 (a staff member's standing): a policy that names the authorization key of the act.
--
--   * THE PROPOSAL (`proposeBundleChange`, `permission.bundle.assign`: Senior Ops at their own hub, Platform Admin at every hub). The statement inserts the change `PROPOSED`, made by the caller, undecided, for a person who is `ACTIVE` in a hub of the caller's grant, **against the bundle the person holds** and
--     for a bundle of the `STAFF` audience. It changes nothing else: the key reads and locks the person (the version it takes) and writes no column of it.
--   * THE DECISION (`approveBundleChange`, `permission.bundle.approve`: Senior Ops at their own hub, Platform Admin at every hub). The statement decides the one change in `PROPOSED` of a person in a hub of the caller's grant, to `APPROVED` or `REJECTED`, the decider being the caller and the moment the database's own
--     (`transaction_timestamp()`, written by the guard below, so that the approval of the person's bundle can prove it was made in this transaction). The proposal never changes.
--   * THE EXCLUSION AND THE TIER, for every writer, in the guard of the table (`melarc.bundle_change_guard`): the decider is not the proposer **unless the decider's own bundle holds `permission.bundle.approve` at tier P** (permissions.md section 6: the tier of the grant, never a bundle's name), and **a change that touches a privileged
--     bundle on either side is decided only by a holder of that grant at tier P** (D-09-09 (d); the flag is the bundle's). The application states both first, with their own answers (`SELF_APPROVAL_FORBIDDEN`, `INSUFFICIENT_AUTHORITY`); the table holds them for every other writer, as 0138 and 0158 do for a vendor and a rider.
--   * THE BUNDLE OF THE PERSON MOVES ONLY WITH THE APPROVAL OF A CHANGE. The API's login gains `UPDATE` of `staff_identity.role_bundle_id` and nothing else, and the guard of the identity (restated whole) admits that column's change for the API's login only under the key `permission.bundle.approve`, for a person who stays
--     `ACTIVE`, **to the bundle a change that is `APPROVED` in this very transaction recorded, from the bundle that change recorded, decided by the caller**. No other key, no other move and no other writer (the policies of the key admit the person's lock and no other column's write).
--   * THE SESSIONS OF THE PERSON END WITH THE APPROVAL, `AUTHORITY_CHANGED`, in the transaction that approves it: an arm of `session` bound to `melarc.locked_identity` (which `melarc.staff_locked_facts` sets: the key is added to its list), naming the one reason. A change of bundle leaves the person's trusted browsers, credential and factor alone,
--     and no arm of it reaches them.
--   * THE LOCK ON THE SET OF ADMINISTRATORS is taken by the approval too (`melarc.hold_administrator_set`, restated with the key added), before the identity's lock, so that a demotion of one administrator and the suspension or offboarding of another are decided one way: **only a combination that leaves an active
--     administrator commits**. **WHO IS AN ADMINISTRATOR is one definition, now a function of its own** (`melarc.is_administrator_bundle`: a bundle whose grants hold both `staff.mfa.reset` and `staff.credential.recover`, each at tier `P` for all hubs: the definition of 0165, moved, not changed), which the facts below
--     call for the person and the others, and which the application asks for the bundle proposed. The facts function (restated with the key added) answers the same columns for the approval as for a suspension and an offboarding.
--   * THE HISTORY (`melarc.staff_bundle_changes`): the changes of one person with both bundles, both actors and the reason by name, read as the caller (the person must be one the caller's scope shows, under `staff.read` or the key of either act) and the actors' names as the system under the capability of 0106, for the ids those
--     changes name and no other column of the identity. **No free text is on the row, so none is in the answer.**
--   * THE KEYS ARE GRANTED by migration 0169, which carries nothing else (the pattern of 0160): this file makes what the keys act on.
-- No `DELETE` is given to anyone, and no `UPDATE` of a change's person, bundles, reason, proposer or moment.

-- The columns the proposal names (the rest take their defaults: no decision, the moment now), the columns the decision writes (the moment is the guard's), the one column of the person the approval writes, and the read of the change.
GRANT SELECT ON "bundle_change" TO melarc_api_runtime;
--> statement-breakpoint
GRANT INSERT ("staff_identity_id", "from_role_bundle_id", "to_role_bundle_id", "proposed_by", "reason_code") ON "bundle_change" TO melarc_api_runtime;
--> statement-breakpoint
GRANT UPDATE ("state", "approved_by") ON "bundle_change" TO melarc_api_runtime;
--> statement-breakpoint
GRANT UPDATE ("role_bundle_id") ON "staff_identity" TO melarc_api_runtime;
--> statement-breakpoint

-- The person as the two acts read it and lock it (the version they take, the row they take the identity lock on), and as the approval writes it: the one column, for a person who stays `ACTIVE`, in a hub of the caller's grant. The proposal's key locks and reads and can write
-- nothing (its check is false).
CREATE POLICY "staff_identity_bundle_change_select" ON "staff_identity" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) IN ('permission.bundle.assign', 'permission.bundle.approve')
      AND (melarc.hub_scope_mode() = 'ALL' OR primary_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "staff_identity_bundle_change_update" ON "staff_identity" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) IN ('permission.bundle.assign', 'permission.bundle.approve')
      AND (melarc.hub_scope_mode() = 'ALL' OR primary_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'permission.bundle.approve'
      AND status = 'ACTIVE'
      AND (melarc.hub_scope_mode() = 'ALL' OR primary_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint

-- The change: read through the person (the caller's scope decides whether the person is shown, so a change of a person outside the caller's hubs is invisible), proposed under the key of the proposal, decided under the key of the decision.
CREATE POLICY "bundle_change_select" ON "bundle_change" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) IN ('staff.read', 'permission.bundle.assign', 'permission.bundle.approve')
      AND EXISTS (SELECT 1 FROM public.staff_identity AS person WHERE person.id = staff_identity_id)
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "bundle_change_propose" ON "bundle_change" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'permission.bundle.assign'
      AND proposed_by = melarc.current_principal_id()
      AND state = 'PROPOSED' AND approved_by IS NULL AND decided_at IS NULL
      AND EXISTS (
        SELECT 1 FROM public.staff_identity AS person
         WHERE person.id = staff_identity_id AND person.status = 'ACTIVE' AND person.role_bundle_id = from_role_bundle_id)
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "bundle_change_decide" ON "bundle_change" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'permission.bundle.approve'
      AND state = 'PROPOSED'
      AND EXISTS (SELECT 1 FROM public.staff_identity AS person WHERE person.id = staff_identity_id)
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'permission.bundle.approve'
      AND state IN ('APPROVED', 'REJECTED')
      AND approved_by = melarc.current_principal_id()
    ELSE false
  END
);
--> statement-breakpoint

-- THE GUARD OF THE CHANGE, for every writer: the shapes of a proposal, the immutability of everything the decision does not write, the moment of the decision (the database's own, so that a decision is provably the transaction's), the exclusion of the proposer and the tier a privileged bundle needs. It runs as
-- the writer, under that writer's row-level security (the deciding officer reads their own identity and their own grants), adds no privilege and no capability, and refuses where a policy has not; a decider the table cannot find holds no tier P, so it fails closed.
CREATE FUNCTION melarc.bundle_change_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  person_status text;
  person_bundle uuid;
  decider_is_p boolean;
  touches_privileged boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'PROPOSED' OR NEW.approved_by IS NOT NULL OR NEW.decided_at IS NOT NULL THEN
      RAISE EXCEPTION 'a bundle change is proposed undecided' USING ERRCODE = '23514';
    END IF;
    SELECT i.status, i.role_bundle_id INTO person_status, person_bundle FROM public.staff_identity AS i WHERE i.id = NEW.staff_identity_id;
    IF person_status IS DISTINCT FROM 'ACTIVE' THEN
      RAISE EXCEPTION 'a bundle change is proposed for a staff identity that is active' USING ERRCODE = '23514';
    END IF;
    IF person_bundle IS DISTINCT FROM NEW.from_role_bundle_id THEN
      RAISE EXCEPTION 'a bundle change is proposed against the bundle the person holds' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.role_bundle AS b WHERE b.id = NEW.to_role_bundle_id AND b.audience = 'STAFF') THEN
      RAISE EXCEPTION 'a bundle change proposes a bundle of the staff audience' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- An update is the decision of a change that is proposed, and nothing else.
  IF OLD.state <> 'PROPOSED' THEN
    RAISE EXCEPTION 'a decided bundle change is never edited' USING ERRCODE = '23514';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.staff_identity_id IS DISTINCT FROM OLD.staff_identity_id
     OR NEW.from_role_bundle_id IS DISTINCT FROM OLD.from_role_bundle_id
     OR NEW.to_role_bundle_id IS DISTINCT FROM OLD.to_role_bundle_id
     OR NEW.proposed_by IS DISTINCT FROM OLD.proposed_by
     OR NEW.reason_code IS DISTINCT FROM OLD.reason_code
     OR NEW.proposed_at IS DISTINCT FROM OLD.proposed_at THEN
    RAISE EXCEPTION 'a bundle change keeps its person, its bundles, its reason, its proposer and its moment' USING ERRCODE = '23514';
  END IF;
  IF NEW.state NOT IN ('APPROVED', 'REJECTED') OR NEW.approved_by IS NULL THEN
    RAISE EXCEPTION 'a proposed bundle change is decided to approved or rejected, by someone' USING ERRCODE = '23514';
  END IF;
  NEW.decided_at := pg_catalog.transaction_timestamp();

  SELECT EXISTS (
           SELECT 1
             FROM public.staff_identity AS decider
             JOIN public.role_bundle_grant AS g ON g.bundle_id = decider.role_bundle_id
            WHERE decider.id = NEW.approved_by AND g.permission_key = 'permission.bundle.approve' AND g.tier = 'P')
    INTO decider_is_p;
  IF NEW.approved_by = OLD.proposed_by AND decider_is_p IS NOT TRUE THEN
    RAISE EXCEPTION 'a bundle change is decided by someone other than its proposer, unless the deciding grant is at tier P'
      USING ERRCODE = '23514', CONSTRAINT = 'bundle_change_decider_is_not_proposer';
  END IF;
  SELECT coalesce(bool_or(b.privileged), false) INTO touches_privileged FROM public.role_bundle AS b WHERE b.id IN (OLD.from_role_bundle_id, OLD.to_role_bundle_id);
  IF touches_privileged AND decider_is_p IS NOT TRUE THEN
    RAISE EXCEPTION 'a bundle change that touches a privileged bundle is decided at tier P' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.bundle_change_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.bundle_change_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "bundle_change_guard" BEFORE INSERT OR UPDATE ON "bundle_change"
  FOR EACH ROW EXECUTE FUNCTION melarc.bundle_change_guard();
--> statement-breakpoint

-- The guard of the identity (0164), restated whole: the table's machine for every writer, the credential that a staff context never writes, the API login's clause for the status and the checker (all unchanged), and **the API login's clause for the bundle**: it changes only with the approval of a change made in this
-- transaction. No other login holds `UPDATE` of the column, so the clause is for the one that does.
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
  IF current_user = 'melarc_api_runtime'
     AND NEW.role_bundle_id IS DISTINCT FROM OLD.role_bundle_id
     AND NOT (
          melarc.principal_type() = 'STAFF'
      AND acting_key = 'permission.bundle.approve'
      AND OLD.status = 'ACTIVE' AND NEW.status = 'ACTIVE'
      AND EXISTS (
            SELECT 1
              FROM public.bundle_change AS approved_change
             WHERE approved_change.staff_identity_id = NEW.id
               AND approved_change.state = 'APPROVED'
               AND approved_change.from_role_bundle_id = OLD.role_bundle_id
               AND approved_change.to_role_bundle_id = NEW.role_bundle_id
               AND approved_change.approved_by = melarc.current_principal_id()
               AND approved_change.decided_at = pg_catalog.transaction_timestamp())
     ) THEN
    RAISE EXCEPTION 'a staff identity''s bundle changes only with the approval of a bundle change, made in the transaction that changes it' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint

-- What an administrative act on a staff identity reads under the identity's lock (0164), for the two keys of the bundle change as well as the seven it admitted: same signature, same answer; the identity is locked in the caller's own context, the transaction is bound to it and the facts are read in a statement of their own
-- after the lock.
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
          'staff.suspension.create', 'staff.suspension.lift', 'staff.identity.offboard',
          'permission.bundle.assign', 'permission.bundle.approve') THEN
    RAISE EXCEPTION 'the facts a mutation reads under the identity''s lock are read by staff.identity.approve, staff.mfa.reset, staff.session.revoke, staff.credential.recover, the three keys of a standing and the two of a bundle change alone' USING ERRCODE = '42501';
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

-- The sessions of the identity whose bundle changes: seen and ended, for the identity the approval has locked and no other, with the one reason the key makes. The key is in the check, so that no other act can end a session with this reason (the policies of one command are combined by OR).
CREATE POLICY "session_staff_bundle_change_select" ON "session" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'permission.bundle.approve'
      AND principal_type = 'STAFF'
      AND principal_id = nullif(current_setting('melarc.locked_identity', true), '')::uuid
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "session_staff_bundle_change_update" ON "session" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'permission.bundle.approve'
      AND principal_type = 'STAFF'
      AND terminated_at IS NULL
      AND principal_id = nullif(current_setting('melarc.locked_identity', true), '')::uuid
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'permission.bundle.approve'
      AND terminated_at IS NOT NULL
      AND termination_reason = 'AUTHORITY_CHANGED'
    ELSE false
  END
);
--> statement-breakpoint

-- THE LOCK ON THE SET OF ADMINISTRATORS (0164), restated with the key of the approval added: it is taken first, before the identity's lock, by the three acts that can reduce the set of active administrators.
CREATE OR REPLACE FUNCTION melarc.hold_administrator_set() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('staff.suspension.create', 'staff.identity.offboard', 'permission.bundle.approve') THEN
    RAISE EXCEPTION 'the set of administrators is held by a suspension, an offboarding or the approval of a bundle change and by nothing else' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('melarc.administrator_set', 0));
END
$$;
--> statement-breakpoint

-- WHO IS AN ADMINISTRATOR, in one place (0165 wrote it inline, in the facts; the definition is unchanged and is here moved): a bundle whose grants hold **both** authorities of recovery, `staff.mfa.reset` and `staff.credential.recover`, each at tier `P` and for **all** hubs. A bundle's name decides nothing. It is the invoker's
-- function and reads grants any staff context and the authentication capability may read; the application asks it for the bundle a change proposes, and the facts below ask it for every identity.
CREATE FUNCTION melarc.is_administrator_bundle(p_bundle uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT (SELECT pg_catalog.count(DISTINCT g.permission_key)
            FROM public.role_bundle_grant AS g
           WHERE g.bundle_id = p_bundle
             AND g.permission_key IN ('staff.mfa.reset', 'staff.credential.recover')
             AND g.tier = 'P'
             AND g.hub_scope = 'all') = 2
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.is_administrator_bundle(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.is_administrator_bundle(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.is_administrator_bundle(uuid) TO melarc_api_runtime;
--> statement-breakpoint

-- THE FACTS A SUSPENSION, AN OFFBOARDING AND THE APPROVAL OF A BUNDLE CHANGE JUDGE (0165), restated with the key added and the administrator's definition moved to the function above: nothing else of it changes (same signature, columns, guard, owner and grants).
CREATE OR REPLACE FUNCTION melarc.staff_standing_facts(p_identity uuid)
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
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('staff.suspension.create', 'staff.identity.offboard', 'permission.bundle.approve')
     OR p_identity IS NULL
     OR nullif(pg_catalog.current_setting('melarc.locked_identity', true), '')::uuid IS DISTINCT FROM p_identity THEN
    RAISE EXCEPTION 'the standing facts are read under the key of a suspension, an offboarding or the approval of a bundle change, for the identity the transaction has locked' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'authentication', true);
  RETURN QUERY
    WITH admins AS (
      -- THE ONE DEFINITION OF AN ADMINISTRATOR: melarc.is_administrator_bundle (both authorities of recovery, each at tier P and for all hubs).
      SELECT i.id, i.origin, i.status, i.credential_established_at, i.credential_generation, i.locked_until
        FROM public.staff_identity AS i
       WHERE melarc.is_administrator_bundle(i.role_bundle_id)
    ), target AS (
      SELECT i.id, i.origin FROM public.staff_identity AS i WHERE i.id = p_identity
    ), candidates AS (
      SELECT a.id,
             (a.origin = 'MAKER_CHECKER' AND a.status NOT IN ('PENDING_APPROVAL', 'REJECTED')) AS c1,
             (a.credential_established_at IS NOT NULL) AS c2,
             EXISTS (SELECT 1 FROM public.mfa_factor AS f WHERE f.staff_identity_id = a.id AND f.status = 'ACTIVE') AS c3,
             (a.status = 'ACTIVE' AND NOT (a.locked_until IS NOT NULL AND a.locked_until > pg_catalog.clock_timestamp())) AS c4,
             EXISTS (SELECT 1
                       FROM public.mfa_factor AS f
                       JOIN public.mfa_challenge AS ch ON ch.staff_identity_id = a.id
                      WHERE f.staff_identity_id = a.id AND f.status = 'ACTIVE'
                        AND ch.state = 'CONSUMED'
                        AND ch.credential_generation = a.credential_generation
                        AND ch.issued_at >= f.enrolled_at) AS c5
        FROM admins AS a
       WHERE a.origin <> 'BOOTSTRAP' AND a.id <> p_identity AND EXISTS (SELECT 1 FROM target AS t WHERE t.origin = 'BOOTSTRAP')
    )
    SELECT EXISTS (SELECT 1 FROM admins AS a WHERE a.id = p_identity),
           (SELECT pg_catalog.count(*)::integer FROM admins AS a WHERE a.status = 'ACTIVE' AND a.id <> p_identity),
           coalesce((SELECT t.origin = 'BOOTSTRAP' FROM target AS t), false),
           (pg_catalog.count(*) FILTER (WHERE c.c1))::integer,
           (pg_catalog.count(*) FILTER (WHERE c.c1 AND c.c2))::integer,
           (pg_catalog.count(*) FILTER (WHERE c.c1 AND c.c2 AND c.c3))::integer,
           (pg_catalog.count(*) FILTER (WHERE c.c1 AND c.c2 AND c.c3 AND c.c4))::integer,
           (pg_catalog.count(*) FILTER (WHERE c.c1 AND c.c2 AND c.c3 AND c.c4 AND c.c5))::integer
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

-- THE HISTORY OF A PERSON'S BUNDLE CHANGES, with the names a reviewer reads: both bundles and the reason as the caller reads them (a staff context reads the bundles and the reasons), the proposer and the decider as the system under the capability of 0106 for the ids those changes name and no other column of the identity. The
-- changes are read as the caller, through the person (the policy of the change shows only those of a person the caller's scope shows), so that a person outside the caller's hubs has none to show. **No free text is on the row, so none is in the answer.** Read under `staff.read` (the history), and under the
-- two keys (the answer of the proposal and of the decision, which name the change they wrote).
CREATE FUNCTION melarc.staff_bundle_changes(p_identity uuid, p_change uuid DEFAULT NULL)
RETURNS TABLE (
  id uuid,
  staff_identity_id uuid,
  from_role_bundle_id uuid,
  from_role_bundle_name text,
  to_role_bundle_id uuid,
  to_role_bundle_name text,
  state text,
  proposed_by uuid,
  proposed_by_name text,
  approved_by uuid,
  approved_by_name text,
  reason_code text,
  reason_label text,
  proposed_at timestamptz,
  decided_at timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  changes jsonb;
  names jsonb;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('staff.read', 'permission.bundle.assign', 'permission.bundle.approve') THEN
    RAISE EXCEPTION 'the bundle changes of a person are read by the holders of staff.read and by the two acts that write them, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_identity IS NULL THEN
    RAISE EXCEPTION 'the bundle changes are asked for one staff identity' USING ERRCODE = '22023';
  END IF;
  -- As the caller: the changes of the person the caller's scope shows, newest first, with the bundles' names and the reason's label.
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(x) ORDER BY x.proposed_at DESC, x.id), '[]'::jsonb) INTO changes
    FROM (
      SELECT c.id, c.staff_identity_id, c.from_role_bundle_id, fb.name AS from_role_bundle_name, c.to_role_bundle_id, tb.name AS to_role_bundle_name,
             c.state, c.proposed_by, c.approved_by, c.reason_code, coalesce(rc.label, c.reason_code) AS reason_label, c.proposed_at, c.decided_at
        FROM public.bundle_change AS c
        JOIN public.role_bundle AS fb ON fb.id = c.from_role_bundle_id
        JOIN public.role_bundle AS tb ON tb.id = c.to_role_bundle_id
        LEFT JOIN public.reason_code AS rc ON rc.code = c.reason_code
       WHERE c.staff_identity_id = p_identity AND (p_change IS NULL OR c.id = p_change)
    ) AS x;
  -- As the system, for the one statement that reads the names of the officers those changes name and no other column of the identity (the capability of 0106).
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'receiving_names', true);
  SELECT coalesce(pg_catalog.jsonb_object_agg(t.id::text, t.full_name), '{}'::jsonb) INTO names
    FROM public.staff_identity AS t
   WHERE t.id IN (
     SELECT (e ->> 'proposed_by')::uuid FROM pg_catalog.jsonb_array_elements(changes) AS e
     UNION
     SELECT (e ->> 'approved_by')::uuid FROM pg_catalog.jsonb_array_elements(changes) AS e WHERE e ->> 'approved_by' IS NOT NULL);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY
    SELECT (e ->> 'id')::uuid, (e ->> 'staff_identity_id')::uuid, (e ->> 'from_role_bundle_id')::uuid, e ->> 'from_role_bundle_name',
           (e ->> 'to_role_bundle_id')::uuid, e ->> 'to_role_bundle_name', e ->> 'state',
           (e ->> 'proposed_by')::uuid, names ->> (e ->> 'proposed_by'),
           (e ->> 'approved_by')::uuid, names ->> (e ->> 'approved_by'),
           e ->> 'reason_code', e ->> 'reason_label', (e ->> 'proposed_at')::timestamptz, (e ->> 'decided_at')::timestamptz
      FROM pg_catalog.jsonb_array_elements(changes) WITH ORDINALITY AS t(e, n)
     ORDER BY t.n;
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.staff_bundle_changes(uuid, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.staff_bundle_changes(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.staff_bundle_changes(uuid, uuid) TO melarc_api_runtime;
--> statement-breakpoint
