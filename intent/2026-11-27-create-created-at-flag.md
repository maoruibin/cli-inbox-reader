---
title: "CLI create 支持 --created-at 自定义笔记时间"
status: done
priority: P1
verify: V0
touches-protocol: false
model: flash
date: 2026-11-27
---

# CLI create 支持 --created-at 自定义笔记时间

## Problem

`gudong-inbox create` 硬编码 `created_at = now`（src/note/service.ts createNote，now 取 Date.now），
无法把笔记时间设为内容实际发生/发布的时间。AI 发布工作流想让手机端按发布时间排序/显示，做不到。
咕咚的临时妥协是把发布时间写在正文首行——但那只是文本，App 仍按调用时刻排序。

## Proposed outcome

`gudong-inbox create` 新增 `--created-at` 参数：

- 接受任意 `Date.parse` 可解析的时间（推荐带时区偏移如 `2026-11-27T10:00:00+08:00`），
  内部统一转 ISO 8601 UTC 写入 `meta.created_at`。
- 解析失败（NaN）→ stderr 报错 + exit 1，不写云。
- 不传 → 行为不变（现在时刻）。
- `updated_at` 仍写当前时刻（冲突检测语义不变）。
- 协议不变：`created_at` 本就是 note-json-schema ver=2 既有字段，只补使用面；
  后续 `update` 经 `...existing.meta` 保留该值不被覆盖。

## 影响面

- `src/index.ts`：cmdCreate 透传 + usage 帮助文本
- `src/note/service.ts`：createNote 加可选 `createdAt` 参数
- `src/note/service.test.ts`：新增用例
- README / skills 文档同步用法

## 约束

- 不动 types.ts / parser.ts（协议镜像零改动）
- 输出保持 JSON；错误走 stderr + exit 1（项目约定）
- 测试先行，npm test 全绿才交付

## Open questions

- 无（update 不加此参数：created_at 已被 update 原样保留，需求场景只需 create）

## 验收标准

1. `create --created-at "2026-11-01T09:00:00+08:00"` → 云端 JSON `meta.created_at` 为对应 UTC ISO 串
2. 非法值如 `--created-at "abc"` → 报错退出，不产生云端文件
3. 不传参数行为与现版本完全一致（既有测试不回归）
4. `npm test` 全绿

## Run record（2026-11-27）

- 测试先行：3 个新用例先红（created_at=now / 拒写云 / update 覆盖问题各中一个）→ 实现后全绿
- `npm test` → 48 passed（service 36 + parser 12），exit 0
- `npm run build` → tsc 编译通过，exit 0
- `node dist/index.js --help` → usage/示例含 --created-at
- `node dist/index.js create --content "smoke" --created-at "abc"` → `[gudong-inbox] invalid created_at: "abc" ...`，exit 1（校验在云端 IO 之前，未写云）
- `node dist/index.js update --id abc --content x` → parseArgs 正常，`note not found: abc`（预期，证明既有命令不受影响）
- 未做真实云端写入验证（不碰真数据）；合法路径由 MockCloud 单测覆盖
