// 用截图里那段真实 markdown 验证清洗效果
import { buildOutgoing, cleanReply } from '../src/output.js';

const real = [
  '收到，我多说两句，顺便把分条也整清楚，方便你检查展示效果：',
  '',
  '**一、关于"分条"**',
  '1. 有序列表：适合步骤、优先级、流程顺序。',
  '2. 无序列表：适合并列要点、清单、注意事项。',
  '3. 嵌套列表：适合在要点下再拆细节。',
  '',
  '| 场景 | 推荐写法 |',
  '| --- | --- |',
  '| 步骤教学 | 有序列表 |',
  '| 场景清单 | 无序列表 |',
  '',
  '> 这是引用块，用来放需要强调的提示或补充说明。',
  '---',
  '**最后补一条**：还是尽量走纯净内容，有长有短才好看。',
].join('\n');

console.log('=== 原始长度:', real.length, '===');
console.log('');
console.log('=== cleanReply 之后 ===');
const cleaned = cleanReply(real);
console.log(cleaned);
console.log('长度:', cleaned.length);
console.log('');
console.log('=== 分条（burstMax=2, maxChars=80）===');
const r = buildOutgoing(real, { send: { burstMax: 2, maxChars: 80, fallback: '嗯' } });
console.log('条数:', r.parts.length, '/ 兜底:', r.usedFallback);
r.parts.forEach((p, i) => console.log(`  [${i}] (${p.length}字) ${JSON.stringify(p)}`));
