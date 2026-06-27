# inBox Agent 接入提示词模板

> 用于 inBox 笔记 App「Agent 接入」页面，替换原 MCP 版提示词。
> App 读取用户已配置的 S3/WebDAV 信息，填充占位符后生成完整提示词。

## S3 版本

```
请帮我安装并配置 inBox 笔记读取器，按以下步骤执行：

第 1 步 — 安装 CLI
npm install -g gudong-inbox-cli

第 2 步 — 配置云存储
gudong-inbox config init \
  --cloud-type s3 \
  --endpoint {endpoint} \
  --bucket {bucket} \
  --access-key {accessKeyId} \
  --secret-key {secretAccessKey} \
  --region {region} \
  --force-path-style \
  --work-dir inBox

注意：如果 --force-path-style 不适用于你的存储，去掉这个参数。

第 3 步 — 验证连接
gudong-inbox config test

验证成功后，只需告诉我：
> inBox 笔记已连接成功，共 N 条笔记。
> 你可以试试：
> - "今天记了什么笔记？"
> - "搜索关于 XX 的笔记"
> - "帮我记一条笔记"

安装失败则把错误信息反馈给我。
```

占位符说明：
- `{endpoint}` — S3 endpoint，如 `https://s3.cn-south-1.qiniucs.com`
- `{bucket}` — S3 bucket 名
- `{accessKeyId}` — S3 Access Key
- `{secretAccessKey}` — S3 Secret Key
- `{region}` — S3 region，如 `cn-south-1`
- `--force-path-style` — 如果 `enablePathStyle` 为 true 则保留，否则删掉这行

## WebDAV 版本

```
请帮我安装并配置 inBox 笔记读取器，按以下步骤执行：

第 1 步 — 安装 CLI
npm install -g gudong-inbox-cli

第 2 步 — 配置云存储
gudong-inbox config init \
  --cloud-type webdav \
  --url {address} \
  --username {account} \
  --password {password} \
  --work-dir inBox

第 3 步 — 验证连接
gudong-inbox config test

验证成功后，只需告诉我：
> inBox 笔记已连接成功，共 N 条笔记。
> 你可以试试：
> - "今天记了什么笔记？"
> - "搜索关于 XX 的笔记"
> - "帮我记一条笔记"

安装失败则把错误信息反馈给我。
```

占位符说明：
- `{address}` — WebDAV 服务器地址
- `{account}` — WebDAV 用户名
- `{password}` — WebDAV 密码

## 对应的 Kotlin 代码改造

```kotlin
private fun buildS3Prompt(cfg: S3Cfg): String {
    val forcePathStyle = if (cfg.enablePathStyle) " \\\n  --force-path-style" else ""
    return """请帮我安装并配置 inBox 笔记读取器，按以下步骤执行：

第 1 步 — 安装 CLI
npm install -g gudong-inbox-cli

第 2 步 — 配置云存储
gudong-inbox config init \
  --cloud-type s3 \
  --endpoint ${cfg.endpoint} \
  --bucket ${cfg.bucket} \
  --access-key ${cfg.accessKeyId} \
  --secret-key ${cfg.secretAccessKey} \
  --region ${cfg.region}$forcePathStyle \
  --work-dir inBox

第 3 步 — 验证连接
gudong-inbox config test

验证成功后，只需告诉我：
> inBox 笔记已连接成功，共 N 条笔记。
> 你可以试试：
> - "今天记了什么笔记？"
> - "搜索关于 XX 的笔记"
> - "帮我记一条笔记"

安装失败则把错误信息反馈给我。"""
}

private fun buildWebDAVPrompt(cfg: WebDavCfg): String {
    return """请帮我安装并配置 inBox 笔记读取器，按以下步骤执行：

第 1 步 — 安装 CLI
npm install -g gudong-inbox-cli

第 2 步 — 配置云存储
gudong-inbox config init \
  --cloud-type webdav \
  --url ${cfg.address} \
  --username ${cfg.account} \
  --password ${cfg.password} \
  --work-dir inBox

第 3 步 — 验证连接
gudong-inbox config test

验证成功后，只需告诉我：
> inBox 笔记已连接成功，共 N 条笔记。
> 你可以试试：
> - "今天记了什么笔记？"
> - "搜索关于 XX 的笔记"
> - "帮我记一条笔记"

安装失败则把错误信息反馈给我。"""
}
```

## 设计要点

1. 提示词里直接嵌入用户的具体配置（含密钥），用户只需复制粘贴一次
2. 三步流程清晰：安装 → 配置 → 验证，AI 照着执行就行
3. 验证成功后的输出格式固定，确保 AI 知道接下来能做什么
4. 没有任何 MCP 相关内容，纯 CLI 操作
