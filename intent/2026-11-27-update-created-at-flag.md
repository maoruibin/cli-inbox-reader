---
title: "CLI update 支持 --created-at 修改已有笔记时间"
status: done
priority: P1
verify: V0
touches-protocol: false
model: flash
date: 2026-11-27
---

# CLI update 支持 --created-at 修改已有笔记时间

## Problem

上午给 create 加了 `--created-at`（6310d5e），但 update 只能原样保留 created_at。
已有笔记时间写错、或该功能上线前创建的旧笔记，都无法补救。
外部评审建议（咕咚转达）：把「update 直接改时间」做成正式能力，在 updateNote 加 createdAt 参数。

## Proposed outcome

`gudong-inbox update` 新增 `--created-at`（兼容 `--created_at`）：

- 传了 → 校验 + 转 ISO UTC，覆盖 `meta.created_at`（更新笔记的展示时间）
- 不传 → 行为不变（`...existing.meta` 原样保留）
- 非法值 → 校验前置，报错 exit 1，不做任何云端读写在失败路径产生副作用
- `updated_at` 仍写当前时刻（同步冲突检测语义不变，绝不回拨）
- 协议不变：只使用 note-json-schema ver=2 既有字段

## 影响面

- `src/note/service.ts`：updateNote 加可选 `createdAt` 参数（与 createNote 同一套校验转换）
- `src/index.ts`：cmdUpdate 透传（parseArgs baseOptions 已注册，零改动）+ usage/示例文本
- `src/note/service.test.ts`：新增用例
- README / skills SKILL.md 同步
- 版本 1.2.0 → 1.3.0（minor），npm 发布由咕咚指令执行（本轮明确要求）

## 约束

- 不动 types.ts / parser.ts
- 输出 JSON；错误 stderr + exit 1
- 测试先行，npm test 全绿才交付
- updated_at 不跟随 created_at（同步/冲突语义红线）

## Open questions

- 无（create 侧同参已上线，语义对齐即可）

## 验收标准

1. `update --id X --created-at "2026-11-01T09:00:00+08:00"` → 云端 JSON `meta.created_at` 为对应 UTC 串
2. 非法值报错退出，目标笔记内容零改动
3. update 不传该参数时 created_at 原样保留（既有用例不回归）
4. `npm test` 全绿；发布 1.3.0 后在架核对通过

## Run record（2026-11-27）

- 测试先行：2 个新用例先红（覆盖 created_at 覆盖写 / 非法值零副作用）→ 实现后全绿
- `npm test` → 50 passed（service 38 + parser 12），exit 0
- `npm run build` → 编译过；`--help` 含 4 处 created-at（create/update 各 usage+示例）
- `node dist/index.js update --id … --created-at "oops"` → `invalid created_at`，exit 1（校验前置，未碰云）
- 未做真实云端写入验证（不碰真数据）；合法路径由 MockCloud 单测覆盖
- 发布：bump 1.3.0 → `npm publish`（咕咚本轮明确指令）→ registry 在架核对
