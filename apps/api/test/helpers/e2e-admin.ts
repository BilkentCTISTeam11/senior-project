/**
 * The admin the e2e suites act as. It is created by test/global-setup.ts before the run and removed afterwards together
 * with the audit rows it wrote, so the suites never act as (or clean up after) the seed admin a person may be using.
 */
export const E2E_ADMIN_EMAIL = 'e2e-admin@test.local';
export const E2E_ADMIN_PASSWORD = 'e2e-admin-password';
