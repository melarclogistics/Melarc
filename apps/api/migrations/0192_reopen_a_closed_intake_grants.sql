-- SLICE-001, Stage 5, item 2 (D-CL9, OB-S1-151; the Product Owner's decisions of 5 and 9 December 2026; permissions.md section 7): the key of the reopen of a closed intake, for a database the reference seed filled
-- before it, in a file of its own that may run again (the grant migrations' rule: 0043, 0057, 0136, 0148, 0151, 0160, 0169, 0186, 0188, 0190). Forward of 0191, which made the record and the operation the key
-- acts on; nothing earlier is edited. Applied as melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1).
--
-- 'hub.intake.reopen' has been in the catalogue since the first seed and was granted to nobody (D-07 deferred it, and its text said the Platform Admin alone); it is written here only where it is missing (0043's way),
-- then granted only by addition (0169's way): Senior Ops at its own hub (tier S), the Platform Admin at every hub (tier P). Ops Staff, Finance, the Rider and the Vendor do not hold it. Each bundle's new content
-- is the grants it holds plus the rows below it does not hold yet, so the primitive reads an ADDITION and no session is ended. An unseeded database gets the key and the grants from the seed (tools/seed), which
-- writes the same rows; this does nothing there, and nothing when run again.
DO $reopen_intake_key$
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
    SELECT wanted.key, 'hub'
      FROM (VALUES ('hub.intake.reopen')) AS wanted(key)
     WHERE NOT EXISTS (SELECT 1 FROM public.permission AS held WHERE held.key = wanted.key);
  END IF;

  PERFORM pg_catalog.set_config('melarc.task_capability', 'policy_change', true);
  FOR seeded_bundle IN
    SELECT b.id, b.audience FROM public.role_bundle AS b ORDER BY b.id
  LOOP
    WITH added(bundle_id, permission_key, hub_scope, ownership_scope, tier) AS (
      VALUES
        ('5eed0001-0000-4000-8000-000000000002'::uuid, 'hub.intake.reopen', 'own', 'any', 'S'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'hub.intake.reopen', 'all', 'any', 'P')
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

    outcome := melarc.change_role_bundle(seeded_bundle.id, NULL, merged, 'release-slice-001#reopen-a-closed-intake');
    IF outcome->>'kind' NOT IN ('ADDITION', 'NONE') THEN
      RAISE EXCEPTION 'the reopen''s grant only adds: the primitive answered % for a bundle', outcome->>'kind'
        USING ERRCODE = '55000';
    END IF;
  END LOOP;

  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$reopen_intake_key$;
