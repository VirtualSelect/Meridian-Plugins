# 远控组件发布

公共插件仓库同时承载声明式数据插件和 MeridianRemote 原生组件的发布入口。远控组件使用独立的 Ed25519 密钥，公共目录的 catalog/trust.pub 不参与远控验签。

## 一次性设置

1. 将主仓库 deploy/remote-signing.pub 的内容同步到 remote/remote-signing.pub。
2. 在仓库 Secrets 中创建 MERIDIAN_REMOTE_SIGNING_KEY，内容为配套的 PKCS#8 Ed25519 私钥。
3. 在仓库 Actions 设置中允许 GitHub Actions 创建和上传 Release。
4. 先用 workflow_dispatch 发布一次，下载组件和源码归档，核对 SHA256SUMS 以及正式 Windows 宿主显示的远控发布公钥指纹。

远控公钥指纹应为：

f2198f40f334f0cb4c94404f4135f1b695e75dce970f975808b9cd0905f511e7

私钥不进入提交、工作流输出、Release 附件或 issue。工作流会在打包前比较私钥派生公钥与仓库中的 remote-signing.pub，二者不一致时停止发布。

## 发布流程

在 Actions 中打开 Meridian Remote Windows release，输入以下字段。

| 字段 | 说明 |
| --- | --- |
| version | 三段式远控组件版本，例如 1.0.0 |
| meridian_ref | 用于读取定制适配和锁定上游源码的 Meridian 提交或标签 |

工作流将生成配套源码归档，并把组件清单的 source 指向同一 Release 中的 meridian-remote-source.tar.gz。组件发布成功后，客户端使用下方稳定地址获取最新版本。

https://github.com/VirtualSelect/Meridian-Plugins/releases/latest/download/meridian-remote-windows-x64.pwbremote

主仓库正式 Windows 构建已经把这个地址写入 apps/desktop/remote-release.json。首次发布远控组件前下载按钮会提示找不到组件，发布完成后无需重新上传 .pwbremote，客户端可以直接安装和更新。

## 验证

工作流会运行 remote/verify-remote.mjs。维护者还应在正式 Windows 包中执行：

    npm run check:remote -- "D:\Downloads\Meridian" "D:\Downloads\meridian-remote-1.0.0-windows-x64.pwbremote"

两端应显示同一个远控发布公钥指纹。旧的候选组件使用临时密钥，只能和同一次构建产生的候选宿主配套，不能导入正式 Windows 客户端。
