# AGENTS.md（gudong-inbox-cli · inBox 命令行工具）

> **项目记忆卡（轻量档）**：快照 + 地图 + 规矩，细节在 wiki 与 README。
> **最后核实：2026-08-30（对照 main@38e4073、package.json v1.1.0）**

- [`../AGENTS.md`](../AGENTS.md) —— 生态总纲（日志 / 提交纪律 / intent / 设计规范）
- [`../docs/ai-logging-verification.md`](../docs/ai-logging-verification.md) —— AI 日志与验证规范
- [`../../ReKnowledge/inbox-wiki/`](../../ReKnowledge/inbox-wiki/INDEX.md) —— 协议权威源；本 CLI 被官方指定为**新端实现的 TS 参考镜像**（见 [clients/cli.md](../../ReKnowledge/inbox-wiki/clients/cli.md)）

## 0. 快照

**一句话**：给 AI agent 用的 inBox 笔记读写 CLI（`gudong-inbox`），直连 S3/WebDAV 云存储，无 MCP 无服务端，一条命令读写笔记。

| 维度 | 值 |
|---|---|
| 形态 | npm 包 `gudong-inbox-cli`（bin：`gudong-inbox`），Node ≥ 20，ESM + TypeScript |
| 版本 | 以 `package.json` 为准（已发布 npm，发布版本可 `npm view gudong-inbox-cli version` 核对） |
| 依赖 | `@aws-sdk/client-s3` + `webdav`；测试 vitest，运行 tsx |
| 配置 | `~/.gudong-inbox/config.json`（chmod 600，`config init` 生成；环境变量同名回退） |
| 分支 | main 单分支；只本地 commit，不自动 push |

## 1. 目录地图

```
src/
├── index.ts            CLI 入口：命令路由（list/read/search/tags/box*/create/update/delete/config*）
├── config.ts           配置加载（文件优先，env 回退）+ secret 掩码
├── note/
│   ├── types.ts        ★★ inBox 笔记 JSON ver=2 的 TS 镜像（含批注 NoteAnnotation/links），
│   │                      改前必读 inbox-wiki/protocols/note-json-schema.md
│   ├── parser.ts       ★★ 云端 JSON ↔ 运行时对象（容错解析），同样对齐协议层
│   └── service.ts      ★★ 核心读写逻辑：冲突检测（ConflictError，比 updated_at）/ 软删除
│   │                      is_removed / boxes.json 清单 / TTL 缓存；改前必读 sync-protocol.md
├── cloud/
│   ├── types.ts        CloudProvider 抽象（list/read/write）
│   ├── s3.ts / webdav.ts   两个云存储实现
│   └── factory.ts      按 cloudType 创建 provider + notes 目录规则（s3 无前导斜杠，webdav 有）
└── *.test.ts           parser / service 单测（vitest）
skills/gudong-inbox/SKILL.md   随 npm 包分发的 agent skill 安装文件
PROMPT_TEMPLATES.md            inBox App「Agent 接入」页面的提示词设计文档（占位符由客户端填充）
```

（根目录 `amp` 是个空文件，历史遗留，勿当模块引用。）

**协议红线**：`types.ts` 字段增删、parser 解析规则、service 的冲突/软删/盒子语义，都属于跨端协议变更——动前读 [`inbox-wiki/protocols/`](../../ReKnowledge/inbox-wiki/protocols/README.md)，动后更新 note-json-schema.md + cross-platform-matrix.md。

## 2. 开发约定（项目特有）

- 输出全部 JSON（`output()` 统一 pretty-print），新命令保持机器可解析；错误走 stderr + exit 1。
- 写操作必须带冲突检测与 `--confirm` 保护（删除类），新命令沿用现有模式。
- 凭据不落日志、不进 git；`config show` 已做掩码，别破坏。
- 测试先行：parser/service 的行为改动补 vitest 用例再交付。

## 3. 常用命令

```bash
npm run dev            # tsx 直接跑（node dist 前的快速验证）
npm test               # vitest run（交付前必跑）
npm run build          # clean + tsc + chmod +x dist/index.js
node dist/index.js --help
gudong-inbox config test   # 连通性验证（真实云端）
```

## 4. 发版 / 分发

npm 公开包，无 CI：`bump package.json version` → `npm test` → `npm run build`（`prepublishOnly` 已含 test+build）→ `npm publish`（由咕咚执行）。发版后核对 README 版本示例与 skill 文件是否同步。
