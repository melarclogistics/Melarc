import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import {
  createDatabase,
  dropDatabase,
  listDatabases,
  observe,
  withClient,
} from '../harness/database.ts';
import { repositoryPaths } from '../harness/paths.ts';
import { startStack, startStacks, type Stack } from '../harness/stack.ts';

/**
 * The harness proved against itself, with no browser: the guarantees that make it safe to run on a developer's
 * machine and in CI. Each test starts stacks of its own, in directories of their own. No stack removes a database
 * it did not make, however idle it looks: the shared stack's database has no connection open between tests, and
 * a developer's own stack, or another run, looks the same.
 */
const directory = (name: string) => join(repositoryPaths().testResults, name);

test.describe('the lifecycle of a stack', () => {
  test.describe.configure({ timeout: 180_000 });

  // Break caught: a start that fails halfway leaving a database, a process, or both behind. They accumulate
  // quietly, and a machine that has run the suite a hundred times is full of them.
  test('a stack that fails to start leaves nothing behind', async () => {
    const before = await listDatabases();

    await expect(
      // An invalid log level is refused by the API at start, after the database exists and was migrated.
      startStack({
        runDirectory: directory('stack-failing'),
        apiEnvironment: { LOG_LEVEL: 'not-a-level' },
      }),
    ).rejects.toThrow(/api exited before it was ready[\s\S]*LOG_LEVEL/);

    expect(await listDatabases()).toEqual(before);
  });

  // Break caught: a stop that returns while a process still runs or the database still exists. Stop is the
  // thing every run ends with, and it has to be complete, and safe to repeat.
  test('stopping ends both processes, removes the database, and can be done twice', async () => {
    const stack = await startStack({ runDirectory: directory('stack-stopping') });
    expect(await listDatabases()).toContain(stack.database.name);

    await stack.stop();

    expect(stack.api.exited).toBe(true);
    expect(stack.ops.exited).toBe(true);
    await expect(
      fetch(`${stack.origin}/`, { signal: AbortSignal.timeout(2_000) }),
    ).rejects.toBeDefined();
    await expect(
      fetch(`${stack.apiOrigin}/livez`, { signal: AbortSignal.timeout(2_000) }),
    ).rejects.toBeDefined();
    expect(await listDatabases()).not.toContain(stack.database.name);
    await expect(stack.stop()).resolves.toBeUndefined();
  });

  // Break caught (audit F07): a stack that starts, fails to start, or stops removing a database that is not its
  // own because nothing is connected to it. This one belongs to another run, between two of its steps; it must be
  // there after all three, and the stacks' own databases must be gone.
  test("another run's idle database is left alone by a stack that starts, fails, or stops", async () => {
    const someoneElses = await createDatabase();
    try {
      const stack = await startStack({ runDirectory: directory('stack-neighbour') });
      const own = stack.database.name;
      expect(await listDatabases()).toEqual(expect.arrayContaining([someoneElses.name, own]));

      await expect(
        startStack({
          runDirectory: directory('stack-neighbour-failing'),
          apiEnvironment: { LOG_LEVEL: 'not-a-level' },
        }),
      ).rejects.toThrow(/api exited before it was ready/);
      expect(await listDatabases()).toContain(someoneElses.name);

      await stack.stop();
      const after = await listDatabases();
      expect(after).toContain(someoneElses.name);
      expect(after).not.toContain(own);
    } finally {
      await dropDatabase(someoneElses.name);
    }
  });

  // Break caught: two stacks sharing a database or a port, so that parallel runs, or a run and a developer's
  // own stack, corrupt each other's data. The first holds the two bootstrap administrators; the second is bare, and must hold nobody.
  test('two stacks at once share nothing', async () => {
    const [first, second] = await startStacks([
      { runDirectory: directory('stack-first'), journeys: true },
      { runDirectory: directory('stack-second') },
    ]);
    try {
      expect(second.database.name).not.toBe(first.database.name);
      expect(second.origin).not.toBe(first.origin);
      expect(second.apiOrigin).not.toBe(first.apiOrigin);

      const ada = first.administrators?.[0]?.workEmail ?? '';
      expect(await observe(first.database.name, 'audit-codes', ada)).not.toEqual([]);
      expect(await observe(second.database.name, 'audit-codes', ada)).toEqual([]);
    } finally {
      await Promise.all([first.stop(), second.stop()]);
    }
  });

  // Break caught: stacks started together, one of which fails to start, leaving the other behind. `Promise.all` gives up at the first failure and lets go of the stack that was still starting, so its
  // database stays on the server and its processes on the machine, and the run that did it (a killed run is not the only one) leaves them for the next. The stack that starts is the stack of the journeys
  // (a worker, folders of secrets), which takes longer than the one whose API refuses its settings, so the failure comes while it is still starting.
  test('when one of two stacks started at once fails to start, the other is stopped and its database dropped', async () => {
    const before = await listDatabases();
    const started: Stack[] = [];

    await expect(
      startStacks(
        [
          { runDirectory: directory('stack-together-started'), journeys: true },
          {
            runDirectory: directory('stack-together-failing'),
            apiEnvironment: { LOG_LEVEL: 'not-a-level' },
          },
        ],
        { started: (stack) => started.push(stack) },
      ),
    ).rejects.toThrow(/api exited before it was ready[\s\S]*LOG_LEVEL/);

    // The one that started was up, and it is down: its processes ended, its folders removed, its database dropped. The one that failed left nothing.
    expect(started).toHaveLength(1);
    const other = started[0];
    if (other === undefined) throw new Error('the stack that started was never seen');
    expect(other.api.exited).toBe(true);
    expect(other.ops.exited).toBe(true);
    expect(other.worker?.exited).toBe(true);
    expect(other.captureDirectory).toBeDefined();
    expect(other.custodyDirectory).toBeDefined();
    expect(existsSync(other.captureDirectory ?? '')).toBe(false);
    expect(existsSync(other.custodyDirectory ?? '')).toBe(false);
    await expect(
      fetch(`${other.origin}/`, { signal: AbortSignal.timeout(2_000) }),
    ).rejects.toBeDefined();
    const after = await listDatabases();
    expect(after).not.toContain(other.database.name);
    expect(after).toEqual(before);
  });

  // Break caught (S0.45): a stack of the journeys leaving its worker running, its folders (which hold the administrators' one-time
  // secrets and the links of every message, in clear) on the disk, or its database behind. They are the first things a killed or a
  // failed run would leave on a developer's machine.
  test('a stack of the journeys also ends its worker and removes its folders', async () => {
    const stack = await startStack({ runDirectory: directory('stack-journeys'), journeys: true });
    const capture = stack.captureDirectory ?? '';
    const custody = stack.custodyDirectory ?? '';
    try {
      expect(stack.worker?.exited).toBe(false);
      expect(existsSync(capture)).toBe(true);
      // One bundle for each administrator, with nothing else beside them.
      expect(readdirSync(custody)).toHaveLength(2);
      expect(stack.administrators).toHaveLength(2);
    } finally {
      await stack.stop();
    }

    expect(stack.worker?.exited).toBe(true);
    expect(existsSync(capture)).toBe(false);
    expect(existsSync(custody)).toBe(false);
    expect(await listDatabases()).not.toContain(stack.database.name);
  });

  // Break caught: the API holding the owner's powers. Whatever the API is given must not be able to change the
  // schema: the runtime role is not the owner.
  test('gives the API a database identity that cannot change the schema', async () => {
    const stack = await startStack({ runDirectory: directory('stack-identity') });
    try {
      const refusal = await withClient(stack.database.runtimeUrl, async (client) => {
        try {
          await client.query('create table public.smuggled (id int)');
          return 'allowed';
        } catch (error) {
          return (error as { code?: string }).code;
        }
      });

      expect(refusal).toBe('42501');
    } finally {
      await stack.stop();
    }
  });
});
