import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AutoBackupFolderUnavailableError,
  getAutoBackupFileSignature,
  openAutoBackupFile,
  pickAutoBackupLocation,
  readAutoBackupFile,
  writeAutoBackupFile,
} from './auto-backup-file';

type StoredFile = { content: string; modified: number };

const fs = vi.hoisted(() => ({
  platform: 'android' as 'android' | 'ios',
  /** SAF tree document ID of the picked folder, e.g. `primary:Documents` or `primary:`. */
  treeId: 'primary:Documents',
  /** Fake SAF folder: display name -> file. */
  folder: new Map<string, StoredFile>(),
  folderExists: true,
  /** Fake app sandbox: uri -> file. */
  sandbox: new Map<string, StoredFile>(),
  clock: 0,
  failWritesTo: null as string | null,
  /** Mirrors iOS: `move` with overwrite deletes the destination, then may fail to move. */
  failMoveAfterRemovingDestination: false,
  failMove: false,
  pickDirectoryAsync: vi.fn(),
  startActivityAsync: vi.fn(),
  openURL: vi.fn(),
}));

const TREE_PREFIX = 'content://com.android.externalstorage.documents/tree/';

function treeUri() {
  return `${TREE_PREFIX}${encodeURIComponent(fs.treeId)}`;
}

function documentUri(displayName: string) {
  const parent = fs.treeId.endsWith(':') ? fs.treeId : `${fs.treeId}/`;
  return `${treeUri()}/document/${encodeURIComponent(`${parent}${displayName}`)}`;
}

function displayNameOf(uri: string) {
  const id = decodeURIComponent(uri.split('/document/')[1]);
  const parent = fs.treeId.endsWith(':') ? fs.treeId : `${fs.treeId}/`;
  return id.slice(parent.length);
}

vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return fs.platform;
    },
  },
  Linking: { openURL: fs.openURL },
}));
vi.mock('expo-intent-launcher', () => ({ startActivityAsync: fs.startActivityAsync }));

vi.mock('expo-file-system', () => {
  const isSaf = (uri: string) => uri.startsWith('content://');
  class File {
    uri: string;
    constructor(parent: string | { uri: string }, name?: string) {
      const base = typeof parent === 'string' ? parent : parent.uri;
      this.uri = name ? `${base}/${name}` : base;
    }
    /** Same derivation as expo-file-system: basename of the decoded URI path. */
    get name() {
      return decodeURIComponent(new URL(this.uri).pathname).split('/').at(-1)!;
    }
    private get stored() {
      return isSaf(this.uri) ? fs.folder.get(displayNameOf(this.uri)) : fs.sandbox.get(this.uri);
    }
    get exists() {
      return this.stored !== undefined;
    }
    get size() {
      return this.stored?.content.length ?? 0;
    }
    get lastModified() {
      return this.stored?.modified ?? null;
    }
    async text() {
      return this.stored!.content;
    }
    async write(content: string) {
      const stored = { content, modified: ++fs.clock };
      if (isSaf(this.uri)) {
        const name = displayNameOf(this.uri);
        if (fs.failWritesTo && name.startsWith(fs.failWritesTo)) throw new Error('write failed');
        fs.folder.set(name, stored);
      } else {
        if (fs.failWritesTo && this.name.startsWith(fs.failWritesTo)) {
          throw new Error('write failed');
        }
        fs.sandbox.set(this.uri, stored);
      }
    }
    delete() {
      if (!this.exists) throw new Error('missing');
      if (isSaf(this.uri)) fs.folder.delete(displayNameOf(this.uri));
      else fs.sandbox.delete(this.uri);
    }
    async move(destination: File, options: { overwrite?: boolean }) {
      if (fs.failMove) throw new Error('move failed');
      if (options.overwrite) fs.sandbox.delete(destination.uri);
      if (fs.failMoveAfterRemovingDestination) throw new Error('move failed');
      fs.sandbox.set(destination.uri, fs.sandbox.get(this.uri)!);
      fs.sandbox.delete(this.uri);
      this.uri = destination.uri;
    }
  }
  class Directory {
    static pickDirectoryAsync = fs.pickDirectoryAsync;
    uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    get exists() {
      return fs.folderExists;
    }
    list() {
      if (!isSaf(this.uri)) {
        return [...fs.sandbox.keys()]
          .filter((uri) => uri.startsWith(`${this.uri}/`))
          .map((uri) => new File(uri));
      }
      return [...fs.folder.keys()].map((name) => new File(documentUri(name)));
    }
    createFile(name: string) {
      // Real SAF providers never overwrite: they pick a free display name.
      let displayName = name;
      for (let copy = 1; fs.folder.has(displayName); copy += 1) {
        displayName = name.replace(/(\.json)?$/, ` (${copy})$1`);
      }
      fs.folder.set(displayName, { content: '', modified: ++fs.clock });
      return new File(documentUri(displayName));
    }
  }
  return {
    Directory,
    File,
    Paths: { cache: 'file:///cache', document: 'file:///documents' },
  };
});

