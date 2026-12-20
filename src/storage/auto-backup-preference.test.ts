import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_AUTO_BACKUP_SETTINGS,
  getAutoBackupSettings,
  parseAutoBackupSettings,
  setAutoBackupSettings,
} from './auto-backup-preference';

const asyncStorage = vi.hoisted(() => ({
  getItem: vi.fn(),
  setItem: vi.fn(),
}));

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: asyncStorage,
}));

const directorySettings = {
  enabled: true,
  location: { kind: 'directory', uri: 'content://tree/primary%3ADocuments' },
  lastBackupAt: '2026-12-14T10:00:00.000Z',
  lastBackupFingerprint: 'abc',
  fileUri:
    'content://tree/primary%3ADocuments/document/primary%3ADocuments%2Fweigh-way-export.json',
  fileSignature: '42:1765706400000',
} as const;

describe('parseAutoBackupSettings', () => {
  it('defaults to off when nothing is stored or the value is corrupt', () => {
    expect(parseAutoBackupSettings(null)).toEqual(DEFAULT_AUTO_BACKUP_SETTINGS);
    expect(parseAutoBackupSettings('{not json')).toEqual(DEFAULT_AUTO_BACKUP_SETTINGS);
    expect(parseAutoBackupSettings('42')).toEqual(DEFAULT_AUTO_BACKUP_SETTINGS);
    expect(DEFAULT_AUTO_BACKUP_SETTINGS.enabled).toBe(false);
  });

  it('round-trips directory and documents locations', () => {
    expect(parseAutoBackupSettings(JSON.stringify(directorySettings))).toEqual(directorySettings);
    const documents = { ...directorySettings, location: { kind: 'documents' } };
    expect(parseAutoBackupSettings(JSON.stringify(documents))).toEqual(documents);
  });

  it('never reports enabled without a valid location', () => {
    expect(
      parseAutoBackupSettings(
        JSON.stringify({ ...directorySettings, location: { kind: 'directory', uri: '' } }),
      ),
    ).toMatchObject({ enabled: false, location: null });
    expect(
      parseAutoBackupSettings(JSON.stringify({ ...directorySettings, location: 'x' })),
    ).toMatchObject({ enabled: false, location: null });
  });

  it('drops malformed optional fields', () => {
    expect(
      parseAutoBackupSettings(
        JSON.stringify({ ...directorySettings, lastBackupAt: 5, lastBackupFingerprint: '' }),
      ),
    ).toMatchObject({ enabled: true, lastBackupAt: null, lastBackupFingerprint: null });
  });
});

describe('auto-backup settings storage', () => {
  beforeEach(() => {
    asyncStorage.getItem.mockReset();
    asyncStorage.setItem.mockReset();
  });

  it('stores settings per user', async () => {
    await setAutoBackupSettings('user-a', directorySettings);
    expect(asyncStorage.setItem).toHaveBeenCalledWith(
      '@weigh-way/auto-backup/user-a',
      JSON.stringify(directorySettings),
    );

    asyncStorage.getItem.mockResolvedValueOnce(null);
    await expect(getAutoBackupSettings('user-b')).resolves.toEqual(DEFAULT_AUTO_BACKUP_SETTINGS);
    expect(asyncStorage.getItem).toHaveBeenCalledWith('@weigh-way/auto-backup/user-b');
  });
});
