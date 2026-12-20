# SDK 1 · 声明式插件

一个数据插件描述一种记录如何进入 Meridian。插件可以复用宿主提供的列表、任务、计划、动态、成果和搜索界面。开发者只需定义列名映射及希望接入的数据渠道。

## 为待办事项加上截止日期

在仓库根目录运行以下命令。若已创建同名插件，可直接编辑其目录。

```sh
node scripts/plugin.mjs init ext-followup "行动跟进"
```

将 `plugins/ext-followup/plugin.json` 改为以下内容。映射左侧是工作台字段，右侧是来源列名。

```json
{
  "id": "ext-followup",
  "title": "行动跟进",
  "version": "1.0.0",
  "sdk": 1,
  "minHost": "1.9.0",
  "type": "task",
  "channels": ["tasks", "schedule"],
  "mapping": { "id": "key", "title": "subject", "dueAt": "due" }
}
```

配套数据独立保存为 `records.json`。

```json
[
  { "key": "T-01", "subject": "确认演示范围", "due": "2026-12-23" }
]
```

运行 `node scripts/plugin.mjs check ext-followup`。检查通过后在目标工作台[安装并启用](integration.md)，导入示例记录。允许计划读取后，日历应在 2026 年 12 月 23 日显示「确认演示范围」。

## 安装清单

| 字段 | 约束 |
| --- | --- |
| `id` | 正则 `^ext-[a-z][a-z0-9-]{0,35}$`。全目录唯一，后续版本不变 |
| `title`、`description` | 标题必填，最长 32。描述可选，最长 160。按宿主字符串长度校验 |
| `sdk` | 数字 1，代表声明式插件协议 |
| `version` | 三段十进制版本号，每段 0 至 999999，不补前导零 |
| `minHost`、`maxHost` | 最低宿主版本必填，最高版本可选，含边界。版本格式同上 |
| `type` | task、issue、bug、review、event、note、document、automation 任选一种 |
| `navigation` | 可选布尔值，默认 true。false 隐藏独立应用，保留已授权的公共页面接入 |
| `channels` | 选一个或多个不同的数据渠道。search 只能作为附加项 |
| `mapping` | 键为下表标准字段，值为源文件列名，最长 60。必须映射 id 与 title |

`plugin.json` 顶层只接受表格中的字段。可在编辑器里通过文件名关联 [Schema](../schemas/plugin.v1.schema.json)，请勿向清单额外写入 `$schema`。

## 收录信息

`listing.json` 单独提供目录信息。投稿时填写分类 `category`（最长 30）、维护者公开账号 `maintainer` 和许可标识 `license`（各最长 80）。请按实际权属填写。可参考[里程碑跟进的收录信息](../plugins/ext-milestones/listing.json)。

## 字段与数据

| 标准字段 | 处理方式 |
| --- | --- |
| `id`、`title` | 每行都需提供有效值。编号在同一插件内唯一，按稳定业务编号生成 |
| `status` | todo、doing、blocked、done，未提供时取 todo |
| `startAt`、`dueAt`、`updatedAt`、`completedAt` | 有效日期或带时区的 ISO 时间。例如 `2026-12-23` 或 `2026-12-23T16:00:00+08:00` |
| `description`、`priority`、`minutes`、`url` | 摘要、优先级、实际分钟数、无账号口令的 HTTP(S) 原文地址 |

清单和数据文件均用 UTF-8，单个文件不超过 1 MiB。提交给宿主时还要给请求外层字段留出空间。每次最多导入 500 条。公开样例额外要求至少一条虚构记录，只保留映射列，值限字符串、数字或布尔值。宿主允许的一些空值和额外列不适合公开投稿。

## 渠道与权限

| 选用渠道 | 可供哪些界面读取 |
| --- | --- |
| tasks、schedule、reviews | 今日、计划中的任务、日程或评审 |
| notes、activity | 今日摘要与动态 |
| results | 成果与报告，完成记录建议带 done 和 completedAt |
| search | 增加搜索摘要的授权开关 |

管理员可以单独调整展示权限。宿主基于渠道推导这些开关。`type: "automation"` 只标记记录类型。外部包无法注册任意脚本、网络请求、凭据、路由、后台任务或 IM 监听器。

## 版本管理

插件内容版本、SDK 接口版本、宿主版本与目录格式版本相互独立。对同一 ID 发版时提高插件版本。对字段重命名先用旧样例验证映射，明确旧数据如何转换。涉及不兼容更改时先设计迁移方案，避免用户丢失已有映射。上架检查独立于宿主，发布前还应使用目标版本的真实解析器和插件管理器确认行为。