const NAME = 'weigh-way-export-a@example.com.json';
const PENDING = 'weigh-way-export-a@example.com.pending-';
const IOS_TARGET = `file:///documents/${NAME}`;
const OTHER = 'weigh-way-export-b@example.com.json';
const firstWrite = { fileName: NAME, previousFileUri: null, sweep: false };

function folderLocation() {
  return { kind: 'directory', uri: treeUri() } as const;
}

function folderContents() {
  return Object.fromEntries([...fs.folder].map(([name, file]) => [name, file.content]));
}

beforeEach(() => {
  fs.platform = 'android';
  fs.treeId = 'primary:Documents';
  fs.folder.clear();
  fs.folderExists = true;
  fs.sandbox.clear();
  fs.clock = 0;
  fs.failWritesTo = null;
  fs.failMoveAfterRemovingDestination = false;
  fs.failMove = false;
  fs.pickDirectoryAsync.mockReset();
  fs.startActivityAsync.mockReset();
  fs.openURL.mockReset();
});

describe('writeAutoBackupFile on Android (picked folder)', () => {
  it.each([
    ['a subfolder', 'primary:Documents'],
    ['the root of a storage volume', 'primary:'],
  ])(
    'replaces an existing backup in %s instead of creating numbered copies',
    async (_label, treeId) => {
      fs.treeId = treeId;
      fs.folder.set(NAME, { content: 'from a previous install', modified: 0 });
      fs.folder.set('notes.txt', { content: 'keep me', modified: 0 });

      const uri = await writeAutoBackupFile(folderLocation(), 'v1', firstWrite);
      await writeAutoBackupFile(folderLocation(), 'v2', {
        ...firstWrite,
        previousFileUri: uri,
        sweep: false,
      });

      expect(folderContents()).toEqual({ [NAME]: 'v2', 'notes.txt': 'keep me' });
    },
  );

  it('replaces a longer backup without leaving stale bytes', async () => {
    const uri = await writeAutoBackupFile(folderLocation(), 'x'.repeat(50), firstWrite);
    const next = await writeAutoBackupFile(folderLocation(), '{}', {
      ...firstWrite,
      previousFileUri: uri,
    });
    expect(folderContents()).toEqual({ [NAME]: '{}' });
    expect(displayNameOf(next)).toBe(NAME);
  });

  it('rescans the folder when the previous backup file is gone', async () => {
    const uri = await writeAutoBackupFile(folderLocation(), 'v1', firstWrite);
    fs.folder.delete(displayNameOf(uri));
    fs.folder.set(`${PENDING}1.json`, { content: 'leftover', modified: 0 });

    await writeAutoBackupFile(folderLocation(), 'v2', {
      ...firstWrite,
      previousFileUri: uri,
      sweep: false,
    });
    expect(folderContents()).toEqual({ [NAME]: 'v2' });
  });

  it('keeps a complete pending copy when the final write fails, until a later write succeeds', async () => {
    const uri = await writeAutoBackupFile(folderLocation(), 'v1', firstWrite);
    fs.failWritesTo = NAME;

    await expect(
      writeAutoBackupFile(folderLocation(), 'v2', {
        ...firstWrite,
        previousFileUri: uri,
        sweep: false,
      }),
    ).rejects.toThrow('write failed');
    const pending = [...fs.folder].filter(([name]) => name.includes('.pending-'));
    expect(pending.map(([, file]) => file.content)).toEqual(['v2']);

    // A second failure still leaves a complete copy.
    await expect(
      writeAutoBackupFile(folderLocation(), 'v3', {
        ...firstWrite,
        previousFileUri: null,
        sweep: true,
      }),
    ).rejects.toThrow('write failed');
    expect(
      [...fs.folder].filter(([name]) => name.includes('.pending-')).map(([, f]) => f.content),
    ).toContain('v3');

    fs.failWritesTo = null;
    await writeAutoBackupFile(folderLocation(), 'v4', {
      ...firstWrite,
      previousFileUri: null,
      sweep: true,
    });
    expect(folderContents()).toEqual({ [NAME]: 'v4' });
  });

  it('leaves the previous backup untouched when the pending write fails', async () => {
    const uri = await writeAutoBackupFile(folderLocation(), 'v1', firstWrite);
    fs.failWritesTo = PENDING;

    await expect(
      writeAutoBackupFile(folderLocation(), 'v2', {
        ...firstWrite,
        previousFileUri: uri,
        sweep: false,
      }),
    ).rejects.toThrow('write failed');
    expect(fs.folder.get(NAME)?.content).toBe('v1');
  });

  it("never touches another account's backup in the same folder", async () => {
    fs.folder.set(OTHER, { content: 'account b', modified: 0 });
    fs.folder.set('weigh-way-export-b@example.com.pending-1.json', { content: 'b', modified: 0 });

    const uri = await writeAutoBackupFile(folderLocation(), 'v1', { ...firstWrite, sweep: true });
    await writeAutoBackupFile(folderLocation(), 'v2', { ...firstWrite, previousFileUri: uri });

    expect(folderContents()).toEqual({
      [NAME]: 'v2',
      [OTHER]: 'account b',
      'weigh-way-export-b@example.com.pending-1.json': 'b',
    });
  });

  it('cleans up only exact leftover names, not look-alike files', async () => {
    const lookAlikes = {
      // Another account whose email domain continues after ours.
      'weigh-way-export-a@example.com.pending-test.org.json': 'other account',
      'weigh-way-export-a@example.com.pending-notes.json': 'user file',
      'weigh-way-export-a@example.com.pending-1.json.txt': 'user file',
    };
    for (const [name, content] of Object.entries(lookAlikes)) {
      fs.folder.set(name, { content, modified: 0 });
    }
    fs.folder.set(`${PENDING}123.json`, { content: 'own leftover', modified: 0 });

    await writeAutoBackupFile(folderLocation(), 'v1', { ...firstWrite, sweep: true });
    expect(folderContents()).toEqual({ [NAME]: 'v1', ...lookAlikes });
  });

  it('removes the file under the old name when the account email changes', async () => {
    const uri = await writeAutoBackupFile(folderLocation(), 'v1', firstWrite);
    await writeAutoBackupFile(folderLocation(), 'v2', {
      fileName: OTHER,
      previousFileUri: uri,
      sweep: false,
    });
    expect(folderContents()).toEqual({ [OTHER]: 'v2' });
  });

  it('reports a folder that is no longer accessible', async () => {
    fs.folderExists = false;
    await expect(writeAutoBackupFile(folderLocation(), 'data', firstWrite)).rejects.toBeInstanceOf(
      AutoBackupFolderUnavailableError,
    );
  });
});

