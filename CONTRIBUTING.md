# 提交数据插件

欢迎提交符合 [SDK 1](docs/sdk-1.md) 的声明式插件。插件通过 JSON 将记录映射到工作台已有页面。如需第三方账号、在线写入、自定义脚本或原生程序，请先说明需求和预期行为，不要把这些内容放进数据清单。

## 1. 准备目录

在 [plugins](plugins/) 查找相近插件和已使用的编号。新插件选用稳定、易辨认的 `ext-` 编号。准备 Node.js 24，在仓库根目录运行以下命令。

```sh
node scripts/plugin.mjs init ext-followup "行动跟进"
```

在 `plugins/ext-followup/` 中只保留生成的四个文件。每个文件均应是非空的 UTF-8 普通文件，大小不超过 1 MiB。

- `plugin.json` 的编号须与目录名一致。只声明功能所需的数据渠道。用 [JSON Schema](schemas/plugin.v1.schema.json) 辅助编辑。
- `records.json` 提供 1 至 500 条虚构记录，只保留映射列。不要上传真实用户数据、内部地址、密钥或访问令牌。
- `listing.json` 填写 `category`、`maintainer` 和 `license`。生成器允许维护者和许可暂留 `null`，提交前请填入公开账号和实际许可标识。可参考[里程碑跟进的目录信息](plugins/ext-milestones/listing.json)。
- `README.md` 写明数据来源、列名映射、所需权限、试用步骤、预期结果与限制。第三方插件在此注明版权归属和适用许可，保留必要的声明。

## 2. 验证并更新预览

```sh
node scripts/plugin.mjs check
node --test tests/check.test.mjs
node scripts/plugin.mjs catalog > catalog/v1.preview.json
```

在目标工作台[手动安装](docs/integration.md)，验证启用、导入、展示、撤销权限和停用。检查 Git 差异，确认目录预览中只改变了预期条目。校验工作流会比对生成结果。请将预览随插件一起提交，正式目录 `catalog/v1.json` 由维护者单独签发。

## 3. 发起 Pull Request

一个 PR 聚焦一款插件。写明编号和版本、接入页面、权限理由、测试环境及结果。更新规范或工具请单独提交，并说明兼容性和新增测试。

维护者会复核编号归属、权限、数据、许可和实际展示效果。通过审核并合入后，插件可从仓库手动安装。在线目录在[独立发布](docs/distribution.md)后更新。

## 更新插件或停止维护

- **更新**沿用编号，提高三段式版本号，列出新增权限和用户可见的变化。使用旧版虚构记录检查映射，验证升级和恢复上一版。若需迁移，提供可复现的转换步骤。
- **移交**由现有维护者或经复核的继任者说明归属变更，避免更换维护者时顺带修改插件行为。
- **退役**说明受影响的编号和版本、原因和可选的迁移方法。保留原编号，避免其他插件接管已安装用户的更新。

遇到可能涉及安全或隐私的问题，请避免在公开议题或 PR 中粘贴真实数据和凭据。
