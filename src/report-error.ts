type ReportExtra = {
  tags?: Record<string, string>;
};

type ErrorReporter = {
  captureException: (error: unknown) => void;
  captureMessage: (message: string, extra?: ReportExtra) => void;
};

let reporter: ErrorReporter | null = null;

export function registerErrorReporter(next: ErrorReporter | null): void {
  reporter = next;
}

export function reportUnhandled(error: unknown): void {
  reporter?.captureException(error);
}

export type AutoBackupFailureStage = 'load' | 'save' | 'pick' | 'write' | 'open' | 'share';

/** Code only: native file-system messages can contain folder paths. */
export function reportAutoBackupFailure(stage: AutoBackupFailureStage, error: unknown): void {
  const code = (error as { code?: unknown } | null)?.code;
  reporter?.captureMessage('auto_backup_failure', {
    tags: {
      auto_backup_stage: stage,
      auto_backup_code:
        typeof code === 'string' ? code : error instanceof Error ? error.name : 'unknown',
    },
  });
}

/** Code only. Callers must not pass journal values or raw database messages. */
export function reportSupabaseFailure(code: string): void {
  reporter?.captureMessage('supabase_failure', {
    tags: { supabase_code: code },
  });
}
