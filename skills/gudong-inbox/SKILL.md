---
name: gudong-inbox
description: 读取和管理 inBox 笔记和盒子（读取、创建、更新、删除）。当用户问笔记、记录、灵感、知识库相关问题时使用此 skill。如"看看笔记""今天记了什么""搜索关于XX的笔记""帮我记一条""查看收纳箱"等。
version: 1.2.0
---

# inBox 笔记助手

通过 `gudong-inbox` 命令行工具读写用户的 inBox 笔记（本地优先笔记 App，通过 S3/WebDAV 云存储同步）。

## 前置检查

首次使用前，先检查 CLI 是否安装、配置是否就绪：

```bash
gudong-inbox --version          # 确认 CLI 已安装
gudong-inbox config show        # 查看当前配置（密钥已脱敏）
```

如果提示命令找不到或配置不存在，走「安装和配置」流程。

## 命令清单

| 操作 | 命令 | 用途 |
|------|------|------|
| 列出笔记 | `gudong-inbox list` | 按时间列出笔记摘要，支持过滤 |
| 读取笔记 | `gudong-inbox read --id <id>` | 读取单条笔记完整内容 |
| 搜索笔记 | `gudong-inbox search --query "关键词"` | 在标题、正文、标签中搜索 |
| 查看标签 | `gudong-inbox tags` | 列出所有标签及使用次数 |
| 查看盒子 | `gudong-inbox boxes` | 列出所有盒子及笔记数量 |
| 创建盒子 | `gudong-inbox box create --name "生活"` | 新建盒子 |
| 更新盒子 | `gudong-inbox box update --id <box-id>` | 重命名盒子或修改是否显示在首页 |
| 删除盒子 | `gudong-inbox box delete --id <box-id> --confirm` | 删除盒子，盒内笔记变为无盒子 |
| 创建笔记 | `gudong-inbox create --content "内容"` | 写入新笔记到用户的 inBox |
| 更新笔记 | `gudong-inbox update --id <id>` | 部分更新已有笔记 |
| 删除笔记 | `gudong-inbox delete --id <id> --confirm` | 软删除笔记（需确认） |
| 查看配置 | `gudong-inbox config show` | 查看当前配置（密钥已脱敏） |
| 测试连接 | `gudong-inbox config test` | 测试云存储连接是否正常 |

## 参数速查

### list
`--limit`（默认 20）、`--since`（ISO-8601）、`--until`（ISO-8601）、`--field`（`updated_at` 或 `created_at`，默认 `updated_at`）

**查今天创建的笔记**：
```bash
gudong-inbox list --since 2026-06-25T00:00:00+08:00 --field created_at
```

### read
`--id`（必填，20 位 hex 格式）

从 `list` 或 `search` 结果中拿到 `id` 字段后使用。

### search
`--query`（必填）、`--limit`（默认 20）

### create
`--content`（必填）、`--title`（可选）、`--tag`（可重复）、`--box`（可选，盒子名称）、`--box-id`（可选，盒子 ID）、`--created-at`（可选，ISO 8601 时间如 `2026-11-01T09:00:00+08:00`；把笔记时间设为指定时刻，适合把发布/发生时间写成笔记时间；不传默认现在）

**盒子规则**：默认无盒子。只有显式传 `--box` 才会给笔记指定盒子；不传时笔记就是真的无盒子（不会写入 `box-default-inbox` 这种历史值）。盒子本身可多端同步，新建/重命名/删除盒子也会同步到云端。

### update
`--id`（必填）、`--content`、`--title`、`--tag`、`--box`、`--box-id`、`--created-at`（可选，ISO 8601 时间；修改已有笔记的时间，只改传入的字段）

传 `--box` 会改变笔记所属盒子；不传时保留原盒子归属不变。

### delete
`--id`（必填）、`--confirm`（必填，必须显式传 true）

### boxes
无参数。返回所有盒子、每个盒子的笔记数量、`box_id`、名称、排序和删除状态。

如果旧版笔记只有 `content.box`、没有同步的 `boxes.json` 记录，可能返回 `is_legacy:true` 且 `box_id:null` 的虚拟盒子。虚拟盒子只能用于展示和统计，不能直接 update/delete。

### box create
`--name`（必填）

### box update
`--id`（必填）、`--name`（可选）、`--include-in-home true|false`（可选）

### box delete
`--id`（必填）、`--confirm`（必填）

删除盒子是软删除盒子本身，盒内笔记不会删除，会变为无盒子。

## 使用建议

1. **先 list 再 read**：`list` 返回摘要（含 200 字预览），需要看全文再用 `read`。
2. **时间过滤**：用户说"今天"时，用上海时区 0 点作为 `--since`。注意 ISO-8601 要带时区偏移（`+08:00`）。
3. **搜索比 list 灵活**：不确定日期时，直接用 `search` 按关键词找。
4. **所有命令输出都是 JSON**：直接解析 stdout 的 JSON 即可。
5. **首次读取可能较慢**：笔记数量较多时，首次读取可能需要几秒到十几秒（CLI 会缓存，之后更快）。

## 输出格式

所有命令成功时 exit code = 0，stdout 输出 JSON。失败时 exit code = 1，stderr 输出错误信息。

## 写入笔记的安全规则（必须遵守）

**读取免确认，写入必须两阶段确认——这是铁律。**

创建、更新、删除笔记，以及创建、更新、删除盒子都属于写操作，会修改用户的真实数据。必须严格遵守两阶段确认：

**【阶段一 · 预览确认】** 执行命令前，先用文字向用户展示操作意图，等用户明确同意：
- 创建：展示标题、正文预览、标签、收纳箱
- 更新：展示将修改哪些字段、修改前→修改后的值
- 删除：展示笔记标题和 id，并说明这是软删除（可在 App 回收站恢复）
- 盒子：展示盒子名称、id、影响范围；删除盒子时说明盒内笔记会变为无盒子，不会删除笔记

**【阶段二 · 执行】** 用户明确确认后，才执行 CLI 命令。
绝不在用户未确认时执行写命令。

补充规则：
1. 绝不猜测笔记 id。更新/删除前，先 `list` 或 `search` 拿到真实 id 再操作。
2. 删除前先 `read` 展示笔记内容，让用户看清要删的是什么。
3. 一次只操作一条笔记，不做批量删除或批量覆盖。
4. 遇到 ConflictError：说明笔记被其他设备改过，重新读取最新版本后重试。
5. 删除是软删除（标记 `is_removed=true`），内容保留，可在 App 回收站恢复。
6. 更新是部分更新：只改传入字段；只传 `--content` 不传 `--tag` 时原标签保留不变。

## 安装和配置

如果 `gudong-inbox` 未安装或未配置：

```bash
# 安装 CLI
npm install -g gudong-inbox-cli

# 配置（S3 示例）
gudong-inbox config init \
  --cloud-type s3 \
  --endpoint https://s3.example.com \
  --bucket my-bucket \
  --access-key AKID... \
  --secret-key SECRET... \
  --region cn-south-1 \
  --work-dir inBox

# 验证
gudong-inbox config test
```

配置保存在 `~/.gudong-inbox/config.json`，也支持环境变量（`CLOUD_TYPE`、`S3_ENDPOINT` 等）作为 fallback。
