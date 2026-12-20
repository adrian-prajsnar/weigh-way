import { useState } from 'react';
import { ActivityIndicator, Platform, Pressable, Text, View } from 'react-native';
import { formatBackupFolderLabel } from '../auto-backup';
import { useSharedAutoBackup } from '../context/auto-backup-context';
import { useTranslation } from '../i18n/language-context';
import { getDateLocale } from '../i18n/resolve-locale';
import { useAppStyles } from '../theme/styles';
import { useColors } from '../theme/theme-context';
import { SettingSwitch } from './setting-switch';

/** Profile controls for the on-device JSON backup. Renders nothing where it is unsupported. */
export function AutoBackupSection() {
  const styles = useAppStyles();
  const colors = useColors();
  const { t, locale } = useTranslation();
  const backup = useSharedAutoBackup();
  const [isBusy, setIsBusy] = useState(false);

  if (!backup.isSupported) {
    return null;
  }

  const run = (action: () => Promise<void>) => {
    if (isBusy) return;
    setIsBusy(true);
    void action().finally(() => setIsBusy(false));
  };

  const controlsDisabled = isBusy || backup.isWriting || !backup.isLoaded;
  const lastBackupLabel = backup.lastBackupAt
    ? t('profile.autoBackupLastBackup', {
        time: new Date(backup.lastBackupAt).toLocaleString(getDateLocale(locale), {
          dateStyle: 'medium',
          timeStyle: 'short',
        }),
      })
    : t('profile.autoBackupNeverBackedUp');
  const errorLabel =
    backup.error === 'folderUnavailable'
      ? t('profile.autoBackupFolderUnavailable')
      : backup.error === 'writeFailed'
        ? t('profile.autoBackupFailed')
        : null;

  return (
    <>
      <View style={styles.divider} />
      <View style={styles.settingRow}>
        <View style={styles.settingText}>
          <Text style={styles.settingLabel}>{t('profile.autoBackup')}</Text>
          <Text style={styles.settingHint}>{t('profile.autoBackupHint')}</Text>
          {!backup.enabled && backup.needsFolderPicker ? (
            <Text style={styles.settingHint}>{t('profile.autoBackupAndroidFolderHint')}</Text>
          ) : null}
        </View>
        <SettingSwitch
          value={backup.enabled}
          disabled={controlsDisabled}
          onValueChange={(next) => run(next ? backup.enable : backup.disable)}
          trackColor={{ false: colors.borderStrong, true: colors.accentBorder }}
          thumbColor={backup.enabled ? colors.accent : colors.surfaceMuted}
        />
      </View>

      {backup.enabled ? (
        <>
          {backup.location?.kind === 'directory' ? (
            <Text style={styles.settingHint}>
              {t('profile.autoBackupFolder', {
                folder: formatBackupFolderLabel(backup.location.uri),
                filename: backup.fileName ?? '',
              })}
            </Text>
          ) : (
            <>
              <Text style={styles.settingHint}>
                {t(
                  Platform.OS === 'ios' && Platform.isPad
                    ? 'profile.autoBackupIpadLocation'
                    : 'profile.autoBackupIosLocation',
                  { filename: backup.fileName ?? '' },
                )}
              </Text>
              <Text style={styles.settingHintWarning}>
                {t('profile.autoBackupIosUninstallWarning')}
              </Text>
            </>
          )}
          <Text style={styles.settingHint}>{lastBackupLabel}</Text>
          {errorLabel ? <Text style={styles.settingHintWarning}>{errorLabel}</Text> : null}

          {backup.needsFolderPicker ? (
            <Pressable
              style={({ pressed }) => [
                styles.secondaryButton,
                controlsDisabled && styles.buttonDisabled,
                pressed && !controlsDisabled && styles.buttonPressed,
              ]}
              onPress={() => run(backup.changeFolder)}
              disabled={controlsDisabled}
            >
              <Text style={styles.secondaryButtonText}>{t('profile.autoBackupChangeFolder')}</Text>
            </Pressable>
          ) : null}
          <Pressable
            style={({ pressed }) => [
              styles.secondaryButton,
              controlsDisabled && styles.buttonDisabled,
              pressed && !controlsDisabled && styles.buttonPressed,
            ]}
            onPress={() => run(backup.shareBackupFile)}
            disabled={controlsDisabled}
          >
            <Text style={styles.secondaryButtonText}>{t('profile.autoBackupShare')}</Text>
          </Pressable>
          <Pressable
            style={({ pressed }) => [
              styles.secondaryButton,
              controlsDisabled && styles.buttonDisabled,
              pressed && !controlsDisabled && styles.buttonPressed,
            ]}
            onPress={() => run(backup.openBackupFile)}
            disabled={controlsDisabled}
          >
            {backup.isWriting ? (
              <ActivityIndicator color={colors.accent} />
            ) : (
              <Text style={styles.secondaryButtonText}>{t('profile.autoBackupOpen')}</Text>
            )}
          </Pressable>
        </>
      ) : null}
    </>
  );
}
