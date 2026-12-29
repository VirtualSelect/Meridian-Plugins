# 办公中心工具开发计划

六个工具已有预览实现。执行 `npm ci --ignore-scripts`、`node scripts/build-office.mjs` 和 `node --test tests/*.test.mjs` 验证。输出位于 dist/office，宿主按 manifest.json 的摘要固定资源。[动作清单](office-tools.json) 供两仓库核对设计，只描述候选输入、输出、阶段和执行位置。清单不授予权限，不是安装包，也不会出现在 SDK 1 数据插件目录。没有主仓库访问权限也可在这里维护工具和测试。

| 工具 | 首次交付 | 负责的操作 |
| --- | --- | --- |
| [文档转换](../document-converter/README.md) | P0-A，P0-B 与 P1 扩展 | 笔记导出、Office 转 PDF、表格交换、旧版 Office 转可编辑格式 |
| [PDF 工具](../pdf-tools/README.md) | P0-A | 页面编排、逐页导出、文本提取与压缩 |
| [图片工具](../image-tools/README.md) | P0-A | 图片转 PDF、尺寸和质量调整 |
| [文字识别](../ocr/README.md) | P1 | 扫描页识别、可搜索 PDF、校对坐标 |
| [文档翻译](../document-translator/README.md) | P1 | 分析及导出均在设备上完成。译文引擎、按次转交和接续权限由工作台单独校验 |
| [文档助手](../document-ai/README.md) | P2 | 授权选段摘要、版本对比 |

