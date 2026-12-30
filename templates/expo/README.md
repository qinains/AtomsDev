# AtomsDev Expo App

单屏 Expo Router 工程，入口为 `app/index.tsx`，布局为 `app/_layout.tsx`。根目录 `index.html` 是独立的 React Native Web 预览，不是原生二进制，离线打开无需安装依赖。

## 本地验证

先审查生成的 TSX。使用 Node 22.13+（22.x）、24.3+（24.x）或 26+，pnpm 9.15。

```sh
pnpm install
pnpm lint
pnpm exec tsc --noEmit
pnpm run export-web
pnpm start
```

可运行 `pnpm web`、`pnpm android` 或 `pnpm ios`；模拟器及真机需要对应平台的开发环境。修改后用 Expo CLI 查看效果，原来的离线 HTML 不会自动更新。
`pnpm run export-android` / `pnpm run export-ios` 生成 JS 与资源包，不负责签名、打包 APK 或上架。

工作台采用浏览器的 React Native Web 和一组核心组件，不模拟系统权限、原生存储、硬件或原生导航。使用真机检查触控、键盘、安全区与无障碍。
