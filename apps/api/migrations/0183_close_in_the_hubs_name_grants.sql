-- SLICE-001, Stage 5, 1c (D-CL2; permissions.md section 7; the Product Owner's decisions of 5 and 8 December 2026): the key of an officer's close of a run in the hub's name and the reasons it is given
-- with. `hub.handover.record` is new: Senior Ops holds it at its own hub (tier S) and the Platform Admin at every hub (tier P); **Ops Staff, Finance, the Rider and the Vendor hold it not**. The six
-- codes of `PICKUP_RUN_CLOSE` are DRAFTED with the build and shown to the Product Owner, whose words they are: all are MELARC's to answer for, and only the last asks for a note. Applied as
-- melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1); it changes no table, column, policy or function (0182 makes what the key acts on and admits the domain): it
-- inserts the key and the reasons under the seed capability, as 0169 and 0176 do, and calls the bundle-change primitive of 0017 on the bundles, on the pattern and with the locks and labels of 0136,
-- 0148, 0151, 0160 and 0169.
--
--   * Only an addition. Each bundle's new content is the grants it holds now plus the rows below it does not hold yet, so no grant is removed or changed, the primitive reads the change as an ADDITION and no session is ended.
--   * Only where there is something to add: on an unseeded database there is nothing to add to (the seed writes the same rows there, from tools/seed); where the content is held already nothing is
--     inserted and the primitive answers NONE and writes nothing; and the file may run again.
DO $close_in_the_hubs_name_grants$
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
  PERFORM pg_catalog.set_config('melarc.task_capability', 'seed', true);
  IF EXISTS (SELECT 1 FROM public.permission) THEN
    INSERT INTO public.permission (key, domain)
    SELECT 'hub.handover.record', 'hub'
     WHERE NOT EXISTS (SELECT 1 FROM public.permission WHERE key = 'hub.handover.record');
  END IF;
  IF EXISTS (SELECT 1 FROM public.reason_code) THEN
    INSERT INTO public.reason_code (
      code, domain, valid_checkpoints, label, requires_note, requires_photo, requires_contact_attempt, requires_approval,
      attribution, consumes_delivery_attempt, requires_ops_review, requires_escalation, active, permitted_operations
    )
    SELECT v.code, 'PICKUP_RUN_CLOSE', NULL::text[], v.label, v.requires_note, false, false, false, 'MELARC', false, false, false, true, NULL::text[]
      FROM (VALUES
        ('RIDER_VEHICLE_BREAKDOWN', 'Rider vehicle breakdown', false),
        ('RIDER_UNWELL_OR_INJURED', 'Rider unwell or injured', false),
        ('RIDER_UNREACHABLE', 'Rider unreachable', false),
        ('PARCELS_BROUGHT_TO_HUB_BY_STAFF', 'Parcels brought to hub by staff', false),
        ('CUSTODY_COUNT_WRONG', 'Custody count wrong', false),
        ('RUN_CLOSED_FOR_ANOTHER_REASON', 'Run closed for another reason', true)
      ) AS v(code, label, requires_note)
     WHERE NOT EXISTS (SELECT 1 FROM public.reason_code AS r WHERE r.code = v.code);
  END IF;

  PERFORM pg_catalog.set_config('melarc.task_capability', 'policy_change', true);
  FOR seeded_bundle IN
    SELECT b.id, b.audience FROM public.role_bundle AS b ORDER BY b.id
  LOOP
    WITH added(bundle_id, permission_key, hub_scope, ownership_scope, tier) AS (
      VALUES
        ('5eed0001-0000-4000-8000-000000000002'::uuid, 'hub.handover.record', 'own', 'any', 'S'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'hub.handover.record', 'all', 'any', 'P')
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

    outcome := melarc.change_role_bundle(seeded_bundle.id, NULL, merged, 'release-slice-001#close-in-the-hubs-name');
    IF outcome->>'kind' NOT IN ('ADDITION', 'NONE') THEN
      RAISE EXCEPTION 'the grants of the close in the hub''s name only add: the primitive answered % for a bundle', outcome->>'kind'
        USING ERRCODE = '55000';
    END IF;
  END LOOP;

  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$close_in_the_hubs_name_grants$;
