/** @vitest-environment happy-dom */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutoBackupSettings } from '../storage/auto-backup-preference';
import type { WeightEntry } from '../types';
import { AutoBackupFolderUnavailableError } from '../auto-backup-file';
import { getAutoBackupFingerprint } from '../auto-backup';
import { DEFAULT_AUTO_BACKUP_SETTINGS } from '../storage/auto-backup-preference';
import { AUTO_BACKUP_DEBOUNCE_MS, useAutoBackup } from './use-auto-backup';

const mocks = vi.hoisted(() => {
  const t = (key: string) => key;
  return {
    t,
    showError: vi.fn(),
    showSuccess: vi.fn(),
    weightEntries: [] as WeightEntry[],
    weightError: null as string | null,
    loaded: true,
    stored: null as AutoBackupSettings | null,
    getAutoBackupSettings: vi.fn(),
    setAutoBackupSettings: vi.fn(),
    writeAutoBackupFile: vi.fn(),
    getAutoBackupFileSignature: vi.fn(),
    pickAutoBackupLocation: vi.fn(),
    readAutoBackupFile: vi.fn(),
    openAutoBackupFile: vi.fn(),
    shareJournalExportFile: vi.fn(),
    reportAutoBackupFailure: vi.fn(),
  };
});

vi.mock('../i18n/language-context', () => ({ useTranslation: () => ({ t: mocks.t }) }));
vi.mock('../context/toast-context', () => ({
  useToast: () => ({ showError: mocks.showError, showSuccess: mocks.showSuccess }),
}));
vi.mock('../context/supabase-auth-context', () => ({
  useSupabaseAuth: () => ({ session: { user: { id: 'user-a', email: 'A@Example.com' } } }),
}));
vi.mock('../share-journal-export-file', () => ({
  shareJournalExportFile: mocks.shareJournalExportFile,
}));
vi.mock('../demo/is-demo-mode', () => ({ isDemoMode: () => false }));
vi.mock('../report-error', () => ({ reportAutoBackupFailure: mocks.reportAutoBackupFailure }));
vi.mock('../context/weight-entries-context', () => ({
  useSharedWeightEntries: () => ({
    entries: mocks.weightEntries,
    hasLoaded: mocks.loaded,
    error: mocks.weightError,
  }),
}));
const heightEntries = [{ effectiveDate: '2026-01-01', heightCm: 180 }];
vi.mock('../context/user-profile-context', () => ({
  useSharedUserProfile: () => ({
    heightEntries,
    birthDate: '1990-01-01',
    sex: null,
    hasLoaded: mocks.loaded,
    error: null,
  }),
}));
vi.mock('../storage/auto-backup-preference', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../storage/auto-backup-preference')>()),
  getAutoBackupSettings: mocks.getAutoBackupSettings,
  setAutoBackupSettings: mocks.setAutoBackupSettings,
}));
vi.mock('../auto-backup-file', () => {
  class AutoBackupFolderUnavailableError extends Error {}
  return {
    AutoBackupFolderUnavailableError,
    isAutoBackupSupported: () => true,
    autoBackupNeedsFolderPicker: () => true,
    writeAutoBackupFile: mocks.writeAutoBackupFile,
    getAutoBackupFileSignature: mocks.getAutoBackupFileSignature,
    pickAutoBackupLocation: mocks.pickAutoBackupLocation,
    readAutoBackupFile: mocks.readAutoBackupFile,
    openAutoBackupFile: mocks.openAutoBackupFile,
  };
});

const folder = { kind: 'directory', uri: 'content://tree/primary%3ADocuments' } as const;
const enabledSettings: AutoBackupSettings = {
  enabled: true,
  location: folder,
  lastBackupAt: null,
  lastBackupFingerprint: null,
  fileUri: null,
  fileSignature: null,
};
const fileName = 'weigh-way-export-a@example.com.json';
const backupFileUri = 'content://tree/primary%3ADocuments/document/backup';

function weighIn(date: string, weightKg: number): WeightEntry {
  return { date, weightKg, createdAt: `${date}T08:00:00Z`, updatedAt: `${date}T08:00:00Z` };
}

