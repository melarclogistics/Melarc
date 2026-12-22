-- SLICE-002, task B6 (R1 §1.2; the Product Owner's Batch 3 instruction of 14 December 2026): the three recipient-contact reasons the delivery-day
-- call adds, and the two numbers of the rule for carrying a parcel not reached, reach a database seeded before them, in a file that may be run again,
-- as migrations 0171, 0176 and 0056 do. Applied as melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1).
--
--   * Only a database the reference seed has filled gets them (the seed refuses a database that holds a row, so one seeded earlier can never be
--     seeded again), once, under the seed capability; a database not yet seeded gets the same rows from the seed (tools/seed/).
--   * The reasons are offered before dispatch alone (the checkpoint this slice builds); their codes are the plan's, their words and attribution
--     proposed (domain-model.md section 3.9).
DO $delivery_day_call$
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
    SELECT v.code, v.domain, v.valid_checkpoints, v.label, v.requires_note, v.requires_photo, v.requires_contact_attempt,
           v.requires_approval, v.attribution, v.consumes_delivery_attempt, v.requires_ops_review, v.requires_escalation,
           v.active, v.permitted_operations
      FROM (VALUES
      ('THIRD_PARTY_ANSWERED', 'RECIPIENT_CONTACT', ARRAY['PRE_DISPATCH']::text[], 'Someone else answered', true, false, false, false, 'CUSTOMER', false, false, false, true, NULL::text[]),
      ('FEE_DISPUTED', 'RECIPIENT_CONTACT', ARRAY['PRE_DISPATCH']::text[], 'Fee disputed', false, false, false, false, 'CUSTOMER', false, true, false, true, NULL::text[]),
      ('ORDER_DENIED', 'RECIPIENT_CONTACT', ARRAY['PRE_DISPATCH']::text[], 'Order denied', false, false, false, false, 'EXTERNAL', false, true, false, true, NULL::text[])
      ) AS v(
        code, domain, valid_checkpoints, label, requires_note, requires_photo, requires_contact_attempt, requires_approval,
        attribution, consumes_delivery_attempt, requires_ops_review, requires_escalation, active, permitted_operations
      )
     WHERE NOT EXISTS (SELECT 1 FROM public.reason_code AS held WHERE held.code = v.code);
  END IF;
  IF EXISTS (SELECT 1 FROM public.setting) THEN
    INSERT INTO public.setting (key, scope, value_type, value, unit, description)
    SELECT v.key, v.scope, v.value_type, v.value, v.unit, v.description
      FROM (VALUES
        ('delivery_carry_attempts_required', 'COMPANY', 'integer', '2'::jsonb, 'attempts', 'The unsuccessful delivery-day attempts, at least, before a parcel nobody reached may be carried on Ops’s choice (R1 §1.2).'),
        ('delivery_carry_attempt_gap_minutes', 'COMPANY', 'integer', '15'::jsonb, 'minutes', 'The minutes, at least, between the first and the last of those attempts (R1 §1.2).')
      ) AS v(key, scope, value_type, value, unit, description)
     WHERE NOT EXISTS (SELECT 1 FROM public.setting AS held WHERE held.key = v.key);
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$delivery_day_call$;
