# Task 75: one class per OpenAPI schema name

ClickUp z8tj1j8tjj (R-090). API documentation and the generated client.

## Goal and acceptance

- No duplicate-schema warning.
- The vendor invite, the admin note and the design proposal send the correct body through the generated client.

## Cause

Nest Swagger keys schemas by class name. Two classes with one name left one schema, and other routes documented that body. The export
runs with the logger off, so the warning was not visible there. For a nested type it does not warn at all: the factory skips a type
whose name is already taken (policy rules were documented as placement rules).

## Decisions

- Colliding classes got specific names; routes and fields are unchanged. The copy of `ErrorResponse` in `rooms/dto/room.response.ts`
  was removed in favour of `common/error.response.ts`.
- Query classes that share a name (`AnalyticsQuery`, `NextQuery`, `OverviewQuery`) become parameters, not schemas, and are left.
- Found by comparing the document with the validator, and fixed:
  - `DesignProposeDto`: the `seatingIntent` documentation sat on `arrangeVariant`.
  - `DesignProposeDto.aiMode`: the `default` in the document made the generated type require an optional field; the description still
    names the default.
  - `RegisterVendorDto.location`: documented and used as required, but a body without it passed the pipe. Now `@IsDefined()` (400).

## Breaking for typed clients (no change on the wire)

Schema type names: `InviteDto`, `NoteDto`, `ProposeDto`, `ReorderDto`, `ReplyDto` and `RuleDto` are gone. Code that built one of these
bodies from the wrong type no longer compiles: vendor team invite, admin vendor note, design proposal, policy draft rules,
`HomeDetailResponse.buildingUnit`.

## Not covered

- The comparison is for JSON bodies of classes with class-validator rules: property names, top-level required fields. Bodies validated
  with zod, multipart bodies, and value rules (formats, lengths) are not compared.
- Other optional request fields with a `default` in the document are still required in the generated types.

## Files and tests

- `apps/api/src/openapi-schemas.spec.ts`: one class per schema name; properties and required fields against the validator; a body built
  from the schema passes the pipe for each renamed route.
- `packages/api-client/src/request-bodies.check.ts`: compile-time check of the three bodies (`typecheck`).
