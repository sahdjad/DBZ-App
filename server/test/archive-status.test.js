import test from 'node:test';
import assert from 'node:assert/strict';
import { archiveStatus, archiveRunning, archiveFinished } from '../archiveStatus.js';

test('Archivstatus zeigt nur geprüfte Tage und niemals Schlüssel oder Pfade', () => {
  process.env.DBZ_ARCHIVE_AUTO='0';
  assert.deepEqual(archiveStatus(),{state:'disabled'});
  process.env.DBZ_ARCHIVE_AUTO='1';
  process.env.DBZ_ARCHIVE_DIR='/test';
  process.env.DBZ_ARCHIVE_PASSWORD='';
  assert.deepEqual(archiveStatus(),{state:'incomplete'});
  process.env.DBZ_ARCHIVE_PASSWORD='test'.repeat(6);
  archiveRunning();
  assert.equal(archiveStatus().state,'running');
  archiveFinished('2026-03-01',true);
  assert.deepEqual(archiveStatus(),{state:'verified',verifiedDay:'2026-03-01'});
  archiveFinished('2026-03-02',false);
  assert.deepEqual(archiveStatus(),{state:'failed',verifiedDay:'2026-03-01'});
});
