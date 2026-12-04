import { act, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  errorResponse,
  installFakeApi,
  json,
  requestsTo,
  type FakeApi,
} from '../../test-support/fake-api';
import { renderWithProviders } from '../../test-support/render-providers';
import { holdOf } from '../query/read-hold';
import { usePhotoLink, type PhotoLinkView } from './use-photo-link';

/**
 * The link to the picture of one stored photo, which the tile of a grid and the viewer both draw from: **asked for only when it is wanted** (a tile near the screen), once for a photo that two things
 * draw at the same time, **renewed once** when the picture would not load (a link lives five minutes: a tablet that was put down with the page open), **replaced before it is used** when it arrives with
 * seconds left, **told as blocked** when the browser's own policy stopped the picture (a new link can never get past a policy), and **told as the read's own failure** when the platform would not give a
 * link. No address is drawn by the hook and none outlives the photo.
 */
const PHOTO = '5f6a7b8c-9d0e-4f1a-8b2c-3d4e5f6a7b8c';
const PATH = `/evidence/${PHOTO}/retrieval-authorization`;
const ROUTE = `POST ${PATH}`;
const ONE = 'https://store.example/photos/one.jpg?sig=one';
const TWO = 'https://store.example/photos/one.jpg?sig=two';

let api: FakeApi;
afterEach(() => {
  api.restore();
  vi.useRealTimers();
});

const link = (url: string, secondsLeft = 300): Response =>
  json(200, {
    method: 'GET',
    url,
    expires_at: new Date(Date.now() + secondsLeft * 1000).toISOString(),
  });
/** Answers the links in the order they are given, and the last for ever after. */
const links = (...answers: (() => Response)[]) => {
  let asked = 0;
  return () => {
    const answer = answers[Math.min(asked, answers.length - 1)];
    asked += 1;
    if (answer === undefined) throw new Error('no answer arranged');
    return answer();
  };
};
const asked = () => requestsTo(api, PATH).length;

interface Held {
  current: PhotoLinkView | undefined;
  readonly seen: PhotoLinkView['link'][];
}
const held = (): Held => ({ current: undefined, seen: [] });
function Probe({
  into,
  id = PHOTO,
  enabled = true,
  automatic = false,
}: {
  readonly into: Held;
  readonly id?: string;
  readonly enabled?: boolean;
  readonly automatic?: boolean;
}) {
  const view = usePhotoLink(id, enabled, automatic);
  into.current = view;
  into.seen.push(view.link);
  return null;
}
const violation = (directive: string, blocked: string): Event =>
  Object.assign(new Event('securitypolicyviolation'), {
    effectiveDirective: directive,
    blockedURI: blocked,
  });

