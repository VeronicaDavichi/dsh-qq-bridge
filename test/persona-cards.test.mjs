// 人设卡文件层的回归测试 —— spec 010 / Task 1.1~1.2。
//
// 防的回归：
//   ① 名字里的路径分隔符让人设写到 personas/ 目录外（目录穿越）
//   ② 同名静默覆盖（用户辛苦写的东西被冲掉）
//   ③ 写一半断电留下半个文件（没有原子写）
//   ④ 目录不存在时抛错（首次使用就报错，体验极差）
//   ⑤ 单张卡读不出来让整个账号没设（composeCards 该跳过而不是失败）
//
// 跑法：node test/persona-cards.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  safeName,
  personasDir,
  resolveCardPath,
  listCards,
  readCard,
  writeCard,
  deleteCard,
  composeCards,
  MAX_CARD_BYTES,
  MAX_NAME_CHARS,
  resolveProfileDir,
} from '../src/persona-cards.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/** 每个用例一个干净目录 */
async function withDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-'));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

console.log('=== safeName：命名安全 ===');

await t('中文名原样保留', () => {
  assert.strictEqual(safeName('毒舌鱼'), '毒舌鱼');
});

await t('**路径分隔符被去掉**（否则会写到子目录）', () => {
  assert.strictEqual(safeName('我的/人设'), '我的人设');
  assert.strictEqual(safeName('a\\b'), 'ab');
});

await t('**`..` 被清理**（防目录穿越）', () => {
  const s = safeName('../../etc/passwd');
  assert.ok(!s.includes('/'), `不该含斜杠：${s}`);
  assert.ok(!s.includes('..'), `不该含 ..：${s}`);
  assert.strictEqual(s, 'etcpasswd');
});

await t('Windows 非法字符被去掉', () => {
  assert.strictEqual(safeName('a:b*c?d"e<f>g|h'), 'abcdefgh');
});

await t('开头的点被去掉（否则变隐藏文件）', () => {
  assert.strictEqual(safeName('.hidden'), 'hidden');
});

await t('结尾的点被去掉（Windows 会吞掉）', () => {
  assert.strictEqual(safeName('名字.'), '名字');
});

await t('连续空白合并成一个', () => {
  assert.strictEqual(safeName('a   b'), 'a b');
});

await t('超长截断到 64 字符', () => {
  const s = safeName('x'.repeat(200));
  assert.strictEqual(s.length, MAX_NAME_CHARS);
});

await t('**全空白抛错**（不能让人设叫空名）', () => {
  assert.throws(() => safeName('   '), /不能为空/);
  assert.throws(() => safeName(''), /不能为空/);
  assert.throws(() => safeName(null), /不能为空/);
});

await t('全是非法字符也抛错', () => {
  assert.throws(() => safeName('///'), /不能为空/);
  assert.throws(() => safeName('***'), /不能为空/);
});

console.log('\n=== resolveCardPath：双保险防穿越 ===');

await withDir(async (dir) => {
  const base = path.resolve(personasDir(dir));

  await t('正常名字落在 personas 目录内', () => {
    const p = resolveCardPath(dir, '毒舌鱼');
    assert.strictEqual(p, path.join(base, '毒舌鱼.md'));
  });

  await t('恶意名字也落不出去', () => {
    for (const bad of ['../../etc/passwd', '..\\..\\win.ini', '/etc/shadow']) {
      const p = resolveCardPath(dir, bad);
      assert.ok(p.startsWith(base + path.sep), `${bad} 跑出去了：${p}`);
    }
  });
});

console.log('\n=== 写 / 读 / 列 / 删 ===');

