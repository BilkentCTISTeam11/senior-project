/** A stand-in for `api/client` in component tests (the real module pulls in i18n and the auth store). */
export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;
  constructor(body: { statusCode: number; code: string; message: string; details?: unknown }) {
    super(body.message);
    this.statusCode = body.statusCode;
    this.code = body.code;
    this.details = body.details;
  }
}

export const clientMock = { ApiError, isApiError: (e: unknown): e is ApiError => e instanceof ApiError, api: () => Promise.reject(new Error('not mocked')) };
