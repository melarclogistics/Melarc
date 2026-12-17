import { Module } from '@nestjs/common';

import { deliveryRunsProviders } from './delivery-runs-providers.js';
import { DeliveryRunReceiptsController } from './delivery-run-receipts.controller.js';
import { DeliveryRunRecoveryController } from './delivery-run-recovery.controller.js';
import { DeliveryRunStartController } from './delivery-run-start.controller.js';
import { DeliveryRunsController } from './delivery-runs.controller.js';
import { DeliveryCommitmentsController } from './delivery-commitments.controller.js';
import { deliveryCommitmentsProviders } from './delivery-commitments-providers.js';
import { HoldingController } from './holding.controller.js';
import { holdingProviders } from './holding-providers.js';
import { LocationChangesController } from './location-changes.controller.js';
import { locationChangesProviders } from './location-changes-providers.js';
import { OrderContactsController } from './order-contacts.controller.js';
import { orderContactsProviders } from './order-contacts-providers.js';
import { recipientConfirmationsProviders } from './recipient-confirmations-providers.js';
import { RecipientConfirmationsController } from './recipient-confirmations.controller.js';
import { RiderReadinessController } from './rider-readiness.controller.js';
import { ridersProviders } from './riders-providers.js';
import { RidersController } from './riders.controller.js';

/**
 * The `dispatch` permission domain, one of the seventeen that exist (permissions.md section 4; plan section 3: the first use of an existing
 * domain folder is not a new domain). S0.53 builds the two reads of the rider roster here, `listRiders` and `getRider`, because their key is
 * `dispatch.read` and the roster is the same rider list that dispatch will need to assign a manifest (Gate PD-3R1, `PDA-47`). The rider
 * tables themselves are the staff domain's (the identity and its devices), so this module owns no table and reads them through the staff
 * domain's helpers (`rider-view.ts`): no second identity store, no duplicated logic. It depends on the platform and nothing depends on it.
 *
 * SLICE-002 (task B1) adds the recipient's call before dispatch: the calls to make, one record and every attempt, and the call itself
 * (`recipient-confirmations.controller.ts`), on the tables of task A2 and the database's acts of migration 0194.
 *
 * SLICE-002 (task C1) adds the draft run: the ready pool, a run's creation, its stops' order and its rider (`delivery-runs.controller.ts`), on the
 * definer functions of migration 0203. Task C4 adds the release for calls, the rider's planning read and reorder, and the rider's day: the check-in, the
 * shared motorcycle and its reports (`rider-readiness.controller.ts`; migration 0205). Task D2 adds the receipt of an approved load, by its rider or on its
 * behalf (`delivery-run-receipts.controller.ts`; migration 0213) and its recovery: the rider's report, Ops's resolution and the recall (`delivery-run-recovery.controller.ts`;
 * migration 0214), and the rider's own start of a received run (`delivery-run-start.controller.ts`; migration 0215).
 */
@Module({
  controllers: [
    RidersController,
    RecipientConfirmationsController,
    DeliveryCommitmentsController,
    LocationChangesController,
    HoldingController,
    OrderContactsController,
    DeliveryRunsController,
    DeliveryRunReceiptsController,
    DeliveryRunRecoveryController,
    DeliveryRunStartController,
    RiderReadinessController,
  ],
  providers: [
    ...ridersProviders,
    ...recipientConfirmationsProviders,
    ...deliveryCommitmentsProviders,
    ...locationChangesProviders,
    ...holdingProviders,
    ...orderContactsProviders,
    ...deliveryRunsProviders,
  ],
})
export class DispatchModule {}
