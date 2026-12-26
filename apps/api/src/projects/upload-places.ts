import { BadRequestException, type CallHandler, type ExecutionContext, HttpException, HttpStatus, type NestInterceptor, ParseUUIDPipe } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { type Request, type Response } from 'express';
import { lastValueFrom, type Observable, of } from 'rxjs';
import { type AuthUser } from '../auth/auth.types';

/**
 * Uploads in progress (docs/tasks/pro/PRO-V1-24-moodboard.md section 5a): the limit of a route, and the way of a picture that is read into
 * memory. The files of a publish go to the disk instead (`PresentationUploads`) and share the limit's code and the answers only.
 */

/** For each API process: at most `all` uploads, and `perUser` of one user, from the first byte of the form to the answer. */
export class UploadPlaces {
  private readonly owners: string[] = [];

  constructor(
    private readonly all: number,
    private readonly perUser: number,
  ) {}

  /** 429 PHOTO_BUSY without a free place. The place is given back once, when `work` has ended in any way. */
  async hold<T>(owner: string, work: () => Promise<T>): Promise<T> {
    if (this.owners.length >= this.all || this.owners.filter((o) => o === owner).length >= this.perUser)
      throw new HttpException({ code: 'PHOTO_BUSY', message: 'Too many images are being processed. Try again shortly.' }, HttpStatus.TOO_MANY_REQUESTS);
    this.owners.push(owner);
    try {
      return await work();
    } finally {
      this.owners.splice(this.owners.indexOf(owner), 1);
    }
  }
}

/** The client went away in the middle of the upload: nobody reads this answer, and it is not an error of the server. */
export const uploadAborted = () => new BadRequestException({ code: 'UPLOAD_ABORTED', message: 'The upload was not completed.' });

/** The connection closed before the whole form was read. `req.destroyed` alone is also true after a body that was read to its end. */
const hasGone = (req: Request, res: Response) => res.destroyed || (req.destroyed && !req.readableEnded);

const uuid = new ParseUUIDPipe();
/** An id in the path of a request, checked as the handler's `ParseUUIDPipe` does: 400 for anything else. */
export const uuidParam = async (req: Request, name: string): Promise<string> => (await uuid.transform(String(req.params[name]), { type: 'param' }))!;

/** What the form of one picture may hold: the name of the file's field, its bytes, and a number of short texts. */
export interface PictureForm {
  field: string;
  maxBytes: number;
  texts: number;
}

/** For a route `…/:id/…` of a project that takes one picture: the rights first, then a place, and only then the form, into memory. */
export abstract class PictureUpload implements NestInterceptor {
  private readonly form: NestInterceptor;

  protected constructor(
    { field, maxBytes, texts }: PictureForm,
    private readonly places: UploadPlaces,
  ) {
    this.form = new (FileInterceptor(field, { limits: { fileSize: maxBytes, files: 1, fields: texts, fieldSize: 1024 } }))();
  }

  /** Throws the refusal that this user gets for this project. `req` is for a route with more ids in its path. */
  protected abstract assertMayUpload(userId: string, projectId: string, req: Request): Promise<void>;

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const req = context.switchToHttp().getRequest<Request & { user: AuthUser }>();
    const res = context.switchToHttp().getResponse<Response>();
    await this.assertMayUpload(req.user.id, await uuidParam(req, 'id'), req);
    return this.places.hold(req.user.id, async () => of(await lastValueFrom(await this.read(req, res, context, next))));
  }

  private async read(req: Request, res: Response, context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    // multer hears only of a connection that closes while it listens. No `await` between this line and the form.
    if (hasGone(req, res)) throw uploadAborted();
    try {
      return await this.form.intercept(context, next);
    } catch (error) {
      throw hasGone(req, res) ? uploadAborted() : error;
    }
  }
}
