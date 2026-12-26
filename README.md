# DataPilot

中文电商数据分析 Agent，独立开发中。第一阶段提供 PostgreSQL 17 演示库、业务指标和验证脚本。自然语言接口与图表尚在规划中。详见[技术路线](docs/datapilot-plan.md)。

## 本地复现

需要 Docker Compose v2 和 OpenSSL。在仓库根目录运行以下命令。数据库仅供本地合成数据演示，不发布宿主机端口。

~~~sh
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
docker compose up -d --wait
docker compose exec -T db psql -X -v ON_ERROR_STOP=1 -U postgres -d datapilot < evals/check.sql
docker compose exec -T db psql -X -v ON_ERROR_STOP=1 -U datapilot_reader -d datapilot < evals/channel.sql
docker compose stop
~~~

首次启动自动初始化空卷，后续启动复用数据。需要独立重建时先设置新的 COMPOSE_PROJECT_NAME 再启动。验证脚本使用事务回滚测试订单，成功时最后一行显示 ROLLBACK。只读账号默认不设密码，使用容器内本地套接字。请勿将初始化脚本用于共享数据库，它会调整当前库的 PUBLIC 权限。

## 示例问题

2025 年 6 月净销售额比 5 月少了多少？哪个渠道降幅最大？

| 渠道 | 5 月（元） | 6 月（元） | 差额（元） |
|---|---:|---:|---:|
| 直播 | 376,478.23 | 68,327.68 | −308,150.55 |
| 全部 | 1,498,697.34 | 1,150,203.39 | −348,493.95 |

[参考查询](evals/channel.sql)返回整数分。10 万笔订单由确定性序列生成，含未支付订单、多商品订单、分次退款、6 月直播支付下滑和 8 月退款激增。年末订单可能在次年退款。以上数字只描述模拟数据。

[指标字典](catalog/metrics.yaml)按上海时间划分日期。净销售额按支付及退款各自的发生日统计，客单价按支付金额计算。两个分析视图分别保留订单粒度与事件粒度，避免多行商品与多次退款相乘。
