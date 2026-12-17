-- SLICE-002, task C1 (permissions.md section 7, `dispatch.run.create`, `dispatch.run.assign` and `dispatch.run.sequence`: "A S P · A S: own hub · P: all
-- hubs"; confirmed 21 August 2026, MSC-DEC-232): the keys that build a draft run, order its stops and name its rider. They were in the catalogue and in no
-- bundle. Applied as melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1); it changes no table, column, policy or
-- function: it calls the bundle-change primitive of 0017 on the bundles, on the pattern and with the locks and labels of 0043, 0136, 0151 and 0195.
--
--   * Only an addition. Each bundle's new content is the grants it holds now plus the rows below it does not hold yet, so no grant is removed or changed,
--     the primitive reads the change as an ADDITION and no session is ended: a session issued before this keeps the snapshot it was issued with, and a
--     sign-in after it carries the keys.
--   * Only where there is something to add: on an unseeded database there is nothing to add to (the seed writes the whole content, tools/seed/bundles.ts
--     DELIVERY_PLAN_GRANTS); where the content is held already the primitive answers NONE and writes nothing.
--   * Staff alone: the Rider, the Vendor and Finance are not touched, and no fixed policy is released.

DO $delivery_run_grants$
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
    SELECT b.id FROM public.role_bundle AS b ORDER BY b.id
  LOOP
    WITH added(bundle_id, permission_key, hub_scope, ownership_scope, tier) AS (
      VALUES
        ('5eed0001-0000-4000-8000-000000000001'::uuid, 'dispatch.run.create', 'own', 'any', 'A'),
        ('5eed0001-0000-4000-8000-000000000001'::uuid, 'dispatch.run.sequence', 'own', 'any', 'A'),
        ('5eed0001-0000-4000-8000-000000000001'::uuid, 'dispatch.run.assign', 'own', 'any', 'A'),
        ('5eed0001-0000-4000-8000-000000000002'::uuid, 'dispatch.run.create', 'own', 'any', 'S'),
        ('5eed0001-0000-4000-8000-000000000002'::uuid, 'dispatch.run.sequence', 'own', 'any', 'S'),
        ('5eed0001-0000-4000-8000-000000000002'::uuid, 'dispatch.run.assign', 'own', 'any', 'S'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'dispatch.run.create', 'all', 'any', 'P'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'dispatch.run.sequence', 'all', 'any', 'P'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'dispatch.run.assign', 'all', 'any', 'P')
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

    outcome := melarc.change_role_bundle(seeded_bundle.id, NULL, merged, 'release-slice-002#delivery-run');
    IF outcome->>'kind' NOT IN ('ADDITION', 'NONE') THEN
      RAISE EXCEPTION 'the delivery run grants only add: the primitive answered % for a bundle', outcome->>'kind'
        USING ERRCODE = '55000';
    END IF;
  END LOOP;

  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$delivery_run_grants$;
