// 配置 schema → 表单字段（007 REQ-1 / REQ-6）。
//
// 纯函数，零依赖，可单独测。
//
// ⚠️ 2026-11-24 关键教训（走了弯路，记下来）：
//   `settings.describe()` 返回的 `schema` **不是 JSON Schema**，而是
//   schemastery 的序列化形式 `{ uid, refs }`（每个节点 `{ type, meta, dict, list, inner }`，
//   用 uid 相互引用）。我一开始按 JSON Schema 解析（找 `properties` / `anyOf`），
//   结果永远解析出 0 组 —— 配置页一片空白。
//
//   正解：**Host 侧本来就有活的 `Config` 对象**（`import { Config } from './config.js'`），
//   直接遍历它的 `.dict` / `.meta` 就行，根本不用反序列化那份 schema。
//   `settings.describe()` 只用来取 `value`（当前生效值）和 `revision`（并发保护）。
//
// schemastery 的节点形状（实测）：
//   node.type                 'object' | 'string' | 'number' | 'boolean' | 'array' | 'union' | ...
//   node.dict                 子字段表（object / dict）
//   node.meta.default         默认值
//   node.meta.description     说明（我们的三行式人话）
//   node.meta.volatile        DSH 的「热改」标记（注意不是 meta.extra.volatile）
//   node.meta.min / .max      数值范围

/**
 * 把一个字段的 schemastery 节点压成「渲染一个控件所需的最少信息」。
 *
 * @param {object} node  schemastery 字段节点
 * @param {string} path  字段路径（`wake.probability`）
 * @param {boolean} required
 * @returns {object}
 */
export function fieldOf(node, path, required = false) {
  const n = node ?? {};
  const meta = n.meta ?? {};

  // ── 人话四件套解析（约定见 src/config.js 的 say()）──
  const description = String(meta.description ?? '');
  const lines = description.split('\n');
  const what = (lines[0] ?? '').trim();
  const recommend = (lines.find((l) => l.trim().startsWith('推荐：')) ?? '')
    .trim()
    .replace('推荐：', '')
    .trim();
  const impact = (lines.find((l) => l.trim().startsWith('影响：')) ?? '')
    .trim()
    .replace('影响：', '')
    .trim();

  /** @type {object} */
  const out = {
    path,
    what,
    recommend,
    impact,
    type: 'unsupported',
    required: !!required,
    volatile: meta.volatile === true,
  };

  const type = n.type;

  if (type === 'boolean') {
    out.type = 'boolean';
    out.default = meta.default === true;
    return out;
  }

  if (type === 'number' || type === 'percent') {
    out.type = 'number';
    out.default = meta.default;
    if (typeof meta.min === 'number') out.min = meta.min;
    if (typeof meta.max === 'number') out.max = meta.max;
    // 0~1 的数值是「概率」—— 前端画滑块而不是裸数字（REQ-2）
    out.isRatio = out.min === 0 && out.max === 1;
    return out;
  }

  if (type === 'string') {
    out.type = 'string';
    out.default = meta.default ?? '';
    return out;
  }

  if (type === 'array') {
    out.type = 'list';
    out.default = Array.isArray(meta.default) ? meta.default : [];
    return out;
  }

  if (type === 'union') {
    // z.union([z.const('a'), z.const('b')]) 这类枚举。
    // 反序列化后 inner 的结构不稳定，所以用「默认值是不是字符串」来判断能不能当文本编辑。
    if (typeof meta.default === 'string') {
      out.type = 'string';
      out.default = meta.default;
      out.hint = '可选值见说明';
      return out;
    }
    // 数字联合也当数字处理
    if (typeof meta.default === 'number') {
      out.type = 'number';
      out.default = meta.default;
      return out;
    }
    return out;
  }

  // object / dict / 其它 → 交给「高级 JSON」入口
  return out;
}

/**
 * 把整个 Config 展开成「分组 → 字段」。
 *
 * @param {object} schema  **活的** schemastery schema（就是 `Config` 本身）
 * @param {object} value   当前生效值（来自 settings.describe().value）
 * @returns {Array<{id: string, title: string, volatile: boolean, fields: object[]}>}
 */
export function buildForm(schema, value) {
  const dict = schema?.dict;
  if (!dict) return [];
  const current = value ?? {};
  const groups = [];

  for (const [key, node] of Object.entries(dict)) {
    const meta = node?.meta ?? {};

    // 有 dict 的是「组」；没有的是单字段
    if (node?.dict) {
      const subValue = current[key] ?? {};
      const fields = [];
      for (const [subKey, subNode] of Object.entries(node.dict)) {
        const f = fieldOf(subNode, `${key}.${subKey}`);
        const live = subValue?.[subKey];
        f.value = live !== undefined ? live : f.default;
        fields.push(f);
      }
      if (!fields.length) continue;
      groups.push({
        id: key,
        title: String(meta.description ?? key).split('\n')[0].trim() || key,
        volatile: meta.volatile === true,
        fields,
      });
      continue;
    }

    const f = fieldOf(node, key, true);
    f.value = current[key] !== undefined ? current[key] : f.default;
    groups.push({
      id: key,
      title: f.what || key,
      volatile: f.volatile,
      fields: [f],
    });
  }

  return groups;
}

/**
 * 把表单改动的值合并成一个 patch 对象（深层合并，只带改动的叶子）。
 *
 * @param {object} changes  `{ 'wake.probability': 0.05, ... }`
 * @returns {object}
 */
export function toPatch(changes) {
  const patch = {};
  for (const [path, value] of Object.entries(changes ?? {})) {
    const keys = String(path).split('.');
    let node = patch;
    for (let i = 0; i < keys.length - 1; i++) {
      const k = keys[i];
      if (node[k] === null || typeof node[k] !== 'object' || Array.isArray(node[k])) node[k] = {};
      node = node[k];
    }
    node[keys[keys.length - 1]] = value;
  }
  return patch;
}

/**
 * 从表单分组里挑出「必配项」—— 首次配置时只显示这些。
 *
 * 依据：不配就跑不起来的（见 src/preflight.js）。
 *
 * @param {Array} groups buildForm 的结果
 * @returns {Array}
 */
export function essentialGroups(groups) {
  const WANTED = new Set(['enabled', 'accounts', 'runtime']);
  return (groups ?? []).filter((g) => WANTED.has(g.id));
}
