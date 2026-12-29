# Markdown 编辑器

适用于 Meridian 1.25.4 及以上提供 Web API 1 的工作台。可在 Windows 主仓客户端和部署版浏览器的插件中心在线安装，也可以使用官方签名的 .pwbplugin 离线导入。文件和草稿保存在使用者设备。

工具栏提供即时渲染、所见即所得、源码分屏和原始源码。使用 Ctrl+S 保存，Ctrl+Shift+S 另存，Ctrl+F 查找，Ctrl+P 打印。维护项目文档的精确排版或修改 YAML 头时请选择原始源码。图片保存到文档旁的 assets 目录，单文件授权时可以选择目录或嵌入图片。代码高亮、Mermaid 和 KaTeX 均可离线使用。

## 本地开发

从仓库根目录使用 Node.js 24 运行以下命令。

```sh
npm ci --prefix markdown-editor --ignore-scripts
node scripts/build-web-plugin.mjs
npm test --prefix markdown-editor
node scripts/pack-web-plugin.mjs markdown-editor dist/trial --trial
node scripts/verify-web-plugin.mjs dist/trial/markdown-editor-1.1.0.pwbplugin dist/trial/web-plugins.pub
```

打包前提交当前插件源码，源码归档取自 HEAD。每次试用使用新的输出目录，生成临时密钥，问候示例与 Markdown 使用同一试用公钥。将 PWB_WEB_PLUGIN_PUBLIC_KEY 指向本次生成的 web-plugins.pub 后，在对应宿主源码中启动测试环境或构建候选包。运行时只需要公钥。详情见 [开发规范](../web-sdk/README.md)。
