-- SLICE-009, the Product Owner's ruling of 7 December 2026 on the findings of the slice (item 1): **the last-administrator rule counts another Platform Admin only if they can sign in**. Applied as
-- melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1). Forward of 0176; nothing earlier is edited.
--
-- A suspension, an offboarding and the approval of a bundle change that would take the authority from a Platform Admin refuse it (`last_platform_admin`, D-09-08 and D-09-09 (g)) when no other
-- administrator remains. Until now the count was every other administrator whose status is ACTIVE, so a Platform Admin approved but never set up (no password, or no proved authenticator) was counted:
-- the one administrator who could sign in could be removed, and with the other's setup link lapsed nobody in the platform could send a new one (re-issuing it is a Platform Admin's act for a privileged
-- role). Now the count is of the other administrators who are ACTIVE, **have set a password** (`credential_established_at`) **and hold a proved authenticator** (an `ACTIVE` factor: a factor created and
-- never proved is no proof). A lockout of the moment (`locked_until` in the future) does not take an administrator out of it: it ends by itself, and the person can then sign in. The column keeps its
-- name, `other_active_platform_admins`, which both services read; its meaning is the one above.
--
-- Nothing else of the function changes (0168's text: the same signature, columns, guard, the one definition of an administrator, the five conditions of the bootstrap succession, owner and grants).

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
           -- THE OTHER ADMINISTRATORS WHO CAN SIGN IN (7 December 2026): ACTIVE, a password set and a proved authenticator; a lockout of the moment does not take one out.
           (SELECT pg_catalog.count(*)::integer
              FROM admins AS a
             WHERE a.status = 'ACTIVE' AND a.id <> p_identity
               AND a.credential_established_at IS NOT NULL
               AND EXISTS (SELECT 1 FROM public.mfa_factor AS f WHERE f.staff_identity_id = a.id AND f.status = 'ACTIVE')),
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