await withDir(async (dir) => {
  await t('写入返回 name 和字节数', async () => {
    const r = await writeCard(dir, '毒舌鱼', '# 毒舌\n说话冲');
    assert.strictEqual(r.name, '毒舌鱼');
    assert.ok(r.bytes > 0);
  });

  await t('读回来内容一字不差（含中文与 emoji）', async () => {
    const text = '# 你是一条毒舌的鱼 🐟\n说话冲，但不恶毒。\n\n- 别骂人\n- 可以阴阳';
    await writeCard(dir, 'emoji', text);
    assert.strictEqual(await readCard(dir, 'emoji'), text);
  });

  await t('列表按名字排序', async () => {
    await writeCard(dir, 'B卡', 'b');
    await writeCard(dir, 'A卡', 'a');
    const names = (await listCards(dir)).map((c) => c.name);
    assert.deepStrictEqual(names, ['A卡', 'B卡', 'emoji', '毒舌鱼'].sort((a, b) => a.localeCompare(b)));
  });

  await t('**同名不静默覆盖**', async () => {
    await assert.rejects(() => writeCard(dir, '毒舌鱼', '想覆盖'), /已存在/);
  });

  await t('显式 overwrite 才覆盖', async () => {
    await writeCard(dir, '毒舌鱼', '新版', { overwrite: true });
    assert.strictEqual(await readCard(dir, '毒舌鱼'), '新版');
  });

  await t('renameFrom 改名（旧文件消失、新文件在）', async () => {
    await writeCard(dir, '原名', '内容');
    await writeCard(dir, '新名', '内容', { renameFrom: '原名' });
    const names = (await listCards(dir)).map((c) => c.name);
    assert.ok(names.includes('新名'));
    assert.ok(!names.includes('原名'));
  });

  await t('**原子写：不留 .tmp 残留**', async () => {
    await writeCard(dir, '原子', 'x');
    const files = await fsp.readdir(personasDir(dir));
    assert.deepStrictEqual(files.filter((f) => f.endsWith('.tmp')), []);
  });

  await t('删除返回 deleted:true', async () => {
    await writeCard(dir, '要删的', 'x');
    assert.deepStrictEqual(await deleteCard(dir, '要删的'), { deleted: true });
    assert.ok(!(await listCards(dir)).some((c) => c.name === '要删的'));
  });

  await t('删不存在的不报错（幂等）', async () => {
    assert.deepStrictEqual(await deleteCard(dir, '根本不存在'), { deleted: false });
  });

  await t('读不存在的人设给人话错误', async () => {
    await assert.rejects(() => readCard(dir, '没有这张'), /不存在/);
  });

  await t('超 64KB 拒绝', async () => {
    const huge = 'x'.repeat(MAX_CARD_BYTES + 10);
    await assert.rejects(() => writeCard(dir, '太大了', huge), /太大/);
  });

  await t('空内容允许（用户可能先建后填）', async () => {
    await writeCard(dir, '空的', '');
    assert.strictEqual(await readCard(dir, '空的'), '');
  });
});

console.log('\n=== 目录不存在 / 异常输入 ===');

await withDir(async (dir) => {
  await t('**目录不存在时 listCards 返回空数组**（首次使用）', async () => {
    assert.deepStrictEqual(await listCards(path.join(dir, 'nope')), []);
  });

  await t('首次写会自动创建目录（含父目录）', async () => {
    const deep = path.join(dir, 'a', 'b', 'c');
    await writeCard(deep, '卡', 'x');
    assert.ok(fs.existsSync(path.join(personasDir(deep), '卡.md')));
  });

  await t('非 .md 文件不出现在列表里', async () => {
    await fsp.mkdir(personasDir(dir), { recursive: true });
    await fsp.writeFile(path.join(personasDir(dir), 'note.txt'), 'x');
    await fsp.writeFile(path.join(personasDir(dir), 'ok.md'), 'y');
    const names = (await listCards(dir)).map((c) => c.name);
    assert.deepStrictEqual(names, ['ok']);
  });

  await t('BOM（记事本加的）被去掉', async () => {
    await fsp.mkdir(personasDir(dir), { recursive: true });
    await fsp.writeFile(path.join(personasDir(dir), 'bom.md'), '\ufeff内容');
    assert.strictEqual(await readCard(dir, 'bom'), '内容');
  });
});

