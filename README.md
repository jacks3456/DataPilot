# DataPilot

中文电商数据分析 Agent，独立开发中。通过 LangGraph 编排 DeepSeek 查询规划、自动纠错和 PostgreSQL 只读分析。支持连续追问与月度差额归因。详见[技术路线](docs/datapilot-plan.md)。

**[打开在线演示](https://jacks3456.github.io/DataPilot/)** · [评测报告](evals/report.md) · [逐题结果](evals/results.json) · [部署说明](docs/deployment.md)

## 在线体验

打开年度销售趋势，点击「分析 2025 年 6 月销售下滑原因」，再点「只看华东，按周展示」。可以查看图表、明细和参数化 SQL。示例使用 10 万笔合成订单，归因只解释增减金额如何分布。

| 环境 | 查询路径 | 限制 |
|---|---|---|
| 公开演示 | GitHub Pages → Cloudflare Worker → DeepSeek → Durable Object SQLite | 只读 2025 年日聚合快照。全站每天 50 次模型请求，北京时间零点重置。四个静态示例不计入额度 |
| 本地完整版 | Next.js → FastAPI → LangGraph → DeepSeek → PostgreSQL | 支持一次自动纠错。需自行配置密钥，仅绑定本机 |

公开版用浏览器传递前一轮计划，服务端只允许固定指标、分组和参数化查询。模型调用失败也计入额度。请勿输入私人数据。网页记录刷新后清空。

## 自动化评测与性能

固定测试集为 60 个会话、65 轮。40 个结果核对、10 个澄清或拒答、10 个安全用例通过。本机模型链路 P50 为 893.4 ms，P95 为 1318.4 ms。结果限于这一组模拟题，含重复月份变体。

本地示例缓存只保存四个固定查询的结果，5 分钟过期，每次生成独立会话。每组 40 次串行请求，逐次清缓存的 P50/P95 为 29.41/34.51 ms，允许复用的 P50/P95 为 0.58/29.13 ms。第二组包含首次填充，不能据此推算模型请求加速倍数。

在配置好本地环境后从根目录运行以下命令。持续集成默认只执行免费回归，真实模型评测需显式开启。

~~~sh
TEST_DB=1 .venv/bin/python -m pytest -q backend/tests
.venv/bin/python -m evals.latency
node --test worker/test.mjs
# 付费调用，覆盖 evals/report.md 和 evals/results.json
.venv/bin/python -m evals.benchmark --live
~~~

## 本地 Web 分析工作台

按下文「本地复现」和「中文查询 API」启动数据库和 FastAPI 后，在第二个终端运行以下命令。推荐 Node.js 22.18+ 或 24。

~~~sh
cd frontend
npm ci
npm run dev
~~~

打开 [DataPilot 工作台](http://127.0.0.1:3000)。前端使用 Next.js、TypeScript 与 ECharts，通过同源 /api 路由访问本机 8000 端口。密钥只保存在后端。本地模式的服务仅绑定回环地址。

- 打开首页或选择四个示例时，后端执行固定的只读查询，不消耗模型额度。输入问题或选择追问会调用 DeepSeek。
- 从全年趋势开始，追问「分析 2025 年 6 月销售下滑原因」，再选择「只看华东，按周展示」。使用左上角按钮展开侧栏，切换示例或最近对话。
- 单值显示为指标，单一时间维度生成折线图，地区或渠道生成柱状图。多维或截断结果默认使用表格。可查看带绑定参数的 SQL，或下载展示数据 CSV。金额在页面上以元展示，底层 SQL 以分计。
- 最近对话仅保留在当前页面内，刷新后清空。侧栏移除记录仅影响当前页面，后端按会话超时清理。
- 在 frontend 目录运行 npm test、npm run typecheck 和 npm run build 检查图表选择、金额单位、日期标签及生产构建。

## 连续追问

向 POST /api/query 发送以下第一条请求。将返回的 session_id 原样填入后两条，逐条发送。省略会话 ID 即开启新会话。

~~~json
{"question":"2025年6月净销售额比5月为什么下降？按渠道拆解贡献"}
{"session_id":"<上次返回的 UUID>","question":"只看华东，按周展示"}
{"session_id":"<上次返回的 UUID>","question":"换成华南"}
~~~

第一轮按同一条只读 SQL 汇总两个月的数据。示例库净销售额下降 348,493.95 元，其中直播减少 308,150.55 元。后两轮查询 6 月各周，周一为分桶标签，跨月周仅计入当月日期。

~~~mermaid
flowchart LR
    planner[规划与校验] -->|有效| lookup[查询]
    planner -->|环比| attribute[按渠道或地区拆解]
    planner -->|计划格式错误| repair[反馈校验错误]
    repair -->|最多一次| planner
    planner -->|歧义或越权| stop[澄清或拒绝]
~~~

- 单进程内存保存最近成功的计划和一条待澄清问题。最多 512 个会话，30 分钟不活动或重启后失效。不要共享会话 ID。
- retries 表示额外规划次数。数据库超时、无数据、权限拒绝不重试。二次校验失败返回 HTTP 502。
- 环比限相邻完整自然月的净销售额或支付订单数。分组差额除以总差额得到贡献百分比，反向抵消可能产生负值或超过 100%。总差额为零时贡献为空，上月非正时增长率为空。单侧缺失分组补零，整月无记录则不推算。贡献仅解释数据变化的组成，无法证明商业因果。
- 返回的 sql、params 对应底层聚合，rows 为归因计算后的分项，totals 为两期合计。该版本只适合本机演示。

## 本地复现

需要 Docker Compose v2 和 OpenSSL。在仓库根目录运行以下命令。数据库仅供本地合成数据演示，仅绑定宿主机 127.0.0.1:55432。

~~~sh
# 首次配置，保留已有的 DeepSeek 密钥。已有数据库密码时请跳过这两行。
umask 077
printf '\nPOSTGRES_PASSWORD=%s\nREADER_PASSWORD=%s\n' "$(openssl rand -hex 24)" "$(openssl rand -hex 24)" >> .env
docker compose up -d --wait
docker compose exec -T db psql -X -v ON_ERROR_STOP=1 -U postgres -d datapilot < evals/check.sql
docker compose exec -T db psql -X -v ON_ERROR_STOP=1 -U datapilot_reader -d datapilot < evals/channel.sql

~~~

首次启动自动初始化空卷，后续启动复用数据。需要独立重建时先设置新的 COMPOSE_PROJECT_NAME 再启动。验证脚本使用事务回滚测试订单，成功时最后一行显示 ROLLBACK。旧版已有卷需执行 docker compose exec -T db psql -U postgres -d datapilot < db/02_reader.sql 配置只读密码。请勿将初始化脚本用于共享数据库，它会调整当前库的 PUBLIC 权限。

## 示例问题

2025 年 6 月净销售额比 5 月少了多少？哪个渠道降幅最大？

| 渠道 | 5 月（元） | 6 月（元） | 差额（元） |
|---|---:|---:|---:|
| 直播 | 376,478.23 | 68,327.68 | −308,150.55 |
| 全部 | 1,498,697.34 | 1,150,203.39 | −348,493.95 |

[参考查询](evals/channel.sql)返回整数分。10 万笔订单由确定性序列生成，含未支付订单、多商品订单、分次退款、6 月直播支付下滑和 8 月退款激增。年末订单可能在次年退款。以上数字只描述模拟数据。

[指标字典](catalog/metrics.yaml)按上海时间划分日期。净销售额按支付及退款各自的发生日统计，客单价按支付金额计算。两个分析视图分别保留订单粒度与事件粒度，避免多行商品与多次退款相乘。

## 中文查询 API

将 DEEPSEEK_API_KEY 写入根目录 .env，可用 DEEPSEEK_MODEL 覆盖默认 deepseek-flash。只在本机使用，接口没有用户鉴权。每次有效提问都会向 DeepSeek 发送问题、指标说明、上一份成功计划及待澄清问题，按供应商计费。不要提交密钥或在问题里输入敏感信息。

~~~sh
python3 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt pytest
.venv/bin/python -m uvicorn backend.app.main:app --host 127.0.0.1 --port 8000
~~~

打开 http://127.0.0.1:8000/docs 或在另一终端运行

~~~sh
curl -sS http://127.0.0.1:8000/api/query -H 'Content-Type: application/json' \
  -d '{"question":"2025年6月各渠道净销售额是多少？"}'
~~~

模型生成 JSON 计划，Pydantic 校验枚举和日期，SQLAlchemy 绑定参数。响应包含 plan、sql、params、rows、unit 和 truncated。金额单位为分，客单价保留两位小数分。最多显示 500 行。支持 366 天内单个时间段、一个指标、各一个地区和渠道筛选，以及日、周一开始的周、月和地区、渠道分组。模型可能误解意图，请核对计划。使用其他 PostgreSQL 实例时可配置 PGHOST、PGPORT、PGDATABASE，角色固定为 datapilot_reader。

~~~sh
# 离线测试
.venv/bin/python -m pytest -q backend/tests
# 另跑演示库集成测试与六轮付费模型请求（计划纠错可能增加调用）
TEST_DB=1 TEST_LIVE=1 .venv/bin/python -m pytest -q backend/tests
~~~

使用结束后运行 docker compose stop。
