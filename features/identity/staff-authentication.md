# Staff authentication

> **Status:** ACTIVE SPECIFICATION — implementation status is stated separately
> **Version:** 0.23 (cleaned edition)
> **Date:** 4 October 2026
> **Owns:** how Ops, Senior Ops and Platform Admin authenticate, and the second factor privileged roles cannot sign in without
> **Governed by:** [PROJECT_MASTER_SPECIFICATION.md](../../PROJECT_MASTER_SPECIFICATION.md) §11.2, §37.2, §37.3, §30.3, and cross-cutting §35, §37.1, §38, §40, §42
> **Slice:** `SLICE-000`

## 1. What this is, and why

Melarc staff sign in with **email and password**. Senior Ops and Platform Admin additionally complete **MFA before privileged access** (§11.2, §37.2).

This exists as its own feature because **the second factor is a gate on obtaining a session at all**, for two of the three staff roles. §37.2 requires MFA *"before privileged access"*, and `MSC-DEC-228` reads that as **at sign-in**: a Senior Ops or Platform Admin user without a factor does not get a reduced session, they get none.

**The cost is carried by session controls, and there are now two of them.** Once issued, a privileged session stays privileged for its whole life — nothing re-challenges the user before a price correction at 16:00. `MSC-DEC-234` closed `OQ-071` by making both controls **per-tier**: a privileged session expires absolutely at **480 minutes** and after **15 minutes idle**. The idle figure is the one that matters here, because the exposure is an unattended browser rather than a long working day.

**Version 1 boundary.** This feature covers staff only. Riders and vendors authenticate differently and have their own features. It does not cover permission *content* — that is [permission-enforcement](permission-enforcement.md) — nor recovery, which is [credential-recovery](credential-recovery.md).

## 2. Governing sections

| Section| What it governs here|
|---|---|
| §11.2| The confirmed authentication baseline — email/password, MFA for privileged roles|
| §37.2| The same policy restated as security policy, plus session policy|
| §37.3| Access boundaries — ordinary staff are restricted to authorized hubs|
| §37.1| **Deny by default.** No permission means refused, never permitted by framework default|
| §30.3| Staff lifecycle — credential setup, device and session management, permission-review history|
| **§30.8**| **Onboarding authority** — who creates a staff record and who approves it. Added 24 August: this feature stated an `active` record with a bundle as a precondition while citing no section that says how one comes to exist|
| §30.9| Suspension authority and its effect on in-progress work|
| §38| Audit obligations for authentication and privileged access|
| §40| Non-functional targets the login path must meet|


## 3. Surfaces and actors

| Surface| Actor| Can do| Gated by|
|---|---|---|---|
| Melarc Ops| Ops Staff| Sign in with email and password| —|
| Melarc Ops| Senior Ops| Sign in with email, password **and a second factor**| —|
| Melarc Ops| Platform Admin| Sign in with email, password **and a second factor**| —|
| Melarc Vendor| —| **N/A** — vendors use a shared credential, see [vendor-authentication](vendor-authentication.md)| —|
| Melarc Rider| —| **N/A** — riders use phone and PIN, see [rider-authentication](rider-authentication.md)| —|

**Three surfaces, three authentication models, and they never mix.** §37.3: *"Melarc Vendor is a simple customer portal, not a SaaS tenant workspace."* A staff member does not sign into the Vendor portal with staff credentials to "check something" — that path does not exist.

## 4. Preconditions

- The staff record exists, is **active**, and has an assigned permission bundle (§30.3).
- **The identity is authentication-ready**: a credential has been established by the employee through a `SetupGrant`, and — for Senior Ops or Platform Admin — an **`ACTIVE` `MfaFactor`** exists.
- **Being approved is not being able to sign in.** An `ACTIVE` identity that has not completed setup grants **zero authenticated access**, and no session may be issued against it. **Reaching that state has been possible since 24 August and was not before** — no operation created a staff identity and none granted a bundle, so this precondition named a state the product could not produce. It is reached through §30.8's maker-checker: `createStaffIdentity` then `approveStaffIdentity` by a different actor, or by the maker when the maker is a Platform Admin ([state-machines.md](../../contracts/state-machines.md) §13.3, `MSC-DEC-247`). A `PENDING_APPROVAL` record **fails this precondition** and no session is issued against it.
- The staff member has a **verified work email** — it is also the recovery channel (§37.2). **Version 1 has no separate email-verification lifecycle or state, by decision**: the address is accurate because the authorised create-and-approve process established it — the maker entered it and the independent approver passed it at §30.8 approval — and every setup grant, recovery link and re-enrolment link goes to it and nowhere else. **No verification state of any name exists and no criterion tests one**, and a failed delivery is a delivery and recovery outcome, not an identity state. This feature specifies no further verification. **The address is compared in its canonical form** ([domain-model.md](../../contracts/domain-model.md) §6.8).
- For Senior Ops and Platform Admin, an **`ACTIVE` `MfaFactor`** exists — a **record that was proven**, not the `mfa_enrolled` boolean, which is now derived from it and is never accepted as evidence.

## 5. Behaviour

### 5.1 Normal path

1. **Staff submits email and password.** The server verifies against the stored credential.
2. **A session is established**, carrying the staff identity, the assigned bundle **snapshotted at issue**, and the authorized hub set (§37.3).
3. **For Ops Staff, work begins.** No further step.
4. **For Senior Ops and Platform Admin, no session is issued yet.** The response is **`202 Accepted` with an `MfaChallenge`** — a different status code from the Ops Staff `200`, and **no cookie of any kind is set**. It grants nothing and is not a partial session. One `200` returning either shape could not distinguish a session correctly withheld from one wrongly issued; two codes make **"no privileged Session before proven MFA"** a property a test asserts against the contract. It lives for `authentication_challenge_ttl_minutes` (**5**, `MSC-DEC-268`), survives up to `mfa_max_attempts` wrong codes and then becomes permanently unusable — `CHALLENGE_EXPIRED` and `CHALLENGE_UNUSABLE` are separate codes because they tell the user different things: **start again, versus this one is finished.** **The same `202` is the answer when the identity holds no `ACTIVE` factor**: the password step says nothing about the factor, and the second step ends in `MFA_ENROLMENT_REQUIRED` (§5.3).
5. **Presenting a valid factor issues the session**, already privileged to whatever the bundle allows. **A person who asks for it (§5.8) is also given a trusted browser**: a credential that, for the next seven days and for this browser alone, stands in for the code of step 4.
6. **The session arrives as an `HttpOnly` `melarc_session` cookie**, with a readable `melarc_csrf` cookie alongside it; unsafe requests echo it in `X-CSRF-Token` or fail with `CSRF_VALIDATION_FAILED`. **Senior Ops and Platform Admin, and no other bundle, are `Privileged`-tier for session lifetime and idle timeout** — 480 and 15 minutes, not the standard figures. **Fleet Manager and Finance/Reconciliation are standard tier**: 720 minutes absolute, 30 idle and no mandatory second factor ([settings.md](../../contracts/settings.md) §7.5). **Both cookies are browser-session cookies**, with no `Max-Age` and no `Expires`: the server's absolute and idle timeouts decide whether a session is valid ([SECURITY_DESIGN.md](../../architecture/SECURITY_DESIGN.md) §13.2). **The trusted-browser cookie of §5.8 is the one persistent cookie of the staff sign-in**, and it is not a session: it is read at the password step and by nothing else.

### 5.2 The reading behind this, and the one it replaced

§37.2's *"complete MFA before privileged access"* supports two readings, and `MSC-DEC-227` chose the other one first: **session elevation**, where a user signs in freely and presents a factor at the moment of each privileged action.

**The Product Owner overturned it on 21 August**. MFA gates the login for those roles.

**What that trades away, recorded so nobody rediscovers it as a bug.** Elevation bound the second factor to the moment of risk. Without it, a Senior Ops user who signs in at 07:00 holds privileged authority in an unattended browser until the session ends.

**`MSC-DEC-234` bounds that exposure at 15 minutes rather than removing it.** The reversal is still a reversal: nothing re-challenges a present, working user. What changed is that an **absent** one is no longer the same case as a working one. `session_lifetime_minutes` alone could not tell them apart, which is why tuning it forced a choice between interrupting active officers and leaving abandoned browsers live — and why the answer was a second key rather than a smaller number.

### 5.3 Exception paths

| Path| Behaviour| Error code|
|---|---|---|
| Wrong password| Refused. Counts toward the lockout (§5.5)| `INVALID_CREDENTIALS`|
| Fifth consecutive wrong password| The credential is locked for `signin_lockout_minutes`. **Nobody is told**: sign-in during the lock is answered exactly as a wrong password, the correct password included — it is not verified and does not extend the lock| `INVALID_CREDENTIALS`|
| Unknown, `PENDING_APPROVAL`, `REJECTED`, `SUSPENDED` or `OFFBOARDED` identity, or one with no credential yet| Refused. **Indistinguishable from a wrong password** on the sign-in surface, in content and in timing. Counts nothing and locks nothing| `INVALID_CREDENTIALS`|
| Senior Ops or Platform Admin with the correct password| **Not a refusal**, **whether or not the identity holds an `ACTIVE` factor.** `202` with an `MfaChallenge`, no session and no cookie. The catalogue calls this outcome `MFA_REQUIRED`; it is a sign-in challenge and is never returned from a business operation| `MFA_REQUIRED` *(the challenge)*|
| Senior Ops or Platform Admin with the correct password and **no `ACTIVE` factor**, at the second step| **`403`.** No session and no cookie; the identity cannot hold a session until a factor is proven. **The attempt is not a wrong code and does not count toward the lockout** (§5.5)| `MFA_ENROLMENT_REQUIRED`|
| Wrong MFA code| Refused. Counts once against the challenge (`mfa_max_attempts`) **and** once toward the identity's lockout count| `MFA_PROOF_INVALID`|
| A further code on a challenge that already holds three wrong ones, or a challenge already consumed, superseded or unknown| **This challenge is finished.** It accepts nothing further, the correct code included| `CHALLENGE_UNUSABLE`|
| Challenge older than `authentication_challenge_ttl_minutes`| **Start again**| `CHALLENGE_EXPIRED`|
| Lock reached while the caller holds a live challenge| The password was proved, so the caller is told| `CREDENTIAL_LOCKED`|
| A challenge id presented to a business operation| It is not a session, so there is no session| `SESSION_INVALID`|
| Key not held, or the key's surface does not serve the operation| Refused before any record is considered| `PERMISSION_DENIED`|
| Key held, tier too low (a privileged bundle approved **or rejected** by Senior Ops)| Refused| `INSUFFICIENT_AUTHORITY`|
| An existing record outside the actor's hubs (§37.3)| Refused, and the staff member **is told** why — authenticated staff may know a record exists elsewhere| `HUB_SCOPE_VIOLATION`|
| No such record| Refused| `NOT_FOUND`|
| Senior Ops or Platform Admin with the correct password **and a valid trusted-browser credential** (§5.8)| Not a challenge: `200` and the privileged session, exactly the one a proven code would issue (480 minutes, 15 idle). The second factor is skipped and nothing else is; a wrong password with the same credential is `INVALID_CREDENTIALS` as any other| —|
| Senior Ops or Platform Admin with the correct password and a trusted-browser credential that is **unknown, expired, revoked, another identity's, or bound to an authenticator or a password that has since been replaced**| The credential is ignored, without a word and without a cookie: the answer is the ordinary `202` challenge, indistinguishable from the answer to a browser that holds none| `MFA_REQUIRED` *(the challenge)*|
| Rate limit exceeded| Refused first, before any factor is verified or counted — sign-in has its own bucket (`rate_limit_staff_signin`, keyed on the email the request carries, whether or not it matches a staff identity), and an authenticated staff session's API ceiling is **moderate** so that a busy hub's intake is not throttled| `RATE_LIMITED`|
| Password shorter than 12 or longer than 128 characters at setup or recovery; a sign-in password longer than 128| Refused by the schema. The message names the field and **never the value**| `VALIDATION_FAILED`|

