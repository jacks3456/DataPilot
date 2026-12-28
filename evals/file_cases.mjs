// Synthetic, deterministic fixtures. The expected answers don't use the app's planner.
import { dataset } from "../frontend/app/files.ts";
const domains = [
  ["销售", "产品", "地区", "销售额"],
  ["仓储", "物料", "库区", "库存量"],
  ["教学", "课程", "院系", "学时"],
  ["能源", "设备", "厂区", "耗电量"],
  ["物流", "线路", "站点", "配送量"],
  ["服务", "工单", "渠道", "处理时长"],
  ["出版", "书名", "出版社", "印数"],
  ["科研", "项目", "实验室", "经费"],
  ["活动", "场次", "场馆", "参与人数"],
  ["采购", "品类", "供应商", "采购额"],
];
export const suites = domains.map(([domain, item, group, metric], index) => {
  const k = index + 1;
  const rows = [
    ["甲", "东区", 2 * k, "2026-01-10"],
    ["乙", "西区", 4 * k, "2026-01-12"],
    ["丙", "东区", 4 * k, "2026-02-10"],
    ["甲", "南区", k, "2026-02-20"],
    ["丁", "南区", null, "2026-03-01"],
  ];
  const d = dataset(domain + ".csv", [[item, group, metric, "日期"], ...rows]);
  const eq = (field, value) => ({ field, op: "eq", value });
  const query = (op, field = metric, more = {}, where) => ({
    kind: "query",
    scope: "all",
    spec: { metric: field, op, ...more },
    where,
  });
  const groups = { group };
  const east = eq(group, "东区");
  const lower = { field: metric, op: "gte", value: 2 * k };
  const upper = { field: metric, op: "lt", value: 4 * k };
  const cases = [
    [metric + "合计是多少？", query("总和"), 11 * k],
    [item + "一共有多少种，按名称去重？", query("去重数", item), 4],
    [metric + "非空的记录数", query("非空数"), 4],
    [metric + "平均值是多少，跳过空白", query("平均值"), (11 * k) / 4],
    ["单条记录最高" + metric, query("最大值"), 4 * k],
    ["单条记录最小" + metric, query("最小值"), k],
    [
      "按" + group + "统计" + metric + "总和",
      query("总和", metric, groups),
      { 东区: 6 * k, 西区: 4 * k, 南区: k },
    ],
    [
      "按日期逐月汇总" + metric,
      query("总和", metric, { group: "日期", grain: "月" }),
      { "2026-01": 6 * k, "2026-02": 5 * k },
    ],
    [
      group + "是东区或西区的" + metric + "合计",
      query("总和", metric, {}, { any: [east, eq(group, "西区")] }),
      10 * k,
    ],
    [
      "排除南区后" + metric + "总和",
      query("总和", metric, {}, { not: eq(group, "南区") }),
      10 * k,
    ],
    [
      metric + "大于等于" + 2 * k + "且小于" + 4 * k + "的行数",
      query("行数", "", {}, { all: [lower, upper] }),
      1,
    ],
    [
      "列出东区的" + item,
      {
        kind: "lookup",
        scope: "all",
        spec: { fields: [item], filter: [group, "东区"] },
      },
      ["甲", "丙"],
    ],
    [
      "这些记录的" + metric + "合计呢？",
      { ...query("总和"), scope: "previous" },
      6 * k,
      true,
    ],
    [
      "其中" + metric + "超过" + 2 * k + "的有几行？",
      {
        ...query("行数", "", {}, { field: metric, op: "gt", value: 2 * k }),
        scope: "previous",
      },
      1,
      true,
    ],
    ["取消筛选，全表共几行？", query("行数", ""), 5, true],
    [
      "按" + group + "汇总" + metric + "并列出最高的组",
      query("总和", metric, { group, order: "desc", limit: 1 }),
      { 东区: 6 * k },
    ],
    [
      "各" + group + "的" + metric + "合计占比，用饼图展示",
      { ...query("总和", metric, groups), chart: "pie" },
      { 东区: 6 * k, 西区: 4 * k, 南区: k },
    ],
    [
      "只看日期在2026-02-01以后的记录，统计" + metric + "合计",
      query(
        "总和",
        metric,
        {},
        { field: "日期", op: "gt", value: "2026-02-01" },
      ),
      5 * k,
    ],
    [
      metric + "为空的有多少行？",
      query("行数", "", {}, { field: metric, op: "empty" }),
      1,
    ],
    [
      "统计" +
        group +
        "为东区且" +
        metric +
        "不低于" +
        4 * k +
        "的" +
        item +
        "去重数",
      query(
        "去重数",
        item,
        {},
        { all: [east, { field: metric, op: "gte", value: 4 * k }] },
      ),
      1,
    ],
  ];
  return { domain, d, cases };
});
export function values(a) {
  if (!a?.rows) throw Error("没有计算结果");
  if (a.file.mode === "number") return a.rows[0].value;
  if (a.columns.includes("value"))
    return Object.fromEntries(a.rows.map((r) => [r.label, r.value]));
  return a.rows.map((r) => r.c0);
}