async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function renderAutoBackup() {
  const view = renderHook(() => useAutoBackup());
  await flush();
  return view;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.weightEntries = [weighIn('2026-12-01', 80)];
  mocks.weightError = null;
  mocks.loaded = true;
  mocks.stored = DEFAULT_AUTO_BACKUP_SETTINGS;
  mocks.getAutoBackupSettings.mockImplementation(async () => mocks.stored);
  mocks.setAutoBackupSettings.mockImplementation(async (_userId, next) => {
    mocks.stored = next;
  });
  mocks.writeAutoBackupFile.mockResolvedValue(backupFileUri);
  mocks.getAutoBackupFileSignature.mockReturnValue('sig-1');
  mocks.openAutoBackupFile.mockResolvedValue(undefined);
  mocks.shareJournalExportFile.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

function writtenJson(call = -1) {
  return JSON.parse(mocks.writeAutoBackupFile.mock.calls.at(call)![1]);
}

describe('useAutoBackup', () => {
  it('is off by default and never writes', async () => {
    const { result } = await renderAutoBackup();
    await flush(AUTO_BACKUP_DEBOUNCE_MS * 2);
    expect(result.current.isLoaded).toBe(true);
    expect(result.current.enabled).toBe(false);
    expect(mocks.writeAutoBackupFile).not.toHaveBeenCalled();
  });

  it('writes after a change once the edits settle, and skips unchanged data', async () => {
    mocks.stored = enabledSettings;
    const { rerender, result } = await renderAutoBackup();

    await flush(AUTO_BACKUP_DEBOUNCE_MS);
    expect(mocks.writeAutoBackupFile).toHaveBeenCalledOnce();
    expect(mocks.writeAutoBackupFile.mock.calls[0][0]).toEqual(folder);
    expect(writtenJson().weightEntries).toEqual(mocks.weightEntries);
    expect(result.current.lastBackupAt).not.toBeNull();

    // Two quick weigh-ins produce one write with the latest data.
    mocks.weightEntries = [weighIn('2026-12-02', 79.8), ...mocks.weightEntries];
    rerender();
    await flush(AUTO_BACKUP_DEBOUNCE_MS / 2);
    mocks.weightEntries = [weighIn('2026-12-03', 79.5), ...mocks.weightEntries];
    rerender();
    await flush(AUTO_BACKUP_DEBOUNCE_MS);
    expect(mocks.writeAutoBackupFile).toHaveBeenCalledTimes(2);
    expect(writtenJson().weightEntries).toHaveLength(3);

    // A refresh returning the same data does not rewrite the file.
    mocks.weightEntries = mocks.weightEntries.map((entry) => ({ ...entry }));
    rerender();
    await flush(AUTO_BACKUP_DEBOUNCE_MS);
    expect(mocks.writeAutoBackupFile).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['deleted', null],
    ['replaced by another account', 'sig-other'],
  ])(
    'does not rewrite an unchanged backup on app start, but rewrites a file that was %s',
    async (_label, signatureNow) => {
      mocks.stored = {
        ...enabledSettings,
        lastBackupFingerprint: getAutoBackupFingerprint(
          {
            weightEntries: mocks.weightEntries,
            heightEntries,
            birthDate: '1990-01-01',
            sex: null,
          },
          fileName,
        ),
        fileUri: backupFileUri,
        fileSignature: 'sig-1',
      };
      const first = await renderAutoBackup();
      await flush(AUTO_BACKUP_DEBOUNCE_MS);
      expect(mocks.writeAutoBackupFile).not.toHaveBeenCalled();
      expect(mocks.getAutoBackupFileSignature).toHaveBeenCalledWith(backupFileUri);
      first.unmount();

      mocks.getAutoBackupFileSignature.mockReturnValue(signatureNow);
      await renderAutoBackup();
      await flush(AUTO_BACKUP_DEBOUNCE_MS);
      expect(mocks.writeAutoBackupFile).toHaveBeenCalledExactlyOnceWith(
        folder,
        expect.any(String),
        { fileName, previousFileUri: backupFileUri, sweep: false },
      );
    },
  );

  it('remembers the written file and scans for leftovers after a failed write', async () => {
    mocks.stored = enabledSettings;
    mocks.writeAutoBackupFile.mockRejectedValueOnce(new Error('disk full'));
    const { rerender } = await renderAutoBackup();
    await flush(AUTO_BACKUP_DEBOUNCE_MS);
    expect(mocks.writeAutoBackupFile.mock.calls[0][2]).toEqual({
      fileName,
      previousFileUri: null,
      sweep: false,
    });
    expect(mocks.reportAutoBackupFailure).toHaveBeenCalledWith('write', expect.any(Error));

    mocks.weightEntries = [weighIn('2026-12-02', 79), ...mocks.weightEntries];
    rerender();
    await flush(AUTO_BACKUP_DEBOUNCE_MS);
    expect(mocks.writeAutoBackupFile.mock.calls[1][2]).toEqual({
      fileName,
      previousFileUri: null,
      sweep: true,
    });
    expect(mocks.stored).toMatchObject({ fileUri: backupFileUri, fileSignature: 'sig-1' });

    mocks.weightEntries = [weighIn('2026-12-03', 78), ...mocks.weightEntries];
    rerender();
    await flush(AUTO_BACKUP_DEBOUNCE_MS);
    expect(mocks.writeAutoBackupFile.mock.calls[2][2]).toEqual({
      fileName,
      previousFileUri: backupFileUri,
      sweep: false,
    });
  });

  it('keeps backup off when it is turned off while a write is in progress', async () => {
    mocks.stored = enabledSettings;
    let finishWrite!: (uri: string) => void;
    mocks.writeAutoBackupFile.mockImplementationOnce(
      () => new Promise<string>((resolve) => (finishWrite = resolve)),
    );
    const { result } = await renderAutoBackup();
    await flush(AUTO_BACKUP_DEBOUNCE_MS);
    expect(result.current.isWriting).toBe(true);

    // The "off" save is still in flight when the write finishes.
    let finishSave!: () => void;
    mocks.setAutoBackupSettings.mockImplementationOnce((_userId, next) => {
      mocks.stored = next;
      return new Promise<void>((resolve) => (finishSave = resolve));
    });
    let disabling!: Promise<void>;
    act(() => {
      disabling = result.current.disable();
    });
    await act(async () => {
      finishWrite(backupFileUri);
      await vi.advanceTimersByTimeAsync(0);
      finishSave();
      await disabling;
    });

    expect(result.current.enabled).toBe(false);
    expect(mocks.stored).toMatchObject({ enabled: false });
  });

  it('waits for data to load and never backs up after a failed load', async () => {
    mocks.stored = enabledSettings;
    mocks.loaded = false;
    const { rerender } = await renderAutoBackup();
    await flush(AUTO_BACKUP_DEBOUNCE_MS);
    expect(mocks.writeAutoBackupFile).not.toHaveBeenCalled();

    mocks.loaded = true;
    mocks.weightError = 'Could not load';
    rerender();
    await flush(AUTO_BACKUP_DEBOUNCE_MS);
    expect(mocks.writeAutoBackupFile).not.toHaveBeenCalled();
  });

  it('shows one toast per failure streak and keeps the error visible', async () => {
    mocks.stored = enabledSettings;
    mocks.writeAutoBackupFile.mockRejectedValue(new AutoBackupFolderUnavailableError());
    const { rerender, result } = await renderAutoBackup();
    await flush(AUTO_BACKUP_DEBOUNCE_MS);
    expect(result.current.error).toBe('folderUnavailable');
    expect(mocks.showError).toHaveBeenCalledExactlyOnceWith('profile.autoBackupFolderUnavailable');

    mocks.weightEntries = [weighIn('2026-12-02', 79), ...mocks.weightEntries];
    rerender();
    await flush(AUTO_BACKUP_DEBOUNCE_MS);
    expect(mocks.writeAutoBackupFile).toHaveBeenCalledTimes(2);
    expect(mocks.showError).toHaveBeenCalledOnce();

    mocks.writeAutoBackupFile.mockResolvedValue(backupFileUri);
    mocks.weightEntries = [weighIn('2026-12-03', 78), ...mocks.weightEntries];
    rerender();
    await flush(AUTO_BACKUP_DEBOUNCE_MS);
    expect(result.current.error).toBeNull();
  });

  it('stays off when the folder picker is cancelled', async () => {
    mocks.pickAutoBackupLocation.mockResolvedValue(null);
    const { result } = await renderAutoBackup();
    await act(() => result.current.enable());
    expect(result.current.enabled).toBe(false);
    expect(mocks.setAutoBackupSettings).not.toHaveBeenCalled();
    expect(mocks.writeAutoBackupFile).not.toHaveBeenCalled();
  });

  it('writes immediately when turned on and remembers the folder when turned off', async () => {
    mocks.pickAutoBackupLocation.mockResolvedValue(folder);
    const { result } = await renderAutoBackup();

    await act(() => result.current.enable());
    expect(result.current.enabled).toBe(true);
    expect(mocks.writeAutoBackupFile).toHaveBeenCalledOnce();
    expect(mocks.showSuccess).toHaveBeenCalledWith('profile.autoBackupSaved');
    expect(mocks.stored).toMatchObject({ enabled: true, location: folder });

    await act(() => result.current.disable());
    expect(result.current.enabled).toBe(false);
    expect(mocks.stored).toMatchObject({ enabled: false, location: folder });
    await flush(AUTO_BACKUP_DEBOUNCE_MS);
    expect(mocks.writeAutoBackupFile).toHaveBeenCalledOnce();
  });
});

const savedBackup: AutoBackupSettings = {
  ...enabledSettings,
  fileUri: backupFileUri,
  fileSignature: 'sig-1',
};

describe('openBackupFile', () => {
  it('opens the current backup file without rewriting it', async () => {
    mocks.stored = savedBackup;
    const { result } = await renderAutoBackup();

    await act(() => result.current.openBackupFile());
    expect(mocks.openAutoBackupFile).toHaveBeenCalledWith(backupFileUri);
    expect(mocks.writeAutoBackupFile).not.toHaveBeenCalled();
    expect(mocks.showError).not.toHaveBeenCalled();
  });

  it('writes the backup again first when the file was deleted', async () => {
    mocks.stored = savedBackup;
    mocks.getAutoBackupFileSignature.mockReturnValue(null);
    mocks.writeAutoBackupFile.mockResolvedValue('content://tree/document/rewritten');
    const { result } = await renderAutoBackup();

    await act(() => result.current.openBackupFile());
    expect(mocks.writeAutoBackupFile).toHaveBeenCalledOnce();
    expect(mocks.openAutoBackupFile).toHaveBeenCalledWith('content://tree/document/rewritten');
  });

  it('rewrites a file that no longer matches the last backup, e.g. left empty by a failed write', async () => {
    mocks.stored = savedBackup;
    mocks.getAutoBackupFileSignature.mockReturnValue('0:999');
    const { result } = await renderAutoBackup();

    await act(() => result.current.openBackupFile());
    expect(mocks.writeAutoBackupFile).toHaveBeenCalledOnce();
    expect(mocks.openAutoBackupFile).toHaveBeenCalledWith(backupFileUri);
  });

  it('rewrites before opening when the last automatic write failed', async () => {
    mocks.stored = savedBackup;
    const { result, rerender } = await renderAutoBackup();
    mocks.writeAutoBackupFile.mockRejectedValueOnce(new Error('disk full'));
    mocks.weightEntries = [weighIn('2026-12-02', 79), ...mocks.weightEntries];
    rerender();
    await flush(AUTO_BACKUP_DEBOUNCE_MS);
    expect(mocks.writeAutoBackupFile).toHaveBeenCalledOnce();

    await act(() => result.current.openBackupFile());
    expect(mocks.writeAutoBackupFile).toHaveBeenCalledTimes(2);
    expect(mocks.writeAutoBackupFile.mock.calls[1][2]).toMatchObject({ sweep: true });
    expect(mocks.openAutoBackupFile).toHaveBeenCalledOnce();
  });

  it('does not open anything when the rewrite fails', async () => {
    mocks.stored = savedBackup;
    mocks.getAutoBackupFileSignature.mockReturnValue(null);
    mocks.writeAutoBackupFile.mockRejectedValue(new AutoBackupFolderUnavailableError());
    const { result } = await renderAutoBackup();

    await act(() => result.current.openBackupFile());
    expect(mocks.openAutoBackupFile).not.toHaveBeenCalled();
    expect(mocks.showError).toHaveBeenCalledWith('profile.autoBackupFolderUnavailable');
  });

  it('suggests sharing when no app can open the file', async () => {
    mocks.stored = savedBackup;
    mocks.openAutoBackupFile.mockRejectedValue(new Error('no activity'));
    const { result } = await renderAutoBackup();

    await act(() => result.current.openBackupFile());
    expect(mocks.reportAutoBackupFailure).toHaveBeenCalledWith('open', expect.any(Error));
    expect(mocks.showError).toHaveBeenCalledWith('profile.autoBackupOpenFailed');
  });
});

describe('shareBackupFile', () => {
  it('shares the file as written on the device under the account file name', async () => {
    mocks.stored = savedBackup;
    mocks.readAutoBackupFile.mockResolvedValue('{"on":"disk"}');
    const { result } = await renderAutoBackup();

    await act(() => result.current.shareBackupFile());
    expect(mocks.readAutoBackupFile).toHaveBeenCalledWith(backupFileUri);
    expect(mocks.shareJournalExportFile).toHaveBeenCalledWith(
      {
        filename: fileName,
        content: '{"on":"disk"}',
        mimeType: 'application/json',
        uti: 'public.json',
      },
      'profile.autoBackupShare',
    );
    expect(mocks.showError).not.toHaveBeenCalled();
  });

  it('writes the backup again first when the file was deleted', async () => {
    mocks.stored = savedBackup;
    mocks.getAutoBackupFileSignature.mockReturnValue(null);
    mocks.readAutoBackupFile.mockResolvedValue('{}');
    const { result } = await renderAutoBackup();

    await act(() => result.current.shareBackupFile());
    expect(mocks.writeAutoBackupFile).toHaveBeenCalledOnce();
    expect(mocks.shareJournalExportFile).toHaveBeenCalledOnce();
  });

  it('reports a failed share', async () => {
    mocks.stored = savedBackup;
    mocks.readAutoBackupFile.mockResolvedValue('{}');
    mocks.shareJournalExportFile.mockRejectedValue(new Error('unavailable'));
    const { result } = await renderAutoBackup();

    await act(() => result.current.shareBackupFile());
    expect(mocks.reportAutoBackupFailure).toHaveBeenCalledWith('share', expect.any(Error));
    expect(mocks.showError).toHaveBeenCalledWith('profile.autoBackupShareFailed');
  });
});

describe('flushPendingBackup', () => {
  it('writes a change still waiting for the debounce right away', async () => {
    mocks.stored = savedBackup;
    const { result, rerender } = await renderAutoBackup();
    mocks.weightEntries = [weighIn('2026-12-02', 79), ...mocks.weightEntries];
    rerender();

    await act(() => result.current.flushPendingBackup());
    expect(mocks.writeAutoBackupFile).toHaveBeenCalledOnce();
    expect(writtenJson().weightEntries).toHaveLength(2);
  });

  it('does nothing when there is no pending change', async () => {
    mocks.stored = {
      ...savedBackup,
      lastBackupFingerprint: getAutoBackupFingerprint(
        { weightEntries: mocks.weightEntries, heightEntries, birthDate: '1990-01-01', sex: null },
        fileName,
      ),
    };
    const { result } = await renderAutoBackup();
    await act(() => result.current.flushPendingBackup());
    expect(mocks.writeAutoBackupFile).not.toHaveBeenCalled();
  });
});
