-- S9.27 (SLICE-009, Milestone D; permissions.md section 7; the Product Owner's decision of 5 December 2026, D-09-09 (c)): the two keys of a staff member's bundle change. `permission.bundle.assign` and `permission.bundle.approve` were in the catalogue and in no bundle. Senior Ops holds both at its own hub (tier S)
-- and the Platform Admin at every hub (tier P); **Ops Staff hold neither**: the proposal's key is narrowed to the two bundles that hold `staff.read`, which closes the reader gap of Gate PD-3R2 (D-09-09 (c)). Applied as melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1); it
-- changes no table, column, policy or function: it calls the bundle-change primitive of 0017 on the bundles, on the pattern and with the locks and labels of 0136, 0148, 0151 and 0160 (0168 makes what the keys act on).
--
--   * Only an addition. Each bundle's new content is the grants it holds now plus the rows below it does not hold yet, so no grant is removed or changed, the primitive reads the change as an ADDITION and no session is ended.
--   * Only where there is something to add: on an unseeded database there is nothing to add to; where the content is held already the primitive answers NONE and writes nothing. Ops Staff, Finance, the Rider and the Vendor are not touched.
--   * A key is held here and used by the three operations of a bundle change (`proposeBundleChange`, `approveBundleChange`, and the history under `staff.read`), which 0168 and the application make.

DO $bundle_change_grants$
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
        ('5eed0001-0000-4000-8000-000000000002'::uuid, 'permission.bundle.assign', 'own', 'any', 'S'),
        ('5eed0001-0000-4000-8000-000000000002'::uuid, 'permission.bundle.approve', 'own', 'any', 'S'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'permission.bundle.assign', 'all', 'any', 'P'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'permission.bundle.approve', 'all', 'any', 'P')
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

    outcome := melarc.change_role_bundle(seeded_bundle.id, NULL, merged, 'release-slice-009#bundle-change');
    IF outcome->>'kind' NOT IN ('ADDITION', 'NONE') THEN
      RAISE EXCEPTION 'the bundle change grants only add: the primitive answered % for a bundle', outcome->>'kind'
        USING ERRCODE = '55000';
    END IF;
  END LOOP;

  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$bundle_change_grants$;
