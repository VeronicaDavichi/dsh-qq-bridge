// Workspace 管理（001 机制 6）的单测。
// 跑法：node test/workspace.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ensureAccountWorkspace } from '../src/workspace.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const tmpRoot = path.join(os.tmpdir(), `qqbridge-ws-${Date.now()}`);

function mockRegistry() {
  const created = [];
  const titled = [];
  return {
    created,
    titled,
    async create(dir, title) {
      created.push({ dir, title });
      return {
        title,
        setTitle: async (t) => { titled.push(t); },
      };
    },
  };
}

const logs = [];
const log = (m) => logs.push(m);

console.log('=== ensureAccountWorkspace ===');

await t('标题格式是 QQ:昵称（QQ号）', async () => {
  const reg = mockRegistry();
  const r = await ensureAccountWorkspace(reg, {
    rootDir: tmpRoot, accountQQ: '2751722562', accountName: '测试机器鱼', log,
  });
  assert.ok(r, '应返回结果');
  assert.strictEqual(r.title, 'QQ:测试机器鱼（2751722562）');
});

await t('目录真的被创建', async () => {
  const reg = mockRegistry();
  const r = await ensureAccountWorkspace(reg, {
    rootDir: tmpRoot, accountQQ: '123456', accountName: '小鱼', log,
  });
  assert.ok(fs.existsSync(r.dir), `目录应存在: ${r.dir}`);
});

await t('没有昵称时退回 QQ:QQ号', async () => {
  const reg = mockRegistry();
  const r = await ensureAccountWorkspace(reg, {
    rootDir: tmpRoot, accountQQ: '999', accountName: '', log,
  });
  assert.strictEqual(r.title, 'QQ:999');
});

await t('没有 registry 返回 null', async () => {
  const r = await ensureAccountWorkspace(null, {
    rootDir: tmpRoot, accountQQ: '1', accountName: 'x', log,
  });
  assert.strictEqual(r, null);
});

await t('没有 QQ 号返回 null', async () => {
  const reg = mockRegistry();
  const r = await ensureAccountWorkspace(reg, {
    rootDir: tmpRoot, accountQQ: '', accountName: 'x', log,
  });
  assert.strictEqual(r, null);
});

await t('已存在的 workspace 标题不符时会 setTitle', async () => {
  const titled = [];
  const reg = {
    async create(dir, title) {
      // 模拟：已有 workspace，标题是旧的
      return { title: '旧标题', setTitle: async (t) => titled.push(t) };
    },
  };
  await ensureAccountWorkspace(reg, {
    rootDir: tmpRoot, accountQQ: '888', accountName: '新名', log,
  });
  assert.deepStrictEqual(titled, ['QQ:新名（888）']);
});

await t('create 抛错返回 null 不崩', async () => {
  const reg = { async create() { throw new Error('registry 挂了'); } };
  const r = await ensureAccountWorkspace(reg, {
    rootDir: tmpRoot, accountQQ: '1', accountName: 'x', log,
  });
  assert.strictEqual(r, null);
  assert.ok(logs.some((l) => l.includes('创建失败')));
});

// 清理
try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
