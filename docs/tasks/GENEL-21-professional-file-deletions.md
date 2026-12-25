# GENEL-21: a professional's document does not stay in storage when its deletion fails

Follow-up of ClickUp z8tj1j8tg5 (GENEL-10, "leftovers of live accounts"). Branch `fix/genel-meslek-belge-silme`, from `main` 9c637143c.
Builds on `docs/tasks/pro/PRO-PENDING-FILE-DELETIONS.md`; its author agreed to the private entry. Status: implemented and reviewed.

## Goal

Proof documents (diploma, chamber card: personal data, KVKK) leave the private bucket also when storage fails at the moment somebody
**whose account stays** removes one, withdraws the application, or an admin decides on it.

## Cause

The rows went first and the files were deleted once afterwards, errors ignored. After a failure nothing named the file any more, so
it stayed until the account was deleted. A refused upload removed its own file in the same way. An upload whose commit had worked
but whose answer was lost also deleted its file, and left a row without one.

## Decisions

1. **The table for files that still have to go, not a new sweep.** One entry in `FILE_KINDS`, private bucket, single files only:
   `^professionals/<uuid>/documents/<time>-<12 hex>\.(pdf|jpg|png)$`, which is what the upload builds. No folder is allowed: nothing records one, and an
   account's folder is GENEL-10's. `<time>` may have 8 or 9 characters (base 36; 9 from the year 2059), as for vendor files.
2. **`isNamed`** asks `professional_documents.key`, by equality. It is the only place that holds such a key: the audit log holds the document's
   id, the decision history and the deletion evidence hold neither key nor name, and links are signed when asked for and never stored.
3. **Where a record is written,** always in the transaction that removes the rows:

   | Way                                      | After the commit                                                                                                                |
   | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
   | One document removed                     | `deleteNow`: deleted at once and the record goes; on failure the record stays for the daily job                                 |
   | Application withdrawn                    | the same for each file                                                                                                          |
   | Admin decision (approve, reject, revoke) | the same                                                                                                                        |
   | Account deletion (`purgeForAccount`)     | GENEL-10's pass over the folder, unchanged. The records stay for the job, as a project's do: a stop before that pass is covered |

4. **An upload** goes through `withNewFiles`, as product photos do: a refusal of our own code deletes the file at once, or records it; an error that does
   not say whether the row was written only records it, and the job asks for the row; a failed write is deleted and recorded.
5. **The daily job** calls the storage of the record's bucket, for listing too, so a later private folder entry can never reach the public bucket.
6. **Private storage off:** private records wait, without a storage call. One warning per run says how many (`file_deletions.private_storage_off`);
   after seven days they also count in `file_deletions.stuck`. Such a record holds the account id and outlives the account; before the private bucket
   is given up for good, its files and records have to be cleared.
7. **Answers do not change,** whether storage worked or not. Each storage call is waited for at most 30 s; before, a hung one held the request.
8. **Logs** hold counts and the kind of an error, never a key, a name or an id.

## Files

`apps/api/src/projects/pending-file-deletions.ts`, `pending-file-deletions.service.ts`; `apps/api/src/professional/professional.service.ts`, `professional.module.ts`;
their unit tests; `apps/api/test/pending-file-deletions.e2e.ts`.

Not touched: `account-deletion.service.ts`, migrations, the Prisma schema, OpenAPI, the API client, the web apps.

## Acceptance criteria

1. Each way of decision 3 with storage that fails: same answer, the file is recorded, and the job deletes it. With storage that works: no
   file and no record (the account deletion leaves records for the job).
2. A transaction that fails removes no row and leaves no record.
3. A recorded file that a row names stays and only the record goes. A record of a missing file ends quietly.
4. Private storage off: nothing is lost, and the log has a count only. When it is on again the job deletes the files.
5. Files of other people are not touched. The public kind behaves as before.

## Follow-ups (not in this change)

- Files left behind **before** this change have no record. They go with their account; a one-time comparison of the folder with the rows would find
  them earlier.
- A process that stops between the upload of a file and its row, or a database that is away then and when the record is written, leaves the file
  without a record until the account is deleted (as for product photos). It is not deleted at once, since its row may exist. A record written before
  the upload and removed with the commit would close both; that is the shared code of `withNewFiles`.
