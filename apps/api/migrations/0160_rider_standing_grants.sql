-- S9.13 (SLICE-009, Milestone B; permissions.md section 7; the Product Owner's decision of 4 December 2026, D-09-03): the four keys of a rider's standing. `staff.suspension.create` and `staff.identity.offboard` were in the catalogue and
-- in no bundle (their rows already said *Ops Staff member or Rider*); `staff.suspension.lift` and `staff.rider_availability.set` are new. Senior Ops holds the three that are a hub's decision, each at its own hub (the lift, as the vendor's,
-- is the suspension's own authority, D-09-07), Ops Staff hold only the availability (routine and reversible, as revoking a device is), and the Platform Admin holds all four at every hub. Applied as melarc_migration_elevated, a member of
-- melarc_owner (MIGRATION_AND_SEEDING.md section 5.1); it changes no table, column, policy or function: it calls the bundle-change primitive of 0017 on the three bundles, on the pattern and with the locks and labels of 0136, 0148 and 0151.
--
--   * Only an addition. Each bundle's new content is the grants it holds now plus the rows below it does not hold yet, so no grant is removed or changed, the primitive reads the change as an ADDITION and no session is ended.
--   * Only where there is something to add: on an unseeded database there is nothing to add to; where the content is held already the primitive answers NONE and writes nothing. Finance, the Rider and the Vendor are not touched.
--   * A key is held here and used by no operation of a staff member's standing: the suspension, its lift and the offboarding of a staff member are Milestone C's, which finds the keys held and grants nothing more.

DO $rider_standing_grants$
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

  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'policy_change', true);
  FOR seeded_bundle IN
    SELECT b.id, b.audience FROM public.role_bundle AS b ORDER BY b.id
  LOOP
    WITH added(bundle_id, permission_key, hub_scope, ownership_scope, tier) AS (
      VALUES
        ('5eed0001-0000-4000-8000-000000000001'::uuid, 'staff.rider_availability.set', 'own', 'any', 'A'),
        ('5eed0001-0000-4000-8000-000000000002'::uuid, 'staff.suspension.create', 'own', 'any', 'S'),
        ('5eed0001-0000-4000-8000-000000000002'::uuid, 'staff.suspension.lift', 'own', 'any', 'S'),
        ('5eed0001-0000-4000-8000-000000000002'::uuid, 'staff.identity.offboard', 'own', 'any', 'S'),
        ('5eed0001-0000-4000-8000-000000000002'::uuid, 'staff.rider_availability.set', 'own', 'any', 'S'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'staff.suspension.create', 'all', 'any', 'P'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'staff.suspension.lift', 'all', 'any', 'P'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'staff.identity.offboard', 'all', 'any', 'P'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'staff.rider_availability.set', 'all', 'any', 'P')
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

    outcome := melarc.change_role_bundle(seeded_bundle.id, NULL, merged, 'release-slice-009#rider-standing');
    IF outcome->>'kind' NOT IN ('ADDITION', 'NONE') THEN
      RAISE EXCEPTION 'the rider standing grants only add: the primitive answered % for a bundle', outcome->>'kind'
        USING ERRCODE = '55000';
    END IF;
  END LOOP;

  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$rider_standing_grants$;
