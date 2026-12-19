/**
 * The addresses of the two screens that tell one order's changed place and its promised day (SLICE-002, E5; R7 and R8), in one place so that a link from the call's page, from the order's page and from
 * each other is built the same way. The order is named by its identifier alone: no name, no number, no code of a recipient is ever in an address.
 */
export const deliveryLocationChangePath = (orderId: string): string =>
  `/orders/${orderId}/delivery-location-change`;

export const deliveryCommitmentPath = (orderId: string): string =>
  `/orders/${orderId}/delivery-commitment`;
