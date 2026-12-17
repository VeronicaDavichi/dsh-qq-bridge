# 002 Task 0.1 探针结果：`conversation.view` 可注册

> 2026-11-25 · qqtest profile · DSH 版本见 `package.json` 依赖
> 结论：**两个验证目标都成立**，UI 方案可以做。

## 验证目标（来自 design.md 的「待验证项」）

1. `conversation.view` 注册后真的出现在「轨迹」后面
2. slot 的 props 里真的有 `sessionId`

## 做法

在 `client/client.js` 里注册一个最小探针组件（`QQSessionConfigProbe`）：

```js
ctx.slots.inject('conversation.view', () =>
  ctx.slots.register({
    name: 'conversation.view',
    id: 'qq-bridge-config',
    order: 20,
    label: () => 'QQ 配置',
    inject: function (sessionId) { return {}; },
  }, QQSessionConfigProbe)
);
```

## 结果 1：视图入口出现

打开 QQ 会话（`嘟嘟嘟`）后，视图切换区变成：

```
对话    轨迹    QQ 配置    ...
```

「QQ 配置」排在「轨迹」之后，符合 `order: 20`（chat=0, trajectory=10）。

截图：`docs/shots/task01-view-tabs.png`

## 结果 2：props 里有 sessionId

探针渲染输出：

```
sessionId = qqtest-2751722562-p-505456846
```

**props 共 25 个键**（完整清单）：

| 类别 | 键 |
|---|---|
| 会话数据 | `sessionId`、`useSession`、`useSessions`、`useSessionStatus`、`useSessionAccess`、`useSessionRetainInfo` |
| 对话 | `useChat`、`useConversation`、`useProjection`、`useTrajectory` |
| 输入 | `useInput`、`inputActions` |
| 工作区 | `useWorkspaces`、`useWorkspaceAccess`、`usePanelInfo` |
| 远程/访问 | `useResource`、`useRemoteAccess`、`useAccess` |
| 视图控制 | **`viewRequest`**、**`openView`**、**`completeViewRequest`**、`inspectCall` |
| 其它 | `useContextMenu`、`renderFactorySlot`、`children` |

### 对后续有用的三个

- `viewRequest` —— 当前视图请求
- `openView` —— 主动切到某个视图
- `completeViewRequest` —— 标记「视图已就绪」

> 调试视图如果要「从配置栏一键跳到某轮记录」，`openView` 可能用得上。

## 踩的坑（值得记下来）

### ① 差点误判成「注册不生效」

第一次注册后打开会话，视图区**还是只有「对话」「轨迹」**。
看起来像 `conversation.view` 不支持第三个视图。

真实原因是 **client bundle 整体加载失败**：

```
web boot: warning: 1 entry did not activate
@VeronicaDavichi/dsh-qq-bridge: import failed (see console for the import error)
```

**而这条 warning 没有任何堆栈**，Host 侧日志也一片正常（`/qq-bridge/*` 六条路由都在跑）。
只有 client 半静默失效。

### ② 根因：`exports.apply = apply;` 被删掉了

用 edit 替换以 `exports.apply = apply;` 结尾的代码片段时，
新文本没把这一行写回去 → `exports.apply` 变 `undefined` →
DSH 的 `client-modules` 判断 `entry.fiber === undefined` → 抛 `import failed`。

DSH 的源码（asar 里 `client-modules` 的 `replace()`）：

```js
await entry.refresh();
await entry.fiber?.await();
if (entry.fiber === void 0) throw new Error(`client-modules: ${id} import failed (see console)`);
```

**教训**：`exports.apply / inject / name` 三行是装载契约，少一行整个浏览器半就死，
而报错信息完全指不到那一行。已在 `test/client.test.mjs` 加断言锁住。

### ③ session scope 的 slot 要用参数式 inject

对比 DSH 内置的两个视图（从 asar 里反查）：

```js
// ui-chat
ctx.slots.register({ name:'conversation.view', id:'chat', order:0, locale:NS,
  label: () => t('view.chat'), children:{...},
  inject: sessionId => { const binding = ctx.sessions.binding(sessionId); ... } })

// ui-trajectory
ctx.slots.register({ name:'conversation.view', id:'trajectory', order:10, locale:NS,
  label: () => t('view.trajectory'), children:{...},
  inject: sessionId => { const session = ctx.sessions.binding(sessionId)?.session; ... } })
```

**`inject` 是 `sessionId => {...}`，不是 `() => ({})`**。
给 root-scope 的 slot（如 `sidebar.footer.action`）写无参 `inject` 没问题，
但 session-scope 的 slot 靠这个参数拿本会话数据。

