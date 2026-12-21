# Meridian 远程桌面组件

这里维护 Windows x64 的 MeridianRemote 原生组件发布流程。组件由 RustDesk 1.5.5 定点源码构建，经过 Meridian 的授权提示、设备状态和本机通信适配后，使用独立的 Ed25519 远控发布密钥签名。

配合 Meridian v1.20 使用时，控制端最多可打开四台设备的独立窗口。被控端一次只允许一个会话，剪贴板和文件传输需要设备所有者分别开启。每次连接仍由 RustDesk 在被控端进行现场确认或独立密码验证。宿主按组件实际报告的能力显示操作。

远程组件不属于 SDK 1 数据插件。Windows 工作台会从最新稳定 Release 直接下载，然后使用内置公钥、签名清单和每个文件的 SHA-256 校验。下载失败时仍可从 Release 下载版本化文件进行离线导入。

稳定下载地址为：

https://github.com/VirtualSelect/Meridian-Plugins/releases/latest/download/meridian-remote-windows-x64.pwbremote

## 发布文件

每个正式远控 Release 包含以下文件。

- meridian-remote-<版本>-windows-x64.pwbremote
- meridian-remote-windows-x64.pwbremote
- meridian-remote-source.tar.gz
- SHA256SUMS

稳定文件名供客户端自动更新。版本化文件、源码归档和摘要用于审核、回退和离线安装。

## 运行构建

远控发布需要仓库 Secret MERIDIAN_REMOTE_SIGNING_KEY。Secret 内容必须是与 remote-signing.pub 配对的 Ed25519 PKCS#8 私钥。私钥只在 GitHub Actions 的内存工作区写入临时文件，不能提交到仓库。

手动运行远控发布工作流，输入组件版本和对应的 Meridian 源码引用。工作流会构建 RustDesk 定点源码、生成服务安装程序、组装组件、验签、生成 SHA-256 清单并发布 GitHub Release。

也可以创建形如 remote-v1.0.0 的标签触发发布。标签版本必须是三段数字，正式 Release 使用稳定文件名供客户端访问。

## 许可

远控组件包含 RustDesk 派生代码，随组件和源码归档提供 AGPL-3.0 许可证及原作者声明。remote/ 中的构建适配、发布清单和文档按本仓库许可证维护。组件的完整源码以每个 Release 中的源码归档为准。
