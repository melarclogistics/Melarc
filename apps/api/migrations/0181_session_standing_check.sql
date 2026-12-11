-- D-09-23 (SLICE-009): the production detector of an access-ending act that succeeded and left a session usable (the Product Owner's decisions of 6 and 7 December 2026; delivery/planning/SLICE-009-IMPLEMENTATION-PLAN.md,
-- D-09-23; OBSERVABILITY_AND_RECOVERY.md section 3, the Identity administration row, and section 4.3f). Applied as melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1). It is a NEW
-- migration: nothing earlier is edited. It changes no table, adds no column, no setting and no permission, and writes no row.
--
-- Every act that ends someone's access (a suspension, an offboarding, a rider made unavailable, the approval of a bundle change) ends ALL the person's unended sessions in its own transaction, and a session is issued only
-- to a person who is ACTIVE, under the bundle they hold, with their row locked. So two counts must always be zero: the sessions no act has ended of a person who is not ACTIVE, and the staff sessions issued from a bundle the
-- person no longer holds. The counters of the acts see an act that failed; these see what an act that succeeded left behind, whichever act or path left it.
--
--   1. ONE function (melarc.sessions_outliving_access), executable by the capability role melarc_worker_cap_session_standing_check alone, which the worker's login inherits. The role is provisioned outside the migrations
--      (db:bootstrap on a developer's machine; the operator's step before db:migrate elsewhere: MIGRATION_AND_SEEDING.md section 5.1) and holds no privilege on any table. The function runs as the owner, is STABLE (PL/pgSQL
--      refuses a write in a function that is not volatile), answers its own capability and nobody else (SQLSTATE 42501), and returns four counts and nothing of a person:
--        * the unended sessions of a staff member whose status is not ACTIVE, of a rider whose status is not ACTIVE, and of a vendor account whose status is not ACTIVE (the account's status is what a vendor's sign-in
--          judges and what a suspension sets; the organisation's approval is not a session's standing);
--        * the unended sessions of a staff member whose bundle is not the one the person holds now.
--      A session is counted while nothing has ended it (terminated_at is null), whether or not its time has passed: an act ends every unended session, so one it left is the defect either way, and the count needs no
--      setting of a session's life. The partial index of the live sessions (session_principal_live_idx, migration 0016) is what it reads.
--   2. The policies. Each names the capability, the owner (current_user) and the rows it reaches, and SELECT only. **None names another table**: every sign-in reads session, and a table a policy names is locked by every
--      statement on the table the policy is on, whether or not its branch runs (migration 0156). The sessions: the unended ones. The staff: every row (the bundle count reads the bundle of the active ones). The riders and
--      the vendor accounts: the ones that are not ACTIVE.

CREATE POLICY "session_session_standing_read" ON "session" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'session_standing_check' AND current_user = 'melarc_owner' AND "session"."terminated_at" IS NULL
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "staff_identity_session_standing_read" ON "staff_identity" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'session_standing_check' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "rider_identity_session_standing_read" ON "rider_identity" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'session_standing_check' AND current_user = 'melarc_owner' AND "rider_identity"."status" <> 'ACTIVE'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_account_session_standing_read" ON "vendor_account" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'session_standing_check' AND current_user = 'melarc_owner' AND "vendor_account"."status" <> 'ACTIVE'
    ELSE false
  END
);
--> statement-breakpoint

-- melarc.sessions_outliving_access: the check's one read. It answers the session standing check and nobody else (SQLSTATE 42501), takes nothing, and answers the four counts.
CREATE FUNCTION melarc.sessions_outliving_access()
RETURNS TABLE (out_staff integer, out_rider integer, out_vendor integer, out_bundle integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'session_standing_check' THEN
    RAISE EXCEPTION 'the sessions that outlive their access are counted by the session standing check, and by nobody else' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY SELECT
    (SELECT pg_catalog.count(*)::integer FROM public.session AS s JOIN public.staff_identity AS p ON p.id = s.principal_id
      WHERE s.principal_type = 'STAFF' AND s.terminated_at IS NULL AND p.status <> 'ACTIVE'),
    (SELECT pg_catalog.count(*)::integer FROM public.session AS s JOIN public.rider_identity AS p ON p.id = s.principal_id
      WHERE s.principal_type = 'RIDER' AND s.terminated_at IS NULL AND p.status <> 'ACTIVE'),
    (SELECT pg_catalog.count(*)::integer FROM public.session AS s JOIN public.vendor_account AS p ON p.id = s.principal_id
      WHERE s.principal_type = 'VENDOR' AND s.terminated_at IS NULL AND p.status <> 'ACTIVE'),
    (SELECT pg_catalog.count(*)::integer FROM public.session AS s JOIN public.staff_identity AS p ON p.id = s.principal_id
      WHERE s.principal_type = 'STAFF' AND s.terminated_at IS NULL AND s.bundle_id <> p.role_bundle_id);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.sessions_outliving_access() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.sessions_outliving_access() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.sessions_outliving_access() TO melarc_worker_cap_session_standing_check;
