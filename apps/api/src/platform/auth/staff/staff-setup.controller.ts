import { Body, Controller, HttpCode, Header, Inject, Optional, Post } from '@nestjs/common';
import { ApiBody, ApiResponse } from '@nestjs/swagger';

import { ContractOperation } from '../../contract/contract-operation.js';
import { ErrorCode } from '../../http/error-codes.js';
import { DescribeErrors } from '../../openapi/described-errors.js';
import { Anonymous, type AnonymousClient } from '../../routes/access-declaration.js';
import { STAFF_SETUP_SERVICE } from './staff-setup-providers.js';
import { StaffSetupUnavailableError } from './staff-setup-errors.js';
import { setupTokenLimit } from './staff-setup-limit.js';
import {
  CREDENTIAL_SETUP_BODY,
  CREDENTIAL_SETUP_RESULT,
  MFA_ENROLMENT_BODY,
  MFA_ENROLMENT_RESULT,
  MFA_FIRST_ENROLMENT_BEGIN_BODY,
  MFA_FIRST_ENROLMENT_BEGUN,
  MFA_REENROLMENT_BEGIN_BODY,
  MFA_REENROLMENT_BEGUN,
  NO_STORE_HEADERS,
  SETUP_LINK_CHECK_BODY,
} from './staff-setup-schemas.js';
import type { StaffSetupService } from './staff-setup.service.js';

/** A page of the Ops Portal: the three operations serve staff, so only the Ops origin may call them (`403` for any other). */
const OPS_BROWSER: AnonymousClient = { kind: 'browser', surfaces: ['OPS_PORTAL'] };

interface CredentialSetupBody {
  readonly setup_token: string;
  readonly password: string;
}
interface MfaEnrolmentBody {
  readonly setup_token: string;
  readonly totp_code: string;
}
interface MfaReenrolmentBody {
  readonly setup_token: string;
}
interface SetupLinkCheckBody {
  readonly setup_token: string;
}
interface MfaFirstEnrolmentBody {
  readonly setup_token: string;
  readonly password: string;
}

interface ProvisioningBody {
  readonly mfa_provisioning: { readonly otpauth_uri: string };
  readonly mfa_setup_token: string;
}

/**
 * The three pre-session operations that bring a staff identity to a credential and a proven second factor (S0.31): the credential
 * setup, the proof of the first code and the beginning of a re-enrolment. Each is a browser pre-session mutation of the Ops Portal
 * (`Origin` held to the Ops origin before the token is examined), limited in the `rate_limit_recovery` bucket under the purpose-qualified
 * digest of the token it presents, and answers `no-store`. **None issues a session or sets a cookie.** The body is validated against
 * the contract before a handler runs, so what arrives here has the contract's shape; the service judges the rest.
 *
 * Each states what it takes and gives in the application's own description (`staff-setup-schemas.ts`, `DescribeErrors`), which the
 * conformance check compares with the contract. Where the application is composed without what the service needs, the three fail
 * closed (`503`), and nothing answers as if a credential had been set.
 *
 * **The two checks of a link** (`checkStaffCredentialSetupLink`, `checkMfaReenrolmentLink`; the Product Owner's order of 6 December 2026) are
 * what the page of an e-mailed link asks when it opens, before it draws a form: `204` for a link that can be used now, the act's own one
 * `SETUP_GRANT_INVALID` for every other. Each is a read that changes nothing, held to the Ops origin like the act and limited under **the
 * act's own key** (the same purpose-qualified digest in the same bucket), so a check and the act it stands before share one budget.
 */
@Controller('auth/staff/setup')
export class StaffSetupController {
  constructor(
    @Optional()
    @Inject(STAFF_SETUP_SERVICE)
    private readonly service: StaffSetupService | undefined,
  ) {}

