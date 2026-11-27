import { expect, test } from '@playwright/test';

/**
 * 010 人设卡 —— E2E。
 *
 * ## 为什么这里是「接口层」而不是「UI 层」
 *
 * Task 4.1 原本要求测「配置页出现人设卡区块 → 点新建 → …」。
 * 但 2026-11-27 实测发现：**插件的全局配置页在这个 DSH 版本里打不开**。
 *
 * 证据链：
 *   ① 启动日志就写了：`[settings] 已请求自动配置页（⚠️ 实测本版本不生成可见页面，见代码注释）`
 *   ② 侧栏「QQ 桥接」按钮打开的是 **002 的会话配置弹框**（testid `qq-bridge-dialog`），
 *      不是 `QQBridgeConfigPanel`（`persona-manager` / `btn-toggle-all` 都在那个组件里）
 *   ③ 点侧栏「插件」按钮不导航（点了之后 body 文本还是会话列表，`data-testid` 只有
 *      `btn-sidebar-entry` 一个）
 *
 * 所以 `QQBridgeConfigPanel`（`view === 'page'` 的 slot）**没有任何可达入口**。
 * 这是 007 遗留的可达性问题，不是 010 引入的 —— 但 010 的 UI 也因此没法点。
 *
 * 结论：E2E 覆盖**真正能验的部分**（`/qq-bridge/personas` 的增删改查 + 安全边界），
 * UI 层留给人眼确认，并在 `tasks.md` / `notes.md` 里如实记下这条阻塞。
 * **不写一条会 skip 的假 UI 测试来凑数。**
 *
 * ⚠️ 这些用例会真的增删人设卡文件（qqtest profile 的 personas/ 目录），
 *    所以每张卡名都带随机后缀，跑完自己清理。
 */

const TOKEN = process.env.E2E_TOKEN ?? '';
const BASE = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:50394';

function withToken(path: string): string {
  const u = new URL(path, BASE.endsWith('/') ? BASE : BASE + '/');
  if (TOKEN) u.searchParams.set('token', TOKEN);
  return u.toString();
}