console.log('\n=== composeCards：多张拼接 ===');

await withDir(async (dir) => {
  await t('多张按顺序拼，用分隔线隔开', async () => {
    await writeCard(dir, '语气', '说话冲');
    await writeCard(dir, '禁忌', '别提政治');
    const c = await composeCards(dir, ['语气', '禁忌']);
    assert.deepStrictEqual(c.used, ['语气', '禁忌']);
    assert.ok(c.text.includes('说话冲'));
    assert.ok(c.text.includes('别提政治'));
    assert.ok(c.text.indexOf('说话冲') < c.text.indexOf('别提政治'), '顺序要保持');
  });

  await t('**缺一张不影响其他**（missing 单独报）', async () => {
    await writeCard(dir, 'A', 'aa');
    const c = await composeCards(dir, ['A', '不存在的', 'B也不在']);
    assert.deepStrictEqual(c.used, ['A']);
    assert.deepStrictEqual(c.missing, ['不存在的', 'B也不在']);
    assert.strictEqual(c.text, 'aa');
  });

  await t('空列表 → 空 text', async () => {
    const c = await composeCards(dir, []);
    assert.strictEqual(c.text, '');
    assert.deepStrictEqual(c.used, []);
  });

  await t('非数组输入不崩', async () => {
    assert.strictEqual((await composeCards(dir, null)).text, '');
    assert.strictEqual((await composeCards(dir, undefined)).text, '');
  });

  await t('白内容不算用上（空卡不长出空段落）', async () => {
    await writeCard(dir, '空的', '   ');
    const c = await composeCards(dir, ['空的']);
    assert.strictEqual(c.text, '');
    assert.deepStrictEqual(c.used, []);
  });
});

console.log('\n=== resolveProfileDir：优先级 ===');

await t('**settings.prepareDocument 优先于环境变量**（2026-11-25 实测坑）', async () => {
  // 模拟：环境变量给的是 desktop（从外面的 shell 继承来的旧值），settings 给的是 qqtest
  const old = process.env.DSH_PROFILE_DIR;
  process.env.DSH_PROFILE_DIR = '/fake/desktop';
  try {
    const ctx = {
      get: (k) =>
        k === 'settings'
          ? { prepareDocument: async () => '/real/qqtest/cordis.patch.yml' }
          : null,
    };
    const dir = await resolveProfileDir({ ctx });
    assert.strictEqual(dir, '/real/qqtest', '必须听 settings 的，不能听环境变量');
  } finally {
    if (old === undefined) delete process.env.DSH_PROFILE_DIR;
    else process.env.DSH_PROFILE_DIR = old;
  }
});

await t('settings 不可用时退回环境变量', async () => {
  const old = process.env.DSH_PROFILE_DIR;
  process.env.DSH_PROFILE_DIR = '/from/env';
  try {
    const dir = await resolveProfileDir({ ctx: { get: () => null } });
    assert.strictEqual(dir, '/from/env');
  } finally {
    if (old === undefined) delete process.env.DSH_PROFILE_DIR;
    else process.env.DSH_PROFILE_DIR = old;
  }
});

await t('settings 抛错时也不崩，继续兜底', async () => {
  const old = process.env.DSH_PROFILE_DIR;
  process.env.DSH_PROFILE_DIR = '/fallback';
  try {
    const ctx = {
      get: (k) =>
        k === 'settings'
          ? { prepareDocument: async () => { throw new Error('炸'); } }
          : null,
    };
    const dir = await resolveProfileDir({ ctx });
    assert.strictEqual(dir, '/fallback');
  } finally {
    if (old === undefined) delete process.env.DSH_PROFILE_DIR;
    else process.env.DSH_PROFILE_DIR = old;
  }
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