[Meridian 办公中心](https://github.com/VirtualSelect/Meridian/blob/main/docs/document-center.md) 负责入口、文档库、模板、文件授权、任务、预览、保存和业务联动。插件只接收当前任务的输入，返回产物和警告。SSH/SFTP 由 [Terminal](../terminal/web/README.md) 独立维护，不授予文档工具远程访问能力。

## 文档翻译的固定资源

单独构建 `translator.js`，只有分析文件或导出时才需要加载。宿主按同一构建的 `manifest.json` 逐件核对。PDF 和文字识别只允许原办公中心或已配对随身版的同源静态资源。格式模块不读取模型、用户配置或语言包目录，不请求任何外部翻译服务。宿主持有原件并按编号传回已完成的译文。仅在用户选择时向本次授权的工作台交付选段。此组件不接受独立 `.moffice` 代码替换。

## 独立签名包

在可信构建环境中先执行 `npm ci --ignore-scripts` 和 `npm run build`。通过环境变量 `MERIDIAN_OFFICE_SIGNING_KEY` 指向仓库外的独立 Ed25519 私钥 PEM，签名结束后清除环境变量。不要复用终端或主程序发布密钥，不要在工作台运行环境放置私钥。

```sh
npm run pack:office -- 0.2.0 dist/review-0.2.0
npm run pack:office -- 0.2.1 dist/pdf-0.2.1 pdf-tools
```

目标目录须为新目录。省略工具名会生成全部五个包，也可列出指定的工具。每个 `.moffice` 封装 UTF-8 JSON 正文和 Ed25519 签名。签名绑定格式、ABI 1、工具标识、版本、代码或指令、许可声明。`pins.json` 固定每个包的 SHA-256。通过可信渠道核对并部署清单，公钥须独立验证。宿主的 `MERIDIAN_OFFICE_PACKAGES` 指向清单，`MERIDIAN_OFFICE_PUBLIC_KEY` 指向 PEM 公钥，两者都用绝对路径。更新清单前检查版本，授权的旧清单仍可用于回退。

四个工具导出浏览器模块 `run(files, action, options, signal, progress)`，只应加载完全可信的发布者。文档助手包仅含五条指令。包不包含服务器可执行程序，不替换宿主的工作线程、OCR 语言包、模型或 Office 执行器。跨平台 CI 使用临时密钥构建与验签，不发布包。

## 交付约定

1. 每个工具使用表中目录名作为稳定 ID，动作 ID 在工具内唯一。每行描述允许的输入与输出组合，禁止把两个不相关的方向合并为一行。相同格式仅在明确编辑或另存时使用。新增方向先改清单与对应目录的验收用例，宿主确认兼容后才进入开发。
2. `browser` 由浏览器 Worker 离线运行，`desktop` 由桌面本机隔离进程运行，`server` 指用户确认的自建实例。文字识别使用随包的本地中英文语言数据，在浏览器中运行。仅 `model` 动作可通过宿主向用户选定的模型提交已授权文字。缺组件、超限或离线时说明原因，不得自动改换执行位置。
3. 任务输入包含动作、按顺序排列的只读文件流或笔记快照、范围与选项、限额和取消信号。输出包含命名的结果流、媒体类型、大小、页码映射与警告。错误区分不支持、损坏、超限、缺组件、超时和取消。不得自行写入原件、工作台数据库、邮件或同步目录。
4. 首版浏览器代码由宿主固定版本、构建并按需加载。原生工具后续按平台独立版本和签名，声明宿主版本区间、所需权限与资源上限。安装前由宿主验签并复核兼容性。浏览器组件可使用上面的独立包，不复用 Windows Terminal 的信任密钥，不向 SDK 1 注入脚本。
5. 使用合成样本在 macOS、Windows、Linux 桌面及 Linux 部署浏览器验证。记录中文字体、峰值内存、耗时和版式差异，覆盖拒绝未授权输入、断网、取消、超时及临时文件清理。不得提交真实文档、密钥、模型请求或转换缓存。

本仓库执行 `node --test tests/*.test.mjs` 和 `node scripts/plugin.mjs check`。同时维护两仓库时，从 Meridian 根目录执行 `node tools/check-plugin-pair.mjs ../Meridian-Plugins`。该检查只读取文件，不启动转换器或执行另一个仓库的脚本。

## 当前预览版

- [文档转换](../document-converter/index.mjs) 处理文本、结构化笔记、Office 文档与表格。带图片的 Markdown 输出为 ZIP。表格使用字符串交换，公式不执行，DOCX 与 Markdown 交换简单表格和标题。PDF 转 Word 默认按原坐标重建文字，规则网格转为带边框、底色和空单元格的 Word 表格。独立插图优先嵌入正文，复杂图层保留为背景。整页图片模式使用正文内嵌图片，另可仅提取文字。扫描页或复杂版式会自动按页回退并报告页码。PDF 转 Excel 会参考相邻行的列位置。Word 转 Markdown 将正文内嵌图片随文打包。请人工核对多栏和复杂表格。
- [PDF](../pdf-tools/index.mjs) 与 [图片](../image-tools/index.mjs) 在浏览器内运行。图片可裁剪、旋转和镜像。PDF 页码使用从 1 起算的范围，多文件可用英文分号分别选页，压缩可将 PDF 栅格化，不适用于需保留文本层的文档。
- [OCR](../ocr/index.mjs) 使用同源的中英文 Tesseract 语言包，扫描结果附页码、低置信度词和坐标，阈值可配置。任务完成或取消时终止 Worker。
- [文档助手](../document-ai/index.mjs) 提供指令模板和输入校验。模型鉴权、用户确认、去重和记账由宿主完成。模型请求禁止后台重放。
- [Office 转 PDF](../document-converter/office.mjs) 仅接收管理员配置的绝对路径。服务部署须由隔离执行器限制网络、目录、子进程及内存。不要给不可信文档直接开放未隔离的 LibreOffice。组件不处理云盘、宏、外链或密码保护文件。
- [旧版 Office 转换](../document-converter/office.mjs) 的 `officeModern` 由宿主单独启用，默认关闭。仅在授权后将原件副本交给指定电脑或服务器，DOC、XLS、PPT 分别转为 DOCX、XLSX、PPTX，再按现代文档导入。输入和输出各限 25 MiB，超时 120 秒。OLE 头与目录仅用于初筛，不能证明文件安全。必须单独配置受信任的隔离执行器绝对路径，禁网，限制任务目录、进程树、内存及 CPU，禁用宏与外部更新。没有隔离条件时请自行另存为新格式。插件不查找系统程序，不回退到 Office 转 PDF 组件。转换后重新校验文档包，复杂排版、公式和图表需人工核对。模拟执行器仅验证接口与拒绝路径，真实转换质量另验。
- 预览实现与验收目标分开维护。六个工具在宿主内独立启停，共用一份固定构建。尚未发布独立原生安装包。构建产物含第三方组件，分发时须保留 LICENSES.txt。

## 准备离线资源和可选高级引擎

浏览器组件、PDF 工作线程、OCR 引擎、简体中文及英文语言包都由宿主随版本提供。打开工作台后无需公网即可使用，浏览器仍需访问本机或内网工作台。使用模型功能时，联网及费用取决于模型设置。

高级 PDF 转换使用 [独立脚本](../document-converter/advanced.py) 和 [固定版本依赖](../document-converter/requirements.txt)。脚本由宿主按清单校验。浏览器签名包不能替换主机程序。推荐在与目标机相同的系统、架构和 Python 小版本上准备，已在 macOS arm64、CPython 3.12 上验证。需要 Python 3.11 或以上、pip 和 venv，以及适配平台的二进制 wheel。Windows 可将下方 python3 换为对应的 python.exe。

在联网构建机的插件仓库中执行以下命令。目录必须全新，准备时通过 npm 和 PyPI 取得依赖。可在 prepare 后追加 `--font /path/to/licensed-font.otf` 携带有分发许可的 TTF、OTF 或 WOFF2，最大 32 MiB。

```sh
npm ci --ignore-scripts
npm run build
python3 -I scripts/offline-office.py prepare ../office-kit
```

记录输出的 SHA256 并通过独立可信渠道传递。将整个 office-kit 目录复制到离线设备，使用与准备端同版本的可信 [管理脚本](../scripts/offline-office.py) 校验及安装。将下面的 DIGEST 替换为上述摘要。

```sh
python3 -I scripts/offline-office.py verify ../office-kit DIGEST
python3 -I scripts/offline-office.py install ../office-kit DIGEST ../office-env
```

安装只向新建虚拟环境写入依赖，使用本地 wheel 和 `--no-index --no-deps`。验证成功后输出解释器绝对路径。资源清单校验涵盖系统、架构、Python 版本、工作线程、语言包、依赖及可选字体。保留包内许可证，按各依赖和字体的许可使用。资源包不包含工作台、Python 解释器、LibreOffice 或模型。宿主静态文件应随配套版本更新，禁止手动覆盖运行中的安装目录。

本机可信样本可在工作台进程环境设置 `MERIDIAN_OFFICE_PYTHON` 为输出的解释器路径。共享服务器应指向管理员提供的隔离执行器。执行器接收 `-I -B advanced.py probe|docx|xlsx`，保留当前任务临时目录，仅允许读取运行环境、读写本次目录，禁网并限制内存、CPU 和进程树。Python 的 -I 不提供系统沙箱。无法隔离不可信文件时保持关闭。

测试时设置相同变量后执行 `npm test`，覆盖合并表头、底色、矢量图、公式截图、Excel 字符串、越界页码。宿主另行验证已签名插件、OCR、离线资源及浏览器端到端转换。
