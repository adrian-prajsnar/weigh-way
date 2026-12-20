import { BuildJournalJsonInput } from './journal-export';

const AUTO_BACKUP_FILE_PREFIX = 'weigh-way-export-';

const FILE_NAME_SAFE_CHAR = /^[a-z0-9._@+-]$/;

/** `~` plus the UTF-8 bytes in hex. `~` itself is escaped, so the encoding is reversible. */
function escapeFileNameChar(char: string): string {
  if (FILE_NAME_SAFE_CHAR.test(char)) {
    return char;
  }
  let encoded: string;
  try {
    encoded = encodeURIComponent(char);
  } catch {
    // A lone surrogate cannot be UTF-8 encoded; `u` keeps it distinct from byte escapes.
    return `~u${char.charCodeAt(0).toString(16)}~`;
  }
  if (!encoded.startsWith('%')) {
    // Characters such as ' ( ) ! * ~ are left as-is by encodeURIComponent.
    encoded = `%${char.charCodeAt(0).toString(16).padStart(2, '0')}`;
  }
  return encoded.replace(/%/g, '~').toLowerCase();
}

/**
 * Per-account backup file name, so accounts sharing a phone (or a picked folder) never
 * overwrite each other. Uses the sign-in email so the file is easy to recognise; characters
 * that are unsafe in file names are escaped rather than replaced, so different emails can
 * never share a file.
 */
export function getAutoBackupFileName(email: string | null | undefined, userId: string): string {
  const owner = (email?.trim() || userId.slice(0, 8)).toLowerCase();
  return `${AUTO_BACKUP_FILE_PREFIX}${Array.from(owner, escapeFileNameChar).join('')}.json`;
}

/**
 * Stable digest of what the backup file holds, including its name so a renamed file is
 * rewritten. `exportedAt` is left out so an unchanged journal is not rewritten on every
 * app start.
 */
export function getAutoBackupFingerprint(
  input: Omit<BuildJournalJsonInput, 'now'>,
  fileName: string,
): string {
  return hashString(
    JSON.stringify([
      fileName,
      input.birthDate,
      input.sex,
      input.heightEntries,
      input.weightEntries,
    ]),
  );
}

/** cyrb53: fast non-cryptographic 53-bit hash, enough to detect content changes. */
export function hashString(value: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * Readable label for an Android Storage Access Framework tree URI, e.g.
 * `content://com.android.externalstorage.documents/tree/primary%3ADocuments%2FWeighWay`
 * becomes `Documents/WeighWay`.
 */
export function formatBackupFolderLabel(uri: string): string {
  const match = /\/tree\/([^/]+)/.exec(uri);
  if (!match) {
    return uri;
  }

  let documentId: string;
  try {
    documentId = decodeURIComponent(match[1]);
  } catch {
    return uri;
  }

  const separator = documentId.indexOf(':');
  if (separator === -1) {
    return documentId;
  }
  const volume = documentId.slice(0, separator);
  const path = documentId.slice(separator + 1);
  if (volume === 'primary') {
    return path || '/';
  }
  return path ? `${volume}/${path}` : volume;
}

/**
 * Runs `task` one at a time. A request made while a run is in progress is coalesced into
 * a single follow-up run, so the latest data is always written last.
 */
export function createCoalescingRunner(task: () => Promise<void>) {
  let running: Promise<void> | null = null;
  let rerunRequested = false;

  const loop = async () => {
    try {
      do {
        rerunRequested = false;
        await task();
      } while (rerunRequested);
    } finally {
      running = null;
    }
  };

  return {
    run(): Promise<void> {
      if (running) {
        rerunRequested = true;
        return running;
      }
      running = loop();
      return running;
    },
  };
}