另外它们都带 `locale: NS`（用于 `label` 的 `t()`）。我们直接用中文字符串，暂不需要。

## 结论

| 待验证项 | 结果 |
|---|---|
| `conversation.view` 注册后出现在「轨迹」后面 | ✅ 成立 |
| slot props 带 `sessionId` | ✅ 成立（值形如 `qqtest-<QQ>-p-<对方QQ>`） |
| 方案要不要改 | ❌ 不用改，按 design.md 继续 |

---

# Task 0.2 探针结果：`host.call` 这条路走不通

> 结论：**两侧都不通，HTTP 路由是唯一方案**（与 design.md 的默认一致）。
> 探针代码验证完已删除，只留这份记录。

## Host 侧：装饰器包确实拿不到

`index.js` 里真去 `import()` 了三个候选包（`QQ_BRIDGE_PROBE_REMOTE=1` 时执行）：

```
[probe:remote] import(@deepseek-ai/dsh-typert-protocol) ❌ Cannot find package '@deepseek-ai/dsh-typert-protocol' imported from E:\NodeProjects\dsh-qq-bridge\index.js
[probe:remote] import(@deepseek-ai/dsh-typert)          ❌ Cannot find package
[probe:remote] import(@deepseek-ai/dsh-cordis)          ❌ Cannot find package
[probe:remote] ctx.get('typert')        = object    ← 服务在
[probe:remote] ctx.get('typertGateway') = object    ← 服务在
[probe:remote] ctx.get('remote')        = undefined
```

**解读**：

- `ctx.typert` / `ctx.typertGateway` **服务是活的**，但它们是「被调用方向」的设施
  （`typertGateway.invoke()` 是 DSH 调你的 Remote，不是你注册给 Client 调）
- 要注册一个能被 `host.call` 调到的 method，内置服务的写法都是
  `extends TypertRemoteService` + `@Remote` 装饰器，而那个装饰器所在的包拿不到
- 理论上可以手工构造 `TypertContribution` 传给 `ctx.typert.register()`，
  但要逆向 DSH 的 schema 注册协议，**收益极低**（我们已有 HTTP 方案）

## Client 侧：`host` builtin 不在 bundle 的 require 表里

`client/client.js` 里试 `require('host')`：

```
[qq-bridge] probe: require("host") 失败：client-modules: require("host") missed
  the module table — not a platform seed word, not a materialized module,
  and no registered package factory
[qq-bridge] probe: host builtin 不可用，host= object
```

**去看 DSH 源码（asar 里 `client-modules` 的 `makeRequire`）**：

```js
makeRequire(ownerId, edges) {
  const require = spec => {
    edges.add(spec);
    if (this.seed.has(spec)) return this.seed.get(spec);      // ← 只查 seed 表
    const id = stripClientSuffix(spec);
    const record = this.loadCache.get(id);
    if (record !== void 0) return record.exports;
    if (this.factories.has(id)) return this.materialize(id).exports;
    throw new Error(`client-modules: require("${spec}") missed the module table — not a platform seed word, ...`);
  };
  ...
}
// 调用处：registered.factory(this.makeRequire(ownerId, edges))  —— 只传一个参数
```

而 `host` 在 Client builtin 目录里的描述是：

> "Package-private JSON RPC from Client to this Package's Host half."
> —— 属于「Plain-JavaScript symbols available to a **dynamic** Client half」

**"dynamic Client half" 指的是 `cordis_run` 那种动态代码，不是 bundle。**
所以 `ctx` / `React` / `host` / `styles` / `console` 这组符号是给动态代码的，
bundle 只能走 `require()`，而 `require` 只认 seed 表（`react` 在，`host` 不在）。

## 最终决策

| 通道 | Host 侧 | Client 侧 | 能用？ |
|---|---|---|---|
| `host.call` + `@Remote` | ❌ 装饰器包拿不到 | ❌ `host` 不在 seed 表 | **不能** |
| **HTTP 路由**（复用 DSH `webServer`） | ✅ `ctx.inject(['webServer'])` | ✅ `fetch('/qq-bridge/...')` | **能**（007 已挂 6 条） |

**结论：全部通信走 HTTP 路由，与 design.md 的默认方案一致，无需改动设计。**

顺带确认：HTTP 路由并不比 `host.call` 差 —— `webServer.register` 同样复用 DSH 的鉴权，
且能 `curl` 调试（这反而是优势）。

