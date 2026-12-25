# GENEL-10: Professional documents of a deleted account are deleted until they are gone

ClickUp z8tj1j8tg5, second half (the first half, project files, is PR #298). Branch `fix/genel-silme-artik`, from `main`
e6a40ed69. Status: implemented and reviewed.

## Goal

When a professional deletes the account, the proof documents (diploma, registration papers: personal data, KVKK) leave the private
bucket. If storage does not answer at that moment, the deletion still goes through and the documents are deleted later, before the
account is erased for good.

## Cause

The deletion removed the profile and the document rows, and then deleted the files once, from the keys of those rows, ignoring
errors. After a failure no row held the keys, so nothing could try again, and the answer still said `done`.

## Decisions

1. **By folder, not by rows.** `ProfessionalService.purgeDocuments(userId)` lists `professionals/<userId>/documents/` in the private
   bucket (all pages) and deletes every object. It finds files after the rows are gone and can be repeated. It answers `done` or
   `pending` and never throws.
2. **One account only.** Upload and purge build the folder with the same function, which refuses anything that is not a lower-case
   UUID before a request is made. The purge then answers `pending`: it cannot say that nothing is left.
3. **Where it runs.** Next to the project files, in every place:

   | Place                                | Decision and reason                                                                                                                                                                                                                                                                          |
   | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Object-data step, before the rows go | Yes. The password is checked and the deletion cannot be cancelled, so nobody needs the files any more. A failure is on record (`purge_pending`, `data_purged_at` empty) before the rows go, also if the process stops right after. `purge_done` is only written when the documents are gone. |
   | After the content transaction        | Yes, in place of the deletion by keys. An upload can commit between the first pass and this transaction. If files are left, the object-data step is opened again.                                                                                                                            |
   | After the anonymisation              | Yes. The session works until then, so a new application and its document can still arrive. The anonymisation transaction now removes the profile once more (as it does for projects), and this pass removes its files.                                                                       |
   | Daily retry of open purges           | Yes. Nothing else removes these files. The marker stays open, because it also stands for other data.                                                                                                                                                                                         |
   | Hard delete after 30 days            | Yes, always, whatever the marker says. The account is kept while a document is left, and `account_deletion.stuck` names `professionalDocuments`. The purge runs before the steps that can fail, and does not hold back other data or other accounts.                                         |

4. **An upload still in flight when the rows go** finds no profile, answers 404 and deletes its own file, as before. If that delete
   fails, or the file reaches the bucket after the last pass, the pass of the hard delete removes it.
   An application (`submit`) now reads the account under a row lock in its own transaction: it commits before the anonymisation,
   which removes it, or it is refused. Before, one that had already passed its checks could write office name and registration
   number onto the anonymised account, where they stayed until the hard delete.
5. **No private bucket configured** means `done`: uploads are refused without it. The object crops follow the same rule. The risk: a
   bucket setting lost at a deploy looks the same (see the follow-ups).
6. **Logs** hold event names, counts and error names: no key, user id, e-mail or storage message.
7. **Withdraw, removing one document and the admin decision** are unchanged: one attempt, errors ignored. What they leave behind is in
   the same folder, so the account deletion removes it at the latest.

## Files

- `apps/api/src/professional/professional.service.ts`, `apps/api/src/users/account-deletion.service.ts`
- Tests: `apps/api/src/professional/professional.service.spec.ts` (new), `apps/api/src/users/account-deletion.service.spec.ts`,
  `apps/api/test/account-deletion.e2e.ts`
- `docs/tasks/pro/PRO-V1-1-professional-profile.md` (one sentence)

## Acceptance criteria

1. Storage down during the deletion: the account is anonymised, the answer says `pending`, `data_purged_at` is empty with
   `purge_pending` evidence, and the next daily run deletes the documents.
2. The hard delete keeps the account while a document is left, and the stuck line names the documents without an id or key.
3. An upload racing with the deletion leaves no document behind for ever.
4. Only this account's documents go. An empty or malformed id makes no storage request. More than one page is handled.
5. An account without a professional profile is deleted as before.
6. Withdraw, removing a document and the admin decision behave as before.
7. No migration, Prisma schema, OpenAPI, api-client or web change.

## Follow-ups (not in this change)

- **Leftovers of live accounts** (done in GENEL-21, with the table of pending file deletions instead of a sweep). A failed delete at a withdrawal, a removed document or an admin decision stays until the account is
  deleted. A sweep like `VendorFilesSweep` (GENEL-04) fits: list `professionals/`, compare with `professional_documents.key`, wait 24
  hours, refuse when too many files have no row. The code is specific to vendor files today; sharing its core is the main work.
- **Accounts erased before this change.** Their documents, if a delete failed, have no account left to trigger a purge. The same
  sweep would find them. Accounts still in the 30 days are covered by the hard delete.
- **A stop between the anonymisation and the last pass** leaves the marker closed, so files of that short window wait for the hard
  delete. The project files have the same window.
- **A lost bucket setting.** Private storage that is off while document or crop rows exist should be an error at start.
- **Storage that hangs.** The private storage client has no timeouts, so a call that never answers also holds the daily job. The
  evidence storage client has them.
- **Repeated training evidence.** While documents or project files stay stuck after the hard-delete date, every daily run asks the
  training hook again, which writes a request and a done row each time.
