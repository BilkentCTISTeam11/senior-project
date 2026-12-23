# GENEL-01: admin invite, code screens, vendor e-mail texts, page language

Status: implemented on `fix/genel-giris-kod`, waiting for review.
ClickUp: z8tj1j5r65 (admin invite), z8tj1j5qz5 (code screen), z8tj1j5zub (vendor e-mail texts), z8tj1hrev0 (language).

## Goal

Nobody gets stuck between a correct password (or invitation) and the panel, and texts say what is true.

## 1. Admin invite (z8tj1j5r65)

Cause: with `MFA_ADMIN=required`, `POST /auth/admin-invites/accept` creates the account and then answers
`401 MFA_ENROLL_REQUIRED` with an enrolment ticket (`AuthService.acceptAdminInvite` → `issueTokens` → `MfaService.gate`).
`AdminInvitePage` handled only success, so it showed the answer in red and kept a form whose invitation was already used.

Decision (Ulaş): "Hesabı oluştur" leads straight to the code set-up, then the recovery codes, then the panel. The password is
not asked again.

- The answer replaces the form with `MfaEnrollStep`; the password fields are emptied and the invitation cannot be sent twice.
- Nothing is shown in error style. If the step expires, the person goes to the sign-in page with the e-mail filled in and a
  neutral "Hesabın oluşturuldu" text.
- Accepted off the console (`403 MFA_ENROLL_ON_CONSOLE`): the account exists too, so the page says so and links to the sign-in.
- `/vendor-invite` has the same dead end for a returning colleague who has a sign-in code (`MFA_REQUIRED`): the code step is
  shown there. A new vendor account never gets one (vendors are `off` or `optional`), and neither registration page does.

### The enrolment ticket

| Property                                  | Where                                                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Comes from an invitation claimed just now | `acceptAdminInvite`: atomic `updateMany` on `acceptedAt: null`, then `issueTokens`                      |
| Lives 300 seconds                         | `MFA_TICKET_TTL_SECONDS`                                                                                |
| No panel access before the set-up is done | `typ: 'mfa'`; `JwtAuthGuard` accepts only `typ: 'access'`; no tokens or cookie are sent with the ticket |
| Completes one set-up (new in this change) | `MfaService` remembers the ticket's `jti` after a confirmed set-up and refuses it afterwards            |

Before this change a ticket that had completed a set-up worked again if the factor was reset within its 300 seconds. A spent
ticket is now refused by `enroll/start` and `enroll/confirm` with `MFA_TICKET_INVALID`. A repeated `enroll/start` before the
set-up is done stays allowed (page reload), and a wrong code does not spend the ticket.

Known remainder: the memory is per API process, like the attempt counters. An API restart and a reset within the same five
minutes would still allow a second use. That fits the single API copy we run. Sign-in tickets are not changed.

## 2. Code screens (z8tj1j5qz5)

Cause: `MfaCodeStep` and `MfaEnrollStep` had no way back, did not know that the ticket ends, and offered a restart only after
a submit had failed with `MFA_TICKET_INVALID`. A blocked ticket or a failed set-up start had no exit at all.

- Both steps always offer "Farklı hesapla giriş yap".
- When the ticket's time is up the step says so and offers "Baştan giriş yap" (the e-mail stays filled in). The code field goes.
- The lifetime is read from the ticket the API already returns (`exp - iat`), counted from when the page received it, so a wrong
  computer clock does not matter. If it cannot be read, the step waits for the API's answer, as before.
- A restart is also offered when the ticket can no longer succeed: too many wrong codes, set-up interrupted, start failed.
- There is no "Kodu tekrar gönder": these codes come from an authenticator app, nothing is sent.

Screens checked: sign-in code and recovery code, code set-up (`MfaSteps`), fresh check (`StepUpDialog`: has "Vazgeç" and Escape, no
ticket), reset link sent (`ForgotPasswordSentPage`: has "Tekrar gönder"; a way back to the sign-in was added), e-mail
verification (`VerifyEmailPage`: a link, has a way back; resending is on the profile).

## 3. Vendor e-mail texts (z8tj1j5zub)

Any address works, Gmail too; the rule is one account per address. `partner.landing.emailNote`, `partner.apply.emailHint`,
`partner.apply.errors.EMAIL_TAKEN` and `partner.wrongSurface.buyerAccount` no longer say "iş e-postası" / "business e-mail".

## 4. Page language (z8tj1hrev0)

Cause of "ACTİONS": `index.html` has a fixed `lang="tr"`, and CSS `uppercase` follows the page language. `src/i18n/index.ts` now
sets `<html lang>` to the active language on load and on every change.

Turkish messages on English screens could not be reproduced on `main` 858bc075f. With English chosen, 51 admin and vendor pages
were read in a browser, once with real answers and once with every list and detail answering 404: every interface and error text
was English ("Not found. It may have been deleted…"); only stored data (product, category, policy names) is Turkish. The one way
a Turkish text can get there is a key missing in `en.json` (`fallbackLng` is Turkish); none is missing, and
`src/i18n/englishComplete.test.ts` now keeps it so. Left as they are, for a separate decision:

- Admin dates and numbers are always formatted in Turkish (`src/admin/format.ts` and direct `toLocaleString('tr-TR')` calls).
- The account's language is applied after a plain sign-in but not after a code step or on the admin sign-in page.

## Acceptance criteria

1. Invite → set-up → recovery codes → `/admin`, without a second password, without red text, and with one accept request.
2. An expired set-up from an invitation leads to the sign-in with the e-mail and the neutral text.
3. A returning colleague with a sign-in code gets the code step on `/vendor-invite`.
4. A spent enrolment ticket is refused after a reset; a wrong code followed by the right one still works; two confirms at once
   give one session.
5. Every code step has a way back; an expired one says so and offers a restart without a submit.
6. No vendor text asks for a business e-mail; none mentions price, plan, "ücretsiz" or "deneme".
7. `<html lang>` equals the active language on load and after a change; English headings show "ACTIONS".

## Not touched

Prisma schema, OpenAPI, api-client, the sign-in ticket, `resetMfa`, the plan limit of active listings (third point of
z8tj1hrev0, a product decision), Cloudflare Access pages.
