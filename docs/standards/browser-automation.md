# 自动化浏览器操作纪律

> 这些是**真机踩过的坑**，不是理论。每条都标注了后果，因为「不痛不记」。

## 🚨 绝对不要改「共享浏览器」的视口

**事故（2026-11-26）**：为了截「不同宽度下三列布局」的效果，反复调
`page.setViewportSize({ width: 1500, height: 900 })`。结果主人的浏览器窗口
右半边和下边全变成灰色，**按 F5 也修不好**。

### 为什么会这样

`setViewportSize` 底层是 CDP 的 `Emulation.setDeviceMetricsOverride` —— 它改的是
**页面的布局视口**，**不动真实窗口**：

```
窗口实际      1920 × 1039
页面布局视口   1500 × 900     ← 被覆盖
剩余区域      → 灰色（body 没有背景，露出 html 透明层）
```

**刷新没用**：覆盖挂在 DevTools 会话上，不在页面里。F5 只是重新渲染
同样被覆盖的视口。

### 正确做法（按优先级）

| 想做 | 用这个 | 不要用 |
|---|---|---|
| 模拟窄屏看响应式 | `browser_resize`（真改窗口） | ~~`setViewportSize`~~ |
| 截特定区域 | `page.screenshot({ clip })` | ~~改视口再截~~ |
| 必须临时改视口 | 记住原值，**截完立刻还原**，并在 finally 里还原 | ~~改完不管~~ |

### 万一已经改脏了

```js
// ① 先把值设回接近真实窗口（clear 之后浏览器会用真实尺寸，但先设一下更稳）
await page.setViewportSize({ width: 1920, height: 1039 });

// ② 再用 CDP 明确清除（这是 setViewportSize 的底层，必须清这个）
const client = await page.context().newCDPSession(page);
await client.send('Emulation.clearDeviceMetricsOverride');
await client.detach();
```

清完验证：`window.innerWidth` 应该等于真实窗口宽度。

---

## 侧边栏拖拽把手会吃掉 10px

DSH 的 `[data-width-handle]` 是**全高、10px 宽**的竖条，贴在侧边栏边缘。

实测后果：
- 侧边栏宽 376px 时，把手在 x=376~386 —— 正好压在「调试」标签（x=358~408）中间，
  Playwright 报 `<div data-width-handle> intercepts pointer events`
- 侧边栏宽 521px 时，把手压在滑块右侧的百分比按钮上

**这不是插件的布局 bug**，是 DSH 自己的覆盖层。处理办法：

1. 截图 / 需要点按钮时，先**收起侧边栏**（`打开/收起侧边栏` 按钮）
2. 判断是不是这个原因：`document.elementFromPoint(cx, cy)` 看返回的是不是把手
3. **不要**为了让测试过就把控件往右挪 —— 那是在迁就一个外部覆盖层

## 系统 DPR = 1.1，截图会剪底

`element.screenshot()` 会剪掉底部约 30px。改用：

```js
await page.screenshot({ clip: { x, y, width, height: height + 55 } });
```

留 55px 余量（55 ≈ 30px 被剪的量 + 安全边距）。

## 截图前先确认窗口真的那么宽

同一个会话里改过视口、或者侧边栏宽度变过，`getBoundingClientRect()`
拿到的是**当时**的坐标。截图前重新取一次 boundingBox，别用很早以前那个。

## 测试里不要依赖「用户手动制造的数据」

例：E2E 断言「调试详情有格式化开关」需要该会话**有调试记录**。
记录是主人发消息产生的，随时可能被清空 —— 所以这条测试在数据不存在时
`test.skip` 并写明原因，**不能假设它一定在**。

反过来也不能随便找个会话凑：曾经用「嘟嘟嘟」会话，但记录其实在群会话下，
导致这条测试一直在静默 skip，等于没测。**skip 必须看得到原因**。
