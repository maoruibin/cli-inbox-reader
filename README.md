# gudong-inbox-cli

> CLI tool that lets AI agents read and write your inBox notes from S3/WebDAV. No MCP, no server, just a command.

## Why

[inBox](https://inbox.gudong.site) is a local-first notes app that syncs via S3 or WebDAV. This CLI gives AI coding agents (Codex, Claude, Cursor etc.) direct access to your notes through simple shell commands — no MCP protocol, no config files to fight with, no app restarts.

Inspired by [Agently Mail](https://agent.qq.com) — the idea that a CLI + Skill is simpler and more reliable than MCP for AI agent integration.

## Quick Start

```bash
# Install
npm install -g gudong-inbox-cli

# Configure (S3 example)
gudong-inbox config init \
  --cloud-type s3 \
  --endpoint https://s3.cn-south-1.qiniucs.com \
  --bucket my-bucket \
  --access-key AKID... \
  --secret-key SECRET... \
  --region cn-south-1 \
  --work-dir inBox

# Verify
gudong-inbox config test

# Use
gudong-inbox list --limit 5
gudong-inbox search --query "Flutter"
gudong-inbox read --id b10a4576df11401c8673
```

## Commands

| Command | Description |
|---------|-------------|
| `list` | List note summaries (with time range and date field filtering) |
| `read` | Read full content of a single note by ID |
| `search` | Search notes by keyword in title/body/tags |
| `tags` | List all tags with usage counts |
| `create` | Create a new note |
| `update` | Partially update an existing note |
| `delete` | Soft-delete a note (requires --confirm) |
| `config init` | Set up cloud storage credentials |
| `config show` | Show current config (secrets masked) |
| `config test` | Test connection to cloud storage |

## Config

Config is stored at `~/.gudong-inbox/config.json` (created by `config init`). Environment variables (`CLOUD_TYPE`, `S3_ENDPOINT`, etc.) work as fallback for compatibility with the MCP version.

## Skill for AI Agents

A `skill/SKILL.md` is included. Install it to your AI agent's skill directory:

```bash
# For Codex
cp skill/SKILL.md ~/.codex/skills/gudong-inbox/SKILL.md
```

Once installed, the AI agent will automatically discover the skill and know when to use `gudong-inbox` commands — no MCP, no restart needed.

## How it works

```
AI agent (Codex / Claude / Cursor)
        ↓ exec_command
  gudong-inbox (standalone CLI process)
        ↓ S3 ListObjects / WebDAV PROPFIND
  your cloud storage
```

Each command is a standalone process that connects directly to your S3/WebDAV storage, reads inBox note JSON files, and outputs structured JSON. No persistent server, no protocol handshake, no startup failures to debug.

## License

MIT
