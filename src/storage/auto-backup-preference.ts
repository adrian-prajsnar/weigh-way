import AsyncStorage from '@react-native-async-storage/async-storage';

const STORAGE_KEY_PREFIX = '@weigh-way/auto-backup/';

/**
 * Android stores the Storage Access Framework folder the user picked. iOS always writes to
 * the app's Documents folder, which the Files app shows under "On My iPhone/iPad".
 */
export type AutoBackupLocation = { kind: 'documents' } | { kind: 'directory'; uri: string };

export type AutoBackupSettings = {
  enabled: boolean;
  location: AutoBackupLocation | null;
  lastBackupAt: string | null;
  /** Digest of the data last written, to skip rewriting unchanged data. */
  lastBackupFingerprint: string | null;
  /** URI of the last written backup file. */
  fileUri: string | null;
  /** Size and modification time of that file right after it was written. */
  fileSignature: string | null;
};

export const DEFAULT_AUTO_BACKUP_SETTINGS: AutoBackupSettings = {
  enabled: false,
  location: null,
  lastBackupAt: null,
  lastBackupFingerprint: null,
  fileUri: null,
  fileSignature: null,
};

function storageKey(userId: string): string {
  return `${STORAGE_KEY_PREFIX}${userId}`;
}

function parseLocation(value: unknown): AutoBackupLocation | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (record.kind === 'documents') {
    return { kind: 'documents' };
  }
  if (record.kind === 'directory' && typeof record.uri === 'string' && record.uri) {
    return { kind: 'directory', uri: record.uri };
  }
  return null;
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

export function parseAutoBackupSettings(raw: string | null): AutoBackupSettings {
  if (!raw) {
    return DEFAULT_AUTO_BACKUP_SETTINGS;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return DEFAULT_AUTO_BACKUP_SETTINGS;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return DEFAULT_AUTO_BACKUP_SETTINGS;
  }

  const record = parsed as Record<string, unknown>;
  const location = parseLocation(record.location);
  return {
    // Never report "on" without somewhere to write.
    enabled: record.enabled === true && location !== null,
    location,
    lastBackupAt: optionalString(record.lastBackupAt),
    lastBackupFingerprint: optionalString(record.lastBackupFingerprint),
    fileUri: optionalString(record.fileUri),
    fileSignature: optionalString(record.fileSignature),
  };
}

export async function getAutoBackupSettings(userId: string): Promise<AutoBackupSettings> {
  return parseAutoBackupSettings(await AsyncStorage.getItem(storageKey(userId)));
}

export async function setAutoBackupSettings(
  userId: string,
  settings: AutoBackupSettings,
): Promise<void> {
  await AsyncStorage.setItem(storageKey(userId), JSON.stringify(settings));
}
