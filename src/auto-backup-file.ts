import { Directory, File, Paths } from 'expo-file-system';
import { startActivityAsync } from 'expo-intent-launcher';
import { Linking, Platform } from 'react-native';
import { AutoBackupLocation } from './storage/auto-backup-preference';

const AUTO_BACKUP_MIME_TYPE = 'application/json';
/** `Intent.FLAG_GRANT_READ_URI_PERMISSION`: lets the viewer read the picked-folder document. */
const FLAG_GRANT_READ_URI_PERMISSION = 1;

export class AutoBackupFolderUnavailableError extends Error {
  constructor() {
    super('Auto-backup folder is not accessible');
    this.name = 'AutoBackupFolderUnavailableError';
  }
}

export type AutoBackupWriteOptions = {
  /** Per-account file name from `getAutoBackupFileName`. */
  fileName: string;
  /** URI of the file the last successful backup wrote, if known. */
  previousFileUri: string | null;
  /** Scan the folder for leftovers, e.g. after a failed write. */
  sweep: boolean;
};

export function isAutoBackupSupported(): boolean {
  return Platform.OS === 'android' || Platform.OS === 'ios';
}

/** Android needs a user-picked folder; iOS writes to the app's Documents folder. */
export function autoBackupNeedsFolderPicker(): boolean {
  return Platform.OS === 'android';
}

function isPickerCancelled(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.includes('CANCEL');
}

/** Resolves `null` when the user dismisses the folder picker. */
export async function pickAutoBackupLocation(
  previous: AutoBackupLocation | null,
): Promise<AutoBackupLocation | null> {
  if (!autoBackupNeedsFolderPicker()) {
    return { kind: 'documents' };
  }

  try {
    const directory = await Directory.pickDirectoryAsync(
      previous?.kind === 'directory' ? previous.uri : undefined,
    );
    return { kind: 'directory', uri: directory.uri };
  } catch (error) {
    if (isPickerCancelled(error)) {
      return null;
    }
    throw error;
  }
}

/**
 * expo-file-system derives `name` from the URI, which for SAF is the document ID
 * (e.g. `primary:Documents/weigh-way-export.json` or `primary:weigh-way-export.json`).
 */
export function getSafDocumentName(file: File): string {
  const name = file.name;
  return name.slice(Math.max(name.lastIndexOf(':'), name.lastIndexOf('/')) + 1);
}

/** Leftover copies of one account's backup are named `<stem>.pending-<time>.json`. */
function getPendingName(fileName: string, time: number): string {
  return `${fileName.replace(/\.json$/, '')}.pending-${time}.json`;
}

/**
 * Matches only the exact names this account's backup writes, never another account's file
 * whose name merely starts the same way (e.g. an email domain that continues after ours).
 */
function isOwnBackupName(name: string, fileName: string): boolean {
  if (name === fileName) {
    return true;
  }
  const stem = fileName.replace(/\.json$/, '');
  if (!name.startsWith(`${stem}.pending-`)) {
    return false;
  }
  return /^\d+\.json$/.test(name.slice(stem.length + '.pending-'.length));
}

function deleteIfExists(file: File): void {
  if (file.exists) {
    file.delete();
  }
}

/**
 * SAF opens existing documents in "w" mode, which does not truncate on many providers, so a
 * shorter backup would leave stale bytes after the JSON. Always write into a newly created
 * document instead, and keep a complete pending copy until the final file is written.
 */
