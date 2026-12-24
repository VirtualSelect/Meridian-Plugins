# Meridian 远程桌面组件

这里维护 Windows x64 的 MeridianRemote 原生组件发布流程。组件由 RustDesk 1.5.5 定点源码构建，经过 Meridian 的授权提示、设备状态和本机通信适配后，使用独立的 Ed25519 远控发布密钥签名。

配合 Meridian v1.20 使用时，控制端最多可打开四台设备的独立窗口。被控端一次只允许一个会话，剪贴板和文件传输需要设备所有者分别开启。每次连接仍由 RustDesk 在被控端进行现场确认或独立密码验证。宿主按组件实际报告的能力显示操作。

远程组件不属于 SDK 1 数据插件。Windows 工作台会从最新稳定 Release 直接下载，然后使用内置公钥、签名清单和每个文件的 SHA-256 校验。下载失败时仍可从 Release 下载版本化文件进行离线导入。

稳定下载地址为：

https://github.com/VirtualSelect/Meridian-Plugins/releases/latest/download/meridian-remote-windows-x64.pwbremote

## 连接质量

在远控窗口点击工具栏的信号格，可以查看当前线路、会话延迟、抖动、探测丢包率、接收速率、目标码率、编码、分辨率和最近解码时间。窗口较窄或工具栏竖放时，详情仍然可用。「显示设置 → 显示质量监测」可常驻显示关键指标。

信号格综合会话往返延迟、最近 10 次相邻延迟的平均绝对变化和可用的探测结果。加密桌面会话完成登录后，客户端每两秒向实际连接的 IPv4 端点发送一次 ICMP 请求，超时为一秒。直连时测到被控端，中继时测到中继服务器。丢包率按最近 20 次探测统计，至少需要 3 个样本和 1 个有效回复。全程无回复显示「无回包」，不支持探测的线路显示「不可测」。重连后重新采样。

排查卡顿时，持续滚动远端页面并对比「视频消息」和「解码帧率」。前者统计接收的视频消息条数，后者统计解码完成的画面数。画面静止时两者都可能为零。选择「自动」画质后，中继连接最高使用均衡档，网络波动较大时可切换至流畅档。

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
