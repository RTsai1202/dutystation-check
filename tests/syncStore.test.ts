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

// 兩台裝置各改不同的東西，後寫的那台還沒套用前一台的改動
const stale = (initial: any, act: (a: any, b: any, server: ReturnType<typeof createServer>) => void) => withClock(() => {
  const server = createServer(initial);
  const a = server.connect();
  const b = server.connect();
  // b 剛寫過東西，2 秒內不會套用 a 的改動
  b.store.saveWorkRecordGroups([{ id: 'g', title: '群組' }]);
  act(a, b, server);
});
const items = () => seed().state.handoverItems;

test('兩台勾不同項目，兩個都留著', stale(seed(), (a, b, server) => {
  a.store.saveState({ a: true, b: true }, items());
  b.store.saveState({ a: true, c: true }, items());
  assert.deepEqual(server.read().state.checkedItems, { a: true, b: true, c: true });
}));

test('一台改交接、另一台勾選，互不蓋掉', stale(seed(), (a, b, server) => {
  a.store.saveState({ a: true }, [{ id: 'h1', label: '改過', statusId: 's' }]);
  b.store.saveState({ a: true, c: true }, items());
  assert.equal(server.read().state.handoverItems[0].label, '改過');
  mock.timers.tick(3000);
  assert.equal(b.view().state.handoverItems[0].label, '改過');
  assert.equal(b.view().state.checkedItems.c, true);
}));

// 別台把「乙」從基本事項搬到時段，這台還沒看到就改了其中一邊
const config = { basic: [{ id: '甲' }, { id: '乙' }], shifts: [{ id: 's', tasks: [{ id: '丙' }] }], statuses: [{ id: 'p' }] };
for (const [side, basic, shifts] of [
  ['基本事項', [{ id: '甲', label: '改名' }, { id: '乙' }], config.shifts],
  ['時段項目', config.basic, [{ id: 's', tasks: [{ id: '丙', label: '改名' }] }]],
] as const) {
  test(`別台搬動項目時這台改${side}：項目不會不見，也不會變兩份`, stale({ config }, (a, b, server) => {
    a.store.saveConfig([{ id: '甲' }], [{ id: 's', tasks: [{ id: '丙' }, { id: '乙' }] }], config.statuses);
    b.store.saveConfig(basic, shifts, config.statuses);
    const saved = server.read().config;
    const ids = [...saved.basic, ...saved.shifts[0].tasks].map((t: any) => t.id).sort();
    assert.deepEqual(ids, ['丙', '乙', '甲']);
  }));
}

test('項目設定沒有變就不寫，舊資料留在設定裡的其他欄位也不會被刪', () => {
  const server = createServer({ config: { ...config, dutyLog: { title: '舊' } } });
  const device = server.connect();
  device.store.saveConfig(config.basic, config.shifts, config.statuses);
  assert.deepEqual(device.writes, []);
});

test('清空勾選會刪掉鍵，結果和整包寫回相同', () => {
  const server = createServer(seed());
  const a = server.connect();
  a.store.saveState({ b: false }, []);
  assert.deepEqual(server.read().state, { checkedItems: { b: false } });
  a.store.saveState({}, []);
  assert.equal(server.read().state, undefined);
});