describe('usePhotoLink while the page is held', () => {
  // Break caught: a tile that asks for its link while the API has asked the page to wait (a request refused for being too fast), so that a grid scrolled past a hundred and twenty tiles in a minute spends
  // the session's limit again at once and shows "failed" on every tile after the first refusal.
  it('does not ask for the link of a tile that came near the screen until the hold is over, and then asks once', async () => {
    api = installFakeApi({ [ROUTE]: () => link(ONE) });
    const into = held();
    const view = renderWithProviders(<Probe into={into} enabled={false} automatic />, {
      signedIn: true,
    });
    holdOf(view.queryClient).hold(1);

    view.rerenderUi(<Probe into={into} enabled automatic />);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(asked()).toBe(0);
    expect(into.current?.link).toEqual({ status: 'loading' });

    await waitFor(
      () => {
        expect(into.current?.link).toEqual({ status: 'ready', url: ONE });
      },
      { timeout: 4000 },
    );
    expect(asked()).toBe(1);
  });

  // Break caught: the photo a person opened held with the page's automatic reads, so that a click on a photo does nothing for a minute (a read the person asks for is never held).
  it('asks at once for the link of a photo the person opened, whatever the hold says', async () => {
    api = installFakeApi({ [ROUTE]: () => link(ONE) });
    const into = held();
    const view = renderWithProviders(<Probe into={into} enabled={false} />, { signedIn: true });
    holdOf(view.queryClient).hold(30);

    view.rerenderUi(<Probe into={into} enabled />);

    await waitFor(() => {
      expect(into.current?.link).toEqual({ status: 'ready', url: ONE });
    });
    expect(asked()).toBe(1);
  });

  // Break caught (Run G2, Part 2 item 4: the close page draws a hundred tiles at once and the queue sends four at a time): the tiles that were already waiting for their place in the queue when a
  // refusal began the hold, sent one after another into the limit the API has just told, so that every tile of a long page after the first refusal says "unavailable" and the wait is never kept.
  it('holds the tiles that were waiting for a place in the queue when a refusal began the hold, and asks for them once it is over', async () => {
    const ids = Array.from(
      { length: 10 },
      (_, n) => `5f6a7b8c-9d0e-4f1a-8b2c-${String(n).padStart(12, '0')}`,
    );
    const pathOf = (id: string): string => `/evidence/${id}/retrieval-authorization`;
    const askedFor = (from: number, to: number): number =>
      ids.slice(from, to).reduce((sum, id) => sum + requestsTo(api, pathOf(id)).length, 0);
    // The first four are in the queue's four places, and stay there until the test answers them; the six after them wait for a place.
    const answers = new Map<string, (answer: Response) => void>();
    const answeredLater = (id: string) => (): Promise<Response> =>
      new Promise((resolve) => {
        answers.set(id, resolve);
      });
    api = installFakeApi(
      Object.fromEntries(
        ids.map((id, n) => [`POST ${pathOf(id)}`, n < 4 ? answeredLater(id) : () => link(ONE)]),
      ),
    );
    const tiles = ids.map(() => held());
    const page = (): ReactElement => (
      <>
        {ids.map((id, n) => {
          const into = tiles[n];
          return into === undefined ? null : (
            <Probe key={id} into={into} id={id} enabled automatic />
          );
        })}
      </>
    );
    try {
      const view = renderWithProviders(page(), { signedIn: true });
      await waitFor(() => {
        expect(askedFor(0, 4)).toBe(4);
      });
      expect(askedFor(4, 10)).toBe(0);

      // The first of the four is refused for being too fast, the other three are given their links: the four places are free, and the six that waited are next in the queue.
      answers.get(ids[0] ?? '')?.(
        json(
          429,
          { code: 'RATE_LIMITED', message: 'Too fast.', request_id: 'req-test-429' },
          { 'Retry-After': '1' },
        ),
      );
      for (const id of ids.slice(1, 4)) answers.get(id)?.(link(ONE));
      await waitFor(() => {
        expect(holdOf(view.queryClient).held).toBe(true);
      });
      await new Promise((resolve) => setTimeout(resolve, 300));

      // The wait is kept: not one of the six was sent while the hold was on, and none has failed.
      expect(askedFor(4, 10)).toBe(0);
      expect(tiles[5]?.current?.link).toEqual({ status: 'loading' });

      // The hold is over: each of the six is asked for, once.
      await waitFor(
        () => {
          for (const into of tiles.slice(4)) {
            expect(into.current?.link).toEqual({ status: 'ready', url: ONE });
          }
        },
        { timeout: 4000 },
      );
      expect(askedFor(4, 10)).toBe(6);
      // The tile that was refused is told so, and is not asked again by itself.
      expect(tiles[0]?.current?.link.status).toBe('failed');
      expect(askedFor(0, 1)).toBe(1);
    } finally {
      // Whatever happened, no place of the queue is left held for the tests that follow.
      for (const answer of answers.values()) answer(link(ONE));
    }
  });

  it('leaves the wait of a tile that scrolled away: nothing is asked for it when the hold ends', async () => {
    api = installFakeApi({ [ROUTE]: () => link(ONE) });
    const into = held();
    const view = renderWithProviders(<Probe into={into} enabled={false} automatic />, {
      signedIn: true,
    });
    holdOf(view.queryClient).hold(1);
    view.rerenderUi(<Probe into={into} enabled automatic />);
    await new Promise((resolve) => setTimeout(resolve, 100));

    view.unmount();
    await new Promise((resolve) => setTimeout(resolve, 1300));

    expect(asked()).toBe(0);
  });
});

