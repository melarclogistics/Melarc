import { Module } from '@nestjs/common';

import { staffAdministrationProviders } from './staff-administration-providers.js';
import { staffSessionAdministrationProviders } from './staff-session-administration-providers.js';
import {
  StaffMfaEnrolController,
  StaffMfaResetController,
  StaffSessionController,
} from './staff-session-administration.controller.js';
import { StaffTrustedBrowserController } from './staff-trusted-browser-administration.controller.js';
import { RiderDeviceAdministrationController } from './rider-device-administration.controller.js';
import { riderDeviceAdministrationProviders } from './rider-device-administration-providers.js';
import { RiderOnboardingController } from './rider-onboarding.controller.js';
import { riderOnboardingProviders } from './rider-onboarding-providers.js';
import { RiderStandingController } from './rider-standing.controller.js';
import { riderStandingProviders } from './rider-standing-providers.js';
import { BundleChangeController } from './bundle-change.controller.js';
import { bundleChangeProviders } from './bundle-change-providers.js';
import { StaffStandingController } from './staff-standing.controller.js';
import { staffStandingProviders } from './staff-standing-providers.js';
import { staffIdentitiesProviders } from './staff-identities-providers.js';
import {
  StaffCredentialSetupController,
  StaffIdentityAdministrationController,
} from './staff-identity-administration.controller.js';
import { StaffIdentitiesController } from './staff-identities.controller.js';

/**
 * The `staff` permission domain (S0.35: the reads of staff identities; the first adapter this domain provided was the staff identity
 * directory of the authentication ports, which the composition root binds and which is not a Nest module). It depends on the platform
 * and nothing depends on it. The operations that make and settle a record (create, approve, re-issue; S0.36) run in the caller's own staff context under the key of the operation (migration 0029 states the mechanism).
 * The rider device operations (S0.53: `registerRiderDevice`, `reregisterRiderDevice`, and S0.58's `revokeRiderDevice`) are `staff.device.*`
 * and so are the staff domain's; the rider roster reads are `dispatch.read` and are `dispatch`'s (migration 0040 states the mechanism). The two onboarding operations of a rider
 * (`createRiderIdentity`, `approveRiderIdentity`; SLICE-009) are the maker's and the checker's act under the keys a staff profile uses, so they are this domain's too (migrations 0157 to 0159), and so are the four acts of a rider's standing
 * (`setRiderAvailability`, `suspendRider`, `reactivateRider`, `offboardRider`; SLICE-009, Milestone B: migrations 0160 to 0162). The three acts of a staff member's standing (`suspendStaffIdentity`, `reactivateStaffIdentity`,
 * `offboardStaffIdentity`; SLICE-009, Milestone C: migrations 0163 and 0164) are the identity's own, beside the approval. The bundle change (`proposeBundleChange`, `approveBundleChange`, `listStaffBundleChanges`; SLICE-009, Milestone D: migrations 0167 and 0168) is the identity's too: it
 * moves the one column that assigns the person's authority. The link to a first authenticator (`enrolStaffMfa`; D-09-22: migrations 0184 to 0186) is the identity's, beside the reset.
 */
@Module({
  controllers: [
    StaffIdentitiesController,
    StaffIdentityAdministrationController,
    StaffCredentialSetupController,
    StaffSessionController,
    StaffMfaResetController,
    StaffMfaEnrolController,
    StaffTrustedBrowserController,
    RiderDeviceAdministrationController,
    RiderOnboardingController,
    RiderStandingController,
    StaffStandingController,
    BundleChangeController,
  ],
  providers: [
    ...staffIdentitiesProviders,
    ...staffAdministrationProviders,
    ...staffSessionAdministrationProviders,
    ...riderDeviceAdministrationProviders,
    ...riderOnboardingProviders,
    ...riderStandingProviders,
    ...staffStandingProviders,
    ...bundleChangeProviders,
  ],
})
export class StaffModule {}
