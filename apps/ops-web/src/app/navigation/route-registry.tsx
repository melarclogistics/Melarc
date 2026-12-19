import type { ReactElement } from 'react';
import { Navigate, type RouteObject } from 'react-router';

import { RequirePermission } from '../../platform/session/RequirePermission';
import { ClosedVendorsPage } from '../pages/orders/ClosedVendorsPage';
import { ClosePage } from '../pages/orders/ClosePage';
import { CorrectionPage, CorrectionsPage } from '../pages/orders/CorrectionsPage';
import { OrderAmendPage } from '../pages/orders/OrderAmendPage';
import { OrderFormPage } from '../pages/orders/OrderFormPage';
import { OrderRecordPage } from '../pages/orders/OrderRecordPage';
import { OrdersToMakePage } from '../pages/orders/OrdersToMakePage';
import { OrdersWorkspacePage } from '../pages/orders/OrdersWorkspacePage';
import { SummaryPage } from '../pages/orders/SummaryPage';
import { TermsChangePage, TermsChangesPage } from '../pages/orders/TermsChangesPage';
import { BlindCountPage } from '../pages/receiving/BlindCountPage';
import { ConditionRedirect } from '../pages/receiving/ConditionRedirect';
import { DecisionPage } from '../pages/receiving/DecisionPage';
import { IntakeRecordPage } from '../pages/receiving/IntakeRecordPage';
import { MissingParcelsPage } from '../pages/receiving/MissingParcelsPage';
import { ReceivingQueuePage } from '../pages/receiving/ReceivingQueuePage';
import { ReceivingRunPage } from '../pages/receiving/ReceivingRunPage';
import { MyWorkPage } from '../pages/my-work/MyWorkPage';
import { TrustedBrowsersPage } from '../pages/account/TrustedBrowsersPage';
import { ManifestBuilderPage } from '../pages/manifests/ManifestBuilderPage';
import { ManifestDetailPage } from '../pages/manifests/ManifestDetailPage';
import { ManifestListPage } from '../pages/manifests/ManifestListPage';
import { StopExceptionPage } from '../pages/manifests/StopExceptionPage';
import { StopPage } from '../pages/manifests/StopPage';
import { StopSkipPage } from '../pages/manifests/StopSkipPage';
import { MessageLogPage } from '../pages/messages/MessageLogPage';
import { ApprovalsPage } from '../pages/pickup/ApprovalsPage';
import { PickupExceptionPage } from '../pages/pickup/PickupExceptionPage';
import { PickupRequestCreatePage } from '../pages/pickup/PickupRequestCreatePage';
import { PickupRequestDetailPage } from '../pages/pickup/PickupRequestDetailPage';
import { PickupRequestListPage } from '../pages/pickup/PickupRequestListPage';
import { DisputesPage } from '../pages/pickup-work/DisputesPage';
import { FailedPickupsPage } from '../pages/pickup-work/FailedPickupsPage';
import { HandshakesPage } from '../pages/pickup-work/HandshakesPage';
import { ShortfallsPage } from '../pages/pickup-work/ShortfallsPage';
import { ConfirmationQueuePage } from '../pages/dispatch/confirmation/ConfirmationQueuePage';
import { ConfirmationRecordPage } from '../pages/dispatch/confirmation/ConfirmationRecordPage';
import { EscalationsPage } from '../pages/dispatch/confirmation/EscalationsPage';
import { HeldParcelsPage } from '../pages/dispatch/confirmation/HeldParcelsPage';
import { DeliveryRunsPage } from '../pages/dispatch/planning/DeliveryRunsPage';
import { ReadyPoolPage } from '../pages/dispatch/planning/ReadyPoolPage';
import { RunBuilderPage } from '../pages/dispatch/planning/RunBuilderPage';
import { SessionsPage } from '../pages/staff/SessionsPage';
import { StaffCreatePage } from '../pages/staff/StaffCreatePage';
import { StaffDetailPage } from '../pages/staff/StaffDetailPage';
import { StaffListPage } from '../pages/staff/StaffListPage';
import { StaffMfaEnrolPage } from '../pages/staff/StaffMfaEnrolPage';
import { StaffMfaResetPage } from '../pages/staff/StaffMfaResetPage';
import { RiderDetailPage } from '../pages/riders/RiderDetailPage';
import { RiderDevicePage } from '../pages/riders/RiderDevicePage';
import { RiderDeviceRegisterPage } from '../pages/riders/RiderDeviceRegisterPage';
import { RiderListPage } from '../pages/riders/RiderListPage';
import { RiderNewPage } from '../pages/riders/RiderNewPage';
import { DeliveryCommitmentPage } from '../pages/dispatch/order-day/DeliveryCommitmentPage';
import { DeliveryLocationChangePage } from '../pages/dispatch/order-day/DeliveryLocationChangePage';
import { DeliveryRunPage } from '../pages/dispatch/run/DeliveryRunPage';
import { RunsReviewPage } from '../pages/dispatch/run/RunsReviewPage';
import { VendorApplicationPage } from '../pages/vendors/VendorApplicationPage';
import { VendorHeldItemsPage } from '../pages/vendors/VendorHeldItemsPage';
import { VendorApprovalsPage } from '../pages/vendors/VendorApprovalsPage';
import { VendorDetailPage } from '../pages/vendors/VendorDetailPage';
import { VendorNewPage } from '../pages/vendors/VendorNewPage';
import { VendorListPage } from '../pages/vendors/VendorListPage';
import { ANY_SIGNED_IN_SESSION, assertSound, type NavigableRoute } from './navigation-model';

