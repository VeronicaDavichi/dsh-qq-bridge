"""列出 amarantine 各 namespace 的事件数（只读）。

用途：004 Task 0.1 要量「有数据的库」上 recall 的真实延迟 ——
空库不触发向量检索，量出来的数字会偏乐观。
"""
import sqlite3
import sys

DB = '/mnt/e/PycharmProjects/amarantine/back_end/data/memory.db'

con = sqlite3.connect(f'file:{DB}?mode=ro', uri=True)
cur = con.cursor()

cur.execute("SELECT name FROM sqlite_master WHERE type='table'")
tables = [r[0] for r in cur.fetchall()]
print('表:', ', '.join(tables))
print()

ns_tables = []
for t in tables:
    cur.execute(f'PRAGMA table_info("{t}")')
    cols = [r[1] for r in cur.fetchall()]
    if any('namespace' in c.lower() for c in cols):
        ns_tables.append((t, cols))
        print(f'  带 namespace 列: {t}  ({", ".join(cols[:6])}…)')
print()

# 对每个带 namespace 的表统计
for t, cols in ns_tables:
    nscol = next(c for c in cols if 'namespace' in c.lower())
    try:
        cur.execute(f'SELECT "{nscol}", COUNT(*) FROM "{t}" GROUP BY 1 ORDER BY 2 DESC LIMIT 15')
        rows = cur.fetchall()
        if not rows:
            continue
        print(f'--- {t} ---')
        for ns, n in rows:
            print(f'    {n:>8}  {ns}')
        print()
    except Exception as e:  # noqa: BLE001
        print(f'  {t} 统计失败: {e}')

con.close()
