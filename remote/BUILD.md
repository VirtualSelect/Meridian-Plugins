# Meridian Remote

此组件派生自 RustDesk 1.5.5 和 hbb_common，遵循 GNU AGPL v3。完整许可和原作者声明见随包 LICENCE。定制部分包括 MeridianRemote 应用标识、窗口、连接确认、剪贴板与文件权限、最多四个独立控制窗口、单个被控会话、设备状态和本机通信。对应版本源码地址记录在签名清单的 source 字段，安装后可在插件中心打开。

## 构建

1. 在本仓库根目录执行 `python remote/prepare.py engine`。需要 Python 3.10 或以上。生成目录必须是新目录。脚本验证两个上游归档的提交和 SHA-256，保留 Cargo.lock 和 flutter/pubspec.lock。
2. 按 `.github/workflows/remote-windows.yml` 的 bridge 作业在 Ubuntu 22.04 生成绑定，使用 Flutter 3.22.3、Rust 1.75.0 和 flutter_rust_bridge_codegen 1.80.1。将作业产物放进新的 Windows 源码目录，保持 src、flutter 相对路径。使用源码归档时，若 engine 目录已有 src/bridge_generated.rs 和 flutter/lib/generated_bridge.dart，可直接进入下一步。
3. Windows x64 使用 VS 2022 Desktop development with C++、LLVM 15.0.6、Flutter 3.24.5、Rust 1.75.0 MSVC、WiX 3.14.1 和工作流指定的 vcpkg 版本。按 windows 作业校验 Flutter 引擎，应用下拉菜单补丁，执行带锁依赖安装和会话测试。在 engine 执行 `python build.py --portable --flutter --skip-portable-pack --hwcodec --vram`。
4. 在 PowerShell 中将 `$env:PWB_REMOTE_VERSION` 设为组件版本（例如 `1.2.0`）。将 flutter/build/windows/x64/runner/Release 中的 rustdesk.exe 改名为 MeridianRemote.exe，复制 LICENCE 及本文件，执行 `python ../remote/service.py flutter/build/windows/x64/runner/Release --version $env:PWB_REMOTE_VERSION`。生成的 MeridianService.msi 和签名清单共用该版本号。
5. Windows 工作流输出待签名目录、meridian-remote-source.tar.gz 和正式签名组件。发布工作流使用 `remote/pack-remote.mjs` 验证密钥、生成组件和检查摘要。构建脚本和源码归档不包含签名私钥。

Meridian 以单独进程使用此组件。默认关闭入站访问。启用后，现场确认、独立密码验证、画面传输、输入与系统登录均由 RustDesk 和 Windows 处理。
