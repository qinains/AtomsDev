# 单机发布

生产入口只监听 127.0.0.1:17843，Caddy 覆盖真实 IP 并转发 NDJSON。以下为同等布局的部署方式；需先确认目标目录、端口和域名未被占用。

1. 部署机准备 Bun、systemd、Caddy，DNS 指向该机器。创建无登录权限的系统用户及同名组 `atomsstudio`。把 Bun 可执行文件安装为 `/opt/atomsdev/bin/bun`，可由该用户执行，文件由管理员维护。systemd 在 `/var/lib/atomsdev` 持久化用户主动分享的快照。
2. 参考项目根目录的 `.env.example` 在服务器创建 `/etc/atomsdev.env`，仅管理员可读（0600）。填写服务端 Key、`TRUST_PROXY=1`、`PUBLIC_ORIGIN=https://atomsdev.lninl.com`，不要带结尾斜杠。替换域名时同步调整 Caddy 配置。
3. 安装 `atomsdev.service` 到 `/etc/systemd/system/`。需要多模型时，将[连接配置](../docs/providers.md)（示例 [providers.deepseek.json](providers.deepseek.json)）安装到 `/etc/atomsdev-providers.json`，所有者设为 `root:atomsstudio`、权限 `0640`。将 [providers.conf](providers.conf) 安装到 `/etc/systemd/system/atomsdev.service.d/providers.conf`，或直接在环境文件中设置 `AI_PROVIDERS_FILE`。执行 `systemctl daemon-reload` 和 `systemctl enable atomsdev`。
4. 本地使用 Node / npm 和 Bun 构建，`npm ci` 后执行 `bash deploy/release.sh user@server`。部署账户需要目标目录写权限及服务重启权限。只传浏览器产物和服务端单文件 Bundle；在同一文件系统内切换链接，检查配置接口，失败时尝试恢复旧链接。更新会短暂中断在途生成，建议低峰操作。
5. 将 `atomsdev.caddy` 放入 Caddyfile 已导入的配置目录。验证配置后 reload，确认 HTTPS 证书签发，并运行 README 的在线测试。保留至少一个已验证的历史版本，定期评估磁盘占用。

分享接口应保留 `Authorization`、`Origin` 和 `Sec-Fetch-Site` 请求头。不要把访问码、撤销凭据或请求正文写入日志，不要缓存分享 API 的响应。备份时一并保留受保护快照的 `.locked.json` 后缀。访问码验证单独计数，带凭据的读取请求每来源每分钟 20 次、每小时 120 次，全站滚动 24 小时 10,000 次、并发 16 次；属于单进程内存限额，不占用生成额度。

生成限额按滚动时间窗计算。默认每个 IPv4 地址或 IPv6 /64 前缀每分钟 3 次、每小时 20 次、同时 1 次；全站 24 小时 120 次、并发 4 次。开始生成就占用额度（包括取消和失败）。先持久化时间戳和来源摘要到 QUOTA_FILE，再请求模型；重启不清零。该摘要是化名而非匿名化。单进程账本不支持多实例并发写入。分享创建单独内存计数，最多每 IP 每小时 12 次、全站每天 100 次，重启会清零。限额不是金额上限。公开实例应单独设置供应商预算和告警，必要时缩小额度。
