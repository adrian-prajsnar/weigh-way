import { AutoBackupLocation } from './storage/auto-backup-preference';
import type { AutoBackupWriteOptions } from './auto-backup-file';

export class AutoBackupFolderUnavailableError extends Error {
  constructor() {
    super('Auto-backup folder is not accessible');
    this.name = 'AutoBackupFolderUnavailableError';
  }
}

/** Browsers cannot keep writing to a file on the device, so auto-backup is mobile only. */
export function isAutoBackupSupported(): boolean {
  return false;
}

export function autoBackupNeedsFolderPicker(): boolean {
  return false;
}

export async function pickAutoBackupLocation(
  _previous: AutoBackupLocation | null,
): Promise<AutoBackupLocation | null> {
  throw new Error('Auto-backup is not supported on web');
}

export async function writeAutoBackupFile(
  _location: AutoBackupLocation,
  _content: string,
  _options: AutoBackupWriteOptions,
): Promise<string> {
  throw new Error('Auto-backup is not supported on web');
}

export async function openAutoBackupFile(_fileUri: string): Promise<void> {
  throw new Error('Auto-backup is not supported on web');
}

export async function readAutoBackupFile(_fileUri: string): Promise<string | null> {
  throw new Error('Auto-backup is not supported on web');
}

export function getAutoBackupFileSignature(_fileUri: string): string | null {
  return null;
}
