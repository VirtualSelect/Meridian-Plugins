# Meridian Web API 1

应用以 `web-` 开头，Markdown 保留 `markdown-editor`。在单独文件夹提供 manifest.json 和 build.mjs。构建输出 dist，入口使用独立 IIFE，样式和脚本按包内路径调用 host.style、host.script，读取文本使用 host.text。依赖随包离线提供。清单约定见 [manifest.schema.json](manifest.schema.json)，接口见 [types.d.ts](types.d.ts)，最小应用见 [问候示例](../examples/web-greeting)。

宿主将每个应用放入独立的沙箱页面并创建专属消息通道。入口挂载到 #root，通过 client.js 访问能力。用 host.getInfo 查看运行环境和可用的文件能力，用 host.onThemeChanged 接收首次主题及后续变化。开发测试可以在导入 client.js 前把 mockHost() 赋给 globalThis.MeridianWeb。

- 用户操作后调用 files.open 或 directory.choose。文件引用只在本次运行有效。files.save 接收上次读取内容的 SHA-256 与 Uint8Array，冲突时先重新读取并提示用户。目录下的附件通过 directory.readAsset 和 directory.writeAsset 读写，新增图片使用 assets/image-<UUID>.png 等受支持的名称。
- storage 按插件和账号隔离，记录包含 id、name、updated 和每次修改新生成的 token。首次写入的 expected 为 null，修改或删除须携带上次 token。临时会话仅保留会话记录。
- lifecycle.setDirty 接受 false、true 或 pending。尚未持久化的修改标为 true，正在写入标为 pending。宿主发出关闭请求时调用 onBeforeClose 注册的处理函数。将自动草稿作为主要恢复方式。
- 在当前用户操作中通过 clipboard.write、output.print 和 output.download 请求宿主复制、打印和下载。运行页面使用隔离来源，网络、持久存储、文件及工作台权限由宿主控制。

## 包和目录

.pwbplugin 使用 MWEB1 加换行作为类型标识。接下来是四字节大端签名清单长度和 UTF-8 签名封装，最后是按清单顺序拼接文件的 gzip 流。封装的 body 是原始 JSON 字符串，signature 是对 body 的 UTF-8 字节签名后的 Base64。单包和解压后资源总量各限 32 MiB，最多 512 个文件。宿主验证 Web 专用 Ed25519 签名、ABI、宿主和平台范围、路径、权限与逐文件 SHA-256。

使用 scripts/build-web-plugin.mjs 构建插件，使用 scripts/pack-web-plugin.mjs 打包，使用 scripts/verify-web-plugin.mjs 核验。正式频道由主分支手动运行 Web plugins 工作流维护，使用 web-plugin-release 受保护环境的 MERIDIAN_WEB_SIGNING_KEY。首次建频道时勾选 initialize，后续发布读取并验证上一版索引，继承其他应用和撤销项。索引 180 天内需重新签发，宿主通过独立渠道预置 Web 公钥。
