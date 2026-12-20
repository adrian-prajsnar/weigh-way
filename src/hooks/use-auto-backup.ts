import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  autoBackupNeedsFolderPicker,
  AutoBackupFolderUnavailableError,
  getAutoBackupFileSignature,
  isAutoBackupSupported,
  openAutoBackupFile,
  pickAutoBackupLocation,
  readAutoBackupFile,
  writeAutoBackupFile,
} from '../auto-backup-file';
import {
  createCoalescingRunner,
  getAutoBackupFileName,
  getAutoBackupFingerprint,
} from '../auto-backup';
import { useSupabaseAuth } from '../context/supabase-auth-context';
import { useToast } from '../context/toast-context';
import { useSharedUserProfile } from '../context/user-profile-context';
import { useSharedWeightEntries } from '../context/weight-entries-context';
import { isDemoMode } from '../demo/is-demo-mode';
import { useTranslation } from '../i18n/language-context';
import { buildJournalJson, canExportJournalData } from '../journal-export';
import { reportAutoBackupFailure } from '../report-error';
import { shareJournalExportFile } from '../share-journal-export-file';
import {
  AutoBackupLocation,
  AutoBackupSettings,
  DEFAULT_AUTO_BACKUP_SETTINGS,
  getAutoBackupSettings,
  setAutoBackupSettings,
} from '../storage/auto-backup-preference';

/** Collapses a burst of edits (e.g. several weigh-ins in a row) into one file write. */
export const AUTO_BACKUP_DEBOUNCE_MS = 2000;

export type AutoBackupError = 'folderUnavailable' | 'writeFailed';

type BackupOutcome = 'success' | 'skipped' | 'notReady' | AutoBackupError;

export type AutoBackupState = {
  isSupported: boolean;
  needsFolderPicker: boolean;
  isLoaded: boolean;
  enabled: boolean;
  location: AutoBackupLocation | null;
  /** Per-account backup file name, or `null` when signed out. */
  fileName: string | null;
  lastBackupAt: string | null;
  isWriting: boolean;
  error: AutoBackupError | null;
  enable: () => Promise<void>;
  disable: () => Promise<void>;
  changeFolder: () => Promise<void>;
  openBackupFile: () => Promise<void>;
  /** Writes any change still waiting for the debounce, e.g. before signing out. */
  flushPendingBackup: () => Promise<void>;
  shareBackupFile: () => Promise<void>;
};

function sameLocation(a: AutoBackupLocation | null, b: AutoBackupLocation | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  if (a.kind === 'documents' || b.kind === 'documents') {
    return a.kind === b.kind;
  }
  return a.uri === b.uri;
}

function readFileSignature(fileUri: string | null): string | null {
  if (!fileUri) {
    return null;
  }
  try {
    return getAutoBackupFileSignature(fileUri);
  } catch {
    // An unreadable file is treated as changed; the write then reports any real problem.
    return null;
  }
}

