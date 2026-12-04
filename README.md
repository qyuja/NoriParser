# NoriParser

随阅独立的书源解析包，包含 Nori 源、Legado 和原有随阅 JS 的运行时，以及 Legado JSON 导入适配。App 通过自己的 QuickJS 沙箱与原生宿主执行它们。

当前解析包、Nori 宿主 SDK 与书源发布版本统一为 `v26.0.1`，按“年.大版本.小版本”递增；解析包要求的 `hostAPIVersion` 为字符串 `"26.0.1"`。源文件的 `schemaVersion` 是文件结构号，独立于展示版本。

## 使用

SwiftPM：

```swift
.package(url: "https://github.com/qyuja/NoriParser.git", exact: "26.0.1")
```

依赖 product `NoriParser` 后，可读取随包资源：

```swift
import NoriParser

let parser = ParserPackage.bundled
let bootstrap = try parser.bootstrap(for: "nori")
```

运行时标识为 `nori`、`legado`、`javascript`。Nori 只加载自己的 SDK，Legado 和原有随阅 JS 保留各自入口。Nori 源继续使用 `schemaVersion: 2`，能力依赖统一使用 `core`、`script`、`http` 等无版本后缀名称；已有安装中的旧依赖名称读取时映射到同一套当前接口，不改写源原文或身份。

App 原生宿主必须支持 `hostAPIVersion: "26.0.1"`，并提供当前能力清单。旧版宿主接口 `1` 的 App 需要先升级 App；下载解析 JS 不会增加或替换原生宿主能力。

此 Swift 包只提供不可变资源快照，不包含 JS 引擎。宿主仍需提供 QuickJS、HTTP、DOM / XPath、底层编解码、执行预算与取消、原生协议校验，以及账号和用户状态存储。

## 目录

```text
Sources/NoriParser/
├── ParserPackage.swift
└── Runtime/
    ├── manifest.json
    ├── legado-import.js
    ├── sdk.js
    ├── legado.js
    └── nori-source.js
Tests/
├── NoriParserTests/
└── BuildTests/
scripts/build.py
.github/workflows/release.yml
```

`NoriParser` 不依赖 ReaderCore、AppStore、UIKit、SwiftUI 或 QuickJS。原生 SDK、Schema 与宿主能力校验不随 JS 包扩大权限。JavaImporter、Java / Android 扩展不在支持范围；已有 `java.ajax` 等 Legado 宿主接口由兼容层桥接。

## 本地检查与打包

在仓库根目录执行：

```sh
swift test
python3 -m unittest discover -s Tests/BuildTests -v
python3 scripts/build.py --output dist
```

输出：

- `nori-parser-26.0.1.zip`：仅含清单及其引用的 JS。
- `release.json`：版本、宿主接口要求、ZIP 文件名、SHA256 和字节数。
- `SHA256SUMS`：ZIP 与 `release.json` 的摘要。

ZIP 不包含 Swift / App 二进制、第三方原生库、书源文件、账号、缓存或本机设置。在相同构建环境中，相同输入得到相同 ZIP 字节。SHA256 用于完整性校验，不是发布者签名。

## 发布

`Validate and release` workflow 会在推送 `main` 或创建 PR 时运行 Swift 测试、打包测试和 JS 语法检查。发布时：

1. 更新 `Sources/NoriParser/Runtime/manifest.json` 的 `version`；解析语义变化时同步调整对应 `cacheScope`。
2. 提交并推送代码。
3. 创建并推送与版本一致的标签，例如：

```sh
git tag v26.0.1
git push origin v26.0.1
```

标签必须为稳定版本 `vX.Y.Z`，并与清单版本一致。workflow 在检查通过后创建公开 Release，上传 ZIP、`release.json` 和 `SHA256SUMS`；已有 Release 不覆盖。也可以在 Actions 中手动运行 workflow，指定已存在的标签；检查和打包始终使用该标签的代码。

发布流程只使用仓库提供的 `GITHUB_TOKEN`，不需要额外配置个人 Token。检查 job 只读，发布 job 才获得 `contents: write`。

最新版本信息入口：

```text
https://github.com/qyuja/NoriParser/releases/latest/download/release.json
```

版本文件地址示例：

```text
https://github.com/qyuja/NoriParser/releases/download/v0.2.0/nori-parser-0.2.0.zip
```

## 导入接口与数据边界

`legado-import.js` 暴露 `NoriParserImport.normalize(input)` 与 `loginMetadata(input)`。导入阶段仅调用宿主的 `digest` 和 `url` 基础操作，不执行源的 `jsLib`、不发网络请求。宿主应按返回的 `sourceIndex` 放回原始 JSON 对象，沿用自己的精确序列化，以保留大整数、源程序及账号身份。

解析包版本不应进入书源程序、指纹或用户身份。原生 Schema、结果校验和原生能力仍由 App 决定。现有 App 当前使用内置解析资源；此仓库的 Release 不会自动启用 App 远程更新，下载、签名验证、安装切换和失败回退由后续更新管理器负责。
