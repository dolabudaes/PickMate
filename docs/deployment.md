# PickMate 单机部署

生产环境使用 Caddy 提供 HTTPS 和 Expo 网页，将同源的 `/api/*` 转发给 FastAPI。独立的 worker 从应用数据库取得待执行任务。API、数据库和运维命令只通过服务器内部访问。

## 首次启动

服务器需要 Docker Engine、Docker Compose v2，以及指向该服务器的域名。为 Caddy 开放 TCP 80 和 443。默认 Compose 也绑定 UDP 443，用于 HTTP/3。首次构建需要访问容器镜像和软件包仓库。

在本地按 README 安装 Python 依赖，用获授权的 Home Audio & Theater 目录生成只读快照，再复制到服务器。

```bash
PYTHONPATH=apps/api python -m app.manage catalog-snapshot \
  apps/api/data/home-audio-1000.db deploy/data/catalog.sqlite3
```

在服务器的项目根目录执行以下命令。将 `PICKMATE_HOST` 改为自己的小写域名，值中省略 `https://`。可以将 `PICKMATE_REGISTRATION_OPEN` 设为 `false` 关闭新注册，已有账号仍可登录。

```bash
(umask 077 && cp -n .env.production.example .env.production)
docker compose --env-file .env.production -f compose.production.yml config --quiet
docker compose --env-file .env.production -f compose.production.yml up -d --build --wait
```

`pickmate` Compose 项目占用服务器的 80 和 443 端口。如果服务器已有入口代理，请先安排域名与反代路由，再切换入口。正常启动后访问 `https://你的域名`，注册一个测试账号，浏览商品、发起对话和收藏商品，然后退出并重新登录确认数据仍在。用 `https://你的域名/api/health` 验证 API 与数据库连通。

默认使用本地规则进行购物推荐。接入 OpenAI 兼容模型时，在服务器的 `.env.production` 填写 `PICKI_MODEL_BASE_URL`、`PICKI_MODEL_API_KEY` 和 `PICKI_MODEL_NAME`，将 `LLM_MODE` 设为 `real`，将 `PICKI_AGENT_MODE` 设为 `assist`，再重新执行启动命令。基础 URL 应含供应商要求的版本前缀，例如 `/v1`。`PICKI_MODEL_TIMEOUT_SECONDS` 默认为 20 秒，可按服务实测调整。本地模型冷启动时尤其需要验证该配置。Assist 使用模型理解和提出复杂任务，由现有校验层决定允许的工具并处理写操作。模型密钥只提供给 API。启用模型后，相关对话内容可能发送给配置的模型服务。商品价格和评价来自目录快照，结算和最新价格以商家为准。

## 商家数据与后台任务

在服务器侧设置 `PICKMATE_OFFERS_API_URL` 为已授权的 HTTPS 报价服务，并按需设置 `PICKMATE_OFFERS_API_TOKEN`。worker 使用 GET 向该地址传递 `product_id` 或 `product_url`，以及 `currency` 和已填写的商家、版本、新旧状态。适配服务返回 `offers` 数组，每条包含可对应到请求商品的标识或链接、`merchant`、`price_minor`（货币最小单位）、`currency`、带时区的 `observed_at` 和 `source_url`。可附加 `shipping_minor`、`in_stock`、`variant`、`condition`、`offer_terms`。

价格到达提醒使用与所选版本、新旧状态和货币匹配的无附加优惠条件的合计价格。运费未知的报价会显示其数据缺口。静态目录继续用于推荐和商品研究，历史价格区只加载已观测到的商家报价。未连接报价服务时，价格和库存类任务会记录阻塞状态。替代品和商品研究使用当前目录快照。

实时比价还可以配置 `PICKMATE_OFFERS_ADDITIONAL_SOURCES`，例如 `'{"partner":{"url":"https://offers.example.net/api"}}'`。最多三个额外来源，每个来源可选填 `token` 并采用相同的查询和响应格式。页面展示成功和失败的来源。实时覆盖取决于已授权的数据源和它们支持的市场，建议只配置可由服务端访问的正式 HTTPS 地址。请为报价构建可公开打开的商品链接，传入或返回的地址应移除会员会话、凭据和追踪参数。

