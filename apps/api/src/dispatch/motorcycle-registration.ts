/**
 * A motorcycle is named by its registration until a register exists (`SLICE-011`): kept in capitals with its spaces and punctuation removed, so that
 * `gr 1234-20` and `GR-1234-20` are one bike. Nothing when what is left is not a registration.
 */
export function normalRegistration(registration: string): string | undefined {
  const normal = registration.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return /^[A-Z0-9]{2,16}$/.test(normal) ? normal : undefined;
}
