# ChromeHeart

一个完全本地化的 AI 桌面工作台。纯静态前端 + .NET HttpListener 宿主（单进程、单端口），数据不出本机：API Key 与会话保存在浏览器 IndexedDB，无任何云端依赖。

## 特性

- **三协议通道**：OpenAI 兼容 / Gemini 原生 / Anthropic 原生，多 Key 轮换
- **插件体系**：单文件 `puzzle\<id>.js` 与目录 `puzzle\<id>\plugin.json + entry` 两种形态；内置 AstrBot Python 插件宿主（`app/pyhost`）
- **Aegeansea 插件集**：clockwork（定时任务）、memobook（记忆册入口）、mindcore（收藏 + 画墙）、memoribook（Python 记忆本体）
- **心核画墙**：AI 与用户共有的收藏 / 图片墙
- **本地文件工具**：受 `local-roots.txt` 白名单约束的本地读写
- **手机端**：`app/m.html` 精简页（局域网内直连）

## 目录结构

```
launcher/   C# 宿主源码（AstrWebApp.cs：HttpListener、端口顺延、插件安装接口）
app/        前端整包（Vue 3 无构建，index.html + js/css/fonts）
Aegeansea/  插件集（由 index.js 统一注册）
puzzle/     用户插件目录（默认停用）
docs/       呆瓜教程（使用指南）+ 插件开发规范（人读版 / AI 版）
ioc/        图标源文件
```

## 构建与运行

```bat
:: 编译宿主（需要 .NET Framework 4.x 与 WebView2 SDK 引用）
cd launcher && build.bat

:: 运行
ChromeHeart.exe        # 监听 127.0.0.1:8766，被占用时自动顺延 8767-8773
```

或直接用任意静态服务器托管 `app/`（无宿主时为纯浏览器形态，无文件工具能力）。

## 安全模型

- 宿主只绑定 `127.0.0.1`，外网不可达
- 本地文件工具受 `local-roots.txt` 白名单限制，越界路径一律拒绝
- 单实例互斥体（Named Mutex），重复启动自动复用已有进程

## 插件开发

先看 [`docs/呆瓜教程.md`](docs/呆瓜教程.md)（15 节使用指南，怎么用 + 怎么运作）。想写插件看 [`docs/插件开发规范.md`](docs/插件开发规范.md)（人读版，讲机制与坑）；想让 AI 直接照着写，用 [`docs/插件开发规范-AI.md`](docs/插件开发规范-AI.md)。

## License

仅供学习交流。
