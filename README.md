# DataPilot

中文电商数据分析 Agent，独立开发中。通过 LangGraph 编排 DeepSeek 查询规划、自动纠错和 PostgreSQL 只读分析。支持连续追问与月度差额归因。详见[技术路线](docs/datapilot-plan.md)。

**[Cloudflare 在线演示](https://datapilot-query.jacks3456-datapilot.workers.dev/DataPilot/) · [GitHub Pages](https://jacks3456.github.io/DataPilot/)** · [评测报告](evals/report.md) · [逐题结果](evals/results.json) · [部署说明](docs/deployment.md)

## 在线体验

打开年度销售趋势，点击「分析 2025 年 6 月销售下滑原因」，再点「只看华东，按周展示」。可以查看图表、明细和参数化 SQL。示例使用 10 万笔合成订单，归因只解释增减金额如何分布。

| 环境 | 查询路径 | 限制 |
|---|---|---|
| 公开演示 | Cloudflare 静态网页或 GitHub Pages → Cloudflare Worker → DeepSeek → Durable Object SQLite | 只读 2025 年日聚合快照。全站每天 2,000 次模型请求，每个 IP 每天 100 次提问，北京时间零点重置。四个静态示例不计入额度 |
| 本地完整版 | Next.js → FastAPI → LangGraph → DeepSeek → PostgreSQL | 支持一次自动纠错。需自行配置密钥，仅绑定本机 |

公开版用浏览器传递前一轮计划，服务端只允许固定指标、分组和参数化查询。模型调用失败也计入额度。请勿输入私人数据。对话历史保存在当前浏览器，可在侧栏删除。

## 实时对话、文件分析与本机历史

从输入框的回形针或侧栏「导入数据文件」选择文件。支持 UTF-8 CSV、TSV、分隔文本 TXT、XLSX 全部工作表、JSON 对象或对象数组、JSONL 和 NDJSON。嵌套值按 JSON 文本保留。首个非空行作为表头，空白、重复和过长的列名自动整理。单文件最多 5 MB、50 万个单元格，每张数据表最多 5 万行、100 列。

用[销售示例](samples/sales.csv)依次试试「按地区统计销售额总和」「只看华东，按月统计销售额总和」「改成平均值」「取消筛选」。也可输入「地区=华南，销售额总和」「预览数据」「查看缺失值」。计算时忽略空白行，数值聚合跳过空单元格。支持单列分组、嵌套的且、或、排除、日期范围和空值筛选、时间分桶、计数、总和、均值及最值。只展示和导出前 500 个分组。

- 所有文件对话的自然语言问题统一由 DeepSeek 生成计算计划，导入本身不请求模型。提问后模型自动定位工作表，浏览器校验计划并查询明细或计算汇总。跨表结果分列来源，不自动拼接或加总。默认发送工作表名、字段名、类型、行数、缺失和去重数、当前问题及最近最多 8 轮 AI 问题与计划（包括筛选值和澄清）。不自动发送文件名、原始数据行或报告。文本比较时自动发送一个字段的去重非空文本和问题，消耗一次额外调用。最多 100 个候选且上下文不超过 14000 字符，超限不抽样。请勿提交敏感字段或问题。模型不可用时不执行猜测性计算。线上每个 IP 每天 100 问，所有模型调用共享每天 2,000 次额度。自动纠错、范围核对、文本判断和解读只占全站调用额度。每轮文件分析最多 8 次调用，其中最多规划两次，10 分钟有效。手动重试视为新提问。上游请求失败也计入额度。
- 计算计划或结果校验失败时最多修正一次。结果解读会额外消耗一次模型请求，发送相关字段、计算计划、筛选条件及统计摘要，分组名称通过占位符在本机填回。解读不可用时保留本机计算和备用追问。分组占比适合用饼图时展示饼图，类别过多时显示占比表。
- 在同一文件中可以连续追问「这些合计多少」「其中有哪些」「取消筛选，按类别统计」。DeepSeek 指定本轮使用全表或上轮范围，浏览器保存匹配行的索引并在本机计算。范围缺失时额外调用一次模型核对，仍不确定则提示澄清。排名保留临界值并列项。
- 试问「哪个地区销售总额最高」「换成按月，取消排名」「只看华东呢」。模型输出结构化计划，浏览器验证字段及操作后计算，额外支持去重数与前 100 名以内的排名。含糊问题可能需补充列名，建议核对计算方式。
- 点击「生成分析报告」或输入同名指令。浏览器汇总全表数据质量、数值概览、首个可用指标的分组与月度趋势，以及最近 10 次计算结果（每次最多列 10 项）。报告可下载 TXT 或打印为 PDF，报告请求消耗一次模型额度。
- 演示库可以连续提问。客户端使用 Accept: application/x-ndjson 接收服务端规划、校验和执行进度，结果到齐后绘图。保留原有 JSON 接口。停止等待不会退回已消耗的额度。
- 历史保存在当前浏览器与站点来源，本地开发站和公开站各自独立，不跨设备同步。演示库模式会发送近期对话上下文。导入文件会保存解析后的表，非加密保险库，不适合共享电脑上的敏感表格。刷新后从侧栏打开历史对话。固定示例仅在有追问后进入历史。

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

- 打开首页或选择四个示例时，后端执行固定的只读查询，报告请求消耗一次模型额度。输入问题或选择追问会调用 DeepSeek。
- 从全年趋势开始，追问「分析 2025 年 6 月销售下滑原因」，再选择「只看华东，按周展示」。使用左上角按钮展开侧栏，切换示例或最近对话。
- 单值显示为指标，单一时间维度生成折线图，地区或渠道生成柱状图。多维或截断结果默认使用表格。可查看带绑定参数的 SQL，或下载展示数据 CSV。金额在页面上以元展示，底层 SQL 以分计。
- 历史记录和导入表保存在同一浏览器的 IndexedDB 中。清除网站数据、使用隐私模式或更换设备可能导致数据丢失。删除历史会同时移除关联表，原始文件仍在磁盘上。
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


### 文件问答回归测试

在 frontend 中运行 `npm test`。其中 200 个模拟用例覆盖 10 类数据，每类 20 题，使用预设计划验证计算和追问范围。实际语言理解需在仓库根目录配置环境变量 DEEPSEEK_API_KEY 后执行 `node evals/file_live.mjs --live 1`（Node 24，数字为 1 至 10 个测试组）。该命令直接调用付费模型，记录答案、调用次数、用量与耗时，不使用网站额度。
