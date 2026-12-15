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
 * 表单里**不显示**的字段。
 *
 * 注意：这里**不是**「绕开问题的权宜之计」——
 * `enabled`（插件总开关）和 `runtime.ownerQQ` 已经被**彻底删除**（2026-11-24 主人要求：
 * 不要「表单隐藏」这种半吊子做法，字段本身就不该存在）。
 *
 * 剩下两个是**设计上就不该给普通用户看**的：
 * - `context.thresholdTokensOverride`：仅测试用，正常用户填了会压缩异常
 * - `llm.agentPreset`：高级用法，留空才能让每账号有不同工具集
 */
const HIDDEN_PATHS = new Set([
  'context.thresholdTokensOverride',
  'llm.agentPreset',
]);

/**
 * 账号表格里**默认就显示**的列。
 *
 * ⚠️ 2026-11-25 实测：accounts 有 15 个字段，全平铺出来要一路往下滚才找得到
 * 「人设卡」和「私聊白名单」—— 用户直接反馈「找不到配置人设卡的地方」。
 *
 * 所以关键字段直接显示，其余收进每行的「更多设置」折叠。
 * 判断标准：**不配就跑不起来或跑错**的那些。
 */
const ESSENTIAL_ACCOUNT_COLUMNS = new Set([
  'qq',
  'httpTokenRef',
  'wsTokenRef',
  'groups',
  'privateAllow',
  'personaCards',
  'memoryToolKind',
  'memoryToolName',
]);

/**
 * 用「人设卡选择器」而不是普通标签输入的字段（spec 010）。
 *
 * 它跟 tags 的区别：值是一组**存在的 markdown 文件名**，
 * UI 要能弹框新建/编辑、点开看正文 —— 普通 tag 输入做不到。
 */
const PERSONA_CARD_ARRAY_PATHS = new Set(['accounts.personaCards']);

/**
 * 用「标签输入」而不是多行文本的字段（回车/失焦生成一个标签）。
 *
 * 判断依据：数组 + 元素是字符串 + 语义是「一组编号或词」。
 */
const TAG_ARRAY_PATHS = new Set([
  'runtime.groupAllow',
  'runtime.privateAllow',
  'wake.keywords',
  'tools.allow',
]);

/**
 * 用「下拉」而不是文本框的字段。
 *
 * 值来自 Host 侧的候选列表（provider 来自 llm.listProviders，
 * model 来自 llm.listModels），前端不该让人手打。
 */
