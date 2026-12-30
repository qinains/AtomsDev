# 单机发布

生产入口只监听 127.0.0.1:17843，Caddy 覆盖真实 IP 并转发 NDJSON。以下为同等布局的部署方式；需先确认目标目录、端口和域名未被占用。

1. 部署机准备 Bun、systemd、Caddy，DNS 指向该机器。创建无登录权限的系统用户及同名组 `atomsstudio`。把 Bun 可执行文件安装为 `/opt/atomsdev/bin/bun`，可由该用户执行，文件由管理员维护。systemd 在 `/var/lib/atomsdev` 持久化用户主动分享的快照。
2. 参考项目根目录的 `.env.example` 在服务器创建 `/etc/atomsdev.env`，仅管理员可读（0600）。填写服务端 Key、`TRUST_PROXY=1`、`PUBLIC_ORIGIN=https://atomsdev.lninl.com`，不要带结尾斜杠。替换域名时同步调整 Caddy 配置。
3. 安装 `atomsdev.service` 到 `/etc/systemd/system/`，执行 `systemctl daemon-reload` 和 `systemctl enable atomsdev`。
4. 本地使用 Node / npm 和 Bun 构建，`npm ci` 后执行 `bash deploy/release.sh user@server`。部署账户需要目标目录写权限及服务重启权限。只传浏览器产物和服务端单文件 Bundle；在同一文件系统内切换链接，检查配置接口，失败时尝试恢复旧链接。更新会短暂中断在途生成，建议低峰操作。
5. 将 `atomsdev.caddy` 放入 Caddyfile 已导入的配置目录。验证配置后 reload，确认 HTTPS 证书签发，并运行 README 的在线测试。保留至少一个已验证的历史版本，定期评估磁盘占用。

限流为单进程内存计数，按 UTC 固定小时和自然日结算，重启清零。默认每 IP 每小时 20 次、全站每日 120 次、并发 4 次，不是金额上限。公开实例应单独设置供应商预算，必要时缩小额度。
