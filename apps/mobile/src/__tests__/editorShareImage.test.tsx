import { act, renderHook } from '@testing-library/react-native';
import { requireOptionalNativeModule } from 'expo';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Platform, Share } from 'react-native';
import { IMAGE_SILENCE_MS } from '../editor/imageTransfer';
import { IMAGE_CHUNK_BYTES, parseHostToWeb, parseWebToHost } from '../editor/protocol';
import { canShareImage, shareImage } from '../editor/shareImage';
import { useEditorBridge } from '../editor/useEditorBridge';
import i18n from '../i18n';
import { toast } from '../ui';

/** GENEL-09: the app's end of "Paylaş / Kaydet" of a rendered picture: messages in, a temporary file or a saved file out. */
jest.mock('expo', () => ({ ...jest.requireActual('expo'), requireOptionalNativeModule: jest.fn() }));
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), canGoBack: jest.fn(), push: jest.fn(), replace: jest.fn() },
}));

/** The phone's files: path -> content. */
let files: Map<string, string>;
let folders: Set<string>;
let writeFails: boolean;
const pickDirectoryAsync = jest.fn();
class FakeFile {
  constructor(readonly uri: string) {}
  write(content: string, options: { encoding: string }) {
    if (writeFails) throw new Error('disk full');
    files.set(this.uri, `${options.encoding}:${content}`);
  }
  delete() { files.delete(this.uri); }
}
class FakeDirectory {
  constructor(readonly uri: string) {}
  get exists() { return folders.has(this.uri); }
  create() { folders.add(this.uri); }
  createFile(name: string, mimeType: string) { const file = new FakeFile(`${this.uri}${name}`); files.set(file.uri, mimeType); return file; }
  delete() { folders.delete(this.uri); for (const uri of [...files.keys()]) if (uri.startsWith(this.uri)) files.delete(uri); }
}
const nativeModule = { cacheDirectory: 'file:///cache/', FileSystemFile: FakeFile, FileSystemDirectory: FakeDirectory, pickDirectoryAsync };
const FOLDER = 'file:///cache/shared-image/';
const PATH = `${FOLDER}salon-2026-12-23.png`;

const image = (bytes: number) => {
  const data = Buffer.alloc(bytes, 7);
  data.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
  return data;
};
const begin = (data: Buffer, transferId = 't1') => JSON.stringify({ type: 'image/begin', transferId, filename: 'salon-2026-12-23.png', mimeType: 'image/png', totalBytes: data.length });
const chunks = (data: Buffer, transferId = 't1') =>
  Array.from({ length: Math.ceil(data.length / IMAGE_CHUNK_BYTES) }, (_, index) =>
    JSON.stringify({ type: 'image/chunk', transferId, index, data: data.subarray(index * IMAGE_CHUNK_BYTES, (index + 1) * IMAGE_CHUNK_BYTES).toString('base64') }));

const setPlatform = (os: string) => jest.replaceProperty(Platform, 'OS', os as typeof Platform.OS);
let share: jest.SpyInstance;
beforeEach(() => {
  files = new Map(); folders = new Set(); writeFails = false;
  pickDirectoryAsync.mockReset();
  jest.mocked(requireOptionalNativeModule).mockReset().mockReturnValue(nativeModule as never);
  setPlatform('ios');
  share = jest.spyOn(Share, 'share').mockResolvedValue({ action: Share.sharedAction, activityType: null });
  jest.spyOn(toast, 'show').mockImplementation(() => {});
});
afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

async function bridge() {
  const send = jest.fn();
  const hook = await renderHook(() => useEditorBridge(send, { sendTokenOnReady: false }));
  const post = (messages: string[]) => act(async () => { for (const message of messages) hook.result.current.onMessage(message); });
  const states = () => send.mock.calls.map(([m]) => m).filter((m) => m.type === 'image/state').map((m) => m.state);
  return { ...hook, send, post, states };
}

it('iPhone: the picture goes to the share sheet as a file, which is gone afterwards', async () => {
  const data = image(3 * 1024 * 1024 + 5);
  let atShare: string | undefined;
  share.mockImplementation(async ({ url }: { url: string }) => { atShare = files.get(url); return { action: Share.sharedAction }; });
  const page = await bridge();
  await page.post([begin(data), ...chunks(data)]);
  expect(page.states()).toEqual(['ready', 'received']);
  for (const [message] of page.send.mock.calls) expect(parseHostToWeb(JSON.stringify(message))).toEqual(message);
  expect(share).toHaveBeenCalledWith({ url: PATH });
  expect(atShare).toBe(`base64:${data.toString('base64')}`);
  expect(files.size).toBe(0);
  expect(folders.size).toBe(0);
  expect(toast.show).not.toHaveBeenCalled();
});

it.each([
  ['the share sheet fails', () => share.mockRejectedValue(new Error('no sheet'))],
  ['the file cannot be written', () => { writeFails = true; }],
])('iPhone: %s: the user is told and the file is gone', async (_name, breakIt) => {
  breakIt();
  const page = await bridge();
  await page.post([begin(image(50_000)), ...chunks(image(50_000))]);
  expect(toast.show).toHaveBeenCalledWith(i18n.t('editor.image.failed'));
  expect(files.size).toBe(0);
  expect(folders.size).toBe(0);
});

it('iPhone: a file left behind earlier is deleted before the next one', async () => {
  folders.add(FOLDER);
  files.set(`${FOLDER}old.png`, 'old');
  share.mockImplementation(async () => { expect([...files.keys()]).toEqual([PATH]); return { action: Share.dismissedAction }; });
  expect(await shareImage({ filename: 'salon-2026-12-23.png', base64: 'iVBORw0KGgo=' })).toBe('closed');
  expect(share).toHaveBeenCalledTimes(1);
});