describe('usePhotoLink', () => {
  // Break caught: sixty tiles that ask the platform for sixty links the moment a page opens, whether or not anyone will ever scroll to them.
  it('asks for nothing until it is asked to, and then once', async () => {
    api = installFakeApi({ [ROUTE]: () => link(ONE) });
    const into = held();
    const view = renderWithProviders(<Probe into={into} enabled={false} />, { signedIn: true });

    expect(into.current?.link).toEqual({ status: 'idle' });
    expect(asked()).toBe(0);

    view.rerenderUi(<Probe into={into} enabled />);
    await waitFor(() => {
      expect(into.current?.link).toEqual({ status: 'ready', url: ONE });
    });
    expect(asked()).toBe(1);
  });

  // Break caught: a link asked for by the tile and asked for again by the viewer that opens on the same photo, so that one photo costs two requests of the session.
  it('asks once for a photo that two things draw at the same time', async () => {
    api = installFakeApi({ [ROUTE]: () => link(ONE) });
    const tile = held();
    const viewer = held();
    renderWithProviders(
      <>
        <Probe into={tile} />
        <Probe into={viewer} />
      </>,
      { signedIn: true },
    );

    await waitFor(() => {
      expect(tile.current?.link).toEqual({ status: 'ready', url: ONE });
      expect(viewer.current?.link).toEqual({ status: 'ready', url: ONE });
    });
    expect(asked()).toBe(1);
  });

  // Break caught: a picture that fails once and is shown broken for ever (the link ran out while the tablet was put down), or one that asks for new links without end.
  it('asks for a new link once when the picture will not load, and is ready with it', async () => {
    api = installFakeApi({
      [ROUTE]: links(
        () => link(ONE),
        () => link(TWO),
      ),
    });
    const into = held();
    renderWithProviders(<Probe into={into} />, { signedIn: true });
    await waitFor(() => {
      expect(into.current?.link).toEqual({ status: 'ready', url: ONE });
    });

    act(() => {
      into.current?.onImageError();
    });

    await waitFor(() => {
      expect(into.current?.link).toEqual({ status: 'ready', url: TWO });
    });
    expect(asked()).toBe(2);
  });

  // Break caught: the link that has just failed drawn again while its replacement is on its way (the picture fails again at once, and the one renewal is spent on nothing).
  it('draws nothing while the new link is on its way, and not the one that failed', async () => {
    let answer: (response: Response) => void = () => undefined;
    let calls = 0;
    api = installFakeApi({
      [ROUTE]: () => {
        calls += 1;
        return calls === 1
          ? link(ONE)
          : new Promise<Response>((resolve) => {
              answer = resolve;
            });
      },
    });
    const into = held();
    renderWithProviders(<Probe into={into} />, { signedIn: true });
    await waitFor(() => {
      expect(into.current?.link).toEqual({ status: 'ready', url: ONE });
    });

    act(() => {
      into.current?.onImageError();
    });
    await waitFor(() => {
      expect(into.current?.link).toEqual({ status: 'loading' });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(into.current?.link).toEqual({ status: 'loading' });

    act(() => {
      answer(link(TWO));
    });
    await waitFor(() => {
      expect(into.current?.link).toEqual({ status: 'ready', url: TWO });
    });
  });

  it('is told unreachable when the picture fails again with a new link, and asks for no third', async () => {
    api = installFakeApi({
      [ROUTE]: links(
        () => link(ONE),
        () => link(TWO),
      ),
    });
    const into = held();
    renderWithProviders(<Probe into={into} />, { signedIn: true });
    await waitFor(() => {
      expect(into.current?.link).toEqual({ status: 'ready', url: ONE });
    });
    act(() => {
      into.current?.onImageError();
    });
    await waitFor(() => {
      expect(into.current?.link).toEqual({ status: 'ready', url: TWO });
    });

    act(() => {
      into.current?.onImageError();
    });
    // And again: the one renewal is spent, whatever the picture does.
    act(() => {
      into.current?.onImageError();
    });

    await waitFor(() => {
      expect(into.current?.link).toEqual({ status: 'unreachable' });
    });
    expect(asked()).toBe(2);
  });

  // Break caught: a link that comes with seconds to live drawn at once, so that the picture is asked for after the store has stopped taking the link.
  it('replaces a link that arrives with seconds left before the picture is ever asked for', async () => {
    api = installFakeApi({
      [ROUTE]: links(
        () => link(ONE, 5),
        () => link(TWO),
      ),
    });
    const into = held();
    renderWithProviders(<Probe into={into} />, { signedIn: true });

    await waitFor(() => {
      expect(into.current?.link).toEqual({ status: 'ready', url: TWO });
    });

    expect(asked()).toBe(2);
    // The first link was never offered to a picture.
    expect(into.seen.some((seen) => seen.status === 'ready' && seen.url === ONE)).toBe(false);
  });

  // Break caught: a link judged by the clock at every render, so that an officer who is looking at a photo that loaded long ago sees it replaced by a spinner.
  it('judges a link once, when it arrives, and never again by the clock', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    api = installFakeApi({ [ROUTE]: () => link(ONE, 60) });
    const into = held();
    const view = renderWithProviders(<Probe into={into} />, { signedIn: true });
    await waitFor(() => {
      expect(into.current?.link).toEqual({ status: 'ready', url: ONE });
    });

    vi.setSystemTime(Date.now() + 4 * 60_000);
    view.rerenderUi(<Probe into={into} />);

    expect(into.current?.link).toEqual({ status: 'ready', url: ONE });
    expect(asked()).toBe(1);
  });

  // Break caught: a picture the browser's policy stopped, told as a link that ran out (a new link cannot get past a policy: the officer is sent to a button that can never help).
  it('tells a picture the browser blocked as blocked, and asks for no new link', async () => {
    api = installFakeApi({ [ROUTE]: () => link(ONE) });
    const into = held();
    renderWithProviders(<Probe into={into} />, { signedIn: true });
    await waitFor(() => {
      expect(into.current?.link).toEqual({ status: 'ready', url: ONE });
    });

    act(() => {
      window.dispatchEvent(violation('img-src', 'https://store.example'));
      into.current?.onImageError();
    });

    await waitFor(() => {
      expect(into.current?.link).toEqual({ status: 'blocked' });
    });
    expect(asked()).toBe(1);
  });

  // Break caught: any violation of the page taken for this picture's.
  it.each([
    ['another directive', violation('connect-src', 'https://store.example')],
    ['another address', violation('img-src', 'https://elsewhere.example')],
  ])('does not take a violation of %s for this picture’s own', async (_name, event) => {
    api = installFakeApi({
      [ROUTE]: links(
        () => link(ONE),
        () => link(TWO),
      ),
    });
    const into = held();
    renderWithProviders(<Probe into={into} />, { signedIn: true });
    await waitFor(() => {
      expect(into.current?.link).toEqual({ status: 'ready', url: ONE });
    });

    act(() => {
      window.dispatchEvent(event);
      into.current?.onImageError();
    });

    await waitFor(() => {
      expect(into.current?.link).toEqual({ status: 'ready', url: TWO });
    });
  });

  // Break caught: a link that the platform would not give told as a picture that would not load, or tried again in a loop.
  it('tells the platform’s own refusal as the read’s failure, and does not ask again by itself', async () => {
    api = installFakeApi({ [ROUTE]: () => errorResponse(403, 'PERMISSION_DENIED') });
    const into = held();
    renderWithProviders(<Probe into={into} />, { signedIn: true });

    await waitFor(() => {
      expect(into.current?.link.status).toBe('failed');
    });
    expect(into.current?.link).toMatchObject({ status: 'failed' });
    expect(asked()).toBe(1);
  });

  it('tells a new link that could not be had as the read’s failure, with no picture', async () => {
    api = installFakeApi({
      [ROUTE]: links(
        () => link(ONE),
        () => errorResponse(503, 'SERVICE_UNAVAILABLE'),
      ),
    });
    const into = held();
    renderWithProviders(<Probe into={into} />, { signedIn: true });
    await waitFor(() => {
      expect(into.current?.link).toEqual({ status: 'ready', url: ONE });
    });

    act(() => {
      into.current?.onImageError();
    });

    await waitFor(() => {
      expect(into.current?.link.status).toBe('failed');
    });
    expect(asked()).toBe(2);
  });

  // Break caught: a viewer that told a read's failure with a "Try again" that goes nowhere (the person's own act of asking again is not the hook's renewal, which is spent), or one that asked again by itself.
  it('asks again, once for each time the person says so, after the platform could not give a link', async () => {
    api = installFakeApi({
      [ROUTE]: links(
        () => errorResponse(503, 'SERVICE_UNAVAILABLE'),
        () => errorResponse(503, 'SERVICE_UNAVAILABLE'),
        () => link(ONE),
      ),
    });
    const into = held();
    renderWithProviders(<Probe into={into} />, { signedIn: true });
    await waitFor(() => {
      expect(into.current?.link.status).toBe('failed');
    });
    expect(asked()).toBe(1);

    act(() => {
      void into.current?.retry();
    });
    await waitFor(() => {
      expect(asked()).toBe(2);
    });
    await waitFor(() => {
      expect(into.current?.link.status).toBe('failed');
    });

    act(() => {
      void into.current?.retry();
    });
    await waitFor(() => {
      expect(into.current?.link).toEqual({ status: 'ready', url: ONE });
    });
    expect(asked()).toBe(3);
  });

  // Break caught: a link kept after its photo is gone (a bearer capability that outlives the screen that asked for it): the next drawing of the photo, in the same session, asks again.
  it('keeps no link once nothing draws the photo, and asks again when it is drawn again', async () => {
    api = installFakeApi({ [ROUTE]: () => link(ONE) });
    const into = held();
    const view = renderWithProviders(<Probe into={into} />, { signedIn: true });
    await waitFor(() => {
      expect(into.current?.link).toEqual({ status: 'ready', url: ONE });
    });
    view.rerenderUi(<></>);
    // The query is dropped as soon as nothing observes it (the next turn of the event loop), and not before.
    await act(async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    const again = held();
    view.rerenderUi(<Probe into={again} />);
    await waitFor(() => {
      expect(again.current?.link).toEqual({ status: 'ready', url: ONE });
    });
    expect(asked()).toBe(2);
  });

  // Break caught: the viewer that opens on a photo whose tile already holds a link, asking for a second one (two requests of the session for one photo).
  it('draws a photo from the link another already holds while it is fresh', async () => {
    api = installFakeApi({ [ROUTE]: () => link(ONE) });
    const tile = held();
    const view = renderWithProviders(<Probe into={tile} />, { signedIn: true });
    await waitFor(() => {
      expect(tile.current?.link).toEqual({ status: 'ready', url: ONE });
    });

    const viewer = held();
    view.rerenderUi(
      <>
        <Probe into={tile} />
        <Probe into={viewer} />
      </>,
    );

    await waitFor(() => {
      expect(viewer.current?.link).toEqual({ status: 'ready', url: ONE });
    });
    expect(asked()).toBe(1);
  });

  // Break caught: sixty tiles that ask at once (the limit of the session spent by a page that was only opened).
  it('asks for no more than four links at a time, and the rest as those are answered', async () => {
    const ids = Array.from(
      { length: 8 },
      (_, index) => `5f6a7b8c-9d0e-4f1a-8b2c-3d4e5f6a7b0${String(index)}`,
    );
    const open: (() => void)[] = [];
    let inFlight = 0;
    let peak = 0;
    api = installFakeApi(
      Object.fromEntries(
        ids.map((id) => [
          `POST /evidence/${id}/retrieval-authorization`,
          () =>
            new Promise<Response>((resolve) => {
              inFlight += 1;
              peak = Math.max(peak, inFlight);
              open.push(() => {
                inFlight -= 1;
                resolve(link(ONE));
              });
            }),
        ]),
      ),
    );
    const views = ids.map(() => held());
    renderWithProviders(
      <>
        {ids.map((id, index) => (
          <Probe key={id} id={id} into={views[index] ?? held()} />
        ))}
      </>,
      { signedIn: true },
    );

    await waitFor(() => {
      expect(inFlight).toBe(4);
    });
    // Each answer lets the next be asked, never more than four at once.
    while (open.length > 0) {
      const next = open.shift();
      act(() => {
        next?.();
      });
      await act(async () => {
        await Promise.resolve();
      });
    }
    await waitFor(() => {
      expect(views.every((one) => one.current?.link.status === 'ready')).toBe(true);
    });
    expect(peak).toBe(4);
  });
});

/**
 * Run H, item 5 (the external review of Stage 7): the photo a person opens is the photo whose tile may already have asked for its link. The tile's request is **automatic** work (held while the API asks the page to
 * wait, behind the others in the queue of four); the person's is not. Opening the exact photo **promotes** the tile's request instead of waiting behind it, shares one that is already on its way, and reuses a link
 * that is still valid: one request for one photo, and the tiles of other photos keep their hold. Each state is of the same photo.
 */
describe('opening the photo whose tile has already asked for its link (Run H, item 5)', () => {
  const OTHERS = Array.from(
    { length: 8 },
    (_, n) => `6a7b8c9d-0e1f-4a2b-8c3d-${String(n).padStart(12, '0')}`,
  );
  const pathOf = (id: string): string => `/evidence/${id}/retrieval-authorization`;
  const askedOf = (id: string): number => requestsTo(api, pathOf(id)).length;

  /** The tile of a photo and, when `opened`, the viewer on the same photo, in one tree. */
  function Both({
    tile,
    viewer,
    opened,
    id = PHOTO,
  }: {
    readonly tile: Held;
    readonly viewer: Held;
    readonly opened: boolean;
    readonly id?: string;
  }) {
    return (
      <>
        <Probe into={tile} id={id} enabled automatic />
        {opened ? <Probe into={viewer} id={id} enabled /> : null}
      </>
    );
  }

  // Break caught: the viewer that shared the tile's request and so waited out the hold the tile was waiting in (the person opened the photo and nothing happened for the length of the hold).
  it('does not wait for the hold the tile is waiting in: the one request is sent now, and the tiles of other photos stay held', async () => {
    api = installFakeApi({
      [ROUTE]: () => link(ONE),
      ...Object.fromEntries(
        OTHERS.slice(0, 2).map((id) => [`POST ${pathOf(id)}`, () => link(ONE)]),
      ),
    });
    const tile = held();
    const viewer = held();
    const other = held();
    const view = renderWithProviders(
      <>
        <Both tile={tile} viewer={viewer} opened={false} />
        <Probe into={other} id={OTHERS[0] ?? ''} enabled automatic />
      </>,
      { signedIn: true },
    );
    holdOf(view.queryClient).hold(30);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(asked()).toBe(0);

    view.rerenderUi(
      <>
        <Both tile={tile} viewer={viewer} opened />
        <Probe into={other} id={OTHERS[0] ?? ''} enabled automatic />
      </>,
    );
    await waitFor(() => {
      expect(viewer.current?.link).toEqual({ status: 'ready', url: ONE });
    });
    // One request for the photo, answered to the tile and the viewer both; the other photo's tile is still held.
    expect(asked()).toBe(1);
    expect(tile.current?.link).toEqual({ status: 'ready', url: ONE });
    expect(askedOf(OTHERS[0] ?? '')).toBe(0);
    expect(other.current?.link).toEqual({ status: 'loading' });
  });

  // Break caught: a viewer that waits for the tiles queued before it (four places, a page of tiles): the photo goes first of those that wait.
  it('moves the photo ahead of the tiles that wait for a place in the queue, and asks no second time', async () => {
    const answers = new Map<string, (answer: Response) => void>();
    const answeredLater = (id: string) => (): Promise<Response> =>
      new Promise((resolve) => {
        answers.set(id, resolve);
      });
    api = installFakeApi({
      // The first four hold the four places until the test answers them.
      ...Object.fromEntries(
        OTHERS.slice(0, 4).map((id) => [`POST ${pathOf(id)}`, answeredLater(id)]),
      ),
      ...Object.fromEntries(
        OTHERS.slice(4, 7).map((id) => [`POST ${pathOf(id)}`, () => link(ONE)]),
      ),
      [ROUTE]: () => link(TWO),
    });
    const tiles = OTHERS.slice(0, 7).map(() => held());
    const photoTile = held();
    const viewer = held();
    const page = (opened: boolean): ReactElement => (
      <>
        {OTHERS.slice(0, 7).map((id, n) => {
          const into = tiles[n];
          return into === undefined ? null : (
            <Probe key={id} into={into} id={id} enabled automatic />
          );
        })}
        <Both tile={photoTile} viewer={viewer} opened={opened} />
      </>
    );
    try {
      const view = renderWithProviders(page(false), { signedIn: true });
      await waitFor(() => {
        expect(OTHERS.slice(0, 4).every((id) => askedOf(id) === 1)).toBe(true);
      });
      // The three after the four wait, and the photo's own tile waits behind them.
      expect(OTHERS.slice(4, 7).every((id) => askedOf(id) === 0)).toBe(true);
      expect(asked()).toBe(0);

      view.rerenderUi(page(true));
      // A place is freed: the photo the person opened is the next to be asked for, not the three that were asked for before it.
      answers.get(OTHERS[0] ?? '')?.(link(ONE));
      await waitFor(() => {
        expect(asked()).toBe(1);
      });
      await waitFor(() => {
        expect(viewer.current?.link).toEqual({ status: 'ready', url: TWO });
      });
      // In the order the requests were sent, the photo is the fifth: the first place that was freed was its, ahead of the three that had waited longer.
      const sentOrder = api.requests.map((request) =>
        new URL(request.url).pathname.replace('/api/v1', ''),
      );
      expect(sentOrder.indexOf(PATH)).toBe(4);
      expect(asked()).toBe(1);
    } finally {
      for (const answer of answers.values()) answer(link(ONE));
    }
  });

  // Break caught: a second request for a photo whose request is already on its way.
  it('shares the request that is already on its way, and asks for no second', async () => {
    let answer: ((response: Response) => void) | undefined;
    api = installFakeApi({
      [ROUTE]: () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    const tile = held();
    const viewer = held();
    const view = renderWithProviders(<Both tile={tile} viewer={viewer} opened={false} />, {
      signedIn: true,
    });
    await waitFor(() => {
      expect(asked()).toBe(1);
    });
    view.rerenderUi(<Both tile={tile} viewer={viewer} opened />);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(asked()).toBe(1);
    answer?.(link(ONE));
    await waitFor(() => {
      expect(viewer.current?.link).toEqual({ status: 'ready', url: ONE });
    });
    expect(asked()).toBe(1);
  });

  // Break caught: a link that is still valid asked for again because a viewer opened.
  it('reuses a link that is still valid', async () => {
    api = installFakeApi({ [ROUTE]: () => link(ONE) });
    const tile = held();
    const viewer = held();
    const view = renderWithProviders(<Both tile={tile} viewer={viewer} opened={false} />, {
      signedIn: true,
    });
    await waitFor(() => {
      expect(tile.current?.link).toEqual({ status: 'ready', url: ONE });
    });
    view.rerenderUi(<Both tile={tile} viewer={viewer} opened />);
    await waitFor(() => {
      expect(viewer.current?.link).toEqual({ status: 'ready', url: ONE });
    });
    expect(asked()).toBe(1);
  });

  // Break caught: a real refusal of the opened photo's own request retried by itself, or its wait spread to the photo (a person's read is not held, but a refusal is told and keeps the tiles of the others held).
  it('tells a real refusal of the promoted request once, keeps the other tiles under the hold it began, and asks again only when the person says so', async () => {
    let first = true;
    api = installFakeApi({
      [ROUTE]: () => {
        if (first) {
          first = false;
          return json(
            429,
            { code: 'RATE_LIMITED', message: 'Too fast.', request_id: 'req-test-429' },
            { 'Retry-After': '2' },
          );
        }
        return link(ONE);
      },
      [`POST ${pathOf(OTHERS[0] ?? '')}`]: () => link(TWO),
    });
    const tile = held();
    const viewer = held();
    const other = held();
    const view = renderWithProviders(
      <>
        <Both tile={tile} viewer={viewer} opened={false} />
        <Probe into={other} id={OTHERS[0] ?? ''} enabled={false} automatic />
      </>,
      { signedIn: true },
    );
    holdOf(view.queryClient).hold(1);
    view.rerenderUi(
      <>
        <Both tile={tile} viewer={viewer} opened />
        <Probe into={other} id={OTHERS[0] ?? ''} enabled automatic />
      </>,
    );
    await waitFor(() => {
      expect(viewer.current?.link.status).toBe('failed');
    });
    expect(asked()).toBe(1);
    // The other photo's tile asked while the hold was on and is held; the refusal is not asked again by itself.
    expect(askedOf(OTHERS[0] ?? '')).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(asked()).toBe(1);
    // The person asks again: one more request, and it is answered.
    await act(async () => {
      await viewer.current?.retry();
    });
    await waitFor(() => {
      expect(viewer.current?.link).toEqual({ status: 'ready', url: ONE });
    });
    expect(asked()).toBe(2);
  });
});
