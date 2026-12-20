import { createContext, ReactNode, useContext } from 'react';
import { AutoBackupState, useAutoBackup } from '../hooks/use-auto-backup';

const AutoBackupContext = createContext<AutoBackupState | null>(null);

/** Keeps the on-device JSON backup in sync with the signed-in user's journal. */
export function AutoBackupProvider({ children }: { children: ReactNode }) {
  const value = useAutoBackup();
  return <AutoBackupContext.Provider value={value}>{children}</AutoBackupContext.Provider>;
}

export function useSharedAutoBackup(): AutoBackupState {
  const context = useContext(AutoBackupContext);
  if (!context) {
    throw new Error('useSharedAutoBackup must be used within AutoBackupProvider');
  }
  return context;
}