const SELECT_PATHS = new Map([
  ['llm.provider', 'providers'],
  ['llm.model', 'models'],
  ['sticker.visionProvider', 'providers'],
  ['sticker.visionModel', 'models'],
  ['sticker.lexiconGroup', 'lexiconGroups'],
]);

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
    // 长期记忆工具类型：只认 0 / 1 个，画成下拉（不配置 / MCP / DSH skill）
    if (path === 'accounts.memoryToolKind') {
      out.type = 'enum';
      out.choices = [
        { value: '', label: '（不配置）' },
        { value: 'mcp', label: 'MCP server' },
        { value: 'skill', label: 'DSH skill' },
      ];
      out.default = meta.default ?? '';
      return out;
    }
    // provider / model 这类：改成下拉，不许手打（2026-11-24 主人要求）
    const selectKey = SELECT_PATHS.get(path);
    if (selectKey) {
      out.type = 'select';
      out.selectFrom = selectKey;
      out.default = meta.default ?? '';
      return out;
    }
    out.type = 'string';
    out.default = meta.default ?? '';
    return out;
  }

  if (type === 'array') {
    out.default = Array.isArray(meta.default) ? meta.default : [];
    // ⚠️ schemastery 的 array 元素在 **`inner`**（单个 schema），不是 `list`，也不是数组。
    // 实测：Config.dict.accounts.inner.type === 'object'、groupAllow.inner.type === 'string'。
    const itemNode = n.inner ?? (Array.isArray(n.list) ? n.list[0] : n.list);
    if (itemNode?.dict || itemNode?.type === 'object') {
      out.type = 'table';
      // 表格的列定义：元素对象的每个子字段
      out.columns = Object.entries(itemNode.dict ?? {}).map(([key, sub]) => {
        const f = fieldOf(sub, `${path}.${key}`);
        return {
          key,
          what: f.what || key,
          type: f.type,
          isRatio: f.isRatio,
          default: f.default,
          choices: f.choices,
          // 前端据此决定「直接显示」还是「收进更多设置」
          essential: ESSENTIAL_ACCOUNT_COLUMNS.has(key) || !ESSENTIAL_ACCOUNT_COLUMNS.size ? true : false,
        };
      });
      return out;
    }
    // 元素是字符串且语义是「一组编号/词」→ 标签输入
    if (PERSONA_CARD_ARRAY_PATHS.has(path)) {
      out.type = 'personaCards';
      return out;
    }
    if (TAG_ARRAY_PATHS.has(path)) {
      out.type = 'tags';
    } else {
      out.type = 'list';
    }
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
 * 从嵌套的配置值里按 `a.b` 路径取值。
 * （`current` 是嵌套对象，不能直接用点号字符串索引）
 */
function valueAt(config, path) {
  const parts = String(path).split('.');
  let node = config;
  for (const p of parts) {
    if (node === null || typeof node !== 'object') return undefined;
    node = node[p];
  }
  return node;
}

/**
 * 下拉框的候选怎么挑。
 *
 * - `llm.provider` / `sticker.visionProvider` → 全量 provider 列表
 * - `llm.model` → 按**同组已选的 provider** 过滤（不同 provider 下 model id 会重名）
 * - `sticker.visionModel` → 按 `sticker.visionProvider` 过滤，留空则回退 `llm.provider`
 */
function choicesFor(field, choices, configValues) {
  if (!field.selectFrom) return null;

  if (field.selectFrom === 'providers') {
    const list = choices.providers ?? [];
    return list.length ? list : null;
  }

  // 分类组别：静态列表，来自 src/sticker-lexicon.js
  if (field.selectFrom === 'lexiconGroups') {
    const list = choices.lexiconGroups ?? [];
    return list.length ? list : null;
  }

  // models
  const byProvider = choices.modelsByProvider ?? {};
  // 找同组的 provider 字段（llm.provider / sticker.visionProvider）
  const groupId = field.path.split('.')[0];
  const provKey = `${groupId}.${groupId === 'sticker' ? 'visionProvider' : 'provider'}`;
  let prov = String(valueAt(configValues, provKey) ?? '').trim();
  // sticker 没单独选 provider 时，回退聊天用的 provider
  if (!prov && groupId === 'sticker') {
    prov = String(valueAt(configValues, 'llm.provider') ?? '').trim();
  }

  const scoped = prov ? byProvider[prov] : null;
  if (Array.isArray(scoped) && scoped.length) return scoped;

  // provider 没选 / 拿不到 → 用全量（label 里带 provider 名，能区分）
  const all = choices.models ?? [];
  return all.length ? all : null;
}

/**
 * 把整个 Config 展开成「分组 → 字段」。
 *
 * @param {object} schema  **活的** schemastery schema（就是 `Config` 本身）
 * @param {object} value   当前生效值（来自 settings.describe().value）
 * @param {object} [options]
 * @param {{providers: Array, modelsByProvider: object, models: Array}} [options.choices] 下拉候选
 * @returns {Array<{id: string, title: string, volatile: boolean, fields: object[]}>}
 */
export function buildForm(schema, value, options = {}) {
  const dict = schema?.dict;
  if (!dict) return [];
  const current = value ?? {};
  const choices = options.choices ?? {};
  const groups = [];

  for (const [key, node] of Object.entries(dict)) {
    // 整组隐藏（比如只要一个字段的组，字段本身在隐藏名单里）
    if (HIDDEN_PATHS.has(key)) continue;

    const meta = node?.meta ?? {};

    // 有 dict 的是「组」；没有的是单字段
    if (node?.dict) {
      const subValue = current[key] ?? {};
      const fields = [];
      for (const [subKey, subNode] of Object.entries(node.dict)) {
        const subPath = `${key}.${subKey}`;
        if (HIDDEN_PATHS.has(subPath)) continue;
        const f = fieldOf(subNode, subPath);
        const live = subValue?.[subKey];
        f.value = live !== undefined ? live : f.default;
        if (f.type === 'select') {
          f.choices = choicesFor(f, choices, current);
        }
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
    if (f.type === 'select') {
      f.choices = choicesFor(f, choices, current);
    }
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
 * `enabled` 已从表单隐藏（默认就是开的），所以这里只剩账号和运行范围。
 *
 * @param {Array} groups buildForm 的结果
 * @returns {Array}
 */
export function essentialGroups(groups) {
  // 2026-11-25：运行范围已并进 accounts，所以必配只剩账号这一组
  const WANTED = new Set(['accounts']);
  return (groups ?? []).filter((g) => WANTED.has(g.id));
}
