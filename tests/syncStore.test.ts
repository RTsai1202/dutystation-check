import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { createServer } from './fakeDb.ts';

const seed = () => ({
  state: { checkedItems: { a: true }, handoverItems: [{ id: 'h1', label: '交接甲', statusId: 's' }] },
  trash: [{ id: 'x', label: '舊', statusId: 's', trashedAt: 1 }],
  workRecords: [{ id: 'r1', title: '紀錄', content: '內容' }],
  workRecordsInitialized: true,
});

const withClock = (fn: () => void) => () => {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  try { fn(); } finally { mock.timers.reset(); }
};

test('剛寫入的 2 秒內別台改了資料，2 秒後看得到', withClock(() => {
  const server = createServer(seed());
  const device = server.connect();
  device.store.saveState({ a: true, b: true }, seed().state.handoverItems);
  mock.timers.tick(500);
  server.remote('workRecords', [{ id: 'r2', title: '別台新增', content: '內容' }]);
  mock.timers.tick(2000);
  assert.equal(device.view().workRecords[0].id, 'r2');
}));

test('只有自己寫入時，不會把畫面資料重套一次（不閃動、游標不跳）', withClock(() => {
  const server = createServer(seed());
  const device = server.connect();
  // 連續打字
  for (const label of ['交', '交接', '交接事']) {
    device.store.saveState({ a: true }, [{ id: 'h1', label, statusId: 's' }]);
    mock.timers.tick(300);
  }
  mock.timers.tick(10_000);
  assert.equal(device.received.length, 1);
}));

test('2 秒內收到別台資料後自己又打字，等停手才套用，且含自己最後打的字', withClock(() => {
  const server = createServer(seed());
  const device = server.connect();
  device.store.saveState({ a: true }, [{ id: 'h1', label: '甲', statusId: 's' }]);
  server.remote('trash', []);
  mock.timers.tick(1500);
  device.store.saveState({ a: true }, [{ id: 'h1', label: '甲乙', statusId: 's' }]);
  mock.timers.tick(1500);
  assert.equal(device.received.length, 1, '最後一次寫入不到 2 秒，不套用');
  mock.timers.tick(600);
  assert.equal(device.view().state.handoverItems[0].label, '甲乙');
  assert.equal(device.view().trash, undefined);
}));

test('收到別台更新後，把同樣內容交回來存，不寫入資料庫', withClock(() => {
  const server = createServer(seed());
  const device = server.connect();
  server.remote('state/checkedItems/c', true);
  const data = device.view();
  device.store.saveState(data.state.checkedItems, data.state.handoverItems);
  device.store.saveWorkRecords(data.workRecords);
  device.store.saveTrash(data.trash);
  device.store.saveWorkRecordGroups([]);
  assert.deepEqual(device.writes, []);
}));

test('內容真的不同（例如清掉過期垃圾）仍會寫入', withClock(() => {
  const server = createServer(seed());
  const device = server.connect();
  device.store.saveTrash([]);
  assert.equal(server.read().trash, undefined);
}));

test('空資料庫也會送出首次讀取結果', withClock(() => {
  const device = createServer(null).connect();
  assert.equal(device.received.length, 1);
}));

test('切換帳號或離開後，不再套用排隊中的資料', withClock(() => {
  const server = createServer(seed());
  const device = server.connect();
  device.store.saveState({ a: true, b: true }, []);
  server.remote('trash', []);
  device.store.dispose();
  mock.timers.tick(5000);
  assert.equal(device.received.length, 1);
}));
