---
name: gudong-inbox
description: 读取和管理 inBox 笔记。当用户问笔记、记录、灵感、知识库相关问题时使用此 skill。如"看看笔记""今天记了什么""搜索关于XX的笔记"等。
version: 1.0.0
---

# inBox 笔记读取器

通过 `gudong-inbox` 命令行工具读取和管理用户的 inBox 笔记（本地优先笔记 App，通过 S3/WebDAV 云存储同步）。

## 前置检查

首次使用前，先检查 CLI 是否安装、配置是否就绪：

```bash
gudong-inbox --version          # 确认 CLI 已安装
gudong-inbox config show        # 查看当前配置（密钥已脱敏）
```

如果提示命令找不到或配置不存在，走「安装和配置」流程。

## 命令清单

| 操作 | 命令 | 用途 |
------|------|------|
| 列出笔记 | `gudong-inbox list` | 按时间列出笔记摘要，支持过滤 |
| 读取笔记 | `gudong-inbox read --id <id>` | 读取单条笔记完整内容 |
| 搜索笔记 | `gudong-inbox search --query "关键词"` | 在标题、正文、标签中搜索 |
| 查看标签 | `gudong-inbox tags` | 列出所有标签及使用次数 |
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
`--content`（必填）、`--title`（可选）、`--tag`（可重复）、`--box`（可选）

### update
`--id`（必填）、`--content`、`--title`、`--tag`、`--box`（只改传入的字段）

### delete
`--id`（必填）、`--confirm`（必填，必须显式传 true）

## 使用建议

1. **先 list 再 read**：`list` 返回摘要（含 200 字预览），需要看全文再用 `read`。
2. **时间过滤**：用户说"今天"时，用上海时区 0 点作为 `--since`。注意 ISO-8601 要带时区偏移（`+08:00`）。
3. **搜索比 list 灵活**：不确定日期时，直接用 `search` 按关键词找。
4. **所有命令输出都是 JSON**：直接解析 stdout 的 JSON 即可。

## 输出格式

所有命令成功时 exit code = 0，stdout 输出 JSON。失败时 exit code = 1，stderr 输出错误信息。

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

## 创建笔记的两阶段确认

创建、更新、删除笔记属于写操作。虽然 CLI 本身不需要 confirmation token，但建议在 AI 对话中遵循两阶段确认：

1. 先向用户展示要写入的内容摘要
2. 用户确认后再执行命令
