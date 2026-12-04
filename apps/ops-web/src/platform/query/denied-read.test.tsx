import { ApiError } from '@melarc/api-client/browser';
import {
  QueryClientProvider,
  useInfiniteQuery,
  useQuery,
  type QueryClient,
} from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ReadState } from '../../components/ui/read-state/ReadState';
import { createQueryClient, endSession } from './query-client';

/**
 * Run H, item 1 (the external review of Stage 7): a read that succeeded, was then refused or found missing, and then failed on the network drew the original data again, because the
 * cache kept it and `keepsPage` keeps a page whenever a read "has data and failed in a way a retry could mend". An authoritative refusal or disappearance takes the data out of the cache; only
 * a fresh success for the same read puts anything back.
 */
const refusal = (code: string, status: number) => new ApiError({ kind: 'http', status, code });
const FORBIDDEN = refusal('PERMISSION_DENIED', 403);
const MISSING = refusal('NOT_FOUND', 404);
const TOO_FAST = refusal('RATE_LIMITED', 429);
const OUTAGE = new ApiError({ kind: 'network' });

type Step = { ok: string } | { fail: unknown };

/** A read that answers its steps in order, one for each request. */
function script(steps: readonly Step[]) {
  const state = { asked: 0 };
  const read = (): Promise<string> => {
    const step = steps[Math.min(state.asked, steps.length - 1)];
    state.asked += 1;
    if (step === undefined) return Promise.reject(new Error('no step'));
    return 'ok' in step
      ? Promise.resolve(step.ok)
      : Promise.reject(step.fail instanceof Error ? step.fail : new Error('failed'));
  };
  return { read, state };
}

function Screen({ read }: { readonly read: () => Promise<string> }) {
  const query = useQuery({ queryKey: ['record', 'a'], queryFn: read, retry: false });
  return (
    <section>
      <ReadState<string>
        query={query}
        isEmpty={() => false}
        empty={null}
        permission="pickup.read"
        operation="getThing"
      >
        {(data) => (
          <div>
            <h2>Heading of {data}</h2>
            <p>Counter 7 of 7</p>
          </div>
        )}
      </ReadState>
      <button
        type="button"
        onClick={() => {
          void query.refetch();
        }}
      >
        Read again
      </button>
    </section>
  );
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function mount(client: QueryClient, read: () => Promise<string>) {
  render(
    <QueryClientProvider client={client}>
      <Screen read={read} />
    </QueryClientProvider>,
  );
  return {
    again: async () => {
      await act(async () => {
        screen.getByRole('button', { name: 'Read again' }).click();
        await settle();
      });
    },
  };
}

const heading = () => screen.queryByRole('heading', { name: /Heading of/ });
const counter = () => screen.queryByText('Counter 7 of 7');

describe('a read that was refused or found missing keeps nothing of what it drew', () => {
  it.each([
    ['refused', FORBIDDEN],
    ['missing', MISSING],
  ])(
    'success, then %s, then an outage: the heading and the counter stay gone',
    async (_name, denial) => {
      const { read } = script([{ ok: 'A' }, { fail: denial }, { fail: OUTAGE }]);
      const { again } = mount(createQueryClient(), read);
      await waitFor(() => {
        expect(heading()).not.toBeNull();
      });
      await again();
      await waitFor(() => {
        expect(heading()).toBeNull();
      });
      await again();
      expect(heading()).toBeNull();
      expect(counter()).toBeNull();
      // It is told as a failure that a retry could mend (an outage), with nothing of the earlier page. The failure is drawn after the refetch settles, which
      // one tick does not always cover on a loaded runner (a hosted run of PR #73 failed here): the button is waited for, not assumed.
      expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
      expect(heading()).toBeNull();
      expect(counter()).toBeNull();
    },
  );

  it('success, then missing, then a 429: nothing of the earlier page comes back', async () => {
    const { read } = script([{ ok: 'A' }, { fail: MISSING }, { fail: TOO_FAST }]);
    const { again } = mount(createQueryClient(), read);
    await waitFor(() => {
      expect(heading()).not.toBeNull();
    });
    await again();
    await again();
    expect(heading()).toBeNull();
    expect(counter()).toBeNull();
  });

  it('is restored by a fresh success, and an ordinary outage afterwards keeps that page with its line', async () => {
    const { read } = script([{ ok: 'A' }, { fail: FORBIDDEN }, { ok: 'B' }, { fail: OUTAGE }]);
    const { again } = mount(createQueryClient(), read);
    await waitFor(() => {
      expect(heading()).not.toBeNull();
    });
    await again();
    await again();
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Heading of B' })).toBeTruthy();
    });
    await again();
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Heading of B' })).toBeTruthy();
  });

  it('an ordinary outage after a success keeps the page (the stale message is honest)', async () => {
    const { read } = script([{ ok: 'A' }, { fail: OUTAGE }]);
    const { again } = mount(createQueryClient(), read);
    await waitFor(() => {
      expect(heading()).not.toBeNull();
    });
    await again();
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Heading of A' })).toBeTruthy();
  });

  it('a superseded read that answers late cannot revive a refused record', async () => {
    // The first refetch is held; a second refetch supersedes it and is refused; the held one then answers with the old data.
    const held: { release?: (value: string) => void } = {};
    let asked = 0;
    const read = (): Promise<string> => {
      asked += 1;
      if (asked === 1) return Promise.resolve('A');
      if (asked === 2) {
        return new Promise<string>((resolve) => {
          held.release = resolve;
        });
      }
      return Promise.reject(FORBIDDEN);
    };
    const { again } = mount(createQueryClient(), read);
    await waitFor(() => {
      expect(heading()).not.toBeNull();
    });
    await again();
    await again();
    await waitFor(() => {
      expect(heading()).toBeNull();
    });
    await act(async () => {
      held.release?.('A, answered late');
      await settle();
    });
    expect(heading()).toBeNull();
    expect(counter()).toBeNull();
  });

  it('a session switch empties the cache: the next person never draws the earlier record', async () => {
    const client = createQueryClient();
    const { read } = script([{ ok: 'A' }, { fail: OUTAGE }]);
    const { again } = mount(client, read);
    await waitFor(() => {
      expect(heading()).not.toBeNull();
    });
    act(() => {
      endSession(client);
    });
    expect(client.getQueryData(['record', 'a'])).toBeUndefined();
    await again();
    expect(heading()).toBeNull();
    expect(counter()).toBeNull();
  });
});