  @Post('credential')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ContractOperation('completeStaffCredentialSetup')
  @ApiBody({ schema: CREDENTIAL_SETUP_BODY })
  @ApiResponse({ status: 200, schema: CREDENTIAL_SETUP_RESULT, headers: NO_STORE_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.RateLimited,
    ErrorCode.SetupGrantInvalid,
    ErrorCode.ValidationFailed,
  )
  @Anonymous(setupTokenLimit('STAFF_CREDENTIAL_SETUP'), OPS_BROWSER)
  async completeCredentialSetup(
    @Body() body: CredentialSetupBody,
  ): Promise<
    | { authentication_ready: true; mfa_enrolment_required: false }
    | ({ authentication_ready: false; mfa_enrolment_required: true } & ProvisioningBody)
  > {
    const outcome = await this.#service().completeCredentialSetup({
      setupToken: body.setup_token,
      password: body.password,
    });
    if (outcome.authenticationReady) {
      return { authentication_ready: true, mfa_enrolment_required: false };
    }
    return {
      authentication_ready: false,
      mfa_enrolment_required: true,
      mfa_provisioning: { otpauth_uri: outcome.otpauthUri },
      mfa_setup_token: outcome.mfaSetupToken,
    };
  }

  @Post('credential/check')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ContractOperation('checkStaffCredentialSetupLink')
  @ApiBody({ schema: SETUP_LINK_CHECK_BODY })
  @ApiResponse({
    status: 204,
    description: 'The link can be used now. Nothing was changed or spent.',
    headers: NO_STORE_HEADERS,
  })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.RateLimited,
    ErrorCode.SetupGrantInvalid,
    ErrorCode.ValidationFailed,
  )
  @Anonymous(setupTokenLimit('STAFF_CREDENTIAL_SETUP'), OPS_BROWSER)
  async checkCredentialSetupLink(@Body() body: SetupLinkCheckBody): Promise<void> {
    await this.#service().checkCredentialSetupLink({ setupToken: body.setup_token });
  }

  @Post('mfa')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ContractOperation('completeMfaEnrolment')
  @ApiBody({ schema: MFA_ENROLMENT_BODY })
  @ApiResponse({ status: 200, schema: MFA_ENROLMENT_RESULT })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.MfaProofInvalid,
    ErrorCode.RateLimited,
    ErrorCode.SetupGrantInvalid,
    ErrorCode.ValidationFailed,
  )
  @Anonymous(setupTokenLimit('MFA_ENROLMENT'), OPS_BROWSER)
  async completeMfaEnrolment(
    @Body() body: MfaEnrolmentBody,
  ): Promise<{ authentication_ready: true }> {
    await this.#service().completeMfaEnrolment({
      setupToken: body.setup_token,
      totpCode: body.totp_code,
    });
    return { authentication_ready: true };
  }

  @Post('mfa/begin')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ContractOperation('beginMfaReenrolment')
  @ApiBody({ schema: MFA_REENROLMENT_BEGIN_BODY })
  @ApiResponse({ status: 200, schema: MFA_REENROLMENT_BEGUN, headers: NO_STORE_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.RateLimited,
    ErrorCode.SetupGrantInvalid,
    ErrorCode.ValidationFailed,
  )
  @Anonymous(setupTokenLimit('MFA_REENROLMENT'), OPS_BROWSER)
  async beginMfaReenrolment(@Body() body: MfaReenrolmentBody): Promise<ProvisioningBody> {
    const outcome = await this.#service().beginMfaReenrolment({ setupToken: body.setup_token });
    return {
      mfa_provisioning: { otpauth_uri: outcome.otpauthUri },
      mfa_setup_token: outcome.mfaSetupToken,
    };
  }

  @Post('mfa/begin/check')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ContractOperation('checkMfaReenrolmentLink')
  @ApiBody({ schema: SETUP_LINK_CHECK_BODY })
  @ApiResponse({
    status: 204,
    description: 'The link can be used now. Nothing was changed or spent.',
    headers: NO_STORE_HEADERS,
  })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.RateLimited,
    ErrorCode.SetupGrantInvalid,
    ErrorCode.ValidationFailed,
  )
  @Anonymous(setupTokenLimit('MFA_REENROLMENT'), OPS_BROWSER)
  async checkMfaReenrolmentLink(@Body() body: SetupLinkCheckBody): Promise<void> {
    await this.#service().checkMfaReenrolmentLink({ setupToken: body.setup_token });
  }

  /** D-09-22: the link to a first authenticator and the person's current password begin it; one bucket with its check, as a re-enrolment's. */
  @Post('authenticator/begin')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ContractOperation('beginMfaFirstEnrolment')
  @ApiBody({ schema: MFA_FIRST_ENROLMENT_BEGIN_BODY })
  @ApiResponse({ status: 200, schema: MFA_FIRST_ENROLMENT_BEGUN, headers: NO_STORE_HEADERS })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.InvalidCredentials,
    ErrorCode.RateLimited,
    ErrorCode.SetupGrantInvalid,
    ErrorCode.ValidationFailed,
  )
  @Anonymous(setupTokenLimit('MFA_FIRST_ENROLMENT'), OPS_BROWSER)
  async beginMfaFirstEnrolment(@Body() body: MfaFirstEnrolmentBody): Promise<ProvisioningBody> {
    const outcome = await this.#service().beginMfaFirstEnrolment({
      setupToken: body.setup_token,
      password: body.password,
    });
    return {
      mfa_provisioning: { otpauth_uri: outcome.otpauthUri },
      mfa_setup_token: outcome.mfaSetupToken,
    };
  }

  @Post('authenticator/check')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ContractOperation('checkMfaFirstEnrolmentLink')
  @ApiBody({ schema: SETUP_LINK_CHECK_BODY })
  @ApiResponse({
    status: 204,
    description: 'The link can be used now. Nothing was changed or spent.',
    headers: NO_STORE_HEADERS,
  })
  @DescribeErrors(
    ErrorCode.CsrfValidationFailed,
    ErrorCode.RateLimited,
    ErrorCode.SetupGrantInvalid,
    ErrorCode.ValidationFailed,
  )
  @Anonymous(setupTokenLimit('MFA_FIRST_ENROLMENT'), OPS_BROWSER)
  async checkMfaFirstEnrolmentLink(@Body() body: SetupLinkCheckBody): Promise<void> {
    await this.#service().checkMfaFirstEnrolmentLink({ setupToken: body.setup_token });
  }

  #service(): StaffSetupService {
    if (this.service === undefined) throw new StaffSetupUnavailableError();
    return this.service;
  }
}
