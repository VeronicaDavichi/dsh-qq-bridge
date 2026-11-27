// 测试运行器：**自动发现** test/*.test.mjs，逐个跑，汇总结果。
//
// 为什么不用 `node --test`：本项目的测试文件是自写的轻量格式
// （自己的 pass/fail 计数 + `process.exit(fail===0?0:1)`），不是 node:test 的 API。
//
// 为什么不用 `package.json` 里那种手写文件列表：
// 2026-11-27 发现它漏了 7 个文件（009 / 010 / 012 的全部测试 + 001 新增的），
// 而我当时是用 `foreach` 逐个跑才没暴露 —— 换个环境跑 `npm test` 就会漏。
// **手写列表必然会漏，自动发现不会。**
//
// 跑法：node test/run-all.mjs      或      npm test
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const files = fs
  .readdirSync(here)
  .filter((f) => f.endsWith('.test.mjs'))
  .sort();

if (files.length === 0) {
  console.error('❌ test/ 里没有任何 *.test.mjs');
  process.exit(1);
}

const cwd = path.resolve(here, '..');
let totalPass = 0;
let totalFail = 0;
/** @type {Array<{file: string, reason: string}>} */
const broken = [];

for (const f of files) {
  const r = spawnSync(process.execPath, [path.join(here, f)], {
    cwd,
    encoding: 'utf8',
    // 单个文件 5 分钟上限：有超时赛跑的测试（recap / quick）不能无限等
    timeout: 5 * 60 * 1000,
  });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const m = out.match(/合计:\s*(\d+)\s*pass\s*\/\s*(\d+)\s*fail/);

  if (m) {
    const pass = Number(m[1]);
    const fail = Number(m[2]);
    totalPass += pass;
    totalFail += fail;
    // 有的文件会因为断言失败而「有合计但还是非 0 退出」，两种都算失败
    if (fail > 0 || r.status !== 0) broken.push({ file: f, reason: `${pass} pass / ${fail} fail` });
    const mark = fail > 0 || r.status !== 0 ? '❌' : '✅';
    console.log(`${mark} ${f.padEnd(34)} ${String(pass).padStart(4)} pass / ${fail} fail`);
  } else {
    // 没有汇总行 = 文件自己崩了（语法错误 / 顶层抛错）—— 必须报出来，不能静默跳过
    broken.push({ file: f, reason: `没有输出汇总行（exit=${r.status}）` });
    console.log(`❌ ${f.padEnd(34)} 崩溃（exit=${r.status}）`);
    const tail = out.trim().split(/\r?\n/).slice(-6).join('\n   ');
    if (tail) console.log(`   ${tail}`);
  }
}

console.log('');
console.log(`合计: ${totalPass} pass / ${totalFail} fail（${files.length} 个文件）`);

if (broken.length) {
  console.log('');
  console.log('失败的文件：');
  for (const b of broken) console.log(`  - ${b.file}：${b.reason}`);
  process.exit(1);
}
