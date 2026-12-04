-- S8.20 to S8.26 (SLICE-008, Milestone D; permissions.md section 7; the Product Owner's decisions of 30 November 2026): the six keys of suspension and its consequences were in the catalogue and in no bundle, so no one could use the operations
-- they name. Senior Ops holds the three that are a hub's (`vendor.suspension.create`, `vendor.suspension.lift`, `vendor.held_parcel.decide`, each at its own hub), and the Platform Admin those three at every hub and the three that are
-- its alone (`vendor.held_parcel.escalate`, `vendor.organization.terminate`, `vendor.security_hold.manage`). Applied as melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1); it changes no table, column,
-- policy or function: it calls the bundle-change primitive of 0017 on the two bundles, on the pattern and with the locks and labels of 0136 and 0148.
--
--   * Only an addition. Each bundle's new content is the grants it holds now plus the rows below it does not hold yet, so no grant is removed or changed, the primitive reads the change as an ADDITION and no session is ended.
--   * Only where there is something to add: on an unseeded database there is nothing to add to; where the content is held already the primitive answers NONE and writes nothing. Ops Staff, Finance, the Rider and the Vendor are not touched.

DO $vendor_suspension_grants$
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
        ('5eed0001-0000-4000-8000-000000000002'::uuid, 'vendor.suspension.create', 'own', 'any', 'S'),
        ('5eed0001-0000-4000-8000-000000000002'::uuid, 'vendor.suspension.lift', 'own', 'any', 'S'),
        ('5eed0001-0000-4000-8000-000000000002'::uuid, 'vendor.held_parcel.decide', 'own', 'any', 'S'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'vendor.suspension.create', 'all', 'any', 'P'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'vendor.suspension.lift', 'all', 'any', 'P'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'vendor.held_parcel.decide', 'all', 'any', 'P'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'vendor.held_parcel.escalate', 'all', 'any', 'P'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'vendor.organization.terminate', 'all', 'any', 'P'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'vendor.security_hold.manage', 'all', 'any', 'P')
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

    outcome := melarc.change_role_bundle(seeded_bundle.id, NULL, merged, 'release-slice-008#vendor-suspension');
    IF outcome->>'kind' NOT IN ('ADDITION', 'NONE') THEN
      RAISE EXCEPTION 'the vendor suspension grants only add: the primitive answered % for a bundle', outcome->>'kind'
        USING ERRCODE = '55000';
    END IF;
  END LOOP;

  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$vendor_suspension_grants$;
