-- D-09-22 (SLICE-009; the Product Owner's decision of 6 December 2026 and his approval of the design on 8 December 2026): the write path of a
-- staff member's first authenticator. A person in a role that signs in without one (Ops Staff, Finance), who has a password and holds no
-- `ACTIVE` factor, cannot be given a role that needs one (`authenticator_required`, migration 0170) until they hold one, and before this nothing
-- could give them one: the first setup of a credential issues a factor for a privileged role only, and a reset needs a factor to revoke.
-- Forward of 0184 (which restated the closed sets: the purpose `MFA_FIRST_ENROLMENT`, the message kind of the same name, the factor's
-- creating purpose and the reason domain `STAFF_MFA_ENROLMENT`); nothing earlier is edited. Applied as melarc_migration_elevated, a member of
-- melarc_owner (MIGRATION_AND_SEEDING.md section 5.1); each `CREATE OR REPLACE` keeps the function's owner, grants and callers.
--
-- THE MECHANISM IS THE ONE OF 0029 AND 0030 (read their headers first): the act runs in the caller's own staff context under the key of the
-- operation, `staff.mfa.enrol` (`enrolStaffMfa`: a Senior Ops for a person of its own hub, a Platform Admin for a person of any hub), and the
-- rows only the `authentication` capability reached are admitted to that key, bound to the person the caller's scope shows and to the exact
-- shape of the act. The arms that read or change a grant or a delivery job are bound to the identity the act has locked
-- (`melarc.locked_identity`, set by `melarc.staff_locked_facts`) and name no other table, because the delivery worker reads those two tables
-- and holds no privilege on `staff_identity`; the arm that inserts a grant judges the person itself.
--
--   1. `melarc.setup_grant_insert_guard()`: an `MFA_ENROLMENT` continuation may now follow the consumed `MFA_FIRST_ENROLMENT` grant too.
--   2. `melarc.staff_locked_facts(uuid)`: admits `staff.mfa.enrol`, and nothing else about it changes (its "usable grant" and "pending
--      delivery" facts stay the reset's own; the act asks about its own link through the arms below).
--   3. The arms of `staff.mfa.enrol`: it reads and locks the person its scope shows (and changes none); reads the locked person's factors,
--      which the grant's insert arm asks about (and creates or changes none: the code that activates a factor is the person's alone); reads and
--      ends its own pending link of the locked person; issues one `MFA_FIRST_ENROLMENT` grant, in its own name, with no episode, to an `ACTIVE`
--      person of a role that signs in without an authenticator, with a password and no `ACTIVE` factor, who is not the caller; and queues,
--      reads and cancels that link's message (kind `MFA_FIRST_ENROLMENT`). It ends no session and changes no role.
-- The reason of the act and the key itself, for a database the seed filled before them, are 0186's, a file of its own that may run again.

CREATE OR REPLACE FUNCTION melarc.setup_grant_insert_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  target record;
BEGIN
  IF NEW.state IS DISTINCT FROM 'PENDING' OR NEW.consumed_at IS NOT NULL THEN
    RAISE EXCEPTION 'a setup grant is issued PENDING and unconsumed' USING ERRCODE = '23514';
  END IF;
  IF NEW.supersedes_grant_id IS NOT NULL THEN
    SELECT g.state, g.purpose, g.episode_id INTO target FROM public.setup_grant g WHERE g.id = NEW.supersedes_grant_id;
    -- A target that is not there is the foreign key's to refuse; one that is there, of another principal, is refused by the composite key
    -- as well, and by this rule too when it is of another purpose.
    IF FOUND AND (target.state IS DISTINCT FROM 'SUPERSEDED'
                  OR target.purpose IS DISTINCT FROM NEW.purpose
                  OR target.episode_id IS DISTINCT FROM NEW.episode_id) THEN
      RAISE EXCEPTION 'a reissue supersedes a SUPERSEDED grant of the same purpose and episode' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.continued_from_grant_id IS NOT NULL THEN
    SELECT g.state, g.purpose, g.episode_id INTO target FROM public.setup_grant g WHERE g.id = NEW.continued_from_grant_id;
    IF FOUND AND (target.state IS DISTINCT FROM 'CONSUMED'
                  OR target.episode_id IS DISTINCT FROM NEW.episode_id
                  OR target.purpose NOT IN ('STAFF_CREDENTIAL_SETUP', 'BOOTSTRAP_SETUP', 'MFA_REENROLMENT', 'MFA_FIRST_ENROLMENT')) THEN
      RAISE EXCEPTION 'a continuation continues the CONSUMED grant of the same episode that produced it' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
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
          'staff.identity.approve', 'staff.mfa.reset', 'staff.mfa.enrol', 'staff.session.revoke', 'staff.credential.recover',
          'staff.suspension.create', 'staff.suspension.lift', 'staff.identity.offboard',
          'permission.bundle.assign', 'permission.bundle.approve') THEN
    RAISE EXCEPTION 'the facts a mutation reads under the identity''s lock are read by staff.identity.approve, staff.mfa.reset, staff.mfa.enrol, staff.session.revoke, staff.credential.recover, the three keys of a standing and the two of a bundle change alone' USING ERRCODE = '42501';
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
-- Restated as 0168 restates it: the owner, nobody by default, and the API's login alone (a replacement keeps them; the migration lint asks every
-- migration that defines a definer function to say so).
ALTER FUNCTION melarc.staff_locked_facts(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.staff_locked_facts(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.staff_locked_facts(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- The person the link is sent to: read and locked in the caller's scope, changed never (the check of the update arm is false). A person with no
-- primary hub is reached by the all-hub scope alone.
CREATE POLICY "staff_identity_enroller_read" ON "staff_identity" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'staff.mfa.enrol'
      AND (melarc.hub_scope_mode() = 'ALL' OR primary_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "staff_identity_enroller_lock" ON "staff_identity" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'staff.mfa.enrol'
      AND (melarc.hub_scope_mode() = 'ALL' OR primary_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN false
    ELSE false
  END
);
--> statement-breakpoint
-- The locked person's factors: seen, so that the grant's insert arm can ask whether one is ACTIVE; there is no arm that changes or creates one.
CREATE POLICY "mfa_factor_enroller_select" ON "mfa_factor" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'staff.mfa.enrol'
      AND staff_identity_id = nullif(current_setting('melarc.locked_identity', true), '')::uuid
    ELSE false
  END
);
--> statement-breakpoint
-- The link: its own pending link of the locked person seen and ended; one issued, in the caller's name and with no episode, to an ACTIVE person
-- of a role that signs in without an authenticator, who has a password, holds no ACTIVE factor and is not the caller.
CREATE POLICY "setup_grant_enroller_select" ON "setup_grant" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'staff.mfa.enrol'
      AND principal_type = 'STAFF'
      AND purpose = 'MFA_FIRST_ENROLMENT'
      AND principal_id = nullif(current_setting('melarc.locked_identity', true), '')::uuid
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "setup_grant_enroller_insert" ON "setup_grant" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'staff.mfa.enrol'
      AND state = 'PENDING'
      AND principal_type = 'STAFF'
      AND purpose = 'MFA_FIRST_ENROLMENT'
      AND issued_by = melarc.current_principal_id()
      AND episode_id IS NULL
      AND continued_from_grant_id IS NULL
      AND attestation_challenge_hash IS NULL
      AND consumed_at IS NULL
      AND principal_id = nullif(current_setting('melarc.locked_identity', true), '')::uuid
      AND EXISTS (SELECT 1 FROM staff_identity i JOIN role_bundle b ON b.id = i.role_bundle_id
                   WHERE i.id = setup_grant.principal_id AND i.id <> melarc.current_principal_id()
                     AND i.status = 'ACTIVE' AND i.credential_generation > 0 AND NOT b.privileged)
      AND NOT EXISTS (SELECT 1 FROM mfa_factor f
                       WHERE f.staff_identity_id = setup_grant.principal_id AND f.status = 'ACTIVE')
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "setup_grant_enroller_update" ON "setup_grant" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'staff.mfa.enrol'
      AND principal_type = 'STAFF'
      AND purpose = 'MFA_FIRST_ENROLMENT'
      AND state = 'PENDING'
      AND principal_id = nullif(current_setting('melarc.locked_identity', true), '')::uuid
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'staff.mfa.enrol'
      AND state IN ('SUPERSEDED', 'EXPIRED')
    ELSE false
  END
);
--> statement-breakpoint
-- The link's message: queued for the locked person and for a pending link the caller issued to it, read and cancelled for the locked person's.
CREATE POLICY "credential_delivery_job_enroller_insert" ON "credential_delivery_job" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'staff.mfa.enrol'
      AND kind = 'MFA_FIRST_ENROLMENT'
      AND redemption_record_type = 'SETUP_GRANT'
      AND principal_type = 'STAFF'
      AND state = 'QUEUED'
      AND attempt_count = 0
      AND deferred_claims = 0
      AND lease_version = 0
      AND lease_owner IS NULL
      AND lease_expires_at IS NULL
      AND outcome_class IS NULL
      AND accepted_at IS NULL
      AND principal_id = nullif(current_setting('melarc.locked_identity', true), '')::uuid
      AND EXISTS (SELECT 1 FROM setup_grant g
                   WHERE g.id = credential_delivery_job.redemption_record_id AND g.principal_type = 'STAFF'
                     AND g.principal_id = credential_delivery_job.principal_id AND g.purpose = 'MFA_FIRST_ENROLMENT'
                     AND g.state = 'PENDING' AND g.issued_by = melarc.current_principal_id())
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "credential_delivery_job_enroller_select" ON "credential_delivery_job" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'staff.mfa.enrol'
      AND kind = 'MFA_FIRST_ENROLMENT'
      AND redemption_record_type = 'SETUP_GRANT'
      AND principal_type = 'STAFF'
      AND principal_id = nullif(current_setting('melarc.locked_identity', true), '')::uuid
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "credential_delivery_job_enroller_cancel" ON "credential_delivery_job" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'staff.mfa.enrol'
      AND kind = 'MFA_FIRST_ENROLMENT'
      AND redemption_record_type = 'SETUP_GRANT'
      AND principal_type = 'STAFF'
      AND state IN ('QUEUED', 'LEASED', 'RETRYABLE')
      AND principal_id = nullif(current_setting('melarc.locked_identity', true), '')::uuid
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'staff.mfa.enrol'
      AND state = 'CANCELLED'
    ELSE false
  END
);