describe('readAutoBackupFile', () => {
  it('reads the written backup and returns null once it is gone', async () => {
    const uri = await writeAutoBackupFile(folderLocation(), '{"v":1}', firstWrite);
    await expect(readAutoBackupFile(uri)).resolves.toBe('{"v":1}');
    fs.folder.delete(NAME);
    await expect(readAutoBackupFile(uri)).resolves.toBeNull();
  });
});

describe('getAutoBackupFileSignature', () => {
  it('changes when the file is rewritten and is null once it is gone', async () => {
    const uri = await writeAutoBackupFile(folderLocation(), 'v1', firstWrite);
    const signature = getAutoBackupFileSignature(uri);
    expect(signature).not.toBeNull();
    expect(getAutoBackupFileSignature(uri)).toBe(signature);

    fs.folder.set(NAME, { content: 'v1', modified: 999 });
    expect(getAutoBackupFileSignature(uri)).not.toBe(signature);

    fs.folder.delete(NAME);
    expect(getAutoBackupFileSignature(uri)).toBeNull();
  });
});

describe('writeAutoBackupFile on iOS (Documents folder)', () => {
  beforeEach(() => {
    fs.platform = 'ios';
  });

  it('moves a fully written temp file over the previous backup', async () => {
    fs.sandbox.set(IOS_TARGET, { content: 'old', modified: 0 });
    await expect(writeAutoBackupFile({ kind: 'documents' }, 'new', firstWrite)).resolves.toBe(
      IOS_TARGET,
    );
    expect([...fs.sandbox.keys()]).toEqual([IOS_TARGET]);
    expect(fs.sandbox.get(IOS_TARGET)?.content).toBe('new');
  });

  it('still leaves a backup when the move fails after removing the old file', async () => {
    fs.sandbox.set(IOS_TARGET, { content: 'old', modified: 0 });
    fs.failMoveAfterRemovingDestination = true;
    await writeAutoBackupFile({ kind: 'documents' }, 'new', firstWrite);
    expect([...fs.sandbox.keys()]).toEqual([IOS_TARGET]);
    expect(fs.sandbox.get(IOS_TARGET)?.content).toBe('new');
  });
});

