-- S8.5 (SLICE-008, Milestone A; permissions.md section 7: vendor.organization.create is A S P, own hub, P at every hub): the key that lets Ops create a vendor is granted to the bundles
-- explicitly (Ops Staff and Senior Ops create within their hub grant, a Platform Admin at every hub, as the owner's decision of 5 November 2026 gave the Platform Admin's other grants). Applied as
-- melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1); it changes no table, column, policy or function: it calls the bundle-change primitive of 0017 on the three
-- seeded staff bundles, on the pattern and with the locks and labels of 0043, 0057 and 0130.
--
--   * Only an addition. Each bundle's new content is the grants it holds now plus the rows below that it does not hold yet, so no grant is removed or changed, the primitive reads the change as an ADDITION and no session
--     is ended: a session issued before this keeps the snapshot it was issued with and a sign-in after it carries the new key (OB-S1-03). The Platform Admin's reach is the all-hub scope the seed gives it (tools/seed/bundles.ts).
--   * Only where there is something to add. On a database that has not been seeded the permission and bundle tables are empty and there is nothing to add to: the seed writes the whole content there. Where the content is held
--     already (a database seeded after this, or this run twice) the primitive answers NONE and writes nothing. Finance, the Rider and the Vendor are not touched.
--   * Only the maker's half. vendor.organization.approve and vendor.read are held already; no other key of the slice is granted here (each comes with its milestone).

DO $vendor_create_grant$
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
        ('5eed0001-0000-4000-8000-000000000001'::uuid, 'vendor.organization.create', 'own', 'any', 'A'),
        ('5eed0001-0000-4000-8000-000000000002'::uuid, 'vendor.organization.create', 'own', 'any', 'S'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'vendor.organization.create', 'all', 'any', 'P')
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

    outcome := melarc.change_role_bundle(seeded_bundle.id, NULL, merged, 'release-slice-008#vendor-organization-create');
    IF outcome->>'kind' NOT IN ('ADDITION', 'NONE') THEN
      RAISE EXCEPTION 'the vendor.organization.create grant only adds: the primitive answered % for a bundle', outcome->>'kind'
        USING ERRCODE = '55000';
    END IF;
  END LOOP;

  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$vendor_create_grant$;
