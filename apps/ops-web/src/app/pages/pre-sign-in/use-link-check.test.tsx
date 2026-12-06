import { ApiError } from '@melarc/api-client/browser';
import { act, renderHook, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { OperationFailure } from '../../../platform/api/api-response';
import { useLinkCheck, type LinkCheck } from './use-link-check';

/**
 * The question a link page asks when it opens (the Product Owner's order of 6 December 2026): can this link be used now? The hook sends it
 * for the token the page holds, says what the API answered, and keeps nothing of the token once the question is called off.
 */
const TOKEN = 'kJ3x9Qm2-Zt7_VbN4wYc8LdR1pHs5GfXaUe6OiTjA0E';
const OTHER = 'Zz9yY8xX7wW6vV5uU4tT3sS2rR1qQ0pPoOnNmMlLkKj';
const OPERATION = 'checkStaffCredentialSetupLink';
const REFUSAL = 'SETUP_GRANT_INVALID';

const failure = (status: number, code: string): OperationFailure =>
  new OperationFailure(new ApiError({ kind: 'http', status, code }), []);

function deferred() {
  let settle: { resolve: () => void; reject: (error: unknown) => void } | undefined;
  const promise = new Promise<void>((resolve, reject) => {
    settle = { resolve, reject };
  });
  return {
    promise,
    resolve: () => {
      settle?.resolve();
    },
    reject: (error: unknown) => {
      settle?.reject(error);
    },
  };
}

type Ask = (token: string, signal: AbortSignal) => Promise<void>;

/** The hook for a page that holds `TOKEN`, or the token the options name (`undefined` among them: a page that holds none). */
function setup(
  ask: Ask,
  options: { token?: string | undefined; strict?: boolean; onUnusable?: () => void } = {},
) {
  const held = 'token' in options ? options.token : TOKEN;
  return renderHook(
    (props: { held: string | undefined }) =>
      useLinkCheck({
        token: props.held,
        ask,
        operation: OPERATION,
        refusal: REFUSAL,
        ...(options.onUnusable === undefined ? {} : { onUnusable: options.onUnusable }),
      }),
    {
      initialProps: { held },
      ...(options.strict === true ? { wrapper: StrictMode } : {}),
    },
  );
}

describe('useLinkCheck', () => {
  // Break caught: a question asked when the page holds no link (a page opened with no token would send a request that cannot mean anything).
  it('has nothing to check, and asks nothing, while the page holds no token', () => {
    const ask = vi.fn<Ask>(() => Promise.resolve());

    const { result } = setup(ask, { token: undefined });

    expect(result.current).toBeUndefined();
    expect(ask).not.toHaveBeenCalled();
  });

  // Break caught: a form drawn for a link nobody has asked about: until the API answers, the link is being checked.
  it('is checking from the moment the token is held until the API answers, and then usable', async () => {
    const call = deferred();
    const ask = vi.fn<Ask>(() => call.promise);

    const { result } = setup(ask);

    expect(result.current).toEqual({ phase: 'checking' });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0]?.[0]).toBe(TOKEN);
    await act(async () => {
      call.resolve();
      await call.promise;
    });
    expect(result.current).toEqual({ phase: 'usable' });
  });

  // Break caught: the operation's one refusal read as a failure to check (the person would be offered a retry for a link that will never work).
  it('is unusable when the API gives the one refusal of a link that cannot be used', async () => {
    const ask = vi.fn<Ask>(() => Promise.reject(failure(422, REFUSAL)));

    const { result } = setup(ask);

    await waitFor(() => {
      expect(result.current).toEqual({ phase: 'unusable' });
    });
  });

  // Break caught: a page never told that its link is dead (it would keep the link in memory and could not move focus to the error), or told
  // for a link that merely could not be checked, or told after the question was called off.
  it('tells the page once, and only, when the API says the link cannot be used', async () => {
    const onUnusable = vi.fn();
    const refused = vi.fn<Ask>(() => Promise.reject(failure(422, REFUSAL)));
    const lost = vi.fn<Ask>(() => Promise.reject(new TypeError('Failed to fetch')));
    const late = deferred();
    const calledOff = vi.fn<Ask>(() => late.promise);

    setup(refused, { onUnusable });
    await waitFor(() => {
      expect(onUnusable).toHaveBeenCalledTimes(1);
    });
    onUnusable.mockClear();

    const unconfirmed = setup(lost, { onUnusable });
    await waitFor(() => {
      expect(unconfirmed.result.current?.phase).toBe('unconfirmed');
    });
    expect(onUnusable).not.toHaveBeenCalled();

    const gone = setup(calledOff, { onUnusable });
    gone.rerender({ held: undefined });
    await act(async () => {
      late.reject(failure(422, REFUSAL));
      await late.promise.catch(() => undefined);
    });
    expect(onUnusable).not.toHaveBeenCalled();
  });

  // Break caught: a link that could not be checked taken for one that cannot be used (the person is sent away from a good link because the
  // network blinked), or taken for a usable one (the form is drawn for a link nobody judged).
  it('is unconfirmed, with its words and a way to ask again, when no answer came', async () => {
    const ask = vi
      .fn<Ask>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(undefined);

    const { result } = setup(ask);

    await waitFor(() => {
      expect(result.current?.phase).toBe('unconfirmed');
    });
    const state = result.current as Extract<LinkCheck, { phase: 'unconfirmed' }>;
    expect(state.notice.message).toBe('We could not check your link. Try again.');
    act(() => {
      state.retry();
    });
    expect(result.current).toEqual({ phase: 'checking' });
    await waitFor(() => {
      expect(result.current).toEqual({ phase: 'usable' });
    });
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('words a refusal for too many attempts as the wait, and keeps the link', async () => {
    const ask = vi.fn<Ask>(() => Promise.reject(failure(429, 'RATE_LIMITED')));

    const { result } = setup(ask);

    await waitFor(() => {
      expect(result.current).toMatchObject({
        phase: 'unconfirmed',
        notice: { message: 'Too many attempts. Wait a minute, then try again.' },
      });
    });
  });

  // Break caught: an empty alert (the words of a kind that shows nothing) drawn for a failure that has none.
  it('always has words for a failure it could not check, whatever kind it was', async () => {
    const ask = vi.fn<Ask>(() => Promise.reject(failure(403, 'CSRF_VALIDATION_FAILED')));

    const { result } = setup(ask);

    await waitFor(() => {
      expect(result.current?.phase).toBe('unconfirmed');
    });
    const state = result.current as Extract<LinkCheck, { phase: 'unconfirmed' }>;
    expect(state.notice.message).toBe(
      'The request could not be verified. Reload the page and try again.',
    );
  });

  // Break caught: a question left open when the page lets go of the link (or goes away), whose late answer then changes a page that has moved on.
  it('calls the question off when the token goes away, and ignores a late answer', async () => {
    const call = deferred();
    let signal: AbortSignal | undefined;
    const ask = vi.fn<Ask>((_token, given) => {
      signal = given;
      return call.promise;
    });
    const { result, rerender } = setup(ask);

    rerender({ held: undefined });

    expect(signal?.aborted).toBe(true);
    expect(result.current).toBeUndefined();
    await act(async () => {
      call.resolve();
      await call.promise;
    });
    expect(result.current).toBeUndefined();
  });

  // Break caught: the verdict of one link shown for another that took its place on the same page.
  it('asks again for another token, and is checking until that one is answered', async () => {
    const second = deferred();
    const ask = vi
      .fn<Ask>()
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(() => second.promise);
    const { result, rerender } = setup(ask);
    await waitFor(() => {
      expect(result.current).toEqual({ phase: 'usable' });
    });

    rerender({ held: OTHER });

    expect(result.current).toEqual({ phase: 'checking' });
    expect(ask.mock.calls.map((call) => call[0])).toEqual([TOKEN, OTHER]);
    await act(async () => {
      second.reject(failure(422, REFUSAL));
      await second.promise.catch(() => undefined);
    });
    expect(result.current).toEqual({ phase: 'unusable' });
  });

  // Break caught: the late answer of a link that was replaced overwriting the verdict of the link now held, which would leave the page asking for
  // ever (the first question was called off, and its answer must change nothing).
  it('ignores the late answer of a link that was replaced, and keeps the verdict of the one now held', async () => {
    const first = deferred();
    const second = deferred();
    const ask = vi
      .fn<Ask>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const { result, rerender } = setup(ask);
    rerender({ held: OTHER });
    await act(async () => {
      second.resolve();
      await second.promise;
    });
    expect(result.current).toEqual({ phase: 'usable' });

    await act(async () => {
      first.resolve();
      await first.promise;
    });

    expect(result.current).toEqual({ phase: 'usable' });
  });

  // Break caught: development's strict mode (an effect run, undone and run again) leaving two questions in flight and taking the answer of the
  // one that was called off.
  it('under strict mode calls the first question off and is answered by the last', async () => {
    const ask = vi.fn<Ask>(() => Promise.resolve());

    const { result } = setup(ask, { strict: true });

    await waitFor(() => {
      expect(result.current).toEqual({ phase: 'usable' });
    });
    const signals = ask.mock.calls.map((call) => call[1]);
    expect(signals.length).toBeGreaterThanOrEqual(1);
    expect(signals.length).toBeLessThanOrEqual(2);
    expect(signals.at(-1)?.aborted).toBe(false);
    for (const earlier of signals.slice(0, -1)) expect(earlier.aborted).toBe(true);
  });

  // Break caught (GBT-W16): the link carried in what the hook gives back, which a page might put in an attribute, a title or a log.
  it('never gives the token back in a state or a notice', async () => {
    const ask = vi.fn<Ask>(() => Promise.reject(new TypeError('Failed to fetch')));

    const { result } = setup(ask);

    await waitFor(() => {
      expect(result.current?.phase).toBe('unconfirmed');
    });
    expect(JSON.stringify(result.current)).not.toContain(TOKEN);
  });
});
