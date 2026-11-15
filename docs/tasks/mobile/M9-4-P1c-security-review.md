# M9-4 P1c security and privacy review (sonnet, independent) - verdict: no BLOCK

Sound: parameterised SQL, ownership on id + room + user + not deleted, lock order design row then state row, replay before other checks, DTO caps, no photo/crop/world coordinates stored or returned, matcher role has no grant on the new table, throttles, additive migration with FK cascade.
SHOULD (fixed): 1 `room_match_design_state` was not cleared where runs are: a room delete drops its rows, a crop purge/consent withdrawal clears the choices (`entries`) of rooms without crops (the claim stays); e2e added. 3 `room-match.db-check.ts` asserts the matcher role has no privilege on the table (needs the role, not run here).
SHOULD (accepted, recorded in spec 11): 2 `assertMatchOrigin` checks the global flag only, not ROOM_DETECTOR (effect: skipped PLACE stats, not exposure).
NIT (fixed): 4 `decide` needs a proposal status; 5 `__proto__`/`constructor`/`prototype` refused in the DTO and the web parser; 6 worst-case size unit test; 7 `user_id` index; 8 chunks of 64 and flush before reset; 9 schema.prisma reformatting reverted. 10 runbook note for a burnt claim: in spec 11.
E2E added: another user's design, another room's design, soft-deleted design, flag on without ROOM_DETECTOR, superseded run, `__proto__`, retention.
