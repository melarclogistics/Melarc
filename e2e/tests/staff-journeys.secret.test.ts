import { JOURNEY_GROUP_VARIABLE, journeyGroupFrom } from '../harness/journeys/journey-groups.ts';
import { journeysOfGroup } from '../harness/journeys/staff-journeys.ts';
import { expect, test } from '../harness/secret-test.ts';

/**
 * @shows-secret
 * The staff journeys of the Ops Portal (S0.46), over plain HTTP in Chromium: `pnpm run test:e2e`. Passwords, setup keys, codes and the
 * one-time secrets of the custody bundles are typed into and read from real pages, so the spec runs with the recorders off and compares
 * facts and never a secret (`harness/evidence-policy.ts`).
 *
 * **This run is a diagnostic and not the evidence of AC-SLICE-000-127.** The session cookies are `Secure`, and what an engine does with a
 * `Secure` cookie on a loopback address over plain HTTP is its own business; the evidence is the same journeys over the trusted HTTPS
 * origin in Chromium, Firefox and WebKit (`https-staff-journeys.secret.test.ts`, `pnpm run test:e2e:https`, CI). The journeys are one
 * story told in order, so they run serially and a failure stops the rest.
 *
 * **In CI this run walks the delivery group** (`MELARC_JOURNEY_GROUP=delivery`, set on the step of the `integrated` job: the two administrators' journeys and the delivery walk of SLICE-002, E6; `journey-groups.ts`), and the three
 * HTTPS jobs walk the staff group in their engines: a job may last 30 minutes at most, and the two lists together are longer than this run's share of it (the hosted run on 74c3f195). Without the variable, which is how a developer's
 * `pnpm run test:e2e` runs, it walks the whole list (`all`).
 */
test.describe.serial('the staff journeys, over plain HTTP in Chromium', () => {
  test.describe.configure({ timeout: 300_000 });

  for (const journey of journeysOfGroup(
    journeyGroupFrom(process.env[JOURNEY_GROUP_VARIABLE], 'all'),
  )) {
    test(journey.title, async ({ page, context, stack, sandbox, browserOrigin }) => {
      await journey.run({ page, context, stack, sandbox, origin: browserOrigin });

      // Nothing left the machine, from the browser or from the API or the worker.
      expect(sandbox.externalBrowserRequests()).toEqual([]);
      expect(sandbox.outboundAttempts()).toEqual([]);
    });
  }
});
