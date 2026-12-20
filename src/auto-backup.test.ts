import { describe, expect, it } from 'vitest';
import {
  createCoalescingRunner,
  formatBackupFolderLabel,
  getAutoBackupFileName,
  getAutoBackupFingerprint,
  hashString,
} from './auto-backup';

const input = {
  weightEntries: [
    { date: '2026-11-17', weightKg: 75.5, createdAt: '2026-11-17', updatedAt: '2026-11-17' },
  ],
  heightEntries: [{ effectiveDate: '2026-01-01', heightCm: 180 }],
  birthDate: '1990-01-01',
  sex: null,
};
const FILE = 'weigh-way-export-a@example.com.json';

describe('getAutoBackupFingerprint', () => {
  it('is stable for the same data', () => {
    expect(getAutoBackupFingerprint(input, FILE)).toBe(
      getAutoBackupFingerprint(JSON.parse(JSON.stringify(input)), FILE),
    );
  });

  it.each([
    ['weight', { weightEntries: [{ ...input.weightEntries[0], weightKg: 75.4 }] }],
    ['removed weigh-in', { weightEntries: [] }],
    ['height', { heightEntries: [{ effectiveDate: '2026-01-01', heightCm: 181 }] }],
    ['birth date', { birthDate: '1990-01-02' }],
    ['sex', { sex: 'female' as const }],
  ])('changes when the %s changes', (_label, patch) => {
    expect(getAutoBackupFingerprint({ ...input, ...patch }, FILE)).not.toBe(
      getAutoBackupFingerprint(input, FILE),
    );
  });

  it('changes when the file name changes', () => {
    expect(getAutoBackupFingerprint(input, 'weigh-way-export-b@example.com.json')).not.toBe(
      getAutoBackupFingerprint(input, FILE),
    );
  });
});

describe('getAutoBackupFileName', () => {
  it('names the file after the account email', () => {
    expect(getAutoBackupFileName(' Jane.Doe+fit@Example.com ', 'user-id')).toBe(
      'weigh-way-export-jane.doe+fit@example.com.json',
    );
  });

  it('escapes characters that are unsafe in file names', () => {
    expect(getAutoBackupFileName('a/b\\c:d*e@x.com', 'user-id')).toBe(
      'weigh-way-export-a~2fb~5cc~3ad~2ae@x.com.json',
    );
    expect(getAutoBackupFileName('zoë@x.com', 'user-id')).toBe(
      'weigh-way-export-zo~c3~ab@x.com.json',
    );
  });

  it('never gives different emails the same file', () => {
    const emails = [
      "o'neil@x.com",
      'o_neil@x.com',
      'o~27neil@x.com',
      'o neil@x.com',
      'o%27neil@x.com',
    ];
    const names = emails.map((email) => getAutoBackupFileName(email, 'user-id'));
    expect(new Set(names).size).toBe(emails.length);
  });

  it('falls back to a short account id without an email', () => {
    expect(getAutoBackupFileName(null, '0f3a9c2e-1111-2222')).toBe(
      'weigh-way-export-0f3a9c2e.json',
    );
    expect(getAutoBackupFileName('  ', '0f3a9c2e-1111-2222')).toBe(
      'weigh-way-export-0f3a9c2e.json',
    );
  });
});

describe('hashString', () => {
  it('distinguishes similar strings', () => {
    expect(hashString('{"a":1}')).not.toBe(hashString('{"a":2}'));
    expect(hashString('')).toBe(hashString(''));
  });
});

describe('formatBackupFolderLabel', () => {
  it.each([
    [
      'content://com.android.externalstorage.documents/tree/primary%3ADocuments%2FWeighWay',
      'Documents/WeighWay',
    ],
    ['content://com.android.externalstorage.documents/tree/primary%3A', '/'],
    [
      'content://com.android.externalstorage.documents/tree/1A2B-3C4D%3ABackups',
      '1A2B-3C4D/Backups',
    ],
    ['content://com.android.providers.downloads.documents/tree/downloads', 'downloads'],
    ['content://other/provider', 'content://other/provider'],
    ['content://x/tree/%E0%A4%A', 'content://x/tree/%E0%A4%A'],
  ])('formats %s', (uri, label) => {
    expect(formatBackupFolderLabel(uri)).toBe(label);
  });
});

describe('createCoalescingRunner', () => {
  it('runs one task at a time and coalesces requests made during a run into one rerun', async () => {
    const releases: (() => void)[] = [];
    let active = 0;
    let maxActive = 0;
    const runner = createCoalescingRunner(
      () =>
        new Promise<void>((resolve) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          releases.push(() => {
            active -= 1;
            resolve();
          });
        }),
    );

    const first = runner.run();
    const second = runner.run();
    const third = runner.run();
    expect(releases).toHaveLength(1);

    releases[0]();
    await Promise.resolve();
    await Promise.resolve();
    expect(releases).toHaveLength(2);
    releases[1]();
    await Promise.all([first, second, third]);

    expect(releases).toHaveLength(2);
    expect(maxActive).toBe(1);
  });

  it('starts a new run after the previous one finished, even if it failed', async () => {
    let calls = 0;
    const runner = createCoalescingRunner(async () => {
      calls += 1;
      if (calls === 1) throw new Error('boom');
    });

    await expect(runner.run()).rejects.toThrow('boom');
    await runner.run();
    expect(calls).toBe(2);
  });
});