describe('writeAutoBackupFile on iOS when every write fails', () => {
  it('keeps a complete copy in Documents until a later write succeeds', async () => {
    fs.platform = 'ios';
    fs.sandbox.set(IOS_TARGET, { content: 'old', modified: 0 });
    fs.failMoveAfterRemovingDestination = true;
    fs.failWritesTo = NAME;

    await expect(writeAutoBackupFile({ kind: 'documents' }, 'new', firstWrite)).rejects.toThrow(
      'write failed',
    );
    const kept = [...fs.sandbox].filter(([uri]) => uri.includes('.pending-'));
    expect(kept.map(([uri, file]) => [uri.startsWith('file:///documents/'), file.content])).toEqual(
      [[true, 'new']],
    );

    fs.failMoveAfterRemovingDestination = false;
    fs.failWritesTo = null;
    await writeAutoBackupFile({ kind: 'documents' }, 'newer', firstWrite);
    expect([...fs.sandbox.keys()]).toEqual([IOS_TARGET]);
    expect(fs.sandbox.get(IOS_TARGET)?.content).toBe('newer');
  });

  it("leaves another account's files in Documents alone", async () => {
    fs.platform = 'ios';
    fs.sandbox.set(`file:///documents/${OTHER}`, { content: 'b', modified: 0 });
    await writeAutoBackupFile({ kind: 'documents' }, 'a', firstWrite);
    expect(fs.sandbox.get(`file:///documents/${OTHER}`)?.content).toBe('b');
  });
});

