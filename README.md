# DataPilot

中文电商数据分析 Agent，独立开发中。支持 DeepSeek 中文单轮查询、受约束的 SQL 编译和 PostgreSQL 只读执行。图表与多轮对话仍在规划中。详见[技术路线](docs/datapilot-plan.md)。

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

将 DEEPSEEK_API_KEY 写入根目录 .env，可用 DEEPSEEK_MODEL 覆盖默认 deepseek-flash。只在本机使用，接口没有用户鉴权。每次有效提问都会向 DeepSeek 发送问题及指标说明，按供应商计费。不要提交密钥或在问题里输入敏感信息。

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
# 另跑演示库集成测试与三次付费模型调用
TEST_DB=1 TEST_LIVE=1 .venv/bin/python -m pytest -q backend/tests
~~~

使用结束后运行 docker compose stop。
