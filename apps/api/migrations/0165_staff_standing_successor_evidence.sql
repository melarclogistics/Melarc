-- SLICE-009, Milestone C, S9.21: the correction of the Product Owner's review of 5 December 2026 to what a bootstrap administrator's succession counts (MIGRATION_AND_SEEDING.md section 3.4; state-machines.md section 13.3). The migration the facts were written in (0164) is not edited (the migrations only a branch has are
-- free, but a person may hold 0164 locally and a changed one is refused by `runMigrations`): this restates the one function, with the same signature, the same columns and the same guard, and the same owner and grants.
--
-- THREE THINGS THE FACTS GOT WRONG, and what they are now:
--
--   * WHO IS AN ADMINISTRATOR. It was "a grant of `staff.mfa.reset` at tier `P`": one authority, at any scope. The succession exists so that someone can always **reset a factor and recover a credential** (permissions.md: `staff.mfa.reset` and `staff.credential.recover`, each tier `P` only, all hubs), so an administrator is a person whose bundle holds **both**, each at tier `P` and for **all hubs**.
--     A role's name decides nothing, and a bundle that has one of the two (or both at the person's own hub) is not one: a person who can reset a factor and not recover a credential cannot rescue a colleague who has lost both. It is **one expression, in the `admins` set below**, and the target, the others that are active (the last-administrator rule) and the candidates for a succession are all read from it.
--   * READY. "Authentication-ready" was an `ACTIVE` identity with a credential and an `ACTIVE` factor. The sign-in also refuses a credential that is **locked out at this moment** (`locked_until` in the future on the database's clock: `findStaffForSignIn`), so a successor whose lock is in force cannot sign in and does not count; one whose lock has run out is no lock.
--   * PROVEN. "At least one successful normal privileged MFA sign-in" was "a privileged session row exists". `session.privileged` is generated from the bundle the session was issued under: it records neither the credential nor the authenticator the person signed in with, so it cannot say that the credential and the authenticator they hold today work together
--     (a session from before a recovery or a reset says nothing of them). The record that does is the challenge of the sign-in: **`completeStaffMfaSignIn` is the only operation that consumes one**, in the transaction that issues the privileged session, on the credential generation the password step proved. So a successor is proven by **a consumed challenge of the identity on the credential
--     it holds now, issued at or after the moment the authenticator it holds now was enrolled** (a code is only ever accepted from the one `ACTIVE` factor, so a challenge consumed after that moment was consumed with it). A challenge stays as the history of a sign-in (nothing deletes one).
--
-- The five conditions, their order, the cumulative filter and the names of the refusals are unchanged: condition 4 (ready) now also requires that the credential is not locked out, and condition 5 (proven) is the consumed challenge. Only counts are returned: no identifier, secret or address.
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
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('staff.suspension.create', 'staff.identity.offboard')
     OR p_identity IS NULL
     OR nullif(pg_catalog.current_setting('melarc.locked_identity', true), '')::uuid IS DISTINCT FROM p_identity THEN
    RAISE EXCEPTION 'the standing facts are read under the key of a suspension or an offboarding, for the identity the transaction has locked' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'authentication', true);
  RETURN QUERY
    WITH admins AS (
      -- THE ONE DEFINITION OF AN ADMINISTRATOR: both authorities of recovery, each at tier P and for all hubs.
      SELECT i.id, i.origin, i.status, i.credential_established_at, i.credential_generation, i.locked_until
        FROM public.staff_identity AS i
       WHERE (SELECT pg_catalog.count(DISTINCT g.permission_key)
                FROM public.role_bundle_grant AS g
               WHERE g.bundle_id = i.role_bundle_id
                 AND g.permission_key IN ('staff.mfa.reset', 'staff.credential.recover')
                 AND g.tier = 'P'
                 AND g.hub_scope = 'all') = 2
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