/** 每轮随机卡名，避免与主人真实卡片冲突，也避免并发互撞 */
const tmpName = (tag: string) => `E2E-${tag}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

test.describe('010 人设卡', () => {
  test.skip(!TOKEN, '未提供 E2E_TOKEN（DSH 重启会换 token）');

  test('token 有效（否则后面的断言会假绿）', async ({ page }) => {
    const resp = await page.goto(withToken('/'), { waitUntil: 'domcontentloaded' });
    expect(resp?.status(), 'token 过期了 —— 去启动日志里抄新的 `dsh web: ...?token=`').not.toBe(401);
    const text = await page.evaluate(() => document.body.innerText || '');
    expect(text).not.toContain('authentication required');
  });

  test('列表接口可用且有目录信息（REQ-1）', async ({ request }) => {
    const res = await request.get(withToken('/qq-bridge/personas'));
    expect(res.status()).toBe(200);
    const j = (await res.json()) as { ok?: boolean; personas?: unknown[]; dir?: string };
    expect(j.ok).toBe(true);
    expect(Array.isArray(j.personas)).toBe(true);
    expect(typeof j.dir).toBe('string');
  });

  test('**新增 → 读取 → 列表可见 → 删除后消失**（REQ-1/REQ-3）', async ({ request }) => {
    const name = tmpName('crud');
    const body = '这是 E2E 建的人设卡正文。\n第二行。';

    try {
      // 新增
      const w = await request.post(withToken('/qq-bridge/personas'), {
        data: { op: 'write', name, content: body },
      });
      expect(w.status()).toBe(200);
      const wj = (await w.json()) as { ok?: boolean; error?: string };
      expect(wj.ok, `写入失败：${wj.error}`).toBe(true);

      // 读取：正文一致
      const r = await request.post(withToken('/qq-bridge/personas'), {
        data: { op: 'read', name },
      });
      const rj = (await r.json()) as { ok?: boolean; name?: string; content?: string };
      expect(rj.ok).toBe(true);
      expect(rj.name).toBe(name);
      expect(rj.content).toBe(body);

      // 列表可见
      const l = (await (await request.get(withToken('/qq-bridge/personas'))).json()) as {
        personas?: Array<{ name: string }>;
      };
      expect((l.personas ?? []).some((p) => p.name === name)).toBe(true);
    } finally {
      // 删除（真删文件）
      const d = await request.post(withToken('/qq-bridge/personas'), {
        data: { op: 'delete', name },
      });
      expect(((await d.json()) as { ok?: boolean }).ok).toBe(true);
    }

    // 删除后确实没了
    const after = (await (await request.get(withToken('/qq-bridge/personas'))).json()) as {
      personas?: Array<{ name: string }>;
    };
    expect((after.personas ?? []).some((p) => p.name === name)).toBe(false);

    const gone = await request.post(withToken('/qq-bridge/personas'), { data: { op: 'read', name } });
    expect(((await gone.json()) as { ok?: boolean }).ok).toBe(false);
  });

  test('**同名不静默覆盖**（REQ-1：撞名要报错，别把作品冲掉）', async ({ request }) => {
    const name = tmpName('dup');
    try {
      const first = await request.post(withToken('/qq-bridge/personas'), {
        data: { op: 'write', name, content: '第一版' },
      });
      expect(((await first.json()) as { ok?: boolean }).ok).toBe(true);

      const second = await request.post(withToken('/qq-bridge/personas'), {
        data: { op: 'write', name, content: '第二版（不该覆盖）' },
      });
      const sj = (await second.json()) as { ok?: boolean; error?: string };
      expect(sj.ok, '同名写入必须被拒绝').toBe(false);
      expect(String(sj.error ?? '')).toMatch(/已存在|存在|重复|overwrite|rename/i);

      // 内容还是第一版
      const r = (await (
        await request.post(withToken('/qq-bridge/personas'), { data: { op: 'read', name } })
      ).json()) as { content?: string };
      expect(r.content).toBe('第一版');
    } finally {
      await request.post(withToken('/qq-bridge/personas'), { data: { op: 'delete', name } });
    }
  });

  test('**不改名就用 renameFrom 同名校验**（改名要显式，不能悄悄换文件名）', async ({ request }) => {
    const from = tmpName('ren');
    const to = `${from}-改`;
    try {
      await request.post(withToken('/qq-bridge/personas'), { data: { op: 'write', name: from, content: 'X' } });
      const r = await request.post(withToken('/qq-bridge/personas'), {
        data: { op: 'write', name: to, content: 'Y', renameFrom: from },
      });
      expect(((await r.json()) as { ok?: boolean }).ok).toBe(true);

      // 旧名没了、新名有
      const list = (await (await request.get(withToken('/qq-bridge/personas'))).json()) as {
        personas?: Array<{ name: string }>;
      };
      const names = (list.personas ?? []).map((p) => p.name);
      expect(names).not.toContain(from);
      expect(names).toContain(to);
    } finally {
      await request.post(withToken('/qq-bridge/personas'), { data: { op: 'delete', name: to } });
    }
  });

  test('**路径穿越被挡住**（REQ-1：名字里不能带 ../ 写到目录外）', async ({ request }) => {
    const bad = '../../evil-' + Date.now().toString(36);
    const r = await request.post(withToken('/qq-bridge/personas'), {
      data: { op: 'write', name: bad, content: 'x' },
    });
    const j = (await r.json()) as { ok?: boolean; name?: string; error?: string };
    // 要么拒绝，要么把名字安全化成不带路径分隔符的形式 —— 但绝不能原样写出去
    if (j.ok) {
      expect(String(j.name ?? '')).not.toContain('/');
      expect(String(j.name ?? '')).not.toContain('..');
      await request.post(withToken('/qq-bridge/personas'), { data: { op: 'delete', name: j.name } });
    } else {
      expect(String(j.error ?? '').length).toBeGreaterThan(0);
    }
  });

  test('未知 op 明确报错（不静默成功）', async ({ request }) => {
    const r = await request.post(withToken('/qq-bridge/personas'), { data: { op: 'nonsense' } });
    const j = (await r.json()) as { ok?: boolean; error?: string };
    expect(j.ok).toBe(false);
    expect(String(j.error ?? '').length).toBeGreaterThan(0);
  });
});
