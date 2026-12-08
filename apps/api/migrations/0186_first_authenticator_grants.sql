-- D-09-22 (SLICE-009; the Product Owner's decision of 6 December 2026 and his approval of the design on 8 December 2026): the reason and the key
-- of a staff member's first authenticator, for a database the reference seed filled before them, in a file of its own that may run again (the
-- grant migrations' rule: 0043, 0057, 0136, 0148, 0151, 0160, 0169). Forward of 0185, which made the write path the key acts on; nothing earlier
-- is edited. Applied as melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1).
--
--   1. The reason `MFA_ROLE_NEEDS_AUTHENTICATOR` (domain `STAFF_MFA_ENROLMENT`, operation `enrolStaffMfa`), as 0176 does for workflow reasons: a
--      label the Product Owner approved on 8 December 2026. An unseeded database gets it from the seed (tools/seed/reasons.ts), which writes the
--      same row; this does nothing there, and nothing when run again.
--   2. The key `staff.mfa.enrol` in the catalogue (0043's way: 0160 skipped this step and failed on a seeded database), then granted only by
--      addition (0169's way): Senior Ops at its own hub (tier S), the Platform Admin at every hub (tier P). Each bundle's new content is the
--      grants it holds plus the rows below it does not hold yet, so the primitive reads an ADDITION and no session is ended; nobody else holds it.
DO $first_authenticator_reason$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'seed', true);
  IF EXISTS (SELECT 1 FROM public.reason_code) THEN
    INSERT INTO public.reason_code (
      code, domain, valid_checkpoints, label, requires_note, requires_photo, requires_contact_attempt, requires_approval,
      attribution, consumes_delivery_attempt, requires_ops_review, requires_escalation, active, permitted_operations
    )
    SELECT 'MFA_ROLE_NEEDS_AUTHENTICATOR', 'STAFF_MFA_ENROLMENT', NULL::text[], 'A role that needs an authenticator is planned', false, false,
           false, false, 'MELARC', false, false, false, true, ARRAY['enrolStaffMfa']::text[]
     WHERE NOT EXISTS (SELECT 1 FROM public.reason_code AS held WHERE held.code = 'MFA_ROLE_NEEDS_AUTHENTICATOR');
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$first_authenticator_reason$;
--> statement-breakpoint
DO $first_authenticator_key$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  seeded_bundle record;
  merged jsonb;
  outcome jsonb;
BEGIN
  PERFORM melarc.lock_policy_keys(
    ARRAY[
      '5eed0001-0000-4000-8000-000000000001',
      '5eed0001-0000-4000-8000-000000000002',
      '5eed0001-0000-4000-8000-000000000003',
      '5eed0001-0000-4000-8000-000000000004',
      '5eed0001-0000-4000-8000-000000000005',
      '5eed0001-0000-4000-8000-000000000006'
    ]::uuid[],
    ARRAY[]::text[]
  );

  -- The key, in the catalogue of a database the seed has filled; the seed writes it to a new one.
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'seed', true);
  IF EXISTS (SELECT 1 FROM public.permission) THEN
    INSERT INTO public.permission (key, domain)
    SELECT 'staff.mfa.enrol', 'staff'
     WHERE NOT EXISTS (SELECT 1 FROM public.permission WHERE key = 'staff.mfa.enrol');
  END IF;

  PERFORM pg_catalog.set_config('melarc.task_capability', 'policy_change', true);
  FOR seeded_bundle IN
    SELECT b.id, b.audience FROM public.role_bundle AS b ORDER BY b.id
  LOOP
    WITH added(bundle_id, permission_key, hub_scope, ownership_scope, tier) AS (
      VALUES
        ('5eed0001-0000-4000-8000-000000000002'::uuid, 'staff.mfa.enrol', 'own', 'any', 'S'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'staff.mfa.enrol', 'all', 'any', 'P')
    ), content AS (
      SELECT g.permission_key, g.hub_scope, g.ownership_scope, g.tier
        FROM public.role_bundle_grant AS g
       WHERE g.bundle_id = seeded_bundle.id
      UNION ALL
      SELECT a.permission_key, a.hub_scope, a.ownership_scope, a.tier
        FROM added AS a
       WHERE a.bundle_id = seeded_bundle.id
         AND NOT EXISTS (
           SELECT 1 FROM public.role_bundle_grant AS held
            WHERE held.bundle_id = seeded_bundle.id AND held.permission_key = a.permission_key
         )
    )
    SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'permission_key', c.permission_key,
             'hub_scope', c.hub_scope,
             'ownership_scope', c.ownership_scope,
             'tier', c.tier)), '[]'::jsonb)
      INTO merged
      FROM content AS c;

    outcome := melarc.change_role_bundle(seeded_bundle.id, NULL, merged, 'release-slice-009#first-authenticator');
    IF outcome->>'kind' NOT IN ('ADDITION', 'NONE') THEN
      RAISE EXCEPTION 'the first authenticator''s grants only add: the primitive answered % for a bundle', outcome->>'kind'
        USING ERRCODE = '55000';
    END IF;
  END LOOP;

  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$first_authenticator_key$;