**`CODE_EXPIRED` and `ATTEMPTS_EXHAUSTED` are not in this table, and an earlier version put them here.** Both belong to the doorstep handshake (`verifyHandshake`); the catalogue says so and no staff operation declares either.

### 5.4 What this feature must never do

- **Never distinguish "no such account" from "wrong password" on the sign-in surface.** Both return `INVALID_CREDENTIALS`. A distinct message confirms which email addresses are real staff — and Melarc staff emails follow a predictable pattern.
- **Never test a role name.** §11.1 and §11.1, `MSC-DEC-133`: authorization checks a **held permission**. `user.role == "SENIOR_OPS"` is wrong however correct its outcome, because changing a bundle's contents is configuration and must never require a code change.
- **Never resolve the bundle at read time.** The session snapshots it at issue, matching the audit rule at [audit.md](../../contracts/audit.md) §3 — resolving live would show today's authority against yesterday's action.
- **Never treat the MFA challenge as a session.** It grants nothing, carries no authority, and is single-use. A partial session issued before the factor is presented would defeat the gate entirely.
- **Never log a password, an MFA code, or a session token** — §20.4's rule for OTPs applies identically. Audit records that authentication occurred, never the material.
- **Never grant cross-hub access by default.** §37.3 restricts ordinary staff to authorized hubs; cross-hub is Platform Admin and approved HQ roles, **and it is audited**.
- **Never let a trusted browser stand in for the password, or mint another trusted browser.** It replaces the code of the second step and nothing else, and it is issued only in the transaction that accepts a code: a session that was itself issued through a trusted browser never offers to trust one, so the seven days are absolute and cannot be renewed by signing in again with the credential.
- **Never read the trusted-browser credential anywhere but the password step and the person's own list.** It is not a session credential, it is sent only to the sign-in routes (`Path=/api/v1/auth/staff`), and no business operation looks at it.

### 5.5 Lockout, credential strength and the order of checks

`MSC-DEC-431`, written at [SECURITY_DESIGN.md](../../architecture/SECURITY_DESIGN.md) §13.4a and §13.4b. **The values were always set; the mechanism and the rule for what counts were not.**

- **Credential strength.** A staff password, and the bootstrap administrator's password, is **12 to 128 characters, spaces permitted, with no composition rule** — no mandatory case, digit or symbol — counted in code points **both as sent and after NFKC normalisation, and both must hold** (SECURITY_DESIGN.md §13.4a). The bound is a constant of the contract, not a setting. Sign-in itself has a ceiling of 128 and no floor, so a short guess is simply a wrong password.
- **The order.** The schema; then the identity is resolved (an unknown, ineligible or credential-less one gets a dummy hash verification and `INVALID_CREDENTIALS`); then, if the credential is locked, the answer is `INVALID_CREDENTIALS` **after one dummy hash verification whose result is discarded**, so a locked answer is no faster than a wrong one; then the password. **A failure counts only once the request has reached the password**, which for staff has no earlier gate.
- **The lock.** The fifth consecutive failure sets `locked_until` fifteen minutes ahead. A request inside the lock is neither verified nor counted and does not extend it. At the first attempt after it the count is zero. The count also resets on a complete sign-in and when a credential is set or recovered — `completeStaffCredentialSetup` and `completeCredentialRecovery`.
- **Silent at the password, announced at the second factor.** A caller who has proved nothing cannot be told a lock exists: that would let anyone learn which addresses are real staff by locking one. A Senior Ops or Platform Admin who holds a live MFA challenge **has** proved the password, so is told `CREDENTIAL_LOCKED`.
- **One count for the password and the code.** `mfa_max_attempts` limits a **challenge** to three wrong codes; each wrong code also adds one to the identity's count, so a thief who knows the password cannot guess codes across fresh challenges. **A completion that finds no `ACTIVE` factor is not a wrong code**: it answers `MFA_ENROLMENT_REQUIRED` and adds nothing to either count.
- **A lock ends no session, changes no status and blocks no recovery.** There is no administrator unlock: recovery completion clears it, and otherwise it ends by itself. The count and the lock are **not part of the identity's version**, so a failed sign-in never moves an approver's `ETag`.

### 5.6 Reads and versions — how an approver finds the record and its version

The maker learns the new identity's id from the creation response. **The approver (a different person, or the maker when the maker is a Platform Admin) finds it with `listStaffIdentities` and reads `getStaffIdentity`**; each staff-targeted mutation takes its `If-Match` from that read, and a stale version is `STATE_CONFLICT`. Both reads are gated by `staff.read`, which **Ops Staff do not hold** — so the maker, who may be Ops Staff, cannot read the record back, and that is deliberate. `proposeBundleChange` takes its `ETag` from the same read, and `SLICE-009` builds it.

**The maker chooses the bundle from a read, not from a list the screen carries**. `listAssignableStaffRoleBundles` returns to any holder of `permission.assignable_bundle.read` (`MSC-DEC-443` — Ops Staff, Senior Ops and Platform Admin, the bundles that hold `staff.identity.create`), at any hub, only the staff bundles currently valid for assignment to human staff — each with its identifier, its display name and whether a Platform Admin must approve the assignment, **never its permissions or its holders**. The key is global configuration with no hub scope, it does not itself permit creation, assignment or approval, and `createStaffIdentity` stays gated by `staff.identity.create`. **Choosing a privileged bundle grants nothing**: the profile is created `PENDING_APPROVAL` and a Platform Admin must approve a privileged target. `createStaffIdentity` validates the id itself, and one that names no assignable bundle is `VALIDATION_FAILED` — **validation inside the signed §13.3 `→ PENDING_APPROVAL` row**, which already requires a bundle to be named and already carries that code, and which the Product Owner confirmed this does not amend.

### 5.7 Rejecting a pending profile

Rejection is the second outcome of `approveStaffIdentity` (`approved: false`) — the same call, the same version check and the same maker-checker rule (Product decision, 6 October 2026). **A reason is mandatory**: a `reason_code` of the staff-profile-rejection domain ([domain-model.md](../../contracts/domain-model.md) §3.9), `REASON_REQUIRED` when empty and `REASON_NOT_ACTIVE` when it is unknown, retired or from another domain. **The rejecting approver is not the maker, unless the approver is a Platform Admin** (`SELF_APPROVAL_FORBIDDEN` for anyone else; Product decision, 25 October 2026), and **a profile that carries a privileged bundle is rejected only by a Platform Admin, the maker included**: a Senior Ops caller is `INSUFFICIENT_AUTHORITY` and an Ops Staff caller `PERMISSION_DENIED`. Rejection is terminal and **releases the work email**, so a new profile may use the address (`AC-SLICE-000-122`).

### 5.8 Trusted browser — "remember this browser"

**The Product Owner's instruction of 25 October 2026**, answered by three decisions in the same session: *remember me* means a **trusted browser that skips the authenticator step**; it lasts **seven days, absolutely**; and it is offered to **Senior Ops and Platform Admin**, the two bundles that sign in with a second factor. Each person manages their own trusted browsers, and a Platform Admin can remove another person's. It changes no other rule of this feature: the password is still asked at every sign-in, the lockout still counts, the session is still 480 minutes and 15 idle, and an Ops Staff sign-in is not touched at all.

**What it is.** A `TrustedBrowser` ([domain-model.md](../../contracts/domain-model.md) §6.8): an opaque random secret, stored only as a hash, delivered once as the cookie `melarc_trusted_browser` (`HttpOnly; Secure; SameSite=Lax; Path=/api/v1/auth/staff; Max-Age=604800`, host-only), and bound to **the authenticator that was proved and to the password that was proved** (the `ACTIVE` factor and the credential generation at issue).

**How it is made.** The code step offers a choice, *Remember this browser for 7 days*, unchecked. `completeStaffMfaSignIn` takes `trust_browser: true`; if, and only if, the code is accepted and the session is issued, the same transaction records the trusted browser and the answer sets the cookie. A refused code, an expired challenge and a lock issue nothing. The seven comes from the contract and not from the browser: the challenge the password step returns says how many days the choice would last (`trusted_browser_days`), so the screen never hard-codes it. A person holds **at most five** trusted browsers: issuing a sixth removes the oldest (`REPLACED`).

**How it is used.** At `staffSignIn`, after the password is proved and only then, a privileged identity whose browser presents a valid trusted-browser credential is answered `200` and the session, with no challenge. The credential is valid when, judged on the database's clock after its own row is locked and under the identity's lock, it is not revoked, `now < expires_at`, the identity is `ACTIVE` and unlocked, its `ACTIVE` factor is the one the credential was issued for, and its credential generation is the one it was issued for. Every other case is the ordinary `202`, and an invalid credential is never mentioned. Using it records when (`last_used_at`) and nothing else: **it does not move `expires_at`**.

**What ends it.** Seven days; the person removing it; a Platform Admin removing the person's; a reset of the authenticator or a new one enrolled (the factor is no longer the one it was issued for, and `resetStaffMfa` also removes the person's trusted browsers in its own transaction); a new password (the generation moved); an identity that is no longer `ACTIVE`. Signing out does **not** end it, which is the point of it. **A task that suspends or offboards a person must end their trusted browsers in the transaction that changes the status**, with a cause it adds to the closed list, so that a reactivation inside the seven days does not bring one back; that is owed to that task, with an acceptance criterion of its own, and is not met by anything built today (the audit of 26 October 2026, decision 7).

