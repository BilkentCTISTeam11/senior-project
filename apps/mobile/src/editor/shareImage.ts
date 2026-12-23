/**
 * GENEL-09: hands a finished picture to the phone. iPhone: a temporary file in the system share sheet (which also has "Save Image").
 * Android: React Native's share sheet cannot take a file, so the user picks a folder and the picture is saved there.
 *
 * The file functions are Expo's `FileSystem` native module. Every build has it, because the `expo` package depends on it; the app does not
 * list `expo-file-system` itself, so the module is read by name like the other optional ones (only the few functions below).
 */
import { requireOptionalNativeModule } from 'expo';
import { Platform, Share } from 'react-native';
import type { ReceivedImage } from './imageTransfer';

interface NativeFile { readonly uri: string; write(content: string, options: { encoding: 'base64' }): void; delete(): void }
interface NativeDirectory { readonly exists: boolean; create(options: { intermediates: boolean; idempotent: boolean }): void; createFile(name: string, mimeType: string): NativeFile; delete(): void }
interface FileSystemModule {
  cacheDirectory: string;
  FileSystemFile: new (uri: string) => NativeFile;
  FileSystemDirectory: new (uri: string) => NativeDirectory;
  pickDirectoryAsync(): Promise<NativeDirectory>;
}

function fileSystem(): FileSystemModule | null {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return null;
  const mod = requireOptionalNativeModule<Partial<FileSystemModule>>('FileSystem');
  const complete = mod?.FileSystemFile && mod.FileSystemDirectory && mod.cacheDirectory && (Platform.OS === 'ios' || mod.pickDirectoryAsync);
  return complete ? (mod as FileSystemModule) : null;
}

/** Whether this build can take a picture from the editor page; the page is told through `shareImage` in `__KEYIF_HOST__`. */
export const canShareImage = (): boolean => fileSystem() !== null;

/** `saved`: Android wrote the file. `closed`: the share sheet was closed (it shows its own result), or no folder was chosen. */
export async function shareImage({ filename, base64 }: ReceivedImage): Promise<'saved' | 'closed'> {
  const fs = fileSystem();
  if (!fs) throw new Error('FileSystem is missing');
  return Platform.OS === 'ios' ? shareOnIos(fs, filename, base64) : saveOnAndroid(fs, filename, base64);
}

async function shareOnIos(fs: FileSystemModule, filename: string, base64: string): Promise<'closed'> {
  const folderUri = `${fs.cacheDirectory.replace(/\/+$/, '')}/shared-image/`;
  const folder = new fs.FileSystemDirectory(folderUri);
  if (folder.exists) folder.delete(); // left by an app that was closed while the sheet was open
  try {
    folder.create({ intermediates: true, idempotent: true });
    const file = new fs.FileSystemFile(`${folderUri}${filename}`);
    file.write(base64, { encoding: 'base64' });
    await Share.share({ url: file.uri });
    return 'closed';
  } finally {
    if (folder.exists) folder.delete();
  }
}

async function saveOnAndroid(fs: FileSystemModule, filename: string, base64: string): Promise<'saved' | 'closed'> {
  let folder: NativeDirectory;
  try {
    folder = await fs.pickDirectoryAsync();
  } catch (error) {
    if ((error as { code?: string } | null)?.code === 'ERR_PICKER_CANCELLED') return 'closed';
    throw error;
  }
  const file = folder.createFile(filename, 'image/png');
  try {
    file.write(base64, { encoding: 'base64' });
  } catch (error) {
    file.delete(); // no empty picture in the user's folder
    throw error;
  }
  return 'saved';
}