describe('an infinite read that was refused', () => {
  it('drops every page it held, and a failed further page alone leaves the earlier pages', async () => {
    interface Page {
      readonly items: string[];
      readonly next: string | undefined;
    }
    const pages: Record<string, Page | Error> = { first: { items: ['one'], next: 'second' } };
    const client = createQueryClient();
    function Pages() {
      const query = useInfiniteQuery({
        queryKey: ['pages'],
        retry: false,
        initialPageParam: 'first',
        queryFn: ({ pageParam }) => {
          const step = pages[pageParam];
          if (step === undefined) return Promise.reject(new Error('no such page'));
          return step instanceof Error ? Promise.reject(step) : Promise.resolve(step);
        },
        getNextPageParam: (last) => last.next,
      });
      return (
        <div>
          <p>
            {query.data === undefined ? 'no pages' : `pages: ${String(query.data.pages.length)}`}
          </p>
          <button
            type="button"
            onClick={() => {
              void query.fetchNextPage();
            }}
          >
            More
          </button>
          <button
            type="button"
            onClick={() => {
              void query.refetch();
            }}
          >
            Again
          </button>
        </div>
      );
    }
    render(
      <QueryClientProvider client={client}>
        <Pages />
      </QueryClientProvider>,
    );
    await screen.findByText('pages: 1');
    // A failed request for an additional page, on an outage, leaves the earlier page.
    pages.second = OUTAGE;
    await act(async () => {
      screen.getByRole('button', { name: 'More' }).click();
      await settle();
    });
    expect(screen.getByText('pages: 1')).toBeTruthy();
    // A refusal of the read drops everything, and an outage after it brings nothing back.
    pages.first = FORBIDDEN;
    await act(async () => {
      screen.getByRole('button', { name: 'Again' }).click();
      await settle();
    });
    await waitFor(() => {
      expect(screen.getByText('no pages')).toBeTruthy();
    });
    pages.first = OUTAGE;
    await act(async () => {
      screen.getByRole('button', { name: 'Again' }).click();
      await settle();
    });
    expect(screen.getByText('no pages')).toBeTruthy();
  });
});