拥有获授权用于应用报价观测与提醒的 Keepa API 订阅后，可设置 `PICKMATE_KEEPA_API_KEY`。此凭据只注入 Worker。该适配器按确切 ASIN 读取 Amazon US 的 USD 报价，使用源的观察时间、明确金额、运费及商品新旧状态。默认只比较新商品。仅对当前可配送、非预售且无附加条件的报价触发目标价。缺失运费显示为未知，Prime 专享或最小订购量要求单独标示。库存提醒使用近期来源库存观测，缺失时保留未知。Keepa 可作为主要数据源，或作为比价时的额外来源。其他商家和市场继续使用获授权的 HTTPS 报价服务。[Keepa 产品请求](https://keepa.com/api-docs/product.html) · [Keepa 报价字段](https://keepa.com/api-docs/offer-object.html)

常规 Amazon Associates 条款对价格追踪和价格提醒要求额外同意。本项目的 Worker 使用获授权报价服务或 Keepa 凭据，不调用 Amazon Creators API。[Amazon Associates 政策](https://affiliate-program.amazon.com/help/operating/policies)

默认价格和库存检查间隔为六小时。持续替代品监控会在目录刷新后重新比较候选。把 `PICKMATE_ALTERNATIVES_LIVE_LIMIT` 设为 `1` 至 `3`，还可以让每轮任务用主报价源验证最多对应数量的候选，并对同一候选的新报价和历史报价做比较。购物动态每周汇总，补货按用户确认的周期提醒，买后降价按用户记录的实付总价和商家补差价期限监控。结果和通知可在 AI → My Tasks → Updates 中查看。Worker 独立执行任务，即使网页或原生 App 已关闭。测试时可以手动执行一次当前到期任务。

```bash
pm() { docker compose --env-file .env.production -f compose.production.yml "$@"; }
pm exec -T worker python -m app.task_worker --once
pm logs --tail=100 worker
```

## 原生任务推送

将移动端关联到项目自己的 Expo EAS 项目，在 `apps/expo/app.json` 中配置 `expo.extra.eas.projectId`。iOS 使用与当前 bundle identifier 匹配的 APNs 凭据和签名。Android 配置与当前 application ID 匹配的 Firebase 应用，在 `expo.android.googleServicesFile` 指定 Firebase 配置文件，并在 EAS 中配置 FCM v1 服务账号。签名及服务账号密钥由项目维护者在各平台配置。完成配置后重新构建原生 App，并使用本项目的账号模式和 HTTPS API 地址。

在 `.env.production` 设置 `PICKMATE_PUSH_ENABLED=true`，同时重启 API 和 Worker。如果 EAS 开启了推送访问令牌保护，将 `PICKMATE_EXPO_ACCESS_TOKEN` 配给 Worker。用户第一次成功创建支持通知的任务时可以选择授权。拒绝授权后仍可在 Updates 查看站内通知。

真机验收时，用测试账号建立即将到期的提醒，关闭 App 并让 Worker 执行，验证每台登记并授权的设备收到通知、点按后进入具体任务，以及退出账号后原设备不再收到该会话的推送。Expo 推送回执用于确认 APNs 或 FCM 接受了请求，设备显示及点按结果需在真机上核实。[Expo 推送配置](https://docs.expo.dev/push-notifications/push-notifications-setup/) · [Expo 推送回执](https://docs.expo.dev/push-notifications/sending-notifications/)

## 订单导入与商家协助

在 My Stuff 中选择一封 `.eml` 或粘贴订单正文，核对识别结果后保存一条商品档案。原始邮件用于当次解析，数据库保留去重标识、用户确认的字段和来源记录。系统不读取邮箱，也不加载邮件里的图片、附件或链接。内容缺失、订单包含多件商品或金额不明确时，请在确认页面修改或手工补齐。补货建议默认关闭，用户可在 Profile 单独同意使用 My Stuff 中的重复购买记录。

退货退款、保修、补差价和询价可先生成草稿，再由用户打开商家页面并记录进展。启用已获授权的服务时，API 可在用户预览并逐案批准后，将询问发送至服务端配置的固定地址。服务回执证明收到请求，实际处理结果以商家回复为准。

- `PICKMATE_MERCHANT_CASE_OPERATOR_URL` 填写请求服务的 HTTPS 地址。`PICKMATE_MERCHANT_CASE_OPERATOR_TOKEN` 配置服务端 Bearer 凭据。`PICKMATE_MERCHANT_CASE_OPERATOR_MERCHANTS` 填写逗号分隔的允许商家名称。
- 请求使用 `POST`，以 `Idempotency-Key` 和 JSON 中的 `request_id` 标识同一操作。请求包含 `operation: "request_information"`、`case_id`、`kind`、`merchant`、`product_name`，按需要附带 `product_identifier`、`order_reference`、`details`、`budget_minor` 和 `currency`。接受时返回原 `request_id`、`status: "accepted"` 和 `reference`。拒绝时返回 `status: "rejected"`。服务应靠 `request_id` 去重并支持人工查询。
- 超时或回执格式无效时，网页显示待确认，PickMate 不会自动重发。操作范围只包括发起咨询和询价，由用户完成付款、下单和商家确认。请只在正式授权并确认数据传输范围后启用中转服务。

## 数据位置与账号管理

- `pickmate_state` 存放账号、会话、偏好、收藏、商品档案、导入确认记录、商家事务、任务、报价观测和通知。应用启动时自动迁移数据库。
- `pickmate_backups` 存放应用库备份。备份服务首次启动后立即保存一次，以后每天一次，保留最近 14 份 `automatic-*.sqlite3`。手动备份和恢复前快照由管理员单独管理。
- `deploy/data/catalog.sqlite3` 是只读商品快照。替换目录文件后，用 `up -d --force-recreate api worker` 重新挂载。
- `pickmate_tls` 存放证书和 Caddy ACME 状态，供后续续签。
- 用户通过用户名和密码注册。注册、改密和恢复后，网页只展示一次新的恢复密钥。旧恢复密钥随后失效。改密和恢复会让已登录的其他浏览器退出。部署单独创建账号和工作区，开发演示账号及旧匿名工作区不归入生产账号。

从服务器终端管理账号。先在当前 shell 定义 Compose 命令。

```bash
pm() { docker compose --env-file .env.production -f compose.production.yml "$@"; }

pm exec api python -m app.manage accounts
pm exec api python -m app.manage disable USERNAME
pm exec api python -m app.manage enable USERNAME
pm exec api python -m app.manage issue-recovery USERNAME
```

停用立即撤销该账号的登录会话。人工签发的恢复密钥可以让持有者更改账号密码，请通过可信渠道只交给账号本人。

## 数据库维护

手动检查、备份与下载备份。以 `backup` 输出的路径替换示例文件名。建议定期将备份复制到服务器外的受控存储。

```bash
pm exec api python -m app.manage check
pm exec api python -m app.manage backup
pm exec api ls -lt /backups
pm cp api:/backups/pickmate-YYYYMMDDTHHMMSS.sqlite3 ./pickmate-backup.sqlite3
pm logs --tail=100 backup
```

恢复需要短暂停机。用临时维护容器把待恢复文件放入备份卷。恢复工具会在替换应用库前校验备份结构及完整性、撤销登录会话，并另存恢复前快照。如果应用库已损坏，会将原文件和日志副本保存在 `damaged-*` 目录。恢复会将账号密码、恢复密钥和停用状态回滚到备份时点。因账号安全事件恢复时，需要重新处理受影响账号的密码、密钥和停用状态。

```bash
pm stop web worker backup api
pm run --rm --no-deps -T api sh -c 'umask 077; cat > /backups/uploaded-restore.sqlite3' < ./pickmate-backup.sqlite3
pm run --rm --no-deps api python -m app.manage restore /backups/uploaded-restore.sqlite3 --replace
pm up -d --wait
pm exec api python -m app.manage check
```

更新代码和依赖时，先运行手动备份，再执行首次启动中的 `up -d --build --wait`。正常停止使用 `pm stop`。Compose 的 `down -v` 会删除数据库、备份和 TLS 卷。
