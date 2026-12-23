# Terminal 网页组件

面向 macOS、Linux 本机和浏览器部署版。SSH 和 SFTP 从工作台主机发起。浏览器选择私钥并提交内容，文件传输使用流，组件不接受服务器本地私钥路径。仅管理员可在 HTTPS 或本机回环入口使用。Windows 原生组件仍按[原流程](../README.md)发布。

[源码清单](sources.json) 中的 shared 文件以 terminal 为根，web 文件以本目录为根。共用文件管理界面、侧栏、样式和消息协议。凭据表单、快捷键、SSH 引擎、目录和文件流适配在这里维护。宿主负责身份、授权、加密存储、HTTP 路由和生命周期。网页版本随宿主交付，不使用 Windows 安装包或 SDK 1 目录。

在 terminal 目录使用 Node.js 24 执行以下验证。构建检查在临时目录组合源码并校验类型，回环测试只使用内存 SSH/SFTP 服务。

```sh
npm ci --ignore-scripts
node web/check.mjs
node --test web/session.test.mjs
```

变更后在 Meridian 审查并更新固定源码副本，再从其根目录运行 `node tools/check-plugin-pair.mjs ../Meridian-Plugins`、`npm run build:platform` 和 `node --test tools/test-web-terminal.mjs`。详见[宿主使用说明](https://github.com/VirtualSelect/Meridian/blob/main/docs/terminal.md)。
