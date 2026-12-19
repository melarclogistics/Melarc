import { act, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  errorResponse,
  installFakeApi,
  json,
  type FakeApi,
} from '../../../../test-support/fake-api';
import { useApiClient, type ApiClient } from '../../../../platform/api/api-client';
import { runQueryOptions } from '../../../../platform/dispatch/use-run-queries';
import { renderWithProviders } from '../../../../test-support/render-providers';
import { sessionFixture } from '../../../../test-support/session-fixture';
import { OTHER_RUN_ID, runFixture } from '../../../../test-support/run-fixture';
import { etag, staffApi, sessionWith } from '../../../../test-support/staff-api';
import { movedLinesOf } from './moved-runs';
import { useMovedRuns, type MovedRunsHandle } from './use-moved-runs';

/**
 * The reads that follow a move to another draft (SLICE-002, Batch 11, finding 07): the run the parcels went to is **read here and now**, and what the read answered is what is said. A read already on its way
 * for that run was begun before the move and says what the run was before it, so it is let go; the answer of an earlier move is nobody's once a later one has begun.
 */
const THIRD_RUN_ID = '00000000-0000-4000-8000-000000000012';
const READ = (id: string) => `GET /delivery-runs/${id}`;
const run = (id: string) =>
  json(200, runFixture({ id, code: `ACC-DR-${id.slice(-2)}` }), etag('v1'));

let api: FakeApi;
let handle: MovedRunsHandle | undefined;
let client: ApiClient | undefined;
afterEach(() => {
  api.restore();
  handle = undefined;
  client = undefined;
});

function Probe() {
  handle = useMovedRuns();
  client = useApiClient();
  return null;
}
const current = (): MovedRunsHandle => {
  if (handle === undefined) throw new Error('The probe was not rendered.');
  return handle;
};
const statusOf = () => {
  const moved = current().moved;
  return moved === undefined ? undefined : movedLinesOf(moved).status;
};

function open(handlers: Record<string, () => Response | Promise<Response>>) {
  api = installFakeApi(staffApi(sessionWith(['dispatch.read']), handlers));
  return renderWithProviders(<Probe />, { signedIn: true });
}

describe('the read of the run the parcels went to', () => {
  // Break caught (finding 07): "read again" said before the read answered, or never said once it has.
  it('says it was read only once it answered', async () => {
    let answerIt: (response: Response) => void = () => undefined;
    const held = new Promise<Response>((resolve) => {
      answerIt = resolve;
    });
    open({ [READ(OTHER_RUN_ID)]: () => held });

    act(() => {
      current().begin({ id: OTHER_RUN_ID, code: 'ACC-DR-9XM4TQ' });
    });
    await waitFor(() => {
      expect(api.requests).toHaveLength(1);
    });
    expect(current().moved?.otherRun).toBe('reading');

    await act(async () => {
      answerIt(run(OTHER_RUN_ID));
      await held;
    });
    await waitFor(() => {
      expect(current().moved?.otherRun).toBe('read');
    });
  });

  // Break caught (finding 07): a read of that run that was already on its way when the move was accepted taken for the read after it, so that "read again" is said of what the run was before the move.
  it('lets go of a read of that run that was already on its way, and reads the run after the move', async () => {
    let calls = 0;
    const earlier = new Promise<Response>(() => undefined);
    const view = open({
      [READ(OTHER_RUN_ID)]: () => {
        calls += 1;
        return calls === 1 ? earlier : run(OTHER_RUN_ID);
      },
    });
    // The read that the dialog made before the move, still on its way (its answer never comes).
    if (client === undefined) throw new Error('The probe was not rendered.');
    void view.queryClient.query(runQueryOptions(client, OTHER_RUN_ID)).catch(() => undefined);
    await waitFor(() => {
      expect(calls).toBe(1);
    });

    act(() => {
      current().begin({ id: OTHER_RUN_ID, code: undefined });
    });

    await waitFor(() => {
      expect(current().moved?.otherRun).toBe('read');
    });
    expect(calls).toBe(2);
  });

  // Break caught (finding 07): a read that failed told as read, or told in the server's words, or a retry that reads more than the run.
  it('tells a failed read in the table’s words, and a retry reads that run and nothing else', async () => {
    let calls = 0;
    open({
      [READ(OTHER_RUN_ID)]: () => {
        calls += 1;
        return calls === 1 ? errorResponse(500, 'INTERNAL_ERROR') : run(OTHER_RUN_ID);
      },
    });

    act(() => {
      current().begin({ id: OTHER_RUN_ID, code: 'ACC-DR-9XM4TQ' });
    });
    await waitFor(() => {
      expect(current().moved?.otherRun).toBe('failed');
    });
    expect(current().moved?.otherProblem).toBe('This delivery run could not be loaded.');
    expect(JSON.stringify(current().moved)).not.toContain('Diagnostic text');

    act(() => {
      current().readOtherAgain();
    });
    expect(current().moved?.otherRun).toBe('reading');
    await waitFor(() => {
      expect(current().moved?.otherRun).toBe('read');
    });
    expect(calls).toBe(2);
    expect(api.requests).toHaveLength(2);
  });
});

describe('a read whose session has been replaced', () => {
  // Break caught: the late answer of a session that has gone told as a failed refresh, with no words, on a page that belongs to someone else now.
  it('is told as nothing: the answer is for a session that has gone', async () => {
    let answerIt: (response: Response) => void = () => undefined;
    const held = new Promise<Response>((resolve) => {
      answerIt = resolve;
    });
    const view = open({ [READ(OTHER_RUN_ID)]: () => held });
    act(() => {
      current().begin({ id: OTHER_RUN_ID, code: undefined });
    });
    await waitFor(() => {
      expect(api.requests).toHaveLength(1);
    });

    // Another person signs in while the read is on its way, and then the answer comes.
    act(() => {
      view.store.end();
      view.store.signedIn(sessionFixture());
    });
    await act(async () => {
      answerIt(run(OTHER_RUN_ID));
      await held;
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(current().moved?.otherRun).toBe('reading');
    expect(current().moved?.otherProblem).toBeUndefined();
  });
});

describe('the answers of an earlier move', () => {
  // Break caught: the answer of a read of an earlier move's run, which comes late, set on the move that is on the page.
  it('are nobody’s once a later move has begun', async () => {
    let answerEarlier: (response: Response) => void = () => undefined;
    const earlier = new Promise<Response>((resolve) => {
      answerEarlier = resolve;
    });
    open({
      [READ(OTHER_RUN_ID)]: () => earlier,
      [READ(THIRD_RUN_ID)]: () => new Promise<Response>(() => undefined),
    });

    let first = 0;
    act(() => {
      first = current().begin({ id: OTHER_RUN_ID, code: undefined });
    });
    await waitFor(() => {
      expect(api.requests).toHaveLength(1);
    });
    act(() => {
      current().begin({ id: THIRD_RUN_ID, code: undefined });
    });

    // The first move's read answers, and its run is read: the second move, which is on the page, has not been told anything.
    await act(async () => {
      answerEarlier(errorResponse(500, 'INTERNAL_ERROR'));
      await earlier;
    });
    // This run's read, told for the first move, is the first move's too.
    act(() => {
      current().thisRunRead(first, 'failed');
    });

    expect(current().moved?.targetId).toBe(THIRD_RUN_ID);
    expect(current().moved?.otherRun).toBe('reading');
    expect(current().moved?.thisRun).toBe('reading');
    expect(statusOf()).toBe('Reading the runs again…');
  });
});
