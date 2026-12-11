import { useQuery, type UseQueryResult } from '@tanstack/react-query';

import { useApiClient, type ApiClient } from '../api/api-client';
import { answerOf, unexpectedResponse } from '../api/api-response';
import { instantOf, isOneOf, isRecord, lineOf, optional, uuidOf } from '../staff/staff-shape';
import { SUSPENSION_GROUNDS, type SuspensionGrounds } from '../vendor/vendor-standing-api';

/**
 * The blocks of an ad-hoc sender (SLICE-008, D-08-09; contract 5.153.0): the read of a sender's blocks, the block of a sender and the lift of a block. **Each answer is judged before it is believed**, and the page
 * decides nothing: the reach is the one the person chose and the server judged, and a block another hub's staff may not read is one the server does not send.
 */
export const BLOCK_SCOPES = ['HUB_LOCAL', 'PLATFORM_WIDE'] as const;
export type BlockScope = (typeof BLOCK_SCOPES)[number];
export const BLOCK_STANDINGS = ['ACTIVE', 'LIFTED'] as const;

/** A block as the page reads it: where it reaches, on what grounds and why, since when, and, once lifted, when and why. */
export interface SenderBlockView {
  readonly id: string;
  readonly ad_hoc_sender_id: string;
  readonly scope: BlockScope;
  readonly hub_id: string | null;
  readonly grounds: SuspensionGrounds;
  readonly reason: string;
  readonly created_at: string;
  readonly standing: (typeof BLOCK_STANDINGS)[number];
  readonly lifted_at: string | null;
  readonly lift_reason: string | null;
}

/** One block, or nothing when it is not one the screens may show: a reach that is not a pair (a hub-local block with no hub, a platform-wide one with a hub), a standing that disagrees with its lift, or another sender's. */
export function parseSenderBlock(body: unknown, senderId: string): SenderBlockView | undefined {
  if (!isRecord(body)) return undefined;
  const id = uuidOf(body.id);
  const sender = uuidOf(body.ad_hoc_sender_id);
  const hub = optional(body.hub_id, uuidOf);
  const reason = lineOf(body.reason);
  const createdAt = instantOf(body.created_at);
  const liftedAt = optional(body.lifted_at, instantOf);
  const liftReason = optional(body.lift_reason, lineOf);
  if (
    id === undefined ||
    sender?.toLowerCase() !== senderId.toLowerCase() ||
    hub === undefined ||
    reason === undefined ||
    createdAt === undefined ||
    liftedAt === undefined ||
    liftReason === undefined ||
    !isOneOf(BLOCK_SCOPES, body.scope) ||
    !isOneOf(SUSPENSION_GROUNDS, body.grounds) ||
    !isOneOf(BLOCK_STANDINGS, body.standing) ||
    (body.scope === 'HUB_LOCAL') !== (hub !== null) ||
    (body.standing === 'LIFTED') !== (liftedAt !== null) ||
    (liftedAt === null) !== (liftReason === null)
  ) {
    return undefined;
  }
  return {
    id,
    ad_hoc_sender_id: sender,
    scope: body.scope,
    hub_id: hub,
    grounds: body.grounds,
    reason,
    created_at: createdAt,
    standing: body.standing,
    lifted_at: liftedAt,
    lift_reason: liftReason,
  };
}

const MAX_BLOCKS = 100;

/** `listAdHocSenderBlocks`: the blocks of one sender the caller may read, active and lifted. A page the server does not give whole is a failed read; nothing is kept once the screen lets go. */
export function useSenderBlocks(
  senderId: string,
  enabled: boolean,
): UseQueryResult<readonly SenderBlockView[]> {
  const client = useApiClient();
  return useQuery({
    queryKey: ['ad-hoc-sender-blocks', 'list', senderId],
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
    queryFn: async () => {
      const answer = answerOf(
        await client.GET('/ad-hoc-senders/{id}/blocks', {
          params: { path: { id: senderId }, query: { page_size: MAX_BLOCKS } },
        }),
      );
      const body: unknown = answer.data;
      if (!isRecord(body) || !Array.isArray(body.items) || body.items.length > MAX_BLOCKS) {
        throw unexpectedResponse(answer.status);
      }
      const blocks: SenderBlockView[] = [];
      for (const entry of body.items as unknown[]) {
        const block = parseSenderBlock(entry, senderId);
        if (block === undefined) throw unexpectedResponse(answer.status);
        blocks.push(block);
      }
      return blocks;
    },
  });
}

/** What `blockAdHocSender` takes: the reach as the person chose it (a hub's block names the hub, the platform's names none), the grounds and the reason. */
export type SenderBlockRequest =
  | {
      readonly scope: 'HUB_LOCAL';
      readonly hub_id: string;
      readonly grounds: SuspensionGrounds;
      readonly reason: string;
    }
  | {
      readonly scope: 'PLATFORM_WIDE';
      readonly grounds: SuspensionGrounds;
      readonly reason: string;
    };

/** `blockAdHocSender`: under a key of its own, so that a lost answer sent again blocks the sender once. */
export async function blockSender(
  client: ApiClient,
  senderId: string,
  body: SenderBlockRequest,
  idempotencyKey: string,
): Promise<SenderBlockView> {
  const answer = answerOf(
    await client.POST('/ad-hoc-senders/{id}/blocks', {
      params: { path: { id: senderId }, header: { 'Idempotency-Key': idempotencyKey } },
      body,
    }),
  );
  const block = parseSenderBlock(answer.data, senderId);
  if (block === undefined) throw unexpectedResponse(answer.status);
  return block;
}

/** `liftAdHocSenderBlock`, with a reason and under a key of its own. */
export async function liftSenderBlock(
  client: ApiClient,
  senderId: string,
  id: string,
  reason: string,
  idempotencyKey: string,
): Promise<SenderBlockView> {
  const answer = answerOf(
    await client.POST('/ad-hoc-sender-blocks/{id}/lift', {
      params: { path: { id }, header: { 'Idempotency-Key': idempotencyKey } },
      body: { reason },
    }),
  );
  const block = parseSenderBlock(answer.data, senderId);
  if (block === undefined) throw unexpectedResponse(answer.status);
  return block;
}
