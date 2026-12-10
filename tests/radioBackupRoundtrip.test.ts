import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { normalizeRadioItems, normalizeRadioLog } from '../radioInventory.ts';

// 用最新的正式資料備份（backups/ 不入版控，沒有就略過）確認讀取不會遺失欄位
const dir = new URL('../backups/', import.meta.url);
const files = existsSync(dir) ? readdirSync(dir).filter(f => /^dutystation-.*\.json$/.test(f)).sort() : [];

test('正式資料讀進來再存回去，內容不變', { skip: files.length === 0 }, () => {
  const data = JSON.parse(readFileSync(new URL(files[files.length - 1], dir), 'utf-8'));
  const raw = data?.radioInventory?.items || [];
  const items = normalizeRadioItems(raw);
  assert.equal(items.length, raw.length);
  assert.deepEqual(normalizeRadioItems(JSON.parse(JSON.stringify(items))), items);
  raw.forEach((r: any, i: number) => {
    for (const key of ['id', 'category', 'code', 'plate', 'status', 'note'] as const) {
      assert.equal(items[i][key], r[key] ?? '', `${r.code} ${key}`);
    }
  });
  const log = data?.radioInventory?.log || [];
  assert.equal(normalizeRadioLog(log, Math.max(...log.map((e: any) => e.at), 0)).length, log.length);
});