describe('Android', () => {
  beforeEach(() => setPlatform('android'));
  it('saves the picture in the folder the user picks and says so', async () => {
    pickDirectoryAsync.mockResolvedValue(new FakeDirectory('content://pictures/'));
    const data = image(50_000);
    const page = await bridge();
    await page.post([begin(data), ...chunks(data)]);
    expect(files.get('content://pictures/salon-2026-12-23.png')).toBe(`base64:${data.toString('base64')}`);
    expect(toast.show).toHaveBeenCalledWith(i18n.t('editor.image.saved'));
    expect(share).not.toHaveBeenCalled();
  });
  it('says nothing when the user closes the folder picker', async () => {
    pickDirectoryAsync.mockRejectedValue(Object.assign(new Error('cancelled'), { code: 'ERR_PICKER_CANCELLED' }));
    const page = await bridge();
    await page.post([begin(image(100)), ...chunks(image(100))]);
    expect(page.states()).toEqual(['ready', 'received']);
    expect(toast.show).not.toHaveBeenCalled();
  });
  it('leaves no empty file and tells the user when writing fails', async () => {
    pickDirectoryAsync.mockResolvedValue(new FakeDirectory('content://pictures/'));
    writeFails = true;
    const page = await bridge();
    await page.post([begin(image(100)), ...chunks(image(100))]);
    expect(files.size).toBe(0);
    expect(toast.show).toHaveBeenCalledWith(i18n.t('editor.image.failed'));
  });
});

describe('a broken transfer', () => {
  const data = image(3 * IMAGE_CHUNK_BYTES);
  const [first, second, third] = chunks(data) as [string, string, string];
  it.each([
    ['lost', [first, third]],
    ['repeated', [first, first]],
    ['swapped', [second, first]],
    ['too short', [first, JSON.stringify({ ...JSON.parse(second), data: 'AAAA' })]],
    ['not a PNG', [JSON.stringify({ ...JSON.parse(first), data: JSON.parse(second).data })]],
  ])('a part that is %s ends it once, and nothing is shared', async (_name, parts) => {
    const page = await bridge();
    await page.post([begin(data), ...parts, third]);
    expect(page.states()).toEqual(['ready', 'failed']);
    expect(share).not.toHaveBeenCalled();
    await page.post([begin(data, 't2'), ...chunks(data, 't2')]);
    expect(page.states()).toEqual(['ready', 'failed', 'ready', 'received']);
    expect(share).toHaveBeenCalledTimes(1);
  });
  it('gives up after a silence', async () => {
    jest.useFakeTimers();
    const page = await bridge();
    await page.post([begin(data), first]);
    await act(async () => { jest.advanceTimersByTime(IMAGE_SILENCE_MS); });
    expect(page.states()).toEqual(['ready', 'failed']);
    await page.post([second, third]);
    expect(share).not.toHaveBeenCalled();
  });
  it('is forgotten when the page is reloaded', async () => {
    const page = await bridge();
    await page.post([begin(data), first]);
    await act(async () => { page.result.current.resetReady(); });
    await page.post([second, third]);
    expect(page.states()).toEqual(['ready']);
    expect(share).not.toHaveBeenCalled();
  });
});

it('refuses other types, names with a path, too many bytes and oversized parts', () => {
  const ok = JSON.parse(begin(image(100))) as Record<string, unknown>;
  expect(parseWebToHost(ok)).toEqual(ok);
  for (const patch of [{ mimeType: 'image/jpeg' }, { filename: '../a.png' }, { filename: 'a/b.png' }, { filename: 'a.png.exe' }, { filename: `${'a'.repeat(101)}.png` }, { totalBytes: 0 }, { totalBytes: 16 * 1024 * 1024 + 1 }, { transferId: '' }])
    expect(parseWebToHost({ ...ok, ...patch })).toBeNull();
  const part = JSON.parse(chunks(image(IMAGE_CHUNK_BYTES))[0]!) as { data: string };
  expect(parseWebToHost(JSON.stringify(part))).toEqual(part);
  for (const data of [`${part.data}AAAA`, '', 'data:image/png;base64,AAAA', '<b>']) expect(parseWebToHost({ ...part, data })).toBeNull();
});

it('a build without the file module does not offer it and gives the page no answer', async () => {
  jest.mocked(requireOptionalNativeModule).mockReturnValue(null);
  expect(canShareImage()).toBe(false);
  const page = await bridge();
  await page.post([begin(image(100)), ...chunks(image(100))]);
  expect(page.states()).toEqual([]);
});

/** The module is read by name, so this fails when an Expo update renames what `shareImage.ts` uses. */
it('the installed Expo still has the native functions the app uses', () => {
  const expo = realpathSync(join(__dirname, '../../node_modules/expo'));
  const root = join(dirname(expo), 'expo-file-system');
  const kotlin = readFileSync(join(root, 'android/src/main/java/expo/modules/filesystem/FileSystemModule.kt'), 'utf8');
  const swift = readFileSync(join(root, 'ios/FileSystemModule.swift'), 'utf8');
  for (const source of [kotlin, swift])
    for (const name of ['Name("FileSystem")', 'Constant("cacheDirectory")', 'Function("write")', 'Function("delete")', 'Function("create")', 'Property("exists")', 'Property("uri")']) expect(source).toContain(name);
  for (const name of ['AsyncFunction("pickDirectoryAsync")', 'Function("createFile")', 'PickerCancelledException', 'EncodingType.BASE64']) expect(kotlin).toContain(name);
  expect(readdirSync(root)).toContain('expo-module.config.json');
});
