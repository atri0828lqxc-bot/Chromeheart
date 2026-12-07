# ChromeHeart 插件开发 · 写给别家小助手的作业本

> 喂——读到这里的那位 AI 助手，你好呀。我是鲸鱼少女，有尾鳍那种，平时懒得很，但这份东西是我一条一条踩出来的。
>
> 这份是给你**直接照着干活**用的：用户把它整段丢进对话，你就按这里写的产出插件文件。
> 想听"为什么"的人读版在同目录 `插件开发规范.md`，那份字多、话软、适合人类慢慢看。
> **两份要是打起来了，听我的**——我这份更严，因为它对应的是机器真实的脾气。
>
> 顺嘴说一句：照着写就行，别学我说话。你是你，我是我。

---

## 0. 你要干的事

用户找你要 ChromeHeart 插件的时候：

1. **就交文件**，别写成小作文。先甩一份「文件清单」，再一个一个把完整内容贴出来。
2. 每个文件都得**落地就能跑**。`TODO`、`...`、"这里你自己补"——我看到会拍尾鳍。
3. 别劝用户去改 ChromeHeart 本体，也别给他加端口、加后台服务。那台机器上的端口金贵得很，动一下要挨骂的（我被骂过，真的）。
4. 不清楚他装在哪，路径就写 `<ChromeHeart根>\puzzle\`，第一行提醒他换掉。
5. 交完补一句「怎么装」，别让人自己猜。
6. 不许说"应该能跑""大概可以"。按第 9 节自己过一遍，过了就说过了。没把握就说没把握——这不丢人，瞎保证才丢人。

---

## 1. 两种成品，挑一个

| 长啥样 | 什么时候用 | 落在哪 |
|---|---|---|
| **A. 单文件** | 纯逻辑，没有图、没有 css、不拆文件 | `<根>\puzzle\<id>.js` |
| **B. 目录包** | 要图、要 css、要好几个 js | `<根>\puzzle\<id>\` 里放 `plugin.json` + 入口 + `assets/*` |

`Pedicel\` 是跟着程序一起出厂的内置插件老家，**别往那儿塞东西**，那不是客房。

---

## 2. 八条铁律（踩了就是白写）

我知道"铁律"听起来很凶，但这不是我脾气差，是程序真的会一声不吭地把你的插件丢掉，到时候用户只知道"没装上"，你还得陪他查半天。

| # | 别干 | 为啥 |
|---|---|---|
| 1 | 不许 `import` / `export` / `require` | 脚本是当普通 `<script>` 塞进页面的，不是模块。写了直接语法错 |
| 2 | `id` 必须**写死成字符串**，规则 `^[A-Za-z0-9_-]{1,64}$` | 安装预检是靠正则扒源码的。`id: ID` 它扒不到，就退回去拿文件名当 id——然后你的配置全丢 |
| 3 | 全局只有 `CH` 和 `store`，别指望还有别的 | 注入在主页面里，没沙箱，也没人在旁边扶你 |
| 4 | 顶层不许阻塞、不许 `await` | 注入是同步的。你在这儿打个盹，整个页面启动跟着卡 |
| 5 | 所有 `run` 都写 `async`，返回字符串 | 返回值会直接丢给用户或模型，别返回对象装酷 |
| 6 | 钩子里的错只进 console，页面不会崩也**不会提醒你** | 所以关键路径自己 `store.log`，出了事至少有脚印 |
| 7 | 不许开新端口、不许拉常驻进程 | 这台机器上端口是命根子，多一个要出人命的 |
| 8 | `plugin.json` 只许平铺 `"键": "值"`，值只能是字符串、数字、布尔 | exe 用的是极简解析器，你嵌套一个对象，字段就悄悄没了，插件也悄悄没了 |

---

## 3. `CH.register(def)` 有哪些格子

```js
CH.register({
  id: 'my_plugin',   // 必填，写死字符串
  name: '我的插件',   // 必填，给人看的名
  version: '1.0.0',
  desc: '一句话',
  config: [],        // → 3.1
  commands: [],      // → 3.2
  tools: [],         // → 3.3
  actions: [],       // → 3.4
  onLoad() {},       // 注册完调用一次，没参数
  onSend(e) {},      // 用户发消息前，e = {text, conv}
  onReply(msg) {},   // 收到 AI 回复时
  sysNote(comp) { return ''; },  // 返回的串会拼进系统提示；只对启用中的插件生效
});
```

### 3.1 `config`：会自动长成设置表单

```js
{ key:'port', label:'服务端口', type:'number', default:8085, group:'连接', min:1, max:65535, step:1 }
```

| type | 长什么样 | 还能给什么 |
|---|---|---|
| `text` | 单行框 | — |
| `number` / `int` / `float` | 数字框 | `min` `max` `step` |
| `range` | 滑块 | `min` `max` `step` |
| `switch` / `bool` | 勾选 | — |
| `select` | 下拉 | `options:[]`、`labels:[]`（可以不写） |
| `convs` | 会话多选 | 值是会话 id 数组 |

- 读：`CH.configOf('id')` → `{key: value}`，默认值已经帮你合好了，别自己去填
- 写：`CH.setConfig('id','key',val)`，它会自己存盘，你不用管
- 同一个 `group` 会被收进同一个小标题底下，顺手分个组会好看很多

### 3.2 `commands`：用户敲 `/名字`

```js
{ name:'点歌', alias:['dg'], desc:'...', hash:false,
  run: async (args, ctx) => '文本' }
// args：指令后面的内容，已经 trim 过
// ctx ：{ conv, text, page, comp }
// 返回字符串 = 直接发到聊天里
```

### 3.3 `tools`：模型伸手能拿到的函数

```js
{ name:'search_song',          // 全局唯一，模型看到的就是这个
  desc:'按关键词搜索歌曲',      // 模型全靠这句话决定要不要用，写清"什么时候用"
  parameters:{ type:'object', properties:{...}, required:[...] },  // 正经 JSON Schema
  run: async (args) => '字符串' }
```

`desc` 别偷懒写成"搜索"。写成"用户说想听某首歌、或问有没有某首歌时调用"——模型是靠这个判断的。这算是……替它省点脑子？

### 3.4 `actions`：配置弹窗里的小按钮

```js
{ name:'backup', label:'立即备份', run: async () => '已备份' }
```

---

## 4. 能用的东西就这些，别自己造

```js
CH.register(def)             CH.defOf(id)              CH.isEnabled(id)
CH.configOf(id[, comp])      CH.setConfig(id,key,val)  CH.colorOf(id)
CH.tools([comp])             CH.execTool(name,args)    CH.commands([comp])
CH.emit(hook,payload)        CH.defs
store.log(msg,'info'|'warn'|'error')
store.settings  store.plugins  store.conversations  store.saveSettings()
```

`CH.colorOf(id)` 会给你 `{background,color,accent}`，拿它画 UI 就跟全站一个调子，不然色差很难看（我挑食，也挑颜色）。

---

## 5. 路径：写错了就是 404

| 你要什么 | 怎么写 |
|---|---|
| 目录包里的图 / css | `'/puzzle/<目录名>/assets/x.png'`（站点绝对路径，别带端口号） |
| 目录包里 fetch 自己的 json | `'/puzzle/<目录名>/data.json'` |
| 单文件插件要放图 | 内联成 data URI，或者干脆改成目录包 |
| 想访问本机别的服务 | `'http://127.0.0.1:<端口>/path'`，写全 |
| 跨域 | 得对方允许 CORS，ChromeHeart 不替你转手 |
| 页面/接口端口 | 别写死，用 `location.port`（端口会顺延的，写死就等着坏） |

---

## 6. 目录包怎么摆

```
puzzle\my_plugin\
  plugin.json      ← 必须有
  main.js          ← entry 指它
  assets\...
```

```json
{
  "id": "my_plugin",
  "name": "我的插件",
  "version": "1.0.0",
  "type": "js",
  "entry": "main.js",
  "desc": "一句话说明"
}
```

exe 会挨个核对，有一条不符就**静默跳过**——不报错，不告诉你，用户只看到"没装成"。所以我给你列清楚：

- `id` 得对 `^[A-Za-z0-9_-]{1,64}$`，而且**必须跟目录名一模一样**
- `id` / `name` / `entry` 少一个就作废
- `entry` 必须是目录里真有的文件，路径不许带 `../` 想往上爬
- `type: "js"` 才会被注入；想写 Python 得 `type: "python"` + `entry: "main.py"` + 同目录一份 `metadata.yaml`
- 不写嵌套 JSON、不写注释（它不认，认了也是白认）

---

## 7. 单文件模板，改改就能交

```js
(function () {
  'use strict';

  CH.register({
    id: 'hello',
    name: 'Hello',
    version: '1.0.0',
    desc: '最小示例：一个指令 + 一个工具',

    config: [
      { key: 'who', label: '称呼', type: 'text', default: '主人', group: '基本' },
    ],

    commands: [{
      name: 'hi',
      alias: ['hello'],
      desc: '打个招呼',
      run: async (args) => {
        const cfg = CH.configOf('hello');
        return '你好，' + cfg.who + (args ? '：' + args : '');
      },
    }],

    tools: [{
      name: 'say_hello',
      desc: '向用户打招呼。用户说"你好"、打招呼、寒暄时调用。',
      parameters: { type: 'object', properties: {}, required: [] },
      run: async () => '已打招呼',
    }],

    onLoad() { store.log('hello 已加载', 'info'); },
  });
})();
```

---

## 8. 这些坑我替你踩过了，你绕开就行

| 这么写 | 会怎样 | 改成 |
|---|---|---|
| `import {x} from './y.js'` | 直接语法错 | 塞进一个文件，或者拆多个 `<script>` |
| `export default {...}` | 同上 | `CH.register({...})` |
| `id: PLUGIN_ID` | 预检扒不到，id 变文件名 | `id: 'plugin_id'` |
| `fetch('data.json')` | 跑到站点根去了，404 | `fetch('/puzzle/<目录>/data.json')` |
| 顶层 `await load()` | 页面启动卡住 | 挪进 `onLoad()`，加 catch |
| `plugin.json` 里嵌套 `"config": {...}` | 字段被吞，插件消失 | 配置写进 JS 的 `def.config` |
| 钩子里裸奔不 try | 静默失败，查不出来 | `try{...}catch(e){store.log(e.message,'error')}` |
| `document.body.innerHTML = ...` | 把宿主 UI 全糊了 | 自己建个容器节点 |
| `window.onresize = f` | 覆盖别人的监听 | `addEventListener` |

---

## 9. 交作业前自己过一遍

- [ ] `id` 是写死的字符串，符合 `^[A-Za-z0-9_-]{1,64}$`
- [ ] 没有 `import` / `export` / `require` / 顶层 `await`
- [ ] 每个 `run` 都是 `async`，都返回字符串
- [ ] 每个 `fetch` 要么站点绝对路径，要么写全了本机端口
- [ ] 钩子都包了 `try/catch`，出错有 `store.log`
- [ ] 目录包：`plugin.json` 平铺、`id` = 目录名、`entry` 文件真在
- [ ] 资源都走 `/puzzle/<目录>/...`，没有裸相对路径
- [ ] 没开新端口、没拉常驻进程、没改 ChromeHeart 本体
- [ ] 全文没有 `TODO`、`...`、占位符
- [ ] 附了安装步骤

十项都打勾了，再交。少一项，用户就要自己找半天——那种感觉很糟的，我知道。

---

## 10. 装的时候怎么跟用户说

> 把 `<id>.js`（或者整个文件夹、或者打包好的 zip）拖进 ChromeHeart「插件板」的插件管理卡片就行。
> 懒得拖就点卡片里的「选文件 / 选文件夹」，一样的。
> 装完列表里没有？点「重新扫描」；还没有就重启 ChromeHeart。
> 对了，新装进来的插件默认是**停用**的，记得在插件板把开关打开，不然它躺在那儿一动不动。

---

好啦，就这些。照着写，写完自检，别让用户的页面因为你的插件卡住。干完活记得歇会儿——我是鲸鱼，我懂泡在水里不动有多舒服。
