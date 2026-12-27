# DataPilot 发布与验收

[公开工作台](https://jacks3456.github.io/DataPilot/) 与 [健康检查](https://datapilot-query.jacks3456-datapilot.workers.dev/health) 互相独立。健康检查核对全年销售额，不调用模型。

## 公开版执行路径

Worker 发布时一并打包 frontend/out 的公开网页，更新后需重新发布 Worker。GitHub Actions 通过 frontend 的静态导出发布到 Pages。四个示例使用 frontend/public/demo 中从 PostgreSQL 示例接口导出的 JSON，保留源 SQL 并剔除会话和请求 ID。线上自由提问使用 SQLite 日聚合表。Cloudflare 仅保存模拟汇总和每日计数，查询时发送当前问题、最近最多六轮对话摘要（共最多 2400 个字符）、上一轮成功计划和待澄清的问题至 DeepSeek。请勿输入真实业务信息。

公开版复用 Python 端的规划提示，使用独立 JavaScript 校验器和 SQL 编译器，没有部署 Python 服务或 LangGraph 纠错循环。浏览器通过 IndexedDB 保留历史与导入表。文件计算在浏览器内完成。选择 AI 读表后，字段画像和最近的 AI 问题与计划通过 /api/file-plan 发送给 DeepSeek，不自动发送文件明细。在线问题通过 NDJSON 接收执行进度。模型不能访问原表。配额按全站共享，不能保证每位访客都有可用额度。

## 更新与验证

1. Pages 的 Source 选择 GitHub Actions。修改 frontend 后推送 main，或手动运行 DataPilot Pages。更换仓库时同步调整 basePath、示例 URL、允许的 Origin 和仓库变量 DATAPILOT_WORKER。
2. 在本机按 README 创建专用模拟库。通过环境变量或根目录被忽略的 .env 配置 CLOUDFLARE_ACCOUNT_ID、CLOUDFLARE_API_TOKEN、DEEPSEEK_API_KEY。仅向受信任的 Cloudflare 账号部署。不要把任何凭据写进前端构建变量。
3. 执行以下命令重新生成汇总、核对四个示例、发布 Worker。部署使用 Secret 绑定，凭据不写入打包模块。

~~~sh
.venv/bin/python -m worker.export
node --test worker/test.mjs
(cd frontend && NEXT_PUBLIC_PAGES=1 npm run build)
.venv/bin/python -m worker.deploy
~~~

已有对象仅在 daily 为空时导入快照。更新数据需要单独设计迁移，勿删除配额表或变更 global-v1 对象名。发布后先核对 /health，再实际提交一次问题。健康检查不能证明模型可用。

## 额度与复现范围

单个 Durable Object 通过 SQLite 原子更新，在调用前占用一次额度。北京时间跨日切换计数，第 51 次返回 HTTP 429。无自动重试。无密钥的离线测试覆盖第 51 次、零点切换、非法字段、正负变化和跨库数据一致性。没有用真实请求耗尽线上额度。

公开版浏览器验收记录为 6 月归因约 1.09 秒、继续按华东周展示约 1.18 秒。分别得到下降 348,493.95 元、直播占 88.42% 和华东合计 294,816.12 元。这两次交互不能替代本地全量评测或并发压测。

## 杭州内部评测

杭州的 Nginx、FastAPI 和 PostgreSQL 仅监听回环地址。公网 Worker 使用独立的 SQLite 演示快照，无需连接杭州。两处历史记录由各自浏览器来源隔离。内部静态网页通过 DATAPILOT_STATIC=1 构建，仅供 SSH 转发访问。

在已安装 DataPilot 的专用 Ubuntu 主机上，确保 /opt/datapilot 下有 venv、evals/internal.py、deploy 和 frontend/public/demo，且 /etc/datapilot-db.env 仅含只读数据库凭据。运行 sudo sh /opt/datapilot/deploy/install-eval.sh。任务使用动态用户，仅允许本机网络，每天北京时间 03:30 汇总月度净销售额并将 20 次本机示例响应与固定基准比对。不加载 DeepSeek 密钥，不评估模型理解准确率。报告仅在服务器保留最近 30 个运行日。更换演示数据时同步更新基准。

```sh
sudo systemctl start datapilot-eval.service
sudo cat /var/lib/datapilot-eval/latest.json
systemctl list-timers datapilot-eval.timer
sudo journalctl -u datapilot-eval.service -n 30
```