**Managing it.** *The person:* `listTrustedBrowsers` lists their own valid ones (a short description such as "Chrome on Windows", when it was added, when it was last used, when it ends, and which one is the browser asking) and `revokeTrustedBrowser` removes one, clearing the cookie if it is the browser asking. *The administrator:* `listStaffTrustedBrowsers` and `revokeStaffTrustedBrowsers` (`staff.session.revoke` at tier `P`, with a reason of the session-revocation domain) list and remove **all** of another person's. Each removal is audited, and the administrator's is enhanced. **The removal takes an `Idempotency-Key`**: "all the valid browsers" is not a fixed set, so repeating it under a new key removes a browser the person was remembered on in between, while a retry under the same key replays the first count and removes nothing issued since. **A removal ends what exists and is not a ban**: a person who proves a code afterwards is remembered again if they ask. **The administrator's list of another person's browsers is an authorised cross-hub read** and is audited as such when the person belongs to a hub other than the caller's own ([audit.md](../../contracts/audit.md) §5.4).

**What it must never do.** Skip the password; survive a reset of the authenticator or a new password; be renewed by use; be created by a session that did not prove a code; be offered to or read for an Ops Staff sign-in; be visible in a body, a log, an audit event or a query cache after the response that set it; or let a lock, a rate limit or a refusal of the password behave differently because the cookie is present.

### 5.9 A Platform Admin who works the floor

**Product Owner, 6 November 2026.** A Platform Admin who works the floor of a hub **should be given that hub as its primary hub**, so that its reads there are its own hub's and are not recorded as hub crossings (the rule is [audit.md](../../contracts/audit.md) §5.4's, `AC-SLICE-000-128`, and is unchanged). This is data and not code: the profile form's *Primary hub* (`primary_hub_id` of `createStaffIdentity`) carries it, a profile is made and approved as any profile is ([permissions.md](../../contracts/permissions.md) section 6), and nothing in the system chooses it. The seeded bootstrap Platform Admin keeps no primary hub, so that every read it makes stays under test as a read of a foreign hub.

## 6. Entities — *pointer*

| Entity| Where|
|---|---|
| `StaffIdentity`, `HubAssignment`| [domain-model.md](../../contracts/domain-model.md) **§6.8** — now in field detail|
| `RoleBundle`, `Permission`| §6.9 cross-cutting — named and scoped, field detail deferred|
| `Session`| **Added at §6.8 on 20 August.** It had been named nowhere|

**Closed on 20 August.** `domain-model.md` §6.8 now carries the identity set in field detail, including the `Session` entity that had been named nowhere.

**`Session` was the real omission, and it is now modelled.** It is at [domain-model.md](../../contracts/domain-model.md) §6.8 with a machine at [state-machines.md](../../contracts/state-machines.md) §13.

## 7. States — *pointer*

[state-machines.md](../../contracts/state-machines.md) **§13 `Session`** — `ACTIVE` → `TERMINATED`, added on 20 August with a third state and reduced to two by `MSC-DEC-228`, which withdrew elevation. **Approved 21 August** by `MSC-DEC-227`, which extended `MSC-DEC-200`'s sign-off scope; **its `→ ACTIVE` row's failure cell was amended at `MSC-DEC-434` and re-signed by the Product Owner at `MSC-DEC-438`**.

## 8. Permissions — *pointer*

[permissions.md](../../contracts/permissions.md) §7. **This feature consumes the model rather than defining it.** Note `permission.read` is **Platform Admin only** and must never surface on a vendor or rider screen (§11.1, §11.3, `MSC-DEC-134`).

## 9. Settings — *pointer*

| Key| Status|
|---|---|
| `signin_max_attempts`| [settings.md](../../contracts/settings.md) §7.5 — **5**. The fifth consecutive wrong password locks the credential, **silently** at the password step (§5.5)|
| `signin_lockout_minutes`| §7.5 — **15**|
| `mfa_max_attempts`| §7.5 — **3**, counted **per challenge**, and each wrong code also adds one to the identity's lockout count. Deliberately **lower** than `signin_max_attempts`: a user at this step has already proved the password, so a wrong code is more suspicious than a wrong password|
| `session_lifetime_minutes`| §7.5 — **480 minutes** for Senior Ops and Platform Admin; per-tier since `MSC-DEC-234`|
| `session_idle_timeout_minutes`| §7.5 — **15 minutes** privileged. Added by `MSC-DEC-234`; **this is the control on unattended-browser exposure**, not the absolute lifetime|
| the seven days of a trusted browser| **Not a setting, deliberately** ([settings.md](../../contracts/settings.md) §7.5): a constant of the contract, as the length of a password is. The project has no way to add a setting to a database that was seeded before the key existed, and a missing setting is a `503` at the sign-in of the two roles that need it|

## 10. Errors — *pointer*

[errors-and-enums.md](../../contracts/errors-and-enums.md) — `INVALID_CREDENTIALS`, `MFA_PROOF_INVALID`, `CHALLENGE_EXPIRED`, `CHALLENGE_UNUSABLE`, `CREDENTIAL_LOCKED`, `RATE_LIMITED`, `SESSION_INVALID`, `PERMISSION_DENIED`, `INSUFFICIENT_AUTHORITY`, `HUB_SCOPE_VIOLATION`, `NOT_FOUND`, `SELF_APPROVAL_FORBIDDEN`, `STATE_CONFLICT`, `VALIDATION_FAILED`, `REASON_REQUIRED`, `REASON_NOT_ACTIVE`, `WORK_EMAIL_IN_USE`, `SETUP_GRANT_INVALID`, `MFA_ENROLMENT_REQUIRED`, `CREDENTIAL_DELIVERY_FAILED` and `CSRF_VALIDATION_FAILED`. **`MFA_REQUIRED` names the sign-in challenge and is never returned from a business operation.** **`ATTEMPTS_EXHAUSTED` and `CODE_EXPIRED` are handshake codes** — this section said `ATTEMPTS_EXHAUSTED` *now serves both the handshake and sign-in*, which the catalogue and the contract deny. **`DEVICE_NOT_REGISTERED` was listed here and was withdrawn on 27 August** as a dead synonym of `DEVICE_NOT_ENROLLED` — and it had no business on a **staff** feature in the first place, which returns no device code at all.

## 11. Audit events — *pointer*

[audit.md](../../contracts/audit.md) §5.4 — the **`auth` family**. `auth.session.issued`, `auth.session.failed`, `auth.session.superseded`, `auth.session.terminated`; **`auth.mfa.completed`**, `auth.mfa.failed`; `auth.lockout.applied`; `auth.device.registered`, `auth.device.revoked`; `auth.credential.changed`. **`auth.session.failed` records the precise cause while the response stays undifferentiated** — otherwise nobody can tell a typo from an attack. **Also `auth.setup_grant.issued`, `auth.setup_grant.consumed`, `auth.mfa.enrolled`, `auth.mfa.reset`, `auth.bootstrap.resumed`, `auth.session.authority_revoked` and `auth.csrf.rejected`, and, for §5.8, `auth.trusted_browser.issued`, `auth.trusted_browser.revoked` and `auth.trusted_browser.admin_revoked`** (a sign-in that skipped the code is `auth.session.issued` with the fact `second_factor` `TRUSTED_BROWSER`). The cause on `auth.session.failed` is one of a closed set the catalogue names — `UNKNOWN_PRINCIPAL`, `INELIGIBLE_PRINCIPAL`, `WRONG_PASSWORD`, `WRONG_MFA_CODE`, `LOCKED_OUT`, `CHALLENGE_EXPIRED`, `CHALLENGE_UNUSABLE`, `MFA_ENROLMENT_REQUIRED` for staff — and **never a password, a code or a token**.

**This section cited `auth.mfa.elevated` until 23 August — an event that no longer exists.** `MSC-DEC-228` withdrew elevation on 21 August and `audit.md` renamed the code to `auth.mfa.completed`, which records a second factor accepted **at sign-in**. The stale name survived because a suffix-abbreviated list is not checkable: nothing could compare it to the catalogue.

**Every identifier is spelled in full.** The suffix form — `` `.dispatched` `` after `` `pickup.manifest.created` `` — is not a resolvable identifier: no check can verify it, and it still reads correctly after the code it points at is renamed.

## 12. API operations — *pointer*

[openapi.yaml](../../contracts/openapi.yaml) — `staffSignIn`, `completeStaffMfaSignIn`, `getCurrentSession`, `signOut`, `revokeSession`. **The `Session` schema carries no token and no bundle contents.** It carries one read-only `permissions` list — the permission keys the session holds, from its snapshot, **keys only** — and the Ops menu is built from that list, never from a role name. The server stays authoritative: a key in the list is what the client may offer, and every request is still decided on the server.

**Establishment and re-enrolment:** `completeStaffCredentialSetup`, `completeMfaEnrolment`, `resetStaffMfa`, **`beginMfaReenrolment`** (R1), **`recoverStaffCredential`** (R1, split out of the former `performOpsRecovery`) and **`reissueStaffCredentialSetup`** (MED-10 audit remediation).

**Onboarding — creating and approving the identity:** **`createStaffIdentity`** (`staff.identity.create`) and **`approveStaffIdentity`** (`staff.identity.approve`), §30.8, **and `listAssignableStaffRoleBundles`** (`permission.assignable_bundle.read`, `MSC-DEC-439` and `MSC-DEC-443`) — the read that gives the maker's form its bundle choices. **Built in `SLICE-000`**: the script's first rows are made of them and `AC-SLICE-000-33` tests the creation. The maker supplies no credential, and the approver must be a different person unless the maker is a Platform Admin (`SELF_APPROVAL_FORBIDDEN` otherwise); approval issues the single `STAFF_CREDENTIAL_SETUP` grant described below.

**Reads (Gate PD-3R1, `PDA-47`):** `listStaffIdentities` and `getStaffIdentity` (`staff.read`) and `listSessions` — the reads every staff-targeted mutation takes its `If-Match` from and the revocation screen needs. `approveStaffIdentity`, `resetStaffMfa`, `reissueStaffCredentialSetup` and `recoverStaffCredential` each name `getStaffIdentity` as the source of their `ETag`; `proposeBundleChange` does too and belongs to `SLICE-009` with `approveBundleChange`, which this slice does not build.

