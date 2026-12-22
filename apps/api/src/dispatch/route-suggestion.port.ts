/**
 * A suggested order of places (SLICE-002, task C1; D-02-46; the owner's round R3 §3.3): a port a later routing task fills. **No provider is chosen or
 * called**: the only adapter suggests nothing, and manual ordering always works without it. What a port suggests is a hint beside a parcel
 * (`suggested_position`), never the sequence of a run.
 */
export interface RouteSuggestionPort {
  /** The suggested place of each order it can place, or `null` when it suggests nothing. A place it cannot resolve stays for manual placement. */
  suggest(
    places: readonly { readonly orderId: string; readonly address: string }[],
  ): Promise<ReadonlyMap<string, number> | null>;
}

/** The inert adapter: nothing is suggested. */
export const NO_ROUTE_SUGGESTION: RouteSuggestionPort = {
  suggest: () => Promise.resolve(null),
};
