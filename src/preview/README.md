# 应用预览与导出

`Preview` 和 `projectArchive` 共用 `renderDocument`。默认插件读取 `index.html`、可选的 `styles.css` 和 `app.js`，按 HTML 结构合并为单页。ZIP 中的根目录 `index.html` 可独立打开，`source/` 保留生成的原始文件。导出不含预览数据或宿主通信代码。

## 扩展

在 `render.ts` 的 `renderers` 中按优先级注册实现 `Renderer` 的**可信构建时代码**。首个 `supports(files)` 返回真的插件负责把项目翻译为 `{ html, css?, js? }`，不应执行应用代码。新增文件类型时也要更新 Agent 的文件白名单、校验器和 ZIP 源码清单。测试可直接向 `renderDocument` 传入独立的插件列表。

## 边界

- 交互预览运行在不具备同源权限的 `sandbox="allow-scripts allow-forms"` iframe 内。Chromium 需要 `allow-forms` 才会触发本地表单的 submit 事件。桥接代码取消默认提交，文档 CSP 的 `form-action 'none'` 禁止向任何地址提交，包括程序直接调用 `form.submit()`。缩略图禁用脚本和交互。预览依赖浏览器隔离与 CSP；父页面也应限制 `frame-src`，不要改为允许外域导航。禁止加载外部依赖、联网请求、子框架和 Worker。可内嵌样式、脚本和 data 图片。
- 预览用项目维度的 `localStorage` 兼容层，序列化上限 128 Ki 字符，所有版本共享，删除项目时一并清理。只接受当前窗口、当前会话、预期格式的保存与错误消息；不支持 IndexedDB、跨标签同步或持久化保证。浏览器清理站点数据后无法恢复。
- iframe 不提供 CPU、内存或消息频率的硬隔离；此实现不适用于任意不可信工作负载托管。导出文件离开预览后不再受 iframe 沙箱约束，应审核代码后运行。运行时错误仅用于界面反馈，不表示已完成自动化功能测试。

测试：`npx tsx --test src/preview/preview.test.ts`

浏览器回归：启动站点后执行 `node --test scripts/preview.test.mjs`。默认使用 `http://127.0.0.1:17843`，可设置 `BASE_URL` 和 `CHROMIUM_PATH`。测试拦截模型接口，不需要密钥。