**`reissueStaffCredentialSetup` closes the gap the other five leave open.** `approveStaffIdentity` issues exactly one `STAFF_CREDENTIAL_SETUP` grant, at the ordinary 30-minute lifetime; nothing before this operation could reach an `ACTIVE` identity whose grant expired before the employee acted on it, because `recoverStaffCredential` repairs a credential that already exists and this one does not. Senior Ops or Platform Admin re-issues it — the same `staff.identity.approve` authority exercised again, not a new permission — superseding any stale `PENDING` grant and delivering the fresh one to the same verified work email. **It refuses a bootstrap identity** (`STATE_CONFLICT`) however its credential stands: a fresh grant would go to an address nobody verified, and the bootstrap secret is the only way in for an administrator who has not yet set a password ([MIGRATION_AND_SEEDING.md](../../architecture/MIGRATION_AND_SEEDING.md) §3.3a).

**`MFA_ENROLMENT` is the only grant purpose that activates a factor**, whatever created the pending one. The contract accepted `BOOTSTRAP_SETUP` at `completeMfaEnrolment` until R1.2 — which would have left the **one grant with no expiry** able to install a factor at any later date.

**`beginMfaReenrolment` is the step the reset lifecycle was missing.** `resetStaffMfa` revoked the factor and issued a re-enrolment grant, and **nothing in the contract ever returned a new TOTP secret** — so a reset identity held an authorisation to re-enrol and no means of doing it. It provisions a `PENDING` factor and issues a short-lived `MFA_ENROLMENT` continuation grant; **only that second grant with a proven code activates anything**, so a reset authorisation can never stand in for possession of the new authenticator.

