import { isValidElement } from 'react';
import { matchRoutes } from 'react-router';
import { describe, expect, it } from 'vitest';

import { navigationFor } from '../../../navigation/navigation-model';
import { SIGNED_IN_ROUTES } from '../../../navigation/route-registry';
import { DeliveryRunsPage } from './DeliveryRunsPage';
import { ReadyPoolPage } from './ReadyPoolPage';
import { RunBuilderPage } from './RunBuilderPage';

/**
 * The three planning screens in the **real** registry (SLICE-002, E3): the page tests of this folder draw the pages through a registry of their own, so what the real one does with them is held here: the
 * address the builder has beside the page of one run (`/delivery-runs/new` and `/delivery-runs/:id`), the key each is behind, and the places in the menu.
 */
const routeOf = (path: string) => SIGNED_IN_ROUTES.find((route) => route.path === path);

/** The page the real registry draws at an address: the element of the deepest route that matches it. */
const pageAt = (location: string): unknown => {
  const found = matchRoutes(
    SIGNED_IN_ROUTES.map((route) => ({ path: route.path, element: route.element })),
    location,
  );
  const element = found?.at(-1)?.route.element;
  return isValidElement(element) ? element.type : undefined;
};

describe('the planning screens in the real registry', () => {
  // Break caught: the builder's address taken for the id of a run (or the other way about), which would open a run named "new" and never the builder.
  it('draws the builder at its own address, the pool and the runs at theirs, and the page of one run beside them', () => {
    expect(pageAt('/ready-pool')).toBe(ReadyPoolPage);
    expect(pageAt('/delivery-runs/new')).toBe(RunBuilderPage);
    expect(pageAt('/delivery-runs')).toBe(DeliveryRunsPage);
    const run = pageAt('/delivery-runs/5b6c7d8e-9f01-4a2b-8c3d-4e5f6a7b8c9d');
    expect(run).toBeDefined();
    expect([ReadyPoolPage, RunBuilderPage, DeliveryRunsPage]).not.toContain(run);
    // The review of several runs is not the page of a run named "review" either.
    expect(pageAt('/delivery-runs/review')).not.toBe(run);
  });

  // Break caught: the pool or the day's runs behind the key that builds a run (an officer who may only read cannot see them), or the builder behind the key that only reads.
  it('puts the pool and the runs behind the key that reads dispatch, and the builder behind the key that builds a run', () => {
    expect(routeOf('/ready-pool')?.access).toEqual({
      permission: 'dispatch.read',
      capability: 'see the ready pool',
    });
    expect(routeOf('/delivery-runs')?.access).toEqual({
      permission: 'dispatch.read',
      capability: 'see delivery runs',
    });
    expect(routeOf('/delivery-runs/new')?.access).toEqual({ permission: 'dispatch.run.create' });
  });

  // Break caught: an entry for the builder in the menu (it is reached from the pool and the runs), or the pool and the runs out of order.
  it('offers the pool, then the day’s runs, in the Dispatch group, and no entry of its own to the builder', () => {
    const navigation = navigationFor(['dispatch.read', 'dispatch.run.create'], SIGNED_IN_ROUTES);
    const dispatch = navigation.groups.find((group) => group.label === 'Dispatch');
    const labels = dispatch?.entries.map((entry) => entry.label) ?? [];
    expect(labels.filter((label) => label === 'Ready pool' || label === 'Delivery runs')).toEqual([
      'Ready pool',
      'Delivery runs',
    ]);
    expect(labels.some((label) => /build|new/i.test(label))).toBe(false);
    expect(routeOf('/delivery-runs/new')?.menu).toBeNull();

    // A person who holds neither key is offered neither.
    const nothing = navigationFor(['dispatch.run.create'], SIGNED_IN_ROUTES);
    const none = nothing.groups.find((group) => group.label === 'Dispatch')?.entries ?? [];
    expect(none.map((entry) => entry.label)).not.toContain('Ready pool');
    expect(none.map((entry) => entry.label)).not.toContain('Delivery runs');
  });
});
