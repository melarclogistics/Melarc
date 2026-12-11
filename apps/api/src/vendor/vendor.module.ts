import { Module } from '@nestjs/common';

import { vendorContactProviders } from './vendor-contact-providers.js';
import { VendorContactController } from './vendor-contact.controller.js';
import { vendorSecurityHoldsProviders } from './vendor-security-holds-providers.js';
import { VendorSecurityHoldsController } from './vendor-security-holds.controller.js';
import { vendorHeldItemsProviders } from './vendor-held-items-providers.js';
import { VendorHeldItemsController } from './vendor-held-items.controller.js';
import { vendorSuspensionProviders } from './vendor-suspension-providers.js';
import { VendorSuspensionController } from './vendor-suspension.controller.js';
import { vendorAllowanceProviders } from './vendor-allowance-providers.js';
import { VendorAllowanceController } from './vendor-allowance.controller.js';
import { vendorAccountsProviders } from './vendor-accounts-providers.js';
import { VendorAccountsController } from './vendor-accounts.controller.js';
import { vendorCredentialAdministrationProviders } from './vendor-credential-administration-providers.js';
import { vendorOrganizationsProviders } from './vendor-organizations-providers.js';
import { VendorOrganizationsController } from './vendor-organizations.controller.js';
import { vendorOperationalEligibilityProviders } from './vendor-operational-eligibility-providers.js';
import { VendorOperationalEligibilityController } from './vendor-operational-eligibility.controller.js';
import { vendorPickupLocationsProviders } from './vendor-pickup-locations-providers.js';
import { VendorPickupLocationsController } from './vendor-pickup-locations.controller.js';
import { VendorCredentialAdministrationController } from './vendor-credential-administration.controller.js';

/**
 * The `vendor` permission domain (S0.47: the reads of vendor accounts and the re-issue of a setup grant; the vendor's identity directory of the authentication ports, which
 * the composition root binds and which is not a Nest module). It depends on the platform, and on two pieces of the staff domain that are
 * not about staff: the reserved system actor a fixture organisation records, and the paging helpers of the reads. Nothing depends on it.
 * Creating and approving a vendor's application are SLICE-008's Milestone A (`createVendorOrganization` here; the reads and the decision follow); suspending one is its Milestone D's.
 */
@Module({
  controllers: [
    VendorAccountsController,
    VendorOrganizationsController,
    VendorCredentialAdministrationController,
    VendorPickupLocationsController,
    VendorOperationalEligibilityController,
    VendorAllowanceController,
    VendorSuspensionController,
    VendorHeldItemsController,
    VendorSecurityHoldsController,
    VendorContactController,
  ],
  providers: [
    ...vendorAccountsProviders,
    ...vendorOrganizationsProviders,
    ...vendorCredentialAdministrationProviders,
    ...vendorPickupLocationsProviders,
    ...vendorOperationalEligibilityProviders,
    ...vendorAllowanceProviders,
    ...vendorSuspensionProviders,
    ...vendorHeldItemsProviders,
    ...vendorSecurityHoldsProviders,
    ...vendorContactProviders,
  ],
})
export class VendorModule {}
