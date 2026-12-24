import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  BadRequestException,
  type CallHandler,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  type NestInterceptor,
  type OnModuleInit,
  ParseUUIDPipe,
  ServiceUnavailableException,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { type Request } from 'express';
import { lastValueFrom, type Observable, of } from 'rxjs';
import { type AuthUser } from '../auth/auth.types';
import { MAX_PLAN_SVG_BYTES } from './presentation.snapshot';
import { MAX_PLANS, MAX_RENDER_BYTES, MAX_RENDERS, PresentationsService } from './presentations.service';

/**
 * Uploads whose files are on the disk, from the first byte to the answer. One upload is at most 12 renders of 10 MB and 8 plans of 2 MB
 * (136 MB), so one account takes at most 272 MB and all together 816 MB for each API process.
 */
export const MAX_UPLOADS = 6;
export const MAX_UPLOADS_PER_USER = 2;

/** The folders of this machine (or container); the id of the process and a random part follow. */
export const UPLOAD_PREFIX = `renoda-renders-${createHash('sha256').update(hostname()).digest('hex').slice(0, 8)}-`;

interface Folder {
  path: string;
  stop: AbortController;
  writes: Promise<unknown>[];
}
type Stored = (error: Error | null, info?: Partial<Express.Multer.File>) => void;

/** The folders of this process that are in use, whichever instance made them. */
const inUse = new Set<string>();

const uuid = new ParseUUIDPipe();
const busy = () =>
  new HttpException({ code: 'PHOTO_BUSY', message: 'Too many images are being processed. Try again shortly.' }, HttpStatus.TOO_MANY_REQUESTS);
const noDisk = () => new ServiceUnavailableException({ code: 'UPLOAD_UNAVAILABLE', message: 'Files cannot be received right now. Try again shortly.' });

/**
 * docs/tasks/pro/PRO-PRESENTATION-IMAGE-STEP.md section 3: the files of a publish go to a private temporary folder (0700, files 0600,
 * random names) and never into the memory of the process. The rights are checked before the body is read. The folder is deleted before
 * the answer, however the request ends; what a killed process left is deleted at the next start. Logs carry counts only.
 */
@Injectable()
export class PresentationUploads implements NestInterceptor, OnModuleInit {
  private readonly log = new Logger(PresentationUploads.name);
  private readonly owners: string[] = [];
  private readonly folders = new WeakMap<Request, Folder>();
  /** Nest's own multipart step, for its answers to a wrong form. */
  private readonly form = new (FileFieldsInterceptor(
    [
      { name: 'renders', maxCount: MAX_RENDERS },
      { name: 'plans', maxCount: MAX_PLANS },
    ],
    {
      storage: {
        _handleFile: (req: Request, file: Express.Multer.File, done: Stored) => this.write(this.folders.get(req)!, file, done),
        _removeFile: (_req: Request, _file: Express.Multer.File, done: (error: Error | null) => void) => done(null), // the folder goes as a whole
      },
      limits: { fileSize: MAX_RENDER_BYTES, files: MAX_RENDERS + MAX_PLANS, fields: 4, fieldSize: 64 * 1024 },
    },
  ))();

  constructor(private readonly presentations: PresentationsService) {}

  /** Folders of processes that ended without cleaning up. Those of a running process stay, also when it is another API. */
  async onModuleInit(): Promise<void> {
    let count = 0;
    for (const name of await fs.promises.readdir(tmpdir()).catch(() => [])) {
      if (!name.startsWith(UPLOAD_PREFIX)) continue;
      const path = join(tmpdir(), name);
      const pid = Number.parseInt(name.slice(UPLOAD_PREFIX.length), 10);
      if (!(pid > 0) || inUse.has(path) || (pid !== process.pid && isRunning(pid))) continue;
      const found = await fs.promises.lstat(path).catch(() => null);
      if (found?.isDirectory() && found.uid === process.getuid?.() && (await remove(path))) count++;
    }
    if (count > 0) this.log.log({ event: 'presentations.uploads_cleared', count });
  }

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const req = context.switchToHttp().getRequest<Request & { user: AuthUser }>();
    const owner = req.user.id;
    const projectId = (await uuid.transform(String(req.params.id), { type: 'param' }))!; // nothing but an id: the pipe is not optional
    await this.presentations.assertMayPublish(owner, projectId);
    if (this.owners.length >= MAX_UPLOADS || this.owners.filter((o) => o === owner).length >= MAX_UPLOADS_PER_USER) throw busy();
    this.owners.push(owner);
    let folder: Folder | undefined;
    try {
      const path = await fs.promises.mkdtemp(join(tmpdir(), `${UPLOAD_PREFIX}${process.pid}-`)).catch(() => null);
      if (!path) throw noDisk();
      inUse.add(path);
      folder = { path, stop: new AbortController(), writes: [] };
      this.folders.set(req, folder);
      return of(await lastValueFrom(await this.form.intercept(context, next)));
    } catch (error) {
      // The client went away in the middle of the upload: nobody reads this answer, and it is not an error of the server.
      if (req.destroyed && !req.complete) throw new BadRequestException({ code: 'UPLOAD_ABORTED', message: 'The upload was not completed.' });
      throw error;
    } finally {
      if (folder) {
        folder.stop.abort();
        await Promise.all(folder.writes);
        if (!(await remove(folder.path))) this.log.warn({ event: 'presentations.uploads_left', count: 1 });
        inUse.delete(folder.path);
      }
      this.owners.splice(this.owners.indexOf(owner), 1);
    }
  }

  /** Streams one file to the disk. multer counts its bytes and ends it at the limit of the form; a plan ends at its own, lower one. */
  private write(folder: Folder, file: Express.Multer.File, done: Stored): void {
    const path = join(folder.path, randomUUID());
    const room = file.fieldname === 'plans' ? MAX_PLAN_SVG_BYTES + 1 : Infinity;
    let size = 0;
    const cut = new Transform({
      transform(chunk: Buffer, _encoding, next) {
        const part = chunk.subarray(0, Math.max(0, room - size));
        size += part.length;
        next(null, part);
      },
    });
    folder.writes.push(
      pipeline(cut, fs.createWriteStream(path, { flags: 'wx', mode: 0o600 }), { signal: folder.stop.signal }).then(
        () => done(null, { path, size }),
        // An upload that breaks off is multer's to report, and ends here through the signal. The rest is the disk.
        () => (folder.stop.signal.aborted ? undefined : done(noDisk())),
      ),
    );
    file.stream.pipe(cut);
  }
}

const remove = (path: string) => fs.promises.rm(path, { recursive: true, force: true }).then(() => true, () => false);

/** Signal 0 sends nothing; it only says whether the process exists. */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}
