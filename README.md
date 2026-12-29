# Meridian Plugins

将项目节点、阅读摘记等已有记录带入 Meridian 的计划、成果和搜索。这里提供可直接试用的数据插件、SDK 1 规范和离线开发工具。

[安装与升级](docs/integration.md) · [开发规范](docs/sdk-1.md) · [提交插件](CONTRIBUTING.md) · [目录发布流程](docs/distribution.md) · [远控组件发布](docs/remote-release.md)

## 办公中心工具

[开发计划与验收约定](docs/office-tools.md)涵盖文档转换、PDF、图片、OCR 、文档助手和[文档翻译](document-translator/README.md)。六个工具均有预览实现。文档翻译采用固定的独立浏览器资源，其余五个工具可按工具生成独立签名包。应用入口与文档库由主仓库维护。

## 服务器管理

[Terminal 网页组件](terminal/web/README.md) 面向 macOS、Linux 本机工作台和浏览器部署版，随支持它的 Meridian 宿主构建。源码和测试在这里维护，管理员权限与工作台接入由宿主提供。

[Meridian Terminal](terminal/README.md) 在 Windows x64 工作台 v1.23.0 及以上版本提供多会话 SSH 终端、服务器分组和 SFTP。组件独立签名，支持插件中心安装及离线导入 `.pwbplugin`。终端组件使用独立更新索引，远控组件继续使用原有的稳定地址。

## Windows 远程桌面

Windows x64 工作台使用独立的 MeridianRemote 组件。组件经过独立 Ed25519 密钥签名，客户端从最新稳定组件地址直接下载并验签。远控构建、源码归档、服务安装程序和发布说明位于 remote/。

远控组件与 SDK 1 数据插件使用不同的安装协议。远控组件不会进入 catalog/v1.json，客户端也不会把普通 JSON 插件当作原生组件运行。

## 试用插件

| 插件 | 接入效果 | 安装清单 | 虚构数据 |
| --- | --- | --- | --- |
| [里程碑跟进](plugins/ext-milestones/README.md) | 查看项目列表，在计划日历跟踪期限，在成果里核对工时 | [plugin.json](plugins/ext-milestones/plugin.json) | [records.json](plugins/ext-milestones/records.json) |
| [阅读摘记](plugins/ext-reading-notes/README.md) | 在公共页面检索摘记，不增加侧栏菜单 | [plugin.json](plugins/ext-reading-notes/plugin.json) | [records.json](plugins/ext-reading-notes/records.json) |

**安装插件和导入数据是两个步骤。每次导入会替换该插件的现有记录。** 请在空白测试环境试用示例。

1. 以 Meridian 管理员身份打开「设置 → 插件中心」。如果有「公共插件」入口，可按名称查找插件，查看权限后确认安装。
2. 也可以从表格中打开对应的 `plugin.json`，下载原始 JSON 文件，再在「安装或升级插件」中选择它。
3. 核对权限并手动启用。在插件详情选择「导入数据」，导入同一行的 `records.json`，按对应插件的说明检查结果。

两个示例均要求 Meridian 1.9.0 或更高版本，并需要工作台支持 SDK 1。在线目录的可用性取决于所用客户端和部署配置。手动安装无需开发工具。

## 独立 Web 功能插件

[Markdown 编辑器](markdown-editor/README.md) 支持本机目录、多标签、公式和流程图。Meridian 1.25.4 起可通过 Web API 1 运行独立签名包，开发和打包约定见 [Web SDK](web-sdk/README.md)。Web 功能插件和 SDK 1 数据插件分别签发和验收。

## 开发第一个插件

使用 Node.js 24，在仓库根目录运行。SDK 1 数据插件工具无需安装依赖。运行完整测试前，请先在仓库根目录执行 `npm ci --ignore-scripts`。

```sh
node scripts/plugin.mjs init ext-followup "行动跟进"
node scripts/plugin.mjs check ext-followup
```

打开 `plugins/ext-followup/`，按 [SDK 1 示例](docs/sdk-1.md)修改字段和数据，再次运行检查。生成器不会覆盖已有目录。

| 文件 | 用途 |
| --- | --- |
| `plugin.json` | 定义名称、兼容范围、数据渠道和列名映射，工作台安装时读取 |
| `records.json` | 提供虚构记录，让其他人能复现示例 |
| `listing.json` | 声明分类、维护者和许可，供目录收录 |
| `README.md` | 说明使用步骤、权限理由和预期结果 |

开发工具默认按工作台 1.9.0 检查声明范围。可通过环境变量 `MERIDIAN_HOST_VERSION` 指定其他目标版本。投稿前还要在目标工作台验证实际效果，详见[投稿指南](CONTRIBUTING.md)。

## 许可

本仓库的原创开发工具、文档及示例插件 `ext-milestones` 和 `ext-reading-notes` 采用 [MIT 许可](LICENSE)。第三方插件按各自的 `listing.json` 与随附许可说明使用。
