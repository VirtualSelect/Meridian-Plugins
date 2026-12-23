# Meridian Terminal

Windows x64 服务器管理插件，最低宿主版本为 Meridian 1.23.0。通过工作台插件中心安装或导入签名的 .pwbplugin。插件使用本机 Node.js 和隔离的 WebView2 页面，服务端只接收加密配置。

## 构建与测试

使用 Node.js 24 LTS，在 terminal 目录运行以下命令。源码归档解压后根目录中的 LICENSE 与原仓库许可证一致。

```sh
npm ci --ignore-scripts
npm run check
npm run build
npm test
```

测试使用独立的本地回环 SSH/SFTP 服务和临时身份，终端只回显测试输入。产物包含终端脚本和样式、SSH 引擎、目录管理模块及依赖许可。

## 签名与发布

`terminal-signing.pub` 与工作台 `deploy/terminal-signing.pub` 固定同一 Ed25519 公钥。签名环境使用 `MERIDIAN_TERMINAL_KEY` 指定密钥文件，或在受保护的 Actions 发布环境设置 `MERIDIAN_TERMINAL_SIGNING_KEY`。运行 `npm run package` 生成带版本的安装包、签名索引、源码和 SHA256SUMS。签名私钥由发布者保管。

正式发布在主分支手动运行 Terminal Windows release，确认版本与 manifest.json 一致。版本标签使用 terminal-v 加版本号，terminal-channel 预发布版仅托管已签名的更新索引。两个发布入口均关闭 Latest，保留 Remote 的稳定下载地址。
