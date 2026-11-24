// 分条的实跑验证（先看效果，再固化成测试）
import { buildOutgoing, splitReply, cleanReply } from '../src/output.js';

const cfg = { send: { burstMax: 2, maxChars: 300, fallback: '嗯' } };

const cases = [
  ['普通一句', '今天好热。'],
  ['两句', '今天好热。空调坏了吧？'],
  ['三句（burstMax=2 应合并）', '甲。乙。丙。'],
  ['换行分段', '第一行\n第二行'],
  ['markdown 粗体+代码', '**加粗** 和 `代码`'],
  ['元描述前缀', '我回复：好啊'],
  ['整句引号', '「去吃饭吧」'],
  ['空串', ''],
  ['只有标点', '。。。'],
  ['沉默暗号', '[SILENT]'],
  ['超长 700 字', '啊'.repeat(700)],
  ['短句+"嗯"', '好长的一段话在这里。嗯'],
  ['多个感叹号', '真的吗！！！太好了！！！'],
  ['英文句号', 'Hello. How are you?'],
];

for (const [name, input] of cases) {
  const r = buildOutgoing(input, cfg);
  console.log(name.padEnd(26), '→', JSON.stringify(r));
}

console.log('');
console.log('=== cleanReply 明细 ===');
for (const s of ['**加粗**', '- 列表项', '> 引用', '我回复：x', '「引号包裹」']) {
  console.log(JSON.stringify(s).padEnd(20), '→', JSON.stringify(cleanReply(s)));
}

console.log('');
console.log('=== burstMax=1（强制单条）===');
console.log(JSON.stringify(splitReply('甲。乙。丙。', { burstMax: 1 })));

console.log('');
console.log('=== burstMax=3 ===');
console.log(JSON.stringify(splitReply('甲。乙。丙。', { burstMax: 3 })));
