# React Web 应用

这是一个可独立开发和部署的 React 18 + Vite + TypeScript 项目。导出的应用入口是 `src/App.tsx`，不需要连接 AtomsDev 或配置模型密钥。

## 本地开发

使用 Node.js 22 和 npm。在项目根目录执行：

```sh
npm install
npm run dev
```

访问终端打印的本地地址。修改 `src/App.tsx` 可实时预览。应用使用的浏览器本地数据不会随源码一起导出。

## 检查和发布

```sh
npm run lint
npm run typecheck
npm run build
npm run preview
```

类型检查与构建分开执行。构建后，将 `dist/` 的内容上传至静态网站托管服务；预览命令只用于本地检查生产构建。

## 组件和样式

- `@/` 指向 `src/`。例如 `import { Button } from '@/components/ui/button'`。
- `src/components/ui/` 包含可直接修改的 shadcn 风格组件：Button、Badge、Card、Input、Tabs。Tabs 的焦点和键盘导航由 Radix 处理。
- `src/index.css` 定义浅色和深色主题变量。给 `<html>` 添加 `dark` 类可切换到深色。使用 `bg-primary`、`text-muted-foreground` 等语义类跟随主题。
- Tailwind CSS 3.4 扫描 `src/` 内的完整类名。根据状态切换样式时应在代码中写出每个完整类名，不要动态拼接前缀。