export function useAutoBackup(): AutoBackupState {
  const { t } = useTranslation();
  const { showError, showSuccess } = useToast();
  const { session } = useSupabaseAuth();
  const userId = session?.user.id ?? null;
  const email = session?.user.email ?? null;
  const fileName = useMemo(
    () => (userId ? getAutoBackupFileName(email, userId) : null),
    [email, userId],
  );
  const isSupported = isAutoBackupSupported() && !isDemoMode() && userId !== null;
  const {
    entries: weightEntries,
    hasLoaded: weightEntriesLoaded,
    error: weightEntriesError,
  } = useSharedWeightEntries();
  const {
    heightEntries,
    birthDate,
    sex,
    hasLoaded: profileLoaded,
    error: profileError,
  } = useSharedUserProfile();

  const [settings, setSettings] = useState<AutoBackupSettings | null>(null);
  const [isWriting, setIsWriting] = useState(false);
  const [error, setError] = useState<AutoBackupError | null>(null);

  const canBackup = canExportJournalData({
    weightEntriesError,
    profileError,
    weightEntriesLoaded,
    profileLoaded,
  });
  const fingerprint = useMemo(
    () =>
      getAutoBackupFingerprint({ weightEntries, heightEntries, birthDate, sex }, fileName ?? ''),
    [weightEntries, heightEntries, birthDate, sex, fileName],
  );

  const settingsRef = useRef(settings);
  const dataRef = useRef({
    weightEntries,
    heightEntries,
    birthDate,
    sex,
    canBackup,
    fingerprint,
    fileName,
  });
  dataRef.current = {
    weightEntries,
    heightEntries,
    birthDate,
    sex,
    canBackup,
    fingerprint,
    fileName,
  };
  const forceNextRef = useRef(false);
  const outcomeRef = useRef<BackupOutcome>('skipped');
  const errorToastShownRef = useRef(false);
  /** After a failed write the folder may hold leftovers that only a scan can find. */
  const sweepNextRef = useRef(false);

  useEffect(() => {
    if (!isSupported || !userId) {
      return;
    }
    let cancelled = false;
    getAutoBackupSettings(userId)
      .catch((loadError: unknown) => {
        reportAutoBackupFailure('load', loadError);
        return DEFAULT_AUTO_BACKUP_SETTINGS;
      })
      .then((loaded) => {
        if (cancelled) return;
        settingsRef.current = loaded;
        setSettings(loaded);
      });
    return () => {
      cancelled = true;
    };
  }, [isSupported, userId]);

  const saveSettings = useCallback(
    async (next: AutoBackupSettings) => {
      if (!userId) return;
      // Publish before awaiting so a backup finishing meanwhile builds on these settings.
      const previous = settingsRef.current;
      settingsRef.current = next;
      setSettings(next);
      try {
        await setAutoBackupSettings(userId, next);
      } catch (saveError) {
        if (settingsRef.current === next) {
          settingsRef.current = previous;
          setSettings(previous);
        }
        throw saveError;
      }
    },
    [userId],
  );

  const runner = useMemo(
    () =>
      createCoalescingRunner(async () => {
        const current = settingsRef.current;
        const data = dataRef.current;
        const force = forceNextRef.current;
        forceNextRef.current = false;

        if (!current?.enabled || !current.location || !data.fileName) {
          outcomeRef.current = 'skipped';
          return;
        }
        if (!data.canBackup) {
          outcomeRef.current = 'notReady';
          return;
        }
        if (
          !force &&
          data.fingerprint === current.lastBackupFingerprint &&
          current.fileSignature !== null &&
          readFileSignature(current.fileUri) === current.fileSignature
        ) {
          outcomeRef.current = 'skipped';
          return;
        }

        setIsWriting(true);
        try {
          const fileUri = await writeAutoBackupFile(
            current.location,
            buildJournalJson({ ...data, now: new Date() }),
            {
              fileName: data.fileName,
              previousFileUri: current.fileUri,
              sweep: sweepNextRef.current,
            },
          );
          sweepNextRef.current = false;
          outcomeRef.current = 'success';
          setError(null);
          errorToastShownRef.current = false;

          // Record the write only if backup still targets the folder that was written.
          const latest = settingsRef.current;
          if (latest?.enabled && sameLocation(latest.location, current.location)) {
            const next = {
              ...latest,
              lastBackupAt: new Date().toISOString(),
              lastBackupFingerprint: data.fingerprint,
              fileUri,
              fileSignature: readFileSignature(fileUri),
            };
            settingsRef.current = next;
            setSettings(next);
            if (userId) {
              await setAutoBackupSettings(userId, next).catch((saveError: unknown) =>
                reportAutoBackupFailure('save', saveError),
              );
            }
          }
        } catch (writeError) {
          const kind: AutoBackupError =
            writeError instanceof AutoBackupFolderUnavailableError
              ? 'folderUnavailable'
              : 'writeFailed';
          sweepNextRef.current = true;
          if (kind === 'writeFailed') {
            reportAutoBackupFailure('write', writeError);
          }
          outcomeRef.current = kind;
          setError(kind);
        } finally {
          setIsWriting(false);
        }
      }),
    [userId],
  );

  const errorMessage = useCallback(
    (kind: AutoBackupError) =>
      t(
        kind === 'folderUnavailable'
          ? 'profile.autoBackupFolderUnavailable'
          : 'profile.autoBackupFailed',
      ),
    [t],
  );

  /** Turning backup on always writes (bypassing the unchanged-data check) and reports the result. */
  const runNow = useCallback(async () => {
    forceNextRef.current = true;
    await runner.run();
    const outcome = outcomeRef.current;
    if (outcome === 'success') {
      showSuccess(t('profile.autoBackupSaved'));
    } else if (outcome === 'notReady') {
      showError(t('profile.autoBackupDataNotLoaded'));
    } else if (outcome !== 'skipped') {
      errorToastShownRef.current = true;
      showError(errorMessage(outcome));
    }
  }, [errorMessage, runner, showError, showSuccess, t]);

  const enabled = settings?.enabled === true;

  useEffect(() => {
    if (!enabled || !canBackup) {
      return;
    }
    const timer = setTimeout(() => {
      void runner.run().then(() => {
        const outcome = outcomeRef.current;
        if (
          (outcome === 'folderUnavailable' || outcome === 'writeFailed') &&
          !errorToastShownRef.current
        ) {
          // One toast per failure streak; the Profile card keeps showing the problem.
          errorToastShownRef.current = true;
          showError(errorMessage(outcome));
        }
      });
    }, AUTO_BACKUP_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [enabled, canBackup, fingerprint, settings?.location, runner, showError, errorMessage]);

  const chooseLocation = useCallback(async () => {
    const current = settingsRef.current ?? DEFAULT_AUTO_BACKUP_SETTINGS;
    let location: AutoBackupLocation | null;
    try {
      location = await pickAutoBackupLocation(current.location);
    } catch (pickError) {
      reportAutoBackupFailure('pick', pickError);
      showError(t('profile.autoBackupPickFailed'));
      return;
    }
    if (!location) {
      return;
    }

    const isNewLocation = !sameLocation(current.location, location);
    try {
      await saveSettings({
        ...current,
        enabled: true,
        location,
        ...(isNewLocation
          ? { lastBackupAt: null, lastBackupFingerprint: null, fileUri: null, fileSignature: null }
          : {}),
      });
    } catch (saveError) {
      reportAutoBackupFailure('save', saveError);
      showError(t('profile.saveFailed'));
      return;
    }
    setError(null);
    errorToastShownRef.current = false;
    await runNow();
  }, [runNow, saveSettings, showError, t]);

  /**
   * Returns the current backup file, writing it first unless it is exactly the file the last
   * successful backup wrote (it may have been deleted, changed, or left empty by a failed
   * write), or `null` after telling the user why there is none.
   */
  const ensureBackupFile = useCallback(async (): Promise<string | null> => {
    const current = settingsRef.current;
    const signature = readFileSignature(current?.fileUri ?? null);
    if (
      current?.fileUri &&
      !sweepNextRef.current &&
      signature !== null &&
      signature === current.fileSignature
    ) {
      return current.fileUri;
    }
    forceNextRef.current = true;
    await runner.run();
    const outcome = outcomeRef.current;
    const written = settingsRef.current?.fileUri ?? null;
    if (outcome === 'success' && written) {
      return written;
    }
    if (outcome === 'notReady') {
      showError(t('profile.autoBackupDataNotLoaded'));
    } else if (outcome === 'folderUnavailable' || outcome === 'writeFailed') {
      errorToastShownRef.current = true;
      showError(errorMessage(outcome));
    }
    return null;
  }, [errorMessage, runner, showError, t]);

  const openBackupFile = useCallback(async () => {
    const fileUri = await ensureBackupFile();
    if (!fileUri) return;
    try {
      await openAutoBackupFile(fileUri);
    } catch (openError) {
      reportAutoBackupFailure('open', openError);
      showError(t('profile.autoBackupOpenFailed'));
    }
  }, [ensureBackupFile, showError, t]);

  /** Shares the file as it is on the device, so the user sees exactly what was backed up. */
  const shareBackupFile = useCallback(async () => {
    const fileUri = await ensureBackupFile();
    const name = dataRef.current.fileName;
    if (!fileUri || !name) return;
    try {
      const content = await readAutoBackupFile(fileUri);
      if (content === null) {
        throw new Error('Backup file disappeared before sharing');
      }
      await shareJournalExportFile(
        { filename: name, content, mimeType: 'application/json', uti: 'public.json' },
        t('profile.autoBackupShare'),
      );
    } catch (shareError) {
      reportAutoBackupFailure('share', shareError);
      showError(t('profile.autoBackupShareFailed'));
    }
  }, [ensureBackupFile, showError, t]);

  const flushPendingBackup = useCallback(async () => {
    try {
      await runner.run();
    } catch (flushError) {
      // Never block signing out; the next sign-in rewrites the backup.
      reportAutoBackupFailure('write', flushError);
    }
  }, [runner]);

  const disable = useCallback(async () => {
    const current = settingsRef.current ?? DEFAULT_AUTO_BACKUP_SETTINGS;
    try {
      // Keep the folder so the picker can start there if backup is turned on again.
      await saveSettings({ ...current, enabled: false });
    } catch (saveError) {
      reportAutoBackupFailure('save', saveError);
      showError(t('profile.saveFailed'));
      return;
    }
    setError(null);
  }, [saveSettings, showError, t]);

  return {
    isSupported,
    needsFolderPicker: autoBackupNeedsFolderPicker(),
    isLoaded: settings !== null,
    enabled,
    location: settings?.location ?? null,
    fileName,
    lastBackupAt: settings?.lastBackupAt ?? null,
    isWriting,
    error: enabled ? error : null,
    enable: chooseLocation,
    disable,
    changeFolder: chooseLocation,
    openBackupFile,
    flushPendingBackup,
    shareBackupFile,
  };
}