**Trusted browsers (§5.8):** `completeStaffMfaSignIn` takes `trust_browser`; `staffSignIn` reads the cookie; and four operations manage them: `listTrustedBrowsers` and `revokeTrustedBrowser` (the person's own: a session and no permission, as `signOut` is) and `listStaffTrustedBrowsers` and `revokeStaffTrustedBrowsers` (`staff.session.revoke`, tier `P`: the key and the tier of ending a staff session, because it ends the same kind of standing access).

**The browser session's raw credential travels only as `Set-Cookie`** — which is why staff sign-in needs no equivalent of the rider's `RiderSessionIssued`. The precise rule is that a raw credential never appears in an **ordinary Session resource representation**; rider issuance returns one **exactly once** because a native client has no `Set-Cookie` equivalent.

**Every unsafe request carries `X-CSRF-Token`, and the contract requires it structurally** — `csrfToken` is a security scheme composed with `browserSession`, not an optional parameter. An operation that omits it fails a mechanical check.

## 13. Acceptance criteria

### `AC-SLICE-000-01` — Ops staff sign in with email and password

```text
Given an active Ops Staff record with a verified work email,
When the user submits the correct email and password,
Then a session is established carrying the identity, the snapshotted bundle and the authorized hub set,
And no MFA step is required,
And the session grants no authority beyond the bundle's contents.
```

**Governs:** §11.2, §37.2 · **Surface:** Melarc Ops · **Test level:** API

### `AC-SLICE-000-02` — A privileged role cannot sign in without a second factor

```text
Given a Senior Ops user submitting a correct email and password from a browser that presents no valid trusted-browser credential,
When the sign-in is attempted,
Then no session is issued and no cookie is set,
And the response is 202 with an MFA challenge, the outcome the catalogue calls MFA_REQUIRED,
And the challenge grants no access to any operation,
And presenting a valid factor issues a session that is privileged immediately.
```

**Governs:** §37.2, §37.4 · **Surface:** Melarc Ops · **Test level:** API · **Code:** `MFA_REQUIRED`

### `AC-SLICE-000-03` — The challenge is single-use, short-lived and grants nothing

```text
Given a Senior Ops user holding an unconsumed MFA challenge,
When the challenge id is presented to any business operation,
Then it is refused with 401 SESSION_INVALID, because a challenge is not a session,
And when the correct factor is presented and the same challenge is presented again, the second attempt is refused with CHALLENGE_UNUSABLE,
And a challenge older than authentication_challenge_ttl_minutes is refused with CHALLENGE_EXPIRED.
```

**Governs:** §37.2, `MSC-DEC-228`, `MSC-DEC-268` · **Surface:** Melarc Ops · **Test level:** API · **Code:** `SESSION_INVALID`, `CHALLENGE_UNUSABLE`, `CHALLENGE_EXPIRED`

### `AC-SLICE-000-04` — Sign-in failure does not disclose account existence

```text
Given an email address that belongs to no staff record,
When a sign-in is attempted,
Then the response is INVALID_CREDENTIALS,
And a suspended identity, a pending, rejected or offboarded identity, an identity with no credential yet and a wrong password produce the identical response and timing,
And no response distinguishes which of them occurred.
```

**Governs:** §37.1, §37.7 · **Surface:** Melarc Ops · **Test level:** API · **Code:** `INVALID_CREDENTIALS`

### `AC-SLICE-000-05` — Authorization tests permissions, never role names

```text
Given a Senior Ops user with a live session, and a bundle that has had a permission removed or its scope or tier narrowed by the invalidation primitive (a seed or migration in this slice),
When the user's next request arrives,
Then every session issued from that bundle has been ended in the same transaction as the change, with AUTHORITY_CHANGED, and the request is refused with SESSION_INVALID,
And a session created after the change carries the reduced snapshot, so the action that permission gated is refused there with PERMISSION_DENIED,
And an addition or widening applies only to sessions issued afterwards, and a change to a name alone ends nothing,
And a mutation that checks its authority after the revocation does not proceed, while one already authorised may finish,
And the refusal required no code change to take effect,
And an addition or widening raises the bundle revision and ends no session, so every existing snapshot is retained, while a reduction raises the reduction floor and ends every session recorded below it,
And for the compiled Vendor or Rider policy that a release reduces, the minimum revision is raised and the active sessions below it are ended in one transaction, an instance running the older code then refuses issuance and every authenticated request of that type with the operational failure, reports itself not ready and terminates no session, a session below the floor that such an instance committed is refused SESSION_INVALID and terminated by a current instance at its next request, and a session of a newer revision than the instance is refused by that instance with the same failure and stays ACTIVE, with no compatibility exception,
And these races are held by the lock protocol of SECURITY_DESIGN 13.10a under the runtime login (an acceptance obligation of the task that builds them, run on real PostgreSQL),
And no code path anywhere tests the string SENIOR_OPS.
```

**Governs:** §11.1, `MSC-DEC-133`, [permission-enforcement.md](permission-enforcement.md) §5.5 · **Surface:** Melarc Ops · **Test level:** integration · **Code:** `PERMISSION_DENIED`, `SESSION_INVALID`

### `AC-SLICE-000-06` — The bundle is snapshotted at session issue

```text
Given a signed-in staff user,
When an administrator changes that user's bundle,
Then actions already audited retain the bundle held at the time,
And the audit record shows the historical bundle rather than the current one.
```

**Governs:** §11.1, [audit.md](../../contracts/audit.md) §3 · **Surface:** Melarc Ops · **Test level:** integration

### `AC-SLICE-000-07` — Ordinary staff cannot reach another hub, and are told why

```text
Given a Senior Ops user authorised for hub A who holds staff.read,
And one staff identity whose primary hub is A and another whose primary hub is B,
When the user reads each with getStaffIdentity and then reads an identifier that matches nothing,
Then the hub-A identity is returned,
And the hub-B identity is refused with HUB_SCOPE_VIOLATION, which says the record is outside the actor's hubs and returns none of its contents,
And the identifier that matches nothing is refused with NOT_FOUND,
And a user who does not hold staff.read is refused with PERMISSION_DENIED before either record is considered,
And listStaffIdentities returns only the hub-A identity.
```

**Governs:** §37.3, `MSC-DEC-432` · **Surface:** Melarc Ops · **Test level:** API · **Code:** `HUB_SCOPE_VIOLATION`, `NOT_FOUND`, `PERMISSION_DENIED`

### `AC-SLICE-000-32` — An approved privileged identity cannot sign in before MFA is proven

```text
Given a Senior Ops identity that is ACTIVE with its bundle assigned,
And whose password has been established through a setup grant,
And which has no ACTIVE MfaFactor (so that no trusted browser can be valid for it),
When the correct email and password are submitted,
Then the same 202 MFA challenge is returned as for an identity with an ACTIVE factor,
And no Session is created and no cookie is set,
And completing that challenge ends in MFA_ENROLMENT_REQUIRED (AC-SLICE-000-123),
And presenting no factor leaves the identity with zero authenticated access.
```

**Governs:** §37.2, `MSC-DEC-259` · **Surface:** Melarc Ops · **Test level:** integration

### `AC-SLICE-000-33` — The maker never supplies a credential

```text
Given a Senior Ops user creating a staff identity,
When the creation request includes a password or an mfa_enrolled value,
Then the request is rejected by the schema,
And the created identity has a null credential,
And a setup grant is issued to the verified work email on approval.
```

**Governs:** `MSC-DEC-259` · **Surface:** Melarc Ops · **Test level:** contract · **Code:** `VALIDATION_FAILED`

### `AC-SLICE-000-35` — A browser session expires on idle

```text
Given a privileged browser session with last_activity_at 16 minutes ago,
And session_idle_timeout_minutes of 15 for that tier,
When any authenticated request is made,
Then it is refused with 401 SESSION_INVALID,
And the session is terminated with EXPIRED,
And an equivalent rider session with no idle rule is unaffected.
```

**Governs:** `MSC-DEC-234`, `MSC-DEC-261` · **Surface:** backend · **Test level:** integration

### `AC-SLICE-000-77` — A fifth wrong password locks the credential and nobody is told

```text
Given an ACTIVE credentialed Ops Staff identity and signin_max_attempts of 5,
When five consecutive wrong passwords are submitted for it,
Then each is refused with INVALID_CREDENTIALS,
And the fifth sets locked_until to signin_lockout_minutes from now,
And a sixth request carrying the correct password is also INVALID_CREDENTIALS, is not verified and does not extend the lock,
And its status, body and timing class equal those of a wrong password on an unlocked identity,
And an email that matches no identity answers the same way and never locks,
And auth.lockout.applied is recorded once, naming the factor and locked_until and no credential, even when the failures race: concurrent wrong passwords at the limit set one lock and record one event.
```

**Governs:** `MSC-DEC-431`, §37.7 · **Surface:** Melarc Ops · **Test level:** API · **Code:** `INVALID_CREDENTIALS`

### `AC-SLICE-000-78` — A lock ends on its own and a correct sign-in resets the count

```text
Given an Ops Staff identity locked by five wrong passwords,
When signin_lockout_minutes have passed and the correct password is submitted,
Then the password is verified normally and a session is issued,
And the failed-attempt count is zero,
And four wrong passwords followed by the correct one never lock the identity,
And a lock that is in force does not end any live session of the identity.
```

**Governs:** `MSC-DEC-431` · **Surface:** Melarc Ops · **Test level:** integration

### `AC-SLICE-000-79` — A wrong MFA code is refused and counted twice

```text
Given a Senior Ops user holding a live MFA challenge after a correct password,
When a wrong code is submitted,
Then it is refused with MFA_PROOF_INVALID and no session is issued,
And it counts once against the challenge and once toward the identity's lockout count,
And after mfa_max_attempts wrong codes the challenge answers CHALLENGE_UNUSABLE to every code, the correct one included,
And a code already used within its window is refused with MFA_PROOF_INVALID.
```

**Governs:** `MSC-DEC-268`, `MSC-DEC-431` · **Surface:** Melarc Ops · **Test level:** API · **Code:** `MFA_PROOF_INVALID`, `CHALLENGE_UNUSABLE`

### `AC-SLICE-000-80` — A lock reached at the second factor is announced only to someone who proved the password

```text
Given a Senior Ops identity with four consecutive wrong passwords counted,
And a live MFA challenge obtained with the correct password,
When one wrong code is submitted and then the correct code on the same challenge,
Then the wrong code is refused with MFA_PROOF_INVALID and is the fifth failure, which sets the lock,
And the correct code is refused with CREDENTIAL_LOCKED, because the caller holds a live challenge and has proved the password,
And a new password sign-in for the identity answers INVALID_CREDENTIALS with no mention of a lock,
And no session is issued at any point.
```

**Governs:** `MSC-DEC-431` · **Surface:** Melarc Ops · **Test level:** API · **Code:** `CREDENTIAL_LOCKED`, `MFA_PROOF_INVALID`, `INVALID_CREDENTIALS`

### `AC-SLICE-000-81` — A rate-limited request is neither verified nor counted

```text
Given an Ops Staff identity and the staff sign-in limit of 10 a minute,
When more than ten sign-in requests for it arrive within the minute,
Then the excess requests are refused with RATE_LIMITED, and a correct password among them is not examined and no hash is computed for them,
And a request refused because no hash slot is free (SECURITY_DESIGN.md §13.4c) is answered the same way, verified by nothing and counted nowhere,
And a refused request adds nothing to the failed-attempt count, so only the fifth wrong password that was verified sets a lock,
And the limit is keyed on the canonical form of the email the request carries ([domain-model.md](../../contracts/domain-model.md) §6.8), whether or not it matches a staff identity, and not on the network address, so RATE_LIMITED never tells a caller that an address is real.
```

**Governs:** `MSC-DEC-224`, `MSC-DEC-371`, `MSC-DEC-431` · **Surface:** Melarc Ops · **Test level:** API · **Code:** `RATE_LIMITED`

### `AC-SLICE-000-82` — Signing out ends the session

```text
Given a signed-in principal with a live session,
When the principal calls signOut with the synchronizer token where the surface requires one,
Then the response is 204 and the session is terminated with SIGNED_OUT,
And the next request on that credential is refused with 401 SESSION_INVALID,
And auth.session.terminated records the reason and never the token,
And a second signOut on the same credential is refused with 401 SESSION_INVALID and changes nothing.
```

**Governs:** §37.2, `MSC-DEC-261` · **Surface:** Melarc Ops, Melarc Vendor, Melarc Rider · **Test level:** API · **Code:** `SESSION_INVALID`

### `AC-SLICE-000-83` — The current-session read returns no credential and no bundle contents

```text
Given a signed-in principal of each type,
When getCurrentSession is called,
Then the response names the principal, the authorised hub set, the expiry and, in a read-only permissions list, the permission keys the session holds from its snapshot,
And it contains no session token, no token hash, no CSRF value and nothing of a bundle beyond those keys,
And the Session schema has no property that could hold a token, a hash or a CSRF value, and its permissions list carries keys only.
```

**Governs:** `MSC-DEC-261`, §37.2 · **Surface:** Melarc Ops, Melarc Vendor, Melarc Rider · **Test level:** contract

### `AC-SLICE-000-84` — An unsafe request without the synchronizer token is refused and audited

```text
Given a signed-in browser session,
When an unsafe request carries the session cookie and no X-CSRF-Token, a token that does not match, or an Origin that is not allowed,
Then it is refused with CSRF_VALIDATION_FAILED and nothing changes,
And auth.csrf.rejected records the route and the principal and never the token,
And the same request with the correct token and Origin succeeds,
And a safe read needs no token.
```

**Governs:** `MSC-DEC-261`, `MSC-DEC-270` · **Surface:** Melarc Ops, Melarc Vendor · **Test level:** API · **Code:** `CSRF_VALIDATION_FAILED`

### `AC-SLICE-000-85` — A maker below the Platform Admin tier cannot approve, a Platform Admin can, and a bundle above the approver's tier needs a Platform Admin

```text
Given a Senior Ops user who created a staff identity in PENDING_APPROVAL,
When the same user calls approveStaffIdentity for it,
Then it is refused with SELF_APPROVAL_FORBIDDEN and the identity stays PENDING_APPROVAL,
And when a different Senior Ops user approves an identity whose role_bundle_id names a privileged bundle, it is refused with INSUFFICIENT_AUTHORITY,
And when a Platform Admin approves it, the identity becomes ACTIVE and exactly one STAFF_CREDENTIAL_SETUP grant is issued,
And a Platform Admin who created a staff identity approves it themselves, whatever its role_bundle_id: it becomes ACTIVE with that Platform Admin as both created_by and approved_by, exactly one STAFF_CREDENTIAL_SETUP grant is issued, and the audit event names the same identity twice,
And an Ops Staff user, who does not hold staff.identity.approve, is refused with PERMISSION_DENIED.
```

**Governs:** §30.8, [permissions.md](../../contracts/permissions.md) §6, `MSC-DEC-247`, `MSC-DEC-248` · **Surface:** Melarc Ops · **Test level:** API · **Code:** `SELF_APPROVAL_FORBIDDEN`, `INSUFFICIENT_AUTHORITY`, `PERMISSION_DENIED`

### `AC-SLICE-000-86` — An approver finds a pending identity and approves the version they read

```text
Given a staff identity created by one user and a different Senior Ops user at the same hub,
When the approver lists staff identities, reads the pending one with getStaffIdentity and calls approveStaffIdentity with that ETag in If-Match,
Then the identity is listed with its status PENDING_APPROVAL and the read returns an ETag,
And the approval succeeds,
And an approval carrying an ETag from before a later change is refused with STATE_CONFLICT,
And failed sign-in attempts against the identity do not change its ETag.
```

**Governs:** §30.8, `MSC-DEC-247`, `getStaffIdentity` in `openapi.yaml` · **Surface:** Melarc Ops · **Test level:** API · **Code:** `STATE_CONFLICT`

### `AC-SLICE-000-87` — A password outside 12 to 128 characters is refused, and nothing else is required

```text
Given a valid STAFF_CREDENTIAL_SETUP grant and a valid recovery token for a staff identity,
When the password is submitted at completeStaffCredentialSetup or completeCredentialRecovery as 11 characters, and as 129 characters,
Then each is refused by the schema with VALIDATION_FAILED, naming the field and never echoing the value, and the grant or token is not consumed,
And a 12-character password of lower-case letters only is accepted,
And a 128-character passphrase containing spaces is accepted,
And staffSignIn refuses a 129-character password at the schema, while a short wrong password at staffSignIn is INVALID_CREDENTIALS,
And four U+FB03 ligatures (4 code points as sent, 12 after NFKC) are refused by the schema, a value of 12 or more code points as sent that normalises below 12 is refused by the credential service with VALIDATION_FAILED, and a lone surrogate is refused without being echoed,
And at staffSignIn a password that passes the schema but expands past 128 after NFKC is answered INVALID_CREDENTIALS, is not hashed and is not counted.
```

**Governs:** `MSC-DEC-431`, `MSC-DEC-263` · **Surface:** Melarc Ops · **Test level:** contract · **Code:** `VALIDATION_FAILED`

### `AC-SLICE-000-88` — A setup grant is single-use, and two completions have one winner

```text
Given one STAFF_CREDENTIAL_SETUP grant,
When two completeStaffCredentialSetup requests carrying it arrive concurrently, and a third arrives after one has succeeded,
Then exactly one succeeds and sets the password,
And the others are refused with SETUP_GRANT_INVALID,
And an expired grant and a grant issued for another principal are refused with the same code,
And the winner's password is the one that verifies.
```

**Governs:** `MSC-DEC-259`, `MSC-DEC-267` · **Surface:** Melarc Ops · **Test level:** integration · **Code:** `SETUP_GRANT_INVALID`

### `AC-SLICE-000-89` — A lapsed setup grant is re-issued, and an identity that already has a credential is refused

```text
Given an ACTIVE staff identity whose STAFF_CREDENTIAL_SETUP grant expired unused,
When Senior Ops or Platform Admin calls reissueStaffCredentialSetup with a reason code and the ETag read with getStaffIdentity,
Then a fresh grant is queued for delivery to the identity's work email and an earlier pending grant is superseded and refused at completeStaffCredentialSetup with SETUP_GRANT_INVALID,
And an identity that already holds a credential is refused with STATE_CONFLICT,
And an empty reason_code is refused with REASON_REQUIRED,
And a Senior Ops caller for an identity whose bundle is privileged is refused with INSUFFICIENT_AUTHORITY.
```

**Governs:** `MSC-DEC-247`, `MSC-DEC-248` · **Surface:** Melarc Ops · **Test level:** API · **Code:** `STATE_CONFLICT`, `REASON_REQUIRED`, `INSUFFICIENT_AUTHORITY`

### `AC-SLICE-000-90` — An approval whose message cannot be queued rolls back, and a later provider failure does not

```text
Given a staff identity in PENDING_APPROVAL and a deployment whose email delivery channel is not available (no provider is configured),
When a different Senior Ops user calls approveStaffIdentity,
Then the answer is CREDENTIAL_DELIVERY_FAILED,
And the identity is still PENDING_APPROVAL, no grant and no delivery job exist and no auth.setup_grant.issued was recorded,
And once the channel is available, a second call succeeds in one transaction that records the approval, the grant (its hash only), the encrypted delivery job and the audit event, and issues exactly one grant,
And a provider that later rejects or times out the message changes none of that: the job retries the same link on the bounded schedule and then fails terminally, counted and alerted, and the approval stands with its grant redeemable until it expires and re-issuable by reissueStaffCredentialSetup,
And the raw token appears in no log, no audit event and no row other than the delivery job's encrypted payload.
```

**Governs:** [SECURITY_DESIGN.md](../../architecture/SECURITY_DESIGN.md) §13.9a, `MSC-DEC-247` · **Surface:** backend · **Test level:** integration · **Code:** `CREDENTIAL_DELIVERY_FAILED`

### `AC-SLICE-000-91` — A failed sign-in is audited with its precise cause and answers the same to everyone

```text
Given an unknown email, a wrong password, a suspended identity, a locked identity and a wrong MFA code,
When each is submitted,
Then the four password-step cases receive the one INVALID_CREDENTIALS answer and the code receives MFA_PROOF_INVALID,
And each writes auth.session.failed with the factor the request had reached and one cause from the catalogue's closed set — UNKNOWN_PRINCIPAL, INELIGIBLE_PRINCIPAL, WRONG_PASSWORD, LOCKED_OUT or WRONG_MFA_CODE,
And a privileged identity with no ACTIVE factor, stopped at the second step, writes auth.session.failed with the cause MFA_ENROLMENT_REQUIRED at the MFA_CODE factor, no auth.mfa.failed and no lockout count,
And no record holds a password, a code or a token.
```

**Governs:** §37.7, `MSC-DEC-431`, [audit.md](../../contracts/audit.md) §5.4 · **Surface:** Melarc Ops · **Test level:** API · **Code:** `INVALID_CREDENTIALS`, `MFA_PROOF_INVALID`

### `AC-SLICE-000-92` — The bootstrap secret is consumed when the password is set and can never start MFA enrolment

```text
Given one of the two seeded bootstrap Platform Admins, holding their own BOOTSTRAP_SETUP secret, no password and no factor,
When the secret is presented to completeMfaEnrolment before any password exists,
Then it is refused with SETUP_GRANT_INVALID because it is not an MFA_ENROLMENT grant, and the secret is not consumed,
And when the administrator calls completeStaffCredentialSetup with the secret and a valid password,
Then the password is established, the secret is consumed and a PENDING MfaFactor is provisioned with a separate MFA_ENROLMENT continuation grant,
And a second use of the bootstrap secret is refused with SETUP_GRANT_INVALID,
And presenting the continuation grant with a proven code makes the factor ACTIVE and the identity authentication-ready,
And auth.bootstrap.completed is written once for this identity, as an enhanced record,
And none of these operations issues a session.
```

**Governs:** `MSC-DEC-260`, `MSC-DEC-267`, `MSC-DEC-440`, [MIGRATION_AND_SEEDING.md](../../architecture/MIGRATION_AND_SEEDING.md) · **Surface:** Melarc Ops · **Test level:** integration · **Code:** `SETUP_GRANT_INVALID`

### `AC-SLICE-000-93` — An expired continuation grant is recovered by a provisioning mechanism no API operation or screen can invoke

```text
Given either bootstrap Platform Admin, who set a password and whose MFA_ENROLMENT continuation grant expired with the factor still PENDING,
When the provisioning-only resume command is run,
Then a fresh MFA_REENROLMENT authorisation is delivered through the controlled provisioning channel,
And exactly one enhanced audit record, auth.bootstrap.resumed, is written in the same transaction, by SYSTEM with a null actor and the reserved bootstrap actor as a named fact (reserved_system_actor_id), naming the identity, the path, the grant issued, the grants ended and the factors revoked, with a bounded, secret-free before and after of their states,
And the same record is written when the administrator lost the setup secret before a password existed (the unconsumed BOOTSTRAP_SETUP is superseded by a new one), and none is written for a resume that is refused,
And beginMfaReenrolment consumes it, supersedes the unusable PENDING factor and issues a new continuation grant,
And no session is granted, the password is neither reset nor revealed and BOOTSTRAP_SETUP is not resurrected,
And no API operation and no Ops Portal screen can invoke the command,
And once this identity holds an ACTIVE factor the command refuses for it (AC-SLICE-000-120).
```

**Governs:** `MSC-DEC-272`, `MSC-DEC-440`, [MIGRATION_AND_SEEDING.md](../../architecture/MIGRATION_AND_SEEDING.md) · **Surface:** backend · **Test level:** integration

### `AC-SLICE-000-94` — A wrong enrolment code leaves the factor PENDING

```text
Given a staff identity with a PENDING MfaFactor and a live MFA_ENROLMENT grant,
When completeMfaEnrolment is called with a wrong code,
Then it is refused with MFA_PROOF_INVALID, the factor stays PENDING and the grant is not consumed,
And a privileged sign-in for the identity still yields no session,
And a correct code on the same grant then makes the factor ACTIVE.
```

**Governs:** `MSC-DEC-262`, `MSC-DEC-267` · **Surface:** Melarc Ops · **Test level:** API · **Code:** `MFA_PROOF_INVALID`

### `AC-SLICE-000-115` — The creation screen offers the bundles the contract returns, and none of its own

```text
Given an Ops Staff user who holds staff.identity.create and permission.assignable_bundle.read and does not hold permission.read,
When the staff creation screen opens,
Then the bundle field offers exactly the bundles listAssignableStaffRoleBundles returns for that user, by name,
And each bundle in that response carries only its identifier, its display name and requires_platform_admin_approval,
And the Rider and Vendor bundles are never offered,
And the screen carries no bundle list of its own, so a bundle withdrawn from the response is gone from the field on the next load.
```

**Governs:** `MSC-DEC-439`, `MSC-DEC-443`, [permissions.md](../../contracts/permissions.md) §8 · **Surface:** Melarc Ops · **Test level:** e2e

### `AC-SLICE-000-116` — The bundle read needs its own key, and neither staff.identity.create nor permission.read substitutes

```text
Given a Platform Admin whose bundle has had permission.assignable_bundle.read removed by configuration and still holds staff.identity.create and permission.read,
When they call listAssignableStaffRoleBundles,
Then the answer is PERMISSION_DENIED and nothing is returned,
And an Ops Staff user, who holds permission.assignable_bundle.read and not permission.read, receives the list,
And a user whose bundle holds permission.assignable_bundle.read and not staff.identity.create receives the list and is refused createStaffIdentity with PERMISSION_DENIED,
And a Finance/Reconciliation user, who holds neither key, is refused with PERMISSION_DENIED,
And a request with no session is answered SESSION_INVALID.
```

**Governs:** `MSC-DEC-439`, `MSC-DEC-443`, `MSC-DEC-432` · **Surface:** Melarc Ops · **Test level:** API · **Code:** `PERMISSION_DENIED`, `SESSION_INVALID`

### `AC-SLICE-000-117` — Choosing a privileged bundle grants nothing, and the list reveals no authority

```text
Given the list marks the Senior Ops and Platform Admin bundles with requires_platform_admin_approval true,
When a Senior Ops maker creates a staff profile naming one of them from the list,
Then the profile is PENDING_APPROVAL, no session can be issued for it, and only a Platform Admin can approve it (the Senior Ops maker is not one, so it is another person),
And a different Senior Ops user, not the maker, who tries to approve it is refused with INSUFFICIENT_AUTHORITY,
And no response from the list carries a permission key, a permission count or the holder of any bundle,
And createStaffIdentity naming a Rider or Vendor bundle, which is not on the list, is refused with VALIDATION_FAILED.
```

**Governs:** `MSC-DEC-439`, `MSC-DEC-443`, `MSC-DEC-248`, `MSC-DEC-253` · **Surface:** Melarc Ops · **Test level:** API · **Code:** `INSUFFICIENT_AUTHORITY`, `VALIDATION_FAILED`

### `AC-SLICE-000-118` — The bootstrap is exactly two identities, and the first profile one makes either may approve

```text
Given an empty staff table and a provisioning run that names two distinct work emails,
When the seed runs and is then run a second time,
Then exactly two StaffIdentity records exist, each ACTIVE with a Platform Admin bundle, an explicit all-hub grant that is not inferred from the bundle's name, its own work email and its own single-use BOOTSTRAP_SETUP secret held only as a hash, and neither holds a password or an MFA factor,
And each records the reserved system actor as created_by and approved_by and writes staff.identity.created and staff.identity.approved as enhanced records,
And the second run creates nothing,
And once both administrators have completed the steps of AC-SLICE-000-92 and signed in, one creates a staff profile and approves it themselves with the version they read with getStaffIdentity, the profile becoming ACTIVE with that administrator as both created_by and approved_by,
And the other administrator finds a second profile the first one made with listStaffIdentities, reads its version with getStaffIdentity and approves it with that version,
And, in a separate environment that starts with an empty staff table, a run that names one email, three emails or the same email twice creates no identity and leaves the table empty.
```

**Governs:** `MSC-DEC-440`, `MSC-DEC-443`, [MIGRATION_AND_SEEDING.md](../../architecture/MIGRATION_AND_SEEDING.md) §3 · **Surface:** backend · **Test level:** integration · **Code:** none (the refusal and its Platform Admin exception are `AC-SLICE-000-85`)

### `AC-SLICE-000-122` — A pending profile is rejected by a different approver, at the tier its bundle needs, and its email is released

```text
Given a profile in PENDING_APPROVAL naming a privileged bundle and another naming a non-privileged bundle, both created by one user,
When a different Senior Ops user rejects the privileged one, and then rejects the other with a reason_code,
Then the first is refused with INSUFFICIENT_AUTHORITY and stays PENDING_APPROVAL,
And the second becomes REJECTED, terminal and still queryable, with approved_by naming the rejecting user,
And a Platform Admin rejects the privileged one, which becomes REJECTED, whether or not they made it,
And a maker below the Platform Admin tier who rejects their own profile is refused with SELF_APPROVAL_FORBIDDEN (a Platform Admin may reject theirs), an empty reason_code with REASON_REQUIRED and a retired, unknown or not-permitted-for-this-operation one with REASON_NOT_ACTIVE,
And an Ops Staff user is refused with PERMISSION_DENIED,
And a new profile naming a rejected profile's work email is accepted, while a profile that is not rejected still answers WORK_EMAIL_IN_USE.
```

**Governs:** §30.8, [state-machines.md](../../contracts/state-machines.md) §13.3 · **Surface:** Melarc Ops · **Test level:** API · **Code:** `INSUFFICIENT_AUTHORITY`, `SELF_APPROVAL_FORBIDDEN`, `REASON_REQUIRED`, `REASON_NOT_ACTIVE`, `PERMISSION_DENIED`, `WORK_EMAIL_IN_USE`

### `AC-SLICE-000-123` — A privileged identity with no ACTIVE factor reaches the second step and is stopped there

```text
Given a Senior Ops identity that is ACTIVE with an established password and no ACTIVE MfaFactor,
When the correct email and password are submitted at staffSignIn and the challenge it returns is completed at completeStaffMfaSignIn with any code,
Then staffSignIn answers 202 with an MfaChallenge, exactly as for an enrolled identity,
And completeStaffMfaSignIn answers 403 MFA_ENROLMENT_REQUIRED, a code that operation declares, and issues no session and no cookie,
And that attempt adds nothing to the identity's failed-attempt count, so any number of them lock nothing, and it is audited with the cause MFA_ENROLMENT_REQUIRED,
And the identity still cannot hold a session until a factor is proven.
```

**Governs:** [errors-and-enums.md](../../contracts/errors-and-enums.md) §4 and §5.8, [state-machines.md](../../contracts/state-machines.md) §13 · **Surface:** Melarc Ops · **Test level:** API · **Code:** `MFA_ENROLMENT_REQUIRED`

### `AC-SLICE-000-126` — A TOTP code is six digits, single-use and accepted one step either side

```text
Given a privileged identity with an ACTIVE MfaFactor,
When a code is presented at completeStaffMfaSignIn or at completeMfaEnrolment,
Then a value that is not exactly six decimal digits is refused by the schema with VALIDATION_FAILED,
And a code computed on the 30-second step with SHA-1 is accepted in the current step and one step either side of it,
And a code two steps away is refused with MFA_PROOF_INVALID,
And a code already used is refused again inside its window with MFA_PROOF_INVALID.
```

**Governs:** [SECURITY_DESIGN.md](../../architecture/SECURITY_DESIGN.md) §13.5 · **Surface:** Melarc Ops · **Test level:** contract · **Code:** `VALIDATION_FAILED`, `MFA_PROOF_INVALID`

### `AC-SLICE-000-127` — The session cookies carry no lifetime of their own and the vendor device credential lasts 400 days

```text
Given a successful Ops Portal sign-in and a successful Vendor PWA sign-in,
When the Set-Cookie fields of each response are inspected,
Then melarc_session and melarc_csrf carry the Secure attribute and neither Max-Age nor Expires,
And the session ends only by the absolute timeout, the idle timeout, sign-out or revocation,
And on the vendor sign-in melarc_vendor_device is set with Max-Age=34560000 and the Secure attribute, as the same credential the browser presented, which renews its lifetime without rotating its value or registering a browser,
And on the trusted HTTPS test origin, in each supported engine, the cookies are stored host-only with the Path, SameSite and HttpOnly attributes the contract declares for each, the session credential is rotated at sign-in, the cookies are sent on the protected next request, ended by sign-out with Max-Age=0 and by revocation, and clearing the session cookies never deletes melarc_vendor_device,
And a session cookie surviving browser restoration is not a signed-in session once the server has ended it, and the interface never promises that closing the browser signs the person out,
And the behaviour of each engine on plain http://127.0.0.1 is recorded as a diagnostic only, and an engine that is missing is reported blocked.
```

**Governs:** [SECURITY_DESIGN.md](../../architecture/SECURITY_DESIGN.md) §13.2 · **Surface:** Melarc Ops, Melarc Vendor · **Test level:** e2e. The Vendor PWA half is verified at API level until that client exists

### `AC-SLICE-000-129` — A work email has one canonical form

```text
Given a staff profile whose work email was entered as Ama.Mensah@Example.COM,
When the profile is read, another profile is created with ama.mensah@example.com, and a third with ama.mensah+ops@example.com,
Then the first is stored and displayed as entered,
And the second is refused with WORK_EMAIL_IN_USE, because both are the same address in canonical form,
And the third is accepted, because no dot or plus-tag folding is applied,
And a profile created with the padded, mixed-case address ` Kofi.Boateng@Example.COM ` is not refused by the schema and is judged by its canonical form,
And a value that is not an email address once it is canonicalised is refused with VALIDATION_FAILED,
And the staff sign-in rate limit counts sign-ins that spell the first address either way in one bucket.
```

**Governs:** [domain-model.md](../../contracts/domain-model.md) §6.8 · **Surface:** Melarc Ops · **Test level:** API · **Code:** `WORK_EMAIL_IN_USE`, `VALIDATION_FAILED`

### `AC-SLICE-000-133` — A proven code, asked to be remembered, issues a bounded trusted-browser credential

```text
Given a Senior Ops or Platform Admin user holding a live MFA challenge and an ACTIVE factor,
When completeStaffMfaSignIn is called with a correct code and trust_browser true,
Then the answer is 200 with the session cookies and also melarc_trusted_browser, set HttpOnly, Secure, SameSite=Lax, host-only, Path=/api/v1/auth/staff and Max-Age=604800,
And one TrustedBrowser row exists for the identity, holding only the hash of the credential, the ACTIVE factor and the credential generation at issue, and an expiry seven days after its creation,
And auth.trusted_browser.issued is written in the same transaction, naming no credential,
And a wrong code, an expired challenge, a locked credential and a trust_browser false issue no trusted browser and set no such cookie,
And the 202 challenge says how many days the choice lasts (trusted_browser_days: 7), and no response body contains the credential.
```

**Governs:** [staff-authentication.md](staff-authentication.md) §5.8, [SECURITY_DESIGN.md](../../architecture/SECURITY_DESIGN.md) §13.5a · **Surface:** Melarc Ops · **Test level:** API · **Code:** `MFA_PROOF_INVALID`, `CHALLENGE_EXPIRED`, `CREDENTIAL_LOCKED`

### `AC-SLICE-000-134` — A trusted browser skips the second factor and nothing else

```text
Given a Senior Ops or Platform Admin user and a browser holding a valid trusted-browser credential issued to them,
When the correct email and password are submitted at staffSignIn with that cookie,
Then the answer is 200 with the session cookies and no MFA challenge, and the session is privileged for its whole life with the privileged lifetimes (480 minutes, 15 idle),
And auth.session.issued records the fact second_factor TRUSTED_BROWSER, and last_used_at moves while expires_at does not,
And a wrong password with the same cookie is INVALID_CREDENTIALS, counted and locked exactly as without it, and a locked credential is INVALID_CREDENTIALS with the correct password,
And a cookie issued to another identity, or an unknown, expired or revoked one, gets the ordinary 202 challenge and no mention of the cookie, and so does one whose seven days end while the sign-in waits for the browser's row (it is judged on the clock after the wait),
And an Ops Staff sign-in presenting the cookie is answered as it always is and never reads it,
And the session so issued cannot create a trusted browser: no operation does but the acceptance of a code.
```

**Governs:** [staff-authentication.md](staff-authentication.md) §5.8 · **Surface:** Melarc Ops · **Test level:** API · **Code:** `INVALID_CREDENTIALS`

### `AC-SLICE-000-135` — A trusted browser ends when the thing it vouched for changes

```text
Given a valid trusted browser,
When seven days have passed on the database's clock, or the authenticator is reset or replaced, or the credential generation changes, or the identity stops being ACTIVE, or the person or a Platform Admin removes it,
Then the next sign-in with that cookie is the ordinary 202 challenge, whichever of those it was,
And the expiry is absolute: signing in through it any number of times never moves expires_at,
And a reset of the authenticator removes the person's trusted browsers in its own transaction and records why,
And an identity holds at most five valid trusted browsers: issuing a sixth removes the oldest, recorded as REPLACED.
```

**Governs:** [staff-authentication.md](staff-authentication.md) §5.8, [state-machines.md](../../contracts/state-machines.md) §23 · **Surface:** Melarc Ops · **Test level:** API

### `AC-SLICE-000-136` — A person lists and removes their own trusted browsers

```text
Given a Senior Ops or Platform Admin user with trusted browsers,
When they call listTrustedBrowsers,
Then they get their own valid ones, each with an identifier, a short description, when it was added, when it was last used, when it ends and whether it is the browser asking, and no credential, no hash and no other person's,
And revokeTrustedBrowser removes one of their own (204), clearing the cookie with Max-Age=0 when it is the browser asking, and removing it again, or one that is another person's, or one that does not exist, is NOT_FOUND,
And an Ops Staff user gets an empty list,
And each removal writes auth.trusted_browser.revoked with the cause SELF.
```

**Governs:** [staff-authentication.md](staff-authentication.md) §5.8 · **Surface:** Melarc Ops · **Test level:** API · **Code:** `NOT_FOUND`

### `AC-SLICE-000-137` — A Platform Admin removes another person's trusted browsers, with a reason

```text
Given a Platform Admin holding staff.session.revoke at tier P,
When they call listStaffTrustedBrowsers for another staff identity in their scope, they see its valid ones,
And when they call revokeStaffTrustedBrowsers with a reason of the session-revocation domain, every valid trusted browser of that identity is removed in one transaction under the identity's lock, and the answer says how many,
And a Senior Ops caller holds the key and not the tier and is INSUFFICIENT_AUTHORITY, a caller without the key is PERMISSION_DENIED, an identity outside the caller's scope is HUB_SCOPE_VIOLATION or NOT_FOUND, and a missing or unknown reason is REASON_REQUIRED or REASON_NOT_ACTIVE,
And the removal writes the enhanced auth.trusted_browser.admin_revoked with the reason and the count, and the person's next sign-in from each of those browsers is the ordinary 202 challenge,
And the removal takes an Idempotency-Key: a retry under the same key replays the first count and removes no browser issued since, the same key for another identity, reason or note is IDEMPOTENCY_KEY_CONFLICT, and a request that failed keeps no receipt,
And listing the browsers of a person of another hub than the caller's own writes one enhanced auth.hub_boundary.crossed naming that hub and the operation and nothing of the browsers, and a list inside the caller's own hub, of a person with no hub, or an empty one writes none.
```

**Governs:** [permissions.md](../../contracts/permissions.md) `staff.session.revoke` · **Surface:** Melarc Ops · **Test level:** API · **Code:** `IDEMPOTENCY_KEY_CONFLICT`, `INSUFFICIENT_AUTHORITY`, `PERMISSION_DENIED`, `REASON_REQUIRED`, `REASON_NOT_ACTIVE`

### `AC-SLICE-000-138` — The screens offer the choice, honour it and let the person manage it

```text
Given a Senior Ops or Platform Admin user at the code step of the Ops Portal,
When the screen is drawn, it offers "Remember this browser for 7 days" unchecked, the number being the one the challenge carried,
And when the person ticks it and signs in, the next sign-in from the same browser goes from the password straight to the landing,
And the page "Trusted browsers" lists this person's, marks the one in use and removes one on a confirmation, and an Ops Staff user is told plainly that the choice is for roles that use an authenticator,
And a Platform Admin's view of another person's profile shows how many trusted browsers they hold and offers one act, removing all of them, with a reason.
```

**Governs:** [surfaces/ops-portal.md](../../surfaces/ops-portal.md) section 7 · **Surface:** Melarc Ops · **Test level:** e2e

### `AC-SLICE-000-139` — The credential is never kept where it can be read

```text
Given any trusted-browser operation,
When its responses, the Ops Portal's memory, the logs and the audit events are searched for a planted credential,
Then it appears only in the Set-Cookie of the response that issued it, and the database holds its hash alone,
And the cookie is sent only to the staff sign-in routes (Path=/api/v1/auth/staff) and never to a business operation.
```

**Governs:** [SECURITY_DESIGN.md](../../architecture/SECURITY_DESIGN.md) §13.5a · **Surface:** Melarc Ops · **Test level:** API and e2e

### `AC-SLICE-000-140` — A first-password link is checked when its page opens, and the form is drawn only for a link that can be used

```text
Given a staff member's first-password link (a STAFF_CREDENTIAL_SETUP grant, or the bootstrap secret) opened in the Ops Portal,
When the page has read the grant from the fragment and removed it from the address, it asks checkStaffCredentialSetupLink before it draws anything but a statement that it is checking,
Then a link that can be used now (PENDING and not expired on the database's clock, of a staff identity that is ACTIVE and has no password yet) is answered 204 with no body, no cookie and no caching, and the page draws the form that sets the password,
And the check changes nothing: no grant is consumed, no row moves, no audit event is written, no message is queued and no password is hashed, so the same link still sets the password afterwards,
And the check neither consumes the link nor restarts its clock: a link keeps the lifetime it was issued with (the 30 minutes of recovery_link_ttl_minutes for an ordinary emailed link, none for the bootstrap secret), and neither opening the page nor any number of checks extends it,
And a link that cannot be used, whichever way (unknown, malformed, expired, used, replaced, of another purpose, or of a person who is not ACTIVE or who already has a password), is answered with the one SETUP_GRANT_INVALID, the same in status and body for every case and the same as completeStaffCredentialSetup answers for that link, and the page shows the one error of a link that cannot be used, which tells the person what to do (open the original email again, and if that does not help ask the administrator who arranged the setup for a new link) and where to go if the setup is already finished ("If you have already set your password, sign in." with the link "Go to sign-in"), never the form, with focus moved to it and the grant let go of,
And a check that got no answer (no connection, a wait, a fault) is taken for neither: the page says it could not check the link, keeps it, and offers to ask again (a button, and focus on the page that takes its place when it works), while a check whose request was refused (the Origin) says to open the link in the original email again and offers no button, because the same link from the same page would be refused the same way and a reload would lose it,
And a link opened in a tab that already has one is a fresh attempt: a second link at the same path, one that cannot be read included, replaces what the page held, so the page forgets what it kept for the first (its token, a refusal, a success screen, an error beside a field, a request on its way), and a late answer of the first changes nothing for the second,
And the check is a browser pre-session request held to the Ops origin (a missing, null or other origin is 403 CSRF_VALIDATION_FAILED before the token is examined), takes a closed body of the token alone (VALIDATION_FAILED otherwise), and is limited under the same purpose-qualified key and in the same bucket as completeStaffCredentialSetup, so a check and the act share one budget for one link.
```

**Governs:** Product decision, 6 December 2026 (a link is checked when its page opens), [surfaces/ops-portal.md](../../surfaces/ops-portal.md) section 7, [SECURITY_DESIGN.md](../../architecture/SECURITY_DESIGN.md) §13.9 · **Surface:** Melarc Ops · **Test level:** API (real PostgreSQL), screen and browser · **Code:** `SETUP_GRANT_INVALID`, `CSRF_VALIDATION_FAILED`, `RATE_LIMITED`, `VALIDATION_FAILED`

### `AC-SLICE-000-141` — An authenticator re-enrolment link is checked when its page opens, and the button that begins is drawn only for a link that can be used

```text
Given a privileged staff member's re-enrolment link (an MFA_REENROLMENT grant, sent after an administrator reset their authenticator, or issued by the bootstrap-resume command) opened in the Ops Portal,
When the page has read the grant from the fragment and removed it from the address, it asks checkMfaReenrolmentLink before it draws anything but a statement that it is checking,
Then a link that can be used now (PENDING and not expired on the database's clock, of a staff identity that is ACTIVE) is answered 204 with no body, no cookie and no caching, and the page offers the button that begins the set-up,
And the check changes nothing and provisions nothing: no grant is consumed, no factor is made, no seed is generated, no row moves and no audit event is written, so beginMfaReenrolment with the same link still succeeds afterwards,
And the check neither consumes the link nor restarts its clock: a link keeps the lifetime it was issued with (the 30 minutes of recovery_link_ttl_minutes), and neither opening the page nor any number of checks extends it,
And a link that cannot be used, whichever way (unknown, malformed, expired, used, replaced, of another purpose, or of a person who is not ACTIVE), is answered with the one SETUP_GRANT_INVALID, the same in status and body for every case and the same as beginMfaReenrolment answers for that link, and the page shows the one error of a link that cannot be used, which tells the person what to do (open the original email again, and if that does not help ask the administrator who arranged the setup for a new link) and where to go if the setup is already finished ("If you have already set up your authenticator, sign in." with the link "Go to sign-in", worded for the authenticator because holding a password alone does not say whether this step is finished), never the button, with focus moved to it and the grant let go of,
And a check that got no answer is taken for neither: the page says it could not check the link, keeps it, and offers to ask again only for a failure that may pass (no answer, a fault, a wait), and for a refusal of the request says to open the link in the original email again,
And a link opened in a tab that already has one is a fresh attempt: a second link at the same path, one that cannot be read included, replaces what the page held, so the page forgets what it kept for the first (its token, a refusal, a success screen, an error beside a field, a request on its way), and a late answer of the first changes nothing for the second,
And an incoming link takes precedence over what the tab held: the material of an authenticator shown for the first password (its QR code and setup key) is let go of when the link arrives, the requests that were on their way for it are called off, and the link is checked before anything is drawn for it, while a person who comes to the page from their first password, holding the material of the authenticator and no link, is asked nothing and keeps what they were handed,
And the check is a browser pre-session request held to the Ops origin, takes a closed body of the token alone, and is limited under the same purpose-qualified key and in the same bucket as beginMfaReenrolment.
```

**Governs:** Product decision, 6 December 2026 (a link is checked when its page opens), [surfaces/ops-portal.md](../../surfaces/ops-portal.md) section 7, [SECURITY_DESIGN.md](../../architecture/SECURITY_DESIGN.md) §13.9 · **Surface:** Melarc Ops · **Test level:** API (real PostgreSQL), screen and browser · **Code:** `SETUP_GRANT_INVALID`, `CSRF_VALIDATION_FAILED`, `RATE_LIMITED`, `VALIDATION_FAILED`

## 14. Open questions blocking this feature

| ID| What it blocks here| Type|
|---|---|---|
| `OQ-047`| Service-account permissions — not this feature's staff paths| `ARTIFACT_REQUIRED`|
| ~~`OQ-067`~~| **Closed 5 September 2026, `MSC-DEC-371`** — staff sign-in **10/min**, privileged MFA **10/min**, on the buckets `MSC-DEC-285` created. The model was fixed by `MSC-DEC-224` and the ceilings are now set| ~~`VALUE_REQUIRED`~~|

**No `DECISION_NEEDED` question blocks this feature.** The authentication policy is confirmed in two places, §11.2 and §37.2, which agree.

**What blocks it is contract work, not decisions**, and this is the honest position:

| ~~Missing~~| Where it belonged| Status|
|---|---|---|
| ~~A `Session` entity~~| `domain-model.md` §6.8| **Done — 20 August**|
| ~~Field detail for `StaffIdentity`~~| `domain-model.md` §6.8| **Done — 20 August**|
| `Session` state machine| `state-machines.md` §13| **Present.** *Elevation is not, and correctly so* — `MSC-DEC-228` withdrew it|
| `INVALID_CREDENTIALS`, `MFA_REQUIRED`, `RATE_LIMITED`, `HUB_SCOPE_VIOLATION`| `errors-and-enums.md`| **Present**, with `SESSION_INVALID`, `MFA_ENROLMENT_REQUIRED`, `MFA_PROOF_INVALID` and `SETUP_GRANT_INVALID` added by Gate A|
| An `auth` audit family| `audit.md` §5.4| **Present** — the count is derived in the catalogue and not restated here|
| Lockout and session settings| `settings.md` §7.5| **Present.** *Elevation settings are not* — `mfa_elevation_minutes` was removed by `MSC-DEC-228`|
| Every authentication operation| `openapi.yaml`| **Present** — every operation `SLICE-000` §3 lists. Absent when this table was written and named by §37.8; delivered by Gate A, completed by R1 and R1.1, and given the reads the approver needs at Gate PD-3R1|

**All seven contracts have since been extended and nothing in the table above is outstanding.**

## 15. What this feature still owes its slice

Use the current transition tables and feature criteria. No additional document-signing step is required for this feature; production dependencies remain in the relevant deployment and slice sections.

**§6.8 now carries the identity entities in full**, including `Session` — this section previously said `Session` was *“not named at all”* and that the entities carried no fields. §37.8's gate passed seven of seven on 20 August, and `MSC-DEC-234` and `MSC-DEC-236` supplied every figure.

**Readiness is not assessed here.** [definition-of-ready.md](../../standards/definition-of-ready.md) assesses it **for the complete vertical slice** and records the verdict in the slice document; a feature cannot answer §44.3 or §44.4 alone. This section feeds that assessment instead of duplicating it (`MSC-DEC-239`, closing `CONFLICT-029`).

## 16. Build status — *honest, per surface*

| Surface| Status|
|---|---|
| Melarc Ops| **Specified and buildable.** All seven contracts carry the identity domain: the operations `SLICE-000` §3 lists, the `Session`, `StaffIdentity`, `MfaFactor` and `SetupGrant` entities, the `auth` audit family, the session and lockout settings.|
| Melarc Vendor| N/A|
| Melarc Rider| N/A|

## 17. Related

- **Siblings:** [rider-authentication](rider-authentication.md) · [vendor-authentication](vendor-authentication.md) · [credential-recovery](credential-recovery.md) · [permission-enforcement](permission-enforcement.md).
- **Architecture:** [SECURITY_DESIGN.md](../../architecture/SECURITY_DESIGN.md) · [SOLUTION_ARCHITECTURE.md](../../architecture/SOLUTION_ARCHITECTURE.md)
- **Contracts:** [permissions.md](../../contracts/permissions.md) · [audit.md](../../contracts/audit.md)