/**
 * The signed-in routes, and what each one means for the navigation, in one place.
 *
 * The route tree and the menus are both derived from this list (`signedInRouteObjects`, `navigationFor`), so they cannot disagree: a route cannot
 * exist without a decision about its menu entry and the key it needs, because the entry is the route; and an entry cannot link a screen that does not
 * exist, because nothing but a route makes one. The menus show what the session's permission keys allow and the implemented routes only
 * (surfaces/ops-portal.md section 4): a key in the catalogue exposes no entry for a feature that is not built. Neither a role name nor a bundle is
 * read anywhere here; the server checks the key again on every request.
 *
 * Where a route appears is its `menu`: an entry of the sidebar in one of the seven groups, an action of the New menu, a page of the account menu, or
 * none (a screen reached from another). A later task adds its screens here and nowhere else.
 */
export { ANY_SIGNED_IN_SESSION, type RouteAccess } from './navigation-model';

export interface SignedInRoute extends NavigableRoute {
  /** The screen. */
  readonly element: ReactElement;
}

/** The routes that exist. */
export const SIGNED_IN_ROUTES: readonly SignedInRoute[] = [
  {
    path: '/',
    element: <MyWorkPage />,
    access: ANY_SIGNED_IN_SESSION,
    menu: { place: 'sidebar', group: 'today', label: 'My work', icon: 'my-work', order: 0 },
  },
  // Pickup intake (S1.19): the queue is an entry of the sidebar and the booking an action of the New menu; one request and the exception of one
  // are reached from the queue. Each is behind the key of the operation that is its point, and never a role.
  {
    path: '/pickup-requests',
    element: <PickupRequestListPage />,
    access: { permission: 'pickup.read' },
    menu: {
      place: 'sidebar',
      group: 'pickups',
      label: 'Requests',
      icon: 'pickup-requests',
      order: 0,
      queue: 'PICKUP_AWAITING_CONFIRMATION',
      description: 'See the pickups booked at your hubs, and confirm, reschedule or cancel them.',
    },
  },
  {
    path: '/pickup-requests/new',
    element: <PickupRequestCreatePage />,
    access: { permission: 'pickup.request.create' },
    menu: {
      place: 'create',
      label: 'Book a pickup',
      icon: 'book-pickup',
      order: 0,
      description: 'Enter a booking from WhatsApp, a vendor’s call or a walk-in sender.',
    },
  },
  {
    path: '/pickup-requests/:id',
    element: <PickupRequestDetailPage />,
    access: { permission: 'pickup.read' },
    menu: null,
  },
  // A one-package exception is decided by a holder of `pickup.exception.approve`: a session that may not ask for one is told who decides
  // (ops-portal.md section 7), by the key and not by a role.
  {
    path: '/pickup-requests/:id/exception',
    element: <PickupExceptionPage />,
    access: { permission: 'pickup.exception.request', decidedBy: 'pickup.exception.approve' },
    menu: null,
  },
  // The checker's queue of the one-package exception (ops-portal.md section 7): behind the key of the approval, which names no role. It is
  // *Decisions* in the Today group, counted by its queue; the other decisions a person may give (the staff approver's queue, which stays on
  // *Staff*) join it in one inbox when that page is built, and no page is built for it now.
  {
    path: '/approvals',
    element: <ApprovalsPage />,
    access: { permission: 'pickup.exception.approve' },
    menu: {
      place: 'sidebar',
      group: 'today',
      label: 'Decisions',
      icon: 'exception-approvals',
      order: 1,
      queue: 'PICKUP_EXCEPTION_APPROVAL',
      description: 'Approve the single-package pickups waiting for a one-package exception.',
    },
  },
  // The handshakes that need Ops (S1.30), in the Today group beside Decisions: what waits on a decision the session may give. Behind the key of the list's own operation, `pickup.handshake.override`, and
  // never a role; resolving by hand is the act of a second key, offered inside. It draws no count: `getQueueSummary` states none for it.
  {
    path: '/handshakes',
    element: <HandshakesPage />,
    access: { permission: 'pickup.handshake.override' },
    menu: {
      place: 'sidebar',
      group: 'today',
      label: 'Handshakes',
      icon: 'handshakes',
      order: 2,
      description:
        'Settle the handshakes whose code could not be entered, by an override or by hand.',
    },
  },
  // Receiving at a hub (S1.35c; D-D2): the queue BY RUN, and, from the intakes' side, one vendor's record, the blind count, the condition and the decision. Each is behind the key of the operation that is its
  // point, and never a role: the queue and the records open for the read, the count for the key of the count, the decision for the read (its page tells an officer without the key Ops Staff do not hold that a senior officer decides). The queue is the first entry, in the
  // Hub group; its count is the queue summary's `HUB_RECEIVING_RUNS_WAITING` (the runs that wait, never vendors). `/intakes` was the queue of S1.35 and is a
  // redirect now, so that a link made before it goes to the queue by run.
  {
    path: '/receiving',
    element: <ReceivingQueuePage />,
    access: { permission: 'hub.read' },
    menu: {
      place: 'sidebar',
      group: 'hub',
      label: 'Receiving',
      icon: 'receiving',
      order: 0,
      queue: 'HUB_RECEIVING_RUNS_WAITING',
      description:
        'Check in the parcels a rider handed over at your hub, run by run, and decide what is found.',
    },
  },
  {
    path: '/receiving/:manifestId',
    element: <ReceivingRunPage />,
    access: { permission: 'hub.read' },
    menu: null,
  },
  // The parcels that were not on the table when a vendor was checked in, and are being looked for: the list *Missing — being searched for* (D-D4), read with the same key as the queue. Its count is the queue
  // summary's `HUB_MISSING_PARCELS_SEARCHING` (the parcels of a case that is open, never vendors).
  {
    path: '/missing-parcels',
    element: <MissingParcelsPage />,
    access: { permission: 'hub.read' },
    menu: {
      place: 'sidebar',
      group: 'hub',
      label: 'Missing parcels',
      icon: 'missing-parcels',
      order: 1,
      queue: 'HUB_MISSING_PARCELS_SEARCHING',
      description:
        'Look for the parcels that were not on the table when a vendor was checked in, and check one in when it turns up.',
    },
  },
  {
    path: '/intakes',
    element: <Navigate to="/receiving" replace />,
    access: { permission: 'hub.read' },
    menu: null,
  },
  {
    path: '/intakes/:id',
    element: <IntakeRecordPage />,
    access: { permission: 'hub.read' },
    menu: null,
  },
  {
    path: '/intakes/:id/count',
    element: <BlindCountPage />,
    access: { permission: 'hub.intake.count' },
    menu: null,
  },
  {
    path: '/intakes/:id/condition',
    element: <ConditionRedirect />,
    access: { permission: 'hub.read' },
    menu: null,
  },
  {
    path: '/intakes/:id/discrepancy',
    element: <DecisionPage />,
    // The route admits the read: an officer without the decision is told by the page that a senior officer decides (the generic refusal would send them to an administrator for what an administrator does not
    // decide), and the API checks the key again on the act.
    access: { permission: 'hub.read' },
    menu: null,
  },
  // The orders of a vendor and the pages of their acts (S1.40; Stage 7): the vendor's orders, the form of one order (with its review), the close, the summary of a closed vendor, and an order with its change. Each is
  // behind the key of the operation that is its point, and never a role: the orders and the vendors to work open for the read, the form and the change for the key that makes orders, the close for the key that closes,
  // the order for the key that reads a price, the summary for the key that reads a request. The queues that find the work again are entries of the Hub group: the vendors with orders to make, the changes of who
  // pays (the checker's queue) and the vendors closed with parcels still to order (a senior officer's).
  {
    path: '/orders-to-make',
    element: <OrdersToMakePage />,
    access: { permission: 'hub.read' },
    menu: {
      place: 'sidebar',
      group: 'hub',
      label: 'Orders to make',
      icon: 'orders',
      order: 2,
      description:
        'Find the vendors checked in at your hubs whose orders are not finished, and make them.',
    },
  },
  {
    path: '/intakes/:id/orders',
    element: <OrdersWorkspacePage />,
    access: { permission: 'hub.read' },
    menu: null,
  },
  {
    path: '/intakes/:id/orders/new',
    element: <OrderFormPage />,
    access: { permission: 'hub.intake.itemize' },
    menu: null,
  },
  {
    path: '/intakes/:id/close',
    element: <ClosePage />,
    access: { permission: 'hub.intake.close' },
    menu: null,
  },
  {
    path: '/intakes/:id/summary',
    element: <SummaryPage />,
    access: { permission: 'pickup.read' },
    menu: null,
  },
  {
    path: '/orders/:id',
    element: <OrderRecordPage />,
    access: { permission: 'pricing.read' },
    menu: null,
  },
  {
    path: '/orders/:id/amend',
    element: <OrderAmendPage />,
    access: { permission: 'hub.intake.itemize' },
    menu: null,
  },
  {
    path: '/payer-corrections',
    element: <CorrectionsPage />,
    access: { permission: 'pricing.correction.create' },
    menu: {
      place: 'sidebar',
      group: 'hub',
      label: 'Who pays',
      icon: 'payer-corrections',
      order: 3,
      description: 'Decide the requests to change who pays for an order whose price is fixed.',
    },
  },
  {
    path: '/payer-corrections/:id',
    element: <CorrectionPage />,
    access: { permission: 'pricing.correction.create' },
    menu: null,
  },
  {
    path: '/order-terms-changes',
    element: <TermsChangesPage />,
    access: { permission: 'pricing.correction.create' },
    menu: {
      place: 'sidebar',
      group: 'hub',
      label: 'Changes of address',
      icon: 'address-changes',
      order: 5,
      description: 'Decide the requests to send an order to another address.',
    },
  },
  {
    path: '/order-terms-changes/:id',
    element: <TermsChangePage />,
    access: { permission: 'pricing.correction.create' },
    menu: null,
  },
  {
    path: '/closed-vendors',
    element: <ClosedVendorsPage />,
    access: { permission: 'hub.intake.close_exception' },
    menu: {
      place: 'sidebar',
      group: 'hub',
      label: 'Closed with parcels left',
      icon: 'closed-vendors',
      order: 4,
      description: 'Find the vendors that were closed while parcels received still had no order.',
    },
  },
  // The message log (S1.12e): what the platform said to people about an act, and what became of each message. Behind the key of its one read,
  // `notification.read`, and never a role. It is reached from the menu and, for one request, from that request's page.
  {
    path: '/messages',
    element: <MessageLogPage />,
    access: { permission: 'notification.read' },
    menu: {
      place: 'sidebar',
      group: 'system',
      label: 'Message log',
      icon: 'messages',
      order: 0,
      description: 'See the messages the platform sent about pickups, and what became of each.',
    },
  },
  // Manifests and runs (S1.25): the list, the builder, one run and the Ops skip of one of its stops. Each is behind the key of the operation that
  // is its point, and never a role: the list and the run open for the read, the builder for the key that makes a manifest, and the skip for the
  // key of the act. What a run's page offers inside is offered to the session that holds that act's own key.
  {
    path: '/manifests',
    element: <ManifestListPage />,
    access: { permission: 'pickup.read', capability: 'see pickup runs' },
    menu: {
      place: 'sidebar',
      group: 'pickups',
      label: 'Pickup runs',
      icon: 'manifests',
      order: 1,
      queue: 'PICKUP_RUNS_IN_PROGRESS',
      description:
        'See the pickup runs at your hubs, and open one to order, assign and dispatch it.',
    },
  },
  // The builder is an action of the New menu and draws no count: the pool it is built from (`PICKUP_UNMANIFESTED_POOL`) is shown on My work, as
  // the late bookings are, and has no entry of its own.
  {
    path: '/manifests/new',
    element: <ManifestBuilderPage />,
    access: { permission: 'pickup.manifest.create' },
    menu: {
      place: 'create',
      label: 'Build a pickup run',
      icon: 'build-manifest',
      order: 1,
      description: 'Choose confirmed pickups for one run, and the day it is worked.',
    },
  },
  {
    path: '/manifests/:id',
    element: <ManifestDetailPage />,
    access: { permission: 'pickup.read', capability: 'see pickup runs' },
    menu: null,
  },
  // The failed pickups and the collections that came to a short count or a dispute (S1.30): three work lists of the Pickups group, each behind the key of its own operation. None draws a count:
  // `getQueueSummary` states none for them.
  {
    path: '/pickup-failures',
    element: <FailedPickupsPage />,
    access: { permission: 'pickup.failure.resolve' },
    menu: {
      place: 'sidebar',
      group: 'pickups',
      label: 'Failed pickups',
      icon: 'failed-pickups',
      order: 2,
      description: 'Decide what becomes of the pickups a rider could not collect.',
    },
  },
  {
    path: '/collection-shortfalls',
    element: <ShortfallsPage />,
    access: { permission: 'pickup.handshake.override' },
    menu: {
      place: 'sidebar',
      group: 'pickups',
      label: 'Count differences',
      icon: 'short-counts',
      order: 3,
      description:
        'See the counts where a rider collected fewer or more parcels than were booked, and what each came to.',
    },
  },
  {
    path: '/collection-disputes',
    element: <DisputesPage />,
    access: { permission: 'pickup.read', capability: 'see collection disputes' },
    menu: {
      place: 'sidebar',
      group: 'pickups',
      label: 'Disputes',
      icon: 'collection-disputes',
      order: 4,
      description: 'See the collections a vendor disputes, beside what the rider counted.',
    },
  },
  {
    path: '/manifests/:id/stops/:stopId',
    element: <StopPage />,
    access: { permission: 'pickup.read', capability: 'see pickup runs' },
    menu: null,
  },
  {
    path: '/manifests/:id/stops/:stopId/photo-exception',
    element: <StopExceptionPage />,
    access: { permission: 'pickup.handshake.override' },
    menu: null,
  },
  {
    path: '/manifests/:id/stops/:stopId/skip',
    element: <StopSkipPage />,
    access: { permission: 'pickup.stop.skip' },
    menu: null,
  },
  {
    path: '/admin/staff',
    element: <StaffListPage />,
    access: { permission: 'staff.read' },
    menu: {
      place: 'sidebar',
      group: 'people',
      label: 'Staff',
      icon: 'staff',
      order: 0,
      queue: 'STAFF_AWAITING_APPROVAL',
      description: 'Find a staff profile, and approve the ones that are waiting.',
    },
  },
  {
    path: '/admin/staff/new',
    element: <StaffCreatePage />,
    access: { permission: 'staff.identity.create' },
    menu: {
      place: 'create',
      label: 'Add a staff profile',
      icon: 'add-staff',
      order: 2,
      description: 'Create a profile for a new colleague. It is approved before they can sign in.',
    },
  },
  {
    path: '/admin/staff/:id',
    element: <StaffDetailPage />,
    access: { permission: 'staff.read' },
    menu: null,
  },
  {
    path: '/admin/staff/:id/mfa/reset',
    element: <StaffMfaResetPage />,
    access: { permission: 'staff.mfa.reset' },
    menu: null,
  },
  // D-09-22: the link to a first authenticator, a Senior Ops's for a person of its hub and a Platform Admin's for any.
  {
    path: '/admin/staff/:id/mfa/enrol',
    element: <StaffMfaEnrolPage />,
    access: { permission: 'staff.mfa.enrol' },
    menu: null,
  },
  // It names the person in its address, so a profile leads to it with the person chosen; the entry opens it with nobody chosen, and the
  // page says how to choose.
  {
    path: '/admin/sessions',
    element: <SessionsPage />,
    access: { permission: 'staff.read' },
    menu: {
      place: 'sidebar',
      group: 'people',
      label: 'Sessions',
      icon: 'sessions',
      order: 3,
      description: 'See where a person is signed in, and end a session.',
    },
  },
  // The vendor accounts the session's grant reaches (S0.52b): their authentication status, and the acts on their credential.
  {
    path: '/admin/vendors',
    element: <VendorListPage />,
    access: { permission: 'vendor.read' },
    menu: {
      place: 'sidebar',
      group: 'people',
      label: 'Vendors',
      icon: 'vendors',
      order: 2,
      queue: 'VENDOR_AWAITING_APPROVAL',
      description: 'Find a vendor account, send a setup link again, or start a recovery.',
    },
  },
  // Vendor onboarding (SLICE-008, Milestone A): the New menu's *New vendor*, the approvals queue and one application with its decision. No entry of the sidebar is added: the Vendors entry is current on all of them.
  {
    path: '/admin/vendors/new',
    element: <VendorNewPage />,
    access: { permission: 'vendor.organization.create' },
    menu: {
      place: 'create',
      label: 'New vendor',
      icon: 'add-vendor',
      order: 3,
      description: 'Add a vendor. Its application is approved before it can sign in.',
    },
  },
  // SLICE-008, Milestone D: the items of suspended vendors that a hub answers for. No sidebar entry: it is reached from the Vendors page, which is current on it.
  {
    path: '/admin/vendors/held-items',
    element: <VendorHeldItemsPage />,
    access: { permission: 'vendor.held_parcel.decide' },
    menu: null,
  },
  {
    path: '/admin/vendors/approvals',
    element: <VendorApprovalsPage />,
    access: { permission: 'vendor.read', capability: 'see vendor applications' },
    menu: null,
  },
  {
    path: '/admin/vendors/approvals/:id',
    element: <VendorApplicationPage />,
    access: { permission: 'vendor.read', capability: 'see vendor applications' },
    menu: null,
  },
  {
    path: '/admin/vendors/:id',
    element: <VendorDetailPage />,
    access: { permission: 'vendor.read' },
    menu: null,
  },
  // The riders the session's grant reaches (S0.60): the roster, one rider, and the two device pages. The roster is `dispatch.read`; the first
  // binding is `staff.device.register` and the page of the device (revoke, and replace for a holder of `staff.device.reregister`) is
  // `staff.device.revoke`, each a key and never a role.
  {
    path: '/admin/riders',
    element: <RiderListPage />,
    access: { permission: 'dispatch.read' },
    menu: {
      place: 'sidebar',
      group: 'people',
      label: 'Riders',
      icon: 'riders',
      order: 1,
      queue: 'RIDER_AWAITING_APPROVAL',
      description: 'Find a rider, register a device, or report a lost handset.',
    },
  },
  // Rider onboarding (SLICE-009, Milestone A): *New rider*, offered by the New menu and the roster's header to a holder of the key that adds one. The key gates a staff profile's
  // creation too, so a refusal says what this page does. No entry of the sidebar is added: the Riders entry is current on it.
  {
    path: '/admin/riders/new',
    element: <RiderNewPage />,
    access: { permission: 'staff.identity.create', capability: 'add a rider' },
    menu: {
      place: 'create',
      label: 'New rider',
      icon: 'add-rider',
      order: 4,
      description: 'Add a rider. Another officer approves them before a handset is bound.',
    },
  },
  {
    path: '/admin/riders/:id',
    element: <RiderDetailPage />,
    access: { permission: 'dispatch.read' },
    menu: null,
  },
  {
    path: '/admin/riders/:id/device/register',
    element: <RiderDeviceRegisterPage />,
    access: { permission: 'staff.device.register' },
    menu: null,
  },
  {
    path: '/admin/riders/:id/device',
    element: <RiderDevicePage />,
    access: { permission: 'staff.device.revoke' },
    menu: null,
  },
  // @dispatch-e2-routes (SLICE-002, E2: the calls to recipients and the holding area; entries are added after this line and it stays)
  // The calls to recipients before dispatch (SLICE-002, E2): the queue (R1), one parcel's call (R2), the held parcels (R3, reached from the queue's On hold view, no entry of its own) and the senior decisions
  // (R4, reached from the queue). Each is read under `dispatch.read`; the acts of the record are the calls' own key and are the page's to offer.
  {
    path: '/pre-dispatch-confirmation',
    element: <ConfirmationQueuePage />,
    access: { permission: 'dispatch.read', capability: 'see the calls to recipients' },
    menu: {
      place: 'sidebar',
      group: 'dispatch',
      label: 'Recipient confirmation',
      icon: 'recipient-confirmation',
      order: 1,
      description:
        'Call the recipients of the day’s parcels and see which parcels need the office.',
    },
  },
  {
    path: '/pre-dispatch-confirmation/:orderId',
    element: <ConfirmationRecordPage />,
    access: { permission: 'dispatch.read', capability: 'see the calls to recipients' },
    menu: null,
  },
  {
    path: '/held-parcels',
    element: <HeldParcelsPage />,
    access: { permission: 'dispatch.read', capability: 'see held parcels' },
    menu: null,
  },
  {
    path: '/escalations',
    element: <EscalationsPage />,
    access: { permission: 'dispatch.read', capability: 'see held parcels' },
    menu: null,
  },
  // @dispatch-e3-routes (SLICE-002, E3: the ready pool, the run builder and the day's runs; entries are added after this line and it stays)
  // One run on one page (SLICE-002, E3 R12 and E4 R13): its planning, its release, the approval of its load, the receipt, the reports against it and the recall. It is read under `dispatch.read`; every act on it is
  // behind the key of its own, which the page asks of the session and the server asks again. It has no entry of its own: it is reached from the day's runs.
  {
    path: '/delivery-runs/:id',
    element: <DeliveryRunPage />,
    access: { permission: 'dispatch.read', capability: 'see delivery runs' },
    menu: null,
  },
  // Planning the day's deliveries (SLICE-002, E3): the ready pool (R9), a run built from it and saved (R10, behind the key that builds a run) and the day's runs (R11). The pool and the runs are read under
  // `dispatch.read`; the first two are the Dispatch group's entries, and the builder has none of its own: it is reached from the pool and from the list of runs.
  {
    path: '/ready-pool',
    element: <ReadyPoolPage />,
    access: { permission: 'dispatch.read', capability: 'see the ready pool' },
    menu: {
      place: 'sidebar',
      group: 'dispatch',
      label: 'Ready pool',
      icon: 'ready-pool',
      order: 2,
      description:
        'See the parcels ready to go on a run, by zone, and choose the visits of the next run.',
    },
  },
  {
    path: '/delivery-runs/new',
    element: <RunBuilderPage />,
    access: { permission: 'dispatch.run.create' },
    menu: null,
  },
  {
    path: '/delivery-runs',
    element: <DeliveryRunsPage />,
    access: { permission: 'dispatch.read', capability: 'see delivery runs' },
    menu: {
      place: 'sidebar',
      group: 'dispatch',
      label: 'Delivery runs',
      icon: 'delivery-runs',
      order: 3,
      description:
        'See the day’s delivery runs, their riders and parcels, and choose runs to review.',
    },
  },
  // @dispatch-e4-routes (SLICE-002, E4: the review of several runs; entries are added after this line and it stays)
  // Several runs reviewed together, each approved by its own act (SLICE-002, E4 R13): the runs are named in the address by their identifiers alone. No entry of its own: it is reached from the day's runs.
  {
    path: '/delivery-runs/review',
    element: <RunsReviewPage />,
    access: { permission: 'dispatch.read', capability: 'see delivery runs' },
    menu: null,
  },
  // @dispatch-e5-routes (SLICE-002, E5: the changed place and the promised day of one order; entries are added after this line and it stays)
  // The requests to change an order's place, and what was decided of each (SLICE-002, E5 R7): read under `dispatch.read`; accepting or declining the newest request that waits is behind the key of the calls, which the page
  // asks of the session and the server asks again. It has no entry of its own: it is reached from the call of the parcel and from the order.
  {
    path: '/orders/:id/delivery-location-change',
    element: <DeliveryLocationChangePage />,
    access: { permission: 'dispatch.read', capability: 'see the calls to recipients' },
    menu: null,
  },
  // The days an order is promised for, and moving one on a request (SLICE-002, E5 R8): read under `delivery.read`; moving the day is behind the key of its own, which the page asks of the session and the server asks again.
  // It has no entry of its own: it is reached from the call of the parcel and from the order.
  {
    path: '/orders/:id/delivery-commitment',
    element: <DeliveryCommitmentPage />,
    access: { permission: 'delivery.read', capability: 'see the days promised for a delivery' },
    menu: null,
  },
  // The signed-in person's own (staff-authentication.md section 5.8): any signed-in staff session, and no permission, because the server shows
  // a person their own trusted browsers and nobody else's. A role that signs in without an authenticator finds it says so. It is a page of the
  // account menu and has no entry in the sidebar.
  {
    path: '/account/trusted-browsers',
    element: <TrustedBrowsersPage />,
    access: ANY_SIGNED_IN_SESSION,
    menu: {
      place: 'account',
      label: 'Trusted browsers',
      icon: 'trusted-browsers',
      order: 0,
      description: 'See the browsers where you skip the authenticator code, and remove one.',
    },
  },
];

/** The route objects of the signed-in routes, each behind the key it needs. They are the children of the shell, and there are no others. */
export function signedInRouteObjects(
  routes: readonly SignedInRoute[] = SIGNED_IN_ROUTES,
): RouteObject[] {
  assertSound(routes);
  return routes.map((route): RouteObject => {
    const element =
      route.access === ANY_SIGNED_IN_SESSION ? (
        route.element
      ) : (
        <RequirePermission
          permission={route.access.permission}
          {...(route.access.decidedBy === undefined ? {} : { decidedBy: route.access.decidedBy })}
          {...(route.access.capability === undefined
            ? {}
            : { capability: route.access.capability })}
        >
          {route.element}
        </RequirePermission>
      );
    return route.path === '/' ? { index: true, element } : { path: route.path.slice(1), element };
  });
}