describe('writeAutoBackupFile on iOS with a changed account email', () => {
  it('removes the old file only after the new one is written', async () => {
    fs.platform = 'ios';
    const previous = await writeAutoBackupFile({ kind: 'documents' }, 'v1', firstWrite);
    const next = await writeAutoBackupFile({ kind: 'documents' }, 'v2', {
      fileName: OTHER,
      previousFileUri: previous,
      sweep: false,
    });
    expect(next).toBe(`file:///documents/${OTHER}`);
    expect([...fs.sandbox.keys()]).toEqual([next]);
  });

  it('keeps the old file when writing the new one fails', async () => {
    fs.platform = 'ios';
    const previous = await writeAutoBackupFile({ kind: 'documents' }, 'v1', firstWrite);
    fs.sandbox.set(`file:///documents/${OTHER}`, { content: 'stale', modified: 0 });
    fs.failMove = true;
    await expect(
      writeAutoBackupFile({ kind: 'documents' }, 'v2', {
        fileName: OTHER,
        previousFileUri: previous,
        sweep: false,
      }),
    ).rejects.toThrow('move failed');
    expect(fs.sandbox.get(previous)?.content).toBe('v1');
  });
});

describe('openAutoBackupFile', () => {
  const contentUri = 'content://com.android.externalstorage.documents/tree/x/document/y';

  it('opens the document in a viewer on Android with read access granted', async () => {
    fs.startActivityAsync.mockResolvedValue({ resultCode: 0 });
    await openAutoBackupFile(contentUri);
    expect(fs.startActivityAsync).toHaveBeenCalledExactlyOnceWith('android.intent.action.VIEW', {
      data: contentUri,
      type: 'application/json',
      flags: 1,
    });
  });

  it('falls back to a plain-text viewer when no app opens JSON', async () => {
    fs.startActivityAsync
      .mockRejectedValueOnce(new Error('No Activity found'))
      .mockResolvedValueOnce({ resultCode: 0 });
    await openAutoBackupFile(contentUri);
    expect(fs.startActivityAsync).toHaveBeenLastCalledWith('android.intent.action.VIEW', {
      data: contentUri,
      type: 'text/plain',
      flags: 1,
    });
  });

  it('rejects when no app can open it at all', async () => {
    fs.startActivityAsync.mockRejectedValue(new Error('No Activity found'));
    await expect(openAutoBackupFile(contentUri)).rejects.toThrow('No Activity found');
  });

  it('opens the file in the Files app on iOS', async () => {
    fs.platform = 'ios';
    fs.openURL.mockResolvedValue(undefined);
    await openAutoBackupFile(`file:///var/mobile/App/Documents/${NAME}`);
    expect(fs.openURL).toHaveBeenCalledWith(`shareddocuments:///var/mobile/App/Documents/${NAME}`);
    expect(fs.startActivityAsync).not.toHaveBeenCalled();
  });
});

describe('pickAutoBackupLocation', () => {
  it('uses the Documents folder on iOS without a picker', async () => {
    fs.platform = 'ios';
    await expect(pickAutoBackupLocation(null)).resolves.toEqual({ kind: 'documents' });
    expect(fs.pickDirectoryAsync).not.toHaveBeenCalled();
  });

  it('opens the Android picker at the previous folder', async () => {
    fs.pickDirectoryAsync.mockResolvedValue({ uri: 'content://tree/new' });
    await expect(
      pickAutoBackupLocation({ kind: 'directory', uri: 'content://tree/old' }),
    ).resolves.toEqual({ kind: 'directory', uri: 'content://tree/new' });
    expect(fs.pickDirectoryAsync).toHaveBeenCalledWith('content://tree/old');
  });

  it('resolves null when the picker is cancelled and rethrows other errors', async () => {
    fs.pickDirectoryAsync.mockRejectedValueOnce(
      Object.assign(new Error('cancelled'), { code: 'ERR_PICKER_CANCELLED' }),
    );
    await expect(pickAutoBackupLocation(null)).resolves.toBeNull();

    fs.pickDirectoryAsync.mockRejectedValueOnce(new Error('no activity'));
    await expect(pickAutoBackupLocation(null)).rejects.toThrow('no activity');
  });
});