async function writeToPickedDirectory(
  uri: string,
  content: string,
  { fileName, previousFileUri, sweep }: AutoBackupWriteOptions,
): Promise<string> {
  const directory = new Directory(uri);
  if (!directory.exists) {
    throw new AutoBackupFolderUnavailableError();
  }

  // A unique name means SAF never renames it, and older leftovers stay until this copy is done.
  const pending = directory.createFile(getPendingName(fileName, Date.now()), AUTO_BACKUP_MIME_TYPE);
  await pending.write(content);

  const previous = previousFileUri ? new File(previousFileUri) : null;
  if (sweep || !previous?.exists) {
    // Listing queries every child, so it only runs when the previous file is unknown or a
    // write failed. It also prevents SAF from creating "<name> (1).json". Only this
    // account's file names match, so other accounts' backups in the same folder are kept.
    for (const entry of directory.list()) {
      if (!(entry instanceof File) || entry.uri === pending.uri) continue;
      if (isOwnBackupName(getSafDocumentName(entry), fileName)) {
        entry.delete();
      }
    }
  } else {
    previous.delete();
  }

  const backup = directory.createFile(fileName, AUTO_BACKUP_MIME_TYPE);
  await backup.write(content);
  pending.delete();
  return backup.uri;
}

/**
 * The pending copy is written next to the backup, so if both the move and the direct write
 * fail, a complete copy stays visible in the Files app until a later write succeeds.
 */
async function moveIntoDocuments(content: string, target: File, pending: File): Promise<void> {
  await pending.write(content);
  try {
    // After a successful move, `pending` points at the backup itself, so it must not be deleted.
    await pending.move(target, { overwrite: true });
  } catch (moveError) {
    // The native move deletes the destination before moving. If that left no backup at all,
    // write it directly rather than losing both copies.
    if (target.exists) {
      throw moveError;
    }
    await target.write(content);
    deleteIfExists(pending);
  }
}

async function writeToDocuments(
  content: string,
  { fileName, previousFileUri }: AutoBackupWriteOptions,
): Promise<string> {
  const target = new File(Paths.document, fileName);
  const pending = new File(Paths.document, getPendingName(fileName, Date.now()));
  await moveIntoDocuments(content, target, pending);

  // Remove copies kept by earlier failed writes. The app's own Documents folder is small.
  for (const entry of new Directory(Paths.document).list()) {
    if (entry instanceof File && entry.name !== fileName && isOwnBackupName(entry.name, fileName)) {
      entry.delete();
    }
  }
  // The file name follows the account email, so a changed email would leave the old file behind.
  if (previousFileUri && previousFileUri !== target.uri) {
    deleteIfExists(new File(previousFileUri));
  }
  return target.uri;
}

/** Writes the backup and returns the URI of the written file. */
export async function writeAutoBackupFile(
  location: AutoBackupLocation,
  content: string,
  options: AutoBackupWriteOptions,
): Promise<string> {
  if (location.kind === 'directory') {
    return writeToPickedDirectory(location.uri, content, options);
  }
  return writeToDocuments(content, options);
}

/** Opens the backup in place: a viewer app on Android, the Files app on iOS. */
export async function openAutoBackupFile(fileUri: string): Promise<void> {
  if (Platform.OS === 'android') {
    const open = (type: string) =>
      startActivityAsync('android.intent.action.VIEW', {
        data: fileUri,
        type,
        flags: FLAG_GRANT_READ_URI_PERMISSION,
      });
    try {
      await open(AUTO_BACKUP_MIME_TYPE);
    } catch {
      // Many phones have no app registered for JSON, while text viewers and file managers
      // usually accept plain text. A second failure is reported to the caller.
      await open('text/plain');
    }
    return;
  }
  // The Files app's URL scheme opens the document where it lives (On My iPhone › WeighWay).
  await Linking.openURL(fileUri.replace(/^file:\/\//, 'shareddocuments://'));
}

/** Reads the backup as written on the device, or `null` when the file is gone. */
export async function readAutoBackupFile(fileUri: string): Promise<string | null> {
  const file = new File(fileUri);
  return file.exists ? file.text() : null;
}

/**
 * Identifies the current backup file by size and modification time, so a file replaced by
 * another account (or deleted) is rewritten even when this account's data did not change.
 * `null` when the file is missing or the provider cannot tell.
 */
export function getAutoBackupFileSignature(fileUri: string): string | null {
  const file = new File(fileUri);
  if (!file.exists) {
    return null;
  }
  const modified = file.lastModified;
  return modified === null ? null : `${file.size}:${modified}`;
}
