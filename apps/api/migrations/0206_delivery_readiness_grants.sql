-- SLICE-002, task C4 (permissions.md section 7, `dispatch.readiness.record`, `dispatch.motorcycle.substitute` and `dispatch.motorcycle.clear`): the three new
-- keys of a day's readiness, and the Rider's `dispatch.run.execute` and `dispatch.readiness.record`. Applied as melarc_migration_elevated, a member of
-- melarc_owner (MIGRATION_AND_SEEDING.md section 5.1); it changes no table, column, policy or function: it puts the keys in the catalogue of a database
-- the seed has filled (the pattern of 0190) and calls the bundle-change primitive of 0017, with the locks and labels of 0043, 0151, 0190 and 0195.
--
--   * Only an addition: no grant is removed or changed and no session is ended.
--   * Only where there is something to add: on an unseeded database the seed writes the whole content (tools/seed/bundles.ts DELIVERY_READINESS_GRANTS).
--   * The Rider's fixed policy is released once, as an addition, to the revision of this build (BUILD_FIXED_POLICY: 4). Finance and the Vendor are not touched.

DO $delivery_readiness_grants$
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
    ARRAY['RIDER']
  );

  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'seed', true);
  IF EXISTS (SELECT 1 FROM public.permission) THEN
    INSERT INTO public.permission (key, domain)
    SELECT wanted.key, 'dispatch'
      FROM (VALUES ('dispatch.readiness.record'), ('dispatch.motorcycle.substitute'), ('dispatch.motorcycle.clear')) AS wanted(key)
     WHERE NOT EXISTS (SELECT 1 FROM public.permission AS held WHERE held.key = wanted.key);
  END IF;

  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'policy_change', true);
  FOR seeded_bundle IN
    SELECT b.id, b.audience FROM public.role_bundle AS b ORDER BY b.id
  LOOP
    WITH added(bundle_id, permission_key, hub_scope, ownership_scope, tier) AS (
      VALUES
        ('5eed0001-0000-4000-8000-000000000001'::uuid, 'dispatch.readiness.record', 'own', 'any', 'A'),
        ('5eed0001-0000-4000-8000-000000000002'::uuid, 'dispatch.readiness.record', 'own', 'any', 'S'),
        ('5eed0001-0000-4000-8000-000000000002'::uuid, 'dispatch.motorcycle.substitute', 'own', 'any', 'S'),
        ('5eed0001-0000-4000-8000-000000000002'::uuid, 'dispatch.motorcycle.clear', 'own', 'any', 'S'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'dispatch.readiness.record', 'all', 'any', 'P'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'dispatch.motorcycle.substitute', 'all', 'any', 'P'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'dispatch.motorcycle.clear', 'all', 'any', 'P'),
        ('5eed0001-0000-4000-8000-000000000005'::uuid, 'dispatch.readiness.record', 'none', 'assigned', NULL),
        ('5eed0001-0000-4000-8000-000000000005'::uuid, 'dispatch.run.execute', 'none', 'assigned', NULL)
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

    outcome := melarc.change_role_bundle(seeded_bundle.id, NULL, merged, 'release-slice-002#readiness');
    IF outcome->>'kind' NOT IN ('ADDITION', 'NONE') THEN
      RAISE EXCEPTION 'the readiness grants only add: the primitive answered % for a bundle', outcome->>'kind'
        USING ERRCODE = '55000';
    END IF;
    IF outcome->>'kind' = 'ADDITION' AND seeded_bundle.audience = 'RIDER' THEN
      PERFORM melarc.change_fixed_policy('RIDER', false, 'release-slice-002#readiness-policy');
    END IF;
  END LOOP;

  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$delivery_readiness_grants$;
