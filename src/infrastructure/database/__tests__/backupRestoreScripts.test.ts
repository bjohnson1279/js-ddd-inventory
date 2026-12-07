import fs from 'fs';
import path from 'path';

describe('Database Backup & Restore Helper Scripts (1.1)', () => {
  const dbInfraDir = path.resolve(__dirname, '../../../../infra/db');

  test('all shell and PowerShell backup/restore scripts exist and are non-empty', () => {
    for (const file of ['backup.sh', 'restore.sh', 'backup.ps1', 'restore.ps1']) {
      const fullPath = path.join(dbInfraDir, file);
      expect(fs.existsSync(fullPath)).toBe(true);
      expect(fs.statSync(fullPath).size).toBeGreaterThan(0);
    }
  });

  test('backup.sh enforces bash shebang, pg_dump + gzip pipeline, and PIPESTATUS verification', () => {
    const content = fs.readFileSync(path.join(dbInfraDir, 'backup.sh'), 'utf8');
    expect(content.startsWith('#!/bin/bash')).toBe(true);
    expect(content).toContain('pg_dump');
    expect(content).toContain('gzip');
    expect(content).toContain('PIPESTATUS[0]');
    expect(content).toContain('PIPESTATUS[1]');
    expect(content).toContain('DB_USER=${DB_USER:-postgres}');
    expect(content).toContain('DB_NAME=${DB_NAME:-inventory}');
  });

  test('restore.sh validates backup file argument, checks existence, and pipes gunzip to psql', () => {
    const content = fs.readFileSync(path.join(dbInfraDir, 'restore.sh'), 'utf8');
    expect(content.startsWith('#!/bin/bash')).toBe(true);
    expect(content).toMatch(/if \[ -z "\$1" \]/);
    expect(content).toMatch(/if \[ ! -f "\$BACKUP_FILE" \]/);
    expect(content).toContain('gunzip -c');
    expect(content).toContain('psql');
    expect(content).toContain('PIPESTATUS[0]');
    expect(content).toContain('PIPESTATUS[1]');
  });

  test('PowerShell helpers reference pg_dump and psql', () => {
    const backupPs1 = fs.readFileSync(path.join(dbInfraDir, 'backup.ps1'), 'utf8');
    const restorePs1 = fs.readFileSync(path.join(dbInfraDir, 'restore.ps1'), 'utf8');
    expect(backupPs1).toContain('pg_dump');
    expect(restorePs1).toContain('psql');
  });
});
